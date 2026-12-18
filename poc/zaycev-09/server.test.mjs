import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { createZaycev09Server, waitForPublisher } from './server.mjs'

const STAND_TOKEN = 'zaycev-09-stand-token'
const BRIDGE_TOKEN = 'zaycev-07-bridge-secret'

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

test('a command response does not reveal another user and stop releases only that hub', async () => {
  const released = []
  const auth = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    if (req.url === '/api/dev/audio-bridge/release') {
      released.push(body.userId)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{"ok":true}')
      return
    }
    res.writeHead(404)
    res.end('{}')
  })
  const authPort = await listen(auth)
  const previousAuth = process.env.SWIPE_AUTH_URL
  const previousBridge = process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN
  process.env.SWIPE_AUTH_URL = `http://127.0.0.1:${authPort}`
  process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN = BRIDGE_TOKEN
  const { server } = createZaycev09Server({
    token: STAND_TOKEN,
    port: 0,
    maxSessions: 3,
    idleMs: 60_000,
    async workerFactory(session) {
      return {
        userId: session.userId,
        async start() {
          return { capture: { audioTracks: 1, surface: 'browser', publisherConnected: true } }
        },
        async command() {
          return { ok: true }
        },
        async stop() {},
      }
    },
  })
  const port = await listen(server)
  try {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${STAND_TOKEN}`,
    }
    const firstResponse = await fetch(`http://127.0.0.1:${port}/api/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        op: 'start',
        userId: 'user-a',
        publisherToken: 'publisher-token-user-a-24',
        captureTitle: 'SwipeZaycev-useraaaa',
      }),
    })
    const first = await firstResponse.json()
    const secondResponse = await fetch(`http://127.0.0.1:${port}/api/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        op: 'start',
        userId: 'user-b',
        publisherToken: 'publisher-token-user-b-24',
        captureTitle: 'SwipeZaycev-userbbbb',
      }),
    })
    const second = await secondResponse.json()
    assert.equal(firstResponse.status, 200)
    assert.equal(first.session.state, 'ready')
    assert.equal(first.sessions, undefined)
    assert.equal(first.publisherToken, undefined)
    assert.equal(JSON.stringify(first).includes('user-b'), false)
    assert.equal(JSON.stringify(first).includes('publisher-token-user-b-24'), false)
    assert.notEqual(second.session.id, first.session.id)
    const stopResponse = await fetch(`http://127.0.0.1:${port}/api/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'stop', userId: 'user-a' }),
    })
    const stopped = await stopResponse.json()
    assert.equal(stopped.stopped, true)
    assert.equal(stopped.state, 'stopped')
    assert.deepEqual(released, ['user-a'])
    const still = await fetch(`http://127.0.0.1:${port}/api/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ op: 'state', userId: 'user-b' }),
    })
    const kept = await still.json()
    assert.equal(kept.session.id, second.session.id)
    assert.equal(kept.session.state, 'ready')
  } finally {
    if (previousAuth === undefined) delete process.env.SWIPE_AUTH_URL
    else process.env.SWIPE_AUTH_URL = previousAuth
    if (previousBridge === undefined) delete process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN
    else process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN = previousBridge
    await new Promise((resolve) => server.close(resolve))
    await new Promise((resolve) => auth.close(resolve))
  }
})

test('publisher wait accepts only a connected bridge', async () => {
  let calls = 0
  const auth = createServer((req, res) => {
    calls += 1
    const connected = calls >= 2
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, state: { publisherConnected: connected } }))
  })
  const port = await listen(auth)
  try {
    const state = await waitForPublisher('publisher-token-long-enough', {
      authHttp: `http://127.0.0.1:${port}`,
      timeoutMs: 2_000,
    })
    assert.equal(state.publisherConnected, true)
    assert.equal(await waitForPublisher('short'), null)
  } finally {
    await new Promise((resolve) => auth.close(resolve))
  }
})
