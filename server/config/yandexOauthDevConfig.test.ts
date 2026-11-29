import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  describeYandexOauthDevConfigSource,
  loadYandexOauthDevCredentials,
  yandexOauthDevConfigPath,
} from './yandexOauthDevConfig.ts'

test('loadYandexOauthDevCredentials prefers env and never requires file', () => {
  const loaded = loadYandexOauthDevCredentials(
    {
      YANDEX_DEV_OAUTH_CLIENT_ID: 'from-env-id',
      YANDEX_DEV_OAUTH_CLIENT_SECRET: 'from-env-secret',
    },
    join(tmpdir(), 'missing-yandex-oauth-cwd'),
  )
  assert.deepEqual(loaded, {
    clientId: 'from-env-id',
    clientSecret: 'from-env-secret',
  })
  assert.equal(
    describeYandexOauthDevConfigSource(
      {
        YANDEX_DEV_OAUTH_CLIENT_ID: 'from-env-id',
        YANDEX_DEV_OAUTH_CLIENT_SECRET: 'from-env-secret',
      },
      join(tmpdir(), 'missing-yandex-oauth-cwd'),
    ),
    'env',
  )
})

test('loadYandexOauthDevCredentials reads gitignored .data file', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'yandex-oauth-dev-'))
  try {
    mkdirSync(join(cwd, '.data'), { recursive: true })
    writeFileSync(
      yandexOauthDevConfigPath(cwd),
      [
        '# comment',
        'YANDEX_DEV_OAUTH_CLIENT_ID=file-id',
        'YANDEX_DEV_OAUTH_CLIENT_SECRET=file-secret',
        '',
      ].join('\n'),
      'utf8',
    )
    const loaded = loadYandexOauthDevCredentials({}, cwd)
    assert.deepEqual(loaded, {
      clientId: 'file-id',
      clientSecret: 'file-secret',
    })
    assert.equal(describeYandexOauthDevConfigSource({}, cwd), 'file')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('missing protected config is reported as missing', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'yandex-oauth-missing-'))
  try {
    assert.equal(loadYandexOauthDevCredentials({}, cwd), null)
    assert.equal(describeYandexOauthDevConfigSource({}, cwd), 'missing')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
