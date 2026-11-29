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

/**
 * Привязка device_code → Swipe userId на время Device Flow.
 * На уровне модуля: createYandexOauthAppService создаётся на каждый HTTP-запрос.
 */
const deviceCodeOwners = new Map<string, { userId: string; expiresAt: number }>()

function pruneDeviceOwners(now = Date.now()): void {
  for (const [code, meta] of deviceCodeOwners) {
    if (meta.expiresAt <= now) {
      deviceCodeOwners.delete(code)
    }
  }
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

  function readCredentials(userId: string): StoredOauthAppCredentials | null {
    const row = repo.get(userId, YANDEX_PROVIDER_ID)
    if (!row) {
      return null
    }
    return decryptOauthAppCredentials(key, row.encrypted_credentials)
  }

  return {
    status(userId: string) {
      return toOauthAppPublicView(readCredentials(userId))
    },

    save(userId: string, input: StoredOauthAppCredentials) {
      const now = new Date().toISOString()
      repo.save(
        userId,
        YANDEX_PROVIDER_ID,
        encryptOauthAppCredentials(key, input),
        now,
      )
      return toOauthAppPublicView(input)
    },

    clear(userId: string) {
      repo.delete(userId, YANDEX_PROVIDER_ID)
      return toOauthAppPublicView(null)
    },

    credentials(userId: string): StoredOauthAppCredentials | null {
      return readCredentials(userId)
    },

    async requestDeviceCode(
      userId: string,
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
      | { ok: false; error: 'OAUTH_APP_REQUIRED' | 'UPSTREAM' | 'UPSTREAM_TIMEOUT' }
    > {
      const credentials = readCredentials(userId)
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
        if (!response.ok || !text) {
          return { ok: false, error: 'UPSTREAM' }
        }
        const data = JSON.parse(text) as Record<string, unknown>
        if (
          typeof data.device_code !== 'string' ||
          typeof data.user_code !== 'string' ||
          typeof data.expires_in !== 'number'
        ) {
          return { ok: false, error: 'UPSTREAM' }
        }
        pruneDeviceOwners()
        deviceCodeOwners.set(data.device_code, {
          userId,
          expiresAt: Date.now() + Math.max(1, data.expires_in) * 1000,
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
      deviceCode: string,
      upstream: YandexUpstream,
    ): Promise<
      | {
          ok: true
          value: {
            accessToken: string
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
            | 'SESSION_MISMATCH'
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
      pruneDeviceOwners()
      const owner = deviceCodeOwners.get(deviceCode)
      if (owner && owner.userId !== userId) {
        return {
          ok: false,
          error: 'SESSION_MISMATCH',
          description: 'OAuth-попытка привязана к другой сессии Swipe Music',
        }
      }
      const credentials = readCredentials(userId)
      if (!credentials) {
        return { ok: false, error: 'OAUTH_APP_REQUIRED' }
      }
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
          return { ok: false, error: 'UPSTREAM' }
        }
        const data = JSON.parse(text) as Record<string, unknown>
        const oauthError =
          typeof data.error === 'string' ? data.error : null
        if (
          oauthError === 'authorization_pending' ||
          oauthError === 'slow_down' ||
          oauthError === 'access_denied' ||
          oauthError === 'expired_token'
        ) {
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
        deviceCodeOwners.delete(deviceCode)
        return {
          ok: true,
          value: {
            accessToken: data.access_token,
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
