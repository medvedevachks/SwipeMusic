/**
 * Local smoke: auth server + Playwright publisher + same-origin viewer.
 * Checks remote audio track + non-silent AnalyserNode (not a substitute for phone hearing).
 */
import { createServer } from 'node:http'
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { dirname, join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright'

const root = dirname(fileURLToPath(import.meta.url))
const repo = join(root, '..', '..')
const tonePath = join(root, 'fixtures', 'tone.wav')
const token = 'zaycev-07-bridge-secret'

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const base = process.env.LOCALAPPDATA || join(homedir(), '.cache')
  process.env.PLAYWRIGHT_BROWSERS_PATH = join(base, 'ms-playwright')
}

if (!existsSync(tonePath)) {
  console.error('run: node poc/zaycev-05/generate-tone.mjs')
  process.exit(1)
}

const dataDir = mkdtempSync(join(tmpdir(), 'ab-smoke-'))
const dbPath = join(dataDir, 'db.sqlite')
const authPort = 8799

const auth = spawn(
  process.execPath,
  ['--experimental-strip-types', join(repo, 'server', 'index.ts')],
  {
    cwd: repo,
    env: {
      ...process.env,
      PORT: String(authPort),
      DATABASE_PATH: dbPath,
      NODE_ENV: 'development',
      MAIL_TRANSPORT: 'console',
      APP_PUBLIC_URL: 'http://127.0.0.1:5173',
      SWIPE_DEV_AUDIO_BRIDGE_TOKEN: token,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
)

function waitLog(regex, ms = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${regex}`)), ms)
    const onData = (buf) => {
      const text = String(buf)
      process.stdout.write(`[auth] ${text}`)
      if (regex.test(text)) {
        clearTimeout(timer)
        auth.stdout.off('data', onData)
        auth.stderr.off('data', onData)
        resolve()
      }
    }
    auth.stdout.on('data', onData)
    auth.stderr.on('data', onData)
  })
}

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.wav': 'audio/wav',
}

const staticServer = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const rel = url.pathname === '/' ? '/publisher.html' : url.pathname
  const filePath = join(root, rel.replace(/^\//, ''))
  if (!filePath.startsWith(root) || !existsSync(filePath)) {
    res.writeHead(404)
    res.end('nf')
    return
  }
  res.writeHead(200, { 'Content-Type': mime[extname(filePath)] || 'application/octet-stream' })
  res.end(readFileSync(filePath))
})

await new Promise((resolve, reject) => {
  staticServer.once('error', reject)
  staticServer.listen(0, '127.0.0.1', resolve)
})
const pubPort = staticServer.address().port

let failed = false
try {
  await waitLog(new RegExp(`listening on 127\\.0\\.0\\.1:${authPort}`))

  const email = `smoke-${Date.now()}@example.com`
  const password = 'Password123!'
  const reg = await fetch(`http://127.0.0.1:${authPort}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://127.0.0.1:5173',
    },
    body: JSON.stringify({
      firstName: 'Smoke',
      lastName: 'Test',
      email,
      password,
    }),
  })
  if (reg.status !== 201) {
    throw new Error(`register ${reg.status} ${await reg.text()}`)
  }
  const setCookie = reg.headers.getSetCookie?.()[0] ?? reg.headers.get('set-cookie') ?? ''
  const cookiePair = setCookie.split(';')[0]
  const eq = cookiePair.indexOf('=')
  const cookieName = cookiePair.slice(0, eq)
  const cookieValue = cookiePair.slice(eq + 1)

  const executablePath = chromium.executablePath()
  if (!existsSync(executablePath)) {
    throw new Error(`Playwright Chromium missing: ${executablePath}`)
  }
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'],
  })

  const pub = await browser.newPage()
  pub.on('console', (m) => console.log(`[pub] ${m.text()}`))
  const signal = `ws://127.0.0.1:${authPort}/api/dev/audio-bridge/ws`
  const audioUrl = `http://127.0.0.1:${pubPort}/fixtures/tone.wav`
  const pageUrl =
    `http://127.0.0.1:${pubPort}/publisher.html` +
    `?signal=${encodeURIComponent(signal)}` +
    `&audio=${encodeURIComponent(audioUrl)}` +
    `#token=${encodeURIComponent(token)}`
  await pub.goto(pageUrl)
  await pub.waitForFunction(() => window.__audioBridge != null, null, { timeout: 15000 })

  const viewCtx = await browser.newContext()
  await viewCtx.addCookies([
    {
      name: cookieName,
      value: cookieValue,
      domain: '127.0.0.1',
      path: '/',
      httpOnly: true,
      secure: false,
      sameSite: 'Lax',
    },
  ])
  const view = await viewCtx.newPage()
  view.on('console', (m) => console.log(`[view] ${m.text()}`))
  await view.goto(`http://127.0.0.1:${authPort}/api/dev/audio-bridge/viewer`)
  await view.waitForFunction(() => window.__registered === true, null, { timeout: 15000 })

  await view.evaluate(() => window.__control('play'))
  await pub.waitForFunction(
    () => {
      const audio = document.getElementById('audio')
      return Boolean(audio && !audio.paused)
    },
    null,
    { timeout: 15000 },
  )

  await view.waitForFunction(() => window.__track?.readyState === 'live', null, {
    timeout: 20000,
  })

  // Give Opus a moment, then sample analyser
  await view.waitForTimeout(1500)
  const level = await view.evaluate(async () => {
    if (window.__audioCtx?.state === 'suspended') {
      await window.__audioCtx.resume()
    }
    let best = 0
    for (let i = 0; i < 20; i += 1) {
      best = Math.max(best, window.__level())
      await new Promise((r) => setTimeout(r, 100))
    }
    return best
  })

  console.log(JSON.stringify({ ok: true, level }, null, 2))
  if (!(level > 1)) {
    throw new Error(`audio level too low: ${level}`)
  }

  await view.evaluate(() => window.__control('pause'))
  await pub.waitForFunction(
    () => {
      const audio = document.getElementById('audio')
      return Boolean(audio && audio.paused && audio.currentTime > 0)
    },
    null,
    { timeout: 10000 },
  )

  await view.evaluate(() => window.__control('play'))
  await pub.waitForFunction(
    () => {
      const audio = document.getElementById('audio')
      return Boolean(audio && !audio.paused)
    },
    null,
    { timeout: 10000 },
  )

  await view.evaluate(() => window.__control('stop'))
  await pub.waitForFunction(
    () => {
      const audio = document.getElementById('audio')
      return Boolean(audio && audio.paused && audio.currentTime === 0)
    },
    null,
    { timeout: 10000 },
  )

  // Reconnect viewer after stop
  await view.reload()
  await view.waitForFunction(() => window.__registered === true, null, { timeout: 15000 })
  await view.evaluate(() => window.__control('play'))
  await view.waitForFunction(() => window.__track?.readyState === 'live', null, {
    timeout: 20000,
  })
  await view.waitForTimeout(1000)
  const level2 = await view.evaluate(() => window.__level())
  console.log(JSON.stringify({ reconnectLevel: level2 }, null, 2))
  if (!(level2 > 1)) {
    throw new Error(`reconnect audio level too low: ${level2}`)
  }

  await browser.close()
  console.log('SMOKE_PASS')
} catch (error) {
  failed = true
  console.error('SMOKE_FAIL', error)
} finally {
  auth.kill()
  staticServer.close()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* Windows может ещё держать sqlite сразу после kill. */
  }
}

process.exit(failed ? 1 : 0)
