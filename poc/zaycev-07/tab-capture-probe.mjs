import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { release } from 'node:os'
import { chromium } from 'playwright'

const root = dirname(fileURLToPath(import.meta.url))
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

const pageHtml = `<!doctype html>
<meta charset="utf-8" />
<title>own tone tab capture</title>
<button id="play" type="button">play own tone</button>
<button id="capture" type="button">capture tab</button>
<script>
  window.__playing = false
  window.__capture = null
  document.querySelector('#play').addEventListener('click', async () => {
    const ctx = new AudioContext()
    const osc = ctx.createOscillator()
    osc.frequency.value = 440
    const gain = ctx.createGain()
    gain.gain.value = 0.05
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    window.__playing = ctx.state === 'running' || ctx.state === 'suspended'
    window.__audioState = ctx.state
  })
  document.querySelector('#capture').addEventListener('click', async () => {
    try {
      const stream = await Promise.race([
        navigator.mediaDevices.getDisplayMedia({
          video: { displaySurface: 'browser' },
          audio: true,
          preferCurrentTab: true,
          selfBrowserSurface: 'include',
        }),
        new Promise((_, reject) => {
          setTimeout(() => {
            const error = new Error('permission dialog was not completed')
            error.name = 'PermissionTimeout'
            reject(error)
          }, 4000)
        }),
      ])
      window.__capture = {
        ok: true,
        audioTracks: stream.getAudioTracks().length,
        videoTracks: stream.getVideoTracks().length,
      }
      for (const track of stream.getTracks()) track.stop()
    } catch (error) {
      window.__capture = {
        ok: false,
        name: error?.name ?? 'Error',
        message: String(error?.message ?? error),
      }
    }
  })
</script>`

const server = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(pageHtml)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const port = typeof address === 'object' && address ? address.port : 0

const browser = await chromium.launch({
  channel: 'chrome',
  headless: false,
})
const result = {
  os: release(),
  browser: browser.version(),
  mediaElements: null,
  capture: null,
  constraints: null,
  tabCaptureApi: null,
}
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' })
  await page.click('#play')
  await page.waitForFunction(() => window.__playing === true)
  await page.click('#capture')
  await page.waitForFunction(() => window.__capture !== null, null, { timeout: 8000 })
  const observed = await page.evaluate(() => {
    const constraints = navigator.mediaDevices?.getSupportedConstraints?.() ?? {}
    return {
      mediaElements: document.querySelectorAll('audio, video').length,
      audioState: window.__audioState ?? null,
      hasGetDisplayMedia: typeof navigator.mediaDevices?.getDisplayMedia === 'function',
      constraints: {
        displaySurface: Boolean(constraints.displaySurface),
        suppressLocalAudioPlayback: Boolean(constraints.suppressLocalAudioPlayback),
      },
      tabCaptureApi: typeof window.chrome?.tabCapture === 'object',
      capture: window.__capture,
    }
  })
  Object.assign(result, observed)
  await page.screenshot({ path: join(artifacts, 'tab-capture.png') })
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
}

writeFileSync(join(artifacts, 'tab-capture.json'), JSON.stringify(result, null, 2))
process.stdout.write(`${JSON.stringify(result)}\n`)
if (!result.hasGetDisplayMedia || result.mediaElements !== 0) {
  process.exit(1)
}
