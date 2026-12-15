import {
  PLAYBACK_AVAILABILITY_REASON,
  PLAYBACK_AVAILABILITY_STATUS,
  type TrackAvailabilityProbe,
} from '../../../types/playbackAvailability.ts'
import type { Track } from '../../../types/track.ts'
import type { MusicSourceAdapter, SearchResult } from '../../MusicSourceAdapter.ts'
import type {
  FetchTracksParams,
  FetchTracksResult,
  MusicSourceCapability,
  MusicSourceKind,
} from '../../types.ts'
import type { SourceType } from '../../../types/source.ts'
import { createTrack } from '../../normalizeTrack.ts'
import {
  mapZaycevSearchHitsToTracks,
  parseZaycevSearchHits,
} from './parseSearchHtml.ts'
import { parseZaycevTrackPageHtml } from './parseTrackPageHtml.ts'
import {
  ZAYCEV_SOURCE_ID,
  buildZaycevSearchUrl,
  buildZaycevTrackUrl,
} from './urls.ts'

async function fetchZaycevHtml(
  targetUrl: string,
  signal?: AbortSignal,
): Promise<string> {
  const proxy = `/api/dev/zaycev-html?url=${encodeURIComponent(targetUrl)}`
  const response = await fetch(proxy, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'text/html' },
    signal,
  })
  if (!response.ok) {
    throw new Error(`[zaycev] HTML proxy HTTP ${response.status}`)
  }
  const html = await response.text()
  if (
    !html.includes('data-qa="track-link"') &&
    /<title>\s*Swipe Music\s*<\/title>/i.test(html)
  ) {
    throw new Error('[zaycev] HTML proxy returned the app shell instead of zaycev.net')
  }
  return html
}

/**
 * DEV-адаптер Zaycev.net: поиск и метаданные с публичных страниц.
 * Воспроизведение — только внешняя страница сайта (embed в UI не подтверждён).
 * Не отдаёт stream URL в PlaybackResolver / AudioPlayer.
 */
export class ZaycevAdapter implements MusicSourceAdapter {
  readonly id = ZAYCEV_SOURCE_ID
  readonly label = 'Zaycev.net'
  readonly type: SourceType = 'scraper'
  readonly kind: MusicSourceKind = 'web'
  readonly capabilities: readonly MusicSourceCapability[] = ['browse', 'search']
  readonly supportsSearch = true
  /** Нет легального stream в наш HTMLAudio — только внешний сайт. */
  readonly supportsStreaming = false
  readonly supportsPagination = false

  async initialize(): Promise<void> {}

  isAvailable(): boolean {
    return import.meta.env.DEV === true
  }

  async dispose(): Promise<void> {}

  async fetchTracks(_params?: FetchTracksParams): Promise<FetchTracksResult> {
    return { tracks: [], nextCursor: null }
  }

  async search(
    query: string,
    params?: Omit<FetchTracksParams, 'query'>,
  ): Promise<SearchResult> {
    if (!this.isAvailable()) {
      return { tracks: [], nextCursor: null }
    }
    const trimmed = query.trim()
    if (!trimmed) {
      return { tracks: [], nextCursor: null }
    }
    const html = await fetchZaycevHtml(
      buildZaycevSearchUrl(trimmed),
      params?.signal,
    )
    const hits = parseZaycevSearchHits(html)
    return { tracks: mapZaycevSearchHitsToTracks(hits), nextCursor: null }
  }

  async getTrack(trackId: string): Promise<Track | null> {
    if (!this.isAvailable()) {
      return null
    }
    const pageUrl = buildZaycevTrackUrl(trackId)
    if (!pageUrl) {
      return null
    }
    const html = await fetchZaycevHtml(pageUrl)
    const parsed = parseZaycevTrackPageHtml(html, trackId)
    if (!parsed) {
      return null
    }
    return createTrack({
      sourceId: ZAYCEV_SOURCE_ID,
      externalId: parsed.externalId,
      title: parsed.title,
      artist: parsed.artist,
      artistExternalId: parsed.artistExternalId,
      coverUrl: parsed.coverUrl ?? null,
      tags: ['zaycev-external', `zaycev-page:${parsed.pagePath}`],
    })
  }

  async getStream(_track: Track): Promise<string> {
    throw new Error(
      '[zaycev] Stream URL is not provided — open the official track page',
    )
  }

  async getPlaybackCandidates(): Promise<[]> {
    return []
  }

  async checkTrackAvailability(
    _track: Track,
  ): Promise<TrackAvailabilityProbe> {
    return {
      status: PLAYBACK_AVAILABILITY_STATUS.UNSUPPORTED,
      reason: PLAYBACK_AVAILABILITY_REASON.PLAYBACK_UNSUPPORTED,
    }
  }

  async getCover(track: Track): Promise<string | undefined> {
    return track.coverUrl ?? undefined
  }
}

export function createZaycevAdapter(): MusicSourceAdapter {
  return new ZaycevAdapter()
}
