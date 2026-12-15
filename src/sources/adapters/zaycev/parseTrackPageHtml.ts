import {
  absoluteZaycevAssetUrl,
  parseArtistExternalId,
  parseZaycevExternalIdFromPath,
} from './urls.ts'

export type ParsedZaycevTrackPage = {
  externalId: string
  title: string
  artist: string
  artistExternalId?: string
  coverUrl?: string
  pagePath: string
  hasShareUi: boolean
  hasEmbedUi: boolean
}

export function parseZaycevTrackPageHtml(
  html: string,
  fallbackExternalId?: string,
): ParsedZaycevTrackPage | null {
  const pathFromHtml =
    html.match(/\/pages\/(\d+)\/(\d+)\.shtml/)?.[0] ?? null
  const pagePath =
    pathFromHtml ??
    (fallbackExternalId ? `/pages/${fallbackExternalId}.shtml` : null)
  if (!pagePath) {
    return null
  }

  const externalId =
    parseZaycevExternalIdFromPath(pagePath) ?? fallbackExternalId ?? null
  if (!externalId) {
    return null
  }

  const ogTitle =
    html.match(/property="og:title"[^>]+content="([^"]+)"/i)?.[1] ||
    html.match(/content="([^"]+)"[^>]+property="og:title"/i)?.[1] ||
    ''

  let title = ''
  let artist = ''
  const cleanedOg = ogTitle.replace(/\s+слушать.*$/i, '').trim()
  const dash = cleanedOg.indexOf(' - ')
  if (dash > 0) {
    title = decodeHtml(cleanedOg.slice(0, dash)).trim()
    artist = decodeHtml(cleanedOg.slice(dash + 3)).trim()
  }

  if (!title || !artist) {
    const h1 = html
      .match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]
      ?.replace(/<[^>]+>/g, '')
      .trim()
    if (h1?.includes(' - ')) {
      const [left, ...rest] = h1.split(' - ')
      artist = decodeHtml(left ?? '').trim()
      title = decodeHtml(rest.join(' - ')).trim()
    }
  }

  const artistHref =
    html.match(/href="(\/artist\/\d+\.shtml)"/i)?.[1] ?? null
  const cover =
    html.match(
      /src="(https:\/\/cdnimg\.zaycev\.net\/commonImage\/[^"]+square250[^"]*)"/i,
    )?.[1] ||
    html.match(
      /src="(https:\/\/cdnimg\.zaycev\.net\/commonImage\/[^"]+)"/i,
    )?.[1] ||
    null

  const hasShareUi = /Поделиться треком|Копировать ссылку/i.test(html)
  // Официальный embed iframe на странице трека не обнаружен (только соц. share).
  const hasEmbedUi = false

  if (!title || !artist) {
    return null
  }

  return {
    externalId,
    title,
    artist,
    artistExternalId: artistHref
      ? parseArtistExternalId(artistHref) ?? undefined
      : undefined,
    coverUrl: absoluteZaycevAssetUrl(cover) ?? undefined,
    pagePath,
    hasShareUi,
    hasEmbedUi,
  }
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}
