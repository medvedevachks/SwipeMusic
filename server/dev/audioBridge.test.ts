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

test('audio-bridge disabled in production without flag', async () => {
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
    await closeServer(ctx)
  }
})

test('audio-bridge publisher token ws + viewer session signaling', async () => {
  const ctx = await startServer()
  try {
    const user = await register(ctx.baseUrl)
    const token = 'dev-audio-bridge-local'

    const publisher = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(ctx.wsUrl, [`bearer.${token}`])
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
        headers: { Cookie: user.cookie },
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
