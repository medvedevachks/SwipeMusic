import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const html = readFileSync(join(root, 'artifacts', 'search.html'), 'utf8')

// Dump a window around first /pages/ link
const idx = html.indexOf('/pages/')
const window = html.slice(Math.max(0, idx - 400), idx + 800)
writeFileSync(join(root, 'artifacts', 'search-window.html'), window)

// Try list-item style chunks
const chunks = []
for (const m of html.matchAll(/\/pages\/(\d+)\/(\d+)\.shtml/g)) {
  const start = Math.max(0, m.index - 500)
  const slice = html.slice(start, m.index + 350)
  const title =
    slice.match(/>([^<>]{1,120})<\/a>\s*<a[^>]+href="\/artist\//)?.[1] ||
    slice.match(/href="\/pages\/\d+\/\d+\.shtml"[^>]*>\s*([^<]+?)\s*</)?.[1] ||
    null
  const artist =
    slice.match(/href="\/artist\/(\d+)\.shtml"[^>]*>\s*([^<]+?)\s*</)?.[2] ||
    null
  const artistId =
    slice.match(/href="\/artist\/(\d+)\.shtml"/)?.[1] || null
  const duration =
    slice.match(/(\d{1,2}:\d{2})/)?.[1] || null
  chunks.push({
    path: `/pages/${m[1]}/${m[2]}.shtml`,
    id: `${m[1]}/${m[2]}`,
    title: title?.trim() || null,
    artist: artist?.trim() || null,
    artistId,
    duration,
  })
}

// unique by path preserving order
const seen = new Set()
const unique = []
for (const c of chunks) {
  if (seen.has(c.path)) continue
  seen.add(c.path)
  unique.push(c)
}

writeFileSync(
  join(root, 'artifacts', 'search-blocks.json'),
  JSON.stringify(unique.slice(0, 20), null, 2),
)
console.log(JSON.stringify(unique.slice(0, 12), null, 2))
