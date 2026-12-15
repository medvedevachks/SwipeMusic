import assert from 'node:assert/strict'
import test from 'node:test'
import { ZaycevBrowser } from './bot.mjs'

function hit(externalId, title, artist) {
  const [page, track] = externalId.split('/')
  const pagePath = `/pages/${page}/${track}.shtml`
  return {
    externalId,
    title,
    artist,
    pagePath,
    pageUrl: `https://zaycev.net${pagePath}`,
    durationLabel: '03:10',
    coverUrl: null,
  }
}

const CATALOG = new Map([
  ['Крылья', [hit('247742/24774258', 'Крылья', 'Rozhden')]],
  ['Кредо', [hit('9/9', 'Кредо', 'Кино')]],
  ['Корж', [hit('8/8', 'Самый счастливый', 'Макс Корж')]],
])

function createPlayer() {
  const page = {
    href: 'https://zaycev.net/pages/247742/24774258.shtml',
    playing: true,
    playerInfo: 'Крылья Rozhden',
    gotoCalls: [],
    fronts: 0,
    isClosed: () => false,
    url: () => page.href,
    bringToFront: async () => {
      page.fronts += 1
    },
    goto: async (url) => {
      page.gotoCalls.push(url)
      page.href = url
    },
    waitForTimeout: async () => undefined,
    evaluate: async (fn) => {
      const source = typeof fn === 'function' ? fn.toString() : String(fn)
      if (!source.includes('player-pause')) {
        throw new Error(`player evaluate: ${source.slice(0, 120)}`)
      }
      return {
        href: page.href,
        documentTitle: 'Крылья',
        heading: 'Крылья',
        listenLabel: page.playing ? 'Пауза' : 'Слушать',
        playerInfo: page.playerInfo,
        playing: page.playing,
        hasNext: true,
        hasPrevious: true,
        progressTrack: 200,
        progressFill: 40,
        seekLeft: 10,
        seekTop: 20,
        seekWidth: 200,
        seekHeight: 8,
        currentTimeSec: 4,
        durationSec: 200,
      }
    },
  }
  return page
}

function createSearchPage(mode) {
  const page = {
    href: 'https://zaycev.net/search?query_search=Крылья&type=all',
    mark: '',
    inputValue: 'Крылья',
    visibleHits: CATALOG.get('Крылья'),
    pendingQuery: null,
    gotos: [],
    fronts: 0,
    mode,
    isClosed: () => false,
    url: () => page.href,
    bringToFront: async () => {
      page.fronts += 1
    },
    screenshot: async () => undefined,
    waitForTimeout: async () => {
      if (page.pendingQuery) {
        page.commit(page.pendingQuery)
      }
    },
    commit(query) {
      page.pendingQuery = null
      page.inputValue = query
      page.visibleHits = CATALOG.get(query) ?? []
    },
    goto: async (url) => {
      page.gotos.push(url)
      page.href = url
      if (page.mode === 'stuck') {
        page.inputValue = new URL(url).searchParams.get('query_search') ?? page.inputValue
        return
      }
      page.mark = ''
      page.inputValue = ''
      page.visibleHits = []
      page.pendingQuery = new URL(url).searchParams.get('query_search')
    },
    evaluate: async (fn, arg) => {
      const source = typeof fn === 'function' ? fn.toString() : String(fn)
      if (typeof fn === 'function' && fn.length > 0) {
        page.mark = arg
        return undefined
      }
      if (source.includes('track-link')) {
        return { mark: page.mark, inputValue: page.inputValue, hits: page.visibleHits }
      }
      throw new Error(`search evaluate: ${source.slice(0, 120)}`)
    },
  }
  return page
}

function harness(mode, timeoutMs = 4000) {
  const player = createPlayer()
  const search = createSearchPage(mode)
  const bot = new ZaycevBrowser({
    artifactDir: 'C:\\Users\\Крис\\SwipeMusic\\poc\\zaycev-07\\artifacts',
    searchTimeoutMs: timeoutMs,
    searchPollMs: mode === 'stuck' ? timeoutMs : 1,
  })
  bot.page = player
  bot.context = {
    pages: () => [player, search],
    newPage: async () => search,
  }
  return { bot, player, search }
}

test('search while playing returns each new query and leaves the song tab alone', async () => {
  const { bot, player, search } = harness('delayed')
  const seen = []
  for (const query of ['Крылья', 'Кредо', 'Корж', 'Крылья']) {
    const result = await bot.search(query)
    assert.equal(result.ok, true, result.message)
    assert.equal(result.via, 'search-tab')
    assert.equal(result.playbackBefore, true)
    assert.equal(result.playbackAfter, true)
    assert.equal(result.playerInfoAfter, 'Крылья Rozhden')
    assert.equal(result.hits[0].title, CATALOG.get(query)[0].title)
    assert.equal(result.hits[0].artist, CATALOG.get(query)[0].artist)
    const ids = result.hits.map((item) => item.externalId).join(',')
    if (seen.length > 0) {
      assert.notEqual(ids, seen[seen.length - 1])
    }
    seen.push(ids)
  }
  assert.deepEqual(seen, ['247742/24774258', '9/9', '8/8', '247742/24774258'])
  assert.deepEqual(
    search.gotos.map((url) => new URL(url).searchParams.get('query_search')),
    ['Крылья', 'Кредо', 'Корж', 'Крылья'],
  )
  assert.deepEqual(player.gotoCalls, [])
  assert.equal(player.href, 'https://zaycev.net/pages/247742/24774258.shtml')
  assert.equal(player.playing, true)
  assert.equal(search.fronts, 0)
  assert.ok(player.fronts > 0)
})

test('stale results are cleared instead of returned', async () => {
  const { bot, player } = harness('stuck', 40)
  bot.lastHits = CATALOG.get('Крылья')
  const result = await bot.search('Кредо')
  assert.equal(result.ok, false)
  assert.equal(result.error, 'SEARCH_STALE')
  assert.deepEqual(result.hits, [])
  assert.deepEqual(bot.lastHits, [])
  assert.equal(result.playbackAfter, true)
  assert.deepEqual(player.gotoCalls, [])
  assert.equal(player.playing, true)
})

test('empty query clears the previous list', async () => {
  const bot = new ZaycevBrowser({ searchPollMs: 20, searchTimeoutMs: 40 })
  bot.lastHits = CATALOG.get('Крылья')
  const result = await bot.search('   ')
  assert.equal(result.error, 'EMPTY_QUERY')
  assert.deepEqual(result.hits, [])
  assert.deepEqual(bot.lastHits, [])
})
