export function normalizeLabel(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function playerMatchesHit(playerInfo, hit) {
  const info = normalizeLabel(playerInfo)
  const title = normalizeLabel(hit?.title)
  const artist = normalizeLabel(hit?.artist)
  if (!info || !title || !artist) {
    return { ok: false }
  }
  return { ok: info.includes(title) && info.includes(artist) }
}
