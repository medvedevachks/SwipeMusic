import assert from 'node:assert/strict'
import test from 'node:test'
import { parseClockLabel, parseSearchHitsFromHtml } from './parseHits.mjs'

const FIXTURE = `
<li>
  <img src="https://cdnimg.zaycev.net/commonImage/cover.jpg" />
  <span data-qa="track-duration">03:48</span>
  <a href="/pages/247742/24774258.shtml" data-qa="track-link"><span>Крылья</span></a>
  <a href="/artist/99.shtml" data-qa="artist-link"><span>Rozhden</span></a>
</li>
<a href="/pages/1/2.shtml" data-qa="track-link"><span></span></a>
`

test('parser reads stable id, title, artist, cover, duration from SSR markup', () => {
  const hits = parseSearchHitsFromHtml(FIXTURE)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].externalId, '247742/24774258')
  assert.equal(hits[0].title, 'Крылья')
  assert.equal(hits[0].artist, 'Rozhden')
  assert.equal(hits[0].pageUrl, 'https://zaycev.net/pages/247742/24774258.shtml')
  assert.equal(hits[0].coverUrl, 'https://cdnimg.zaycev.net/commonImage/cover.jpg')
  assert.equal(hits[0].durationSec, 228)
})

test('parser does not invent hits from empty html', () => {
  assert.deepEqual(parseSearchHitsFromHtml('<html></html>'), [])
  assert.equal(parseClockLabel('nope'), null)
})
