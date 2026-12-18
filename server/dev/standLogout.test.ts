import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { stopStandSession } from './standLogout.ts'

test('logout stop reaches only the stand and only that user', async () => {
  const hits: Array<{ authorization: string | undefined; body: string }> = []
  const stand = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    hits.push({
      authorization: req.headers.authorization,
      body: Buffer.concat(chunks).toString('utf8'),
    })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"ok":true,"stopped":true,"state":"stopped"}')
  })
  await new Promise<void>((resolve) => stand.listen(0, '127.0.0.1', () => resolve()))
  const address = stand.address()
  const port = typeof address === 'object' && address ? address.port : 0
  try {
    await stopStandSession('user-a', {
      ZAYCEV_STAND_TOKEN: 'stand-secret-for-test',
      ZAYCEV_STAND_URL: `http://127.0.0.1:${port}`,
    })
    await stopStandSession('user-a', {})
    assert.equal(hits.length, 1)
    assert.equal(hits[0]?.authorization, 'Bearer stand-secret-for-test')
    const body = JSON.parse(hits[0]?.body ?? '{}') as { op: string; userId: string }
    assert.equal(body.op, 'stop')
    assert.equal(body.userId, 'user-a')
  } finally {
    await new Promise<void>((resolve) => stand.close(() => resolve()))
  }
})
