import {
  YandexDeviceAuth,
  type YandexDeviceAuthStatusEvent,
} from './YandexDeviceAuth.ts'
import type { YandexAuthSession, YandexDeviceCode } from './types.ts'

export type { YandexDeviceAuthStatus, YandexDeviceAuthStatusEvent } from './YandexDeviceAuth.ts'
export { YandexDeviceAuth } from './YandexDeviceAuth.ts'

/**
 * Совместимая обёртка над YandexDeviceAuth.
 * client_id / client_secret только в защищённой БД на сервере.
 */
export async function runYandexDeviceAuth(options?: {
  onCode?: (code: YandexDeviceCode) => void
  onStatus?: (event: YandexDeviceAuthStatusEvent) => void
  signal?: AbortSignal
  openBrowser?: (url: string) => void
  auth?: YandexDeviceAuth
}): Promise<YandexAuthSession> {
  const auth = options?.auth ?? new YandexDeviceAuth()
  return auth.run({
    onCode: options?.onCode,
    onStatus: options?.onStatus,
    signal: options?.signal,
    openBrowser: options?.openBrowser,
  })
}
