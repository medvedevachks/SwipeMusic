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

type HtmlAnchor = {
  attrs: Record<string, string>
  text: string
  index: number
  end: number
}

function readAnchors(html: string): HtmlAnchor[] {
  const anchors: HtmlAnchor[] = []
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs: Record<string, string> = {}
    for (const attr of match[1]!.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[attr[1]!.toLowerCase()] = decodeHtml(attr[2] ?? attr[3] ?? '')
    }
    const text = decodeHtml(match[2]!.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    const index = match.index ?? 0
    anchors.push({ attrs, text, index, end: index + match[0].length })
  }
  return anchors
}

function coverFrom(chunk: string): string | null {
  return (
    chunk.match(/<img[^>]+src="(https:\/\/cdnimg\.zaycev\.net\/[^"]+)"/i)?.[1] ??
    chunk.match(/content="(https:\/\/cdnimg\.zaycev\.net\/[^"]+)"[^>]*itemProp="thumbnailUrl"/i)?.[1] ??
    chunk.match(/itemProp="thumbnailUrl"[^>]*content="(https:\/\/cdnimg\.zaycev\.net\/[^"]+)"/i)?.[1] ??
    chunk.match(/srcSet="(https:\/\/cdnimg\.zaycev\.net\/[^"\s]+)"/i)?.[1] ??
    null
  )
}

/**
 * Публичная выдача zaycev.net. Порядок атрибутов у ссылки не фиксирован:
 * data-qa может стоять и до, и после href.
 */
export function parseZaycevSearchHits(html: string): ParsedZaycevSearchHit[] {
  const hits: ParsedZaycevSearchHit[] = []
  const seen = new Set<string>()
  const anchors = readAnchors(html)

  for (let index = 0; index < anchors.length; index += 1) {
    const link = anchors[index]!
    if (link.attrs['data-qa'] !== 'track-link') {
      continue
    }
    const pagePath = link.attrs.href ?? ''
    const externalId = parseZaycevExternalIdFromPath(pagePath)
    if (!externalId || seen.has(externalId)) {
      continue
    }
    const artist = anchors.slice(index + 1).find((candidate) => {
      return candidate.index - link.end < 800 && candidate.attrs['data-qa'] === 'artist-link'
    })
    const title = link.text
    const artistName = artist?.text ?? ''
    if (!title || !artistName) {
      continue
    }
    seen.add(externalId)
    const after = html.slice(link.end, link.end + 700)
    const before = html.slice(Math.max(0, link.index - 250), link.index)
    const duration =
      after.match(/data-qa="track-duration"[^>]*>\s*(\d{1,2}:\d{2})/i)?.[1] ??
      before.match(/data-qa="track-duration"[^>]*>\s*(\d{1,2}:\d{2})/i)?.[1] ??
      null
    hits.push({
      externalId,
      title,
      artist: artistName,
      artistExternalId: parseArtistExternalId(artist?.attrs.href ?? '') ?? undefined,
      durationMs: parseDurationToMs(duration),
      coverUrl: absoluteZaycevAssetUrl(coverFrom(after) ?? coverFrom(before)) ?? undefined,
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

/** Исполнители из той же выдачи, без выдуманных карточек. */
export function parseZaycevSearchArtists(html: string): ParsedZaycevArtist[] {
  const artists: ParsedZaycevArtist[] = []
  const seen = new Set<string>()
  for (const link of readAnchors(html)) {
    if (link.attrs['data-qa'] !== 'artist-link') {
      continue
    }
    const pagePath = link.attrs.href ?? ''
    const externalId = parseArtistExternalId(pagePath)
    const name = link.text
    if (!externalId || !name || seen.has(externalId)) {
      continue
    }
    seen.add(externalId)
    artists.push({ externalId, name, pagePath })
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
