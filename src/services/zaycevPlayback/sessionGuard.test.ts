import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { readAudioBridgeState } from './bridgeState.ts'
import { zaycevLegacyMedia } from './legacyControls.ts'
import {
  observePhoneAudio,
  openPhoneAudioWindow,
  readPhoneAudioStats,
} from './phoneAudio.ts'
import { createZaycevSourceHandoff, type HandoffWatch } from './handoff.ts'
import {
  isZaycevPhoneAudioConfirmed,
  noteZaycevPhoneAudio,
  resetZaycevPhoneAudio,
} from './phoneAudio.ts'
import { decideViewerConnect, decideViewerHello, viewerErrorStopsRetry } from './viewerClaim.ts'

test('silence and a stale connection do not confirm playback', () => {
  const stale = resetZaycevPhoneAudio()
  const current = resetZaycevPhoneAudio()
  assert.equal(
    noteZaycevPhoneAudio({ connection: stale, packets: 40, audioLevel: 0.8 }),
    false,
  )
  assert.equal(isZaycevPhoneAudioConfirmed(), false)
  assert.equal(
    noteZaycevPhoneAudio({ connection: current, packets: 3, audioLevel: 0.9 }),
    false,
  )
  assert.equal(
    noteZaycevPhoneAudio({ connection: current, packets: 8, audioLevel: 0 }),
    false,
  )
  assert.equal(isZaycevPhoneAudioConfirmed(), false)
  assert.equal(
    noteZaycevPhoneAudio({ connection: current, packets: 9, audioLevel: 0.2 }),
    true,
  )
  const again = resetZaycevPhoneAudio()
  assert.equal(isZaycevPhoneAudioConfirmed(), false)
  assert.equal(
    noteZaycevPhoneAudio({ connection: again, packets: 9, audioLevel: 0.2 }),
    false,
  )
  assert.equal(
    noteZaycevPhoneAudio({ connection: again, packets: 10, audioLevel: 0.2 }),
    true,
  )
})

test('phone audio window ignores the previous connection after reconnect', () => {
  const first = openPhoneAudioWindow(1)
  const baselined = observePhoneAudio(first, { connection: 1, packets: 4, audioLevel: 0.5 })
  const heard = observePhoneAudio(baselined, { connection: 1, packets: 5, audioLevel: 0.5 })
  assert.equal(heard.confirmed, true)
  const reconnected = openPhoneAudioWindow(2)
  const ignored = observePhoneAudio(reconnected, { connection: 1, packets: 99, audioLevel: 1 })
  assert.equal(ignored.confirmed, false)
  assert.equal(ignored.baselinePackets, null)
})

test('audio stats use the audio inbound level, not packets alone', () => {
  const sample = readPhoneAudioStats([
    { type: 'inbound-rtp', kind: 'video', packetsReceived: 500, audioLevel: 0 },
    { type: 'inbound-rtp', kind: 'audio', packetsReceived: 12, audioLevel: 0 },
    { type: 'track', kind: 'audio', audioLevel: 0.4 },
  ])
  assert.deepEqual(sample, { packets: 12, audioLevel: 0.4 })
})

test('bridge status is read from the nested state', () => {
  assert.deepEqual(
    readAudioBridgeState({
      ok: true,
      state: { publisherConnected: true, viewerConnected: true, audio: 'playing' },
    }),
    { publisherConnected: true, viewerConnected: true, audio: 'playing' },
  )
})

test('a second viewer does not take an occupied slot', () => {
  assert.equal(
    decideViewerConnect({ viewerConnected: true, weHoldViewer: false, refusedThisAttempt: false }),
    'refuse',
  )
  assert.equal(
    decideViewerConnect({ viewerConnected: false, weHoldViewer: false, refusedThisAttempt: true }),
    'refuse',
  )
  assert.equal(
    decideViewerConnect({ viewerConnected: true, weHoldViewer: true, refusedThisAttempt: false }),
    'already',
  )
  assert.equal(
    decideViewerConnect({ viewerConnected: false, weHoldViewer: false, refusedThisAttempt: false }),
    'connect',
  )
  assert.equal(viewerErrorStopsRetry('VIEWER_OCCUPIED'), true)
  assert.equal(viewerErrorStopsRetry('PEER_MISSING'), false)
  assert.equal(decideViewerHello({ current: null, nextId: 'phone-tab-1' }), 'take')
  assert.equal(
    decideViewerHello({ current: { id: 'phone-tab-1', open: false }, nextId: 'phone-tab-2' }),
    'take',
  )
  assert.equal(
    decideViewerHello({ current: { id: 'pc-tab-1', open: true }, nextId: 'phone-tab-1' }),
    'occupied',
  )
  assert.equal(
    decideViewerHello({ current: { id: 'phone-tab-1', open: true }, nextId: 'phone-tab-1' }),
    'replace',
  )
})

test('control mode does not open a viewer from the LAN address', () => {
  const listener = readFileSync(new URL('../../components/player/ZaycevLanListener.tsx', import.meta.url), 'utf8')
  const session = readFileSync(new URL('./zaycevSession.ts', import.meta.url), 'utf8')
  assert.equal(listener.includes('location.hostname'), false)
  assert.match(listener, /role !== 'receiver'/)
  assert.match(listener, /pagehide/)
  assert.match(listener, /type: 'bye'/)
  const listens = session.slice(session.indexOf('function listensHere'), session.indexOf('function waitForPhoneAudio'))
  assert.match(listens, /zaycevListensHere\(\)/)
  assert.equal(listens.includes('hostname'), false)
  const capture = readFileSync(new URL('../../../poc/zaycev-07/capture.html', import.meta.url), 'utf8')
  assert.match(capture, /gain\.connect\(ctx\.destination\)/)
  const shareOther = capture.slice(capture.indexOf("querySelector('#share-other')"))
  const stopAt = shareOther.indexOf('tone = null')
  const shareAt = shareOther.indexOf('share(false)')
  assert.ok(stopAt > 0 && shareAt > stopAt)
})

test('tab capture mutes PC speakers only when Chrome supports it', () => {
  const capture = readFileSync(new URL('../../../poc/zaycev-07/capture.html', import.meta.url), 'utf8')
  const share = capture.slice(capture.indexOf('async function share'), capture.indexOf("querySelector('#share-self')"))
  assert.match(capture, /getSupportedConstraints/)
  assert.match(capture, /suppressLocalAudioPlayback === true/)
  assert.match(share, /audio: suppressLocal \? \{ suppressLocalAudioPlayback: true \} : true/)
  assert.match(capture, /Этот Chrome не умеет выключать звук вкладки в динамиках/)
  assert.match(share, /getSettings\(\)\.suppressLocalAudioPlayback/)
})

test('zaycev hides the previous progress and seek', () => {
  assert.deepEqual(zaycevLegacyMedia(true, 12, 180), {
    currentTime: 0,
    duration: 0,
    seekEnabled: false,
  })
  assert.equal(zaycevLegacyMedia(false, 12, 180).seekEnabled, true)
  for (const name of ['BottomPlayer.tsx', 'FullscreenPlayer.tsx']) {
    const source = readFileSync(new URL(`../../components/player/${name}`, import.meta.url), 'utf8')
    assert.match(source, /zaycevLegacyMedia\(zaycevView\.active/)
    assert.match(source, /if \(zaycevView\.active\) return/)
    assert.equal(source.includes('onSeek={seek}'), false)
  }
})

test('StrictMode remount keeps the handoff that stops Zaycev for Yandex', () => {
  const listeners = new Set<(state: HandoffWatch) => void>()
  let phase: 'idle' | 'starting' | 'playing' = 'playing'
  let stops = 0
  const arm = createZaycevSourceHandoff({
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    stop: () => {
      stops += 1
      phase = 'idle'
      resetZaycevPhoneAudio()
    },
    phase: () => phase,
  })
  const first = arm()
  first()
  const second = arm()
  assert.equal(listeners.size, 1)
  for (const listener of listeners) {
    listener({
      playing: false,
      currentTrack: { sourceId: 'yandex-music' },
      pendingTrack: { sourceId: 'yandex-music' },
    })
  }
  assert.equal(phase, 'idle')
  assert.equal(stops, 1)

  phase = 'starting'
  for (const listener of listeners) {
    listener({
      playing: true,
      currentTrack: { sourceId: 'yandex-music' },
      pendingTrack: null,
    })
  }
  assert.equal(phase, 'starting')
  assert.equal(stops, 1)

  phase = 'playing'
  for (const listener of listeners) {
    listener({
      playing: true,
      currentTrack: { sourceId: 'yandex-music' },
      pendingTrack: null,
    })
  }
  assert.equal(phase, 'idle')
  assert.equal(stops, 2)
  second()
  phase = 'playing'
  for (const listener of listeners) {
    listener({
      playing: true,
      currentTrack: { sourceId: 'yandex-music' },
      pendingTrack: null,
    })
  }
  assert.equal(phase, 'playing')
  assert.equal(stops, 2)
  assert.equal(listeners.size, 0)
})

test('zaycev play pauses the other player before the bot command', () => {
  const source = readFileSync(new URL('./zaycevSession.ts', import.meta.url), 'utf8')
  const pauseAt = source.indexOf('getAudioPlayer().pause()')
  const playAt = source.indexOf("command('play'")
  const stopAt = source.indexOf('export function stopZaycevForOtherSource()')
  const idleAt = source.indexOf('useZaycevSession.setState(IDLE)', stopAt)
  const pauseBotAt = source.indexOf("command('pause')", stopAt)
  assert.ok(pauseAt > 0)
  assert.ok(playAt > pauseAt)
  assert.ok(stopAt > 0)
  assert.ok(idleAt > stopAt)
  assert.ok(pauseBotAt > idleAt)
  const layout = readFileSync(new URL('../../layouts/MainLayout.tsx', import.meta.url), 'utf8')
  assert.match(layout, /useEffect\(\(\) => armZaycevSourceHandoff\(\), \[\]\)/)
})
