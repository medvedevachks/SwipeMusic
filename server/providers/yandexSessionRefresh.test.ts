import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { openDatabase } from '../db/database.ts'
import {
  createYandexSessionService,
  type YandexUpstream,
} from './yandexSession.ts'

const directory = mkdtempSync(join(tmpdir(), 'swipemusic-ya-refresh-'))
const db = openDatabase(join(directory, 'test.sqlite'))
const key = randomBytes(32)

after(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

function ensureUser(userId: string): void {
  const now = new Date().toISOString()
  db.prepare(
    `INSERT OR IGNORE INTO users (id, first_name, last_name, email, password_hash, created_at, updated_at)
     VALUES (?, 'T', 'U', ?, 'hash', ?, ?)`,
  ).run(userId, `${userId}@example.com`, now, now)
}

const profileUpstream: YandexUpstream = async () =>
  new Response(
    JSON.stringify({
      result: { account: { uid: 1, displayName: 'A' }, plus: { hasPlus: false } },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )

test('tryRefresh: no refresh token is soft failure', async () => {
  const userId = 'user-refresh-1'
  ensureUser(userId)
  const service = createYandexSessionService(db, key)
  const upstream: YandexUpstream = async () => {
    throw new Error('should not call')
  }
  await service.save(userId, { accessToken: 'access-only' }, profileUpstream)
  const result = await service.tryRefresh(
    userId,
    { clientId: 'id', clientSecret: 'sec' },
    upstream,
  )
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.fatal, false)
    assert.equal(result.reason, 'NO_REFRESH_TOKEN')
  }
  assert.equal(service.status(userId).connected, true)
})

test('tryRefresh: network error is soft; invalid_grant is fatal; success rotates', async () => {
  const service = createYandexSessionService(db, key)

  const netId = 'user-refresh-net'
  ensureUser(netId)
  await service.save(
    netId,
    { accessToken: 'old', refreshToken: 'refresh-1' },
    profileUpstream,
  )

  const network = await service.tryRefresh(
    netId,
    { clientId: 'id', clientSecret: 'sec' },
    async () => {
      throw new Error('offline')
    },
  )
  assert.equal(network.ok, false)
  if (!network.ok) {
    assert.equal(network.fatal, false)
    assert.equal(network.reason, 'NETWORK')
  }
  assert.equal(service.status(netId).connected, true)

  const fatalId = 'user-refresh-fatal'
  ensureUser(fatalId)
  await service.save(
    fatalId,
    { accessToken: 'old', refreshToken: 'refresh-bad' },
    profileUpstream,
  )
  const fatal = await service.tryRefresh(
    fatalId,
    { clientId: 'id', clientSecret: 'sec' },
    async () =>
      new Response(JSON.stringify({ error: 'invalid_grant' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
  )
  assert.equal(fatal.ok, false)
  if (!fatal.ok) {
    assert.equal(fatal.fatal, true)
  }
  // tryRefresh itself does not delete; caller decides on fatal.
  assert.equal(service.status(fatalId).connected, true)

  const okId = 'user-refresh-ok'
  ensureUser(okId)
  await service.save(
    okId,
    { accessToken: 'old', refreshToken: 'refresh-ok' },
    profileUpstream,
  )
  const ok = await service.tryRefresh(
    okId,
    { clientId: 'id', clientSecret: 'sec' },
    async (_url, init) => {
      const body =
        typeof init.body === 'string'
          ? init.body
          : init.body instanceof URLSearchParams
            ? init.body.toString()
            : ''
      assert.match(body, /grant_type=refresh_token/)
      assert.match(body, /refresh_token=refresh-ok/)
      return new Response(
        JSON.stringify({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 100,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
  )
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.accessToken, 'new-access')
  }
  assert.equal(service.accessToken(okId), 'new-access')
  assert.equal(service.readSession(okId)?.oauthClientId, 'id')
})

test('save binds oauthClientId; old sessions without it still decrypt', async () => {
  const service = createYandexSessionService(db, key)
  const boundId = 'user-oauth-bound'
  ensureUser(boundId)
  await service.save(
    boundId,
    {
      accessToken: 'access-bound',
      refreshToken: 'refresh-bound',
      oauthClientId: 'legacy-client',
    },
    profileUpstream,
  )
  assert.equal(service.readSession(boundId)?.oauthClientId, 'legacy-client')

  const legacyId = 'user-oauth-unbound'
  ensureUser(legacyId)
  await service.save(
    legacyId,
    { accessToken: 'access-old', refreshToken: 'refresh-old' },
    profileUpstream,
  )
  const unbound = service.readSession(legacyId)
  assert.ok(unbound)
  assert.equal(unbound.oauthClientId, undefined)
  assert.equal(unbound.accessToken, 'access-old')
  assert.equal(service.status(legacyId).connected, true)
})

test('tryRefresh: invalid_client and unauthorized_client are soft', async () => {
  const service = createYandexSessionService(db, key)
  for (const [userId, oauthError] of [
    ['user-refresh-invalid-client', 'invalid_client'],
    ['user-refresh-unauthorized-client', 'unauthorized_client'],
  ] as const) {
    ensureUser(userId)
    await service.save(
      userId,
      {
        accessToken: 'old',
        refreshToken: 'refresh-mismatch',
        oauthClientId: 'bound-client',
      },
      profileUpstream,
    )
    const result = await service.tryRefresh(
      userId,
      { clientId: 'other-client', clientSecret: 'sec' },
      async () =>
        new Response(JSON.stringify({ error: oauthError }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    )
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.fatal, false)
      assert.equal(result.reason, oauthError)
    }
    assert.equal(service.status(userId).connected, true)
    assert.equal(service.readSession(userId)?.oauthClientId, 'bound-client')
    assert.equal(service.accessToken(userId), 'old')
  }
})
