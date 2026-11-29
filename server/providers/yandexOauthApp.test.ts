import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createRelaxedAuthGuards } from '../auth/guards.ts'
import { createForgotPasswordLimiter } from '../auth/rateLimit.ts'
import { loadConfig } from '../config/env.ts'
import { openDatabase } from '../db/database.ts'
import { listenAuthServer } from '../http/server.ts'
import { createMemoryMailSender } from '../mail/memoryMailSender.ts'
import type { YandexUpstream } from './yandexSession.ts'

const password = 'correct-horse'
const providerKey = randomBytes(32).toString('base64')
const directory = mkdtempSync(join(tmpdir(), 'swipemusic-oauth-app-'))
const databasePath = join(directory, 'test.sqlite')
const db = openDatabase(databasePath)
const config = loadConfig({
  NODE_ENV: 'test',
  PORT: '0',
  DATABASE_PATH: databasePath,
  APP_PUBLIC_URL: 'http://127.0.0.1:5173',
  MAIL_TRANSPORT: 'memory',
  PROVIDER_SESSION_KEY: providerKey,
})

const calls: Array<{ url: string; body: string }> = []
let tokenMode: 'pending' | 'slow' | 'denied' | 'expired' | 'success' | 'network' =
  'pending'

const yandexUpstream: YandexUpstream = async (url, init) => {
  const body =
    typeof init.body === 'string'
      ? init.body
      : init.body instanceof URLSearchParams
        ? init.body.toString()
        : ''
  calls.push({ url, body })
  if (url.includes('/device/code')) {
    assert.equal(body.includes('client_secret'), false)
    assert.match(body, /client_id=app-client/)
    return new Response(
      JSON.stringify({
        device_code: 'device-xyz',
        user_code: 'ABCD-1234',
        verification_url: 'https://oauth.yandex.ru/device',
        interval: 1,
        expires_in: 300,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  if (url.includes('/token')) {
    assert.match(body, /client_secret=app-secret/)
    assert.match(body, /client_id=app-client/)
    assert.match(body, /code=device-xyz/)
    assert.equal(body.includes('app-secret') && body.includes('grant_type'), true)
    if (tokenMode === 'pending') {
      return new Response(JSON.stringify({ error: 'authorization_pending' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (tokenMode === 'slow') {
      return new Response(JSON.stringify({ error: 'slow_down' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (tokenMode === 'denied') {
      return new Response(JSON.stringify({ error: 'access_denied' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (tokenMode === 'expired') {
      return new Response(JSON.stringify({ error: 'expired_token' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (tokenMode === 'network') {
      throw new Error('network down')
    }
    return new Response(
      JSON.stringify({
        access_token: 'access-from-device',
        refresh_token: 'refresh-from-device',
        expires_in: 3600,
        token_type: 'bearer',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  return new Response('nope', { status: 404 })
}

const limiter = createForgotPasswordLimiter(100, 15 * 60 * 1000)
let server: Server
let baseUrl = ''

async function api(
  path: string,
  options: { method?: string; body?: unknown; cookie?: string | null } = {},
) {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Origin: 'http://127.0.0.1:5173',
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  if (options.cookie) {
    headers.Cookie = options.cookie
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  })
  const text = await response.text()
  let body: Record<string, unknown> = {}
  try {
    body = JSON.parse(text) as Record<string, unknown>
  } catch {
    body = {}
  }
  return {
    status: response.status,
    body,
    text,
    cookie: response.headers.get('set-cookie'),
  }
}

async function sessionCookie(): Promise<string> {
  const email = `oauth-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`
  const registered = await api('/api/auth/register', {
    method: 'POST',
    body: {
      firstName: 'OAuth',
      lastName: 'User',
      email,
      password,
    },
  })
  assert.equal(registered.status, 201)
  assert.ok(registered.cookie)
  return registered.cookie.split(';')[0]!
}

before(async () => {
  server = await listenAuthServer({
    db,
    config,
    mail: createMemoryMailSender(),
    limiter,
    ...createRelaxedAuthGuards(),
    yandexUpstream,
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  baseUrl = `http://127.0.0.1:${address.port}`
})

after(() => {
  server.close()
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

test('oauth-app required before device code; secret never returned to client', async () => {
  const cookie = await sessionCookie()
  calls.length = 0
  const missing = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie,
  })
  assert.equal(missing.status, 400)
  assert.equal(missing.body.error, 'OAUTH_APP_REQUIRED')
  assert.equal(calls.length, 0)

  const saved = await api('/api/me/providers/yandex/oauth-app', {
    method: 'PUT',
    cookie,
    body: {
      clientId: 'app-client',
      clientSecret: 'app-secret',
      scope: 'music:read',
    },
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.configured, true)
  assert.equal(saved.body.hasSecret, true)
  assert.equal(typeof saved.body.clientIdPreview, 'string')
  assert.equal(JSON.stringify(saved.body).includes('app-secret'), false)

  const status = await api('/api/me/providers/yandex/oauth-app', { cookie })
  assert.equal(status.status, 200)
  assert.equal(status.body.configured, true)
  assert.equal(JSON.stringify(status.body).includes('app-secret'), false)

  const code = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie,
  })
  assert.equal(code.status, 200)
  assert.equal(code.body.userCode, 'ABCD-1234')
  assert.equal(code.body.deviceCode, 'device-xyz')
  assert.equal(calls.some((item) => item.url.includes('/device/code')), true)
})

test('device token injects secret server-side and maps oauth errors', async () => {
  const cookie = await sessionCookie()
  await api('/api/me/providers/yandex/oauth-app', {
    method: 'PUT',
    cookie,
    body: { clientId: 'app-client', clientSecret: 'app-secret' },
  })

  tokenMode = 'pending'
  let result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: 'device-xyz' },
  })
  assert.equal(result.status, 400)
  assert.equal(result.body.error, 'authorization_pending')

  tokenMode = 'slow'
  result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: 'device-xyz' },
  })
  assert.equal(result.body.error, 'slow_down')

  tokenMode = 'denied'
  result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: 'device-xyz' },
  })
  assert.equal(result.body.error, 'access_denied')

  tokenMode = 'expired'
  result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: 'device-xyz' },
  })
  assert.equal(result.body.error, 'expired_token')

  tokenMode = 'success'
  result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: 'device-xyz' },
  })
  assert.equal(result.status, 200)
  assert.equal(result.body.accessToken, 'access-from-device')
  assert.equal(result.body.refreshToken, 'refresh-from-device')
})

test('users cannot read each other oauth apps', async () => {
  const cookieA = await sessionCookie()
  const cookieB = await sessionCookie()
  await api('/api/me/providers/yandex/oauth-app', {
    method: 'PUT',
    cookie: cookieA,
    body: { clientId: 'app-client', clientSecret: 'app-secret' },
  })
  const b = await api('/api/me/providers/yandex/oauth-app', { cookie: cookieB })
  assert.equal(b.body.configured, false)
})
