import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = dirname(fileURLToPath(import.meta.url))
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

const TITLE = 'SwipeZaycevTarget'
const html = `<!doctype html>
<meta charset="utf-8" />
<title>${TITLE}</title>
<button id="arm" type="button">arm</button>
<button id="capture" type="button">capture</button>
<script>
  document.title = ${JSON.stringify(TITLE)}
  document.querySelector('#arm').addEventListener('click', async () => {
    const ctx = new AudioContext()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    gain.gain.value = 0.2
    osc.frequency.value = 440
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    if (ctx.state === 'suspended') await ctx.resume()
    window.__armed = { state: ctx.state, title: document.title }
  })
  document.querySelector('#capture').addEventListener('click', async () => {
    const supported = navigator.mediaDevices.getSupportedConstraints().suppressLocalAudioPlayback === true
    const audio = supported ? { suppressLocalAudioPlayback: true } : true
    try {
      const stream = await Promise.race([
        navigator.mediaDevices.getDisplayMedia({
          video: { displaySurface: 'browser' },
          audio,
          selfBrowserSurface: 'include',
        }),
        new Promise((_, reject) => {
          setTimeout(() => {
            const error = new Error('permission dialog was not completed')
            error.name = 'PermissionTimeout'
            reject(error)
          }, 8000)
        }),
      ])
      const track = stream.getAudioTracks()[0] || null
      const video = stream.getVideoTracks()[0] || null
      const settings = track && track.getSettings ? track.getSettings() : {}
      const videoSettings = video && video.getSettings ? video.getSettings() : {}
      let rms = null
      if (track) {
        const meter = new AudioContext()
        const source = meter.createMediaStreamSource(new MediaStream([track]))
        const analyser = meter.createAnalyser()
        analyser.fftSize = 2048
        source.connect(analyser)
        await new Promise((resolve) => setTimeout(resolve, 400))
        const data = new Float32Array(analyser.fftSize)
        analyser.getFloatTimeDomainData(data)
        let sum = 0
        for (const value of data) sum += value * value
        rms = Math.sqrt(sum / data.length)
        await meter.close()
      }
      window.__result = {
        supported,
        audioTracks: stream.getAudioTracks().length,
        videoTracks: stream.getVideoTracks().length,
        audioLabel: track ? track.label : null,
        videoLabel: video ? video.label : null,
        surface: videoSettings.displaySurface || null,
        suppressLocalAudioPlayback: settings.suppressLocalAudioPlayback ?? null,
        rms,
        pageTitle: document.title,
      }
      for (const item of stream.getTracks()) item.stop()
    } catch (error) {
      window.__result = {
        supported,
        error: error && error.name ? error.name : 'Error',
        message: String(error && error.message ? error.message : error),
        pageTitle: document.title,
      }
    }
  })
</script>`

const server = createServer((req, res) => {
  const capturePage = (req.url ?? '').startsWith('/capture')
  const body = capturePage
    ? html.replaceAll(`<title>${TITLE}</title>`, '<title>Swipe Capture Page</title>').replace(
        `document.title = ${JSON.stringify(TITLE)}`,
        'document.title = "Swipe Capture Page"',
      )
    : html
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(body)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const port = typeof address === 'object' && address ? address.port : 0

async function once(flag) {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: false,
    args: flag ? [`--auto-select-tab-capture-source-by-title=${TITLE}`] : [],
  })
  try {
    const target = await browser.newPage()
    await target.goto(`http://127.0.0.1:${port}/target`, { waitUntil: 'domcontentloaded' })
    await target.click('#arm')
    await target.waitForFunction(() => window.__armed)
    const capture = await browser.newPage()
    await capture.goto(`http://127.0.0.1:${port}/capture`, { waitUntil: 'domcontentloaded' })
    await capture.click('#capture')
    await capture.waitForFunction(() => window.__result, null, { timeout: 12000 })
    const result = await capture.evaluate(() => window.__result)
    const titles = await Promise.all([target.title(), capture.title()])
    return { browser: browser.version(), flag, titles, ...result }
  } finally {
    await browser.close()
  }
}

const withFlag = await once(true)
let recovered = null
try {
  recovered = await once(true)
} catch (error) {
  recovered = { error: error instanceof Error ? error.name : 'Error', message: String(error) }
}
const withoutFlag = await once(false)
const report = { withFlag, recovered, withoutFlag }
writeFileSync(join(artifacts, 'auto-capture.json'), JSON.stringify(report, null, 2))
process.stdout.write(`${JSON.stringify(report)}\n`)
await new Promise((resolve) => server.close(resolve))
