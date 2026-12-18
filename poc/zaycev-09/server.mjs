import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { authorizeDevRequest } from '../zaycev-06/guard.mjs'
import { createSessionManager } from './sessionManager.mjs'
import { captureTitleForSession } from './captureLaunch.mjs'

const ROOT = dirname(fileURLToPath(import.meta.url))
const CAPTURE_PATH = join(ROOT, '../zaycev-07/capture.html')
const TOKEN_PATH = join(ROOT, '../zaycev-07/.dev-token')
const PROFILES = join(ROOT, 'profiles')
const ARTIFACTS = join(ROOT, 'artifacts')

function readToken() {
  if (process.env.ZAYCEV_STAND_TOKEN) return process.env.ZAYCEV_STAND_TOKEN.trim()
  try {
    return readFileSync(TOKEN_PATH, 'utf8').trim()
  } catch {
    return ''
  }
}

function send(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(payload)
}

async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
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

function publicBody(body) {
  if (!body || typeof body !== 'object') return body
  const copy = { ...body }
  delete copy.publisherToken
  delete copy.captureTitle
  delete copy.userId
  delete copy.sessions
  return copy
}

export async function waitForPublisher(token, options = {}) {
  if (typeof token !== 'string' || token.length < 16) return null
  const fetchImpl = options.fetchImpl ?? fetch
  const authHttp = (options.authHttp ?? process.env.SWIPE_AUTH_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
  const deadline = Date.now() + (options.timeoutMs ?? 10_000)
  while (Date.now() < deadline) {
    try {
      const response = await fetchImpl(`${authHttp}/api/dev/audio-bridge/status`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (response.ok) {
        const body = await response.json()
        if (body?.state?.publisherConnected === true) return body.state
      }
    } catch {
      /* Мост ещё не отвечает. */
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return null
}

async function releaseHub(userId) {
  const bridgeToken = process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN?.trim() ?? ''
  if (bridgeToken.length < 16 || typeof userId !== 'string' || userId.length === 0) return
  const authHttp = (process.env.SWIPE_AUTH_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
  await fetch(`${authHttp}/api/dev/audio-bridge/release`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bridgeToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ userId }),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => undefined)
}

export function createZaycev09Server(options) {
  const token = options.token
  const port = options.port
  const secrets = new Map()
  const manager = options.manager ?? createSessionManager({
    maxSessions: options.maxSessions,
    idleMs: options.idleMs,
    maxRestarts: 2,
    createId: () => crypto.randomUUID(),
    captureTitle: captureTitleForSession,
    workerFactory: (session) => options.workerFactory(session, secrets),
    releaseUser: (userId) => options.releaseUser?.(userId) ?? releaseHub(userId),
  })

  const server = createServer(async (req, res) => {
    const remote = req.socket.remoteAddress ?? ''
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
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
      const sessionId = url.searchParams.get('session') ?? ''
      const secret = [...secrets.values()].find((item) => item.sessionId === sessionId) ?? null
      const authHttp = (process.env.SWIPE_AUTH_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
      const signal = authHttp.replace(/^http/, 'ws') + '/api/dev/audio-bridge/ws'
      const ice = await loadIce()
      const html = readFileSync(CAPTURE_PATH, 'utf8')
        .replaceAll('__SIGNAL_JSON__', JSON.stringify(signal))
        .replaceAll('__BRIDGE_TOKEN_JSON__', JSON.stringify(secret?.publisherToken ?? ''))
        .replaceAll('__ICE_JSON__', JSON.stringify(ice))
        .replaceAll('data-title=""', `data-title="${String(secret?.captureTitle ?? '').replace(/[^A-Za-z0-9-]/g, '')}"`)
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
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
    if (req.method !== 'POST' || url.pathname !== '/api/command') {
      send(res, 404, { ok: false, error: 'NOT_FOUND' })
      return
    }
    try {
      const body = await readJson(req)
      const userId = typeof body.userId === 'string' ? body.userId : ''
      if (!userId) {
        send(res, 400, { ok: false, error: 'USER_REQUIRED' })
        return
      }
      if (typeof body.publisherToken === 'string' && typeof body.captureTitle === 'string') {
        secrets.set(userId, {
          sessionId: null,
          publisherToken: body.publisherToken,
          captureTitle: body.captureTitle,
        })
      }
      if (body.op === 'stop') {
        send(res, 200, publicBody(await manager.stop(userId)))
        secrets.delete(userId)
        return
      }
      const opened = await manager.open(userId)
      const stored = secrets.get(userId)
      if (stored && opened.session?.id) stored.sessionId = opened.session.id
      if (!opened.ok) {
        send(res, opened.error === 'SESSION_LIMIT' ? 429 : 422, publicBody(opened))
        return
      }
      if (body.op === 'start' || body.op === 'state') {
        send(res, 200, publicBody({ ok: true, session: opened.session }))
        return
      }
      const result = await manager.command(userId, body.op, body)
      send(res, result?.ok === false ? 422 : 200, publicBody(result))
    } catch (error) {
      const message = (error instanceof Error ? error.message : 'unknown').split('\n')[0]
      send(res, 500, { ok: false, error: 'COMMAND_FAILED', message })
    }
  })

  const idleTimer = setInterval(() => {
    void manager.sweep()
  }, 30_000)
  idleTimer.unref?.()
  server.on('close', () => clearInterval(idleTimer))
  return { server, manager }
}

export async function chromeWorkerFactory(session, secrets) {
  const { ZaycevBrowser } = await import('../zaycev-06/bot.mjs')
  const secret = secrets?.get(session.userId)
  if (secret) secret.sessionId = session.id
  const profileDir = join(PROFILES, session.id)
  const bot = new ZaycevBrowser({
    profileDir,
    artifactDir: join(ARTIFACTS, session.id),
    captureTitle: secret?.captureTitle || session.captureTitle,
    homeUrl: process.env.ZAYCEV_09_HOME || undefined,
  })
  const port = Number(process.env.ZAYCEV_09_PORT ?? 8798)
  return {
    onCrash(handler) {
      bot.watchCrash(handler)
    },
    async listening() {
      const state = await bot.readState()
      return state?.playing === true && state.connected !== false
    },
    async start() {
      const started = await bot.start()
      const captured = await bot.autoCapture(`http://127.0.0.1:${port}/capture?session=${session.id}`)
      if (!captured.ok) throw new Error(captured.error || 'CAPTURE_UNCONFIRMED')
      const publisher = await waitForPublisher(secret?.publisherToken)
      if (!publisher?.publisherConnected) throw new Error('PUBLISHER_OFFLINE')
      return {
        started,
        capture: {
          audioTracks: captured.report?.audioTracks ?? 0,
          surface: captured.report?.surface ?? null,
          suppressLocalAudioPlayback: captured.report?.suppressLocalAudioPlayback ?? null,
          publisherConnected: true,
          packetsSent: captured.report?.packetsSent ?? null,
        },
      }
    },
    async command(op, payload) {
      if (op === 'play') return bot.playHit(payload?.hit)
      if (op === 'pause') return bot.pause()
      if (op === 'resume') return bot.resumeCurrent()
      if (op === 'next') return bot.next()
      if (op === 'previous') return bot.previous()
      if (op === 'search') return bot.search(String(payload?.query ?? ''))
      if (op === 'state') return { ok: true, ...(await bot.readState()) }
      return { ok: false, error: 'UNKNOWN_OP' }
    },
    async stop() {
      await bot.stop()
    },
  }
}

const isDirect = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isDirect) {
  const port = Number(process.env.ZAYCEV_09_PORT ?? 8798)
  const maxSessions = Number(process.env.ZAYCEV_MAX_SESSIONS ?? 3)
  const idleMs = Number(process.env.ZAYCEV_SESSION_IDLE_MS ?? 20 * 60 * 1000)
  mkdirSync(PROFILES, { recursive: true })
  const { server } = createZaycev09Server({
    token: readToken(),
    port,
    maxSessions,
    idleMs,
    workerFactory: chromeWorkerFactory,
  })
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write(`zaycev-09 http://127.0.0.1:${port}/ sessions=${maxSessions}\n`)
  })
}
