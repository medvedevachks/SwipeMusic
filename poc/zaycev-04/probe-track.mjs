import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const outDir = join(root, 'artifacts')
mkdirSync(outDir, { recursive: true })
const html = readFileSync(join(outDir, 'track-page.html'), 'utf8')

const meta = {}
for (const key of [
  'og:title',
  'og:url',
  'og:image',
  'og:description',
  'og:type',
  'music:duration',
  'music:musician',
]) {
  const re1 = new RegExp(
    `<meta[^>]+property=["']${key}["'][^>]+content=["']([^"']+)["']`,
    'i',
  )
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${key}["']`,
    'i',
  )
  const m = html.match(re1) || html.match(re2)
  if (m) meta[key] = m[1]
}

const flags = {
  embed: /embed/i.test(html),
  iframe: /<iframe/i.test(html),
  share: /поделиться|share/i.test(html),
  nextData: /__NEXT_DATA__/i.test(html),
}

const iframeSrcs = [...html.matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)].map(
  (m) => m[1],
)
const embedHints = [
  ...html.matchAll(/embed[^"'<\s]{0,40}/gi),
].map((m) => m[0]).slice(0, 20)

const next = html.match(
  /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/,
)
let nextSummary = null
if (next) {
  writeFileSync(join(outDir, 'track-next-data.json'), next[1])
  const data = JSON.parse(next[1])
  nextSummary = {
    page: data.page,
    query: data.query,
    pagePropsKeys: Object.keys(data?.props?.pageProps ?? {}),
  }
}

const report = {
  meta,
  flags,
  iframeSrcs,
  embedHints,
  nextSummary,
  titleMatch: html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, '').trim(),
}
writeFileSync(join(outDir, 'track-probe.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
