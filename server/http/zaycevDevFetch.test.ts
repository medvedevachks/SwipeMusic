import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  handleZaycevDevHtmlFetch,
  validateZaycevHtmlTarget,
} from './zaycevDevFetch.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'

test('validateZaycevHtmlTarget allows zaycev.net https only', async () => {
  const ok = await validateZaycevHtmlTarget(
    'https://zaycev.net/search?query_search=test',
    async () => ['176.58.34.241'],
  )
  assert.equal(ok.ok, true)

  const blocked = await validateZaycevHtmlTarget(
    'https://evil.example/x',
    async () => ['1.2.3.4'],
  )
  assert.equal(blocked.ok, false)

  const privateIp = await validateZaycevHtmlTarget(
    'https://zaycev.net/',
    async () => ['127.0.0.1'],
  )
  assert.equal(privateIp.ok, false)
})

test('handleZaycevDevHtmlFetch is disabled in production', async () => {
  const res = {
    headersSent: false,
    statusCode: 0,
    body: '',
    writeHead(code: number) {
      this.statusCode = code
    },
    end(payload?: string | Buffer) {
      this.body = String(payload ?? '')
    },
  } as unknown as ServerResponse & { statusCode: number; body: string }

  await handleZaycevDevHtmlFetch(
    { method: 'GET', url: '/api/dev/zaycev-html?url=https://zaycev.net/' } as IncomingMessage,
    res,
    { nodeEnv: 'production' },
  )
  assert.equal(res.statusCode, 404)
  assert.match(res.body, /NOT_FOUND/)
})

test('handleZaycevDevHtmlFetch returns upstream HTML in development', async () => {
  const res = {
    headersSent: false,
    statusCode: 0,
    body: '',
    writeHead(code: number) {
      this.statusCode = code
    },
    end(payload?: string | Buffer) {
      this.body = String(payload ?? '')
    },
  } as unknown as ServerResponse & { statusCode: number; body: string }

  await handleZaycevDevHtmlFetch(
    {
      method: 'GET',
      url: '/api/dev/zaycev-html?url=' + encodeURIComponent('https://zaycev.net/search?q=1'),
      socket: { remoteAddress: '127.0.0.1' },
    } as IncomingMessage,
    res,
    {
      nodeEnv: 'development',
      resolveHost: async () => ['176.58.34.241'],
      upstream: async () =>
        new Response('<a data-qa="track-link">ok</a>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    },
  )
  assert.equal(res.statusCode, 200)
  assert.match(res.body, /track-link/)
})

test('handleZaycevDevHtmlFetch rejects a non-loopback peer', async () => {
  const res = {
    headersSent: false,
    statusCode: 0,
    body: '',
    writeHead(code: number) {
      this.statusCode = code
    },
    end(payload?: string | Buffer) {
      this.body = String(payload ?? '')
    },
  } as unknown as ServerResponse & { statusCode: number; body: string }

  await handleZaycevDevHtmlFetch(
    {
      method: 'GET',
      url: '/api/dev/zaycev-html?url=https://zaycev.net/',
      socket: { remoteAddress: '203.0.113.10' },
    } as IncomingMessage,
    res,
    { nodeEnv: 'development' },
  )
  assert.equal(res.statusCode, 403)
  assert.match(res.body, /LOOPBACK_ONLY/)
})

function mockResponse() {
  return {
    headersSent: false,
    statusCode: 0,
    body: '',
    writeHead(code: number) {
      this.statusCode = code
    },
    end(payload?: string | Buffer) {
      this.body = String(payload ?? '')
    },
  } as unknown as ServerResponse & { statusCode: number; body: string }
}

test('handleZaycevDevHtmlFetch rejects a redirect off zaycev and a private hop', async () => {
  const foreign = mockResponse()
  await handleZaycevDevHtmlFetch(
    {
      method: 'GET',
      url: '/api/dev/zaycev-html?url=' + encodeURIComponent('https://zaycev.net/start'),
      socket: { remoteAddress: '127.0.0.1' },
    } as IncomingMessage,
    foreign,
    {
      nodeEnv: 'development',
      resolveHost: async () => ['176.58.34.241'],
      upstream: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/x' },
        }),
    },
  )
  assert.equal(foreign.statusCode, 400)
  assert.match(foreign.body, /HOST_FORBIDDEN/)

  const privateHop = mockResponse()
  await handleZaycevDevHtmlFetch(
    {
      method: 'GET',
      url: '/api/dev/zaycev-html?url=' + encodeURIComponent('https://zaycev.net/start'),
      socket: { remoteAddress: '127.0.0.1' },
    } as IncomingMessage,
    privateHop,
    {
      nodeEnv: 'development',
      resolveHost: async (host: string) =>
        host === 'files.zaycev.net' ? ['10.1.1.1'] : ['176.58.34.241'],
      upstream: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://files.zaycev.net/a' },
        }),
    },
  )
  assert.equal(privateHop.statusCode, 400)
  assert.match(privateHop.body, /ADDRESS_FORBIDDEN/)
})

test('handleZaycevDevHtmlFetch rejects an unexpected final URL', async () => {
  const res = mockResponse()
  const landed = new Response('<html>ok</html>', { status: 200 })
  Object.defineProperty(landed, 'url', { value: 'https://evil.example/landed' })
  await handleZaycevDevHtmlFetch(
    {
      method: 'GET',
      url: '/api/dev/zaycev-html?url=' + encodeURIComponent('https://zaycev.net/page'),
      socket: { remoteAddress: '127.0.0.1' },
    } as IncomingMessage,
    res,
    {
      nodeEnv: 'development',
      resolveHost: async () => ['176.58.34.241'],
      upstream: async () => landed,
    },
  )
  assert.equal(res.statusCode, 400)
  assert.match(res.body, /HOST_FORBIDDEN/)
})

test('handleZaycevDevHtmlFetch stops when the body exceeds the limit', async () => {
  const res = mockResponse()
  let pulled = 0
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1
      controller.enqueue(new TextEncoder().encode('0123456789'))
      if (pulled >= 4) {
        controller.close()
      }
    },
  })
  await handleZaycevDevHtmlFetch(
    {
      method: 'GET',
      url: '/api/dev/zaycev-html?url=' + encodeURIComponent('https://zaycev.net/page'),
      socket: { remoteAddress: '127.0.0.1' },
    } as IncomingMessage,
    res,
    {
      nodeEnv: 'development',
      maxBytes: 25,
      resolveHost: async () => ['176.58.34.241'],
      upstream: async () =>
        new Response(stream, { status: 200, headers: { 'content-type': 'text/html' } }),
    },
  )
  assert.equal(res.statusCode, 502)
  assert.match(res.body, /UPSTREAM_TOO_LARGE/)
  assert.equal(res.body.includes('0123456789'), false)
})

test('handleZaycevDevHtmlFetch aborts a slow upstream', async () => {
  const res = mockResponse()
  await handleZaycevDevHtmlFetch(
    {
      method: 'GET',
      url: '/api/dev/zaycev-html?url=' + encodeURIComponent('https://zaycev.net/page'),
      socket: { remoteAddress: '127.0.0.1' },
    } as IncomingMessage,
    res,
    {
      nodeEnv: 'development',
      timeoutMs: 30,
      resolveHost: async () => ['176.58.34.241'],
      upstream: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('timeout')
            error.name = 'TimeoutError'
            reject(error)
          })
        }),
    },
  )
  assert.equal(res.statusCode, 504)
  assert.match(res.body, /UPSTREAM_TIMEOUT/)
})

test('handleZaycevDevHtmlFetch uses one deadline for the whole redirect chain', async () => {
  const res = mockResponse()
  let hops = 0
  await handleZaycevDevHtmlFetch(
    {
      method: 'GET',
      url: '/api/dev/zaycev-html?url=' + encodeURIComponent('https://zaycev.net/start'),
      socket: { remoteAddress: '127.0.0.1' },
    } as IncomingMessage,
    res,
    {
      nodeEnv: 'development',
      timeoutMs: 90,
      resolveHost: async () => ['176.58.34.241'],
      upstream: (_url, init) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            hops += 1
            if (hops === 1) {
              resolve(
                new Response(null, {
                  status: 302,
                  headers: { location: 'https://zaycev.net/next' },
                }),
              )
              return
            }
            resolve(new Response('<html>late</html>', { status: 200 }))
          }, 60)
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            const error = new Error('timeout')
            error.name = 'TimeoutError'
            reject(error)
          })
        }),
    },
  )
  assert.equal(res.statusCode, 504)
  assert.match(res.body, /UPSTREAM_TIMEOUT/)
  assert.equal(hops, 1)
})
