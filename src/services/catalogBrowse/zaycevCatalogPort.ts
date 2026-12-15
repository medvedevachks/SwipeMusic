import type { CatalogArtist, CatalogArtistDetail } from '../../types/catalog.ts'
import { buildZaycevArtistUrl, buildZaycevSearchUrl } from '../../sources/adapters/zaycev/urls.ts'
import { parseZaycevSearchArtists } from '../../sources/adapters/zaycev/parseSearchHtml.ts'
import type { CatalogSourcePort } from './types.ts'

const EMPTY = { items: [], nextCursor: null }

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
  return response.text()
}

export function createZaycevCatalogPort(): CatalogSourcePort {
  return {
    sourceId: 'zaycev',
    sourceName: 'Zaycev.net',
    capabilities: {
      artistSearch: true,
      artistTracks: 'unsupported',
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
      const url = buildZaycevArtistUrl(externalId)
      if (!url) {
        return null
      }
      let name = `Zaycev ${externalId}`
      try {
        const html = await fetchHtml(url, signal)
        const heading = html.match(/<h1[^>]*>([^<]+)<\/h1>/i)?.[1]?.trim()
        if (heading) {
          name = heading
        }
      } catch {
        return null
      }
      const detail: CatalogArtistDetail = {
        id: `zaycev:artist:${externalId}`,
        sourceId: 'zaycev',
        externalId,
        name,
        imageUrl: null,
        tracksMode: 'unsupported',
        albumsMode: 'unsupported',
      }
      return detail
    },
    async getArtistTracks() {
      return EMPTY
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
