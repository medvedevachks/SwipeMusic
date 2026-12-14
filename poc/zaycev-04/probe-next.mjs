import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const outDir = join(root, 'artifacts')
mkdirSync(outDir, { recursive: true })
const data = JSON.parse(readFileSync(join(outDir, 'next-data.json'), 'utf8'))

function walk(value, path, hits) {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item, i) => walk(item, `${path}[${i}]`, hits))
    return
  }
  const keys = Object.keys(value)
  const lower = keys.map((k) => k.toLowerCase())
  const looksTrack =
    (lower.includes('title') || lower.includes('name')) &&
    (lower.includes('artist') ||
      lower.includes('artistname') ||
      lower.includes('rightholder') ||
      keys.some((k) => /artist/i.test(k))) &&
    (lower.includes('id') ||
      lower.includes('trackid') ||
      lower.includes('uuid') ||
      keys.some((k) => /id$/i.test(k)))
  if (looksTrack) {
    hits.push({ path, sample: value })
  }
  for (const [k, v] of Object.entries(value)) {
    if (hits.length > 40) return
    walk(v, path ? `${path}.${k}` : k, hits)
  }
}

const hits = []
walk(data, '', hits)
writeFileSync(join(outDir, 'track-shaped.json'), JSON.stringify(hits.slice(0, 15), null, 2))

const pageProps = data?.props?.pageProps ?? null
writeFileSync(
  join(outDir, 'pageProps-keys.json'),
  JSON.stringify(
    {
      topKeys: pageProps ? Object.keys(pageProps) : null,
      page: data.page,
      query: data.query,
      sampleHitPaths: hits.slice(0, 20).map((h) => h.path),
    },
    null,
    2,
  ),
)
console.log(
  JSON.stringify(
    {
      hitCount: hits.length,
      first: hits[0]
        ? {
            path: hits[0].path,
            keys: Object.keys(hits[0].sample),
            sample: hits[0].sample,
          }
        : null,
      pagePropsKeys: pageProps ? Object.keys(pageProps) : null,
    },
    null,
    2,
  ),
)
