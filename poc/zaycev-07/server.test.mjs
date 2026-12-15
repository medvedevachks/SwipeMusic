import assert from 'node:assert/strict'
import test from 'node:test'
import { createStandServer, STAND_HOST } from './server.mjs'

const bot = {
  async readState() {
    return { connected: false, playing: false }
  },
  async probeCapture() {
    return { audioElementCount: 0, videoElementCount: 0, getDisplayMedia: true }
  },
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, STAND_HOST, () => resolve(server.address()))
  })
}

test('stand stays on loopback and rejects bad or production access', async () => {
  const open = createStandServer(bot)
  const address = await listen(open.server)
  try {
    assert.equal(address.address, '127.0.0.1')
    const anon = await fetch(`http://127.0.0.1:${address.port}/api/state`)
    assert.equal(anon.status, 401)
    const capture = await fetch(`http://127.0.0.1:${address.port}/capture`)
    assert.equal(capture.status, 200)
    const html = await capture.text()
    assert.match(html, /Разрешить звук этой вкладки/)
    assert.equal(html.includes('__BRIDGE_TOKEN_JSON__'), false)
    assert.equal(html.includes('__SIGNAL_JSON__'), false)
    assert.equal(html.includes('__ICE_JSON__'), false)
  } finally {
    await new Promise((resolve) => open.server.close(resolve))
  }

  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  const locked = createStandServer(bot)
  const lockedAddress = await listen(locked.server)
  try {
    const response = await fetch(`http://127.0.0.1:${lockedAddress.port}/api/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${locked.token}`,
      },
      body: JSON.stringify({ op: 'webrtc' }),
    })
    assert.equal(response.status, 403)
    const body = await response.json()
    assert.equal(body.error, 'DEV_ONLY')
    const capture = await fetch(`http://127.0.0.1:${lockedAddress.port}/capture`)
    assert.equal(capture.status, 403)
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
    await new Promise((resolve) => locked.server.close(resolve))
  }
})
