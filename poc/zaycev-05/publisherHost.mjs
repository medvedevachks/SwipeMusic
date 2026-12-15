import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { chromium } from 'playwright'

const root = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(root, '..', '..')
const token = process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN?.trim() ?? ''
if (token.length < 16) {
  console.error('SWIPE_DEV_AUDIO_BRIDGE_TOKEN is required (16+ characters, no default)')
  process.exit(1)
}
const signalHttp = process.env.SWIPE_AUTH_URL?.trim() || 'http://127.0.0.1:8787'
const signalWs = signalHttp.replace(/^http/, 'ws') + '/api/dev/audio-bridge/ws'
const tonePath = join(root, 'fixtures', 'tone.wav')

/** Prefer a stable user-local browser cache (not Cursor sandbox temp). */
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const local = process.env.LOCALAPPDATA
  if (local) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = join(local, 'ms-playwright')
  }
}

if (!existsSync(tonePath)) {
  console.error('Missing fixtures/tone.wav — run: node poc/zaycev-05/generate-tone.mjs')
  process.exit(1)
}

function resolveChromiumExecutable() {
  const headed = process.env.SWIPE_AUDIO_BRIDGE_HEADED === '1'
  // Full Chromium (chrome.exe), not chrome-headless-shell — avoids missing-shell failures.
  const executablePath = chromium.executablePath()
  if (existsSync(executablePath)) {
    return { executablePath, headed }
  }
  return { executablePath: null, headed }
}

function ensureChromiumInstalled() {
  let resolved = resolveChromiumExecutable()
  if (resolved.executablePath) {
    return resolved
  }

  console.warn(
    JSON.stringify({
      warn: 'Playwright Chromium missing — installing chromium into PLAYWRIGHT_BROWSERS_PATH',
      browsersPath: process.env.PLAYWRIGHT_BROWSERS_PATH ?? null,
    }),
  )

  const install = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['playwright', 'install', 'chromium'],
    {
      cwd: repoRoot,
      env: process.env,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  )
  if (install.status !== 0) {
    console.error(
      'Playwright Chromium install failed. Run: npm run dev:audio-bridge:install-browsers',
    )
    process.exit(1)
  }

  resolved = resolveChromiumExecutable()
  if (!resolved.executablePath) {
    console.error(
      JSON.stringify({
        error: 'Chromium still missing after install',
        browsersPath: process.env.PLAYWRIGHT_BROWSERS_PATH ?? null,
        expected: chromium.executablePath(),
      }),
    )
    process.exit(1)
  }
  return resolved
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
  `&audio=${encodeURIComponent(audioUrl)}` +
  `#token=${encodeURIComponent(token)}`

const { executablePath, headed } = ensureChromiumInstalled()

console.log(
  JSON.stringify(
    {
      pageUrl,
      signalWs,
      tonePath: pathToFileURL(tonePath).href,
      executablePath,
      browsersPath: process.env.PLAYWRIGHT_BROWSERS_PATH ?? null,
      node: process.version,
      headed,
    },
    null,
    2,
  ),
)

const browser = await chromium.launch({
  executablePath,
  headless: !headed,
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
