import { create } from 'zustand'
import { getAudioPlayer } from '../audioPlayer/index.ts'
import { buildZaycevTrackUrl } from '../../sources/adapters/zaycev/urls.ts'
import type { Track } from '../../types/track.ts'
import { readAudioBridgeState } from './bridgeState.ts'
import {
  decideZaycevPlay,
  type ZaycevAction,
  type ZaycevPhase,
} from './decide.ts'
import { createZaycevSourceHandoff } from './handoff.ts'
import { zaycevListensHere } from './listenRole.ts'
import {
  bindZaycevPhoneAudioWaiter,
  isZaycevPhoneAudioConfirmed,
  resetZaycevPhoneAudio,
} from './phoneAudio.ts'

export type ZaycevSnapshot = {
  phase: ZaycevPhase
  track: Track | null
  title: string | null
  artist: string | null
  heard: boolean
  label: string | null
  message: string | null
  action: ZaycevAction
}

const IDLE: ZaycevSnapshot = {
  phase: 'idle',
  track: null,
  title: null,
  artist: null,
  heard: false,
  label: null,
  message: null,
  action: null,
}

type ZaycevStore = ZaycevSnapshot & {
  play: (track: Track) => Promise<void>
  pause: () => Promise<void>
  resume: () => Promise<void>
  next: () => Promise<void>
  previous: () => Promise<void>
  recover: () => Promise<void>
}

let generation = 0

export function zaycevCommandGeneration(): number {
  return generation
}

function listensHere() {
  return zaycevListensHere()
}

function waitForPhoneAudio(token: number, ms: number) {
  if (isZaycevPhoneAudioConfirmed()) {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => {
      bindZaycevPhoneAudioWaiter(null)
      resolve(false)
    }, ms)
    bindZaycevPhoneAudioWaiter(() => {
      if (generation !== token) {
        window.clearTimeout(timer)
        bindZaycevPhoneAudioWaiter(null)
        resolve(false)
        return
      }
      if (!isZaycevPhoneAudioConfirmed()) {
        return
      }
      window.clearTimeout(timer)
      bindZaycevPhoneAudioWaiter(null)
      resolve(true)
    })
  })
}

const SILENT_PHASES = new Set<ZaycevPhase>([
  'failed',
  'needs-chrome',
  'needs-turn',
  'needs-login',
])

let commandTail: Promise<void> = Promise.resolve()

function enqueueCommand<T>(task: () => Promise<T>): Promise<T> {
  const run = commandTail.then(task, task)
  commandTail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

async function command(op: string, extra?: Record<string, unknown>) {
  try {
    const response = await fetch('/api/dev/zaycev-stand/command', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op, ...extra }),
    })
    let json: Record<string, unknown> = {}
    try {
      json = (await response.json()) as Record<string, unknown>
    } catch {
      json = {}
    }
    return { status: response.status, json }
  } catch {
    return {
      status: 0,
      json: { ok: false, error: 'STAND_OFFLINE', message: 'Стенд Zaycev недоступен.' },
    }
  }
}

function hitOf(track: Track) {
  const pageUrl = buildZaycevTrackUrl(track.externalId)
  if (!pageUrl) {
    return null
  }
  return {
    externalId: track.externalId,
    title: track.title,
    artist: track.artist,
    pageUrl,
  }
}

async function readIce() {
  try {
    const response = await fetch('/api/dev/audio-bridge/ice', { credentials: 'include' })
    if (!response.ok) {
      return { status: response.status, policy: null as string | null }
    }
    const json = (await response.json()) as { policy?: unknown }
    return {
      status: response.status,
      policy: typeof json.policy === 'string' ? json.policy : null,
    }
  } catch {
    return { status: 0, policy: null }
  }
}

async function readBridge() {
  try {
    const response = await fetch('/api/dev/audio-bridge/status', { credentials: 'include' })
    if (!response.ok) {
      return { status: response.status, publisherConnected: false, audio: null as string | null }
    }
    const snapshot = readAudioBridgeState(await response.json())
    return {
      status: response.status,
      publisherConnected: snapshot.publisherConnected,
      audio: snapshot.audio,
    }
  } catch {
    return { status: 0, publisherConnected: false, audio: null }
  }
}

async function waitForCapture() {
  let last = await readBridge()
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (last.publisherConnected && last.audio === 'playing') {
      return last
    }
    await new Promise((resolve) => {
      window.setTimeout(resolve, 700)
    })
    last = await readBridge()
  }
  return last
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function namesFrom(record: Record<string, unknown> | null, track: Track) {
  const title = text(record?.playerTitle) ?? track.title
  const artist = text(record?.playerArtist) ?? track.artist
  return { title, artist, label: text(record?.playerInfo) ?? `${title} ${artist}` }
}

function withNames(track: Track, names: { title: string; artist: string }): Track {
  return { ...track, title: names.title, artist: names.artist }
}

function applyPlay(
  set: (partial: Partial<ZaycevSnapshot>) => void,
  track: Track,
  decision: ReturnType<typeof decideZaycevPlay>,
) {
  set({
    phase: decision.phase,
    track,
    title: track.title,
    artist: track.artist,
    heard: decision.phase === 'playing',
    label: decision.label,
    message: decision.message,
    action: decision.action,
  })
}

async function silence(token: number, phase: ZaycevPhase) {
  if (!SILENT_PHASES.has(phase) || token !== generation) {
    return
  }
  await enqueueCommand(() => command('pause')).catch(() => undefined)
}

export const useZaycevSession = create<ZaycevStore>((set, get) => ({
  ...IDLE,

  async play(track) {
    const token = ++generation
    if (import.meta.env.DEV !== true) {
      applyPlay(set, track, decideZaycevPlay({
        dev: false,
        iceStatus: 0,
        icePolicy: null,
        playStatus: 0,
        playOk: false,
        playError: null,
        playMessage: null,
        botPlaying: false,
        playerInfo: null,
        publisherConnected: false,
        bridgeAudio: null,
      }))
      return
    }
    const hit = hitOf(track)
    if (!hit) {
      set({
        phase: 'failed',
        track,
        label: null,
        message: 'У трека нет страницы Zaycev. Play не запущен.',
        action: null,
      })
      return
    }
    resetZaycevPhoneAudio()
    set({
      phase: 'starting',
      track,
      title: track.title,
      artist: track.artist,
      heard: false,
      label: null,
      message: null,
      action: null,
    })
    getAudioPlayer().pause()
    const ice = await readIce()
    if (token !== generation) {
      return
    }
    if (ice.status === 401 || ice.policy !== 'relay') {
      applyPlay(
        set,
        track,
        decideZaycevPlay({
          dev: true,
          iceStatus: ice.status,
          icePolicy: ice.policy,
          playStatus: 200,
          playOk: false,
          playError: null,
          playMessage: null,
          botPlaying: false,
          playerInfo: null,
          publisherConnected: false,
          bridgeAudio: null,
        }),
      )
      await silence(token, ice.status === 401 ? 'needs-login' : 'needs-turn')
      return
    }
    const played = await enqueueCommand(() => command('play', { hit }))
    if (token !== generation) {
      return
    }
    const after = played.json.after
    const afterRecord = after && typeof after === 'object' ? (after as Record<string, unknown>) : null
    const bridge = played.json.ok === true ? await waitForCapture() : await readBridge()
    if (token !== generation) {
      return
    }
    const names = namesFrom(afterRecord, track)
    const baseProbe = {
      dev: true,
      iceStatus: ice.status,
      icePolicy: ice.policy,
      playStatus: played.status,
      playOk: played.json.ok === true,
      playError: text(played.json.error),
      playMessage: text(played.json.message),
      botPlaying: played.json.ok === true,
      playerInfo: names.label,
      publisherConnected: bridge.publisherConnected,
      bridgeAudio: bridge.audio,
      listensHere: listensHere(),
    }
    const pending = decideZaycevPlay({
      ...baseProbe,
      phoneHeard: false,
      phoneWaitExpired: false,
    })
    applyPlay(set, withNames(track, names), pending)
    if (pending.phase !== 'starting') {
      await silence(token, pending.phase)
      return
    }
    if (!baseProbe.listensHere) {
      return
    }
    resetZaycevPhoneAudio()
    const heard = await waitForPhoneAudio(token, 8000)
    if (token !== generation) {
      return
    }
    const decision = decideZaycevPlay({
      ...baseProbe,
      phoneHeard: heard,
      phoneWaitExpired: !heard,
    })
    applyPlay(set, withNames(track, names), decision)
    await silence(token, decision.phase)
  },

  async pause() {
    const token = ++generation
    const current = get()
    if (
      current.phase !== 'playing' &&
      current.phase !== 'starting' &&
      current.phase !== 'needs-capture'
    ) {
      return
    }
    const result = await enqueueCommand(() => command('pause'))
    if (token !== generation) {
      return
    }
    const after = result.json.after
    const afterRecord = after && typeof after === 'object' ? (after as Record<string, unknown>) : null
    const confirmed = result.status === 200 && result.json.ok === true && afterRecord?.playing === false
    if (!confirmed) {
      set({
        message: text(result.json.message) ?? text(result.json.error) ?? 'Пауза не подтверждена сайтом.',
        action: 'retry',
      })
      return
    }
    set({
      phase: 'paused',
      heard: current.heard,
      label: text(afterRecord?.playerInfo) ?? current.label,
      title: text(afterRecord?.playerTitle) ?? current.title,
      artist: text(afterRecord?.playerArtist) ?? current.artist,
      message: null,
      action: null,
    })
  },

  async resume() {
    const token = ++generation
    const current = get()
    if (!current.track || current.phase !== 'paused') {
      return
    }
    const result = await enqueueCommand(() => command('resume'))
    if (token !== generation) {
      return
    }
    const after = result.json.after
    const afterRecord = after && typeof after === 'object' ? (after as Record<string, unknown>) : null
    if (result.status !== 200 || result.json.ok !== true || afterRecord?.playing !== true) {
      set({
        message: text(result.json.message) ?? text(result.json.error) ?? 'Сайт не подтвердил продолжение.',
        action: 'retry',
      })
      return
    }
    resetZaycevPhoneAudio()
    set({
      phase: 'starting',
      heard: false,
      message: 'Ждём звук на телефоне после продолжения.',
      action: null,
    })
    if (!listensHere()) {
      return
    }
    const heard = await waitForPhoneAudio(token, 8000)
    if (token !== generation) {
      return
    }
    if (!heard) {
      set({
        phase: 'failed',
        heard: false,
        message: 'Звук на телефон не подтверждён. Воспроизведение остановлено.',
        action: 'retry',
      })
      await silence(token, 'failed')
      return
    }
    set({ phase: 'playing', heard: true, message: null, action: null })
  },

  async next() {
    await skip('next', set, get)
  },

  async previous() {
    await skip('previous', set, get)
  },

  async recover() {
    const action = get().action
    if (action === 'open-capture') {
      await enqueueCommand(() => command('open-capture'))
      set({
        message: 'В Chrome включите звук вкладки Zaycev и нажмите «Поделиться». Затем повторите Play.',
        action: 'retry',
      })
      return
    }
    const track = get().track
    if (track) {
      await get().play(track)
    }
  },
}))

async function skip(
  op: 'next' | 'previous',
  set: (partial: Partial<ZaycevSnapshot>) => void,
  get: () => ZaycevStore,
) {
  const token = ++generation
  const current = get()
  if (current.phase !== 'playing' && current.phase !== 'paused') {
    return
  }
  const result = await enqueueCommand(() => command(op))
  if (token !== generation) {
    return
  }
  const after = result.json.after
  const before = result.json.before
  const afterRecord = after && typeof after === 'object' ? (after as Record<string, unknown>) : null
  const beforeRecord = before && typeof before === 'object' ? (before as Record<string, unknown>) : null
  const afterTitle = text(afterRecord?.playerTitle)
  const afterArtist = text(afterRecord?.playerArtist)
  const beforeTitle = text(beforeRecord?.playerTitle)
  const beforeArtist = text(beforeRecord?.playerArtist)
  const renamed =
    Boolean(afterTitle && afterArtist) &&
    (afterTitle !== beforeTitle || afterArtist !== beforeArtist)
  const afterInfo = text(afterRecord?.playerInfo)
  const beforeInfo = text(beforeRecord?.playerInfo)
  const changed = renamed || Boolean(afterInfo && beforeInfo && afterInfo !== beforeInfo)
  if (result.status !== 200 || result.json.ok !== true || !changed || afterRecord?.playing !== true) {
    set({
      message: text(result.json.message) ?? text(result.json.error) ?? 'Сайт не подтвердил смену трека.',
      action: 'retry',
    })
    return
  }
  if (!afterTitle || !afterArtist) {
    set({
      message: 'Сайт сменил трек, но не отдал название и исполнителя.',
      action: 'retry',
    })
    return
  }
  const nextTrack = current.track
    ? { ...current.track, title: afterTitle, artist: afterArtist }
    : current.track
  resetZaycevPhoneAudio()
  set({
    phase: 'starting',
    track: nextTrack,
    title: afterTitle,
    artist: afterArtist,
    heard: false,
    label: afterInfo,
    message: 'Ждём звук новой песни на телефоне.',
    action: null,
  })
  if (!listensHere()) {
    return
  }
  const heard = await waitForPhoneAudio(token, 8000)
  if (token !== generation) {
    return
  }
  if (!heard) {
    set({
      phase: 'failed',
      heard: false,
      message: 'Новая песня на телефон не подтверждена. Воспроизведение остановлено.',
      action: 'retry',
    })
    await silence(token, 'failed')
    return
  }
  set({ phase: 'playing', heard: true, message: null, action: null })
}

export function stopZaycevForOtherSource() {
  if (useZaycevSession.getState().phase === 'idle') {
    return
  }
  generation += 1
  resetZaycevPhoneAudio()
  useZaycevSession.setState(IDLE)
  void enqueueCommand(() => command('pause')).catch(() => undefined)
}

const sourceHandoff = createZaycevSourceHandoff({
  subscribe: (listener) =>
    getAudioPlayer().subscribe((state) => {
      listener({
        playing: state.playing,
        currentTrack: state.currentTrack,
        pendingTrack: state.pendingTrack,
      })
    }),
  stop: stopZaycevForOtherSource,
  phase: () => useZaycevSession.getState().phase,
})

export function armZaycevSourceHandoff(): () => void {
  if (import.meta.env?.DEV !== true) {
    return () => undefined
  }
  return sourceHandoff()
}

export function resetZaycevSessionForTests() {
  generation += 1
  resetZaycevPhoneAudio()
  useZaycevSession.setState(IDLE)
}
