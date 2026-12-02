import type { DatabaseSync } from 'node:sqlite'
import {
  describeYandexOauthDevConfigSource,
  loadYandexOauthDevCredentials,
} from '../config/yandexOauthDevConfig.ts'
import { createYandexOauthAppService } from './yandexOauthApp.ts'

/**
 * DEV/admin: однократно подтянуть общий OAuth-клиент из
 * `.data/yandex-oauth.dev.env` или env, без логирования секретов.
 * Не затирает shared, если уже настроен (если force=false).
 */
export function ensureSharedYandexOauthFromDevConfig(input: {
  db: DatabaseSync
  key: Buffer
  env?: NodeJS.ProcessEnv
  cwd?: string
  force?: boolean
}): {
  applied: boolean
  source: 'env' | 'file' | 'missing' | 'already-configured'
} {
  const source = describeYandexOauthDevConfigSource(input.env, input.cwd)
  const service = createYandexOauthAppService(input.db, input.key)
  if (!input.force && service.sharedCredentials()) {
    return { applied: false, source: 'already-configured' }
  }
  if (source === 'missing') {
    return { applied: false, source: 'missing' }
  }
  const credentials = loadYandexOauthDevCredentials(input.env, input.cwd)
  if (!credentials) {
    return { applied: false, source: 'missing' }
  }
  service.saveShared(credentials)
  return { applied: true, source }
}
