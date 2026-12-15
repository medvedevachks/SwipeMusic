import type { IncomingMessage, ServerResponse } from 'node:http'
import { isTrustedProxyPeer } from './clientIp.ts'
import { sendJson } from './currentUser.ts'
import {
  isForbiddenAddress,
  resolveHostAddresses,
  type HostResolver,
} from './yandexFetchPolicy.ts'

const MAX_HTML_BYTES = 2_000_000
const FETCH_TIMEOUT_MS = 12_000
const MAX_REDIRECTS = 4
const ALLOWED_HOSTS = new Set([
  'zaycev.net',
  'www.zaycev.net',
  'm.zaycev.net',
])

export type ZaycevDevFetchContext = {
  nodeEnv: string
  resolveHost?: HostResolver
  upstream?: (url: string, init?: RequestInit) => Promise<Response>
  timeoutMs?: number
  maxBytes?: number
}

function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, '')
}

function isAllowedZaycevHost(hostname: string): boolean {
  const host = normalizeHost(hostname)
  if (ALLOWED_HOSTS.has(host)) {
    return true
  }
  return host.endsWith('.zaycev.net')
}

export async function validateZaycevHtmlTarget(
  raw: string,
  resolveHost: HostResolver = resolveHostAddresses,
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, error: 'INVALID_URL' }
  }
  if (url.protocol !== 'https:') {
    return { ok: false, error: 'HTTPS_REQUIRED' }
  }
  if (url.port !== '' && url.port !== '443') {
    return { ok: false, error: 'PORT_FORBIDDEN' }
  }
  if (url.username || url.password) {
    return { ok: false, error: 'USERINFO_FORBIDDEN' }
  }
  if (!isAllowedZaycevHost(url.hostname)) {
    return { ok: false, error: 'HOST_FORBIDDEN' }
  }
  let addresses: string[]
  try {
    addresses = await resolveHost(url.hostname)
  } catch {
    return { ok: false, error: 'DNS_FAILED' }
  }
  if (addresses.length === 0 || addresses.some((a) => isForbiddenAddress(a))) {
    return { ok: false, error: 'ADDRESS_FORBIDDEN' }
  }
  return { ok: true, url }
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const name = (error as { name?: string }).name
  return name === 'AbortError' || name === 'TimeoutError'
}

async function readLimitedBody(
  response: Response,
  maxBytes: number,
  deadline: number,
): Promise<
  { ok: true; body: Buffer } | { ok: false; error: 'UPSTREAM_TOO_LARGE' | 'UPSTREAM_NETWORK' | 'UPSTREAM_TIMEOUT' }
> {
  if (Date.now() >= deadline) {
    await response.body?.cancel().catch(() => undefined)
    return { ok: false, error: 'UPSTREAM_TIMEOUT' }
  }
  const declared = response.headers.get('content-length')
  if (declared !== null) {
    const size = Number(declared)
    if (!Number.isFinite(size) || size < 0 || size > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false, error: 'UPSTREAM_TOO_LARGE' }
    }
  }
  if (!response.body) {
    return { ok: true, body: Buffer.alloc(0) }
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      if (Date.now() >= deadline) {
        await reader.cancel().catch(() => undefined)
        return { ok: false, error: 'UPSTREAM_TIMEOUT' }
      }
      const step = await reader.read()
      if (step.done) {
        break
      }
      total += step.value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return { ok: false, error: 'UPSTREAM_TOO_LARGE' }
      }
      chunks.push(Buffer.from(step.value))
    }
  } catch {
    return { ok: false, error: 'UPSTREAM_NETWORK' }
  }
  return { ok: true, body: Buffer.concat(chunks) }
}

function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const fail = () => {
      const error = new Error('timeout')
      error.name = 'TimeoutError'
      reject(error)
    }
    if (signal.aborted) {
      fail()
      return
    }
    signal.addEventListener('abort', fail, { once: true })
  })
}

async function fetchZaycevPage(
  start: URL,
  context: ZaycevDevFetchContext,
  deadline: number,
): Promise<{ ok: true; response: Response } | { ok: false; error: string }> {
  const resolveHost = context.resolveHost ?? resolveHostAddresses
  const upstream = context.upstream ?? ((url, init) => fetch(url, init))
  let current = start
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const validated = await validateZaycevHtmlTarget(current.toString(), resolveHost)
    if (!validated.ok) {
      return validated
    }
    current = validated.url
    const left = deadline - Date.now()
    if (left <= 0) {
      return { ok: false, error: 'UPSTREAM_TIMEOUT' }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), left)
    let response: Response
    try {
      response = await Promise.race([
        upstream(current.toString(), {
          method: 'GET',
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            'User-Agent':
              'Mozilla/5.0 (compatible; SwipeMusicDevZaycev/0.1; +local-dev)',
          },
          redirect: 'manual',
          signal: controller.signal,
        }),
        rejectOnAbort(controller.signal),
      ])
    } catch (error) {
      if (isAbortError(error)) {
        return { ok: false, error: 'UPSTREAM_TIMEOUT' }
      }
      return { ok: false, error: 'UPSTREAM_NETWORK' }
    } finally {
      clearTimeout(timer)
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) {
        return { ok: false, error: 'REDIRECT_MISSING' }
      }
      if (hop === MAX_REDIRECTS) {
        return { ok: false, error: 'REDIRECT_LIMIT' }
      }
      try {
        current = new URL(location, current)
      } catch {
        return { ok: false, error: 'INVALID_URL' }
      }
      continue
    }

    if (response.url && response.url !== current.toString()) {
      const finalCheck = await validateZaycevHtmlTarget(response.url, resolveHost)
      if (!finalCheck.ok) {
        await response.body?.cancel().catch(() => undefined)
        return finalCheck
      }
    }
    return { ok: true, response }
  }
  return { ok: false, error: 'REDIRECT_LIMIT' }
}

function proxyStatus(error: string): number {
  if (error === 'UPSTREAM_TIMEOUT') {
    return 504
  }
  if (error === 'UPSTREAM_TOO_LARGE' || error === 'UPSTREAM_NETWORK') {
    return 502
  }
  return 400
}

/**
 * DEV-only HTML proxy for Zaycev public pages (search/track).
 * Production (`NODE_ENV=production`) → 404.
 * Each redirect hop and the final URL are checked before the body is kept.
 */
export async function handleZaycevDevHtmlFetch(
  req: IncomingMessage,
  res: ServerResponse,
  context: ZaycevDevFetchContext,
): Promise<void> {
  if (context.nodeEnv === 'production') {
    sendJson(res, 404, { error: 'NOT_FOUND' })
    return
  }
  if (!isTrustedProxyPeer(req.socket?.remoteAddress)) {
    sendJson(res, 403, { error: 'LOOPBACK_ONLY' })
    return
  }
  if ((req.method ?? 'GET') !== 'GET') {
    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' })
    return
  }

  const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
  const targetRaw = requestUrl.searchParams.get('url')
  if (!targetRaw) {
    sendJson(res, 400, { error: 'URL_REQUIRED' })
    return
  }

  const validated = await validateZaycevHtmlTarget(
    targetRaw,
    context.resolveHost,
  )
  if (!validated.ok) {
    sendJson(res, 400, { error: validated.error })
    return
  }

  const deadline = Date.now() + (context.timeoutMs ?? FETCH_TIMEOUT_MS)
  const fetched = await fetchZaycevPage(validated.url, context, deadline)
  if (!fetched.ok) {
    sendJson(res, proxyStatus(fetched.error), { error: fetched.error })
    return
  }

  const limited = await readLimitedBody(
    fetched.response,
    context.maxBytes ?? MAX_HTML_BYTES,
    deadline,
  )
  if (!limited.ok) {
    sendJson(res, proxyStatus(limited.error), { error: limited.error })
    return
  }
  const buffer = limited.body

  res.writeHead(fetched.response.status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Swipe-Zaycev-Dev': '1',
  })
  res.end(buffer)
}
