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
