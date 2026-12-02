import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import type { AppConfig } from '../config/env.ts'
import {
  createYandexOauthAppService,
} from '../providers/yandexOauthApp.ts'
import {
  createYandexSessionService,
  parseYandexSessionBody,
  type YandexUpstream,
} from '../providers/yandexSession.ts'
import {
  readJsonBody,
  requireSession,
  requireUserId,
  sendJson,
  sessionStillMatches,
} from './currentUser.ts'
import { consumeDeviceCodeBinding } from '../providers/yandexOauthApp.ts'
import {
  createUpstreamDeadline,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  normalizeUpstreamError,
  readResponseLimited,
  UpstreamTimeoutError,
  withDeadline,
} from './pinnedHttps.ts'

export type YandexRouteContext = {
  db: DatabaseSync
  config: AppConfig
  yandexUpstream?: YandexUpstream
  upstreamTimeoutMs?: number
  musicBodyLimit?: number
}

const PREFIX = '/api/yandex-music'
const UPSTREAM_ORIGIN = 'https://api.music.yandex.net'

/**
 * Один ответ api.music.yandex.net.
 * likes/tracks — ссылки на треки, около 200 байт на лайк: 100 тысяч лайков ≈ 20 МиБ.
 * Плейлист приходит целиком, с объектами треков; пачка /tracks — по 50 id, поиск — страница.
 * 32 МиБ хватает на такую библиотеку и плейлист в несколько тысяч треков.
 */
export const MAX_MUSIC_UPSTREAM_BODY = 32 * 1024 * 1024

function upstreamOf(context: YandexRouteContext): YandexUpstream {
  return context.yandexUpstream ?? ((url, init) => fetch(url, init))
}

function requireKey(context: YandexRouteContext, res: ServerResponse): Buffer | null {
  if (!context.config.providerSessionKey) {
    sendJson(res, 500, { error: 'INTERNAL' })
    return null
  }
  return context.config.providerSessionKey
}

export async function handleYandexProviderRequest(
  req: IncomingMessage,
  res: ServerResponse,
  context: YandexRouteContext,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname
  const method = req.method ?? 'GET'
  const allowed = new Set([
    '/api/me/providers/yandex/status',
    '/api/me/providers/yandex/session',
    '/api/me/providers/yandex/oauth-app',
    '/api/me/providers/yandex/device/code',
    '/api/me/providers/yandex/device/token',
  ])
  if (!allowed.has(path)) {
    sendJson(res, 404, { error: 'NOT_FOUND' })
    return
  }

  const session = requireSession(req, res, context)
  if (!session) {
    return
  }
  const { userId, sessionId } = session
  const key = requireKey(context, res)
  if (!key) {
    return
  }
  const service = createYandexSessionService(context.db, key)
  const oauthApp = createYandexOauthAppService(context.db, key)

  if (method === 'GET' && path === '/api/me/providers/yandex/status') {
    sendJson(res, 200, service.status(userId))
    return
  }

  if (method === 'GET' && path === '/api/me/providers/yandex/oauth-app') {
    // Обычному пользователю — только факт наличия общего (или legacy) клиента.
    sendJson(res, 200, oauthApp.status(userId))
    return
  }

  if (method === 'PUT' && path === '/api/me/providers/yandex/oauth-app') {
    // YA-OAUTH-SHARED-01: client_id/secret настраивает только администратор (DEV seed).
    sendJson(res, 403, {
      error: 'FORBIDDEN',
      message: 'OAuth-клиент Яндекса настраивается администратором',
    })
    return
  }

  if (method === 'DELETE' && path === '/api/me/providers/yandex/oauth-app') {
    sendJson(res, 403, {
      error: 'FORBIDDEN',
      message: 'OAuth-клиент Яндекса настраивается администратором',
    })
    return
  }

  if (method === 'POST' && path === '/api/me/providers/yandex/device/code') {
    const result = await oauthApp.requestDeviceCode(
      userId,
      sessionId,
      upstreamOf(context),
    )
    if (!result.ok) {
      if (result.error === 'OAUTH_APP_REQUIRED') {
        sendJson(res, 400, {
          error: 'OAUTH_APP_REQUIRED',
          message: 'OAuth-клиент Яндекса не настроен администратором',
        })
        return
      }
      sendJson(res, 502, {
        error: result.error,
        ...('upstreamStatus' in result && typeof result.upstreamStatus === 'number'
          ? { upstreamStatus: result.upstreamStatus }
          : {}),
        ...('upstreamError' in result && typeof result.upstreamError === 'string'
          ? { upstreamError: result.upstreamError }
          : {}),
      })
      return
    }
    // device_code нужен клиенту для poll; secret на клиент не уходит.
    sendJson(res, 200, result.value)
    return
  }

  if (method === 'POST' && path === '/api/me/providers/yandex/device/token') {
    let body: unknown
    try {
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { error: 'VALIDATION', fields: { body: 'Некорректный JSON' } })
      return
    }
    const deviceCode =
      body &&
      typeof body === 'object' &&
      typeof (body as { deviceCode?: unknown }).deviceCode === 'string'
        ? (body as { deviceCode: string }).deviceCode
        : ''
    const result = await oauthApp.pollDeviceToken(
      userId,
      sessionId,
      deviceCode,
      upstreamOf(context),
    )
    if (!result.ok) {
      if (result.error === 'OAUTH_APP_REQUIRED') {
        sendJson(res, 400, {
          error: 'OAUTH_APP_REQUIRED',
          message: 'OAuth-клиент Яндекса не настроен администратором',
        })
        return
      }
      if (result.error === 'VALIDATION') {
        sendJson(res, 400, { error: 'VALIDATION', fields: { deviceCode: 'Нужен deviceCode' } })
        return
      }
      if (
        result.error === 'SESSION_MISMATCH' ||
        result.error === 'UNKNOWN_DEVICE_CODE' ||
        result.error === 'DEVICE_CODE_REUSED'
      ) {
        sendJson(res, result.error === 'SESSION_MISMATCH' ? 409 : 400, {
          error: result.error,
          ...(result.description ? { description: result.description } : {}),
        })
        return
      }
      if (
        result.error === 'authorization_pending' ||
        result.error === 'slow_down' ||
        result.error === 'access_denied' ||
        result.error === 'expired_token'
      ) {
        sendJson(res, 400, {
          error: result.error,
          ...(result.description ? { description: result.description } : {}),
        })
        return
      }
      sendJson(res, 502, {
        error: 'UPSTREAM',
        ...(result.description ? { description: result.description } : {}),
      })
      return
    }
    // После OAuth upstream — до verify; критическая проверка — внутри save после account/status.
    if (!sessionStillMatches(req, context, session)) {
      consumeDeviceCodeBinding(deviceCode)
      sendJson(res, 409, {
        error: 'SESSION_MISMATCH',
        description: 'Сессия Swipe Music сменилась во время OAuth',
      })
      return
    }
    const saved = await service.save(
      userId,
      {
        accessToken: result.value.accessToken,
        oauthClientId: result.value.oauthClientId,
        ...(result.value.refreshToken
          ? { refreshToken: result.value.refreshToken }
          : {}),
        ...(result.value.expiresIn != null
          ? { expiresAt: Date.now() + result.value.expiresIn * 1000 }
          : {}),
        ...(result.value.tokenType ? { tokenType: result.value.tokenType } : {}),
      },
      upstreamOf(context),
      {
        beforeWrite: () => sessionStillMatches(req, context, session),
      },
    )
    // Consume только после попытки save проверенного токена (успех или окончательный отказ).
    consumeDeviceCodeBinding(deviceCode)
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
    })
    return
  }

  if (method === 'PUT' && path === '/api/me/providers/yandex/session') {
    let body: unknown
    try {
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { error: 'VALIDATION', fields: { body: 'Некорректный JSON' } })
      return
    }
    const parsed = parseYandexSessionBody(body)
    if (!parsed.ok) {
      sendJson(res, 400, { error: 'VALIDATION', fields: parsed.fields })
      return
    }
    const saved = await service.save(
      userId,
      parsed.value,
      upstreamOf(context),
      {
        beforeWrite: () => sessionStillMatches(req, context, session),
      },
    )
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
    sendJson(res, 200, saved.status)
    return
  }

  if (method === 'DELETE' && path === '/api/me/providers/yandex/session') {
    sendJson(res, 200, service.disconnect(userId))
    return
  }

  sendJson(res, 404, { error: 'NOT_FOUND' })
}

export async function handleYandexMusicProxy(
  req: IncomingMessage,
  res: ServerResponse,
  context: YandexRouteContext,
): Promise<void> {
  const userId = requireUserId(req, res, context)
  if (!userId) {
    return
  }
  const key = requireKey(context, res)
  if (!key) {
    return
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const relative = yandexRelativePath(url.pathname)
  if (!relative) {
    sendJson(res, 400, { error: 'VALIDATION' })
    return
  }

  const service = createYandexSessionService(context.db, key)
  const oauthApp = createYandexOauthAppService(context.db, key)
  let accessToken = service.accessToken(userId)
  if (!accessToken) {
    sendJson(res, 401, { error: 'YANDEX_AUTH_REQUIRED' })
    return
  }

  const method = req.method ?? 'GET'
  const deadline = createUpstreamDeadline(context.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS)
  const limit = context.musicBodyLimit ?? MAX_MUSIC_UPSTREAM_BODY
  try {
    let upstreamResponse = await withDeadline(
      upstreamOf(context)(`${UPSTREAM_ORIGIN}${relative}${url.search}`, {
        method,
        headers: {
          Authorization: `OAuth ${accessToken}`,
          Accept: 'application/json',
        },
        signal: deadline.signal,
      }),
      deadline,
    )

    if (upstreamResponse.status === 401) {
      void upstreamResponse.body?.cancel().catch(() => {})
      const boundClientId = service.readSession(userId)?.oauthClientId
      const picked = oauthApp.credentialsForRefresh(userId, boundClientId)
      const refreshed = await service.tryRefresh(
        userId,
        picked
          ? {
              clientId: picked.credentials.clientId,
              clientSecret: picked.credentials.clientSecret,
            }
          : null,
        oauthUpstreamForRefresh(context),
        { clientConfirmed: picked?.clientConfirmed ?? false },
      )
      if (refreshed.ok) {
        accessToken = refreshed.accessToken
        upstreamResponse = await withDeadline(
          upstreamOf(context)(`${UPSTREAM_ORIGIN}${relative}${url.search}`, {
            method,
            headers: {
              Authorization: `OAuth ${accessToken}`,
              Accept: 'application/json',
            },
            signal: deadline.signal,
          }),
          deadline,
        )
      } else if (refreshed.fatal) {
        // invalid_grant при подтверждённом OAuth-клиенте — отзыв refresh_token.
        service.invalidate(userId)
        sendJson(res, 401, {
          error: 'YANDEX_AUTH_REQUIRED',
          reason: 'REVOKED',
        })
        return
      } else if (
        refreshed.reason === 'NO_REFRESH_TOKEN' ||
        refreshed.reason === 'OAUTH_APP_REQUIRED' ||
        refreshed.reason === 'invalid_client' ||
        refreshed.reason === 'unauthorized_client' ||
        refreshed.reason === 'invalid_grant'
      ) {
        // Нет клиента / soft invalid_grant (unconfirmed shared) ≠ стирать подключение.
        sendJson(res, 401, {
          error: 'YANDEX_AUTH_REQUIRED',
          soft: true,
          reason: 'REAUTH_REQUIRED',
        })
        return
      } else {
        // Временная/сетевая ошибка refresh — сессию не удаляем.
        sendJson(res, 401, {
          error: 'YANDEX_AUTH_REQUIRED',
          soft: true,
          reason: 'TEMPORARY',
        })
        return
      }
      if (upstreamResponse.status === 401) {
        void upstreamResponse.body?.cancel().catch(() => {})
        // После успешного refresh снова 401 — сильный сигнал отзыва.
        service.invalidate(userId)
        sendJson(res, 401, {
          error: 'YANDEX_AUTH_REQUIRED',
          reason: 'REVOKED',
        })
        return
      }
    }

    const payload = await withDeadline(
      readResponseLimited(upstreamResponse, limit, deadline.signal),
      deadline,
    )
    if (payload === 'too-large') {
      sendJson(res, 502, { error: 'UPSTREAM' })
      return
    }
    const text = payload.toString('utf8').split(accessToken).join('[redacted]')
    const contentType = upstreamResponse.headers.get('content-type') ?? 'application/json; charset=utf-8'
    res.writeHead(upstreamResponse.status, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(text),
    })
    res.end(text)
  } catch (error) {
    if (res.headersSent) {
      res.end()
      return
    }
    const normalized = normalizeUpstreamError(error, deadline.signal)
    if (normalized instanceof UpstreamTimeoutError) {
      sendJson(res, 504, { error: 'UPSTREAM_TIMEOUT' })
      return
    }
    // Сетевой сбой upstream — не invalidate.
    sendJson(res, 502, { error: 'UPSTREAM' })
  } finally {
    deadline.stop()
  }
}

function oauthUpstreamForRefresh(context: YandexRouteContext): YandexUpstream {
  return context.yandexUpstream ?? ((url, init) => fetch(url, init))
}

function yandexRelativePath(pathname: string): string | null {
  if (!pathname.startsWith(PREFIX)) {
    return null
  }
  const relative = pathname.slice(PREFIX.length) || '/'
  if (!relative.startsWith('/') || relative.includes('..') || relative.includes('\\')) {
    return null
  }
  return relative
}
