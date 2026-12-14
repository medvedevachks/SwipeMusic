import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const outDir = join(root, 'artifacts')
mkdirSync(outDir, { recursive: true })

const searchUrl =
  'https://zaycev.net/search?query_search=' +
  encodeURIComponent('Крылья') +
  '&type=all'

const res = await fetch(searchUrl, {
  headers: {
    Accept: 'text/html,application/xhtml+xml',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  },
  redirect: 'follow',
})
const html = await res.text()
writeFileSync(join(outDir, 'search.html'), html)

const report = {
  status: res.status,
  finalUrl: res.url,
  bytes: html.length,
  flags: {},
  hrefSamples: [],
  nextDataKeys: null,
  trackCandidates: [],
}

for (const p of [
  '__NEXT_DATA__',
  'application/ld+json',
  'data-track',
  'trackId',
  'track_id',
  '/track/',
  'music/',
  'og:image',
  'share',
  'embed',
  'iframe',
]) {
  report.flags[p] = html.toLowerCase().includes(p.toLowerCase())
}

const hrefRe = /href="(\/[^"]*(?:track|music|songs?)[^"]*)"/gi
const hrefs = new Set()
for (const m of html.matchAll(hrefRe)) hrefs.add(m[1])
report.hrefSamples = [...hrefs].slice(0, 40)

const next = html.match(
  /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/,
)
if (next) {
  writeFileSync(join(outDir, 'next-data.json'), next[1])
  try {
    const data = JSON.parse(next[1])
    report.nextDataKeys = Object.keys(data)
    const dumped = JSON.stringify(data)
    const idHits = [
      ...dumped.matchAll(
        /"(?:id|trackId|track_id|uuid)"\s*:\s*"?([0-9a-zA-Z_-]{4,})"?/g,
      ),
    ].slice(0, 30)
    report.trackCandidates = idHits.map((x) => x[0])
  } catch (e) {
    report.nextParseError = String(e)
  }
}

// Common SSR markers
const meta = {}
for (const key of ['og:title', 'og:url', 'og:image', 'og:description']) {
  const re = new RegExp(
    `<meta[^>]+property="${key}"[^>]+content="([^"]+)"`,
    'i',
  )
  const m = html.match(re) || html.match(
    new RegExp(`<meta[^>]+content="([^"]+)"[^>]+property="${key}"`, 'i'),
  )
  if (m) meta[key] = m[1]
}
report.meta = meta

writeFileSync(join(outDir, 'search-probe.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
