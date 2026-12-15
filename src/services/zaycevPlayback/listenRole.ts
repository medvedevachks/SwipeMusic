/** Явный режим DEV: ПК управляет и не открывает WebRTC, телефон сам включает приём. */
export type ZaycevListenRole = 'control' | 'receiver'

export const ZAYCEV_LISTEN_ROLE_KEY = 'swipe-zaycev-listen-role'
export const ZAYCEV_VIEWER_ID_KEY = 'swipe-zaycev-viewer-id'

type KeyValueStore = {
  getItem(key: string): string | null
  setItem?(key: string, value: string): void
}

export function readZaycevListenRole(storage: KeyValueStore | null): ZaycevListenRole {
  if (!storage) {
    return 'control'
  }
  return storage.getItem(ZAYCEV_LISTEN_ROLE_KEY) === 'receiver' ? 'receiver' : 'control'
}

export function zaycevListensHere(): boolean {
  if (import.meta.env?.DEV !== true || typeof window === 'undefined') {
    return false
  }
  return readZaycevListenRole(window.localStorage) === 'receiver'
}

export function readZaycevViewerId(storage: KeyValueStore | null): string {
  const existing = storage?.getItem(ZAYCEV_VIEWER_ID_KEY) ?? ''
  if (/^[A-Za-z0-9-]{8,80}$/.test(existing)) {
    return existing
  }
  const created =
    globalThis.crypto?.randomUUID?.() ??
    `viewer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  storage?.setItem?.(ZAYCEV_VIEWER_ID_KEY, created)
  return created
}
