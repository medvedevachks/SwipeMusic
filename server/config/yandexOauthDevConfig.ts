import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Защищённая DEV-конфигурация Yandex OAuth.
 * Файл: `.data/yandex-oauth.dev.env` (в .gitignore через `.data/`).
 * Не читать production SQLite и не логировать значения.
 */
export type YandexOauthDevCredentials = {
  clientId: string
  clientSecret: string
  scope?: string
}

const ENV_CLIENT_ID = 'YANDEX_DEV_OAUTH_CLIENT_ID'
const ENV_CLIENT_SECRET = 'YANDEX_DEV_OAUTH_CLIENT_SECRET'
const ENV_SCOPE = 'YANDEX_DEV_OAUTH_SCOPE'

export function yandexOauthDevConfigPath(
  cwd = process.cwd(),
): string {
  return join(cwd, '.data', 'yandex-oauth.dev.env')
}

function parseEnvFile(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const eq = trimmed.indexOf('=')
    if (eq <= 0) {
      continue
    }
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

export function loadYandexOauthDevCredentials(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): YandexOauthDevCredentials | null {
  const fromEnvId = env[ENV_CLIENT_ID]?.trim() ?? ''
  const fromEnvSecret = env[ENV_CLIENT_SECRET]?.trim() ?? ''
  if (fromEnvId && fromEnvSecret) {
    const scope = env[ENV_SCOPE]?.trim()
    return {
      clientId: fromEnvId,
      clientSecret: fromEnvSecret,
      ...(scope ? { scope } : {}),
    }
  }

  const filePath = yandexOauthDevConfigPath(cwd)
  if (!existsSync(filePath)) {
    return null
  }
  let parsed: Record<string, string>
  try {
    parsed = parseEnvFile(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
  const clientId = (parsed.YANDEX_DEV_OAUTH_CLIENT_ID ?? parsed.CLIENT_ID ?? '').trim()
  const clientSecret = (
    parsed.YANDEX_DEV_OAUTH_CLIENT_SECRET ??
    parsed.CLIENT_SECRET ??
    ''
  ).trim()
  if (!clientId || !clientSecret) {
    return null
  }
  const scope = (parsed.YANDEX_DEV_OAUTH_SCOPE ?? parsed.SCOPE ?? '').trim()
  return {
    clientId,
    clientSecret,
    ...(scope ? { scope } : {}),
  }
}

export function describeYandexOauthDevConfigSource(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): 'env' | 'file' | 'missing' {
  if (env[ENV_CLIENT_ID]?.trim() && env[ENV_CLIENT_SECRET]?.trim()) {
    return 'env'
  }
  const filePath = yandexOauthDevConfigPath(cwd)
  if (!existsSync(filePath)) {
    return 'missing'
  }
  try {
    const parsed = parseEnvFile(readFileSync(filePath, 'utf8'))
    const clientId = (parsed.YANDEX_DEV_OAUTH_CLIENT_ID ?? parsed.CLIENT_ID ?? '').trim()
    const clientSecret = (
      parsed.YANDEX_DEV_OAUTH_CLIENT_SECRET ??
      parsed.CLIENT_SECRET ??
      ''
    ).trim()
    return clientId && clientSecret ? 'file' : 'missing'
  } catch {
    return 'missing'
  }
}
