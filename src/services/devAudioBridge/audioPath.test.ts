import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captureSource,
  describePublisher,
  describeReceiver,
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

test('rtp helpers read only audio inbound and outbound reports', () => {
  const reports = [
    { type: 'outbound-rtp', kind: 'video', packetsSent: 9, bytesSent: 9 },
    { type: 'outbound-rtp', kind: 'audio', packetsSent: 3, bytesSent: 30 },
    { type: 'inbound-rtp', mediaType: 'audio', packetsReceived: 4, bytesReceived: 40, audioLevel: 0.2 },
  ]
  assert.deepEqual(readOutboundAudio(reports), { packets: 3, bytes: 30 })
  assert.deepEqual(readInboundAudio(reports), { packets: 4, bytes: 40, level: 0.2 })
})
