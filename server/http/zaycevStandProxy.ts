import type { IncomingMessage, ServerResponse } from 'node:http'
import { isTrustedProxyPeer } from './clientIp.ts'
import { peekSession, sendJson } from './currentUser.ts'
import type { DatabaseSync } from 'node:sqlite'
import type { AppConfig } from '../config/env.ts'
import type { BridgeDirectory } from '../dev/bridgeDirectory.ts'

const MAX_BODY = 32_000
const ALLOWED_OPS = new Set([
  'state',
  'search',
  'play',
  'pause',
  'resume',
  'next',
  'previous',
  'seek',
  'open-capture',
  'start',
  'stop',
])

export type ZaycevStandProxyContext = {
  nodeEnv: string
  db: DatabaseSync
  config: AppConfig
  standUrl?: string
  token?: string
  fetchImpl?: typeof fetch
  bridges?: BridgeDirectory
}

function standToken(explicit?: string): string | null {
  const value = (explicit ?? process.env.ZAYCEV_STAND_TOKEN ?? '').trim()
  return value.length > 0 ? value : null
}

function standBase(explicit?: string): string {
  return (explicit ?? process.env.ZAYCEV_STAND_URL ?? 'http://127.0.0.1:8797').replace(/\/$/, '')
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown> | { error: string }> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_BODY) {
      return { error: 'BODY_TOO_LARGE' }
    }
    chunks.push(buf)
  }
  if (chunks.length === 0) {
    return {}
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { error: 'BAD_JSON' }
    }
    return parsed as Record<string, unknown>
  } catch {
    return { error: 'BAD_JSON' }
  }
}

function sessionState(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const state = (value as { state?: unknown }).state
  return typeof state === 'string' ? state : null
}

export function standSessionEnded(body: Record<string, unknown>): boolean {
  if (body.stopped === true) return true
  const state = sessionState(body) ?? sessionState(body.session)
  if (state === 'stopped' || state === 'failed') return true
  return body.error === 'RESTART_LIMIT' || body.error === 'RESTART_FAILED'
}

function commandBody(input: Record<string, unknown>): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const op = input.op
  if (typeof op !== 'string' || !ALLOWED_OPS.has(op)) {
    return { ok: false, error: 'UNKNOWN_OP' }
  }
  if (op === 'play') {
    const hit = input.hit
    if (!hit || typeof hit !== 'object' || Array.isArray(hit)) {
      return { ok: false, error: 'HIT_REQUIRED' }
    }
    const pageUrl = (hit as { pageUrl?: unknown }).pageUrl
    const externalId = (hit as { externalId?: unknown }).externalId
    if (typeof pageUrl !== 'string' || !pageUrl.startsWith('https://zaycev.net/pages/')) {
      return { ok: false, error: 'HIT_REQUIRED' }
    }
    if (typeof externalId !== 'string' || externalId.length === 0 || externalId.length > 80) {
      return { ok: false, error: 'HIT_REQUIRED' }
    }
    return { ok: true, body: { op, hit } }
  }
  if (op === 'search') {
    const query = input.query
    if (typeof query !== 'string' || query.trim().length === 0 || query.length > 200) {
      return { ok: false, error: 'EMPTY_QUERY' }
    }
    return { ok: true, body: { op, query: query.trim() } }
  }
  if (op === 'seek') {
    const ratio = Number(input.ratio ?? 0.45)
    if (!Number.isFinite(ratio)) {
      return { ok: false, error: 'BAD_RATIO' }
    }
    return { ok: true, body: { op, ratio } }
  }
  return { ok: true, body: { op } }
}

/**
 * DEV session proxy to the loopback Zaycev stand.
 * The stand token stays on this process. Production and non-loopback peers get nothing.
 */
export async function handleZaycevStandProxy(
  req: IncomingMessage,
  res: ServerResponse,
  context: ZaycevStandProxyContext,
): Promise<void> {
  if (context.nodeEnv === 'production') {
    sendJson(res, 404, { error: 'NOT_FOUND' })
    return
  }
  if (!isTrustedProxyPeer(req.socket?.remoteAddress)) {
    sendJson(res, 403, { error: 'LOOPBACK_ONLY' })
    return
  }
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' })
    return
  }
  const session = peekSession(req, context)
  if (!session) {
    sendJson(res, 401, { error: 'UNAUTHENTICATED' })
    return
  }
  const token = standToken(context.token)
  if (!token) {
    sendJson(res, 503, { error: 'STAND_TOKEN_MISSING' })
    return
  }

  const parsed = await readBody(req)
  if ('error' in parsed && typeof parsed.error === 'string' && Object.keys(parsed).length === 1) {
    sendJson(res, 400, { error: parsed.error })
    return
  }
  const command = commandBody(parsed as Record<string, unknown>)
  if (!command.ok) {
    sendJson(res, 400, { error: command.error })
    return
  }

  const bridge = context.bridges?.open(session.userId)
  const { userId: _userId, publisherToken: _publisherToken, captureTitle: _captureTitle, ...clientBody } =
    command.body
  const forwarded = {
    ...clientBody,
    userId: session.userId,
    ...(bridge
      ? { publisherToken: bridge.publisherToken, captureTitle: bridge.captureTitle }
      : {}),
  }
  const fetchImpl = context.fetchImpl ?? fetch
  let response: Response
  try {
    response = await fetchImpl(`${standBase(context.standUrl)}/api/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(forwarded),
      signal: AbortSignal.timeout(90_000),
    })
  } catch {
    sendJson(res, 502, { error: 'STAND_OFFLINE' })
    return
  }

  let text = await response.text()
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      delete parsed.publisherToken
      delete parsed.captureTitle
      delete parsed.userId
      delete parsed.sessions
      if (standSessionEnded(parsed)) context.bridges?.close(session.userId)
      text = JSON.stringify(parsed)
    }
  } catch {
    /* Команда ответила не JSON. Клиенту уходит исходный текст. */
  }
  res.writeHead(response.status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(text)
}
