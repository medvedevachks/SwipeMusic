import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ZaycevBrowser } from '../zaycev-06/bot.mjs'
import { captureTitleForSession } from './captureLaunch.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const captureHtml = readFileSync(join(root, '../zaycev-07/capture.html'), 'utf8')
const title = captureTitleForSession('botcheck1')
const home = `<!doctype html><meta charset="utf-8" /><title>home</title><button id="arm">arm</button><script>
document.querySelector('#arm').onclick = async () => {
  const ctx = new AudioContext()
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  gain.gain.value = 0.2
  osc.frequency.value = 440
  osc.connect(gain)
  gain.connect(ctx.destination)
  osc.start()
  if (ctx.state === 'suspended') await ctx.resume()
  window.__armed = true
}
</script>`
const capture = captureHtml
  .replaceAll('__SIGNAL_JSON__', JSON.stringify('ws://127.0.0.1:9/unused'))
  .replaceAll('__BRIDGE_TOKEN_JSON__', JSON.stringify(''))
  .replaceAll('__ICE_JSON__', JSON.stringify({ policy: 'all', iceServers: [] }))
  .replaceAll('data-title=""', `data-title="${title}"`)

const server = createServer((req, res) => {
  const body = (req.url ?? '').startsWith('/capture') ? capture : home
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(body)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const port = typeof address === 'object' && address ? address.port : 0
const dir = mkdtempSync(join(tmpdir(), 'zaycev-09-'))

const capturePageScript = `
  const original = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getDisplayMedia = async function (constraints) {
    const stream = await original(constraints)
    const track = stream.getAudioTracks()[0] || null
    const video = stream.getVideoTracks()[0] || null
    const settings = track && track.getSettings ? track.getSettings() : {}
    let rms = null
    let outbound = 0
    if (track) {
      const meter = new AudioContext()
      const source = meter.createMediaStreamSource(new MediaStream([track]))
      const analyser = meter.createAnalyser()
      analyser.fftSize = 2048
      source.connect(analyser)
      await new Promise((resolve) => setTimeout(resolve, 300))
      const data = new Float32Array(analyser.fftSize)
      analyser.getFloatTimeDomainData(data)
      let sum = 0
      for (const value of data) sum += value * value
      rms = Math.sqrt(sum / data.length)
      const left = new RTCPeerConnection()
      const right = new RTCPeerConnection()
      left.onicecandidate = (event) => { if (event.candidate) right.addIceCandidate(event.candidate) }
      right.onicecandidate = (event) => { if (event.candidate) left.addIceCandidate(event.candidate) }
      left.addTrack(track, new MediaStream([track]))
      const offer = await left.createOffer()
      await left.setLocalDescription(offer)
      await right.setRemoteDescription(offer)
      const answer = await right.createAnswer()
      await right.setLocalDescription(answer)
      await left.setRemoteDescription(answer)
      const deadline = Date.now() + 3000
      while (Date.now() < deadline) {
        const stats = await left.getStats()
        stats.forEach((report) => {
          if (report.type === 'outbound-rtp' && report.kind === 'audio') outbound = report.packetsSent || 0
        })
        if (outbound > 0) break
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      left.close()
      right.close()
      await meter.close()
    }
    window.__result = {
      audioTracks: stream.getAudioTracks().length,
      surface: video && video.getSettings ? video.getSettings().displaySurface || null : null,
      suppressLocalAudioPlayback: settings.suppressLocalAudioPlayback ?? null,
      rms,
      outbound,
    }
    return stream
  }
`
async function measure(profileName) {
  const bot = new ZaycevBrowser({
    profileDir: join(dir, profileName),
    artifactDir: join(dir, `${profileName}-art`),
    captureTitle: title,
    homeUrl: `http://127.0.0.1:${port}/`,
  })
  await bot.start()
  await bot.context.addInitScript(capturePageScript)
  await bot.page.click('#arm')
  await bot.page.waitForFunction(() => window.__armed === true)
  const opened = await bot.autoCapture(`http://127.0.0.1:${port}/capture`)
  const capturePage = bot.context.pages().find((page) => page.url().includes('/capture'))
  await capturePage.waitForFunction(() => window.__result, null, { timeout: 15000 })
  const measured = await capturePage.evaluate(() => window.__result)
  await bot.stop()
  return { opened: opened.ok === true, href: opened.href ?? null, error: opened.error ?? null, measured }
}

const first = await measure('first')
const recovered = await measure('second')
const report = { title, first, recovered }
process.stdout.write(`${JSON.stringify(report)}\n`)
await new Promise((resolve) => server.close(resolve))
rmSync(dir, { recursive: true, force: true })
