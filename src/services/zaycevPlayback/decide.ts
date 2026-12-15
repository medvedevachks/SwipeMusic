export type ZaycevPhase =
  | 'idle'
  | 'starting'
  | 'playing'
  | 'paused'
  | 'needs-chrome'
  | 'needs-capture'
  | 'needs-turn'
  | 'needs-login'
  | 'failed'

export type ZaycevAction = 'retry' | 'open-capture' | 'login' | null

export type ZaycevPlayProbe = {
  dev: boolean
  iceStatus: number
  icePolicy: string | null
  playStatus: number
  playOk: boolean
  playError: string | null
  playMessage: string | null
  botPlaying: boolean
  playerInfo: string | null
  publisherConnected: boolean
  bridgeAudio: string | null
  /** Пакеты дошли до этого телефона. Статус бота этого не заменяет. */
  phoneHeard?: boolean
  phoneWaitExpired?: boolean
  /** Это устройство — слушатель (не ПК). */
  listensHere?: boolean
}

export type ZaycevDecision = {
  phase: ZaycevPhase
  message: string | null
  action: ZaycevAction
  showSource: boolean
  label: string | null
}

export function zaycevShowsSource(phase: ZaycevPhase): boolean {
  return phase === 'playing' || phase === 'paused'
}

export function decideZaycevPlay(probe: ZaycevPlayProbe): ZaycevDecision {
  if (!probe.dev) {
    return hidden('failed', 'Zaycev доступен только в DEV.')
  }
  if (probe.iceStatus === 401 || probe.playStatus === 401) {
    return hidden(
      'needs-login',
      'Войдите в DEV-аккаунт на этом устройстве. Play не запущен.',
      'login',
    )
  }
  if (probe.iceStatus === 0 || probe.icePolicy !== 'relay') {
    return hidden(
      'needs-turn',
      'Локальный TURN недоступен. Play не запущен.',
      'retry',
    )
  }
  if (probe.playStatus === 502 || probe.playStatus === 0 || probe.playError === 'STAND_OFFLINE') {
    return hidden(
      'needs-chrome',
      'Стенд Zaycev недоступен (STAND_OFFLINE). Play не запущен.',
      'retry',
    )
  }
  if (probe.playError === 'BROWSER_OFFLINE') {
    return hidden(
      'needs-chrome',
      probe.playMessage || 'Chrome бота не запущен. Откройте стенд и повторите. Play не подтверждён.',
      'retry',
    )
  }
  if (probe.playStatus === 500 || probe.playError === 'COMMAND_FAILED') {
    return hidden(
      'failed',
      probe.playMessage || 'Команда стенда не выполнилась (COMMAND_FAILED). Play не подтверждён.',
      'retry',
    )
  }
  if (!probe.playOk || !probe.botPlaying) {
    return hidden(
      'failed',
      probe.playMessage || probe.playError || 'Zaycev не подтвердил воспроизведение.',
      'retry',
    )
  }
  if (!probe.publisherConnected || probe.bridgeAudio !== 'playing') {
    return hidden(
      'needs-capture',
      'Нужно вручную разрешить звук вкладки Zaycev в Chrome. Пока телефон не слышит, Play не подтверждён.',
      'open-capture',
    )
  }
  if (!probe.phoneHeard) {
    if (!probe.listensHere) {
      return {
        phase: 'starting',
        message:
          'Chrome принял трек. «Источник: Zaycev.net» появится на iPhone, когда звук дойдёт по WebRTC.',
        action: null,
        showSource: false,
        label: probe.playerInfo,
      }
    }
    if (!probe.phoneWaitExpired) {
      return {
        phase: 'starting',
        message: 'Сайт играет. Ждём звук на телефоне — статус бота его не подтверждает.',
        action: null,
        showSource: false,
        label: probe.playerInfo,
      }
    }
    return hidden(
      'failed',
      'Звук на телефон не подтверждён. Воспроизведение остановлено.',
      'retry',
    )
  }
  return {
    phase: 'playing',
    message: null,
    action: null,
    showSource: true,
    label: probe.playerInfo,
  }
}

export function decideZaycevPause(input: {
  ok: boolean
  playing: boolean
  playerInfo: string | null
  message: string | null
}): ZaycevDecision {
  if (!input.ok || input.playing) {
    return {
      phase: 'playing',
      message: input.message || 'Пауза не подтверждена сайтом.',
      action: 'retry',
      showSource: true,
      label: input.playerInfo,
    }
  }
  return {
    phase: 'paused',
    message: null,
    action: null,
    showSource: true,
    label: input.playerInfo,
  }
}

export function decideZaycevSkip(input: {
  ok: boolean
  changed: boolean
  playing: boolean
  playerInfo: string | null
  message: string | null
}): ZaycevDecision {
  if (!input.ok || !input.changed) {
    return {
      phase: input.playing ? 'playing' : 'paused',
      message: input.message || 'Сайт не подтвердил смену трека.',
      action: 'retry',
      showSource: true,
      label: null,
    }
  }
  if (!input.playing) {
    return {
      phase: 'paused',
      message: 'Трек сменился, но сайт не в воспроизведении.',
      action: 'retry',
      showSource: true,
      label: input.playerInfo,
    }
  }
  return {
    phase: 'playing',
    message: null,
    action: null,
    showSource: true,
    label: input.playerInfo,
  }
}

export function presentZaycevPlayer(input: {
  phase: ZaycevPhase
  title: string | null
  artist: string | null
  heard: boolean
}) {
  const confirmed =
    input.heard && (input.phase === 'playing' || input.phase === 'paused')
  return {
    active: input.phase !== 'idle',
    title: input.title,
    artist: input.artist,
    playing: input.phase === 'playing' && input.heard,
    sourceLabel: confirmed ? 'Zaycev.net' : null,
    canTransport:
      input.phase === 'starting' || input.phase === 'playing' || input.phase === 'paused',
  }
}

export function otherSourceShouldStopZaycev(input: {
  phase: ZaycevPhase
  audioPlaying: boolean
  audioSourceId: string | null
  pendingSourceId?: string | null
}): boolean {
  if (input.phase === 'idle') {
    return false
  }
  const otherPending =
    input.pendingSourceId != null && input.pendingSourceId !== 'zaycev'
  const otherPlaying =
    input.audioPlaying &&
    input.audioSourceId != null &&
    input.audioSourceId !== 'zaycev'
  if (input.phase === 'starting') {
    return otherPending
  }
  return otherPending || otherPlaying
}

function hidden(
  phase: ZaycevPhase,
  message: string,
  action: ZaycevAction = null,
): ZaycevDecision {
  return {
    phase,
    message,
    action,
    showSource: false,
    label: null,
  }
}
