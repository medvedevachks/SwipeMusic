import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const html = readFileSync(join(root, 'artifacts', 'search.html'), 'utf8')
const pages = [...html.matchAll(/href="(\/pages\/\d+\/\d+\.shtml)"/g)].map(
  (m) => m[1],
)
const artists = [...html.matchAll(/href="(\/artist\/\d+\.shtml)"/g)].map(
  (m) => m[1],
)

// Pair title+artist near page links
const blocks = []
const re =
  /href="(\/pages\/(\d+)\/(\d+)\.shtml)"[^>]*>([^<]*)<\/a>[\s\S]{0,400}?href="(\/artist\/(\d+)\.shtml)"[^>]*>([^<]*)<\/a>/gi
for (const m of html.matchAll(re)) {
  blocks.push({
    path: m[1],
    folder: m[2],
    id: m[3],
    title: m[4].trim(),
    artistPath: m[5],
    artistId: m[6],
    artist: m[7].trim(),
  })
}

const alt = []
const re2 =
  /href="(\/pages\/(\d+)\/(\d+)\.shtml)"[^>]*>[\s\S]*?<\/a>[\s\S]{0,200}?href="(\/artist\/(\d+)\.shtml)"[^>]*>([^<]*)<\/a>[\s\S]{0,80}?href="\1"[^>]*>([^<]*)<\/a>/gi
for (const m of html.matchAll(re2)) {
  alt.push({
    path: m[1],
    id: m[3],
    artistId: m[5],
    artist: m[6].trim(),
    title: m[7].trim(),
  })
}

const report = {
  pageHrefCount: pages.length,
  uniquePages: [...new Set(pages)].slice(0, 20),
  artistHrefCount: artists.length,
  paired: blocks.slice(0, 15),
  altPaired: alt.slice(0, 10),
}
writeFileSync(
  join(root, 'artifacts', 'search-pages.json'),
  JSON.stringify(report, null, 2),
)
console.log(JSON.stringify(report, null, 2))
