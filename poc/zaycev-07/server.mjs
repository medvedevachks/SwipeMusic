import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { authorizeDevRequest } from '../zaycev-06/guard.mjs'
import { webrtcToneContract, zaycevCaptureVerdict } from './verdict.mjs'

const ROOT = dirname(fileURLToPath(import.meta.url))
const TOKEN_PATH = join(ROOT, '.dev-token')
const UI_PATH = join(ROOT, 'ui.html')
const CAPTURE_PATH = join(ROOT, 'capture.html')
export const STAND_HOST = '127.0.0.1'

function loadToken() {
  if (process.env.ZAYCEV_STAND_TOKEN) return process.env.ZAYCEV_STAND_TOKEN
  if (existsSync(TOKEN_PATH)) return readFileSync(TOKEN_PATH, 'utf8').trim()
  const token = randomBytes(24).toString('hex')
  writeFileSync(TOKEN_PATH, token, { encoding: 'utf8' })
  return token
}

function embedJs(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c')
}

async function loadIce() {
  const fallback = { policy: 'all', iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
  const bridgeToken = process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN?.trim() ?? ''
  if (bridgeToken.length < 16) return fallback
  const authHttp = (process.env.SWIPE_AUTH_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
  try {
    const response = await fetch(`${authHttp}/api/dev/audio-bridge/ice`, {
      headers: { Authorization: `Bearer ${bridgeToken}` },
    })
    if (!response.ok) return fallback
    const body = await response.json()
    if (!Array.isArray(body.iceServers) || body.iceServers.length === 0) return fallback
    return { policy: body.policy === 'relay' ? 'relay' : 'all', iceServers: body.iceServers }
  } catch {
    return fallback
  }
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

export function createStandServer(bot) {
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
      const html = readFileSync(UI_PATH, 'utf8').replaceAll('__TOKEN__', token)
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(html)
      return
    }
    if (req.method === 'GET' && url.pathname === '/capture') {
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
      const authHttp = (process.env.SWIPE_AUTH_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
      const signal = authHttp.replace(/^http/, 'ws') + '/api/dev/audio-bridge/ws'
      const bridgeToken = process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN?.trim() ?? ''
      const ice = await loadIce()
      const html = readFileSync(CAPTURE_PATH, 'utf8')
        .replaceAll('__SIGNAL_JSON__', embedJs(signal))
        .replaceAll('__BRIDGE_TOKEN_JSON__', embedJs(bridgeToken))
        .replaceAll('__ICE_JSON__', embedJs(ice))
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
        const result = await dispatch(bot, body, capturePageForStand())
        send(res, result.ok === false ? 422 : 200, result)
        return
      }
      send(res, 404, { ok: false, error: 'NOT_FOUND' })
    } catch (error) {
      const message = (error instanceof Error ? error.message : 'unknown').split('\n')[0]
      process.stderr.write(`zaycev COMMAND_FAILED: ${message}\n`)
      send(res, 500, {
        ok: false,
        error: 'COMMAND_FAILED',
        message,
      })
    }
  })
  return { server, token, bot }
}

function capturePageForStand() {
  const port = Number(process.env.ZAYCEV_STAND_PORT ?? 8797)
  return `http://127.0.0.1:${port}/capture`
}

async function dispatch(bot, body, captureUrl) {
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
    case 'resume':
      return bot.resumeCurrent()
    case 'next':
      return bot.next()
    case 'previous':
      return bot.previous()
    case 'open-capture':
      return bot.openCapture(captureUrl)
    case 'seek':
      return bot.seek(Number(body.ratio ?? 0.45))
    case 'state':
      return { ok: true, ...(await bot.readState()) }
    case 'capture': {
      const dom = await bot.probeCapture()
      const verdict = zaycevCaptureVerdict(dom)
      return { ok: true, dom, verdict, connectedToZaycev: false }
    }
    case 'webrtc': {
      const dom = await bot.probeCapture()
      return webrtcToneContract(zaycevCaptureVerdict(dom))
    }
    default:
      return { ok: false, error: 'UNKNOWN_OP' }
  }
}

const isDirect = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isDirect) {
  const { ZaycevBrowser } = await import('../zaycev-06/bot.mjs')
  const port = Number(process.env.ZAYCEV_STAND_PORT ?? 8797)
  mkdirSync(join(ROOT, 'artifacts'), { recursive: true })
  const { server } = createStandServer(
    new ZaycevBrowser({ artifactDir: join(ROOT, 'artifacts') }),
  )
  server.listen(port, STAND_HOST, () => {
    process.stdout.write(`zaycev-07 http://${STAND_HOST}:${port}/\n`)
  })
}
