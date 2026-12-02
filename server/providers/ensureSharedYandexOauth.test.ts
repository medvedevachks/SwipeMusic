import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openDatabase } from '../db/database.ts'
import { parseProviderSessionKey } from './sessionCrypto.ts'
import { ensureSharedYandexOauthFromDevConfig } from './ensureSharedYandexOauth.ts'
import { createYandexOauthAppService } from './yandexOauthApp.ts'

test('ensureSharedYandexOauthFromDevConfig seeds from file once', () => {
  const directory = mkdtempSync(join(tmpdir(), 'swipemusic-shared-oauth-'))
  const key = parseProviderSessionKey(randomBytes(32).toString('base64'))
  const db = openDatabase(':memory:')
  try {
    mkdirSync(join(directory, '.data'), { recursive: true })
    writeFileSync(
      join(directory, '.data', 'yandex-oauth.dev.env'),
      [
        'YANDEX_DEV_OAUTH_CLIENT_ID=shared-client',
        'YANDEX_DEV_OAUTH_CLIENT_SECRET=shared-secret',
      ].join('\n'),
      { encoding: 'utf8' },
    )
    const first = ensureSharedYandexOauthFromDevConfig({
      db,
      key,
      cwd: directory,
      env: {},
    })
    assert.equal(first.applied, true)
    assert.equal(first.source, 'file')

    const service = createYandexOauthAppService(db, key)
    const shared = service.sharedCredentials()
    assert.ok(shared)
    assert.equal(shared.clientId, 'shared-client')
    assert.equal(shared.clientSecret, 'shared-secret')

    const second = ensureSharedYandexOauthFromDevConfig({
      db,
      key,
      cwd: directory,
      env: {},
    })
    assert.equal(second.applied, false)
    assert.equal(second.source, 'already-configured')

    // Legacy per-user still resolves when shared cleared.
    service.clearShared()
    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO users (id, email, password_hash, first_name, last_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('user-legacy', 'legacy@example.com', 'x', 'L', 'U', now, now)
    service.saveLegacyUser('user-legacy', {
      clientId: 'legacy-client',
      clientSecret: 'legacy-secret',
    })
    const resolved = service.credentials('user-legacy')
    assert.equal(resolved?.clientId, 'legacy-client')
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
