import { buildZaycevTrackUrl, ZAYCEV_SOURCE_ID } from './urls.ts'

export function isZaycevTrack(
  track: Pick<{ sourceId: string }, 'sourceId'>,
): boolean {
  return track.sourceId === ZAYCEV_SOURCE_ID
}

/**
 * Внешнее воспроизведение на сайте Zaycev (нет подтверждённого embed).
 * Не использует AudioPlayer / PlaybackResolver stream.
 */
export function openZaycevTrackInSite(
  externalId: string,
  openWindow: (url: string, target?: string, features?: string) => Window | null = (
    url,
    target,
    features,
  ) => window.open(url, target, features),
): { ok: true; url: string } | { ok: false; reason: 'INVALID_ID' | 'POPUP_BLOCKED' } {
  const url = buildZaycevTrackUrl(externalId)
  if (!url) {
    return { ok: false, reason: 'INVALID_ID' }
  }
  const opened = openWindow(url, '_blank', 'noopener,noreferrer')
  if (!opened) {
    return { ok: false, reason: 'POPUP_BLOCKED' }
  }
  return { ok: true, url }
}
