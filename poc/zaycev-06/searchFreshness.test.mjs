import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { classifySearchSnapshot } from './searchFreshness.mjs'
import { readSearchDocument } from './bot.mjs'

const WINGS = ['247742/24774258']
const CREDO = ['9/9']

test('fresh results require the new query, a new document, and a different list', () => {
  assert.equal(
    classifySearchSnapshot({
      query: 'Кредо',
      url: 'https://zaycev.net/search?query_search=Крылья&type=all',
      hitIds: WINGS,
      previous: { query: 'Крылья', hitIds: WINGS },
      marked: false,
      settled: false,
    }).pending,
    true,
  )
  assert.equal(
    classifySearchSnapshot({
      query: 'Кредо',
      url: 'https://zaycev.net/search?query_search=Кредо&type=all',
      hitIds: WINGS,
      previous: { query: 'Крылья', hitIds: WINGS },
      marked: true,
      settled: true,
    }).error,
    'SEARCH_STALE',
  )
  assert.equal(
    classifySearchSnapshot({
      query: 'Кредо',
      url: 'https://zaycev.net/search?query_search=Кредо&type=all',
      hitIds: CREDO,
      inputValue: 'Крылья',
      previous: { query: 'Крылья', hitIds: WINGS },
      marked: false,
      settled: true,
    }).error,
    'SEARCH_URL_MISMATCH',
  )
  assert.equal(
    classifySearchSnapshot({
      query: 'Кредо',
      url: 'https://zaycev.net/search?query_search=Кредо&type=all',
      hitIds: CREDO,
      inputValue: 'Кредо',
      previous: { query: 'Крылья', hitIds: WINGS },
      marked: false,
      settled: false,
    }).ok,
    true,
  )
  assert.equal(
    classifySearchSnapshot({
      query: 'Крылья',
      url: 'https://zaycev.net/search?query_search=Крылья&type=all',
      hitIds: WINGS,
      previous: { query: 'Крылья', hitIds: WINGS },
      marked: false,
      settled: false,
    }).ok,
    true,
  )
})

test('search parser skips the player bar and keeps the result list', () => {
  const window = new Window()
  window.document.body.innerHTML = `
    <div data-qa="player">
      <a href="/pages/247742/24774258.shtml" data-qa="track-link"><span>Крылья</span></a>
      <a href="/artist/1.shtml" data-qa="artist-link">Rozhden</a>
    </div>
    <ul>
      <li>
        <a href="/pages/9/9.shtml" data-qa="track-link"><span>Кредо</span></a>
        <a href="/artist/2.shtml" data-qa="artist-link">Кино</a>
      </li>
    </ul>
  `
  const parsed = window.eval(`(${readSearchDocument.toString()})()`)
  const ids = [...parsed.hits].map((hit) => String(hit.externalId))
  assert.deepEqual(ids, ['9/9'])
  assert.equal(String(parsed.hits[0].title), 'Кредо')
  assert.equal(String(parsed.hits[0].artist), 'Кино')
})
