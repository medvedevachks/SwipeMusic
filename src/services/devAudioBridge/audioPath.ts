export const SIGNAL_FLOOR = 0.01

export type CaptureFacts = {
  surface: string | null
  audioLabel: string | null
  videoLabel: string | null
  level: number | null
  packets: number | null
  bytes: number | null
  ice: string | null
  connection: string | null
}

export type ReceiverFacts = {
  play: string | null
  paused: boolean | null
  ice: string | null
  connection: string | null
  packets: number | null
  bytes: number | null
  level: number | null
}

type RtpReport = {
  type?: string
  kind?: string
  mediaType?: string
  packetsSent?: number
  bytesSent?: number
  packetsReceived?: number
  bytesReceived?: number
  audioLevel?: number
}

export function captureSource(facts: CaptureFacts): string {
  const name = facts.audioLabel || facts.videoLabel || 'без имени'
  const surface = facts.surface || 'неизвестно'
  return `Захвачено: ${surface}, «${name}». Звук других вкладок на компьютере в этот замер не входит.`
}

export function describePublisher(facts: CaptureFacts): string {
  if (facts.ice === 'failed' || facts.connection === 'failed') {
    return 'Сигнал не уходит: ICE не установлен.'
  }
  if (facts.surface && facts.surface !== 'browser') {
    return 'Захвачен не вкладка браузера. Для тона и Zaycev нужна вкладка Chrome.'
  }
  if (facts.level == null) {
    return 'Дорожка есть, уровень ещё не измерен.'
  }
  if (facts.level < SIGNAL_FLOOR) {
    return 'В захваченной вкладке сигнал 0. На телефон уходит тишина.'
  }
  if ((facts.packets ?? 0) === 0) {
    return 'В захваченной вкладке сигнал есть, исходящие RTP ещё не пошли.'
  }
  return `В захваченной вкладке сигнал есть, исходящие RTP уходят: пакетов ${facts.packets}, байт ${facts.bytes ?? 0}.`
}

export function describeReceiver(facts: ReceiverFacts): string {
  if (facts.play && facts.play !== 'playing' && facts.play !== 'unlocked') {
    return `Safari не запустил воспроизведение: ${facts.play}.`
  }
  if (facts.paused === true) {
    return 'Элемент audio на паузе. Пакеты сами по себе не означают звук.'
  }
  if (
    facts.ice === 'failed' ||
    facts.connection === 'failed' ||
    facts.ice === 'disconnected' ||
    facts.connection === 'disconnected'
  ) {
    return 'RTP не идёт: соединение WebRTC не установлено.'
  }
  if (facts.packets == null) {
    return 'Статистика inbound-rtp ещё не пришла. Remote live не означает звук.'
  }
  if (facts.packets === 0) {
    return 'inbound-rtp: пакетов 0. До Safari звук не дошёл.'
  }
  if (facts.level != null && facts.level < SIGNAL_FLOOR) {
    return `Пакеты приходят (${facts.packets}, ${facts.bytes ?? 0} байт), но уровень сигнала 0. В потоке тишина.`
  }
  if (facts.level == null) {
    return `Пакеты приходят: ${facts.packets}, байт ${facts.bytes ?? 0}. Safari не сообщил уровень.`
  }
  return `Пакеты с ненулевым уровнем доходят до audio-элемента: ${facts.packets}, байт ${facts.bytes ?? 0}.`
}

function audioReport(report: RtpReport, direction: 'outbound-rtp' | 'inbound-rtp'): boolean {
  if (report.type !== direction) return false
  return report.kind === 'audio' || report.mediaType === 'audio'
}

export function readOutboundAudio(reports: Iterable<RtpReport>): { packets: number | null; bytes: number | null } {
  let packets: number | null = null
  let bytes: number | null = null
  for (const report of reports) {
    if (!audioReport(report, 'outbound-rtp')) continue
    if (typeof report.packetsSent === 'number') packets = report.packetsSent
    if (typeof report.bytesSent === 'number') bytes = report.bytesSent
  }
  return { packets, bytes }
}

export function readInboundAudio(reports: Iterable<RtpReport>): {
  packets: number | null
  bytes: number | null
  level: number | null
} {
  let packets: number | null = null
  let bytes: number | null = null
  let level: number | null = null
  for (const report of reports) {
    if (!audioReport(report, 'inbound-rtp')) continue
    if (typeof report.packetsReceived === 'number') packets = report.packetsReceived
    if (typeof report.bytesReceived === 'number') bytes = report.bytesReceived
    if (typeof report.audioLevel === 'number') level = report.audioLevel
  }
  return { packets, bytes, level }
}
