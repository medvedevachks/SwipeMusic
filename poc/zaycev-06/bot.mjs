import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { playerMatchesHit } from './playTarget.mjs'
import { capturePageUrl } from '../zaycev-07/captureUrl.mjs'
const ROOT = dirname(fileURLToPath(import.meta.url))
const PROFILE = join(ROOT, '.chrome-profile')
const ARTIFACTS = join(ROOT, 'artifacts')

const READ_STATE_JS = `(() => {
  const roots = []
  const visit = (node) => {
    if (!node || roots.includes(node)) return
    roots.push(node)
    const children = node.querySelectorAll ? node.querySelectorAll('*') : []
    for (const el of children) {
      if (el.shadowRoot) visit(el.shadowRoot)
    }
  }
  visit(document)
  const queryAll = (selector) => roots.flatMap((root) => [...root.querySelectorAll(selector)])
  const labelOf = (el) =>
    (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || '')
      .replace(/\\s+/g, ' ')
      .trim()
  const buttons = queryAll('[aria-label], button').map((el) => ({
    label: labelOf(el).slice(0, 160),
    disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
  }))
  const audios = queryAll('audio, video').map((el) => ({
    tag: el.tagName,
    paused: el.paused,
    currentTime: Number(el.currentTime) || 0,
    duration: Number.isFinite(el.duration) ? el.duration : null,
    srcHost: (() => {
      try { return el.currentSrc ? new URL(el.currentSrc).host : '' } catch { return '' }
    })(),
  }))
  const nextBtn = queryAll('[aria-label]').find((el) => /Следующий трек/i.test(el.getAttribute('aria-label') || ''))
  let transport = nextBtn
  for (let hop = 0; transport && hop < 6; hop += 1) transport = transport.parentElement
  const clockRoot = transport || document.body
  const clocks = []
  for (const el of clockRoot.querySelectorAll('span, time, div')) {
    if (el.childNodes.length !== 1) continue
    const text = (el.textContent || '').trim()
    if (/^\\d{1,2}:\\d{2}$/.test(text)) clocks.push(text)
  }
  const sliders = queryAll('input[type="range"], [role="slider"]').length
  const titleEl = queryAll('[data-qa="track-link"]')[0]
  const artistEl = queryAll('[data-qa="artist-link"]')[0]
  const heading = document.querySelector('h1')?.innerText?.replace(/\\s+/g, ' ').trim() || null
  return {
    href: location.href,
    documentTitle: document.title,
    buttons,
    audios,
    clocks,
    sliders,
    heading,
    firstTrackTitle: titleEl ? titleEl.textContent.trim() : null,
    firstTrackArtist: artistEl ? artistEl.textContent.trim() : null,
  }
})()`

export class ZaycevBrowser {
  constructor(options = {}) {
    this.context = null
    this.page = null
    this.lastError = null
    this.lastHits = []
    this.artifactDir = options.artifactDir ?? ARTIFACTS
  }

  async start() {
    if (this.page && !this.page.isClosed()) {
      return { already: true, href: this.page.url() }
    }
    mkdirSync(PROFILE, { recursive: true })
    mkdirSync(this.artifactDir, { recursive: true })
    this.context = await chromium.launchPersistentContext(PROFILE, {
      channel: 'chrome',
      headless: process.env.ZAYCEV_BOT_HEADLESS === '1',
      viewport: { width: 1400, height: 900 },
      locale: 'ru-RU',
    })
    this.page = this.context.pages()[0] ?? (await this.context.newPage())
    await this.page.goto('https://zaycev.net/', { waitUntil: 'domcontentloaded', timeout: 45000 })
    await this.dismissOverlays()
    return { already: false, href: this.page.url(), title: await this.page.title() }
  }

  async stop() {
    await this.context?.close().catch(() => undefined)
    this.context = null
    this.page = null
  }

  async dismissOverlays() {
    const page = this.page
    if (!page) return
    for (const name of ['Закрыть', 'Не сейчас', 'Позже']) {
      const button = page.getByRole('button', { name }).first()
      if (await button.isVisible().catch(() => false)) {
        await button.click({ timeout: 1500 }).catch(() => undefined)
      }
    }
    await page.keyboard.press('Escape').catch(() => undefined)
  }

  async screenshot(name) {
    if (!this.page) return null
    const file = join(this.artifactDir, name)
    await this.page.screenshot({ path: file, fullPage: false }).catch(() => undefined)
    return file
  }

  async rawDom() {
    if (!this.page) return null
    return this.page.evaluate(READ_STATE_JS)
  }

  async readState() {
    if (!this.page) {
      return { connected: false, playing: false }
    }
    const raw = await this.page.evaluate(() => {
      const text = (el) => (el?.innerText || '').replace(/\s+/g, ' ').trim()
      const listen = document.querySelector('[data-qa="listen-track-button"]')
      const info = document.querySelector('[data-qa="player-info"]')
      const player = document.querySelector('[data-qa="player"]')
      const thin = player
        ? [...player.querySelectorAll('div')]
            .map((el) => {
              const rect = el.getBoundingClientRect()
              return { width: rect.width, height: rect.height, top: rect.top, left: rect.left }
            })
            .filter((rect) => rect.height >= 6 && rect.height <= 9 && rect.width > 4)
        : []
      const track = thin.reduce(
        (best, rect) => (rect.width > (best?.width ?? 0) ? rect : best),
        null,
      )
      const fill = thin
        .filter((rect) => track && rect.width < track.width - 40)
        .sort((a, b) => b.width - a.width)[0]
      const audio = [...document.querySelectorAll('audio')].find((el) => !el.paused)
      return {
        href: location.href,
        documentTitle: document.title,
        heading: document.querySelector('h1')?.innerText?.replace(/\s+/g, ' ').trim() || null,
        listenLabel: text(listen),
        playerInfo: text(info),
        playing: Boolean(document.querySelector('[data-qa="player-pause"]')) || /пауз/i.test(text(listen)),
        hasNext: Boolean(document.querySelector('[data-qa="player-next"]')),
        hasPrevious: Boolean(document.querySelector('[data-qa="player-previous"]')),
        progressTrack: track?.width ?? 0,
        progressFill: fill?.width ?? 0,
        seekLeft: track?.left ?? null,
        seekTop: track?.top ?? null,
        seekWidth: track?.width ?? 0,
        seekHeight: track?.height ?? 0,
        currentTimeSec: audio ? audio.currentTime : null,
        durationSec: audio && Number.isFinite(audio.duration) ? audio.duration : null,
      }
    })
    return {
      connected: true,
      ...raw,
      paused: !raw.playing,
      observedAt: new Date().toISOString(),
    }
  }

  async search(query) {
    const page = await this.ensure()
    const q = query.trim()
    if (!q) {
      return { ok: false, error: 'EMPTY_QUERY', hits: [] }
    }
    const before = await this.readState()
    let via = 'navigation'
    const box = await this.findSearchBox()
    if (before.playing && box) {
      await box.fill(q)
      await box.press('Enter')
      via = 'in-page'
      await page.waitForSelector('a[data-qa="track-link"]', { timeout: 20000 }).catch(() => undefined)
    } else {
      const url = `https://zaycev.net/search?query_search=${encodeURIComponent(q)}&type=all`
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 })
      await page.waitForSelector('a[data-qa="track-link"]', { timeout: 20000 }).catch(() => undefined)
    }
    await this.dismissOverlays()
    const hits = await page.evaluate(() => {
      const links = [...document.querySelectorAll('a[data-qa="track-link"]')]
      const seen = new Set()
      const rows = []
      for (const link of links) {
        const href = link.getAttribute('href') || ''
        const match = href.match(/^\/pages\/(\d+)\/(\d+)\.shtml$/)
        if (!match || seen.has(href)) continue
        seen.add(href)
        const card = link.closest('li') || link.parentElement
        const artist = card?.querySelector('a[data-qa="artist-link"]')?.textContent?.trim() || ''
        const title = link.textContent?.trim() || ''
        if (!title || !artist) continue
        const durationLabel = card?.querySelector('[data-qa="track-duration"]')?.textContent?.trim() || null
        const coverUrl = card?.querySelector('img')?.currentSrc || card?.querySelector('img')?.src || null
        rows.push({
          externalId: `${match[1]}/${match[2]}`,
          title,
          artist,
          pagePath: href,
          pageUrl: `https://zaycev.net${href}`,
          durationLabel,
          coverUrl,
        })
      }
      return rows
    })
    await this.screenshot('search.png')
    const after = await this.readState()
    this.lastHits = hits
    return {
      ok: hits.length > 0,
      query: q,
      url: page.url(),
      via,
      hits,
      playbackBefore: before.playing === true,
      playbackAfter: after.playing === true,
      playerInfoBefore: before.playerInfo ?? null,
      playerInfoAfter: after.playerInfo ?? null,
    }
  }

  async findSearchBox() {
    const page = this.page
    if (!page) return null
    const named = page.locator(
      'input[name="query_search"], input[type="search"], input[placeholder*="Поиск"], input[placeholder*="поиск"]',
    )
    const count = await named.count()
    for (let index = 0; index < count; index += 1) {
      const box = named.nth(index)
      if (await box.isVisible().catch(() => false)) return box
    }
    return null
  }

  async openTrack(hit) {
    const page = await this.ensure()
    if (!hit?.pageUrl?.startsWith('https://zaycev.net/pages/')) {
      return { ok: false, error: 'INVALID_TRACK_URL' }
    }
    await page.goto(hit.pageUrl, { waitUntil: 'domcontentloaded', timeout: 45000 })
    await this.dismissOverlays()
    const href = page.url()
    const ok = href.includes(`/pages/${hit.externalId}.shtml`) || href.includes(hit.pagePath)
    await this.screenshot('track.png')
    return { ok, href, title: await page.title() }
  }

  async clickAria(fragment, which = 'last') {
    const page = await this.ensure()
    const locator = page.locator(`[data-qa="${fragment}"], [aria-label*="${fragment}"]`)
    const count = await locator.count()
    if (!count) {
      return { ok: false, error: 'CONTROL_ABSENT', fragment }
    }
    const target = which === 'first' ? locator.first() : locator.last()
    await target.click({ timeout: 5000, noWaitAfter: true })
    return { ok: true, fragment, count }
  }

  async playHit(hit) {
    if (!hit?.pageUrl?.startsWith('https://zaycev.net/pages/') || !hit.externalId) {
      return { ok: false, error: 'HIT_REQUIRED' }
    }
    const opened = await this.openTrack(hit)
    if (!opened.ok) {
      return { ok: false, error: 'OPEN_FAILED', opened, externalId: hit.externalId }
    }
    const page = await this.ensure()
    const before = await this.readState()
    await this.dismissOverlays()
    const already = before.playing === true && playerMatchesHit(before.playerInfo, hit).ok
    if (!already) {
      const play = page.locator('[data-qa="listen-track-button"]:visible').first()
      if ((await play.count()) === 0) {
        return { ok: false, error: 'PLAY_CONTROL_ABSENT', before, href: page.url(), externalId: hit.externalId }
      }
      await play.click({ timeout: 5000, noWaitAfter: true })
    }
    const confirmed = await this.waitUntil((state) => state.playing === true, 12000)
    let advanced = false
    if (confirmed.ok && confirmed.state) {
      const firstFill = confirmed.state.progressFill ?? 0
      const firstTime = confirmed.state.currentTimeSec ?? 0
      let later = confirmed.state
      const started = Date.now()
      while (Date.now() - started < 8000) {
        await page.waitForTimeout(500)
        later = await this.readState()
        advanced =
          (later.progressFill ?? 0) > firstFill + 4 ||
          (later.currentTimeSec ?? 0) > firstTime + 0.4
        if (advanced) break
      }
      confirmed.later = later
      confirmed.advanced = advanced
    }
    await this.screenshot('play.png')
    const after = confirmed.later ?? confirmed.state ?? (await this.readState())
    const match = playerMatchesHit(after.playerInfo, hit)
    return {
      ok: Boolean(confirmed.ok && advanced && match.ok),
      advanced,
      match,
      externalId: hit.externalId,
      before,
      after,
      href: page.url(),
    }
  }

  async probeCapture() {
    const page = await this.ensure()
    const dom = await page.evaluate(() => ({
      audioElementCount: document.querySelectorAll('audio').length,
      videoElementCount: document.querySelectorAll('video').length,
      mediaCaptureStream:
        typeof HTMLMediaElement !== 'undefined' &&
        typeof HTMLMediaElement.prototype.captureStream === 'function',
      getDisplayMedia: typeof navigator.mediaDevices?.getDisplayMedia === 'function',
      audioContext: typeof AudioContext === 'function',
    }))
    return dom
  }

  async openCapture(raw) {
    const target = capturePageUrl(raw)
    if (!target) {
      return { ok: false, error: 'INVALID_CAPTURE_URL' }
    }
    if (!this.context) {
      await this.start()
    }
    const context = this.context
    if (!context) {
      return { ok: false, error: 'BROWSER_OFFLINE' }
    }
    const existing = context.pages().find((page) => {
      try {
        return new URL(page.url()).pathname === '/capture'
      } catch {
        return false
      }
    })
    const capture = existing ?? (await context.newPage())
    if (!existing || capture.url() !== target) {
      await capture.goto(target, { waitUntil: 'domcontentloaded', timeout: 15000 })
    }
    await capture.bringToFront()
    return { ok: true, href: capture.url() }
  }

  async pause() {
    const before = await this.readState()
    if (!before.playing) {
      return { ok: false, error: 'NOT_PLAYING', before }
    }
    const click = await this.clickAria('player-pause')
    if (!click.ok) {
      return { ok: false, error: 'PAUSE_CONTROL_ABSENT', before }
    }
    await this.page.waitForTimeout(900)
    const mid = await this.readState()
    await this.page.waitForTimeout(1000)
    const after = await this.readState()
    const timeA = mid.progressFill ?? mid.currentTimeSec ?? 0
    const timeB = after.progressFill ?? after.currentTimeSec ?? 0
    const stable = Math.abs(timeB - timeA) < 8
    await this.screenshot('pause.png')
    return {
      ok: before.playing === true && after.playing === false && stable,
      stable,
      before,
      after,
    }
  }

  async next() {
    return this.skip('player-next', 'next')
  }

  async previous() {
    return this.skip('player-previous', 'previous')
  }

  async skip(qa, name) {
    const before = await this.readState()
    const click = await this.clickAria(qa, 'first')
    if (!click.ok) {
      return { ok: false, error: 'CONTROL_ABSENT', action: name, before }
    }
    await this.page.waitForTimeout(1600)
    const after = await this.readState()
    const changed = Boolean(before.playerInfo && after.playerInfo && before.playerInfo !== after.playerInfo)
    await this.screenshot(`${name}.png`)
    return { ok: changed, action: name, before, after }
  }

  async seek(ratio = 0.4) {
    const page = await this.ensure()
    const before = await this.readState()
    const target = Math.min(0.8, Math.max(0.2, ratio))
    if (!before.seekWidth || before.seekLeft == null) {
      return { ok: false, error: 'SEEK_CONTROL_ABSENT', before }
    }
    const x = before.seekLeft + before.seekWidth * target
    const y = before.seekTop + Math.max(before.seekHeight, 4) / 2
    await page.mouse.click(x, y)
    await page.waitForTimeout(800)
    const after = await this.readState()
    const delta = Math.abs((after.progressFill ?? 0) - (before.progressFill ?? 0))
    await this.screenshot('seek.png')
    return { ok: delta >= 30, delta, before, after }
  }

  async ensure() {
    if (!this.page || this.page.isClosed()) {
      await this.start()
    }
    return this.page
  }

  async waitUntil(predicate, timeoutMs) {
    const started = Date.now()
    let state = await this.readState()
    while (Date.now() - started < timeoutMs) {
      if (predicate(state)) return { ok: true, state }
      await this.page.waitForTimeout(300)
      state = await this.readState()
    }
    return { ok: false, state }
  }
}
