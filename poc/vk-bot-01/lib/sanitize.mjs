export function redactToken(value) {
  if (typeof value !== 'string' || value.length < 12) {
    return value ? '[redacted]' : null
  }
  return `${value.slice(0, 4)}…${value.slice(-4)} (len=${value.length})`
}

export function safeHost(url) {
  try {
    return new URL(url).host
  } catch {
    return null
  }
}

/** Metadata only — never persist signed audio URLs. */
export function summarizeTrack(item) {
  if (!item || typeof item !== 'object') return null
  const url = typeof item.url === 'string' ? item.url : ''
  const album = item.album && typeof item.album === 'object' ? item.album : null
  const thumb =
    album && album.thumb && typeof album.thumb === 'object' ? album.thumb : null
  const cover =
    (thumb &&
      (thumb.photo_600 || thumb.photo_300 || thumb.photo_270 || thumb.photo_68)) ||
    null
  return {
    id: item.id ?? null,
    owner_id: item.owner_id ?? null,
    externalId:
      item.owner_id != null && item.id != null
        ? `${item.owner_id}_${item.id}`
        : null,
    artist: item.artist ?? null,
    title: item.title ?? null,
    duration: item.duration ?? null,
    hasCover: Boolean(cover),
    coverHost: cover ? safeHost(cover) : null,
    /** Public thumb URL (not a signed audio stream). */
    coverUrl: cover || null,
    hasUrl: Boolean(url),
    urlHost: url ? safeHost(url) : null,
  }
}

export function summarizePlaylist(item) {
  if (!item || typeof item !== 'object') return null
  return {
    id: item.id ?? null,
    owner_id: item.owner_id ?? null,
    title: item.title ?? null,
    count: item.count ?? item.size ?? null,
    hasPhoto: Boolean(item.photo || item.thumb),
  }
}

export function sanitizeVkPayload(payload, { summarizeItems = false } = {}) {
  if (!payload || typeof payload !== 'object') return payload
  const out = { httpStatus: payload.httpStatus ?? null }
  if (payload.error) {
    out.error = {
      error_code: payload.error.error_code,
      error_msg: payload.error.error_msg,
    }
    return out
  }
  if (payload.parseError) {
    out.parseError = true
    out.rawPreview = payload.rawPreview
    return out
  }
  if (Array.isArray(payload.response)) {
    out.responseType = 'array'
    out.count = payload.response.length
    if (summarizeItems) {
      out.items = payload.response.slice(0, 5).map(summarizeTrack)
    }
    return out
  }
  if (payload.response && typeof payload.response === 'object') {
    out.responseType = 'object'
    out.count = payload.response.count ?? null
    const items = payload.response.items
    if (Array.isArray(items) && summarizeItems) {
      out.items = items.slice(0, 5).map(summarizeTrack)
    }
    return out
  }
  out.keys = Object.keys(payload)
  return out
}
