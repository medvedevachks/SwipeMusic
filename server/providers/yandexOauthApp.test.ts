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
import { parseProviderSessionKey } from './sessionCrypto.ts'
import {
  clearDeviceCodeBindingsForTests,
  createYandexOauthAppService,
} from './yandexOauthApp.ts'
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
let tokenMode:
  | 'pending'
  | 'slow'
  | 'denied'
  | 'expired'
  | 'success'
  | 'network'
  | 'invalid_client'
  | 'invalid_grant' = 'pending'
/** Поведение music API для soft-401 / refresh сценариев. */
let musicMode: 'ok' | 'unauthorized' | 'unauthorized-then-ok' = 'ok'
let musicUnauthorizedHits = 0
let lastDeviceCode = 'device-xyz'
let deviceCodeSeq = 0
let deviceCodeMode: 'ok' | 'invalid_client' = 'ok'
/** Вызывается внутри account/status (после OAuth, до записи в SQLite). */
let onAccountStatus: (() => Promise<void>) | null = null

const keyBuf = parseProviderSessionKey(providerKey)
const oauthService = createYandexOauthAppService(db, keyBuf)
function seedShared(extra?: { scope?: string }) {
  oauthService.saveShared({
    clientId: 'app-client',
    clientSecret: 'app-secret',
    ...(extra?.scope ? { scope: extra.scope } : {}),
  })
}
function clearShared() {
  oauthService.clearShared()
}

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
    if (deviceCodeMode === 'invalid_client') {
      return new Response(JSON.stringify({ error: 'invalid_client' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    }
    deviceCodeSeq += 1
    lastDeviceCode = `device-${deviceCodeSeq}`
    return new Response(
      JSON.stringify({
        device_code: lastDeviceCode,
        user_code: 'ABCD-1234',
        verification_url: 'https://oauth.yandex.ru/device',
        interval: 1,
        expires_in: 300,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  if (url.includes('api.music.yandex.net') || url.includes('/account/status')) {
    if (onAccountStatus) {
      const hook = onAccountStatus
      onAccountStatus = null
      await hook()
    }
    if (musicMode === 'unauthorized') {
      return new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (musicMode === 'unauthorized-then-ok') {
      musicUnauthorizedHits += 1
      if (musicUnauthorizedHits === 1) {
        return new Response(JSON.stringify({ error: 'unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      }
    }
    const authorization = new Headers(init.headers).get('authorization')
    return new Response(
      JSON.stringify({
        result: {
          account: { uid: 77, displayName: 'Device User', login: 'device' },
          plus: { hasPlus: true },
        },
        echoAuth: authorization,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  if (url.includes('/token')) {
    assert.match(body, /client_secret=app-secret/)
    assert.match(body, /client_id=app-client/)
    if (body.includes('grant_type=refresh_token')) {
      if (tokenMode === 'network') {
        throw new Error('network down')
      }
      if (tokenMode === 'invalid_client') {
        return new Response(JSON.stringify({ error: 'invalid_client' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (tokenMode === 'invalid_grant') {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(
        JSON.stringify({
          access_token: 'access-refreshed',
          refresh_token: 'refresh-rotated',
          expires_in: 3600,
          token_type: 'bearer',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    assert.match(body, /code=device-/)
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

test('oauth-app required before device code; user cannot set secrets via API', async () => {
  clearShared()
  const cookie = await sessionCookie()
  calls.length = 0
  const missing = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie,
  })
  assert.equal(missing.status, 400)
  assert.equal(missing.body.error, 'OAUTH_APP_REQUIRED')
  assert.equal(calls.length, 0)

  const forbidden = await api('/api/me/providers/yandex/oauth-app', {
    method: 'PUT',
    cookie,
    body: {
      clientId: 'app-client',
      clientSecret: 'app-secret',
      scope: 'music:read',
    },
  })
  assert.equal(forbidden.status, 403)
  assert.equal(forbidden.body.error, 'FORBIDDEN')

  seedShared({ scope: 'music:read' })
  const status = await api('/api/me/providers/yandex/oauth-app', { cookie })
  assert.equal(status.status, 200)
  assert.equal(status.body.configured, true)
  assert.equal(status.body.clientIdPreview, undefined)
  assert.equal(status.body.hasSecret, undefined)
  assert.equal(JSON.stringify(status.body).includes('app-secret'), false)
  assert.equal(JSON.stringify(status.body).includes('app-client'), false)

  const code = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie,
  })
  assert.equal(code.status, 200)
  assert.equal(code.body.userCode, 'ABCD-1234')
  assert.equal(typeof code.body.deviceCode, 'string')
  assert.equal(calls.some((item) => item.url.includes('/device/code')), true)
})

test('shared oauth client is visible as configured to every user; tokens stay isolated', async () => {
  seedShared()
  const cookieA = await sessionCookie()
  const cookieB = await sessionCookie()
  const a = await api('/api/me/providers/yandex/oauth-app', { cookie: cookieA })
  const b = await api('/api/me/providers/yandex/oauth-app', { cookie: cookieB })
  assert.equal(a.body.configured, true)
  assert.equal(b.body.configured, true)
  assert.equal(JSON.stringify(a.body).includes('app-secret'), false)
  assert.equal(JSON.stringify(b.body).includes('app-client'), false)
})

test('device token injects secret server-side and maps oauth errors', async () => {
  const cookie = await sessionCookie()
  seedShared()
  async function issueCode(): Promise<string> {
    const issued = await api('/api/me/providers/yandex/device/code', {
      method: 'POST',
      cookie,
    })
    assert.equal(issued.status, 200)
    return String(issued.body.deviceCode)
  }

  let deviceCode = await issueCode()

  tokenMode = 'pending'
  let result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode },
  })
  assert.equal(result.status, 400)
  assert.equal(result.body.error, 'authorization_pending')

  tokenMode = 'slow'
  result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode },
  })
  assert.equal(result.body.error, 'slow_down')

  tokenMode = 'denied'
  result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode },
  })
  assert.equal(result.body.error, 'access_denied')

  // Terminal oauth error снимает binding — нужен новый Device Flow.
  deviceCode = await issueCode()
  tokenMode = 'expired'
  result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode },
  })
  assert.equal(result.body.error, 'expired_token')

  deviceCode = await issueCode()
  tokenMode = 'success'
  result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode },
  })
  assert.equal(result.status, 200)
  assert.equal(result.body.connected, true)
  assert.equal(result.body.displayName, 'Device User')
  assert.equal(result.body.hasPlus, true)
  assert.equal(result.body.uid, 77)
  assert.equal(result.body.accessToken, undefined)
  assert.equal(result.body.refreshToken, undefined)
  assert.equal(JSON.stringify(result.body).includes('access-from-device'), false)
  assert.equal(JSON.stringify(result.body).includes('refresh-from-device'), false)

  const status = await api('/api/me/providers/yandex/status', { cookie })
  assert.equal(status.status, 200)
  assert.equal(status.body.connected, true)
  assert.equal(status.body.displayName, 'Device User')
  assert.equal(JSON.stringify(status.body).includes('access-from-device'), false)
})

async function connectDevice(cookie: string): Promise<void> {
  seedShared()
  const issued = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie,
  })
  assert.equal(issued.status, 200)
  tokenMode = 'success'
  musicMode = 'ok'
  const result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: issued.body.deviceCode },
  })
  assert.equal(result.status, 200)
  assert.equal(result.body.connected, true)
}

test('music soft 401 keeps session; refresh recovers without token leak', async () => {
  const cookie = await sessionCookie()
  await connectDevice(cookie)

  musicMode = 'unauthorized'
  tokenMode = 'network'
  const soft = await api('/api/yandex-music/account/status', { cookie })
  assert.equal(soft.status, 401)
  assert.equal(soft.body.error, 'YANDEX_AUTH_REQUIRED')
  assert.equal(soft.body.soft, true)
  assert.equal(soft.body.reason, 'TEMPORARY')

  const still = await api('/api/me/providers/yandex/status', { cookie })
  assert.equal(still.body.connected, true)
  assert.equal(still.body.displayName, 'Device User')

  musicMode = 'unauthorized-then-ok'
  musicUnauthorizedHits = 0
  tokenMode = 'success'
  const recovered = await api('/api/yandex-music/account/status', { cookie })
  assert.equal(recovered.status, 200)
  assert.equal(recovered.text.includes('access-refreshed'), false)
  assert.equal(recovered.text.includes('refresh-from-device'), false)
  assert.equal(recovered.text.includes('refresh-rotated'), false)

  const after = await api('/api/me/providers/yandex/status', { cookie })
  assert.equal(after.body.connected, true)
})

test('disconnect removes only current user yandex session', async () => {
  const cookieA = await sessionCookie()
  const cookieB = await sessionCookie()
  await connectDevice(cookieA)
  await connectDevice(cookieB)

  const removed = await api('/api/me/providers/yandex/session', {
    method: 'DELETE',
    cookie: cookieA,
  })
  assert.equal(removed.status, 200)
  assert.equal(removed.body.connected, false)

  const statusA = await api('/api/me/providers/yandex/status', { cookie: cookieA })
  const statusB = await api('/api/me/providers/yandex/status', { cookie: cookieB })
  assert.equal(statusA.body.connected, false)
  assert.equal(statusB.body.connected, true)
})

test('device code is bound to swipe session; other user cannot poll it', async () => {
  clearDeviceCodeBindingsForTests()
  const cookieA = await sessionCookie()
  const cookieB = await sessionCookie()
  seedShared()
  const code = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie: cookieA,
  })
  assert.equal(code.status, 200)
  tokenMode = 'success'
  musicMode = 'ok'
  const stolen = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie: cookieB,
    body: { deviceCode: code.body.deviceCode },
  })
  assert.equal(stolen.status, 409)
  assert.equal(stolen.body.error, 'SESSION_MISMATCH')
  assert.equal(stolen.body.accessToken, undefined)
  const statusB = await api('/api/me/providers/yandex/status', { cookie: cookieB })
  assert.equal(statusB.body.connected, false)
})

test('unknown device_code fails closed without upstream after restart', async () => {
  clearDeviceCodeBindingsForTests()
  const cookie = await sessionCookie()
  seedShared()
  calls.length = 0
  const result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: 'lost-after-restart' },
  })
  assert.equal(result.status, 400)
  assert.equal(result.body.error, 'UNKNOWN_DEVICE_CODE')
  assert.equal(calls.some((item) => item.url.includes('/token')), false)
})

test('device_code cannot be reused after successful connect', async () => {
  clearDeviceCodeBindingsForTests()
  const cookie = await sessionCookie()
  seedShared()
  const issued = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie,
  })
  tokenMode = 'success'
  musicMode = 'ok'
  const first = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: issued.body.deviceCode },
  })
  assert.equal(first.status, 200)
  assert.equal(first.body.connected, true)
  calls.length = 0
  const second = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: issued.body.deviceCode },
  })
  assert.equal(second.status, 400)
  assert.equal(second.body.error, 'UNKNOWN_DEVICE_CODE')
  assert.equal(calls.some((item) => item.url.includes('/token')), false)
})

test('same user new swipe session cannot finish foreign device_code', async () => {
  clearDeviceCodeBindingsForTests()
  const email = `sess-${Date.now()}@example.com`
  const registered = await api('/api/auth/register', {
    method: 'POST',
    body: {
      firstName: 'S',
      lastName: 'U',
      email,
      password,
    },
  })
  const cookie1 = registered.cookie!.split(';')[0]!
  seedShared()
  const issued = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie: cookie1,
  })
  await api('/api/auth/logout', { method: 'POST', cookie: cookie1 })
  const login2 = await api('/api/auth/login', {
    method: 'POST',
    body: { email, password },
  })
  const cookie2 = login2.cookie!.split(';')[0]!
  calls.length = 0
  const stolen = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie: cookie2,
    body: { deviceCode: issued.body.deviceCode },
  })
  assert.equal(stolen.status, 409)
  assert.equal(stolen.body.error, 'SESSION_MISMATCH')
  assert.equal(calls.some((item) => item.url.includes('/token')), false)
})

test('oauth provider responses never echo access_token or refresh_token', async () => {
  const cookie = await sessionCookie()
  await connectDevice(cookie)
  const paths = [
    '/api/me/providers/yandex/status',
    '/api/me/providers/yandex/oauth-app',
  ]
  for (const path of paths) {
    const result = await api(path, { cookie })
    assert.equal(result.status, 200)
    assert.equal(result.text.includes('access_token'), false, path)
    assert.equal(result.text.includes('refresh_token'), false, path)
    assert.equal(result.text.includes('accessToken'), false, path)
    assert.equal(result.text.includes('refreshToken'), false, path)
    assert.equal(result.text.includes('access-from-device'), false, path)
  }
  const issued = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie,
  })
  tokenMode = 'success'
  const token = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: issued.body.deviceCode },
  })
  assert.equal(token.status, 200)
  assert.equal(token.text.includes('access_token'), false)
  assert.equal(token.text.includes('refresh_token'), false)
  assert.equal(token.text.includes('accessToken'), false)
  assert.equal(token.text.includes('refreshToken'), false)
})

test('device code stays locked until save; second poll cannot exchange again', async () => {
  clearDeviceCodeBindingsForTests()
  const cookie = await sessionCookie()
  seedShared()
  const issued = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie,
  })
  tokenMode = 'success'
  // account/status fail → save fails after exchange; code must be consumed
  musicMode = 'unauthorized'
  const failed = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: issued.body.deviceCode },
  })
  assert.equal(failed.status, 401)
  calls.length = 0
  musicMode = 'ok'
  const retry = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: issued.body.deviceCode },
  })
  assert.equal(retry.status, 400)
  assert.ok(
    retry.body.error === 'UNKNOWN_DEVICE_CODE' ||
      retry.body.error === 'DEVICE_CODE_REUSED',
  )
  assert.equal(calls.some((item) => item.url.includes('/token')), false)
})

test('device/code UPSTREAM returns safe yandex status and error code', async () => {
  clearDeviceCodeBindingsForTests()
  const cookie = await sessionCookie()
  seedShared()
  deviceCodeMode = 'invalid_client'
  const failed = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie,
  })
  deviceCodeMode = 'ok'
  assert.equal(failed.status, 502)
  assert.equal(failed.body.error, 'UPSTREAM')
  assert.equal(failed.body.upstreamStatus, 401)
  assert.equal(failed.body.upstreamError, 'invalid_client')
  assert.equal(failed.text.includes('app-secret'), false)
  assert.equal(failed.text.includes('client_secret'), false)
})

test('logout during account/status blocks SQLite write', async () => {
  clearDeviceCodeBindingsForTests()
  const email = `ya-logout-mid-verify-${Date.now()}@example.com`
  const registered = await api('/api/auth/register', {
    method: 'POST',
    body: {
      firstName: 'Mid',
      lastName: 'Verify',
      email,
      password,
    },
  })
  assert.equal(registered.status, 201)
  const cookie = registered.cookie!.split(';')[0]!
  seedShared()
  const issued = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie,
  })
  tokenMode = 'success'
  musicMode = 'ok'
  onAccountStatus = async () => {
    await api('/api/auth/logout', { method: 'POST', cookie })
  }
  const result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie,
    body: { deviceCode: issued.body.deviceCode },
  })
  assert.equal(result.status, 409)
  assert.equal(result.body.error, 'SESSION_MISMATCH')

  const login2 = await api('/api/auth/login', {
    method: 'POST',
    body: { email, password },
  })
  assert.equal(login2.status, 200)
  const cookie2 = login2.cookie!.split(';')[0]!
  const status = await api('/api/me/providers/yandex/status', { cookie: cookie2 })
  assert.equal(status.body.connected, false)
})

test('PUT session logout mid-verify blocks SQLite write', async () => {
  const email = `ya-put-logout-mid-${Date.now()}@example.com`
  const registered = await api('/api/auth/register', {
    method: 'POST',
    body: {
      firstName: 'Put',
      lastName: 'Mid',
      email,
      password,
    },
  })
  assert.equal(registered.status, 201)
  const cookie = registered.cookie!.split(';')[0]!
  musicMode = 'ok'
  onAccountStatus = async () => {
    await api('/api/auth/logout', { method: 'POST', cookie })
  }
  const result = await api('/api/me/providers/yandex/session', {
    method: 'PUT',
    cookie,
    body: { accessToken: 'access-from-put' },
  })
  assert.equal(result.status, 409)
  assert.equal(result.body.error, 'SESSION_MISMATCH')

  const login2 = await api('/api/auth/login', {
    method: 'POST',
    body: { email, password },
  })
  assert.equal(login2.status, 200)
  const cookie2 = login2.cookie!.split(';')[0]!
  const status = await api('/api/me/providers/yandex/status', { cookie: cookie2 })
  assert.equal(status.body.connected, false)
})

test('device token rejects after logout/login (new Swipe sessionId)', async () => {
  clearDeviceCodeBindingsForTests()
  const email = `ya-session-recheck-${Date.now()}@example.com`
  const registered = await api('/api/auth/register', {
    method: 'POST',
    body: {
      firstName: 'Recheck',
      lastName: 'User',
      email,
      password,
    },
  })
  assert.equal(registered.status, 201)
  const cookie1 = registered.cookie!.split(';')[0]!
  seedShared()
  const issued = await api('/api/me/providers/yandex/device/code', {
    method: 'POST',
    cookie: cookie1,
  })
  await api('/api/auth/logout', { method: 'POST', cookie: cookie1 })
  const login2 = await api('/api/auth/login', {
    method: 'POST',
    body: { email, password },
  })
  assert.equal(login2.status, 200)
  const cookie2 = login2.cookie!.split(';')[0]!
  tokenMode = 'success'
  calls.length = 0
  const result = await api('/api/me/providers/yandex/device/token', {
    method: 'POST',
    cookie: cookie2,
    body: { deviceCode: issued.body.deviceCode },
  })
  assert.equal(result.status, 409)
  assert.equal(result.body.error, 'SESSION_MISMATCH')
  assert.equal(calls.some((item) => item.url.includes('/token')), false)
})

test('401 without refresh is REAUTH_REQUIRED and does not wipe session', async () => {
  const cookie = await sessionCookie()
  seedShared()
  // Сохраняем сессию без refresh через legacy PUT.
  musicMode = 'ok'
  const saved = await api('/api/me/providers/yandex/session', {
    method: 'PUT',
    cookie,
    body: { accessToken: 'access-from-device' },
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.connected, true)
  assert.equal(saved.body.accessToken, undefined)

  musicMode = 'unauthorized'
  const expired = await api('/api/yandex-music/account/status', { cookie })
  assert.equal(expired.status, 401)
  assert.equal(expired.body.reason, 'REAUTH_REQUIRED')
  assert.equal(expired.body.soft, true)
  // Нет refresh ≠ отзыв: серверная сессия сохраняется.
  const after = await api('/api/me/providers/yandex/status', { cookie })
  assert.equal(after.body.connected, true)
})

test('refresh invalid_client keeps session; invalid_grant revokes', async () => {
  const softCookie = await sessionCookie()
  await connectDevice(softCookie)
  musicMode = 'unauthorized'
  tokenMode = 'invalid_client'
  const soft = await api('/api/yandex-music/account/status', { cookie: softCookie })
  assert.equal(soft.status, 401)
  assert.equal(soft.body.error, 'YANDEX_AUTH_REQUIRED')
  assert.equal(soft.body.soft, true)
  assert.equal(soft.body.reason, 'REAUTH_REQUIRED')
  const softStatus = await api('/api/me/providers/yandex/status', {
    cookie: softCookie,
  })
  assert.equal(softStatus.body.connected, true)
  assert.equal(softStatus.body.displayName, 'Device User')

  const fatalCookie = await sessionCookie()
  await connectDevice(fatalCookie)
  musicMode = 'unauthorized'
  tokenMode = 'invalid_grant'
  const revoked = await api('/api/yandex-music/account/status', {
    cookie: fatalCookie,
  })
  assert.equal(revoked.status, 401)
  assert.equal(revoked.body.error, 'YANDEX_AUTH_REQUIRED')
  assert.equal(revoked.body.reason, 'REVOKED')
  assert.equal(revoked.body.soft, undefined)
  const fatalStatus = await api('/api/me/providers/yandex/status', {
    cookie: fatalCookie,
  })
  assert.equal(fatalStatus.body.connected, false)
})

test('unbound session + shared-only invalid_grant keeps connection', async () => {
  const cookie = await sessionCookie()
  seedShared()
  musicMode = 'ok'
  const saved = await api('/api/me/providers/yandex/session', {
    method: 'PUT',
    cookie,
    body: {
      accessToken: 'access-from-device',
      refreshToken: 'refresh-unbound-old',
    },
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.connected, true)

  musicMode = 'unauthorized'
  tokenMode = 'invalid_grant'
  const expired = await api('/api/yandex-music/account/status', { cookie })
  assert.equal(expired.status, 401)
  assert.equal(expired.body.error, 'YANDEX_AUTH_REQUIRED')
  assert.equal(expired.body.soft, true)
  assert.equal(expired.body.reason, 'REAUTH_REQUIRED')

  const after = await api('/api/me/providers/yandex/status', { cookie })
  assert.equal(after.body.connected, true)
  assert.equal(after.body.displayName, 'Device User')
})
