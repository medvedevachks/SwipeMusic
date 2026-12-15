import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createForgotPasswordLimiter } from '../auth/rateLimit.ts'
import { loadConfig } from '../config/env.ts'
import { openDatabase } from '../db/database.ts'
import { listenAuthServer } from '../http/server.ts'
import type { MailSender } from '../mail/MailSender.ts'
import {
  checkLanTurnRelay,
  currentLanTurn,
  iceConfigFromTurn,
  lanTurnHostFromOrigin,
  lanTurnPassword,
  startDevLanTurn,
  startLanTurn,
  stopDevLanTurn,
} from './lanTurn.ts'

const SECRET = 'zaycev-07-bridge-secret'
process.env.SWIPE_DEV_AUDIO_BRIDGE_TOKEN = SECRET

test('LAN origin keeps Wi-Fi and rejects the Happ adapter', () => {
  assert.equal(lanTurnHostFromOrigin('https://192.168.1.76:5173'), '192.168.1.76')
  assert.equal(lanTurnHostFromOrigin('https://172.19.0.1:5173'), null)
  assert.equal(lanTurnHostFromOrigin('http://192.168.1.76:5173'), '192.168.1.76')
})

test('TURN password is not the bridge secret', () => {
  const password = lanTurnPassword(SECRET)
  assert.equal(password.length, 32)
  assert.equal(password.includes(SECRET), false)
  const config = iceConfigFromTurn({
    host: '192.168.1.76',
    port: 3478,
    username: 'zaycev',
    credential: password,
  })
  assert.equal(config.policy, 'relay')
  assert.equal(config.iceServers[0]?.urls, 'turn:192.168.1.76:3478?transport=udp')
  assert.equal(JSON.stringify(config).includes(SECRET), false)
  assert.equal(iceConfigFromTurn(null).policy, 'all')
})

test('local TURN relays a payload between two allocations', async () => {
  const turn = await startLanTurn({ host: '127.0.0.1', port: 0, secret: SECRET })
  try {
    const result = await checkLanTurnRelay(turn.info)
    assert.equal(result.forwarded, 'tone')
    assert.equal(turn.info.host, '127.0.0.1')
    assert.notEqual(turn.info.port, 0)
  } finally {
    await turn.close()
  }
})

test('ice route is relay only while the DEV TURN is running', async () => {
  const turn = await startDevLanTurn({
    nodeEnv: 'development',
    secret: SECRET,
    host: '127.0.0.1',
    port: 0,
  })
  assert.ok(turn)
  assert.equal(currentLanTurn()?.host, '127.0.0.1')

  const dir = mkdtempSync(join(tmpdir(), 'lan-turn-'))
  const config = loadConfig({
    NODE_ENV: 'development',
    PORT: '0',
    DATABASE_PATH: join(dir, 'db.sqlite'),
    APP_PUBLIC_URL: 'http://127.0.0.1:5173',
    MAIL_TRANSPORT: 'memory',
    SWIPE_DEV_AUDIO_BRIDGE_TOKEN: SECRET,
  })
  const db = openDatabase(config.databasePath)
  const mail: MailSender = { async sendPasswordReset() {} }
  const server = await listenAuthServer({
    db,
    config,
    mail,
    limiter: createForgotPasswordLimiter(10, 60_000),
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  try {
    const anon = await fetch(`http://127.0.0.1:${port}/api/dev/audio-bridge/ice`)
    const anonBody = await anon.text()
    assert.equal(anon.status, 401, anonBody)
    const authed = await fetch(`http://127.0.0.1:${port}/api/dev/audio-bridge/ice`, {
      headers: { Authorization: `Bearer ${SECRET}` },
    })
    assert.equal(authed.status, 200)
    const body = (await authed.json()) as { policy: string; iceServers: Array<{ urls: string; credential?: string }> }
    assert.equal(body.policy, 'relay')
    assert.match(body.iceServers[0]?.urls ?? '', /^turn:127\.0\.0\.1:\d+\?transport=udp$/)
    assert.equal(JSON.stringify(body).includes(SECRET), false)
    assert.notEqual(body.iceServers[0]?.credential, SECRET)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    db.close()
    await stopDevLanTurn()
  }
})

test('chrome completes a relay pair on the local TURN', async () => {
  const turn = await startLanTurn({ host: '127.0.0.1', port: 0, secret: SECRET })
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage()
    const result = await page.evaluate(
      async (cfg: { urls: string; username: string; credential: string }) => {
        const iceServers = [{ urls: cfg.urls, username: cfg.username, credential: cfg.credential }]
        const opts = { iceServers, iceTransportPolicy: 'relay' as RTCIceTransportPolicy }
        const left = new RTCPeerConnection(opts)
        const right = new RTCPeerConnection(opts)
        const channel = left.createDataChannel('tone')
        const received = new Promise<string>((resolve, reject) => {
          const timer = window.setTimeout(() => {
            reject(new Error(`${left.iceConnectionState}/${right.iceConnectionState}`))
          }, 12000)
          right.ondatachannel = (event) => {
            event.channel.onmessage = (message) => {
              window.clearTimeout(timer)
              resolve(String(message.data))
            }
          }
        })
        left.onicecandidate = (event) => {
          if (event.candidate) void right.addIceCandidate(event.candidate)
        }
        right.onicecandidate = (event) => {
          if (event.candidate) void left.addIceCandidate(event.candidate)
        }
        const offer = await left.createOffer()
        await left.setLocalDescription(offer)
        await right.setRemoteDescription(offer)
        const answer = await right.createAnswer()
        await right.setLocalDescription(answer)
        await left.setRemoteDescription(answer)
        await new Promise<void>((resolve) => {
          if (channel.readyState === 'open') resolve()
          else channel.onopen = () => resolve()
        })
        channel.send('tone')
        const text = await received
        const stats = await left.getStats()
        let pair = ''
        const locals = new Map<string, string>()
        const remotes = new Map<string, string>()
        let selectedId = ''
        stats.forEach((report) => {
          const row = report as {
            type?: string
            id?: string
            candidateType?: string
            selectedCandidatePairId?: string
            localCandidateId?: string
            remoteCandidateId?: string
          }
          if (row.type === 'local-candidate' && row.id && row.candidateType) locals.set(row.id, row.candidateType)
          if (row.type === 'remote-candidate' && row.id && row.candidateType) remotes.set(row.id, row.candidateType)
          if (row.type === 'transport' && row.selectedCandidatePairId) selectedId = row.selectedCandidatePairId
        })
        stats.forEach((report) => {
          const row = report as { type?: string; id?: string; localCandidateId?: string; remoteCandidateId?: string }
          if (row.type === 'candidate-pair' && row.id === selectedId && row.localCandidateId && row.remoteCandidateId) {
            pair = `${locals.get(row.localCandidateId) ?? ''}→${remotes.get(row.remoteCandidateId) ?? ''}`
          }
        })
        return { text, pair, ice: left.iceConnectionState }
      },
      {
        urls: `turn:127.0.0.1:${turn.info.port}?transport=udp`,
        username: turn.info.username,
        credential: turn.info.credential,
      },
    )
    assert.equal(result.text, 'tone')
    assert.equal(result.ice, 'connected')
    assert.equal(result.pair, 'relay→relay')
  } finally {
    await browser.close()
    await turn.close()
  }
})

test('production does not start TURN', async () => {
  const turn = await startDevLanTurn({ nodeEnv: 'production', secret: SECRET, host: '127.0.0.1', port: 0 })
  assert.equal(turn, null)
})
