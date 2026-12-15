import { createTrack } from '../../normalizeTrack.ts'
import type { Track } from '../../../types/track.ts'
import {
  ZAYCEV_SOURCE_ID,
  absoluteZaycevAssetUrl,
  parseArtistExternalId,
  parseDurationToMs,
  parseZaycevExternalIdFromPath,
} from './urls.ts'

export type ParsedZaycevSearchHit = {
  externalId: string
  title: string
  artist: string
  artistExternalId?: string
  durationMs?: number
  coverUrl?: string
  pagePath: string
}

/**
 * Публичная SSR-разметка поиска zaycev.net:
 * data-qa="track-link" / artist-link / track-duration + img в карточке.
 */
export function parseZaycevSearchHits(html: string): ParsedZaycevSearchHit[] {
  const hits: ParsedZaycevSearchHit[] = []
  const seen = new Set<string>()
  const linkRe =
    /href="(\/pages\/\d+\/\d+\.shtml)"[^>]*data-qa="track-link"[^>]*>\s*<span>([^<]*)<\/span>\s*<\/a>\s*<a href="(\/artist\/\d+\.shtml)"[^>]*data-qa="artist-link"[^>]*>\s*<span>([^<]*)<\/span>\s*<\/a>/gi

  for (const match of html.matchAll(linkRe)) {
    const pagePath = match[1]!
    const externalId = parseZaycevExternalIdFromPath(pagePath)
    if (!externalId || seen.has(externalId)) {
      continue
    }
    const title = decodeHtml(match[2]!).trim()
    const artist = decodeHtml(match[4]!).trim()
    if (!title || !artist) {
      continue
    }
    seen.add(externalId)

    const windowStart = Math.max(0, (match.index ?? 0) - 900)
    const windowHtml = html.slice(windowStart, (match.index ?? 0) + match[0].length + 400)
    const duration =
      windowHtml.match(
        /data-qa="track-duration"[^>]*>\s*(\d{1,2}:\d{2})\s*</i,
      )?.[1] ?? null
    const coverRaw =
      windowHtml.match(
        /<img[^>]+src="(https:\/\/cdnimg\.zaycev\.net\/[^"]+)"/i,
      )?.[1] ??
      windowHtml.match(/srcSet="(https:\/\/cdnimg\.zaycev\.net\/[^"\s]+)"/i)?.[1] ??
      null

    hits.push({
      externalId,
      title,
      artist,
      artistExternalId: parseArtistExternalId(match[3]!) ?? undefined,
      durationMs: parseDurationToMs(duration),
      coverUrl: absoluteZaycevAssetUrl(coverRaw) ?? undefined,
      pagePath,
    })
  }

  return hits
}

export type ParsedZaycevArtist = {
  externalId: string
  name: string
  pagePath: string
}

/** Исполнители из той же SSR-выдачи, без выдуманных карточек. */
export function parseZaycevSearchArtists(html: string): ParsedZaycevArtist[] {
  const artists: ParsedZaycevArtist[] = []
  const seen = new Set<string>()
  const artistRe =
    /href="(\/artist\/(\d+)\.shtml)"[^>]*data-qa="artist-link"[^>]*>\s*(?:<span>)?([^<]+)/gi
  for (const match of html.matchAll(artistRe)) {
    const externalId = match[2]!
    const name = decodeHtml(match[3] ?? '').trim()
    if (!externalId || !name || seen.has(externalId)) {
      continue
    }
    seen.add(externalId)
    artists.push({
      externalId,
      name,
      pagePath: match[1]!,
    })
  }
  return artists
}

export function mapZaycevSearchHitsToTracks(
  hits: readonly ParsedZaycevSearchHit[],
): Track[] {
  return hits.map((hit) =>
    createTrack({
      sourceId: ZAYCEV_SOURCE_ID,
      externalId: hit.externalId,
      title: hit.title,
      artist: hit.artist,
      artistExternalId: hit.artistExternalId,
      durationMs: hit.durationMs,
      coverUrl: hit.coverUrl ?? null,
      tags: ['zaycev-external', `zaycev-page:${hit.pagePath}`],
    }),
  )
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}
