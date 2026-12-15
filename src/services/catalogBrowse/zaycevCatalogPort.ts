import type { CatalogArtist, CatalogArtistDetail } from '../../types/catalog.ts'
import {
  mapZaycevSearchHitsToTracks,
  parseZaycevSearchArtists,
} from '../../sources/adapters/zaycev/parseSearchHtml.ts'
import { buildZaycevArtistUrl, buildZaycevSearchUrl } from '../../sources/adapters/zaycev/urls.ts'
import {
  resolveZaycevArtistTracks,
  type ZaycevArtistTrackMode,
} from './zaycevArtistTracks.ts'
import type { CatalogSourcePort } from './types.ts'

const EMPTY = { items: [], nextCursor: null }

type ArtistSample = {
  hits: ReturnType<typeof resolveZaycevArtistTracks>['hits']
  mode: ZaycevArtistTrackMode
  name: string
}

async function fetchHtml(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`/api/dev/zaycev-html?url=${encodeURIComponent(url)}`, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'text/html' },
    signal,
  })
  if (!response.ok) {
    throw new Error(`Zaycev.net: HTTP ${response.status}`)
  }
  const html = await response.text()
  if (
    !html.includes('data-qa="track-link"') &&
    /<title>\s*Swipe Music\s*<\/title>/i.test(html)
  ) {
    throw new Error('Zaycev.net: прокси вернул страницу приложения вместо сайта')
  }
  return html
}

async function fetchArtistSample(
  externalId: string,
  signal?: AbortSignal,
): Promise<ArtistSample | null> {
  const url = buildZaycevArtistUrl(externalId)
  if (!url) {
    return null
  }
  const artistPageHtml = await fetchHtml(url, signal)
  const fromPage = resolveZaycevArtistTracks({ externalId, artistPageHtml })
  if (fromPage.hits.length > 0 || !fromPage.name) {
    return fromPage
  }
  const searchHtml = await fetchHtml(buildZaycevSearchUrl(fromPage.name), signal)
  return resolveZaycevArtistTracks({ externalId, artistPageHtml, searchHtml })
}

export function createZaycevCatalogPort(): CatalogSourcePort {
  const samples = new Map<string, Promise<ArtistSample | null>>()

  const loadArtistSample = (externalId: string, signal?: AbortSignal) => {
    const pending = samples.get(externalId)
    if (pending) {
      return pending
    }
    const request = fetchArtistSample(externalId, signal).catch((error: unknown) => {
      samples.delete(externalId)
      throw error
    })
    samples.set(externalId, request)
    return request
  }

  return {
    sourceId: 'zaycev',
    sourceName: 'Zaycev.net',
    capabilities: {
      artistSearch: true,
      artistTracks: 'artist-page',
      artistAlbums: 'unsupported',
      albumTracks: 'unsupported',
    },
    isAvailable() {
      return import.meta.env.DEV === true
    },
    async searchArtists(query, input) {
      if (input.cursor) {
        return EMPTY
      }
      const html = await fetchHtml(buildZaycevSearchUrl(query), input.signal)
      const items: CatalogArtist[] = parseZaycevSearchArtists(html).map((artist) => ({
        id: `zaycev:artist:${artist.externalId}`,
        sourceId: 'zaycev',
        externalId: artist.externalId,
        name: artist.name,
        imageUrl: null,
      }))
      return { items, nextCursor: null }
    },
    async getArtist(externalId, signal) {
      try {
        const sample = await loadArtistSample(externalId, signal)
        if (!sample) {
          return null
        }
        const detail: CatalogArtistDetail = {
          id: `zaycev:artist:${externalId}`,
          sourceId: 'zaycev',
          externalId,
          name: sample.name || `Zaycev ${externalId}`,
          imageUrl: null,
          tracksMode: sample.mode,
          albumsMode: 'unsupported',
        }
        return detail
      } catch {
        return null
      }
    },
    async getArtistTracks(externalId, input) {
      if (input.cursor) {
        return { ...EMPTY, mode: 'artist-page' as const }
      }
      const sample = await loadArtistSample(externalId, input.signal)
      if (!sample) {
        return { ...EMPTY, mode: 'artist-page' as const }
      }
      return {
        items: mapZaycevSearchHitsToTracks(sample.hits),
        nextCursor: null,
        mode: sample.mode,
      }
    },
    async getArtistAlbums() {
      return EMPTY
    },
    async getAlbum() {
      return null
    },
    async getAlbumTracks() {
      return EMPTY
    },
  }
}
