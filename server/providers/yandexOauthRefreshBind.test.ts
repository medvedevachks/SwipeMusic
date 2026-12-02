import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { openDatabase } from '../db/database.ts'
import { createProviderConnectionRepository } from './connectionRepository.ts'
import {
  decryptProviderSession,
  encryptProviderSession,
} from './sessionCrypto.ts'
import { createYandexOauthAppService } from './yandexOauthApp.ts'
import {
  createYandexSessionService,
  YANDEX_PROVIDER_ID,
  type YandexUpstream,
} from './yandexSession.ts'

const directory = mkdtempSync(join(tmpdir(), 'swipemusic-ya-oauth-bind-'))
const db = openDatabase(join(directory, 'test.sqlite'))
const key = randomBytes(32)
const oauth = createYandexOauthAppService(db, key)
const sessions = createYandexSessionService(db, key)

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
      result: { account: { uid: 9, displayName: 'Bind' }, plus: { hasPlus: false } },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )

test('credentialsForRefresh: bound client wins; unknown binding returns null', () => {
  const userId = 'bind-user-1'
  ensureUser(userId)
  oauth.saveShared({ clientId: 'shared-id', clientSecret: 'shared-secret' })
  oauth.saveLegacyUser(userId, {
    clientId: 'legacy-id',
    clientSecret: 'legacy-secret',
  })

  const sharedPick = oauth.credentialsForRefresh(userId, 'shared-id')
  assert.equal(sharedPick?.credentials.clientId, 'shared-id')
  assert.equal(sharedPick?.clientConfirmed, true)
  const legacyPick = oauth.credentialsForRefresh(userId, 'legacy-id')
  assert.equal(legacyPick?.credentials.clientId, 'legacy-id')
  assert.equal(legacyPick?.clientConfirmed, true)
  assert.equal(oauth.credentialsForRefresh(userId, 'missing-id'), null)
})

test('credentialsForRefresh: unbound sessions prefer legacy over shared', () => {
  const userId = 'bind-user-2'
  ensureUser(userId)
  oauth.saveShared({ clientId: 'shared-id', clientSecret: 'shared-secret' })
  oauth.saveLegacyUser(userId, {
    clientId: 'legacy-id',
    clientSecret: 'legacy-secret',
  })
  const picked = oauth.credentialsForRefresh(userId, null)
  assert.equal(picked?.credentials.clientId, 'legacy-id')
  assert.equal(picked?.clientConfirmed, true)
  assert.equal(
    oauth.credentialsForRefresh(userId)?.credentials.clientId,
    'legacy-id',
  )
})

test('credentialsForRefresh: unbound without legacy uses shared unconfirmed', () => {
  const userId = 'bind-user-3'
  ensureUser(userId)
  oauth.clearShared()
  oauth.saveShared({ clientId: 'shared-only', clientSecret: 'shared-secret' })
  const picked = oauth.credentialsForRefresh(userId, undefined)
  assert.equal(picked?.credentials.clientId, 'shared-only')
  assert.equal(picked?.clientConfirmed, false)
})

test('old encrypted sessions without oauthClientId migrate without data loss', async () => {
  const userId = 'bind-user-migrate'
  ensureUser(userId)
  const envelope = encryptProviderSession(key, {
    accessToken: 'legacy-access',
    refreshToken: 'legacy-refresh',
    displayName: 'Old User',
    hasPlus: true,
    uid: 42,
  })
  createProviderConnectionRepository(db).save(
    userId,
    YANDEX_PROVIDER_ID,
    envelope,
    new Date().toISOString(),
  )

  const decrypted = decryptProviderSession(key, envelope)
  assert.ok(decrypted)
  assert.equal('oauthClientId' in decrypted, false)
  assert.equal(decrypted.oauthClientId, undefined)
  assert.equal(decrypted.accessToken, 'legacy-access')
  assert.equal(decrypted.refreshToken, 'legacy-refresh')
  assert.equal(decrypted.displayName, 'Old User')
  assert.equal(decrypted.hasPlus, true)
  assert.equal(decrypted.uid, 42)

  const status = sessions.status(userId)
  assert.equal(status.connected, true)
  assert.equal(status.displayName, 'Old User')
  assert.equal(status.hasPlus, true)
  assert.equal(status.uid, 42)

  oauth.saveLegacyUser(userId, {
    clientId: 'legacy-id',
    clientSecret: 'legacy-secret',
  })
  oauth.saveShared({ clientId: 'shared-id', clientSecret: 'shared-secret' })
  const picked = oauth.credentialsForRefresh(
    userId,
    sessions.readSession(userId)?.oauthClientId,
  )
  assert.equal(picked?.credentials.clientId, 'legacy-id')
  assert.equal(picked?.clientConfirmed, true)

  const refreshed = await sessions.tryRefresh(
    userId,
    picked
      ? {
          clientId: picked.credentials.clientId,
          clientSecret: picked.credentials.clientSecret,
        }
      : null,
    async (_url, init) => {
      const body =
        typeof init.body === 'string'
          ? init.body
          : init.body instanceof URLSearchParams
            ? init.body.toString()
            : ''
      assert.match(body, /client_id=legacy-id/)
      assert.match(body, /client_secret=legacy-secret/)
      return new Response(
        JSON.stringify({
          access_token: 'migrated-access',
          refresh_token: 'migrated-refresh',
          expires_in: 60,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
    { clientConfirmed: picked?.clientConfirmed ?? false },
  )
  assert.equal(refreshed.ok, true)
  const after = sessions.readSession(userId)
  assert.equal(after?.accessToken, 'migrated-access')
  assert.equal(after?.refreshToken, 'migrated-refresh')
  assert.equal(after?.oauthClientId, 'legacy-id')
  assert.equal(after?.displayName, 'Old User')
  assert.equal(after?.uid, 42)
})

test('bound shared session does not use legacy credentials on refresh', async () => {
  const userId = 'bind-user-shared'
  ensureUser(userId)
  oauth.saveShared({ clientId: 'shared-id', clientSecret: 'shared-secret' })
  oauth.saveLegacyUser(userId, {
    clientId: 'legacy-id',
    clientSecret: 'legacy-secret',
  })
  await sessions.save(
    userId,
    {
      accessToken: 'shared-access',
      refreshToken: 'shared-refresh',
      oauthClientId: 'shared-id',
    },
    profileUpstream,
  )
  const picked = oauth.credentialsForRefresh(
    userId,
    sessions.readSession(userId)?.oauthClientId,
  )
  assert.equal(picked?.credentials.clientId, 'shared-id')
  assert.equal(picked?.clientConfirmed, true)
  const refreshed = await sessions.tryRefresh(
    userId,
    picked
      ? {
          clientId: picked.credentials.clientId,
          clientSecret: picked.credentials.clientSecret,
        }
      : null,
    async (_url, init) => {
      const body =
        typeof init.body === 'string'
          ? init.body
          : init.body instanceof URLSearchParams
            ? init.body.toString()
            : ''
      assert.match(body, /client_id=shared-id/)
      assert.equal(body.includes('legacy-secret'), false)
      return new Response(
        JSON.stringify({ access_token: 'shared-new', expires_in: 60 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
    { clientConfirmed: picked?.clientConfirmed ?? false },
  )
  assert.equal(refreshed.ok, true)
  assert.equal(sessions.readSession(userId)?.oauthClientId, 'shared-id')
})

test('unbound + shared-only: invalid_grant is soft and keeps session', async () => {
  const userId = 'bind-user-unconfirmed-shared'
  ensureUser(userId)
  oauth.clearShared()
  oauth.saveShared({ clientId: 'shared-only', clientSecret: 'shared-secret' })
  await sessions.save(
    userId,
    {
      accessToken: 'old-unbound-access',
      refreshToken: 'old-unbound-refresh',
    },
    profileUpstream,
  )
  assert.equal(sessions.readSession(userId)?.oauthClientId, undefined)

  const picked = oauth.credentialsForRefresh(
    userId,
    sessions.readSession(userId)?.oauthClientId,
  )
  assert.equal(picked?.credentials.clientId, 'shared-only')
  assert.equal(picked?.clientConfirmed, false)

  const refreshed = await sessions.tryRefresh(
    userId,
    picked
      ? {
          clientId: picked.credentials.clientId,
          clientSecret: picked.credentials.clientSecret,
        }
      : null,
    async () =>
      new Response(JSON.stringify({ error: 'invalid_grant' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    { clientConfirmed: picked?.clientConfirmed ?? false },
  )
  assert.equal(refreshed.ok, false)
  if (!refreshed.ok) {
    assert.equal(refreshed.fatal, false)
    assert.equal(refreshed.reason, 'invalid_grant')
  }
  assert.equal(sessions.status(userId).connected, true)
  assert.equal(sessions.readSession(userId)?.accessToken, 'old-unbound-access')
  assert.equal(sessions.readSession(userId)?.refreshToken, 'old-unbound-refresh')
  assert.equal(sessions.readSession(userId)?.oauthClientId, undefined)
})

test('missing credentials for bound client keep session (soft OAUTH_APP_REQUIRED)', async () => {
  const userId = 'bind-user-missing'
  ensureUser(userId)
  oauth.clearShared()
  oauth.saveShared({ clientId: 'shared-id', clientSecret: 'shared-secret' })
  await sessions.save(
    userId,
    {
      accessToken: 'orphan-access',
      refreshToken: 'orphan-refresh',
      oauthClientId: 'gone-legacy-id',
    },
    profileUpstream,
  )
  const picked = oauth.credentialsForRefresh(
    userId,
    sessions.readSession(userId)?.oauthClientId,
  )
  assert.equal(picked, null)
  const refreshed = await sessions.tryRefresh(userId, null, async () => {
    throw new Error('should not call upstream')
  })
  assert.equal(refreshed.ok, false)
  if (!refreshed.ok) {
    assert.equal(refreshed.fatal, false)
    assert.equal(refreshed.reason, 'OAUTH_APP_REQUIRED')
  }
  assert.equal(sessions.status(userId).connected, true)
  assert.equal(sessions.readSession(userId)?.accessToken, 'orphan-access')
  assert.equal(sessions.readSession(userId)?.oauthClientId, 'gone-legacy-id')
})
