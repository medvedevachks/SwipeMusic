import type { YandexPublicProfile } from './sessionClient.ts'
import type { YandexDeviceCode } from './types.ts'

/** Успех Device Flow после server-side save: токены на backend, во frontend только профиль. */
export type YandexDeviceAuthConnected = {
  connected: true
  profile: YandexPublicProfile
}

function logAuth(message: string, detail?: string): void {
  // Не тянем Vite-only import.meta.env — модуль должен работать и в node:test.
  if (detail) {
    void detail
  }
  void message
}

export type YandexDeviceAuthStatus =
  | 'idle'
  | 'requesting_code'
  | 'authorization_pending'
  | 'slow_down'
  | 'access_denied'
  | 'expired_token'
  | 'network_error'
  | 'oauth_app_required'
  | 'success'
  | 'cancelled'

export type YandexDeviceAuthStatusEvent = {
  status: YandexDeviceAuthStatus
  message: string
  userCode?: string
  verificationUrl?: string
  expiresAt?: number
  intervalMs?: number
}

export type YandexDeviceAuthHttp = (
  url: string,
  init?: RequestInit,
) => Promise<Response>

export type YandexDeviceAuthEndpoints = {
  deviceCode: string
  deviceToken: string
}

const DEFAULT_ENDPOINTS: YandexDeviceAuthEndpoints = {
  deviceCode: '/api/me/providers/yandex/device/code',
  deviceToken: '/api/me/providers/yandex/device/token',
}

const DEFAULT_TIMEOUT_MS = 20_000

function redact(value: string): string {
  if (value.length <= 8) {
    return '[redacted]'
  }
  return `${value.slice(0, 4)}…`
}

async function fetchWithTimeout(
  http: YandexDeviceAuthHttp,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) {
      controller.abort()
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await http(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

function abortedError(): Error {
  return new Error('Yandex OAuth aborted')
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortedError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Device Authorization Grant для Яндекс OAuth.
 * client_id/client_secret живут только на сервере в защищённой БД.
 */
export class YandexDeviceAuth {
  private readonly http: YandexDeviceAuthHttp
  private readonly endpoints: YandexDeviceAuthEndpoints
  private readonly timeoutMs: number
  private abort: AbortController | null = null

  constructor(options?: {
    http?: YandexDeviceAuthHttp
    endpoints?: Partial<YandexDeviceAuthEndpoints>
    timeoutMs?: number
  }) {
    this.http = options?.http ?? fetch
    this.endpoints = {
      ...DEFAULT_ENDPOINTS,
      ...options?.endpoints,
    }
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  cancel(): void {
    this.abort?.abort()
    this.abort = null
  }

  async requestDeviceCode(
    signal?: AbortSignal,
  ): Promise<YandexDeviceCode> {
    logAuth('request device code')
    let response: Response
    try {
      response = await fetchWithTimeout(
        this.http,
        this.endpoints.deviceCode,
        {
          method: 'POST',
          credentials: 'include',
          headers: { Accept: 'application/json' },
        },
        this.timeoutMs,
        signal,
      )
    } catch (error) {
      if (
        (error instanceof Error && error.message.includes('aborted')) ||
        (error instanceof DOMException && error.name === 'AbortError')
      ) {
        throw abortedError()
      }
      throw new Error('Сеть недоступна. Проверьте соединение и повторите.')
    }

    const body = await readJson(response)
    if (response.status === 400 && body?.error === 'OAUTH_APP_REQUIRED') {
      throw Object.assign(
        new Error('OAuth-клиент Яндекса не настроен администратором'),
        {
        code: 'oauth_app_required' as const,
      })
    }
    if (!response.ok) {
      logAuth('device code failed', `HTTP ${response.status}`)
      throw new Error(`Не удалось получить код устройства (HTTP ${response.status})`)
    }
    if (
      typeof body?.deviceCode !== 'string' ||
      typeof body?.userCode !== 'string' ||
      typeof body?.expiresIn !== 'number'
    ) {
      throw new Error('Некорректный ответ device/code')
    }
    logAuth('device code received', redact(body.userCode))
    return {
      deviceCode: body.deviceCode,
      userCode: body.userCode,
      verificationUrl:
        typeof body.verificationUrl === 'string' && body.verificationUrl
          ? body.verificationUrl
          : 'https://oauth.yandex.ru/device',
      intervalSec: Math.max(
        1,
        typeof body.intervalSec === 'number' ? body.intervalSec : 5,
      ),
      expiresIn: body.expiresIn,
    }
  }

  async pollToken(
    deviceCode: string,
    intervalSec: number,
    expiresIn: number,
    onStatus?: (event: YandexDeviceAuthStatusEvent) => void,
    externalSignal?: AbortSignal,
  ): Promise<YandexDeviceAuthConnected> {
    if (!this.abort || this.abort.signal.aborted) {
      this.abort = new AbortController()
    }
    const signal = this.abort.signal
    const onExternalAbort = () => this.cancel()
    if (externalSignal) {
      if (externalSignal.aborted) {
        this.cancel()
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true })
      }
    }

    const expiresAt = Date.now() + expiresIn * 1000
    // intervalSec=0 допустим в тестах; в проде Яндекс обычно ≥1с.
    let intervalMs = Math.max(0, intervalSec * 1000)

    const emit = (
      status: YandexDeviceAuthStatus,
      message: string,
      extra?: Partial<YandexDeviceAuthStatusEvent>,
    ) => {
      onStatus?.({
        status,
        message,
        expiresAt,
        intervalMs,
        ...extra,
      })
    }

    emit('authorization_pending', 'Ожидаем подтверждения…')

    try {
      while (Date.now() < expiresAt) {
        if (signal.aborted) {
          emit('cancelled', 'Ожидание отменено')
          throw new Error('Yandex OAuth aborted')
        }
        await sleep(intervalMs, signal)

        let response: Response
        try {
          response = await fetchWithTimeout(
            this.http,
            this.endpoints.deviceToken,
            {
              method: 'POST',
              credentials: 'include',
              headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ deviceCode }),
            },
            this.timeoutMs,
            signal,
          )
        } catch (error) {
          if (
            (error instanceof Error && error.message.includes('aborted')) ||
            (error instanceof DOMException && error.name === 'AbortError')
          ) {
            emit('cancelled', 'Ожидание отменено')
            throw abortedError()
          }
          emit('network_error', 'Сеть недоступна. Повторяем…')
          continue
        }

        const body = await readJson(response)
        const errorCode =
          typeof body?.error === 'string' ? body.error : null

        if (errorCode === 'authorization_pending') {
          emit('authorization_pending', 'Ожидаем подтверждения…')
          continue
        }
        if (errorCode === 'slow_down') {
          intervalMs += 1000
          emit('slow_down', 'Яндекс просит подождать дольше…', { intervalMs })
          continue
        }
        if (errorCode === 'access_denied') {
          emit('access_denied', 'Доступ отклонён пользователем')
          throw Object.assign(new Error('Доступ отклонён пользователем'), {
            code: 'access_denied' as const,
          })
        }
        if (errorCode === 'expired_token') {
          emit('expired_token', 'Код истёк')
          throw Object.assign(new Error('Код истёк'), {
            code: 'expired_token' as const,
          })
        }
        if (errorCode === 'OAUTH_APP_REQUIRED') {
          emit(
            'oauth_app_required',
            'OAuth-клиент Яндекса не настроен администратором',
          )
          throw Object.assign(
            new Error('OAuth-клиент Яндекса не настроен администратором'),
            {
            code: 'oauth_app_required' as const,
          })
        }
        if (errorCode === 'SESSION_MISMATCH' || response.status === 409) {
          emit('cancelled', 'Сессия Swipe Music сменилась')
          throw Object.assign(
            new Error('Сессия Swipe Music сменилась во время OAuth'),
            { code: 'session_mismatch' as const },
          )
        }
        if (
          errorCode === 'UNKNOWN_DEVICE_CODE' ||
          errorCode === 'DEVICE_CODE_REUSED'
        ) {
          emit('expired_token', 'Код недействителен — начните заново')
          throw Object.assign(
            new Error(
              errorCode === 'DEVICE_CODE_REUSED'
                ? 'Код уже использован'
                : 'Код устарел или сервер перезапущен — начните подключение заново',
            ),
            { code: errorCode.toLowerCase() as 'unknown_device_code' | 'device_code_reused' },
          )
        }
        if (response.ok && body?.connected === true) {
          if (
            typeof body.accessToken === 'string' ||
            typeof body.refreshToken === 'string'
          ) {
            throw new Error('Сервер вернул токены во frontend — отказ')
          }
          logAuth('device connected (server-side session)')
          emit('success', 'Подключено')
          return {
            connected: true,
            profile: {
              displayName:
                typeof body.displayName === 'string' ? body.displayName : null,
              hasPlus: body.hasPlus === true,
              uid: typeof body.uid === 'number' && Number.isFinite(body.uid) ? body.uid : null,
            },
          }
        }

        const detail =
          typeof body?.description === 'string'
            ? body.description
            : `HTTP ${response.status}`
        logAuth('device token failed', detail.slice(0, 200))
        throw new Error(detail || 'Не удалось завершить подключение Яндекса')
      }

      emit('expired_token', 'Код истёк')
      throw Object.assign(new Error('Код истёк'), {
        code: 'expired_token' as const,
      })
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort)
      if (this.abort?.signal === signal) {
        this.abort = null
      }
    }
  }

  /**
   * Полный one-button flow: device code → poll → session.
   */
  async run(options?: {
    onCode?: (code: YandexDeviceCode) => void
    onStatus?: (event: YandexDeviceAuthStatusEvent) => void
    signal?: AbortSignal
    openBrowser?: (url: string) => void
  }): Promise<YandexDeviceAuthConnected> {
    this.cancel()
    this.abort = new AbortController()
    const onExternalAbort = () => this.cancel()
    if (options?.signal) {
      if (options.signal.aborted) {
        this.cancel()
      } else {
        options.signal.addEventListener('abort', onExternalAbort, { once: true })
      }
    }
    try {
      options?.onStatus?.({
        status: 'requesting_code',
        message: 'Готовим код…',
      })
      const code = await this.requestDeviceCode(this.abort.signal)
      options?.onCode?.(code)
      options?.onStatus?.({
        status: 'authorization_pending',
        message: 'Введите код в Яндексе',
        userCode: code.userCode,
        verificationUrl: code.verificationUrl,
        expiresAt: Date.now() + code.expiresIn * 1000,
        intervalMs: code.intervalSec * 1000,
      })
      // openBrowser только если UI явно передал callback (по умолчанию не открываем).
      try {
        options?.openBrowser?.(code.verificationUrl)
      } catch {
        // Браузер опционален: flow можно завершить на другом устройстве.
      }
      return await this.pollToken(
        code.deviceCode,
        code.intervalSec,
        code.expiresIn,
        options?.onStatus,
        options?.signal,
      )
    } finally {
      options?.signal?.removeEventListener('abort', onExternalAbort)
    }
  }
}

async function readJson(
  response: Response,
): Promise<Record<string, unknown> | null> {
  try {
    const value = await response.json()
    return value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}
