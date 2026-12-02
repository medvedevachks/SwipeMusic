import type { DatabaseSync } from 'node:sqlite'
import { createProviderConnectionRepository } from './connectionRepository.ts'
import {
  decryptProviderSession,
  encryptProviderSession,
  type StoredProviderSession,
} from './sessionCrypto.ts'

export const YANDEX_PROVIDER_ID = 'yandex-music'
const YANDEX_ACCOUNT_STATUS = 'https://api.music.yandex.net/account/status'

export type YandexUpstream = (url: string, init: RequestInit) => Promise<Response>

export type YandexPublicStatus = {
  connected: boolean
  displayName?: string | null
  hasPlus?: boolean
  uid?: number | null
}

export type YandexSessionInput = {
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  tokenType?: string
  /** client_id, которым выдан токен (не секрет). */
  oauthClientId?: string
}

export function parseYandexSessionBody(
  body: unknown,
): { ok: true; value: YandexSessionInput } | { ok: false; fields: Record<string, string> } {
  if (!body || typeof body !== 'object') {
    return { ok: false, fields: { body: 'Некорректное тело' } }
  }
  const record = body as Record<string, unknown>
  if (typeof record.accessToken !== 'string' || record.accessToken.trim().length === 0) {
    return { ok: false, fields: { accessToken: 'Нужен accessToken' } }
  }
  const value: YandexSessionInput = {
    accessToken: record.accessToken,
  }
  if (typeof record.refreshToken === 'string' && record.refreshToken.length > 0) {
    value.refreshToken = record.refreshToken
  }
  if (typeof record.expiresAt === 'number' && Number.isFinite(record.expiresAt)) {
    value.expiresAt = record.expiresAt
  }
  if (typeof record.tokenType === 'string' && record.tokenType.length > 0) {
    value.tokenType = record.tokenType
  }
  // oauthClientId задаёт только Device Flow / refresh — не из клиентского PUT.
  return { ok: true, value }
}

export function toPublicStatus(session: StoredProviderSession | null): YandexPublicStatus {
  if (!session) {
    return { connected: false }
  }
  return {
    connected: true,
    displayName: session.displayName,
    hasPlus: session.hasPlus,
    uid: session.uid,
  }
}

export async function verifyYandexAccessToken(
  accessToken: string,
  upstream: YandexUpstream,
): Promise<
  | { ok: true; profile: Pick<StoredProviderSession, 'displayName' | 'hasPlus' | 'uid'> }
  | { ok: false }
> {
  let response: Response
  try {
    response = await upstream(YANDEX_ACCOUNT_STATUS, {
      method: 'GET',
      headers: {
        Authorization: `OAuth ${accessToken}`,
        Accept: 'application/json',
      },
    })
  } catch {
    return { ok: false }
  }
  if (!response.ok) {
    return { ok: false }
  }
  try {
    return { ok: true, profile: readProfile(await response.json()) }
  } catch {
    return { ok: false }
  }
}

/** Опции save: beforeWrite вызывается после account/status и сразу перед SQLite. */
export type YandexSaveOptions = {
  beforeWrite?: () => boolean
}

export type YandexSaveResult =
  | { ok: true; status: YandexPublicStatus }
  | { ok: false; reason: 'VERIFY_FAILED' | 'SESSION_MISMATCH' }

function readProfile(payload: unknown): Pick<StoredProviderSession, 'displayName' | 'hasPlus' | 'uid'> {
  const root =
    payload && typeof payload === 'object' && 'result' in payload
      ? (payload as { result?: unknown }).result
      : payload
  const record = root && typeof root === 'object' ? (root as Record<string, unknown>) : {}
  const account =
    record.account && typeof record.account === 'object'
      ? (record.account as Record<string, unknown>)
      : {}
  const plus =
    record.plus && typeof record.plus === 'object'
      ? (record.plus as Record<string, unknown>)
      : {}
  const displayName =
    typeof account.displayName === 'string'
      ? account.displayName
      : typeof account.login === 'string'
        ? account.login
        : null
  const uid = typeof account.uid === 'number' && Number.isFinite(account.uid) ? account.uid : null
  return {
    displayName,
    hasPlus: plus.hasPlus === true,
    uid,
  }
}

export function createYandexSessionService(db: DatabaseSync, key: Buffer) {
  const connections = createProviderConnectionRepository(db)

  function read(userId: string): StoredProviderSession | null {
    const row = connections.get(userId, YANDEX_PROVIDER_ID)
    if (!row) {
      return null
    }
    return decryptProviderSession(key, row.encrypted_session)
  }

  return {
    status(userId: string): YandexPublicStatus {
      return toPublicStatus(read(userId))
    },

    async save(
      userId: string,
      input: YandexSessionInput,
      upstream: YandexUpstream,
      options?: YandexSaveOptions,
    ): Promise<YandexSaveResult> {
      const verified = await verifyYandexAccessToken(input.accessToken, upstream)
      if (!verified.ok) {
        return { ok: false, reason: 'VERIFY_FAILED' }
      }
      // После async account/status — ещё раз исходная Swipe-сессия перед записью.
      if (options?.beforeWrite && !options.beforeWrite()) {
        return { ok: false, reason: 'SESSION_MISMATCH' }
      }
      const previous = read(userId)
      const oauthClientId =
        input.oauthClientId?.trim() || previous?.oauthClientId || undefined
      const stored: StoredProviderSession = {
        accessToken: input.accessToken,
        ...(input.refreshToken ? { refreshToken: input.refreshToken } : {}),
        ...(input.expiresAt != null ? { expiresAt: input.expiresAt } : {}),
        ...(input.tokenType ? { tokenType: input.tokenType } : {}),
        displayName: verified.profile.displayName,
        hasPlus: verified.profile.hasPlus,
        uid: verified.profile.uid,
        ...(oauthClientId ? { oauthClientId } : {}),
      }
      connections.save(
        userId,
        YANDEX_PROVIDER_ID,
        encryptProviderSession(key, stored),
        new Date().toISOString(),
      )
      return { ok: true, status: toPublicStatus(stored) }
    },

    disconnect(userId: string): YandexPublicStatus {
      connections.delete(userId, YANDEX_PROVIDER_ID)
      return { connected: false }
    },

    accessToken(userId: string): string | null {
      return read(userId)?.accessToken ?? null
    },

    invalidate(userId: string): void {
      connections.delete(userId, YANDEX_PROVIDER_ID)
    },

    /** Текущая зашифрованная сессия (для выбора OAuth-клиента при refresh). */
    readSession(userId: string): StoredProviderSession | null {
      return read(userId)
    },

    /**
     * Попытка refresh. Не удаляет сессию при сетевой ошибке.
     * fatal=true только при invalid_grant и подтверждённом OAuth-клиенте.
     * invalid_client / unauthorized_client — soft: возможное несовпадение OAuth-клиента.
     * clientConfirmed=false (unbound + shared guess) → invalid_grant тоже soft.
     */
    async tryRefresh(
      userId: string,
      credentials: { clientId: string; clientSecret: string } | null,
      upstream: YandexUpstream,
      options?: { clientConfirmed?: boolean },
    ): Promise<
      | { ok: true; accessToken: string }
      | { ok: false; fatal: boolean; reason: string }
    > {
      const current = read(userId)
      if (!current?.refreshToken) {
        return { ok: false, fatal: false, reason: 'NO_REFRESH_TOKEN' }
      }
      if (!credentials) {
        return { ok: false, fatal: false, reason: 'OAUTH_APP_REQUIRED' }
      }
      const clientConfirmed = options?.clientConfirmed !== false
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: current.refreshToken,
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
      })
      let response: Response
      try {
        response = await upstream('https://oauth.yandex.ru/token', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body,
        })
      } catch {
        return { ok: false, fatal: false, reason: 'NETWORK' }
      }
      let payload: Record<string, unknown> = {}
      try {
        payload = (await response.json()) as Record<string, unknown>
      } catch {
        return { ok: false, fatal: false, reason: 'UPSTREAM' }
      }
      const oauthError = typeof payload.error === 'string' ? payload.error : null
      if (oauthError === 'invalid_grant') {
        return {
          ok: false,
          fatal: clientConfirmed,
          reason: oauthError,
        }
      }
      // Несовпадение OAuth-клиента ≠ отзыв пользовательского токена.
      if (
        oauthError === 'invalid_client' ||
        oauthError === 'unauthorized_client'
      ) {
        return { ok: false, fatal: false, reason: oauthError }
      }
      if (
        !response.ok ||
        typeof payload.access_token !== 'string' ||
        !payload.access_token
      ) {
        return { ok: false, fatal: false, reason: oauthError ?? 'UPSTREAM' }
      }
      const stored: StoredProviderSession = {
        ...current,
        accessToken: payload.access_token,
        ...(typeof payload.refresh_token === 'string' && payload.refresh_token
          ? { refreshToken: payload.refresh_token }
          : {}),
        ...(typeof payload.expires_in === 'number'
          ? { expiresAt: Date.now() + payload.expires_in * 1000 }
          : {}),
        ...(typeof payload.token_type === 'string'
          ? { tokenType: payload.token_type }
          : {}),
        // Закрепляем client_id, которым успешно обновили токен.
        oauthClientId: credentials.clientId,
      }
      connections.save(
        userId,
        YANDEX_PROVIDER_ID,
        encryptProviderSession(key, stored),
        new Date().toISOString(),
      )
      return { ok: true, accessToken: stored.accessToken }
    },
  }
}
