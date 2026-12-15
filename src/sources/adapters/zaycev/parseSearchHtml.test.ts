import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  mapZaycevSearchHitsToTracks,
  parseZaycevSearchArtists,
  parseZaycevSearchHits,
} from './parseSearchHtml.ts'
import { buildZaycevTrackUrl } from './urls.ts'
import { openZaycevTrackInSite } from './openZaycevTrack.ts'

const fixture = `
<article>
<a href="/pages/247742/24774258.shtml" title="Rozhden - Крылья" class="x" data-qa="track-link"><span>Крылья</span></a><a href="/artist/490439.shtml" title="Rozhden " class="y" data-qa="artist-link"><span>Rozhden</span></a>
</article>
<div><time class="t" data-qa="track-duration">03:48</time></div>
<img src="https://cdnimg.zaycev.net/commonImage/album/track/44415/square100.webp" alt="Фото" />
<a href="/pages/248319/24831992.shtml" title="Волк - Крылья" data-qa="track-link"><span>Крылья</span></a><a href="/artist/115326.shtml" data-qa="artist-link"><span>Волк</span></a>
<time data-qa="track-duration">03:21</time>
`

test('parseZaycevSearchHits extracts stable ids and metadata', () => {
  const hits = parseZaycevSearchHits(fixture)
  assert.equal(hits.length, 2)
  assert.equal(hits[0]?.externalId, '247742/24774258')
  assert.equal(hits[0]?.title, 'Крылья')
  assert.equal(hits[0]?.artist, 'Rozhden')
  assert.equal(hits[0]?.artistExternalId, '490439')
  assert.equal(hits[0]?.durationMs, (3 * 60 + 48) * 1000)
  assert.match(hits[0]?.coverUrl ?? '', /cdnimg\.zaycev\.net/)

  const tracks = mapZaycevSearchHitsToTracks(hits)
  assert.equal(tracks[0]?.id, 'zaycev:247742/24774258')
  assert.equal(tracks[0]?.sourceId, 'zaycev')
  assert.ok(tracks[0]?.tags?.includes('zaycev-external'))
  assert.equal(
    buildZaycevTrackUrl(tracks[0]!.externalId),
    'https://zaycev.net/pages/247742/24774258.shtml',
  )
})

test('parseZaycevSearchArtists keeps distinct artists from the same results', () => {
  const artists = parseZaycevSearchArtists(fixture)
  assert.deepEqual(
    artists.map((artist) => artist.name),
    ['Rozhden', 'Волк'],
  )
  assert.equal(artists[0]?.externalId, '490439')
})

test('openZaycevTrackInSite opens official page without inventing embed', () => {
  const calls: string[] = []
  const result = openZaycevTrackInSite('247742/24774258', (url) => {
    calls.push(url)
    return {} as Window
  })
  assert.equal(result.ok, true)
  assert.deepEqual(calls, ['https://zaycev.net/pages/247742/24774258.shtml'])
})

test('live search fixture from PoC parses when present', () => {
  const path = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../poc/zaycev-04/artifacts/search.html',
  )
  let html = ''
  try {
    html = readFileSync(path, 'utf8')
  } catch {
    return
  }
  if (!html.includes('data-qa="track-link"')) {
    return
  }
  const hits = parseZaycevSearchHits(html)
  assert.ok(hits.length >= 1)
  assert.ok(hits.every((hit) => /^\d+\/\d+$/.test(hit.externalId)))
  assert.ok(hits.every((hit) => hit.title.length > 0 && hit.artist.length > 0))
})
