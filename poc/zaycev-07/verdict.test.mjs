import assert from 'node:assert/strict'
import test from 'node:test'
import { webrtcToneContract, zaycevCaptureVerdict } from './verdict.mjs'

test('zaycev capture stays blocked without a media element', () => {
  const verdict = zaycevCaptureVerdict({
    audioElementCount: 0,
    videoElementCount: 0,
    getDisplayMedia: true,
  })
  assert.equal(verdict.forwardToSwipe, false)
  assert.equal(verdict.status, 'BLOCKED')
  assert.ok(verdict.technical.includes('NO_MEDIA_ELEMENT'))
  assert.equal(verdict.license, 'RETRANSMISSION_NOT_LICENSED')
  const contract = webrtcToneContract(verdict)
  assert.equal(contract.connectedToZaycev, false)
  assert.equal(contract.transport, 'tone.wav')
  assert.equal(contract.bind, '127.0.0.1')
})
