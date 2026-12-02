import assert from 'node:assert/strict'
import test from 'node:test'
import {
  YandexDeviceAuth,
  type YandexDeviceAuthStatusEvent,
} from './YandexDeviceAuth.ts'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const connectedBody = {
  connected: true,
  displayName: 'Test User',
  hasPlus: true,
  uid: 42,
}

test('pending → success with status updates and browser open', async () => {
  let tokenCalls = 0
  const events: YandexDeviceAuthStatusEvent[] = []
  const opened: string[] = []
  const http = async (url: string) => {
    if (url.includes('/device/code')) {
      return jsonResponse(200, {
        deviceCode: 'dev-1',
        userCode: 'WXYZ',
        verificationUrl: 'https://oauth.yandex.ru/device',
        intervalSec: 0,
        expiresIn: 30,
      })
    }
    tokenCalls += 1
    if (tokenCalls === 1) {
      return jsonResponse(400, { error: 'authorization_pending' })
    }
    return jsonResponse(200, connectedBody)
  }
  const auth = new YandexDeviceAuth({ http, timeoutMs: 2000 })
  const result = await auth.run({
    onStatus: (event) => events.push(event),
    openBrowser: (url) => opened.push(url),
  })
  assert.equal(result.connected, true)
  assert.equal(result.profile.displayName, 'Test User')
  assert.equal(result.profile.hasPlus, true)
  assert.equal(result.profile.uid, 42)
  assert.equal(opened[0], 'https://oauth.yandex.ru/device')
  assert.ok(events.some((item) => item.status === 'authorization_pending'))
  assert.ok(events.some((item) => item.status === 'success'))
})

test('rejects token leak in connected response', async () => {
  const auth = new YandexDeviceAuth({
    http: async (url) => {
      if (url.includes('/device/code')) {
        return jsonResponse(200, {
          deviceCode: 'dev',
          userCode: 'CODE',
          verificationUrl: 'https://oauth.yandex.ru/device',
          intervalSec: 0,
          expiresIn: 30,
        })
      }
      return jsonResponse(200, {
        connected: true,
        accessToken: 'leaked',
        displayName: 'X',
      })
    },
    timeoutMs: 2000,
  })
  await assert.rejects(() => auth.run(), /токены во frontend/)
})

test('slow_down increases interval; access_denied and expired_token surface', async () => {
  const modes = ['slow_down', 'access_denied', 'expired_token'] as const
  for (const mode of modes) {
    let tokenCalls = 0
    const http = async (url: string) => {
      if (url.includes('/device/code')) {
        return jsonResponse(200, {
          deviceCode: 'dev',
          userCode: 'CODE',
          verificationUrl: 'https://oauth.yandex.ru/device',
          intervalSec: 0,
          expiresIn: 30,
        })
      }
      tokenCalls += 1
      if (mode === 'slow_down' && tokenCalls === 1) {
        return jsonResponse(400, { error: 'slow_down' })
      }
      if (mode === 'slow_down') {
        return jsonResponse(200, connectedBody)
      }
      return jsonResponse(400, { error: mode })
    }
    const auth = new YandexDeviceAuth({ http, timeoutMs: 2000 })
    const events: YandexDeviceAuthStatusEvent[] = []
    if (mode === 'slow_down') {
      const result = await auth.run({ onStatus: (event) => events.push(event) })
      assert.equal(result.connected, true)
      assert.ok(events.some((item) => item.status === 'slow_down'))
      continue
    }
    await assert.rejects(
      () => auth.run({ onStatus: (event) => events.push(event) }),
      (error: unknown) =>
        error instanceof Error &&
        (error as { code?: string }).code === mode,
    )
    assert.ok(events.some((item) => item.status === mode))
  }
})

test('network error keeps polling; cancel stops without leaking', async () => {
  let tokenCalls = 0
  const http = async (url: string) => {
    if (url.includes('/device/code')) {
      return jsonResponse(200, {
        deviceCode: 'dev',
        userCode: 'CODE',
        verificationUrl: 'https://oauth.yandex.ru/device',
        intervalSec: 0,
        expiresIn: 30,
      })
    }
    tokenCalls += 1
    if (tokenCalls < 3) {
      throw new Error('offline')
    }
    return jsonResponse(200, { ...connectedBody, displayName: 'Recovered' })
  }
  const auth = new YandexDeviceAuth({ http, timeoutMs: 500 })
  const events: YandexDeviceAuthStatusEvent[] = []
  const result = await auth.run({ onStatus: (event) => events.push(event) })
  assert.equal(result.connected, true)
  assert.equal(result.profile.displayName, 'Recovered')
  assert.ok(events.some((item) => item.status === 'network_error'))

  const cancellable = new YandexDeviceAuth({
    http: async (url) => {
      if (url.includes('/device/code')) {
        return jsonResponse(200, {
          deviceCode: 'dev',
          userCode: 'CODE',
          verificationUrl: 'https://oauth.yandex.ru/device',
          intervalSec: 5,
          expiresIn: 60,
        })
      }
      return jsonResponse(400, { error: 'authorization_pending' })
    },
  })
  const run = cancellable.run()
  await new Promise((resolve) => setTimeout(resolve, 20))
  cancellable.cancel()
  await assert.rejects(() => run, /aborted/)
})

test('oauth_app_required when server rejects device code', async () => {
  const auth = new YandexDeviceAuth({
    http: async () =>
      jsonResponse(400, {
        error: 'OAUTH_APP_REQUIRED',
        message: 'OAuth-клиент Яндекса не настроен администратором',
      }),
  })
  await assert.rejects(
    () => auth.requestDeviceCode(),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes('администратором') &&
      (error as { code?: string }).code === 'oauth_app_required',
  )
})

test('auth module no longer embeds community client_secret', async () => {
  const source = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('./auth.ts', import.meta.url), 'utf8'),
  )
  assert.equal(source.includes('YANDEX_MUSIC_OAUTH_CLIENT_SECRET'), false)
  assert.equal(source.includes('53bc75238f0c4d08a118e51fe9203300'), false)
  assert.equal(source.includes('23cabbbdc6cd418abb4b39c32c41195d'), false)
  assert.equal(/client_secret\s*:/.test(source), false)
})
