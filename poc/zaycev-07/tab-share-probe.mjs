import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { release } from 'node:os'
import { chromium } from 'playwright'
import { createStandServer, STAND_HOST } from './server.mjs'

process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN = 'zaycev-07-bridge-secret'

const root = dirname(fileURLToPath(import.meta.url))
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

const bot = {
  async readState() {
    return { connected: false, playing: false }
  },
}
const { server } = createStandServer(bot)
await new Promise((resolve) => server.listen(0, STAND_HOST, resolve))
const address = server.address()
const port = typeof address === 'object' && address ? address.port : 0

const browser = await chromium.launch({
  channel: 'chrome',
  headless: false,
})
const result = {
  os: release(),
  browser: browser.version(),
  flags: [],
  toneStatus: null,
  shareStatus: null,
  pending: null,
  mediaElements: null,
  wsOpened: null,
}
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } })
  await page.goto(`http://127.0.0.1:${port}/capture`, { waitUntil: 'domcontentloaded' })
  await page.click('#tone')
  await page.waitForFunction(() => document.querySelector('#status')?.textContent?.includes('Свой тон'))
  result.toneStatus = await page.locator('#status').innerText()
  await page.click('#share-self')
  await page.waitForTimeout(6000)
  const observed = await page.evaluate(() => ({
    shareStatus: document.querySelector('#status')?.textContent ?? '',
    mediaElements: document.querySelectorAll('audio, video').length,
    wsOpened: typeof WebSocket !== 'undefined' && performance.getEntriesByType('resource').some((entry) => entry.name.includes('audio-bridge')),
  }))
  Object.assign(result, observed)
  result.pending = observed.shareStatus.includes('Открыто окно Chrome')
  await page.screenshot({ path: join(artifacts, 'tab-share.png') })
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
}

writeFileSync(join(artifacts, 'tab-share.json'), JSON.stringify(result, null, 2))
process.stdout.write(`${JSON.stringify(result)}\n`)
