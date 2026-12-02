import type { DatabaseSync } from 'node:sqlite'
import {
  decryptOauthAppCredentials,
  encryptOauthAppCredentials,
  toOauthAppPublicView,
  type StoredOauthAppCredentials,
} from './oauthAppCrypto.ts'
import { createOauthAppRepository } from './oauthAppRepository.ts'
import { YANDEX_PROVIDER_ID, type YandexUpstream } from './yandexSession.ts'

const DEVICE_CODE_URL = 'https://oauth.yandex.ru/device/code'
const TOKEN_URL = 'https://oauth.yandex.ru/token'
const DEFAULT_VERIFY_URL = 'https://oauth.yandex.ru/device'
const MAX_OAUTH_BODY = 16_384

/** Безопасный код ошибки Яндекса — без секретов и произвольного текста. */
export function sanitizeYandexOauthErrorCode(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (!/^[a-z0-9_.-]{1,64}$/i.test(trimmed)) {
    return undefined
  }
  return trimmed
}

export type YandexUpstreamFailure = {
  ok: false
  error: 'UPSTREAM'
  upstreamStatus?: number
  upstreamError?: string
}

/**
 * Привязка device_code → конкретная Swipe auth-сессия.
 * In-memory: после рестарта backend — fail closed (UNKNOWN_DEVICE_CODE).
 */
type DeviceCodeBinding = {
  userId: string
  sessionId: string
  expiresAt: number
  /** Уже успешно обменян / сохранён — повторный poll без upstream. */
  consumed: boolean
  /** Идёт обмен или ждём commit после save. */
  finalizing: boolean
  /** Токен получен от Яндекса, ждём успешного save на сервере. */
  awaitingCommit: boolean
}

const deviceCodeOwners = new Map<string, DeviceCodeBinding>()

function pruneDeviceOwners(now = Date.now()): void {
  for (const [code, meta] of deviceCodeOwners) {
    if (meta.expiresAt <= now) {
      deviceCodeOwners.delete(code)
    }
  }
}

/** Только для тестов. */
export function clearDeviceCodeBindingsForTests(): void {
  deviceCodeOwners.clear()
}

/** Удаляет binding после успешного (или окончательно проваленного) save. */
export function consumeDeviceCodeBinding(deviceCode: string): void {
  deviceCodeOwners.delete(deviceCode)
}

/**
 * Фиксирует, что upstream уже отдал токен: повторный poll блокируется,
 * consume — только после save вызывающей стороной.
 */
export function markDeviceCodeAwaitingCommit(
  deviceCode: string,
  userId: string,
  sessionId: string,
): boolean {
  const binding = deviceCodeOwners.get(deviceCode)
  if (
    !binding ||
    binding.userId !== userId ||
    binding.sessionId !== sessionId ||
    binding.consumed
  ) {
    return false
  }
  binding.awaitingCommit = true
  binding.finalizing = true
  return true
}

export function bindDeviceCodeForSession(input: {
  deviceCode: string
  userId: string
  sessionId: string
  expiresInSec: number
}): void {
  pruneDeviceOwners()
  deviceCodeOwners.set(input.deviceCode, {
    userId: input.userId,
    sessionId: input.sessionId,
    expiresAt: Date.now() + Math.max(1, input.expiresInSec) * 1000,
    consumed: false,
    finalizing: false,
    awaitingCommit: false,
  })
}

function authorizeDevicePoll(
  deviceCode: string,
  userId: string,
  sessionId: string,
):
  | { ok: true; binding: DeviceCodeBinding }
  | {
      ok: false
      error: 'UNKNOWN_DEVICE_CODE' | 'SESSION_MISMATCH' | 'DEVICE_CODE_REUSED'
    } {
  pruneDeviceOwners()
  const binding = deviceCodeOwners.get(deviceCode)
  if (!binding) {
    return { ok: false, error: 'UNKNOWN_DEVICE_CODE' }
  }
  if (binding.userId !== userId || binding.sessionId !== sessionId) {
    return { ok: false, error: 'SESSION_MISMATCH' }
  }
  if (binding.consumed || binding.awaitingCommit) {
    return { ok: false, error: 'DEVICE_CODE_REUSED' }
  }
  return { ok: true, binding }
}

/** Gate для legacy /api/yandex-oauth/token — без upstream при fail-closed; сразу lock. */
export function authorizeLegacyDeviceCode(
  deviceCode: string,
  userId: string,
  sessionId: string,
):
  | { ok: true }
  | {
      ok: false
      status: number
      error: 'UNKNOWN_DEVICE_CODE' | 'SESSION_MISMATCH' | 'DEVICE_CODE_REUSED'
      description: string
    } {
  const auth = authorizeDevicePoll(deviceCode, userId, sessionId)
  if (!auth.ok) {
    return {
      ok: false,
      status: auth.error === 'SESSION_MISMATCH' ? 409 : 400,
      error: auth.error,
      description:
        auth.error === 'UNKNOWN_DEVICE_CODE'
          ? 'Код устарел или сервер перезапущен — начните подключение заново'
          : auth.error === 'DEVICE_CODE_REUSED'
            ? 'Код уже использован'
            : 'OAuth-попытка привязана к другой сессии Swipe Music',
    }
  }
  if (auth.binding.finalizing) {
    return {
      ok: false,
      status: 400,
      error: 'DEVICE_CODE_REUSED',
      description: 'Код уже обменивается',
    }
  }
  auth.binding.finalizing = true
  return { ok: true }
}

export function releaseDeviceCodePollLock(deviceCode: string): void {
  const binding = deviceCodeOwners.get(deviceCode)
  if (binding && !binding.awaitingCommit && !binding.consumed) {
    binding.finalizing = false
  }
}

function completeDeviceFinalize(deviceCode: string, ok: boolean): void {
  const binding = deviceCodeOwners.get(deviceCode)
  if (!binding) {
    return
  }
  if (ok) {
    binding.consumed = true
    binding.finalizing = false
    deviceCodeOwners.delete(deviceCode)
    return
  }
  binding.finalizing = false
}

export type YandexOauthAppInput = {
  clientId: string
  clientSecret?: string
  scope?: string
}

export function parseYandexOauthAppBody(
  body: unknown,
  existing: StoredOauthAppCredentials | null,
):
  | { ok: true; value: StoredOauthAppCredentials }
  | { ok: false; fields: Record<string, string> } {
  if (!body || typeof body !== 'object') {
    return { ok: false, fields: { body: 'Некорректное тело' } }
  }
  const record = body as Record<string, unknown>
  const clientId =
    typeof record.clientId === 'string' ? record.clientId.trim() : ''
  if (!clientId) {
    return { ok: false, fields: { clientId: 'Укажите client_id' } }
  }
  const incomingSecret =
    typeof record.clientSecret === 'string' ? record.clientSecret : ''
  const clientSecret = incomingSecret || existing?.clientSecret || ''
  if (!clientSecret) {
    return { ok: false, fields: { clientSecret: 'Укажите client_secret' } }
  }
  const scope =
    typeof record.scope === 'string' && record.scope.trim()
      ? record.scope.trim()
      : undefined
  return {
    ok: true,
    value: {
      clientId,
      clientSecret,
      ...(scope ? { scope } : {}),
    },
  }
}

export function createYandexOauthAppService(db: DatabaseSync, key: Buffer) {
  const repo = createOauthAppRepository(db)

  function readLegacyUserCredentials(
    userId: string,
  ): StoredOauthAppCredentials | null {
    const row = repo.get(userId, YANDEX_PROVIDER_ID)
    if (!row) {
      return null
    }
    return decryptOauthAppCredentials(key, row.encrypted_credentials)
  }

  function readSharedCredentials(): StoredOauthAppCredentials | null {
    const row = repo.getShared(YANDEX_PROVIDER_ID)
    if (!row) {
      return null
    }
    return decryptOauthAppCredentials(key, row.encrypted_credentials)
  }

  /**
   * Shared OAuth-клиент → fallback на legacy per-user credentials.
   * Per-user строки не удаляем (совместимость).
   */
  function resolveCredentials(
    userId: string,
  ): StoredOauthAppCredentials | null {
    return readSharedCredentials() ?? readLegacyUserCredentials(userId)
  }

  return {
    /**
     * Публичный статус для обычного пользователя: только configured.
     * client_id / secret / preview не отдаём.
     */
    status(userId: string) {
      const credentials = resolveCredentials(userId)
      return {
        configured: credentials != null,
      }
    },

    /** Админ / DEV seed: сохранить общий клиент. */
    saveShared(input: StoredOauthAppCredentials) {
      const now = new Date().toISOString()
      repo.saveShared(
        YANDEX_PROVIDER_ID,
        encryptOauthAppCredentials(key, input),
        now,
      )
      return { configured: true }
    },

    clearShared() {
      repo.deleteShared(YANDEX_PROVIDER_ID)
      return { configured: false }
    },

    /**
     * Legacy: сохранить per-user credentials (не для UI).
     * Нужен тестам совместимости и миграционному пути.
     */
    saveLegacyUser(userId: string, input: StoredOauthAppCredentials) {
      const now = new Date().toISOString()
      repo.save(
        userId,
        YANDEX_PROVIDER_ID,
        encryptOauthAppCredentials(key, input),
        now,
      )
      return toOauthAppPublicView(input)
    },

    credentials(userId: string): StoredOauthAppCredentials | null {
      return resolveCredentials(userId)
    },

    sharedCredentials(): StoredOauthAppCredentials | null {
      return readSharedCredentials()
    },

    /**
     * Credentials для refresh: строго по oauthClientId сессии.
     * Старые сессии без привязки → legacy (подтверждённый миграционный путь),
     * иначе optimistic shared (clientConfirmed=false: shared ≠ доказанный владелец токена).
     * Не подставляем «чужой» клиент, если client_id известен, но секрета нет.
     */
    credentialsForRefresh(
      userId: string,
      oauthClientId?: string | null,
    ): {
      credentials: StoredOauthAppCredentials
      clientConfirmed: boolean
    } | null {
      const shared = readSharedCredentials()
      const legacy = readLegacyUserCredentials(userId)
      const bound = typeof oauthClientId === 'string' ? oauthClientId.trim() : ''
      if (bound) {
        if (shared && shared.clientId === bound) {
          return { credentials: shared, clientConfirmed: true }
        }
        if (legacy && legacy.clientId === bound) {
          return { credentials: legacy, clientConfirmed: true }
        }
        return null
      }
      // Миграция: токен мог быть выдан per-user клиентом до shared.
      if (legacy) {
        return { credentials: legacy, clientConfirmed: true }
      }
      if (shared) {
        // Unbound + только shared — пробуем, но invalid_grant не считать отзывом.
        return { credentials: shared, clientConfirmed: false }
      }
      return null
    },

    async requestDeviceCode(
      userId: string,
      sessionId: string,
      upstream: YandexUpstream,
    ): Promise<
      | {
          ok: true
          value: {
            deviceCode: string
            userCode: string
            verificationUrl: string
            intervalSec: number
            expiresIn: number
          }
        }
      | { ok: false; error: 'OAUTH_APP_REQUIRED' | 'UPSTREAM_TIMEOUT' }
      | YandexUpstreamFailure
    > {
      const credentials = resolveCredentials(userId)
      if (!credentials) {
        return { ok: false, error: 'OAUTH_APP_REQUIRED' }
      }
      const body = new URLSearchParams({
        client_id: credentials.clientId,
        device_id: `swipe-music-${userId.slice(0, 8)}-${Date.now().toString(36)}`,
        device_name: 'SwipeMusic',
      })
      if (credentials.scope) {
        body.set('scope', credentials.scope)
      }
      try {
        const response = await upstream(DEVICE_CODE_URL, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body,
        })
        const text = await readTextLimited(response, MAX_OAUTH_BODY)
        let data: Record<string, unknown> = {}
        if (text) {
          try {
            data = JSON.parse(text) as Record<string, unknown>
          } catch {
            data = {}
          }
        }
        const upstreamError = sanitizeYandexOauthErrorCode(data.error)
        if (!response.ok || !text) {
          return {
            ok: false,
            error: 'UPSTREAM',
            upstreamStatus: response.status,
            ...(upstreamError ? { upstreamError } : {}),
          }
        }
        if (
          typeof data.device_code !== 'string' ||
          typeof data.user_code !== 'string' ||
          typeof data.expires_in !== 'number'
        ) {
          return {
            ok: false,
            error: 'UPSTREAM',
            upstreamStatus: response.status,
            ...(upstreamError ? { upstreamError } : {}),
          }
        }
        bindDeviceCodeForSession({
          deviceCode: data.device_code,
          userId,
          sessionId,
          expiresInSec: data.expires_in,
        })
        return {
          ok: true,
          value: {
            deviceCode: data.device_code,
            userCode: data.user_code,
            verificationUrl:
              typeof data.verification_url === 'string' && data.verification_url
                ? data.verification_url
                : DEFAULT_VERIFY_URL,
            intervalSec: Math.max(
              1,
              typeof data.interval === 'number' ? data.interval : 5,
            ),
            expiresIn: data.expires_in,
          },
        }
      } catch {
        return { ok: false, error: 'UPSTREAM' }
      }
    },

    async pollDeviceToken(
      userId: string,
      sessionId: string,
      deviceCode: string,
      upstream: YandexUpstream,
    ): Promise<
      | {
          ok: true
          value: {
            accessToken: string
            oauthClientId: string
            refreshToken?: string
            expiresIn?: number
            tokenType?: string
          }
        }
      | {
          ok: false
          error:
            | 'OAUTH_APP_REQUIRED'
            | 'VALIDATION'
            | 'UNKNOWN_DEVICE_CODE'
            | 'SESSION_MISMATCH'
            | 'DEVICE_CODE_REUSED'
            | 'authorization_pending'
            | 'slow_down'
            | 'access_denied'
            | 'expired_token'
            | 'UPSTREAM'
          description?: string
        }
    > {
      if (!deviceCode.trim()) {
        return { ok: false, error: 'VALIDATION' }
      }
      const auth = authorizeDevicePoll(deviceCode, userId, sessionId)
      if (!auth.ok) {
        return {
          ok: false,
          error: auth.error,
          description:
            auth.error === 'UNKNOWN_DEVICE_CODE'
              ? 'Код устарел или сервер перезапущен — начните подключение заново'
              : auth.error === 'DEVICE_CODE_REUSED'
                ? 'Код уже использован'
                : 'OAuth-попытка привязана к другой сессии Swipe Music',
        }
      }
      if (auth.binding.finalizing) {
        return {
          ok: false,
          error: 'DEVICE_CODE_REUSED',
          description: 'Код уже обменивается',
        }
      }
      const credentials = resolveCredentials(userId)
      if (!credentials) {
        return { ok: false, error: 'OAUTH_APP_REQUIRED' }
      }
      // Lock на время upstream: параллельный poll не уйдёт в Яндекс повторно.
      auth.binding.finalizing = true
      const body = new URLSearchParams({
        grant_type: 'device_code',
        code: deviceCode,
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
      })
      try {
        const response = await upstream(TOKEN_URL, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body,
        })
        const text = await readTextLimited(response, MAX_OAUTH_BODY)
        if (!text) {
          completeDeviceFinalize(deviceCode, false)
          return { ok: false, error: 'UPSTREAM' }
        }
        const data = JSON.parse(text) as Record<string, unknown>
        const oauthError =
          typeof data.error === 'string' ? data.error : null
        if (
          oauthError === 'authorization_pending' ||
          oauthError === 'slow_down'
        ) {
          completeDeviceFinalize(deviceCode, false)
          return {
            ok: false,
            error: oauthError,
            description:
              typeof data.error_description === 'string'
                ? data.error_description
                : undefined,
          }
        }
        if (
          oauthError === 'access_denied' ||
          oauthError === 'expired_token'
        ) {
          completeDeviceFinalize(deviceCode, true)
          return {
            ok: false,
            error: oauthError,
            description:
              typeof data.error_description === 'string'
                ? data.error_description
                : undefined,
          }
        }
        if (
          !response.ok ||
          typeof data.access_token !== 'string' ||
          !data.access_token
        ) {
          completeDeviceFinalize(deviceCode, false)
          return {
            ok: false,
            error: 'UPSTREAM',
            description:
              typeof data.error_description === 'string'
                ? data.error_description
                : typeof data.error === 'string'
                  ? data.error
                  : undefined,
          }
        }
        // Consume только после save в route — здесь лишь блокируем повторный обмен.
        if (!markDeviceCodeAwaitingCommit(deviceCode, userId, sessionId)) {
          return {
            ok: false,
            error: 'DEVICE_CODE_REUSED',
            description: 'Код уже использован',
          }
        }
        return {
          ok: true,
          value: {
            accessToken: data.access_token,
            oauthClientId: credentials.clientId,
            ...(typeof data.refresh_token === 'string'
              ? { refreshToken: data.refresh_token }
              : {}),
            ...(typeof data.expires_in === 'number'
              ? { expiresIn: data.expires_in }
              : {}),
            ...(typeof data.token_type === 'string'
              ? { tokenType: data.token_type }
              : {}),
          },
        }
      } catch {
        completeDeviceFinalize(deviceCode, false)
        return { ok: false, error: 'UPSTREAM' }
      }
    },
  }
}

async function readTextLimited(
  response: Response,
  limit: number,
): Promise<string | null> {
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > limit) {
    return null
  }
  return buffer.toString('utf8')
}
