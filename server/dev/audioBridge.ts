import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer, type WebSocket } from 'ws'
import type { DatabaseSync } from 'node:sqlite'
import type { AppConfig } from '../config/env.ts'
import { isTrustedProxyPeer } from '../http/clientIp.ts'
import { peekSession, sendJson } from '../http/currentUser.ts'
import { currentLanTurn, iceConfigFromTurn } from './lanTurn.ts'
import { decideViewerHello } from '../../src/services/zaycevPlayback/viewerClaim.ts'
import { createBridgeDirectory, type BridgeDirectory } from './bridgeDirectory.ts'

const POC_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../poc/zaycev-05')

export const AUDIO_BRIDGE_HTTP_PREFIX = '/api/dev/audio-bridge'
export const AUDIO_BRIDGE_WS_PATH = '/api/dev/audio-bridge/ws'

type BridgeRole = 'publisher' | 'viewer'

type BridgeClient = {
  socket: WebSocket
  role: BridgeRole
  userId: string | null
  viewerId: string | null
  alive: boolean
}

type ControlAction = 'play' | 'pause' | 'stop'

export type AudioBridgeState = {
  enabled: boolean
  publisherConnected: boolean
  viewerConnected: boolean
  audio: 'idle' | 'playing' | 'paused' | 'stopped'
  lastError: string | null
  updatedAt: string
}

type BridgeHub = {
  state: AudioBridgeState
  publisher: BridgeClient | null
  viewer: BridgeClient | null
}

export type AudioBridgeContext = {
  db: DatabaseSync
  config: AppConfig
}

export const AUDIO_BRIDGE_MIN_SECRET = 16

export function audioBridgeSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN?.trim() ?? ''
  if (value.length < AUDIO_BRIDGE_MIN_SECRET) {
    return null
  }
  return value
}

/** Production never enables the bridge, including when a flag or secret is set. */
export function isAudioBridgeEnabled(
  nodeEnv: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (nodeEnv === 'production') {
    return false
  }
  return audioBridgeSecret(env) !== null
}

function isFeatureEnabled(config: AppConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  return isAudioBridgeEnabled(config.nodeEnv, env)
}

function isPrivateLanIpv4(host: string): boolean {
  const parts = host.split('.').map((item) => Number(item))
  if (parts.length !== 4 || parts.some((item) => !Number.isInteger(item) || item < 0 || item > 255)) {
    return false
  }
  const [a, b] = parts
  if (a === 10) return true
  if (a === 192 && b === 168) return true
  return a === 172 && b >= 16 && b <= 31
}

export function bridgeOriginAllowed(
  origin: string | string[] | undefined,
  allowed: readonly string[],
  nodeEnv: string,
): boolean {
  const value = Array.isArray(origin) ? origin[0] : origin
  if (!value) {
    return false
  }
  const trimmed = value.trim()
  if (allowed.includes(trimmed)) {
    return true
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return false
  }
  if (url.origin !== trimmed) {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false
  }
  const host = url.hostname.toLowerCase()
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
    return true
  }
  return (
    nodeEnv !== 'production' &&
    url.protocol === 'https:' &&
    url.port === '5173' &&
    isPrivateLanIpv4(host)
  )
}

function nowIso(): string {
  return new Date().toISOString()
}

function createHub(enabled: boolean): BridgeHub {
  return {
    state: {
      enabled,
      publisherConnected: false,
      viewerConnected: false,
      audio: 'idle',
      lastError: null,
      updatedAt: nowIso(),
    },
    publisher: null,
    viewer: null,
  }
}

function setAudio(hub: BridgeHub, audio: AudioBridgeState['audio']): void {
  hub.state.audio = audio
  hub.state.updatedAt = nowIso()
  hub.state.lastError = null
}

function setError(hub: BridgeHub, message: string): void {
  hub.state.lastError = message
  hub.state.updatedAt = nowIso()
}

function send(socket: WebSocket, payload: unknown): void {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(payload))
  }
}

function broadcastState(hub: BridgeHub): void {
  const payload = { type: 'state', state: hub.state }
  if (hub.publisher) {
    send(hub.publisher.socket, payload)
  }
  if (hub.viewer) {
    send(hub.viewer.socket, payload)
  }
}

function peerOf(hub: BridgeHub, role: BridgeRole): BridgeClient | null {
  return role === 'publisher' ? hub.viewer : hub.publisher
}

function detach(hub: BridgeHub, client: BridgeClient): void {
  if (client.role === 'publisher' && hub.publisher?.socket === client.socket) {
    hub.publisher = null
    hub.state.publisherConnected = false
    if (hub.state.audio === 'playing' || hub.state.audio === 'paused') {
      setAudio(hub, 'stopped')
    }
  }
  if (client.role === 'viewer' && hub.viewer?.socket === client.socket) {
    hub.viewer = null
    hub.state.viewerConnected = false
  }
  hub.state.updatedAt = nowIso()
  broadcastState(hub)
}

function readBearerFromProtocols(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header.join(',') : header
  if (!raw) {
    return null
  }
  for (const part of raw.split(',')) {
    const value = part.trim()
    if (value.startsWith('bearer.')) {
      return decodeURIComponent(value.slice('bearer.'.length))
    }
  }
  return null
}

type BridgeAuth =
  | { ok: true; userId: string | null; via: 'session' | 'token'; hub: BridgeHub }
  | { ok: false; status: number; error: string }

const logoutHooks = new Set<(userId: string) => void>()

export function onZaycevUserLogout(userId: string): void {
  for (const hook of logoutHooks) hook(userId)
}

export function addZaycevLogoutHook(hook: (userId: string) => void): () => void {
  logoutHooks.add(hook)
  return () => logoutHooks.delete(hook)
}

function tokenHub(directory: BridgeDirectory, token: string, expected: string): BridgeHub | null {
  const owned = directory.hubForToken(token)
  if (owned) return owned.hub as BridgeHub
  if (token === expected) return directory.legacy as BridgeHub
  return null
}

function authorizeUpgrade(
  req: IncomingMessage,
  context: AudioBridgeContext,
  directory: BridgeDirectory,
): BridgeAuth {
  const expected = audioBridgeSecret()
  if (!expected) {
    return { ok: false, status: 404, error: 'NOT_FOUND' }
  }

  const header = req.headers.authorization
  const headerToken =
    typeof header === 'string' && header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : ''
  const token = headerToken || readBearerFromProtocols(req.headers['sec-websocket-protocol']) || ''
  if (token) {
    const hub = tokenHub(directory, token, expected)
    if (!hub) return { ok: false, status: 401, error: 'INVALID_TOKEN' }
    const owned = directory.hubForToken(token)
    return { ok: true, userId: owned?.userId ?? null, via: 'token', hub }
  }

  const session = peekSession(req, context)
  if (!session) {
    return { ok: false, status: 401, error: 'UNAUTHENTICATED' }
  }
  const owned = directory.hubForUser(session.userId)
  if (owned) return { ok: true, userId: session.userId, via: 'session', hub: owned.hub as BridgeHub }
  if (directory.sessionCount() === 0) {
    return { ok: true, userId: session.userId, via: 'session', hub: directory.legacy as BridgeHub }
  }
  return { ok: false, status: 403, error: 'NO_SESSION' }
}

function parseJsonMessage(raw: WebSocket.RawData): Record<string, unknown> | null {
  try {
    const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function isControlAction(value: unknown): value is ControlAction {
  return value === 'play' || value === 'pause' || value === 'stop'
}

export function attachAudioBridge(
  server: Server,
  context: AudioBridgeContext,
): { hub: BridgeHub; directory: BridgeDirectory; wss: WebSocketServer } {
  const enabled = isFeatureEnabled(context.config)
  const hub = createHub(enabled)
  const directory = createBridgeDirectory(() => createHub(enabled), hub)
  const closeUser = (userId: string) => directory.close(userId)
  logoutHooks.add(closeUser)
  server.on('close', () => logoutHooks.delete(closeUser))

  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols(protocols) {
      for (const protocol of protocols) {
        if (protocol.startsWith('bearer.')) {
          return protocol
        }
      }
      return false
    },
  })

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== AUDIO_BRIDGE_WS_PATH) {
      return
    }

    if (!isTrustedProxyPeer(req.socket?.remoteAddress)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }

    if (!hub.state.enabled) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }

    if (!bridgeOriginAllowed(req.headers.origin, context.config.allowedOrigins, context.config.nodeEnv)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }

    const auth = authorizeUpgrade(req, context, directory)
    if (!auth.ok) {
      socket.write(`HTTP/1.1 ${auth.status} Unauthorized\r\nConnection: close\r\n\r\n`)
      socket.destroy()
      return
    }

    wss.handleUpgrade(req, socket as Duplex, head, (ws) => {
      wss.emit('connection', ws, req, auth)
    })
  })

  const viewerBeat = setInterval(() => {
    for (const currentHub of directory.allHubs()) {
      const viewer = currentHub.viewer
      if (!viewer) continue
      if (viewer.alive === false) {
        viewer.socket.terminate()
        continue
      }
      viewer.alive = false
      try {
        viewer.socket.ping()
      } catch {
        viewer.socket.terminate()
      }
    }
  }, 15_000)
  viewerBeat.unref?.()
  server.on('close', () => clearInterval(viewerBeat))

  wss.on(
    'connection',
    (
      socket: WebSocket,
      _req: IncomingMessage,
      auth: { ok: true; userId: string | null; via: 'session' | 'token'; hub: BridgeHub },
    ) => {
      const hub = auth.hub
      let client: BridgeClient | null = null

      send(socket, { type: 'hello-ack', state: hub.state })

      socket.on('message', (raw) => {
        const msg = parseJsonMessage(raw)
        if (!msg) {
          send(socket, { type: 'error', error: 'BAD_JSON' })
          return
        }

        const type = msg.type
        if (type === 'hello') {
          const role = msg.role
          if (role !== 'publisher' && role !== 'viewer') {
            send(socket, { type: 'error', error: 'BAD_ROLE' })
            return
          }
          if (role === 'publisher' && auth.via !== 'token') {
            send(socket, { type: 'error', error: 'PUBLISHER_TOKEN_REQUIRED' })
            socket.close(4003, 'publisher token required')
            return
          }
          if (role === 'viewer' && auth.via !== 'session') {
            send(socket, { type: 'error', error: 'VIEWER_SESSION_REQUIRED' })
            socket.close(4003, 'viewer session required')
            return
          }

          if (role === 'publisher' && hub.publisher && hub.publisher.socket !== socket) {
            try {
              hub.publisher.socket.close(4001, 'replaced')
            } catch {
              /* ignore */
            }
          }
          const viewerId =
            role === 'viewer' &&
            typeof msg.viewerId === 'string' &&
            /^[A-Za-z0-9-]{8,80}$/.test(msg.viewerId)
              ? msg.viewerId
              : null
          if (role === 'viewer' && hub.viewer && hub.viewer.socket !== socket) {
            const decision = decideViewerHello({
              current: {
                id: hub.viewer.viewerId,
                open: hub.viewer.socket.readyState === hub.viewer.socket.OPEN,
              },
              nextId: viewerId,
            })
            if (decision === 'occupied') {
              send(socket, { type: 'error', error: 'VIEWER_OCCUPIED' })
              socket.close(4003, 'viewer occupied')
              return
            }
            const previous = hub.viewer
            hub.viewer = null
            hub.state.viewerConnected = false
            if (previous.socket.readyState === previous.socket.OPEN) {
              previous.socket.close(4001, 'replaced')
            }
          }

          client = { socket, role, userId: auth.userId, viewerId, alive: true }
          if (role === 'publisher') {
            hub.publisher = client
            hub.state.publisherConnected = true
          } else {
            hub.viewer = client
            hub.state.viewerConnected = true
          }
          hub.state.updatedAt = nowIso()
          send(socket, { type: 'registered', role, state: hub.state })
          broadcastState(hub)

          if (role === 'viewer' && hub.publisher) {
            send(hub.publisher.socket, { type: 'viewer-ready' })
          }
          if (role === 'publisher' && hub.viewer) {
            send(socket, { type: 'viewer-ready' })
          }
          return
        }

        if (!client) {
          send(socket, { type: 'error', error: 'NOT_REGISTERED' })
          return
        }
        client.alive = true

        if (type === 'bye') {
          detach(hub, client)
          socket.close()
          return
        }

        if (type === 'offer' || type === 'answer' || type === 'ice') {
          const peer = peerOf(hub, client.role)
          if (!peer) {
            send(socket, { type: 'error', error: 'PEER_MISSING' })
            return
          }
          send(peer.socket, msg)
          return
        }

        if (type === 'control') {
          if (client.role !== 'viewer') {
            send(socket, { type: 'error', error: 'CONTROL_VIEWER_ONLY' })
            return
          }
          if (!isControlAction(msg.action)) {
            send(socket, { type: 'error', error: 'BAD_ACTION' })
            return
          }
          if (!hub.publisher) {
            setError(hub, 'Publisher offline')
            broadcastState(hub)
            return
          }
          send(hub.publisher.socket, { type: 'control', action: msg.action })
          return
        }

        if (type === 'audio-state') {
          if (client.role !== 'publisher') {
            send(socket, { type: 'error', error: 'AUDIO_STATE_PUBLISHER_ONLY' })
            return
          }
          const audio = msg.audio
          if (audio === 'idle' || audio === 'playing' || audio === 'paused' || audio === 'stopped') {
            setAudio(hub, audio)
            broadcastState(hub)
          }
          return
        }

        if (type === 'publisher-error') {
          if (client.role !== 'publisher') {
            return
          }
          const message = typeof msg.message === 'string' ? msg.message : 'publisher error'
          setError(hub, message)
          broadcastState(hub)
          return
        }

        send(socket, { type: 'error', error: 'UNKNOWN_TYPE' })
      })

      socket.on('pong', () => {
        if (client) {
          client.alive = true
        }
      })

      socket.on('close', () => {
        if (client && (hub.viewer === client || hub.publisher === client)) {
          detach(hub, client)
        }
      })

      socket.on('error', () => {
        if (client) {
          detach(hub, client)
        }
      })
    },
  )

  return { hub, directory, wss }
}

function hubForHttp(
  req: IncomingMessage,
  context: AudioBridgeContext,
  directory: BridgeDirectory,
): BridgeHub | null {
  const secret = audioBridgeSecret()
  const header = req.headers.authorization
  const bearer =
    typeof header === 'string' && header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : ''
  if (bearer) {
    return secret ? tokenHub(directory, bearer, secret) : null
  }
  const session = peekSession(req, context)
  if (!session) return null
  const owned = directory.hubForUser(session.userId)
  if (owned) return owned.hub as BridgeHub
  if (directory.sessionCount() === 0) return directory.legacy as BridgeHub
  return null
}

export async function handleAudioBridgeHttp(
  req: IncomingMessage,
  res: ServerResponse,
  context: AudioBridgeContext,
  directory: BridgeDirectory,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (!url.pathname.startsWith(AUDIO_BRIDGE_HTTP_PREFIX)) {
    return false
  }

  if (!isTrustedProxyPeer(req.socket?.remoteAddress)) {
    sendJson(res, 403, { error: 'LOOPBACK_ONLY' })
    return true
  }

  if (!directory.legacy.state.enabled) {
    sendJson(res, 404, { error: 'NOT_FOUND' })
    return true
  }

  const method = (req.method ?? 'GET').toUpperCase()
  const path = url.pathname

  if (method === 'POST' && path === `${AUDIO_BRIDGE_HTTP_PREFIX}/release`) {
    const secret = audioBridgeSecret()
    const authHeader = req.headers.authorization
    const presented =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : ''
    if (!secret || presented !== secret) {
      sendJson(res, 401, { error: 'UNAUTHENTICATED' })
      return true
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    let userId = ''
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { userId?: unknown }
      if (typeof parsed.userId === 'string') userId = parsed.userId
    } catch {
      userId = ''
    }
    if (!userId || userId.length > 80) {
      sendJson(res, 400, { error: 'USER_REQUIRED' })
      return true
    }
    directory.close(userId)
    sendJson(res, 200, { ok: true })
    return true
  }

  if (method === 'GET' && path === `${AUDIO_BRIDGE_HTTP_PREFIX}/status`) {
    const session = peekSession(req, context)
    const auth = req.headers.authorization
    const secret = audioBridgeSecret()
    const presented =
      typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length).trim() : ''
    const tokenOk = secret !== null && presented === secret
    if (!session && !tokenOk && !directory.hubForToken(presented)) {
      sendJson(res, 401, { error: 'UNAUTHENTICATED' })
      return true
    }
    const hub = hubForHttp(req, context, directory)
    if (!hub) {
      sendJson(res, 404, { error: 'NO_SESSION' })
      return true
    }
    sendJson(res, 200, { ok: true, state: hub.state })
    return true
  }

  if (method === 'GET' && path === `${AUDIO_BRIDGE_HTTP_PREFIX}/ice`) {
    const session = peekSession(req, context)
    const auth = req.headers.authorization
    const secret = audioBridgeSecret()
    const tokenOk =
      secret !== null &&
      typeof auth === 'string' &&
      auth.startsWith('Bearer ') &&
      auth.slice('Bearer '.length).trim() === secret
    if (!session && !tokenOk) {
      sendJson(res, 401, { error: 'UNAUTHENTICATED' })
      return true
    }
    sendJson(res, 200, { ok: true, ...iceConfigFromTurn(currentLanTurn()) })
    return true
  }

  if (method === 'GET' && path === `${AUDIO_BRIDGE_HTTP_PREFIX}/viewer`) {
    const session = peekSession(req, context)
    if (!session) {
      sendJson(res, 401, { error: 'UNAUTHENTICATED' })
      return true
    }
    try {
      const html = readFileSync(join(POC_ROOT, 'viewer-smoke.html'), 'utf8')
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(html)
    } catch {
      sendJson(res, 500, { error: 'VIEWER_HTML_MISSING' })
    }
    return true
  }

  sendJson(res, 404, { error: 'NOT_FOUND' })
  return true
}
