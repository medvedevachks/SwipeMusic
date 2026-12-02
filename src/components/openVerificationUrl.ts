export type OpenWindow = (
  url?: string | URL,
  target?: string,
  features?: string,
) => Window | null

/**
 * Открывает URL во вкладке из синхронного user-gesture.
 * about:blank → location: можно проверить блокировку попапа и обнулить opener
 * (эквивалент noopener без features, где window.open всегда возвращает null).
 */
export function openVerificationUrl(
  url: string,
  openWindow: OpenWindow = (...args) => window.open(...args),
): { opened: boolean } {
  let child: Window | null = null
  try {
    child = openWindow('about:blank', '_blank')
  } catch {
    return { opened: false }
  }
  if (!child) {
    return { opened: false }
  }
  try {
    child.opener = null
  } catch {
    // Некоторые браузеры запрещают писать opener — вкладка уже изолирована.
  }
  try {
    child.location.href = url
  } catch {
    try {
      child.close()
    } catch {
      // ignore
    }
    return { opened: false }
  }
  return { opened: true }
}
