import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

const liveSearchHtml = `
<article class="sc-4szvkc-1 kGkqEz"><a href="/pages/247742/24774258.shtml" title="Rozhden - Крылья" class="sc-1vuj2t8-0 eNmyRn" data-qa="track-link"><span>Крылья</span></a><a href="/artist/490439.shtml" title="Rozhden " class="sc-1vuj2t8-0 eNmyRn" data-qa="artist-link"><span>Rozhden</span></a></article></div><div class="sc-1gnqile-1 hlzTPx"><time class="sc-1nm6ylw-0 SaGjF track-duration" data-qa="track-duration">03:48</time></div>
<meta content="https://cdnimg.zaycev.net/commonImage/album/track/44415/square100.webp" itemProp="thumbnailUrl"/>
<article class="sc-4szvkc-1 kGkqEz"><a data-qa="track-link" href="/pages/245116/24511687.shtml" title="Макс Корж - Мотылёк"><span>Мотылёк</span></a><a data-qa="artist-link" href="/artist/149135.shtml" title="Макс Корж "><span>Макс Корж</span></a></article>
<time data-qa="track-duration">03:58</time>
`

test('real zaycev search markup yields Rozhden and Макс Корж', () => {
  const hits = parseZaycevSearchHits(liveSearchHtml)
  assert.ok(hits.length >= 2, 'known public tracks must not parse as zero hits')
  assert.equal(hits[0]?.externalId, '247742/24774258')
  assert.equal(hits[0]?.title, 'Крылья')
  assert.equal(hits[0]?.artist, 'Rozhden')
  assert.equal(hits[0]?.durationMs, (3 * 60 + 48) * 1000)
  assert.match(hits[0]?.coverUrl ?? '', /cdnimg\.zaycev\.net/)
  const korzh = hits.find((hit) => hit.externalId === '245116/24511687')
  assert.equal(korzh?.title, 'Мотылёк')
  assert.equal(korzh?.artist, 'Макс Корж')
  assert.equal(korzh?.artistExternalId, '149135')
  const tracks = mapZaycevSearchHitsToTracks(hits)
  assert.ok(tracks.every((track) => track.sourceId === 'zaycev'))
})

test('lan vite proxies zaycev search html instead of the app shell', () => {
  const config = readFileSync(
    new URL('../../../../vite.config.ts', import.meta.url),
    'utf8',
  )
  const lan = config.slice(config.indexOf("mode === 'lan'"))
  assert.match(lan, /'\/api\/dev\/zaycev-html'/)
})
