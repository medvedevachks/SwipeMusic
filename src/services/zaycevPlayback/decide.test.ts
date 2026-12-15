import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  decideZaycevPlay,
  otherSourceShouldStopZaycev,
  presentZaycevPlayer,
  type ZaycevPlayProbe,
} from './decide.ts'

const ready: ZaycevPlayProbe = {
  dev: true,
  iceStatus: 200,
  icePolicy: 'relay',
  playStatus: 200,
  playOk: true,
  playError: null,
  playMessage: null,
  botPlaying: true,
  playerInfo: 'Крылья Rozhden',
  publisherConnected: true,
  bridgeAudio: 'playing',
  phoneHeard: true,
  phoneWaitExpired: false,
  listensHere: true,
}

test('source appears only after the phone receives audio', () => {
  const heard = decideZaycevPlay(ready)
  assert.equal(heard.phase, 'playing')
  assert.equal(heard.showSource, true)
  const botOnly = decideZaycevPlay({ ...ready, phoneHeard: false, phoneWaitExpired: false })
  assert.equal(botOnly.phase, 'starting')
  assert.equal(botOnly.showSource, false)
  const missed = decideZaycevPlay({ ...ready, phoneHeard: false, phoneWaitExpired: true })
  assert.equal(missed.phase, 'failed')
  assert.equal(missed.showSource, false)
  const pc = decideZaycevPlay({ ...ready, phoneHeard: false, listensHere: false })
  assert.equal(pc.showSource, false)
  assert.match(pc.message ?? '', /iPhone/)
})

test('chrome, turn, capture and login stay distinct and are not a successful play', () => {
  const offline = decideZaycevPlay({
    ...ready,
    playStatus: 502,
    playOk: false,
    botPlaying: false,
    playError: 'STAND_OFFLINE',
  })
  assert.equal(offline.phase, 'needs-chrome')
  assert.match(offline.message ?? '', /STAND_OFFLINE/)
  assert.equal((offline.message ?? '').includes('Chrome бота не запущен'), false)
  const crashed = decideZaycevPlay({
    ...ready,
    playStatus: 500,
    playOk: false,
    botPlaying: false,
    playError: 'COMMAND_FAILED',
    playMessage: 'browserType.launchPersistentContext: Target page, context or browser has been closed',
  })
  assert.equal(crashed.phase, 'failed')
  assert.match(crashed.message ?? '', /Target page, context or browser has been closed/)
  assert.equal((crashed.message ?? '').includes('Chrome бота не запущен'), false)
  const browser = decideZaycevPlay({
    ...ready,
    playStatus: 422,
    playOk: false,
    botPlaying: false,
    playError: 'BROWSER_OFFLINE',
  })
  assert.equal(browser.phase, 'needs-chrome')
  assert.match(browser.message ?? '', /Chrome бота не запущен/)
  assert.equal(decideZaycevPlay({ ...ready, icePolicy: null, iceStatus: 200 }).phase, 'needs-turn')
  assert.equal(
    decideZaycevPlay({ ...ready, publisherConnected: false, bridgeAudio: 'idle' }).phase,
    'needs-capture',
  )
  assert.equal(decideZaycevPlay({ ...ready, playStatus: 401 }).phase, 'needs-login')
  assert.equal(decideZaycevPlay({ ...ready, dev: false }).phase, 'failed')
})

test('player shows title and artist without the source until audio is confirmed', () => {
  const waiting = presentZaycevPlayer({
    phase: 'starting',
    title: 'Крылья',
    artist: 'Rozhden',
    heard: false,
  })
  assert.equal(waiting.active, true)
  assert.equal(waiting.title, 'Крылья')
  assert.equal(waiting.artist, 'Rozhden')
  assert.equal(waiting.playing, false)
  assert.equal(waiting.sourceLabel, null)
  assert.equal(waiting.canTransport, true)
  const playing = presentZaycevPlayer({
    phase: 'playing',
    title: 'Кредо',
    artist: 'Кино',
    heard: true,
  })
  assert.equal(playing.playing, true)
  assert.equal(playing.sourceLabel, 'Zaycev.net')
  assert.equal(playing.canTransport, true)
})

test('search plays a zaycev track in the existing session', () => {
  const search = readFileSync(new URL('../../pages/Search.tsx', import.meta.url), 'utf8')
  assert.match(search, /useZaycevSession\.getState\(\)\.play\(selected\)/)
  assert.equal(search.includes('openZaycevTrackInSite'), false)
})

test('another source stops zaycev, including a pending switch', () => {
  assert.equal(
    otherSourceShouldStopZaycev({
      phase: 'playing',
      audioPlaying: true,
      audioSourceId: 'yandex-music',
      pendingSourceId: null,
    }),
    true,
  )
  assert.equal(
    otherSourceShouldStopZaycev({
      phase: 'starting',
      audioPlaying: false,
      audioSourceId: 'yandex-music',
      pendingSourceId: 'yandex-music',
    }),
    true,
  )
  assert.equal(
    otherSourceShouldStopZaycev({
      phase: 'starting',
      audioPlaying: true,
      audioSourceId: 'yandex-music',
      pendingSourceId: null,
    }),
    false,
  )
})
