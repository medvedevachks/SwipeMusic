import {
  parseZaycevSearchHits,
  type ParsedZaycevSearchHit,
} from '../../sources/adapters/zaycev/parseSearchHtml.ts'

/** Откуда взяты песни. Оба варианта — не полная дискография. */
export type ZaycevArtistTrackMode = 'artist-page' | 'name-search'

export function zaycevArtistNameFromHtml(html: string): string {
  return html.match(/<h1[^>]*>([^<]+)<\/h1>/i)?.[1]?.replace(/\s+/g, ' ').trim() ?? ''
}

function tracksOfArtist(
  html: string,
  externalId: string,
): ParsedZaycevSearchHit[] {
  return parseZaycevSearchHits(html).filter(
    (hit) => hit.artistExternalId === externalId,
  )
}

/**
 * Сначала список на странице исполнителя. Если его нет — поиск по имени,
 * и только карточки с тем же artistExternalId. Чужие одноимённые треки не входят.
 */
export function resolveZaycevArtistTracks(input: {
  externalId: string
  artistPageHtml: string
  searchHtml?: string | null
}): {
  hits: ParsedZaycevSearchHit[]
  mode: ZaycevArtistTrackMode
  name: string
} {
  const name = zaycevArtistNameFromHtml(input.artistPageHtml)
  const pageHits = tracksOfArtist(input.artistPageHtml, input.externalId)
  if (pageHits.length > 0) {
    return { hits: pageHits, mode: 'artist-page', name }
  }
  return {
    hits: tracksOfArtist(input.searchHtml ?? '', input.externalId),
    mode: 'name-search',
    name,
  }
}
