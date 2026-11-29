/**
 * DEV-only: читает защищённый `.data/yandex-oauth.dev.env` (или env)
 * и сохраняет oauth-app для пользователя через API.
 * Не печатает секреты. Пароль только через скрытый ввод (не CLI).
 *
 * Usage:
 *   node server/scripts/applyDevYandexOauth.mjs \
 *     --base http://127.0.0.1:8791 --email a@example.com
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stdin as input, stdout as output } from 'node:process'
import readline from 'node:readline'

function parseArgs(argv) {
  const out = { base: 'http://127.0.0.1:8791', email: '' }
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i]
    const value = argv[i + 1]
    if (key === '--password') {
      console.error('Do not pass --password on the CLI; use the hidden prompt')
      process.exit(2)
    }
    if (key === '--base' && value) {
      out.base = value
      i += 1
    } else if (key === '--email' && value) {
      out.email = value
      i += 1
    }
  }
  return out
}

function parseEnvFile(raw) {
  const out = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    out[trimmed.slice(0, eq).trim()] = value
  }
  return out
}

function loadCredentials() {
  const fromEnvId = process.env.YANDEX_DEV_OAUTH_CLIENT_ID?.trim() ?? ''
  const fromEnvSecret = process.env.YANDEX_DEV_OAUTH_CLIENT_SECRET?.trim() ?? ''
  if (fromEnvId && fromEnvSecret) {
    return {
      source: 'env',
      clientId: fromEnvId,
      clientSecret: fromEnvSecret,
      scope: process.env.YANDEX_DEV_OAUTH_SCOPE?.trim() || undefined,
    }
  }
  const filePath = join(process.cwd(), '.data', 'yandex-oauth.dev.env')
  if (!existsSync(filePath)) {
    return null
  }
  const parsed = parseEnvFile(readFileSync(filePath, 'utf8'))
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
    source: 'file',
    clientId,
    clientSecret,
    ...(scope ? { scope } : {}),
  }
}

/** Скрытый ввод пароля: без эха, без логирования значения. */
function promptHidden(label) {
  return new Promise((resolve, reject) => {
    if (!input.isTTY || typeof input.setRawMode !== 'function') {
      reject(new Error('Need an interactive TTY for hidden password input'))
      return
    }
    output.write(label)
    input.setRawMode(true)
    input.resume()
    input.setEncoding('utf8')
    let value = ''
    const onData = (chunk) => {
      const chars = String(chunk)
      for (const char of chars) {
        if (char === '\n' || char === '\r' || char === '\u0004') {
          cleanup()
          output.write('\n')
          resolve(value)
          return
        }
        if (char === '\u0003') {
          cleanup()
          output.write('\n')
          reject(new Error('interrupted'))
          return
        }
        if (char === '\u007f' || char === '\b') {
          value = value.slice(0, -1)
          continue
        }
        if (char < ' ' && char !== '\t') {
          continue
        }
        value += char
      }
    }
    const cleanup = () => {
      input.off('data', onData)
      input.setRawMode(false)
      input.pause()
    }
    input.on('data', onData)
  })
}

async function promptEmailIfNeeded(current) {
  if (current) {
    return current
  }
  const rl = readline.createInterface({ input, output })
  try {
    return await new Promise((resolve) => {
      rl.question('Email: ', (answer) => resolve(String(answer ?? '').trim()))
    })
  } finally {
    rl.close()
  }
}

async function main() {
  const args = parseArgs(process.argv)
  const email = await promptEmailIfNeeded(args.email)
  if (!email) {
    console.error('Need --email (or interactive email)')
    process.exit(2)
  }

  const creds = loadCredentials()
  if (!creds) {
    console.error(
      'BLOCKED: missing YANDEX_DEV_OAUTH_* env or .data/yandex-oauth.dev.env',
    )
    process.exit(3)
  }

  let password = await promptHidden('Password: ')
  if (!password) {
    console.error('Password is required')
    process.exit(2)
  }

  let loginRes
  try {
    loginRes = await fetch(`${args.base}/api/auth/login`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Origin: 'http://127.0.0.1:5174',
      },
      body: JSON.stringify({ email, password }),
    })
  } finally {
    password = ''
  }

  const cookie = loginRes.headers.get('set-cookie')?.split(';')[0]
  if (!loginRes.ok || !cookie) {
    console.error(`login failed status=${loginRes.status}`)
    process.exit(4)
  }

  const body = {
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
    ...(creds.scope ? { scope: creds.scope } : {}),
  }
  const saveRes = await fetch(`${args.base}/api/me/providers/yandex/oauth-app`, {
    method: 'PUT',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: 'http://127.0.0.1:5174',
      Cookie: cookie,
    },
    body: JSON.stringify(body),
  })
  const saveJson = await saveRes.json().catch(() => ({}))
  if (!saveRes.ok) {
    console.error(`oauth-app save failed status=${saveRes.status}`)
    process.exit(5)
  }

  const preview =
    typeof saveJson.clientIdPreview === 'string' ? saveJson.clientIdPreview : '?'
  console.log(
    `ok source=${creds.source} configured=${saveJson.configured === true} preview=${preview}`,
  )
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : 'failed'
  console.error(message.includes('password') ? 'failed' : message)
  process.exit(1)
})
