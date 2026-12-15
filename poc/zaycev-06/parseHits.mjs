const TRACK_RE =
  /href="(\/pages\/(\d+)\/(\d+)\.shtml)"[^>]*data-qa="track-link"[^>]*>\s*<span>([^<]*)<\/span>\s*<\/a>\s*<a href="(\/artist\/(\d+)\.shtml)"[^>]*data-qa="artist-link"[^>]*>\s*<span>([^<]*)<\/span>/gi

function decodeHtml(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

function parseClock(raw) {
  const match = String(raw ?? '').trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!match) {
    return null
  }
  return Number(match[1]) * 60 + Number(match[2])
}

/**
 * SSR-разметка поиска zaycev.net (data-qa track-link / artist-link).
 * Не выдумывает треки: нет совпадения — пустой список.
 */
export function parseSearchHitsFromHtml(html) {
  const hits = []
  const seen = new Set()
  for (const match of html.matchAll(TRACK_RE)) {
    const externalId = `${match[2]}/${match[3]}`
    if (seen.has(externalId)) {
      continue
    }
    const title = decodeHtml(match[4]).trim()
    const artist = decodeHtml(match[7]).trim()
    if (!title || !artist) {
      continue
    }
    seen.add(externalId)
    const windowStart = Math.max(0, (match.index ?? 0) - 700)
    const windowHtml = html.slice(windowStart, (match.index ?? 0) + match[0].length + 500)
    const durationLabel =
      windowHtml.match(/data-qa="track-duration"[^>]*>\s*(\d{1,2}:\d{2})\s*</i)?.[1] ??
      null
    const coverUrl =
      windowHtml.match(/src="(https:\/\/cdnimg\.zaycev\.net\/[^"]+)"/i)?.[1] ?? null
    hits.push({
      externalId,
      title,
      artist,
      artistId: match[6],
      pagePath: match[1],
      pageUrl: `https://zaycev.net${match[1]}`,
      durationLabel,
      durationSec: parseClock(durationLabel),
      coverUrl,
    })
  }
  return hits
}

export function parseClockLabel(raw) {
  return parseClock(raw)
}
