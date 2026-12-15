import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { mapZaycevSearchHitsToTracks } from '../../sources/adapters/zaycev/parseSearchHtml.ts'
import { resolveZaycevArtistTracks } from './zaycevArtistTracks.ts'

const rozhdenCard = `
<h1>Rozhden</h1>
<article><a href="/pages/247742/24774258.shtml" title="Rozhden - Крылья" data-qa="track-link"><span>Крылья</span></a><a href="/artist/490439.shtml" data-qa="artist-link"><span>Rozhden</span></a></article>
<time data-qa="track-duration">03:48</time>
<article><a href="/pages/248319/24831992.shtml" title="Волк - Крылья" data-qa="track-link"><span>Крылья</span></a><a href="/artist/115326.shtml" data-qa="artist-link"><span>Волк</span></a></article>
<time data-qa="track-duration">03:21</time>
`

const searchOnly = `
<h1>Rozhden</h1>
<p>Биография без списка песен</p>
`

test('artist page tracks stay with that artist and are not a search discography', () => {
  const resolved = resolveZaycevArtistTracks({
    externalId: '490439',
    artistPageHtml: rozhdenCard,
    searchHtml: `
      <a href="/pages/999001/99900101.shtml" data-qa="track-link"><span>Другое</span></a>
      <a href="/artist/490439.shtml" data-qa="artist-link"><span>Rozhden</span></a>
    `,
  })
  assert.equal(resolved.mode, 'artist-page')
  assert.equal(resolved.name, 'Rozhden')
  assert.equal(resolved.hits.length, 1)
  assert.equal(resolved.hits[0]?.externalId, '247742/24774258')
  assert.equal(resolved.hits[0]?.title, 'Крылья')
  assert.equal(resolved.hits[0]?.artistExternalId, '490439')
  const tracks = mapZaycevSearchHitsToTracks(resolved.hits)
  assert.equal(tracks[0]?.sourceId, 'zaycev')
  assert.equal(tracks[0]?.id, 'zaycev:247742/24774258')
})

test('missing artist track list falls back to name search filtered by artist id', () => {
  const resolved = resolveZaycevArtistTracks({
    externalId: '490439',
    artistPageHtml: searchOnly,
    searchHtml: rozhdenCard,
  })
  assert.equal(resolved.mode, 'name-search')
  assert.notEqual(resolved.mode, 'paginated')
  assert.equal(resolved.hits.length, 1)
  assert.equal(resolved.hits[0]?.title, 'Крылья')
  assert.equal(resolved.hits[0]?.artist, 'Rozhden')
  assert.equal(
    resolved.hits.some((hit) => hit.artistExternalId === '115326'),
    false,
  )
})

test('empty artist list is not reported as tracks', () => {
  const resolved = resolveZaycevArtistTracks({
    externalId: '490439',
    artistPageHtml: searchOnly,
    searchHtml: '<h1>Rozhden</h1>',
  })
  assert.equal(resolved.hits.length, 0)
  assert.equal(resolved.mode, 'name-search')
})

test('artist page plays zaycev through the session and does not send the user to an album', () => {
  const page = readFileSync(new URL('../../pages/ArtistPage.tsx', import.meta.url), 'utf8')
  const playAt = page.indexOf('useZaycevSession.getState().play(track)')
  const yandexAt = page.indexOf('getPlaybackIntent().playSearchTrack')
  assert.ok(playAt > 0)
  assert.ok(yandexAt > playAt)
  assert.match(page, /isZaycevTrack\(track\)/)
  assert.match(page, /Это не полная дискография/)
  assert.match(page, /Это не вся дискография/)
  const hintAt = page.indexOf('Откройте альбом.')
  const albumsGuard = page.lastIndexOf("albumsMode !== 'unsupported'", hintAt)
  assert.ok(albumsGuard !== -1 && hintAt - albumsGuard < 180)
  assert.match(page, /albumsMode === 'unsupported' \? null/)
})
