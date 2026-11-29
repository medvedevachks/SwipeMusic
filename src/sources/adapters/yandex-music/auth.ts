import {
  YandexDeviceAuth,
  type YandexDeviceAuthConnected,
  type YandexDeviceAuthStatusEvent,
} from './YandexDeviceAuth.ts'
import type { YandexDeviceCode } from './types.ts'

export type {
  YandexDeviceAuthConnected,
  YandexDeviceAuthStatus,
  YandexDeviceAuthStatusEvent,
} from './YandexDeviceAuth.ts'
export { YandexDeviceAuth } from './YandexDeviceAuth.ts'

/**
 * Совместимая обёртка над YandexDeviceAuth.
 * client_id / client_secret и токены остаются на сервере.
 */
export async function runYandexDeviceAuth(options?: {
  onCode?: (code: YandexDeviceCode) => void
  onStatus?: (event: YandexDeviceAuthStatusEvent) => void
  signal?: AbortSignal
  openBrowser?: (url: string) => void
  auth?: YandexDeviceAuth
}): Promise<YandexDeviceAuthConnected> {
  const auth = options?.auth ?? new YandexDeviceAuth()
  return auth.run({
    onCode: options?.onCode,
    onStatus: options?.onStatus,
    signal: options?.signal,
    openBrowser: options?.openBrowser,
  })
}
