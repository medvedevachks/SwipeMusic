/**
 * Однократная настройка общего Yandex OAuth-клиента для DEV.
 *
 * Источник (не коммитить):
 *   .data/yandex-oauth.dev.env
 * или env YANDEX_DEV_OAUTH_CLIENT_ID / YANDEX_DEV_OAUTH_CLIENT_SECRET
 *
 * Пример:
 *   DATABASE_PATH=.data/acc-ya-session/swipemusic.sqlite \
 *   node --experimental-strip-types scripts/seed-yandex-shared-oauth.mts
 *
 * Секреты в stdout не печатаются.
 */
import { loadConfig } from '../server/config/env.ts'
import {
  describeYandexOauthDevConfigSource,
  yandexOauthDevConfigPath,
} from '../server/config/yandexOauthDevConfig.ts'
import { openDatabase } from '../server/db/database.ts'
import { ensureSharedYandexOauthFromDevConfig } from '../server/providers/ensureSharedYandexOauth.ts'
import { attachProviderSessionKey } from '../server/providers/sessionKey.ts'

const config = attachProviderSessionKey(loadConfig())
if (!config.providerSessionKey) {
  console.error('PROVIDER_SESSION_KEY missing')
  process.exit(1)
}

const source = describeYandexOauthDevConfigSource()
if (source === 'missing') {
  console.error(
    [
      'Shared Yandex OAuth credentials not found.',
      `Create ${yandexOauthDevConfigPath()} from docs/yandex-oauth.dev.env.example`,
      'or set YANDEX_DEV_OAUTH_CLIENT_ID / YANDEX_DEV_OAUTH_CLIENT_SECRET.',
    ].join('\n'),
  )
  process.exit(2)
}

const db = openDatabase(config.databasePath)
try {
  const result = ensureSharedYandexOauthFromDevConfig({
    db,
    key: config.providerSessionKey,
    force: process.argv.includes('--force'),
  })
  if (result.applied) {
    console.log(`Shared Yandex OAuth client saved (source=${result.source}).`)
  } else if (result.source === 'already-configured') {
    console.log(
      'Shared Yandex OAuth client already configured (use --force to overwrite).',
    )
  } else {
    console.error('Failed to apply shared OAuth credentials.')
    process.exit(3)
  }
} finally {
  db.close()
}
