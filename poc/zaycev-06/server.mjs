import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { authorizeDevRequest } from './guard.mjs'
import { ZaycevBrowser } from './bot.mjs'

const ROOT = dirname(fileURLToPath(import.meta.url))
const TOKEN_PATH = join(ROOT, '.dev-token')
const UI_PATH = join(ROOT, 'ui.html')

function loadToken() {
  if (process.env.ZAYCEV_BOT_TOKEN) return process.env.ZAYCEV_BOT_TOKEN
  if (existsSync(TOKEN_PATH)) return readFileSync(TOKEN_PATH, 'utf8').trim()
  const token = randomBytes(24).toString('hex')
  writeFileSync(TOKEN_PATH, token, { encoding: 'utf8' })
  return token
}

function send(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function createBotServer(bot = new ZaycevBrowser()) {
  const token = loadToken()
  const server = createServer(async (req, res) => {
    const remote = req.socket.remoteAddress ?? ''
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/') {
      const auth = authorizeDevRequest({
        nodeEnv: process.env.NODE_ENV,
        remoteAddress: remote,
        authorization: `Bearer ${token}`,
        token,
      })
      if (!auth.ok && auth.error !== 'UNAUTHORIZED') {
        send(res, auth.status, auth)
        return
      }
      const html = readFileSync(UI_PATH, 'utf8').replace('__TOKEN__', token)
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(html)
      return
    }
    const auth = authorizeDevRequest({
      nodeEnv: process.env.NODE_ENV,
      remoteAddress: remote,
      authorization: req.headers.authorization,
      token,
    })
    if (!auth.ok) {
      send(res, auth.status, auth)
      return
    }
    try {
      if (req.method === 'GET' && url.pathname === '/api/state') {
        send(res, 200, await bot.readState())
        return
      }
      if (req.method === 'POST' && url.pathname === '/api/command') {
        const body = await readJson(req)
        const result = await dispatch(bot, body)
        send(res, result.ok === false ? 422 : 200, result)
        return
      }
      send(res, 404, { ok: false, error: 'NOT_FOUND' })
    } catch (error) {
      send(res, 500, {
        ok: false,
        error: 'COMMAND_FAILED',
        message: error instanceof Error ? error.message : 'unknown',
      })
    }
  })
  return { server, token, bot }
}

async function dispatch(bot, body) {
  switch (body.op) {
    case 'start':
      return { ok: true, ...(await bot.start()) }
    case 'search':
      return bot.search(String(body.query ?? ''))
    case 'open':
      return bot.openTrack(body.hit)
    case 'play':
      return bot.playHit(body.hit)
    case 'pause':
      return bot.pause()
    case 'next':
      return bot.next()
    case 'previous':
      return bot.previous()
    case 'seek':
      return bot.seek(Number(body.ratio ?? 0.4))
    case 'state':
      return { ok: true, ...(await bot.readState()) }
    default:
      return { ok: false, error: 'UNKNOWN_OP' }
  }
}

const isDirect = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isDirect) {
  const port = Number(process.env.ZAYCEV_BOT_PORT ?? 8796)
  const { server, token } = createBotServer()
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write(`zaycev-06 http://127.0.0.1:${port}/ token=${token}\n`)
  })
}
