import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WebSocket } from 'ws'
import { createForgotPasswordLimiter } from '../auth/rateLimit.ts'
import { loadConfig } from '../config/env.ts'
import { openDatabase } from '../db/database.ts'
import { listenAuthServer } from '../http/server.ts'
import type { MailSender } from '../mail/MailSender.ts'
import { bridgeOriginAllowed, isAudioBridgeEnabled } from './audioBridge.ts'

const BRIDGE_SECRET = 'zaycev-07-bridge-secret'
process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN = BRIDGE_SECRET
const LOOPBACK_ORIGIN = 'http://127.0.0.1:5173'

const mail: MailSender = {
  async sendPasswordReset() {},
}

async function startServer(env: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'audio-bridge-'))
  const databasePath = join(dir, 'db.sqlite')
  const config = loadConfig({
    NODE_ENV: 'development',
    PORT: '0',
    DATABASE_PATH: databasePath,
    APP_PUBLIC_URL: 'http://127.0.0.1:5173',
    MAIL_TRANSPORT: 'memory',
    ...env,
  })
  const db = openDatabase(config.databasePath)
  const server = await listenAuthServer({
    db,
    config,
    mail,
    limiter: createForgotPasswordLimiter(10, 60_000),
  })
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    if (typeof address === 'object' && address) {
      if (address.address !== '127.0.0.1' && address.address !== '::1') {
        throw new Error(`auth server bound ${address.address}, expected loopback`)
      }
    }
  return {
    server,
    db,
    port,
    dir,
    baseUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/api/dev/audio-bridge/ws`,
  }
}

async function closeServer(ctx: Awaited<ReturnType<typeof startServer>>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    ctx.server.close((error) => (error ? reject(error) : resolve()))
  })
  try {
    ctx.db.close()
  } catch {
    /* ignore */
  }
  try {
    rmSync(ctx.dir, { recursive: true, force: true })
  } catch {
    /* Windows may keep a short lock; temp dir is disposable */
  }
}

async function register(baseUrl: string) {
  const email = `bridge-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`
  const password = 'Password123!'
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://127.0.0.1:5173',
    },
    body: JSON.stringify({
      firstName: 'Bridge',
      lastName: 'Dev',
      email,
      password,
    }),
  })
  assert.equal(res.status, 201, await res.text())
  const cookie = res.headers.getSetCookie?.()[0] ?? res.headers.get('set-cookie')
  assert.ok(cookie)
  return { email, password, cookie: cookie.split(';')[0] }
}

test('release ignores a session cookie and accepts the bridge secret', async () => {
  const ctx = await startServer()
  try {
    const user = await register(ctx.baseUrl)
    const denied = await fetch(`${ctx.baseUrl}/api/dev/audio-bridge/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: user.cookie, Origin: LOOPBACK_ORIGIN },
      body: JSON.stringify({ userId: 'someone-else' }),
    })
    assert.equal(denied.status, 401)
    const allowed = await fetch(`${ctx.baseUrl}/api/dev/audio-bridge/release`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${BRIDGE_SECRET}`,
      },
      body: JSON.stringify({ userId: 'user-a' }),
    })
    assert.equal(allowed.status, 200)
  } finally {
    await closeServer(ctx)
  }
})

test('audio-bridge status requires auth', async () => {
  const ctx = await startServer()
  try {
    const anon = await fetch(`${ctx.baseUrl}/api/dev/audio-bridge/status`)
    assert.equal(anon.status, 401)

    const user = await register(ctx.baseUrl)
    const ok = await fetch(`${ctx.baseUrl}/api/dev/audio-bridge/status`, {
      headers: { Cookie: user.cookie },
    })
    assert.equal(ok.status, 200)
    const body = (await ok.json()) as { state: { enabled: boolean } }
    assert.equal(body.state.enabled, true)
  } finally {
    await closeServer(ctx)
  }
})

test('development LAN viewer origin is https on a private address only', () => {
  assert.equal(bridgeOriginAllowed('https://192.168.1.20:5173', [], 'development'), true)
  assert.equal(bridgeOriginAllowed('http://192.168.1.20:5173', [], 'development'), false)
  assert.equal(bridgeOriginAllowed('https://8.8.8.8:5173', [], 'development'), false)
  assert.equal(bridgeOriginAllowed('https://192.168.1.20:5173', [], 'production'), false)
})

test('audio bridge stays closed in production even with a flag and secret', () => {
  assert.equal(
    isAudioBridgeEnabled('production', {
      SWIPE_DEV_AUDIO_BRIDGE: '1',
      SWIPE_DEV_AUDIO_BRIDGE_TOKEN: BRIDGE_SECRET,
    }),
    false,
  )
  assert.equal(isAudioBridgeEnabled('development', {}), false)
  assert.equal(
    isAudioBridgeEnabled('development', { SWIPE_DEV_AUDIO_BRIDGE_TOKEN: 'short' }),
    false,
  )
  assert.equal(
    isAudioBridgeEnabled('development', { SWIPE_DEV_AUDIO_BRIDGE_TOKEN: BRIDGE_SECRET }),
    true,
  )
})

test('audio-bridge disabled in production without flag', async () => {
  const previousFlag = process.env.SWIPE_DEV_AUDIO_BRIDGE
  process.env.SWIPE_DEV_AUDIO_BRIDGE = '1'
  const key = Buffer.alloc(32, 7).toString('base64')
  const ctx = await startServer({
    NODE_ENV: 'production',
    MAIL_TRANSPORT: 'smtp',
    SMTP_HOST: 'smtp.example',
    SMTP_FROM: 'a@b.c',
    PROVIDER_SESSION_KEY: key,
    APP_PUBLIC_URL: 'https://music.example',
  })
  try {
    const res = await fetch(`${ctx.baseUrl}/api/dev/audio-bridge/status`)
    assert.equal(res.status, 404)
  } finally {
    if (previousFlag === undefined) delete process.env.SWIPE_DEV_AUDIO_BRIDGE
    else process.env.SWIPE_DEV_AUDIO_BRIDGE = previousFlag
    await closeServer(ctx)
  }
})

test('audio-bridge publisher token ws + viewer session signaling', async () => {
  const ctx = await startServer()
  try {
    const user = await register(ctx.baseUrl)
    const publisher = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(ctx.wsUrl, [`bearer.${BRIDGE_SECRET}`], {
        headers: { Origin: LOOPBACK_ORIGIN },
      })
      ws.once('open', () => resolve(ws))
      ws.once('error', reject)
    })
    publisher.send(JSON.stringify({ type: 'hello', role: 'publisher' }))

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('publisher register timeout')), 5000)
      publisher.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string }
        if (msg.type === 'registered') {
          clearTimeout(timer)
          resolve()
        }
      })
    })

    const viewer = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(ctx.wsUrl, {
        headers: { Cookie: user.cookie, Origin: LOOPBACK_ORIGIN },
      })
      ws.once('open', () => resolve(ws))
      ws.once('error', reject)
    })

    const viewerReady = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('viewer-ready timeout')), 5000)
      publisher.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string }
        if (msg.type === 'viewer-ready') {
          clearTimeout(timer)
          resolve()
        }
      })
    })

    viewer.send(JSON.stringify({ type: 'hello', role: 'viewer' }))
    await viewerReady

    publisher.send(JSON.stringify({ type: 'offer', sdp: { type: 'offer', sdp: 'v=0' } }))
    const offer = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('offer relay timeout')), 5000)
      viewer.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as Record<string, unknown>
        if (msg.type === 'offer') {
          clearTimeout(timer)
          resolve(msg)
        }
      })
    })
    assert.equal(offer.type, 'offer')

    publisher.close()
    viewer.close()
  } finally {
    await closeServer(ctx)
  }
})

test('audio-bridge rejects a foreign origin and a query-string secret', async () => {
  const ctx = await startServer()
  try {
    const foreign = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(ctx.wsUrl, [`bearer.${BRIDGE_SECRET}`], {
        headers: { Origin: 'https://evil.example' },
      })
      ws.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0)
      })
      ws.once('error', () => undefined)
      ws.once('open', () => reject(new Error('foreign origin was accepted')))
    })
    assert.equal(foreign, 403)

    const query = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${ctx.wsUrl}?token=${BRIDGE_SECRET}`, {
        headers: { Origin: LOOPBACK_ORIGIN },
      })
      ws.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0)
      })
      ws.once('error', () => undefined)
      ws.once('open', () => reject(new Error('query secret was accepted')))
    })
    assert.equal(query, 401)
  } finally {
    await closeServer(ctx)
  }
})

test('audio-bridge keeps a single viewer and confirms playback only from the publisher', async () => {
  const ctx = await startServer()
  try {
    const user = await register(ctx.baseUrl)
    const publisher = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(ctx.wsUrl, [`bearer.${BRIDGE_SECRET}`], {
        headers: { Origin: LOOPBACK_ORIGIN },
      })
      ws.once('open', () => resolve(ws))
      ws.once('error', reject)
    })
    publisher.send(JSON.stringify({ type: 'hello', role: 'publisher' }))
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('publisher register timeout')), 5000)
      publisher.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string }
        if (msg.type === 'registered') {
          clearTimeout(timer)
          resolve()
        }
      })
    })

    const openViewer = () =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(ctx.wsUrl, {
          headers: { Cookie: user.cookie, Origin: LOOPBACK_ORIGIN },
        })
        ws.once('open', () => resolve(ws))
        ws.once('error', reject)
      })

    const first = await openViewer()
    first.send(JSON.stringify({ type: 'hello', role: 'viewer' }))
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('viewer register timeout')), 5000)
      first.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string }
        if (msg.type === 'registered') {
          clearTimeout(timer)
          resolve()
        }
      })
    })

    const second = await openViewer()
    const occupied = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('second viewer timeout')), 5000)
      second.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string; error?: string }
        if (msg.type === 'error') {
          clearTimeout(timer)
          resolve(msg.error ?? '')
        }
      })
    })
    second.send(JSON.stringify({ type: 'hello', role: 'viewer' }))
    assert.equal(await occupied, 'VIEWER_OCCUPIED')

    const controlSeen = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('control timeout')), 5000)
      publisher.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string; action?: string }
        if (msg.type === 'control') {
          clearTimeout(timer)
          resolve(msg.action ?? '')
        }
      })
    })
    first.send(JSON.stringify({ type: 'control', action: 'play' }))
    assert.equal(await controlSeen, 'play')

    const status = await fetch(`${ctx.baseUrl}/api/dev/audio-bridge/status`, {
      headers: { Cookie: user.cookie },
    })
    const before = (await status.json()) as { state: { audio: string } }
    assert.equal(before.state.audio, 'idle')

    const confirmed = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('audio-state timeout')), 5000)
      first.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string; state?: { audio: string } }
        if (msg.type === 'state' && msg.state?.audio === 'playing') {
          clearTimeout(timer)
          resolve(msg.state.audio)
        }
      })
    })
    publisher.send(JSON.stringify({ type: 'audio-state', audio: 'playing' }))
    assert.equal(await confirmed, 'playing')

    publisher.close()
    first.close()
    second.close()
  } finally {
    await closeServer(ctx)
  }
})

test('bye frees the viewer and the same tab replaces its own socket', async () => {
  const ctx = await startServer()
  try {
    const user = await register(ctx.baseUrl)
    const openViewer = () =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(ctx.wsUrl, {
          headers: { Cookie: user.cookie, Origin: LOOPBACK_ORIGIN },
        })
        ws.once('open', () => resolve(ws))
        ws.once('error', reject)
      })
    const waitRegistered = (ws: WebSocket) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('viewer register timeout')), 5000)
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw)) as { type: string }
          if (msg.type === 'registered') {
            clearTimeout(timer)
            resolve()
          }
        })
      })
    const waitError = (ws: WebSocket) =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('viewer error timeout')), 5000)
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw)) as { type: string; error?: string }
          if (msg.type === 'error') {
            clearTimeout(timer)
            resolve(msg.error ?? '')
          }
        })
      })

    const phone = await openViewer()
    const registered = waitRegistered(phone)
    phone.send(JSON.stringify({ type: 'hello', role: 'viewer', viewerId: 'phone-tab-1' }))
    await registered

    const other = await openViewer()
    const occupied = waitError(other)
    other.send(JSON.stringify({ type: 'hello', role: 'viewer', viewerId: 'pc-tab-1' }))
    assert.equal(await occupied, 'VIEWER_OCCUPIED')

    const released = new Promise<void>((resolve) => phone.once('close', () => resolve()))
    phone.send(JSON.stringify({ type: 'bye' }))
    await released
    const status = await fetch(`${ctx.baseUrl}/api/dev/audio-bridge/status`, {
      headers: { Cookie: user.cookie },
    })
    const body = (await status.json()) as { state: { viewerConnected: boolean } }
    assert.equal(body.state.viewerConnected, false)

    const again = await openViewer()
    const replaced = waitRegistered(again)
    again.send(JSON.stringify({ type: 'hello', role: 'viewer', viewerId: 'phone-tab-1' }))
    await replaced
    const stuck = await openViewer()
    const stuckRegistered = waitRegistered(stuck)
    stuck.send(JSON.stringify({ type: 'hello', role: 'viewer', viewerId: 'phone-tab-1' }))
    await stuckRegistered
    again.close()
    stuck.close()
    other.close()
  } finally {
    await closeServer(ctx)
  }
})
