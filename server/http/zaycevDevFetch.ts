import type { IncomingMessage, ServerResponse } from 'node:http'
import { isTrustedProxyPeer } from './clientIp.ts'
import { sendJson } from './currentUser.ts'
import {
  isForbiddenAddress,
  resolveHostAddresses,
  type HostResolver,
} from './yandexFetchPolicy.ts'

const MAX_HTML_BYTES = 2_000_000
const ALLOWED_HOSTS = new Set([
  'zaycev.net',
  'www.zaycev.net',
  'm.zaycev.net',
])

export type ZaycevDevFetchContext = {
  nodeEnv: string
  resolveHost?: HostResolver
  upstream?: (url: string, init?: RequestInit) => Promise<Response>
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

/**
 * DEV-only HTML proxy for Zaycev public pages (search/track).
 * Production (`NODE_ENV=production`) → 404.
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

  const upstream = context.upstream ?? ((url, init) => fetch(url, init))
  let response: Response
  try {
    response = await upstream(validated.url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent':
          'Mozilla/5.0 (compatible; SwipeMusicDevZaycev/0.1; +local-dev)',
      },
      redirect: 'follow',
    })
  } catch {
    sendJson(res, 502, { error: 'UPSTREAM_NETWORK' })
    return
  }

  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > MAX_HTML_BYTES) {
    sendJson(res, 502, { error: 'UPSTREAM_TOO_LARGE' })
    return
  }

  res.writeHead(response.status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Swipe-Zaycev-Dev': '1',
  })
  res.end(buffer)
}
