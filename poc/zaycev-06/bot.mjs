import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { choosePlayControl, playerMatchesHit, summarizePlayControls } from './playTarget.mjs'
import { capturePageUrl } from '../zaycev-07/captureUrl.mjs'
import { captureConfirmed, captureLaunchArgs } from '../zaycev-09/captureLaunch.mjs'
import {
  classifySearchSnapshot,
  queryFromSearchUrl,
  searchFailureMessage,
  searchRequestUrl,
} from './searchFreshness.mjs'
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

export function readSearchDocument() {
  const mark = document.documentElement?.dataset?.swipeSearch || ''
  const input = document.querySelector('input[name="query_search"]')
  const inputValue = input ? String(input.value || '').trim() : ''
  const links = [...document.querySelectorAll('a[data-qa="track-link"]')].filter(
    (link) => !link.closest('[data-qa="player"], [data-qa="player-info"]'),
  )
  const seen = new Set()
  const hits = []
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
    hits.push({
      externalId: `${match[1]}/${match[2]}`,
      title,
      artist,
      pagePath: href,
      pageUrl: `https://zaycev.net${href}`,
      durationLabel,
      coverUrl,
    })
  }
  return { mark, inputValue, hits }
}

export class ZaycevBrowser {
  constructor(options = {}) {
    this.context = null
    this.page = null
    this.searchPage = null
    this.lastError = null
    this.lastHits = []
    this.artifactDir = options.artifactDir ?? ARTIFACTS
    this.profileDir = options.profileDir ?? PROFILE
    this.captureTitle = options.captureTitle ?? null
    this.homeUrl = options.homeUrl ?? 'https://zaycev.net/'
    this.searchTimeoutMs = options.searchTimeoutMs ?? 20000
    this.searchPollMs = options.searchPollMs ?? 200
    this.intentionalStop = false
    this.crashHandler = null
  }

  watchCrash(handler) {
    this.crashHandler = handler
  }

  noteCrash(reason) {
    if (this.intentionalStop) return
    const handler = this.crashHandler
    this.crashHandler = null
    if (handler) handler(reason)
  }

  pageClosed() {
    try {
      return !this.page || this.page.isClosed()
    } catch {
      return true
    }
  }

  async reopenPlayer() {
    if (!this.context) return null
    let alive = false
    try {
      alive = this.context.pages().some((page) => !page.isClosed())
    } catch {
      alive = false
    }
    if (!alive) {
      await this.context.close().catch(() => undefined)
      this.context = null
      this.page = null
      this.searchPage = null
      return null
    }
    try {
      this.page = await this.context.newPage()
      await this.page.goto(this.homeUrl, { waitUntil: 'domcontentloaded', timeout: 45000 })
      await this.dismissOverlays()
      return { already: false, href: this.page.url(), title: await this.page.title() }
    } catch {
      await this.context.close().catch(() => undefined)
      this.context = null
      this.page = null
      this.searchPage = null
      return null
    }
  }

  async start() {
    if (this.page && !this.pageClosed()) {
      return { already: true, href: this.page.url() }
    }
    const reopened = await this.reopenPlayer()
    if (reopened) return reopened
    mkdirSync(this.profileDir, { recursive: true })
    mkdirSync(this.artifactDir, { recursive: true })
    this.intentionalStop = false
    this.context = await chromium.launchPersistentContext(this.profileDir, {
      channel: 'chrome',
      headless: process.env.ZAYCEV_BOT_HEADLESS === '1',
      viewport: { width: 1400, height: 900 },
      locale: 'ru-RU',
      args: captureLaunchArgs(this.captureTitle),
    })
    this.context.on('close', () => this.noteCrash('browser closed'))
    this.searchPage = null
    this.page = this.context.pages()[0] ?? (await this.context.newPage())
    await this.page.goto(this.homeUrl, { waitUntil: 'domcontentloaded', timeout: 45000 })
    await this.dismissOverlays()
    const arm = this.page.locator('#arm')
    if (await arm.count()) await arm.click({ timeout: 2000 }).catch(() => undefined)
    return { already: false, href: this.page.url(), title: await this.page.title() }
  }

  async stop() {
    this.intentionalStop = true
    this.crashHandler = null
    await this.context?.close().catch(() => undefined)
    this.context = null
    this.page = null
    this.searchPage = null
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
    if (this.pageClosed()) {
      this.page = null
      return { connected: false, playing: false, error: 'BROWSER_OFFLINE' }
    }
    let raw
    try {
      raw = await this.page.evaluate(() => {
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
        playerTitle: info?.querySelector('a[data-qa="track-link"], [data-qa="track-name"]')?.textContent?.replace(/\s+/g, ' ').trim() || null,
        playerArtist: info?.querySelector('a[data-qa="artist-link"], [data-qa="artist-name"]')?.textContent?.replace(/\s+/g, ' ').trim() || null,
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
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/has been closed|Target closed|Browser closed/i.test(message)) {
        this.page = null
        return {
          connected: false,
          playing: false,
          error: 'BROWSER_OFFLINE',
          message: message.split('\n')[0],
        }
      }
      throw error
    }
    return {
      connected: true,
      ...raw,
      paused: !raw.playing,
      observedAt: new Date().toISOString(),
    }
  }

  async search(query) {
    const q = String(query ?? '').trim()
    if (!q) {
      this.lastHits = []
      return { ok: false, error: 'EMPTY_QUERY', message: searchFailureMessage('EMPTY_QUERY'), hits: [], query: '' }
    }
    let before = { playing: false, playerInfo: null }
    try {
      const player = await this.ensure()
      before = await this.readState()
      const searchPage = await this.openSearchTab()
      const previousView = await this.readSearchView(searchPage)
      const previous = {
        query: queryFromSearchUrl(searchPage.url()),
        hitIds: previousView.hits.map((hit) => hit.externalId),
      }
      const token = `swipe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
      await searchPage
        .evaluate((value) => {
          document.documentElement.dataset.swipeSearch = value
        }, token)
        .catch(() => undefined)
      let landed
      try {
        await searchPage.goto(searchRequestUrl(q), { waitUntil: 'domcontentloaded', timeout: 45000 })
        landed = await this.waitForFreshHits(searchPage, q, previous, token)
      } catch (error) {
        landed = {
          ok: false,
          error: 'SEARCH_FAILED',
          hits: [],
          url: searchPage.url(),
          message: error instanceof Error ? error.message : searchFailureMessage('SEARCH_FAILED'),
        }
      }
      const after = await this.readState()
      const playback = {
        query: q,
        url: landed.url || searchPage.url(),
        via: 'search-tab',
        playbackBefore: before.playing === true,
        playbackAfter: after.playing === true,
        playerInfoBefore: before.playerInfo ?? null,
        playerInfoAfter: after.playerInfo ?? null,
      }
      if (!landed.ok) {
        this.lastHits = []
        return {
          ok: false,
          error: landed.error,
          message: landed.message || searchFailureMessage(landed.error),
          hits: [],
          ...playback,
        }
      }
      await searchPage
        .screenshot({ path: join(this.artifactDir, 'search.png'), fullPage: false })
        .catch(() => undefined)
      this.lastHits = landed.hits
      await player.bringToFront?.().catch(() => undefined)
      return { ok: true, hits: landed.hits, ...playback }
    } catch (error) {
      this.lastHits = []
      return {
        ok: false,
        error: 'SEARCH_FAILED',
        message: error instanceof Error ? error.message : searchFailureMessage('SEARCH_FAILED'),
        hits: [],
        query: q,
        via: 'search-tab',
        playbackBefore: before.playing === true,
        playbackAfter: before.playing === true,
        playerInfoBefore: before.playerInfo ?? null,
        playerInfoAfter: before.playerInfo ?? null,
      }
    } finally {
      await this.page?.bringToFront?.().catch(() => undefined)
    }
  }

  async openSearchTab() {
    const player = await this.ensure()
    if (!this.searchPage || this.searchPage.isClosed()) {
      if (!this.context) {
        throw new Error('BROWSER_OFFLINE')
      }
      this.searchPage = await this.context.newPage()
    }
    await player.bringToFront?.().catch(() => undefined)
    return this.searchPage
  }

  async readSearchView(page) {
    try {
      const view = await page.evaluate(readSearchDocument)
      return {
        mark: typeof view?.mark === 'string' ? view.mark : '',
        inputValue: typeof view?.inputValue === 'string' ? view.inputValue : '',
        hits: Array.isArray(view?.hits) ? view.hits : [],
      }
    } catch {
      return { mark: 'unread', inputValue: '', hits: [] }
    }
  }

  async waitForFreshHits(page, query, previous, token) {
    const pollMs = Math.max(1, this.searchPollMs)
    const maxPolls = Math.max(1, Math.ceil(this.searchTimeoutMs / pollMs))
    let last = {
      url: page.url(),
      hitIds: [],
      inputValue: '',
      marked: true,
      hits: [],
    }
    for (let poll = 0; poll < maxPolls; poll += 1) {
      const view = await this.readSearchView(page)
      last = {
        url: page.url(),
        hitIds: view.hits.map((hit) => hit.externalId),
        inputValue: view.inputValue,
        marked: view.mark === token || view.mark === 'unread',
        hits: view.hits,
      }
      const verdict = classifySearchSnapshot({
        query,
        url: last.url,
        hitIds: last.hitIds,
        inputValue: last.inputValue,
        previous,
        marked: last.marked,
        settled: false,
      })
      if (verdict.ok) {
        return { ok: true, hits: last.hits, url: last.url }
      }
      if (poll < maxPolls - 1) {
        await page.waitForTimeout(pollMs)
      }
    }
    const verdict = classifySearchSnapshot({
      query,
      url: last.url,
      hitIds: last.hitIds,
      inputValue: last.inputValue,
      previous,
      marked: last.marked,
      settled: true,
    })
    return {
      ok: false,
      error: verdict.error ?? 'SEARCH_FAILED',
      hits: [],
      url: last.url,
      message: searchFailureMessage(verdict.error ?? 'SEARCH_FAILED'),
    }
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

  async listPlayControls() {
    const page = await this.ensure()
    return page.evaluate(() => {
      const visible = (el) => {
        const style = getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
      }
      const rows = []
      const nodes = document.querySelectorAll(
        '[data-qa="listen-track-button"], [data-qa="player-play"], [data-qa="player-pause"], [data-qa="player-next"], [data-qa="player-previous"], button',
      )
      for (const el of nodes) {
        const qa = el.getAttribute('data-qa')
        const text = (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80)
        const aria = el.getAttribute('aria-label')
        const title = el.getAttribute('title')
        const playLike =
          qa === 'listen-track-button' ||
          qa === 'player-play' ||
          qa === 'player-pause' ||
          qa === 'player-next' ||
          qa === 'player-previous' ||
          /слуш|пауз|play/i.test(`${text} ${aria || ''} ${title || ''}`)
        if (!playLike) continue
        rows.push({ qa, text, aria, title, visible: visible(el) })
        if (rows.length >= 20) break
      }
      return rows
    })
  }

  logMissingPlayControl(href, state, controls) {
    const summary = summarizePlayControls(controls)
    console.warn(
      `[zaycev-bot] PLAY_CONTROL_ABSENT ${JSON.stringify({
        href,
        playing: state?.playing === true,
        playerInfo: state?.playerInfo ?? null,
        playerTitle: state?.playerTitle ?? null,
        controls: summary,
      })}`,
    )
    return summary
  }

  async waitForPlayChoice(hit, timeoutMs = 12000) {
    const started = Date.now()
    let state = await this.readState()
    let controls = []
    while (Date.now() - started < timeoutMs) {
      controls = await this.listPlayControls()
      const choice = choosePlayControl({ controls, state, hit })
      if (choice.action !== 'absent') {
        return { choice, state, controls }
      }
      await this.page.waitForTimeout(250)
      state = await this.readState()
    }
    return { choice: { action: 'absent' }, state, controls }
  }

  absentPlay(state, controls, externalId) {
    const href = this.page?.url() ?? null
    const summary = this.logMissingPlayControl(href, state, controls)
    return {
      ok: false,
      error: 'PLAY_CONTROL_ABSENT',
      message: 'Кнопка воспроизведения не появилась на странице трека.',
      before: state,
      href,
      externalId,
      controls: summary,
    }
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
    await this.dismissOverlays()
    const waited = await this.waitForPlayChoice(hit)
    const before = waited.state
    if (waited.choice.action === 'absent') {
      return this.absentPlay(before, waited.controls, hit.externalId)
    }
    if (waited.choice.action === 'click') {
      const play = page.locator(`[data-qa="${waited.choice.qa}"]:visible`).first()
      if ((await play.count()) === 0) {
        return this.absentPlay(before, waited.controls, hit.externalId)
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

  async resumeCurrent() {
    const before = await this.readState()
    if (before.playing) {
      return { ok: true, before, after: before }
    }
    const page = await this.ensure()
    const play = page.locator('[data-qa="player-play"]:visible, [data-qa="listen-track-button"]:visible').first()
    try {
      await play.waitFor({ state: 'visible', timeout: 8000 })
    } catch {
      const controls = await this.listPlayControls()
      return this.absentPlay(before, controls, null)
    }
    await play.click({ timeout: 5000, noWaitAfter: true })
    const confirmed = await this.waitUntil((state) => state.playing === true, 8000)
    const after = confirmed.state ?? (await this.readState())
    return { ok: Boolean(confirmed.ok && after.playing), before, after }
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

  async pinCaptureTitle() {
    if (!this.captureTitle || this.pageClosed()) return
    await this.page.evaluate((title) => {
      document.title = title
    }, this.captureTitle)
  }

  async autoCapture(raw) {
    await this.pinCaptureTitle()
    const opened = await this.openCapture(raw)
    if (!opened.ok) return opened
    const capture = this.context.pages().find((page) => {
      try {
        return new URL(page.url()).pathname === '/capture'
      } catch {
        return false
      }
    })
    if (!capture) return { ok: false, error: 'CAPTURE_PAGE_MISSING' }
    capture.on('close', () => this.noteCrash('capture closed'))
    await capture.click('#share-auto')
    const deadline = Date.now() + 20_000
    let report = null
    while (Date.now() < deadline) {
      report = await capture.evaluate(() => globalThis.__swipeCapture ?? null).catch(() => null)
      if (report?.error) return { ok: false, error: String(report.error), report }
      if (captureConfirmed(report)) return { ok: true, href: capture.url(), report }
      await capture.waitForTimeout(250)
    }
    return { ok: false, error: 'CAPTURE_UNCONFIRMED', report }
  }

  async ensure() {
    if (this.pageClosed()) {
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
