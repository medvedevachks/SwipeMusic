/**
 * VK-MUSIC-02 — изолированный DEV-probe.
 *
 * Правила:
 * - только собственный VK_ACCESS_TOKEN (+ опционально свой VK_CLIENT_ID);
 * - без чужих client_id, без логина/пароля VK, без скачивания файлов;
 * - без моков: PASS только при реальном ответе API с треками и URL.
 *
 * Usage:
 *   node probe.mjs
 *   # или с env из poc/vk-music-api/.env (не коммитить)
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertAllowedClientId } from './forbiddenClients.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ARTIFACTS = join(__dirname, 'artifacts')
const API = 'https://api.vk.com/method'
const API_VERSION = process.env.VK_API_VERSION?.trim() || '5.199'
const SEARCH_QUERY = process.env.VK_POC_QUERY?.trim() || 'test'

function loadDotEnv() {
  const path = join(__dirname, '.env')
  if (!existsSync(path)) {
    return
  }
  const text = readFileSync(path, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    if (!(key in process.env) || process.env[key] === '') {
      process.env[key] = value
    }
  }
}

function redactToken(value) {
  if (typeof value !== 'string' || value.length < 12) {
    return value ? '[redacted]' : null
  }
  return `${value.slice(0, 4)}…${value.slice(-4)} (len=${value.length})`
}

function summarizeAudioItem(item) {
  if (!item || typeof item !== 'object') return null
  const url = typeof item.url === 'string' ? item.url : ''
  return {
    id: item.id ?? null,
    owner_id: item.owner_id ?? null,
    artist: item.artist ?? null,
    title: item.title ?? null,
    duration: item.duration ?? null,
    hasUrl: Boolean(url),
    urlHost: url ? safeHost(url) : null,
    urlLooksExpiredParam: url.includes('ex=') || url.includes('expire='),
  }
}

function safeHost(url) {
  try {
    return new URL(url).host
  } catch {
    return null
  }
}

async function vkMethod(method, token, params = {}) {
  const body = new URLSearchParams({
    access_token: token,
    v: API_VERSION,
    ...Object.fromEntries(
      Object.entries(params).map(([k, v]) => [k, String(v)]),
    ),
  })
  const response = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
  })
  const text = await response.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return {
      httpStatus: response.status,
      parseError: true,
      rawPreview: text.slice(0, 200),
    }
  }
  return { httpStatus: response.status, ...json }
}

function writeArtifact(name, data) {
  mkdirSync(ARTIFACTS, { recursive: true })
  const path = join(ARTIFACTS, name)
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return path
}

async function main() {
  loadDotEnv()

  const token = process.env.VK_ACCESS_TOKEN?.trim() || ''
  const clientId = process.env.VK_CLIENT_ID?.trim() || ''
  const clientCheck = assertAllowedClientId(clientId)

  const result = {
    task: 'VK-MUSIC-02',
    startedAt: new Date().toISOString(),
    apiVersion: API_VERSION,
    query: SEARCH_QUERY,
    credentials: {
      hasToken: Boolean(token),
      tokenPreview: token ? redactToken(token) : null,
      clientId: clientCheck.clientId,
      clientAllowed: clientCheck.ok,
      clientBlockReason: clientCheck.ok ? null : clientCheck.reason,
    },
    steps: {},
    verdict: {
      search: 'NOT_RUN',
      metadata: 'NOT_RUN',
      browserPlayableUrl: 'NOT_RUN',
      overall: 'BLOCKED',
      reason: null,
    },
    nextUserActions: [],
  }

  if (!clientCheck.ok) {
    result.verdict.overall = 'BLOCKED_FOREIGN_CLIENT'
    result.verdict.reason = clientCheck.message
    result.verdict.search = 'BLOCKED'
    result.verdict.metadata = 'BLOCKED'
    result.verdict.browserPlayableUrl = 'BLOCKED'
    writeArtifact('result.json', result)
    console.error(result.verdict.reason)
    process.exitCode = 3
    return
  }

  if (!token) {
    result.verdict.overall = 'BLOCKED_NO_CREDENTIALS'
    result.verdict.reason =
      'Нет VK_ACCESS_TOKEN. Нужен токен собственного приложения (VK ID Standalone), не Kate/VK Android и не пароль VK.'
    result.verdict.search = 'BLOCKED'
    result.verdict.metadata = 'BLOCKED'
    result.verdict.browserPlayableUrl = 'BLOCKED'
    result.nextUserActions = [
      'Создайте Standalone-приложение в VK ID: https://id.vk.ru/about/business',
      'Получите user access token только для своего client_id (Implicit/OAuth своего приложения).',
      'Запишите в poc/vk-music-api/.env: VK_ACCESS_TOKEN=... и VK_CLIENT_ID=<ваш id>.',
      'Не используйте client_id 2685278 / 2274003 и не передавайте логин/пароль VK в Swipe.',
      'Снова: node probe.mjs',
    ]
    writeArtifact('result.json', result)
    console.error(result.verdict.reason)
    console.error('\nNext:')
    for (const step of result.nextUserActions) {
      console.error(`- ${step}`)
    }
    process.exitCode = 2
    return
  }

  // 1) Профиль — доказывает, что токен живой (не music).
  const profile = await vkMethod('users.get', token, {
    fields: 'photo_50',
  })
  result.steps.usersGet = sanitizeVkPayload(profile)
  const profileOk =
    Array.isArray(profile.response) && profile.response.length > 0
  if (!profileOk) {
    result.verdict.overall = 'BLOCKED_TOKEN_INVALID'
    result.verdict.reason =
      'users.get не вернул профиль — токен недействителен или отозван.'
    result.verdict.search = 'BLOCKED'
    result.verdict.metadata = 'BLOCKED'
    result.verdict.browserPlayableUrl = 'BLOCKED'
    writeArtifact('result.json', result)
    process.exitCode = 4
    return
  }

  // 2) Поиск — ключевое доказательство music access.
  const search = await vkMethod('audio.search', token, {
    q: SEARCH_QUERY,
    count: 5,
    sort: 2,
    auto_complete: 0,
  })
  result.steps.audioSearch = sanitizeVkPayload(search, { summarizeItems: true })

  const searchError = search.error
  const searchItems = search.response?.items
  if (searchError) {
    result.verdict.search = 'FAIL'
    result.verdict.metadata = 'FAIL'
    result.verdict.browserPlayableUrl = 'FAIL'
    result.verdict.overall = 'BLOCKED_AUDIO_API'
    result.verdict.reason = `audio.search error ${searchError.error_code}: ${searchError.error_msg}`
    // Дополнительно audio.get для полноты артефакта.
    const owned = await vkMethod('audio.get', token, { count: 3 })
    result.steps.audioGet = sanitizeVkPayload(owned, { summarizeItems: true })
    writeArtifact('result.json', result)
    process.exitCode = 5
    return
  }

  if (!Array.isArray(searchItems) || searchItems.length === 0) {
    result.verdict.search = 'FAIL_EMPTY'
    result.verdict.overall = 'BLOCKED_EMPTY_SEARCH'
    result.verdict.reason =
      'audio.search ответил без error, но items пуст — для PASS нужны треки.'
    writeArtifact('result.json', result)
    process.exitCode = 6
    return
  }

  result.verdict.search = 'PASS'
  const first = searchItems[0]
  const meta = summarizeAudioItem(first)
  result.steps.firstTrack = meta
  result.verdict.metadata =
    meta?.artist && meta?.title ? 'PASS' : 'FAIL_INCOMPLETE_METADATA'

  // 3) URL для браузерного <audio> — без скачивания файла.
  if (!meta?.hasUrl) {
    result.verdict.browserPlayableUrl = 'FAIL_NO_URL'
    result.verdict.overall = 'BLOCKED_NO_STREAM_URL'
    result.verdict.reason =
      'Метаданные есть, но url отсутствует — воспроизведение в браузере невозможно.'
    writeArtifact('result.json', result)
    process.exitCode = 7
    return
  }

  // HEAD/Range probe — не сохраняем тело.
  let playProbe = { ok: false }
  try {
    const head = await fetch(first.url, {
      method: 'GET',
      headers: { Range: 'bytes=0-1' },
      redirect: 'follow',
    })
    playProbe = {
      ok: head.ok || head.status === 206,
      status: head.status,
      contentType: head.headers.get('content-type'),
      // не читаем и не пишем body на диск
    }
    // drain minimally then cancel
    void head.body?.cancel?.()
  } catch (error) {
    playProbe = {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  result.steps.streamProbe = playProbe
  result.verdict.browserPlayableUrl = playProbe.ok ? 'PASS' : 'FAIL_STREAM_HTTP'

  if (result.verdict.metadata === 'PASS' && playProbe.ok) {
    result.verdict.overall = 'PASS_SEARCH_AND_PLAY_PROBE'
    result.verdict.reason =
      'Реальный audio.search + метаданные + HTTP-доступность stream URL (файл не скачивался).'
    process.exitCode = 0
  } else {
    result.verdict.overall = 'BLOCKED_PLAYBACK'
    result.verdict.reason =
      'Поиск/метаданные частично ок, но stream URL недоступен для браузера.'
    process.exitCode = 8
  }

  writeArtifact('result.json', result)
  console.log(JSON.stringify(result.verdict, null, 2))
}

function sanitizeVkPayload(payload, options = {}) {
  if (!payload || typeof payload !== 'object') return payload
  const out = {
    httpStatus: payload.httpStatus ?? null,
  }
  if (payload.error) {
    out.error = {
      error_code: payload.error.error_code,
      error_msg: payload.error.error_msg,
    }
    return out
  }
  if (payload.parseError) {
    out.parseError = true
    out.rawPreview = payload.rawPreview
    return out
  }
  if (Array.isArray(payload.response)) {
    out.responseType = 'array'
    out.count = payload.response.length
    if (options.summarizeItems) {
      out.items = payload.response.slice(0, 5).map(summarizeAudioItem)
    } else {
      out.sample = payload.response.slice(0, 1).map((u) => ({
        id: u.id ?? null,
        first_name: u.first_name ?? null,
      }))
    }
    return out
  }
  if (payload.response && typeof payload.response === 'object') {
    out.responseType = 'object'
    out.count = payload.response.count ?? null
    const items = payload.response.items
    if (Array.isArray(items) && options.summarizeItems) {
      out.items = items.slice(0, 5).map(summarizeAudioItem)
    }
    return out
  }
  out.keys = Object.keys(payload)
  return out
}

main().catch((error) => {
  const failed = {
    task: 'VK-MUSIC-02',
    overall: 'BLOCKED_EXCEPTION',
    reason: error instanceof Error ? error.message : String(error),
  }
  writeArtifact('result.json', failed)
  console.error(failed)
  process.exitCode = 1
})
