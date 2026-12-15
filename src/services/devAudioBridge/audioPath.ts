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

export type ParsedCandidate = {
  protocol: string
  address: string
  port: string
  type: string
  mdns: boolean
  happ: boolean
  lan: boolean
}

export function parseIceCandidate(line: string): ParsedCandidate | null {
  const match = line.trim().match(/candidate:\S+ \d+ (\S+) \d+ (\S+) (\d+) typ (\S+)/)
  if (!match) return null
  const protocol = match[1] ?? ''
  const address = match[2] ?? ''
  const port = match[3] ?? ''
  const type = match[4] ?? ''
  const mdns = address.endsWith('.local')
  const happ = address === '172.19.0.1' || address.startsWith('172.19.')
  return {
    protocol,
    address,
    port,
    type,
    mdns,
    happ,
    lan: !mdns && !happ && isLanAddress(address),
  }
}

function isLanAddress(address: string): boolean {
  if (address.startsWith('192.168.') || address.startsWith('10.')) return true
  const match = address.match(/^172\.(\d+)\./)
  if (!match) return false
  const second = Number(match[1])
  return second >= 16 && second <= 31
}

export function formatCandidate(candidate: ParsedCandidate): string {
  const marks = [candidate.type, `${candidate.protocol} ${candidate.address}:${candidate.port}`]
  if (candidate.mdns) marks.push('mdns')
  if (candidate.happ) marks.push('happ')
  if (candidate.lan) marks.push('lan')
  return marks.join(' ')
}

export function createRemoteCandidateQueue<T>() {
  const queued: T[] = []
  let ready = false
  return {
    accept(item: T): 'queued' | 'apply' {
      if (!ready) {
        queued.push(item)
        return 'queued'
      }
      return 'apply'
    },
    flush(): T[] {
      ready = true
      return queued.splice(0)
    },
  }
}

export type IceStatRow = {
  type?: string
  id?: string
  address?: string
  port?: number
  protocol?: string
  candidateType?: string
  selected?: boolean
  nominated?: boolean
  state?: string
  localCandidateId?: string
  remoteCandidateId?: string
  selectedCandidatePairId?: string
}

function candidateFromStat(report: IceStatRow): string | null {
  if (!report.address || !report.protocol || !report.candidateType || report.port == null) return null
  const parsed = parseIceCandidate(
    `candidate:0 1 ${report.protocol} 1 ${report.address} ${report.port} typ ${report.candidateType}`,
  )
  return parsed ? formatCandidate(parsed) : null
}

export function readIceSnapshot(reports: Iterable<IceStatRow>): {
  local: string[]
  remote: string[]
  selected: string | null
  pairs: string[]
} {
  const locals = new Map<string, string>()
  const remotes = new Map<string, string>()
  const pairRows: IceStatRow[] = []
  let selectedId: string | null = null
  for (const report of reports) {
    const text = candidateFromStat(report)
    if (report.type === 'local-candidate' && report.id && text) locals.set(report.id, text)
    if (report.type === 'remote-candidate' && report.id && text) remotes.set(report.id, text)
    if (report.type === 'transport' && report.selectedCandidatePairId) {
      selectedId = report.selectedCandidatePairId
    }
    if (report.type === 'candidate-pair') pairRows.push(report)
  }
  const pair =
    pairRows.find((item) => item.id === selectedId) ??
    pairRows.find((item) => item.selected || (item.nominated && item.state === 'succeeded'))
  const local = pair?.localCandidateId ? locals.get(pair.localCandidateId) : undefined
  const remote = pair?.remoteCandidateId ? remotes.get(pair.remoteCandidateId) : undefined
  const pairs = pairRows
    .map((item) => {
      const from = item.localCandidateId ? locals.get(item.localCandidateId) : undefined
      const to = item.remoteCandidateId ? remotes.get(item.remoteCandidateId) : undefined
      if (!from || !to) return null
      return `${item.state ?? 'unknown'} ${from} → ${to}`
    })
    .filter((item): item is string => item !== null)
  return {
    local: [...locals.values()],
    remote: [...remotes.values()],
    selected: local && remote ? `${local} → ${remote}` : null,
    pairs,
  }
}

export function describeIcePath(input: {
  ice: string | null
  selected: string | null
  local: string[]
  remote: string[]
  applyError: string | null
  pairs?: string[]
}): string {
  if (input.applyError) return `addIceCandidate: ${input.applyError}`
  if (input.selected) return `Пара: ${input.selected}`
  if (input.remote.length === 0) return 'Удалённые кандидаты ещё не применены.'
  const attempts = (input.pairs ?? []).filter((line) => !line.startsWith('succeeded')).slice(0, 4)
  if (attempts.length > 0) {
    return `Пара не выбрана. ICE ${input.ice ?? '—'}. Проверки: ${attempts.join('; ')}.`
  }
  return `Пара не выбрана. ICE ${input.ice ?? '—'}. Локальные: ${input.local.join(' | ') || '—'}. Удалённые: ${input.remote.join(' | ') || '—'}.`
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
