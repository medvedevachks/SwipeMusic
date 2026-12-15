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

const POC_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../poc/zaycev-05')

export const AUDIO_BRIDGE_HTTP_PREFIX = '/api/dev/audio-bridge'
export const AUDIO_BRIDGE_WS_PATH = '/api/dev/audio-bridge/ws'

type BridgeRole = 'publisher' | 'viewer'

type BridgeClient = {
  socket: WebSocket
  role: BridgeRole
  userId: string | null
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

function isFeatureEnabled(config: AppConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.SWIPE_DEV_AUDIO_BRIDGE === '1') {
    return true
  }
  return config.nodeEnv !== 'production'
}

function publisherToken(env: NodeJS.ProcessEnv = process.env): string {
  return env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN?.trim() || 'dev-audio-bridge-local'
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

function authorizeUpgrade(
  req: IncomingMessage,
  context: AudioBridgeContext,
): { ok: true; userId: string | null; via: 'session' | 'token' } | { ok: false; status: number; error: string } {
  const expected = publisherToken()

  const auth = req.headers.authorization
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice('Bearer '.length).trim()
    if (token && token === expected) {
      return { ok: true, userId: null, via: 'token' }
    }
    return { ok: false, status: 401, error: 'INVALID_TOKEN' }
  }

  const protoToken = readBearerFromProtocols(req.headers['sec-websocket-protocol'])
  if (protoToken) {
    if (protoToken === expected) {
      return { ok: true, userId: null, via: 'token' }
    }
    return { ok: false, status: 401, error: 'INVALID_TOKEN' }
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const queryToken = url.searchParams.get('token')
  if (queryToken) {
    if (queryToken === expected) {
      return { ok: true, userId: null, via: 'token' }
    }
    return { ok: false, status: 401, error: 'INVALID_TOKEN' }
  }

  const session = peekSession(req, context)
  if (!session) {
    return { ok: false, status: 401, error: 'UNAUTHENTICATED' }
  }
  return { ok: true, userId: session.userId, via: 'session' }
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
): { hub: BridgeHub; wss: WebSocketServer } {
  const enabled = isFeatureEnabled(context.config)
  const hub = createHub(enabled)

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

    const auth = authorizeUpgrade(req, context)
    if (!auth.ok) {
      socket.write(`HTTP/1.1 ${auth.status} Unauthorized\r\nConnection: close\r\n\r\n`)
      socket.destroy()
      return
    }

    wss.handleUpgrade(req, socket as Duplex, head, (ws) => {
      wss.emit('connection', ws, req, auth)
    })
  })

  wss.on(
    'connection',
    (
      socket: WebSocket,
      _req: IncomingMessage,
      auth: { ok: true; userId: string | null; via: 'session' | 'token' },
    ) => {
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
          if (role === 'viewer' && hub.viewer && hub.viewer.socket !== socket) {
            try {
              hub.viewer.socket.close(4001, 'replaced')
            } catch {
              /* ignore */
            }
          }

          client = { socket, role, userId: auth.userId }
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
          if (msg.action === 'stop') {
            setAudio(hub, 'stopped')
          } else if (msg.action === 'play') {
            setAudio(hub, 'playing')
          } else {
            setAudio(hub, 'paused')
          }
          send(hub.publisher.socket, { type: 'control', action: msg.action })
          broadcastState(hub)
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

      socket.on('close', () => {
        if (client) {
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

  return { hub, wss }
}

export function handleAudioBridgeHttp(
  req: IncomingMessage,
  res: ServerResponse,
  context: AudioBridgeContext,
  hub: BridgeHub,
): boolean {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (!url.pathname.startsWith(AUDIO_BRIDGE_HTTP_PREFIX)) {
    return false
  }

  if (!isTrustedProxyPeer(req.socket?.remoteAddress)) {
    sendJson(res, 403, { error: 'LOOPBACK_ONLY' })
    return true
  }

  if (!hub.state.enabled) {
    sendJson(res, 404, { error: 'NOT_FOUND' })
    return true
  }

  const method = (req.method ?? 'GET').toUpperCase()
  const path = url.pathname

  if (method === 'GET' && path === `${AUDIO_BRIDGE_HTTP_PREFIX}/status`) {
    const session = peekSession(req, context)
    const auth = req.headers.authorization
    const tokenOk =
      typeof auth === 'string' &&
      auth.startsWith('Bearer ') &&
      auth.slice('Bearer '.length).trim() === publisherToken()
    if (!session && !tokenOk) {
      sendJson(res, 401, { error: 'UNAUTHENTICATED' })
      return true
    }
    sendJson(res, 200, { ok: true, state: hub.state })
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
