export const ZAYCEV_ORIGIN = 'https://zaycev.net'
export const ZAYCEV_SOURCE_ID = 'zaycev'

/** externalId = `{folder}/{trackId}` из `/pages/{folder}/{trackId}.shtml`. */
const EXTERNAL_ID_RE = /^(\d+)\/(\d+)$/

export function buildZaycevSearchUrl(query: string): string {
  const q = query.trim()
  return `${ZAYCEV_ORIGIN}/search?query_search=${encodeURIComponent(q)}&type=all`
}

export function buildZaycevTrackPath(externalId: string): string | null {
  const match = EXTERNAL_ID_RE.exec(externalId.trim())
  if (!match) {
    return null
  }
  return `/pages/${match[1]}/${match[2]}.shtml`
}

export function buildZaycevArtistUrl(externalId: string): string | null {
  const id = externalId.trim()
  if (!/^\d+$/.test(id)) {
    return null
  }
  return `${ZAYCEV_ORIGIN}/artist/${id}.shtml`
}

export function buildZaycevTrackUrl(externalId: string): string | null {
  const path = buildZaycevTrackPath(externalId)
  return path ? `${ZAYCEV_ORIGIN}${path}` : null
}

export function parseZaycevExternalIdFromPath(path: string): string | null {
  const match = path.trim().match(/^\/pages\/(\d+)\/(\d+)\.shtml$/i)
  if (!match) {
    return null
  }
  return `${match[1]}/${match[2]}`
}

export function parseArtistExternalId(path: string): string | null {
  const match = path.trim().match(/^\/artist\/(\d+)\.shtml$/i)
  return match ? match[1]! : null
}

export function absoluteZaycevAssetUrl(raw: string | null | undefined): string | null {
  if (!raw) {
    return null
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.startsWith('//')) {
    return `https:${trimmed}`
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed
  }
  if (trimmed.startsWith('/')) {
    return `${ZAYCEV_ORIGIN}${trimmed}`
  }
  return null
}

export function parseDurationToMs(raw: string | null | undefined): number | undefined {
  if (!raw) {
    return undefined
  }
  const match = raw.trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!match) {
    return undefined
  }
  const minutes = Number(match[1])
  const seconds = Number(match[2])
  if (!Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    return undefined
  }
  return (minutes * 60 + seconds) * 1000
}
