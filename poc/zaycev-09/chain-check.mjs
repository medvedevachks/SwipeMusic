import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createForgotPasswordLimiter } from '../../server/auth/rateLimit.ts'
import { loadConfig } from '../../server/config/env.ts'
import { openDatabase } from '../../server/db/database.ts'
import { listenAuthServer } from '../../server/http/server.ts'
import { chromeWorkerFactory, createZaycev09Server } from './server.mjs'

const CHAIN_PORT = 8809
const BRIDGE_TOKEN = 'zaycev-07-bridge-secret'
const STAND_TOKEN = 'zaycev-09-chain-token'
const artifact = join(import.meta.dirname, 'artifacts', 'chain.json')

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      resolve(typeof address === 'object' && address ? address.port : port)
    })
  })
}

const result = {
  port: CHAIN_PORT,
  zaycev: null,
  local: null,
}
const dir = mkdtempSync(join(tmpdir(), 'zaycev-09-chain-'))
let auth
let stand
let viewer
let db

try {
  process.env.NODE_ENV = 'development'
  process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN = BRIDGE_TOKEN
  process.env.ZAYCEV_STAND_TOKEN = STAND_TOKEN
  process.env.ZAYCEV_09_PORT = String(CHAIN_PORT)
  process.env.ZAYCEV_MAX_SESSIONS = '3'
  const config = loadConfig({
    NODE_ENV: 'development',
    PORT: '0',
    DATABASE_PATH: join(dir, 'db.sqlite'),
    APP_PUBLIC_URL: 'http://127.0.0.1:5173',
    MAIL_TRANSPORT: 'memory',
  })
  db = openDatabase(config.databasePath)
  auth = await listenAuthServer({
    db,
    config,
    mail: { async sendPasswordReset() {} },
    limiter: createForgotPasswordLimiter(10, 60_000),
  })
  const authAddress = auth.address()
  const authPort = typeof authAddress === 'object' && authAddress ? authAddress.port : 0
  process.env.SWIPE_AUTH_URL = `http://127.0.0.1:${authPort}`
  process.env.ZAYCEV_STAND_URL = `http://127.0.0.1:${CHAIN_PORT}`
  const created = createZaycev09Server({
    token: STAND_TOKEN,
    port: CHAIN_PORT,
    maxSessions: 3,
    idleMs: 20 * 60 * 1000,
    workerFactory: chromeWorkerFactory,
  })
  stand = created.server
  await listen(stand, CHAIN_PORT)

  const registered = await fetch(`${process.env.SWIPE_AUTH_URL}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
    body: JSON.stringify({
      firstName: 'Chain',
      lastName: 'Dev',
      email: `chain-${Date.now()}@example.com`,
      password: 'Password123!',
    }),
  })
  if (registered.status !== 201) throw new Error(`REGISTER_${registered.status}`)
  const setCookie = registered.headers.getSetCookie?.()[0] ?? registered.headers.get('set-cookie') ?? ''
  const cookie = setCookie.split(';')[0]
  const sessionValue = cookie.split('=').slice(1).join('=')
  async function runChain() {
    const startedAt = Date.now()
    const start = await fetch(`${process.env.SWIPE_AUTH_URL}/api/dev/zaycev-stand/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://127.0.0.1:5173',
        Cookie: cookie,
      },
      body: JSON.stringify({ op: 'start' }),
      signal: AbortSignal.timeout(100_000),
    })
    const startBody = await start.json()
    const row = {
      http: start.status,
      ms: Date.now() - startedAt,
      started: false,
      publisherConnected: false,
      audioTracks: 0,
      surface: null,
      suppressLocalAudioPlayback: null,
      viewerConnected: false,
      inboundPackets: 0,
      error: null,
    }
    if (!start.ok || startBody.session?.state !== 'ready') {
      row.error = startBody.error || startBody.session?.error || `START_${start.status}`
      return row
    }
    row.started = true
    row.audioTracks = startBody.session.capture?.audioTracks ?? 0
    row.surface = startBody.session.capture?.surface ?? null
    row.suppressLocalAudioPlayback = startBody.session.capture?.suppressLocalAudioPlayback ?? null
    const status = await fetch(`${process.env.SWIPE_AUTH_URL}/api/dev/audio-bridge/status`, {
      headers: { Cookie: cookie },
    })
    const statusBody = await status.json()
    row.publisherConnected = statusBody.state?.publisherConnected === true
    viewer = await chromium.launch({ channel: 'chrome', headless: false })
    const context = await viewer.newContext()
    await context.addCookies([
      { name: 'sm_session', value: sessionValue, url: process.env.SWIPE_AUTH_URL, httpOnly: true },
    ])
    const page = await context.newPage()
    await page.goto(process.env.SWIPE_AUTH_URL + '/', { waitUntil: 'domcontentloaded' })
    const viewed = await page.evaluate(async (wsUrl) => {
    const ws = new WebSocket(wsUrl)
    const messages = []
    ws.onmessage = (event) => messages.push(JSON.parse(String(event.data)))
    await new Promise((resolve, reject) => {
      ws.onopen = resolve
      ws.onerror = () => reject(new Error('VIEWER_SOCKET'))
    })
    ws.send(JSON.stringify({ type: 'hello', role: 'viewer', viewerId: 'chain-viewer-1' }))
    const pc = new RTCPeerConnection({ iceServers: [] })
    pc.ontrack = () => undefined
    const deadline = Date.now() + 15_000
    let packets = 0
    while (Date.now() < deadline) {
      const next = messages.shift()
      if (next?.type === 'offer' && next.sdp) {
        await pc.setRemoteDescription(next.sdp)
        const answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        ws.send(JSON.stringify({ type: 'answer', sdp: pc.localDescription }))
      } else if (next?.type === 'ice' && next.candidate) {
        await pc.addIceCandidate(next.candidate).catch(() => undefined)
      }
      pc.onicecandidate = (event) => {
        if (event.candidate) ws.send(JSON.stringify({ type: 'ice', candidate: event.candidate.toJSON() }))
      }
      const stats = await pc.getStats()
      stats.forEach((report) => {
        if (report.type === 'inbound-rtp' && (report.kind === 'audio' || report.mediaType === 'audio')) {
          if (typeof report.packetsReceived === 'number') packets = report.packetsReceived
        }
      })
      if (packets > 0) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return { packets, connection: pc.connectionState }
    }, process.env.SWIPE_AUTH_URL.replace(/^http/, 'ws') + '/api/dev/audio-bridge/ws')
    row.viewerConnected = true
    row.inboundPackets = viewed.packets
    row.connection = viewed.connection
    await fetch(`${process.env.SWIPE_AUTH_URL}/api/dev/zaycev-stand/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://127.0.0.1:5173',
        Cookie: cookie,
      },
      body: JSON.stringify({ op: 'stop' }),
    })
    await viewer.close()
    viewer = null
    return row
  }

  result.zaycev = await runChain()
  if (result.zaycev.error) {
    const tone = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><title>local tone</title><button id="arm">arm</button><script>document.querySelector("#arm").onclick=()=>{const ctx=new AudioContext();const osc=ctx.createOscillator();osc.frequency.value=440;osc.connect(ctx.destination);osc.start();ctx.resume()}</script>')
    })
    const tonePort = await listen(tone, 0)
    process.env.ZAYCEV_09_HOME = `http://127.0.0.1:${tonePort}/`
    result.local = await runChain()
    result.local.note = 'local tab, not zaycev.net'
    await new Promise((resolve) => tone.close(resolve))
  }
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error)
} finally {
  await viewer?.close().catch(() => undefined)
  if (stand) await new Promise((resolve) => stand.close(resolve))
  if (auth) {
    await new Promise((resolve) => auth.close(resolve))
  }
  db?.close()
  rmSync(dir, { recursive: true, force: true })
  writeFileSync(artifact, JSON.stringify(result, null, 2))
  process.stdout.write(`${JSON.stringify(result)}\n`)
  const proved = result.local?.publisherConnected === true && result.local?.audioTracks >= 1 && result.local?.inboundPackets > 0
  if (result.error || result.zaycev?.error || !proved) process.exitCode = 1
}
