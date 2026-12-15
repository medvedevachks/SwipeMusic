export type PhoneAudioSample = {
  connection: number
  packets: number
  audioLevel: number
}

export type PhoneAudioWindow = {
  connection: number
  baselinePackets: number | null
  confirmed: boolean
}

export function openPhoneAudioWindow(connection: number): PhoneAudioWindow {
  return { connection, baselinePackets: null, confirmed: false }
}

/** Первый отсчёт нового окна — только база. Дальше нужны новые пакеты и ненулевой уровень. */
export function observePhoneAudio(
  window: PhoneAudioWindow,
  sample: PhoneAudioSample,
): PhoneAudioWindow {
  if (sample.connection !== window.connection) {
    return window
  }
  if (!Number.isFinite(sample.packets) || sample.packets < 0) {
    return window
  }
  if (window.baselinePackets == null) {
    return { ...window, baselinePackets: sample.packets }
  }
  if (window.confirmed) {
    return window
  }
  const fresh = sample.packets > window.baselinePackets
  const audible = Number.isFinite(sample.audioLevel) && sample.audioLevel > 0
  if (!fresh || !audible) {
    return window
  }
  return { ...window, confirmed: true }
}

type AudioStatReport = {
  type?: string
  kind?: string
  packetsReceived?: number
  audioLevel?: number
}

let phoneWindow: PhoneAudioWindow = openPhoneAudioWindow(1)
let phoneConnection = 1
let phoneWaiter: (() => void) | null = null

export function currentZaycevPhoneConnection(): number {
  return phoneConnection
}

export function isZaycevPhoneAudioConfirmed(): boolean {
  return phoneWindow.confirmed
}

export function resetZaycevPhoneAudio(): number {
  phoneConnection += 1
  phoneWindow = openPhoneAudioWindow(phoneConnection)
  return phoneConnection
}

export function noteZaycevPhoneAudio(sample: PhoneAudioSample): boolean {
  const next = observePhoneAudio(phoneWindow, sample)
  const confirmed = !phoneWindow.confirmed && next.confirmed
  phoneWindow = next
  if (confirmed) {
    phoneWaiter?.()
  }
  return confirmed
}

export function bindZaycevPhoneAudioWaiter(waiter: (() => void) | null) {
  phoneWaiter = waiter
}

export function readPhoneAudioStats(reports: Iterable<AudioStatReport>): {
  packets: number
  audioLevel: number
} {
  let packets = 0
  let audioLevel = 0
  for (const report of reports) {
    if (report.kind !== 'audio') {
      continue
    }
    if (report.type === 'inbound-rtp' && typeof report.packetsReceived === 'number') {
      packets = Math.max(packets, report.packetsReceived)
    }
    if (typeof report.audioLevel === 'number' && Number.isFinite(report.audioLevel)) {
      audioLevel = Math.max(audioLevel, report.audioLevel)
    }
  }
  return { packets, audioLevel }
}
