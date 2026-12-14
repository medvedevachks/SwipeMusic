import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const html = readFileSync(join(root, 'artifacts', 'search.html'), 'utf8')

const positions = []
const re = /href="(\/pages\/(\d+)\/(\d+)\.shtml)"/g
let m
while ((m = re.exec(html))) {
  positions.push({ index: m.index, path: m[1], id: `${m[2]}/${m[3]}` })
}

const samples = positions.slice(0, 5).map((p) => {
  const slice = html.slice(p.index, p.index + 1200)
  return { ...p, slice }
})
writeFileSync(
  join(root, 'artifacts', 'search-link-slices.json'),
  JSON.stringify(samples, null, 2),
)

// Also try data-qa="track" blocks if present in SSR
const qa = [...html.matchAll(/data-qa="track"[\s\S]{0,1500}?\/pages\/\d+\/\d+\.shtml/g)]
console.log(
  JSON.stringify(
    {
      linkCount: positions.length,
      firstSliceHead: samples[0]?.slice.slice(0, 500),
      qaTrackBlocks: qa.length,
      hasКрылья: html.includes('Крылья'),
      hasRozhden: html.includes('Rozhden'),
    },
    null,
    2,
  ),
)
