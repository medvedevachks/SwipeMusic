import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captureSource,
  createRemoteCandidateQueue,
  describeIcePath,
  describePublisher,
  describeReceiver,
  parseIceCandidate,
  readIceSnapshot,
  readInboundAudio,
  readOutboundAudio,
  SIGNAL_FLOOR,
} from './audioPath.ts'

const captured = {
  surface: 'browser',
  audioLabel: 'Захват звука вкладки',
  videoLabel: 'Захват звука вкладки',
  level: 0.2,
  packets: 12,
  bytes: 900,
  ice: 'connected',
  connection: 'connected',
}

test('publisher names the captured tab and does not treat another local sound as the signal', () => {
  const source = captureSource(captured)
  assert.match(source, /Захват звука вкладки/)
  assert.match(source, /других вкладок/)
  assert.match(describePublisher(captured), /исходящие RTP уходят: пакетов 12/)
})

test('publisher reports silence before any RTP success', () => {
  const stage = describePublisher({ ...captured, level: SIGNAL_FLOOR / 10, packets: 40, bytes: 1000 })
  assert.match(stage, /сигнал 0/)
  assert.doesNotMatch(stage, /RTP уходят/)
})

test('publisher reports a non-tab surface before the meter', () => {
  const stage = describePublisher({ ...captured, surface: 'monitor' })
  assert.match(stage, /не вкладка браузера/)
})

test('receiver does not treat a live track or codec as sound', () => {
  const waiting = describeReceiver({
    play: null,
    paused: null,
    ice: 'checking',
    connection: 'connecting',
    packets: null,
    bytes: null,
    level: null,
  })
  assert.match(waiting, /Remote live не означает звук/)

  const empty = describeReceiver({
    play: 'playing',
    paused: false,
    ice: 'connected',
    connection: 'connected',
    packets: 0,
    bytes: 0,
    level: null,
  })
  assert.match(empty, /пакетов 0/)
})

test('receiver shows the Safari play failure and a non-zero inbound level separately', () => {
  const blocked = describeReceiver({
    play: 'NotAllowedError: The request is not allowed',
    paused: true,
    ice: 'connected',
    connection: 'connected',
    packets: 8,
    bytes: 400,
    level: 0.2,
  })
  assert.match(blocked, /Safari не запустил воспроизведение/)

  const heard = describeReceiver({
    play: 'playing',
    paused: false,
    ice: 'connected',
    connection: 'connected',
    packets: 8,
    bytes: 400,
    level: 0.2,
  })
  assert.match(heard, /ненулевым уровнем/)
})

test('remote ICE candidates stay queued until the remote description is ready', () => {
  const queue = createRemoteCandidateQueue<string>()
  assert.equal(queue.accept('phone-1'), 'queued')
  assert.equal(queue.accept('phone-2'), 'queued')
  assert.deepEqual(queue.flush(), ['phone-1', 'phone-2'])
  assert.equal(queue.accept('phone-3'), 'apply')
})

test('candidate lines distinguish LAN, Happ and mDNS without dropping them', () => {
  const lan = parseIceCandidate('candidate:1 1 udp 1 192.168.1.76 54000 typ host')
  const happ = parseIceCandidate('candidate:2 1 udp 1 172.19.0.1 54001 typ host')
  const mdns = parseIceCandidate('candidate:3 1 udp 1 a1b2c3d4.local 54002 typ host')
  const srflx = parseIceCandidate('candidate:4 1 udp 1 203.0.113.8 54003 typ srflx raddr 192.168.1.76 rport 54000')
  assert.equal(lan?.lan, true)
  assert.equal(happ?.happ, true)
  assert.equal(happ?.lan, false)
  assert.equal(mdns?.mdns, true)
  assert.equal(srflx?.type, 'srflx')
  const stage = describeIcePath({
    ice: 'checking',
    selected: null,
    local: ['host udp a1b2c3d4.local:54002 mdns', 'host udp 172.19.0.1:54001 happ'],
    remote: ['host udp 192.168.1.20:4000 lan'],
    applyError: null,
    pairs: ['in-progress host udp a1b2c3d4.local:54002 mdns → host udp 192.168.1.20:4000 lan'],
  })
  assert.match(stage, /in-progress/)
  assert.match(stage, /a1b2c3d4\.local/)
  assert.doesNotMatch(stage, /нет адреса LAN/)
})

test('selected candidate pair is reported ahead of a checking state', () => {
  const snapshot = readIceSnapshot([
    { type: 'local-candidate', id: 'L', protocol: 'udp', address: '192.168.1.76', port: 54000, candidateType: 'host' },
    { type: 'remote-candidate', id: 'R', protocol: 'udp', address: '192.168.1.20', port: 4000, candidateType: 'host' },
    { type: 'candidate-pair', id: 'P', localCandidateId: 'L', remoteCandidateId: 'R', nominated: true, state: 'succeeded' },
    { type: 'transport', selectedCandidatePairId: 'P' },
  ])
  assert.match(snapshot.selected ?? '', /192\.168\.1\.76:54000/)
  assert.match(snapshot.selected ?? '', /192\.168\.1\.20:4000/)
  assert.match(snapshot.pairs.join('\n'), /succeeded/)
  const stage = describeIcePath({
    ice: 'checking',
    selected: snapshot.selected,
    local: snapshot.local,
    remote: snapshot.remote,
    applyError: null,
  })
  assert.match(stage, /^Пара:/)
})

test('rtp helpers read only audio inbound and outbound reports', () => {
  const reports = [
    { type: 'outbound-rtp', kind: 'video', packetsSent: 9, bytesSent: 9 },
    { type: 'outbound-rtp', kind: 'audio', packetsSent: 3, bytesSent: 30 },
    { type: 'inbound-rtp', mediaType: 'audio', packetsReceived: 4, bytesReceived: 40, audioLevel: 0.2 },
  ]
  assert.deepEqual(readOutboundAudio(reports), { packets: 3, bytes: 30 })
  assert.deepEqual(readInboundAudio(reports), { packets: 4, bytes: 40, level: 0.2 })
})
