import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  requireSession,
  requireUserId,
  sendJson,
  sessionStillMatches,
  type RequiredSession,
} from './currentUser.ts'
import {
  nextRedirectTarget,
  resolveHostAddresses,
  validateMetadataTarget,
  YANDEX_FETCH_MAX_REDIRECTS,
  type HostResolver,
} from './yandexFetchPolicy.ts'
import type { YandexRouteContext } from './yandexRoutes.ts'
import {
  createYandexSessionService,
  type YandexUpstream,
} from '../providers/yandexSession.ts'
import {
  authorizeLegacyDeviceCode,
  bindDeviceCodeForSession,
  consumeDeviceCodeBinding,
  markDeviceCodeAwaitingCommit,
  releaseDeviceCodePollLock,
} from '../providers/yandexOauthApp.ts'
import {
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  UpstreamTimeoutError,
  UpstreamTooLargeError,
  createUpstreamDeadline,
  fetchPinnedMetadata,
  normalizeUpstreamError,
  readResponseLimited,
  withDeadline,
} from './pinnedHttps.ts'

const OAUTH_PATHS = new Map<string, string>([
  ['/api/yandex-oauth/device/code', 'https://oauth.yandex.ru/device/code'],
  ['/api/yandex-oauth/token', 'https://oauth.yandex.ru/token'],
])

const MAX_OAUTH_BODY = 16_384
const MAX_METADATA_BODY = 1_048_576

export type MetadataHop = {
  url: URL
  address: string
}

export type MetadataTransport = (hop: MetadataHop, init: RequestInit) => Promise<Response>

type EdgeContext = YandexRouteContext & {
  yandexOauthUpstream?: YandexUpstream
  yandexMetadataUpstream?: YandexUpstream
  metadataTransport?: MetadataTransport
  resolveMetadataHost?: HostResolver
  metadataBodyLimit?: number
}

function oauthUpstream(context: EdgeContext): YandexUpstream {
  return context.yandexOauthUpstream ?? ((url, init) => fetch(url, init))
}

/** Реальный Music API upstream для verify — без фиктивных профилей. */
function musicUpstream(context: EdgeContext): YandexUpstream {
  return context.yandexUpstream ?? ((url, init) => fetch(url, init))
}

export function handleHealth(req: IncomingMessage, res: ServerResponse): void {
  if ((req.method ?? 'GET') !== 'GET') {
    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' })
    return
  }
  sendJson(res, 200, { ok: true })
}

export async function handleYandexOauthProxy(
  req: IncomingMessage,
  res: ServerResponse,
  context: EdgeContext,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const upstreamUrl = OAUTH_PATHS.get(url.pathname)
  if (!upstreamUrl) {
    sendJson(res, 404, { error: 'NOT_FOUND' })
    return
  }
  if ((req.method ?? 'GET') !== 'POST') {
    res.setHeader('Allow', 'POST')
    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' })
    return
  }
  const session = requireSession(req, res, context)
  if (!session) {
    return
  }

  const body = await readLimited(req, MAX_OAUTH_BODY)
  if (body === 'too-large') {
    sendJson(res, 400, { error: 'VALIDATION' })
    return
  }

  if (url.pathname === '/api/yandex-oauth/token') {
    await handleLegacyDeviceToken(req, res, context, session, body)
    return
  }

  const deadline = createUpstreamDeadline(timeoutMs(context))
  try {
    const upstream = await withDeadline(
      oauthUpstream(context)(upstreamUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new Uint8Array(body),
        signal: deadline.signal,
      }),
      deadline,
    )
    const payload = await withDeadline(
      readResponseLimited(upstream, MAX_OAUTH_BODY, deadline.signal),
      deadline,
    )
    if (payload === 'too-large') {
      sendJson(res, 502, { error: 'UPSTREAM' })
      return
    }

    if (url.pathname === '/api/yandex-oauth/device/code') {
      const sanitized = sanitizeDeviceCodePayload(payload)
      if (!sanitized) {
        sendJson(res, 502, { error: 'UPSTREAM' })
        return
      }
      bindDeviceCodeForSession({
        deviceCode: sanitized.device_code,
        userId: session.userId,
        sessionId: session.sessionId,
        expiresInSec: sanitized.expires_in,
      })
      sendJson(res, 200, sanitized)
      return
    }

    sendJson(res, 404, { error: 'NOT_FOUND' })
  } catch (error) {
    sendUpstreamFailure(res, normalizeUpstreamError(error, deadline.signal))
  } finally {
    deadline.stop()
  }
}

async function handleLegacyDeviceToken(
  req: IncomingMessage,
  res: ServerResponse,
  context: EdgeContext,
  session: RequiredSession,
  body: Buffer,
): Promise<void> {
  const form = new URLSearchParams(body.toString('utf8'))
  const grant = form.get('grant_type')
  const code = (form.get('code') ?? '').trim()
  if (grant !== 'device_code') {
    sendJson(res, 400, {
      error: 'VALIDATION',
      description: 'Разрешён только grant_type=device_code',
    })
    return
  }
  if (!code) {
    sendJson(res, 400, {
      error: 'VALIDATION',
      description: 'Нужен code (device_code)',
    })
    return
  }

  const gate = authorizeLegacyDeviceCode(code, session.userId, session.sessionId)
  if (!gate.ok) {
    sendJson(res, gate.status, {
      error: gate.error,
      description: gate.description,
    })
    return
  }

  const deadline = createUpstreamDeadline(timeoutMs(context))
  try {
    const upstream = await withDeadline(
      oauthUpstream(context)('https://oauth.yandex.ru/token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new Uint8Array(body),
        signal: deadline.signal,
      }),
      deadline,
    )
    const payload = await withDeadline(
      readResponseLimited(upstream, MAX_OAUTH_BODY, deadline.signal),
      deadline,
    )
    if (payload === 'too-large') {
      sendJson(res, 502, { error: 'UPSTREAM' })
      return
    }

    let data: Record<string, unknown> = {}
    try {
      data = JSON.parse(payload.toString('utf8')) as Record<string, unknown>
    } catch {
      sendJson(res, 502, { error: 'UPSTREAM' })
      return
    }

    const accessToken =
      typeof data.access_token === 'string' ? data.access_token : null
    if (!accessToken) {
      const oauthError =
        typeof data.error === 'string' ? data.error : 'authorization_pending'
      if (
        oauthError === 'authorization_pending' ||
        oauthError === 'slow_down'
      ) {
        releaseDeviceCodePollLock(code)
      } else if (
        oauthError === 'access_denied' ||
        oauthError === 'expired_token'
      ) {
        consumeDeviceCodeBinding(code)
      } else {
        releaseDeviceCodePollLock(code)
      }
      sendJson(res, upstream.status >= 400 ? upstream.status : 400, {
        error: oauthError,
        ...(typeof data.error_description === 'string'
          ? { description: data.error_description }
          : {}),
      })
      return
    }

    if (!markDeviceCodeAwaitingCommit(code, session.userId, session.sessionId)) {
      sendJson(res, 400, {
        error: 'DEVICE_CODE_REUSED',
        description: 'Код уже использован',
      })
      return
    }

    // После OAuth upstream — до verify; критическая проверка — внутри save после account/status.
    if (!sessionStillMatches(req, context, session)) {
      consumeDeviceCodeBinding(code)
      sendJson(res, 409, {
        error: 'SESSION_MISMATCH',
        description: 'Сессия Swipe Music сменилась во время OAuth',
      })
      return
    }

    const key = context.config.providerSessionKey
    if (!key) {
      consumeDeviceCodeBinding(code)
      sendJson(res, 500, { error: 'INTERNAL' })
      return
    }
    const service = createYandexSessionService(context.db, key)
    const saved = await service.save(
      session.userId,
      {
        accessToken,
        ...(typeof data.refresh_token === 'string'
          ? { refreshToken: data.refresh_token }
          : {}),
        ...(typeof data.expires_in === 'number'
          ? { expiresAt: Date.now() + data.expires_in * 1000 }
          : {}),
        ...(typeof data.token_type === 'string'
          ? { tokenType: data.token_type }
          : {}),
      },
      musicUpstream(context),
      {
        beforeWrite: () => sessionStillMatches(req, context, session),
      },
    )
    consumeDeviceCodeBinding(code)
    if (!saved.ok) {
      if (saved.reason === 'SESSION_MISMATCH') {
        sendJson(res, 409, {
          error: 'SESSION_MISMATCH',
          description: 'Сессия Swipe Music сменилась во время OAuth',
        })
        return
      }
      sendJson(res, 401, { error: 'YANDEX_AUTH_REQUIRED' })
      return
    }
    sendJson(res, 200, {
      connected: true,
      displayName: saved.status.displayName ?? null,
      hasPlus: saved.status.hasPlus === true,
      uid: saved.status.uid ?? null,
      token_type: 'bearer',
      expires_in:
        typeof data.expires_in === 'number' ? data.expires_in : undefined,
    })
  } catch (error) {
    releaseDeviceCodePollLock(code)
    sendUpstreamFailure(res, normalizeUpstreamError(error, deadline.signal))
  } finally {
    deadline.stop()
  }
}

function sanitizeDeviceCodePayload(payload: Buffer): {
  device_code: string
  user_code: string
  verification_url: string
  interval: number
  expires_in: number
} | null {
  try {
    const data = JSON.parse(payload.toString('utf8')) as Record<string, unknown>
    if (
      typeof data.device_code !== 'string' ||
      typeof data.user_code !== 'string' ||
      typeof data.expires_in !== 'number'
    ) {
      return null
    }
    return {
      device_code: data.device_code,
      user_code: data.user_code,
      verification_url:
        typeof data.verification_url === 'string' && data.verification_url
          ? data.verification_url
          : 'https://oauth.yandex.ru/device',
      interval: Math.max(
        1,
        typeof data.interval === 'number' ? data.interval : 5,
      ),
      expires_in: data.expires_in,
    }
  } catch {
    return null
  }
}

export async function handleYandexFetchProxy(
  req: IncomingMessage,
  res: ServerResponse,
  context: EdgeContext,
): Promise<void> {
  if ((req.method ?? 'GET') !== 'GET') {
    res.setHeader('Allow', 'GET')
    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' })
    return
  }
  const userId = requireUserId(req, res, context)
  if (!userId) {
    return
  }

  const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
  const rawTarget = requestUrl.searchParams.get('url') ?? ''
  const resolveHost = context.resolveMetadataHost ?? resolveHostAddresses
  const limit = context.metadataBodyLimit ?? MAX_METADATA_BODY
  const deadline = createUpstreamDeadline(timeoutMs(context))
  try {
    let target = await withDeadline(validateMetadataTarget(rawTarget, resolveHost), deadline)
    if (!target.ok) {
      sendJson(res, 400, { error: 'FORBIDDEN_TARGET' })
      return
    }

    let response: Response | null = null
    for (let hop = 0; hop <= YANDEX_FETCH_MAX_REDIRECTS; hop += 1) {
      response = await withDeadline(
        dispatchMetadata(context, target, limit, deadline.signal),
        deadline,
      )
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        break
      }
      void response.body?.cancel().catch(() => {})
      if (hop === YANDEX_FETCH_MAX_REDIRECTS) {
        sendJson(res, 400, { error: 'FORBIDDEN_TARGET' })
        return
      }
      const next = await withDeadline(
        nextRedirectTarget(target.url, response.headers.get('location'), resolveHost),
        deadline,
      )
      if (!next.ok) {
        sendJson(res, 400, { error: 'FORBIDDEN_TARGET' })
        return
      }
      target = next
      response = null
    }

    if (!response) {
      sendJson(res, 502, { error: 'UPSTREAM' })
      return
    }
    const payload = await withDeadline(readResponseLimited(response, limit, deadline.signal), deadline)
    if (payload === 'too-large') {
      sendJson(res, 502, { error: 'UPSTREAM' })
      return
    }
    writeUpstream(res, response.status, response.headers.get('content-type'), payload)
  } catch (error) {
    sendUpstreamFailure(res, normalizeUpstreamError(error, deadline.signal))
  } finally {
    deadline.stop()
  }
}

function timeoutMs(context: EdgeContext): number {
  return context.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS
}

function dispatchMetadata(
  context: EdgeContext,
  target: { url: URL; address: string },
  limit: number,
  signal: AbortSignal,
): Promise<Response> {
  const init: RequestInit = {
    method: 'GET',
    redirect: 'manual',
    headers: { Accept: 'application/xml, text/xml, application/json;q=0.5' },
    signal,
  }
  if (context.metadataTransport) {
    return context.metadataTransport(target, init)
  }
  if (context.yandexMetadataUpstream) {
    return context.yandexMetadataUpstream(target.url.toString(), init)
  }
  return fetchPinnedMetadata(target.url, target.address, timeoutMs(context), limit, signal)
}

function sendUpstreamFailure(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.end()
    return
  }
  if (error instanceof UpstreamTimeoutError || (error instanceof Error && error.name === 'TimeoutError')) {
    sendJson(res, 504, { error: 'UPSTREAM_TIMEOUT' })
    return
  }
  if (error instanceof UpstreamTooLargeError) {
    sendJson(res, 502, { error: 'UPSTREAM' })
    return
  }
  sendJson(res, 502, { error: 'UPSTREAM' })
}

function writeUpstream(
  res: ServerResponse,
  status: number,
  contentType: string | null,
  body: Buffer,
): void {
  res.writeHead(status, {
    'Content-Type': contentType ?? 'application/octet-stream',
    'Cache-Control': 'no-store',
    'Content-Length': body.length,
  })
  res.end(body)
}

function readLimited(req: IncomingMessage, max: number): Promise<Buffer | 'too-large'> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > max) {
        resolve('too-large')
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}
