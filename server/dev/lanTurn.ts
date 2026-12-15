import { createHash, createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createSocket, type Socket } from 'node:dgram'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'

const MAGIC = 0x2112a442
const FINGERPRINT_XOR = 0x5354554e
const BINDING = 0x0001
const ALLOCATE = 0x0003
const REFRESH = 0x0004
const CREATE_PERMISSION = 0x0008
const CHANNEL_BIND = 0x0009
const SEND_INDICATION = 0x0016
const DATA_INDICATION = 0x0017

const ATTR_USERNAME = 0x0006
const ATTR_INTEGRITY = 0x0008
const ATTR_ERROR = 0x0009
const ATTR_UNKNOWN = 0x000a
const ATTR_CHANNEL = 0x000c
const ATTR_LIFETIME = 0x000d
const ATTR_PEER = 0x0012
const ATTR_DATA = 0x0013
const ATTR_REALM = 0x0014
const ATTR_NONCE = 0x0015
const ATTR_RELAY = 0x0016
const ATTR_FAMILY = 0x0017
const ATTR_TRANSPORT = 0x0019
const ATTR_DONT_FRAGMENT = 0x001a
const ATTR_MAPPED = 0x0020
const ATTR_FINGERPRINT = 0x8028

const KNOWN = new Set([
  ATTR_USERNAME,
  ATTR_INTEGRITY,
  ATTR_ERROR,
  ATTR_UNKNOWN,
  ATTR_CHANNEL,
  ATTR_LIFETIME,
  ATTR_PEER,
  ATTR_DATA,
  ATTR_REALM,
  ATTR_NONCE,
  ATTR_RELAY,
  ATTR_FAMILY,
  ATTR_TRANSPORT,
  ATTR_DONT_FRAGMENT,
  ATTR_MAPPED,
  ATTR_FINGERPRINT,
])

export const LAN_TURN_REALM = 'swipe-dev'
export const LAN_TURN_USERNAME = 'zaycev'
const LIFETIME_SEC = 600

export type LanTurnInfo = {
  host: string
  port: number
  username: string
  credential: string
}

export type IceRouteConfig = {
  policy: 'relay' | 'all'
  iceServers: Array<{ urls: string; username?: string; credential?: string }>
}

type Attr = { type: number; value: Buffer }
type Peer = { address: string; port: number }
type Allocation = {
  client: Peer
  relay: Socket
  relayPort: number
  permissions: Set<string>
  channels: Map<number, Peer>
  byPeer: Map<string, number>
  expires: number
}

export function lanTurnPassword(secret: string): string {
  return createHash('sha256').update(`swipe-dev-turn:${secret}`).digest('hex').slice(0, 32)
}

export function lanTurnHostFromOrigin(origin: string): string | null {
  let url: URL
  try {
    url = new URL(origin.trim())
  } catch {
    return null
  }
  const host = url.hostname
  if (!isWifiLan(host)) return null
  return host
}

function isWifiLan(host: string): boolean {
  if (host.startsWith('172.19.')) return false
  const parts = host.split('.').map((item) => Number(item))
  if (parts.length !== 4 || parts.some((item) => !Number.isInteger(item) || item < 0 || item > 255)) {
    return false
  }
  const [a, b] = parts
  if (a === 10) return true
  if (a === 192 && b === 168) return true
  return a === 172 && b !== undefined && b >= 16 && b <= 31
}

export function iceConfigFromTurn(info: LanTurnInfo | null): IceRouteConfig {
  if (!info) {
    return {
      policy: 'all',
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    }
  }
  return {
    policy: 'relay',
    iceServers: [
      {
        urls: `turn:${info.host}:${info.port}?transport=udp`,
        username: info.username,
        credential: info.credential,
      },
    ],
  }
}

function readLanHost(): string | null {
  const path = join(process.cwd(), '.certs', 'lan-origin.txt')
  if (!existsSync(path)) return null
  return lanTurnHostFromOrigin(readFileSync(path, 'utf8'))
}

function pad(length: number): number {
  return (4 - (length % 4)) % 4
}

function attrBytes(attrs: Attr[]): Buffer {
  const size = attrs.reduce((sum, attr) => sum + 4 + attr.value.length + pad(attr.value.length), 0)
  const buf = Buffer.alloc(size)
  let offset = 0
  for (const attr of attrs) {
    buf.writeUInt16BE(attr.type, offset)
    buf.writeUInt16BE(attr.value.length, offset + 2)
    attr.value.copy(buf, offset + 4)
    offset += 4 + attr.value.length + pad(attr.value.length)
  }
  return buf
}

function encode(type: number, tx: Buffer, attrs: Attr[], key: Buffer | null): Buffer {
  const body = attrBytes(attrs)
  const header = Buffer.alloc(20)
  header.writeUInt16BE(type, 0)
  header.writeUInt16BE(body.length + (key ? 24 : 0), 2)
  header.writeUInt32BE(MAGIC, 4)
  tx.copy(header, 8)
  let message = Buffer.concat([header, body])
  if (key) {
    const mac = createHmac('sha1', key).update(message).digest()
    const integrity = Buffer.alloc(24)
    integrity.writeUInt16BE(ATTR_INTEGRITY, 0)
    integrity.writeUInt16BE(20, 2)
    mac.copy(integrity, 4)
    message = Buffer.concat([message, integrity])
  }
  message.writeUInt16BE(message.length - 20 + 8, 2)
  const fingerprint = Buffer.alloc(8)
  fingerprint.writeUInt16BE(ATTR_FINGERPRINT, 0)
  fingerprint.writeUInt16BE(4, 2)
  fingerprint.writeUInt32BE((crc32(message) ^ FINGERPRINT_XOR) >>> 0, 4)
  return Buffer.concat([message, fingerprint])
}

function xorAddress(address: string, port: number): Buffer {
  const parts = address.split('.').map((item) => Number(item))
  const buf = Buffer.alloc(8)
  buf[1] = 0x01
  buf.writeUInt16BE(port ^ 0x2112, 2)
  const cookie = [0x21, 0x12, 0xa4, 0x42]
  for (let i = 0; i < 4; i += 1) buf[4 + i] = (parts[i] ?? 0) ^ (cookie[i] ?? 0)
  return buf
}

function readXor(value: Buffer): Peer | null {
  if (value.length < 8 || value[1] !== 0x01) return null
  const port = value.readUInt16BE(2) ^ 0x2112
  const cookie = [0x21, 0x12, 0xa4, 0x42]
  const parts = [0, 1, 2, 3].map((index) => (value[4 + index] ?? 0) ^ (cookie[index] ?? 0))
  return { address: parts.join('.'), port }
}

function textAttr(type: number, text: string): Attr {
  return { type, value: Buffer.from(text) }
}

function errorAttr(code: number, reason: string): Attr {
  const reasonBuf = Buffer.from(reason)
  const value = Buffer.alloc(4 + reasonBuf.length)
  value[2] = Math.floor(code / 100)
  value[3] = code % 100
  reasonBuf.copy(value, 4)
  return { type: ATTR_ERROR, value }
}

function u32(type: number, number: number): Attr {
  const value = Buffer.alloc(4)
  value.writeUInt32BE(number, 0)
  return { type, value }
}

function parse(message: Buffer): { type: number; tx: Buffer; attrs: Attr[] } | null {
  if (message.length < 20 || message.readUInt32BE(4) !== MAGIC) return null
  const type = message.readUInt16BE(0)
  const length = message.readUInt16BE(2)
  const tx = Buffer.from(message.subarray(8, 20))
  const attrs: Attr[] = []
  let offset = 20
  const end = Math.min(message.length, 20 + length)
  while (offset + 4 <= end) {
    const attrType = message.readUInt16BE(offset)
    const attrLength = message.readUInt16BE(offset + 2)
    const next = offset + 4 + attrLength
    if (next > end) return null
    attrs.push({ type: attrType, value: Buffer.from(message.subarray(offset + 4, next)) })
    offset = next + pad(attrLength)
  }
  return { type, tx, attrs }
}

function fingerprintOk(message: Buffer): boolean {
  let offset = 20
  const end = Math.min(message.length, 20 + message.readUInt16BE(2))
  while (offset + 4 <= end) {
    const attrType = message.readUInt16BE(offset)
    const attrLength = message.readUInt16BE(offset + 2)
    if (attrType === ATTR_FINGERPRINT && attrLength === 4) {
      const copy = Buffer.from(message.subarray(0, offset))
      copy.writeUInt16BE(offset - 20 + 8, 2)
      const expected = (crc32(copy) ^ FINGERPRINT_XOR) >>> 0
      return message.readUInt32BE(offset + 4) === expected
    }
    offset += 4 + attrLength + pad(attrLength)
  }
  return true
}

function integrityOk(message: Buffer, key: Buffer): boolean {
  let offset = 20
  const end = Math.min(message.length, 20 + message.readUInt16BE(2))
  while (offset + 4 <= end) {
    const attrType = message.readUInt16BE(offset)
    const attrLength = message.readUInt16BE(offset + 2)
    if (attrType === ATTR_INTEGRITY && attrLength === 20) {
      const copy = Buffer.from(message.subarray(0, offset))
      copy.writeUInt16BE(offset + 4, 2)
      const mac = createHmac('sha1', key).update(copy).digest()
      return mac.equals(message.subarray(offset + 4, offset + 24))
    }
    offset += 4 + attrLength + pad(attrLength)
  }
  return false
}

function attrText(attrs: Attr[], type: number): string | null {
  const found = attrs.find((attr) => attr.type === type)
  return found ? found.value.toString('utf8') : null
}

function peersOf(attrs: Attr[]): Peer[] {
  return attrs.flatMap((attr) => {
    if (attr.type !== ATTR_PEER) return []
    const peer = readXor(attr.value)
    return peer ? [peer] : []
  })
}

function methodError(method: number): number {
  return method | 0x0110
}

function methodOk(method: number): number {
  return method | 0x0100
}

function peerKey(peer: Peer): string {
  return `${peer.address}:${peer.port}`
}

export function startLanTurn(options: {
  host: string
  port?: number
  secret: string
}): Promise<{ info: LanTurnInfo; close: () => Promise<void> }> {
  const host = options.host
  const username = LAN_TURN_USERNAME
  const credential = lanTurnPassword(options.secret)
  const key = createHash('md5').update(`${username}:${LAN_TURN_REALM}:${credential}`).digest()
  const nonce = randomBytes(12).toString('hex')
  const allocations = new Map<string, Allocation>()
  const socket = createSocket('udp4')

  const send = (message: Buffer, peer: Peer) => {
    socket.send(message, peer.port, peer.address)
  }

  const reply = (peer: Peer, method: number, tx: Buffer, code: number, reason: string, extra: Attr[] = []) => {
    send(encode(methodError(method), tx, [errorAttr(code, reason), ...extra], null), peer)
  }

  const ok = (peer: Peer, method: number, tx: Buffer, attrs: Attr[]) => {
    send(encode(methodOk(method), tx, attrs, key), peer)
  }

  const destroy = (alloc: Allocation) => {
    allocations.delete(peerKey(alloc.client))
    alloc.relay.close()
  }

  const expire = setInterval(() => {
    const now = Date.now()
    for (const alloc of allocations.values()) {
      if (alloc.expires <= now) destroy(alloc)
    }
  }, 30_000)
  expire.unref()

  socket.on('message', (message, rinfo) => {
    const client = { address: rinfo.address, port: rinfo.port }
    if (message.length >= 4 && (message[0] ?? 0) >= 0x40 && (message[0] ?? 0) <= 0x7f) {
      const alloc = allocations.get(peerKey(client))
      if (!alloc || message.length < 4) return
      const channel = message.readUInt16BE(0)
      const length = message.readUInt16BE(2)
      const peer = alloc.channels.get(channel)
      if (!peer || !alloc.permissions.has(peer.address) || 4 + length > message.length) return
      alloc.relay.send(message.subarray(4, 4 + length), peer.port, peer.address)
      return
    }

    if (!fingerprintOk(message)) return
    const parsed = parse(message)
    if (!parsed) return
    const { type, tx, attrs } = parsed
    if ((type & 0x00f0) !== 0 && type !== SEND_INDICATION) return

    const unknown = attrs.filter((attr) => attr.type < 0x8000 && !KNOWN.has(attr.type)).map((attr) => attr.type)
    if (unknown.length > 0) {
      const value = Buffer.alloc(unknown.length * 2 + (unknown.length % 2 === 0 ? 0 : 2))
      unknown.forEach((item, index) => value.writeUInt16BE(item, index * 2))
      reply(client, type & 0x003f, tx, 420, 'Unknown Attribute', [{ type: ATTR_UNKNOWN, value }])
      return
    }

    if (type === BINDING) {
      send(encode(methodOk(BINDING), tx, [{ type: ATTR_MAPPED, value: xorAddress(client.address, client.port) }], null), client)
      return
    }

    if (type === SEND_INDICATION) {
      const alloc = allocations.get(peerKey(client))
      const peer = peersOf(attrs)[0]
      const data = attrs.find((attr) => attr.type === ATTR_DATA)
      if (!alloc || !peer || !data || !alloc.permissions.has(peer.address)) return
      alloc.relay.send(data.value, peer.port, peer.address)
      return
    }

    const method = type & 0x003f
    const authed = integrityOk(message, key) && attrText(attrs, ATTR_USERNAME) === username
    const sentNonce = attrText(attrs, ATTR_NONCE)
    if (!authed) {
      reply(client, method, tx, 401, 'Unauthorized', [
        textAttr(ATTR_REALM, LAN_TURN_REALM),
        textAttr(ATTR_NONCE, nonce),
      ])
      return
    }
    if (sentNonce !== nonce) {
      reply(client, method, tx, 438, 'Stale Nonce', [
        textAttr(ATTR_REALM, LAN_TURN_REALM),
        textAttr(ATTR_NONCE, nonce),
      ])
      return
    }

    const family = attrs.find((attr) => attr.type === ATTR_FAMILY)
    if (family && family.value[0] !== 0x01) {
      reply(client, method, tx, 440, 'Address Family not Supported')
      return
    }

    if (method === ALLOCATE) {
      const transport = attrs.find((attr) => attr.type === ATTR_TRANSPORT)
      if (!transport || transport.value[0] !== 17) {
        reply(client, method, tx, 442, 'Unsupported Transport Protocol')
        return
      }
      const existing = allocations.get(peerKey(client))
      if (existing) {
        ok(client, method, tx, [
          { type: ATTR_RELAY, value: xorAddress(host, existing.relayPort) },
          { type: ATTR_MAPPED, value: xorAddress(client.address, client.port) },
          u32(ATTR_LIFETIME, LIFETIME_SEC),
        ])
        existing.expires = Date.now() + LIFETIME_SEC * 1000
        return
      }
      const relay = createSocket('udp4')
      relay.once('error', () => {
        allocations.delete(peerKey(client))
        relay.close()
      })
      relay.bind(0, host, () => {
        const bound = relay.address()
        const alloc: Allocation = {
          client,
          relay,
          relayPort: bound.port,
          permissions: new Set(),
          channels: new Map(),
          byPeer: new Map(),
          expires: Date.now() + LIFETIME_SEC * 1000,
        }
        relay.on('message', (payload, from) => {
          if (!alloc.permissions.has(from.address)) return
          const channel = alloc.byPeer.get(peerKey({ address: from.address, port: from.port }))
          if (channel != null) {
            const padded = Buffer.alloc(4 + payload.length + pad(payload.length))
            padded.writeUInt16BE(channel, 0)
            padded.writeUInt16BE(payload.length, 2)
            payload.copy(padded, 4)
            socket.send(padded, client.port, client.address)
            return
          }
          const indication = encode(
            DATA_INDICATION,
            randomBytes(12),
            [
              { type: ATTR_PEER, value: xorAddress(from.address, from.port) },
              { type: ATTR_DATA, value: payload },
            ],
            null,
          )
          socket.send(indication, client.port, client.address)
        })
        allocations.set(peerKey(client), alloc)
        ok(client, method, tx, [
          { type: ATTR_RELAY, value: xorAddress(host, bound.port) },
          { type: ATTR_MAPPED, value: xorAddress(client.address, client.port) },
          u32(ATTR_LIFETIME, LIFETIME_SEC),
        ])
      })
      return
    }

    const alloc = allocations.get(peerKey(client))
    if (!alloc) {
      reply(client, method, tx, 437, 'Allocation Mismatch')
      return
    }
    alloc.expires = Date.now() + LIFETIME_SEC * 1000

    if (method === REFRESH) {
      const lifetime = attrs.find((attr) => attr.type === ATTR_LIFETIME)
      const seconds = lifetime ? lifetime.value.readUInt32BE(0) : LIFETIME_SEC
      if (seconds === 0) destroy(alloc)
      else alloc.expires = Date.now() + seconds * 1000
      ok(client, method, tx, [u32(ATTR_LIFETIME, seconds === 0 ? 0 : seconds)])
      return
    }

    if (method === CREATE_PERMISSION) {
      const peers = peersOf(attrs)
      if (peers.length === 0) {
        reply(client, method, tx, 400, 'Bad Request')
        return
      }
      for (const peer of peers) alloc.permissions.add(peer.address)
      ok(client, method, tx, [])
      return
    }

    if (method === CHANNEL_BIND) {
      const channelAttr = attrs.find((attr) => attr.type === ATTR_CHANNEL)
      const peer = peersOf(attrs)[0]
      const channel = channelAttr ? channelAttr.value.readUInt16BE(0) : 0
      if (!peer || channel < 0x4000 || channel > 0x7fff) {
        reply(client, method, tx, 400, 'Bad Request')
        return
      }
      alloc.permissions.add(peer.address)
      alloc.channels.set(channel, peer)
      alloc.byPeer.set(peerKey(peer), channel)
      ok(client, method, tx, [])
      return
    }

    reply(client, method, tx, 400, 'Bad Request')
  })

  return new Promise((resolve, reject) => {
    socket.once('error', reject)
    socket.bind(options.port ?? 3478, host, () => {
      socket.off('error', reject)
      socket.on('error', () => undefined)
      const bound = socket.address()
      const info: LanTurnInfo = {
        host,
        port: bound.port,
        username,
        credential,
      }
      resolve({
        info,
        async close() {
          clearInterval(expire)
          for (const alloc of allocations.values()) alloc.relay.close()
          allocations.clear()
          await new Promise<void>((done) => socket.close(() => done()))
        },
      })
    })
  })
}

let active: { info: LanTurnInfo; close: () => Promise<void> } | null = null

export function currentLanTurn(): LanTurnInfo | null {
  return active?.info ?? null
}

export async function startDevLanTurn(options: {
  nodeEnv: string
  secret: string
  host?: string
  port?: number
}): Promise<LanTurnInfo | null> {
  if (options.nodeEnv === 'production' || options.secret.trim().length < 16) return null
  const host = options.host ?? readLanHost()
  if (!host) {
    console.log('DEV TURN not started: LAN address is not in .certs/lan-origin.txt')
    return null
  }
  if (options.host === undefined && !isWifiLan(host)) return null
  if (options.host !== undefined && host !== '127.0.0.1' && !isWifiLan(host)) return null
  try {
    if (active) await active.close()
    active = await startLanTurn({ host, port: options.port, secret: options.secret })
    return active.info
  } catch (error) {
    const code = error instanceof Error ? error.message : 'bind failed'
    console.log(`DEV TURN not started: ${code}`)
    active = null
    return null
  }
}

export async function stopDevLanTurn(): Promise<void> {
  if (!active) return
  const turn = active
  active = null
  await turn.close()
}

function waitMessage(socket: Socket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('TURN timeout')), 2000)
    socket.once('message', (message) => {
      clearTimeout(timer)
      resolve(message)
    })
  })
}

/** Two allocations on this server, then one ChannelData hop each way. */
export async function checkLanTurnRelay(info: LanTurnInfo): Promise<{ forwarded: string }> {
  const key = createHash('md5').update(`${info.username}:${LAN_TURN_REALM}:${info.credential}`).digest()
  const open = async () => {
    const socket = createSocket('udp4')
    await new Promise<void>((resolve) => socket.bind(0, info.host, () => resolve()))
    const ask = async (attrs: Attr[], authenticated: boolean) => {
      const tx = randomBytes(12)
      const pending = waitMessage(socket)
      socket.send(encode(ALLOCATE, tx, attrs, authenticated ? key : null), info.port, info.host)
      const response = parse(await pending)
      if (!response) throw new Error('TURN response is not STUN')
      return response
    }
    const unauth = await ask([{ type: ATTR_TRANSPORT, value: Buffer.from([17, 0, 0, 0]) }], false)
    if (unauth.type !== methodError(ALLOCATE)) throw new Error(`expected 401, got 0x${unauth.type.toString(16)}`)
    const nonce = attrText(unauth.attrs, ATTR_NONCE)
    if (!nonce) throw new Error('401 without nonce')
    const auth = await ask(
      [
        { type: ATTR_TRANSPORT, value: Buffer.from([17, 0, 0, 0]) },
        textAttr(ATTR_USERNAME, info.username),
        textAttr(ATTR_REALM, LAN_TURN_REALM),
        textAttr(ATTR_NONCE, nonce),
      ],
      true,
    )
    if (auth.type !== methodOk(ALLOCATE)) throw new Error(`allocate failed 0x${auth.type.toString(16)}`)
    const relay = auth.attrs.find((attr) => attr.type === ATTR_RELAY)
    const peer = relay ? readXor(relay.value) : null
    if (!peer || peer.address !== info.host) throw new Error('relay address is not the TURN host')
    return { socket, nonce, relay: peer }
  }

  const grant = async (
    socket: Socket,
    nonce: string,
    method: number,
    attrs: Attr[],
  ) => {
    const tx = randomBytes(12)
    const pending = waitMessage(socket)
    socket.send(
      encode(method, tx, [
        ...attrs,
        textAttr(ATTR_USERNAME, info.username),
        textAttr(ATTR_REALM, LAN_TURN_REALM),
        textAttr(ATTR_NONCE, nonce),
      ], key),
      info.port,
      info.host,
    )
    const response = parse(await pending)
    if (!response || response.type !== methodOk(method)) {
      throw new Error(`TURN method 0x${method.toString(16)} failed`)
    }
  }

  const left = await open()
  const right = await open()
  try {
    const channel = (value: number) => {
      const buf = Buffer.alloc(4)
      buf.writeUInt16BE(value, 0)
      return { type: ATTR_CHANNEL, value: buf }
    }
    await grant(left.socket, left.nonce, CREATE_PERMISSION, [{ type: ATTR_PEER, value: xorAddress(right.relay.address, right.relay.port) }])
    await grant(right.socket, right.nonce, CREATE_PERMISSION, [{ type: ATTR_PEER, value: xorAddress(left.relay.address, left.relay.port) }])
    await grant(left.socket, left.nonce, CHANNEL_BIND, [channel(0x4001), { type: ATTR_PEER, value: xorAddress(right.relay.address, right.relay.port) }])
    await grant(right.socket, right.nonce, CHANNEL_BIND, [channel(0x4002), { type: ATTR_PEER, value: xorAddress(left.relay.address, left.relay.port) }])
    const payload = Buffer.from('tone')
    const packet = Buffer.alloc(4 + payload.length)
    packet.writeUInt16BE(0x4001, 0)
    packet.writeUInt16BE(payload.length, 2)
    payload.copy(packet, 4)
    const pending = waitMessage(right.socket)
    left.socket.send(packet, info.port, info.host)
    const received = await pending
    const text = received.subarray(4, 4 + received.readUInt16BE(2)).toString('utf8')
    if (received.readUInt16BE(0) !== 0x4002 || text !== 'tone') {
      throw new Error('relay did not deliver the payload')
    }
    return { forwarded: text }
  } finally {
    left.socket.close()
    right.socket.close()
  }
}
