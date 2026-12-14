import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const root = dirname(fileURLToPath(import.meta.url))
const token = process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN?.trim() || 'dev-audio-bridge-local'
const signalHttp = process.env.SWIPE_AUTH_URL?.trim() || 'http://127.0.0.1:8787'
const signalWs = signalHttp.replace(/^http/, 'ws') + '/api/dev/audio-bridge/ws'
const tonePath = join(root, 'fixtures', 'tone.wav')

if (!existsSync(tonePath)) {
  console.error('Missing fixtures/tone.wav — run: node poc/zaycev-05/generate-tone.mjs')
  process.exit(1)
}

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.wav': 'audio/wav',
  '.js': 'text/javascript; charset=utf-8',
}

const staticServer = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const rel = url.pathname === '/' ? '/publisher.html' : url.pathname
  const filePath = join(root, rel.replace(/^\//, ''))
  if (!filePath.startsWith(root) || !existsSync(filePath)) {
    res.writeHead(404)
    res.end('not found')
    return
  }
  const body = readFileSync(filePath)
  res.writeHead(200, {
    'Content-Type': mime[extname(filePath)] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  })
  res.end(body)
})

await new Promise((resolve, reject) => {
  staticServer.once('error', reject)
  staticServer.listen(0, '127.0.0.1', resolve)
})

const addr = staticServer.address()
const port = typeof addr === 'object' && addr ? addr.port : 0
const audioUrl = `http://127.0.0.1:${port}/fixtures/tone.wav`
const pageUrl =
  `http://127.0.0.1:${port}/publisher.html` +
  `?signal=${encodeURIComponent(signalWs)}` +
  `&token=${encodeURIComponent(token)}` +
  `&audio=${encodeURIComponent(audioUrl)}`

console.log(JSON.stringify({ pageUrl, signalWs, tonePath: pathToFileURL(tonePath).href }, null, 2))

const browser = await chromium.launch({
  headless: process.env.SWIPE_AUDIO_BRIDGE_HEADED === '1' ? false : true,
  args: [
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream',
  ],
})

const context = await browser.newContext()
const page = await context.newPage()
page.on('console', (msg) => console.log(`[chrome] ${msg.text()}`))
page.on('pageerror', (err) => console.error(`[chrome:error] ${err}`))

await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
await page.waitForFunction(() => window.__audioBridge != null, null, { timeout: 15_000 })

console.log('publisher ready — waiting for viewer/control (Ctrl+C to stop)')

const shutdown = async () => {
  try {
    await browser.close()
  } catch {
    /* ignore */
  }
  staticServer.close()
  process.exit(0)
}

process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())

await new Promise(() => {})
