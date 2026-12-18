import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createForgotPasswordLimiter } from '../auth/rateLimit.ts'
import { loadConfig } from '../config/env.ts'
import { openDatabase } from '../db/database.ts'
import { listenAuthServer } from './server.ts'
import { standSessionEnded } from './zaycevStandProxy.ts'
import type { MailSender } from '../mail/MailSender.ts'

const mail: MailSender = { async sendPasswordReset() {} }

async function startAuth() {
  const dir = mkdtempSync(join(tmpdir(), 'zaycev-stand-'))
  const config = loadConfig({
    NODE_ENV: 'development',
    PORT: '0',
    DATABASE_PATH: join(dir, 'db.sqlite'),
    APP_PUBLIC_URL: 'http://127.0.0.1:5173',
    MAIL_TRANSPORT: 'memory',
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
  return { server, db, dir, baseUrl: `http://127.0.0.1:${port}` }
}

test('zaycev stand proxy requires a session and forwards only the server token', async () => {
  const standHits: Array<{ authorization: string | undefined; body: string }> = []
  const stand = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    standHits.push({
      authorization: req.headers.authorization,
      body: Buffer.concat(chunks).toString('utf8'),
    })
    const payload = JSON.stringify({
      ok: true,
      after: { playing: false, playerInfo: 'Крылья Rozhden' },
    })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(payload)
  })
  await new Promise<void>((resolve) => stand.listen(0, '127.0.0.1', () => resolve()))
  const standAddress = stand.address()
  const standPort = typeof standAddress === 'object' && standAddress ? standAddress.port : 0
  const previousToken = process.env.ZAYCEV_STAND_TOKEN
  const previousUrl = process.env.ZAYCEV_STAND_URL
  process.env.ZAYCEV_STAND_TOKEN = 'stand-secret-for-test'
  process.env.ZAYCEV_STAND_URL = `http://127.0.0.1:${standPort}`

  const ctx = await startAuth()
  try {
    const anon = await fetch(`${ctx.baseUrl}/api/dev/zaycev-stand/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
      body: JSON.stringify({ op: 'pause' }),
    })
    assert.equal(anon.status, 401)

    const email = `stand-${Date.now()}@example.com`
    const registered = await fetch(`${ctx.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
      body: JSON.stringify({
        firstName: 'Stand',
        lastName: 'Dev',
        email,
        password: 'Password123!',
      }),
    })
    assert.equal(registered.status, 201, await registered.text())
    const cookie = (registered.headers.getSetCookie?.()[0] ?? registered.headers.get('set-cookie') ?? '').split(';')[0]

    const blocked = await fetch(`${ctx.baseUrl}/api/dev/zaycev-stand/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://127.0.0.1:5173',
        Cookie: cookie,
      },
      body: JSON.stringify({
        op: 'play',
        hit: { pageUrl: 'https://evil.example/track', externalId: '1/2' },
      }),
    })
    assert.equal(blocked.status, 400)

    const ok = await fetch(`${ctx.baseUrl}/api/dev/zaycev-stand/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://127.0.0.1:5173',
        Cookie: cookie,
      },
      body: JSON.stringify({ op: 'pause', userId: 'other-user', publisherToken: 'stolen' }),
    })
    assert.equal(ok.status, 200)
    const body = (await ok.json()) as { after: { playing: boolean; playerInfo: string }; publisherToken?: string }
    assert.equal(body.after.playing, false)
    assert.equal(body.after.playerInfo, 'Крылья Rozhden')
    assert.equal(body.publisherToken, undefined)
    assert.equal(standHits.length, 1)
    assert.equal(standHits[0]?.authorization, 'Bearer stand-secret-for-test')
    const forwarded = JSON.parse(standHits[0]?.body ?? '{}') as { op: string; userId: string; publisherToken?: string }
    assert.equal(forwarded.op, 'pause')
    assert.notEqual(forwarded.userId, 'other-user')
    assert.equal(typeof forwarded.userId, 'string')
    assert.equal(forwarded.publisherToken === 'stolen', false)
  } finally {
    if (previousToken === undefined) delete process.env.ZAYCEV_STAND_TOKEN
    else process.env.ZAYCEV_STAND_TOKEN = previousToken
    if (previousUrl === undefined) delete process.env.ZAYCEV_STAND_URL
    else process.env.ZAYCEV_STAND_URL = previousUrl
    await new Promise<void>((resolve) => stand.close(() => resolve()))
    await new Promise<void>((resolve, reject) => {
      ctx.server.close((error) => (error ? reject(error) : resolve()))
    })
    ctx.db.close()
    rmSync(ctx.dir, { recursive: true, force: true })
  }
})

test('stand end flags do not treat an ordinary command as the end of a session', () => {
  assert.equal(standSessionEnded({ ok: true, after: { playing: false } }), false)
  assert.equal(standSessionEnded({ ok: true, stopped: true, state: 'stopped' }), true)
  assert.equal(standSessionEnded({ ok: false, session: { state: 'failed' } }), true)
  assert.equal(standSessionEnded({ error: 'RESTART_LIMIT' }), true)
})

test('stop and logout close one user hub and leave the other token in place', async () => {
  const standHits: Array<{ body: string }> = []
  const stand = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const raw = Buffer.concat(chunks).toString('utf8')
    standHits.push({ body: raw })
    const request = JSON.parse(raw) as { op?: string }
    const payload =
      request.op === 'stop'
        ? { ok: true, stopped: true, state: 'stopped' }
        : { ok: true, after: { playing: false } }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(payload))
  })
  await new Promise<void>((resolve) => stand.listen(0, '127.0.0.1', () => resolve()))
  const standAddress = stand.address()
  const standPort = typeof standAddress === 'object' && standAddress ? standAddress.port : 0
  const previousToken = process.env.ZAYCEV_STAND_TOKEN
  const previousUrl = process.env.ZAYCEV_STAND_URL
  const previousBridge = process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN
  process.env.ZAYCEV_STAND_TOKEN = 'stand-secret-for-test'
  process.env.ZAYCEV_STAND_URL = `http://127.0.0.1:${standPort}`
  process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN = 'zaycev-07-bridge-secret'
  const ctx = await startAuth()
  try {
    async function signup(name: string) {
      const registered = await fetch(`${ctx.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
        body: JSON.stringify({
          firstName: name,
          lastName: 'Dev',
          email: `${name}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`,
          password: 'Password123!',
        }),
      })
      const created = (await registered.json()) as { user: { id: string } }
      assert.equal(registered.status, 201)
      const cookie = (registered.headers.getSetCookie?.()[0] ?? registered.headers.get('set-cookie') ?? '').split(';')[0]
      return { id: created.user.id, cookie }
    }
    const first = await signup('one')
    const second = await signup('two')
    async function command(cookie: string, op: string) {
      const response = await fetch(`${ctx.baseUrl}/api/dev/zaycev-stand/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', Cookie: cookie },
        body: JSON.stringify({ op }),
      })
      assert.equal(response.status, 200, await response.text())
    }
    function tokenFor(userId: string) {
      const hit = [...standHits].reverse().find((item) => {
        const body = JSON.parse(item.body) as { userId?: string; publisherToken?: string }
        return body.userId === userId && typeof body.publisherToken === 'string'
      })
      return hit ? (JSON.parse(hit.body) as { publisherToken: string }).publisherToken : ''
    }
    await command(first.cookie, 'pause')
    await command(second.cookie, 'pause')
    const firstToken = tokenFor(first.id)
    const secondToken = tokenFor(second.id)
    assert.notEqual(firstToken, secondToken)
    await command(first.cookie, 'stop')
    await command(first.cookie, 'pause')
    const restarted = tokenFor(first.id)
    assert.notEqual(restarted, '')
    assert.notEqual(restarted, firstToken)
    assert.equal(tokenFor(second.id), secondToken)
    const loggedOut = await fetch(`${ctx.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:5173', Cookie: second.cookie },
    })
    assert.equal(loggedOut.status, 200)
    const started = Date.now()
    while (!standHits.some((item) => {
      const body = JSON.parse(item.body) as { op?: string; userId?: string }
      return body.op === 'stop' && body.userId === second.id
    }) && Date.now() - started < 1000) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const logoutStop = standHits.some((item) => {
      const body = JSON.parse(item.body) as { op?: string; userId?: string }
      return body.op === 'stop' && body.userId === second.id
    })
    assert.equal(logoutStop, true)
  } finally {
    if (previousToken === undefined) delete process.env.ZAYCEV_STAND_TOKEN
    else process.env.ZAYCEV_STAND_TOKEN = previousToken
    if (previousUrl === undefined) delete process.env.ZAYCEV_STAND_URL
    else process.env.ZAYCEV_STAND_URL = previousUrl
    if (previousBridge === undefined) delete process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN
    else process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN = previousBridge
    await new Promise<void>((resolve) => stand.close(() => resolve()))
    await new Promise<void>((resolve, reject) => {
      ctx.server.close((error) => (error ? reject(error) : resolve()))
    })
    ctx.db.close()
    rmSync(ctx.dir, { recursive: true, force: true })
  }
})
