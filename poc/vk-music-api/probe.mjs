/**
 * VK-MUSIC-02 — изолированный DEV-probe (опциональный).
 *
 * Важно:
 * - отсутствие VK_ACCESS_TOKEN ≠ доказательство недоступности VK Music;
 * - стандартный VK ID / Standalone token не даёт audio scope — создавать
 *   приложение «ради проверки» бессмысленно;
 * - HTTP Range к stream URL ≠ browser playback;
 * - без обхода auth (нет password grant, нет чужих клиентских секретов).
 *
 * Usage: node probe.mjs
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ARTIFACTS = join(__dirname, 'artifacts')
const API = 'https://api.vk.com/method'
const API_VERSION = process.env.VK_API_VERSION?.trim() || '5.199'
const SEARCH_QUERY = process.env.VK_POC_QUERY?.trim() || 'test'

function loadDotEnv() {
  const path = join(__dirname, '.env')
  if (!existsSync(path)) return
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

function emptyVerdict() {
  return {
    search: 'NOT_RUN',
    metadata: 'NOT_RUN',
    /** HTTP Reachability of stream URL (Range/GET). Not browser playback. */
    httpStreamReachable: 'NOT_RUN',
    /** Real in-browser <audio>/MSE play — never claimed from this Node probe. */
    browserPlayback: 'NOT_PROBED',
    overall: 'INCONCLUSIVE',
    reason: null,
  }
}

async function main() {
  loadDotEnv()

  const token = process.env.VK_ACCESS_TOKEN?.trim() || ''

  const result = {
    task: 'VK-MUSIC-02',
    startedAt: new Date().toISOString(),
    apiVersion: API_VERSION,
    query: SEARCH_QUERY,
    credentials: {
      hasToken: Boolean(token),
      tokenPreview: token ? redactToken(token) : null,
      note:
        'Origin of the token (which OAuth client issued it) cannot be proven from env. VK_CLIENT_ID is not checked.',
    },
    steps: {},
    verdict: emptyVerdict(),
    interpretation: {
      noTokenMeans:
        'INCONCLUSIVE — probe not executed. Does NOT prove VK Music is unavailable.',
      standardVkIdTokenMeans:
        'Expected to lack audio scope; creating a VK ID app just to re-check is not required.',
    },
  }

  if (!token) {
    result.verdict.overall = 'INCONCLUSIVE_NO_TOKEN'
    result.verdict.reason =
      'VK_ACCESS_TOKEN не задан. Probe не запускался. Это не доказательство недоступности VK Music и не требование создать VK ID приложение.'
    writeArtifact('result.json', result)
    console.log(JSON.stringify(result.verdict, null, 2))
    console.log(
      '\nNote: без токена с реальным audio access вывод по music API остаётся inconclusive. См. CONCLUSIONS.md',
    )
    process.exitCode = 0
    return
  }

  const profile = await vkMethod('users.get', token, { fields: 'photo_50' })
  result.steps.usersGet = sanitizeVkPayload(profile)
  const profileOk =
    Array.isArray(profile.response) && profile.response.length > 0
  if (!profileOk) {
    result.verdict.overall = 'TOKEN_INVALID'
    result.verdict.reason =
      'users.get не вернул профиль — токен недействителен или отозван.'
    result.verdict.search = 'NOT_RUN'
    writeArtifact('result.json', result)
    process.exitCode = 4
    return
  }

  const search = await vkMethod('audio.search', token, {
    q: SEARCH_QUERY,
    count: 5,
    sort: 2,
    auto_complete: 0,
  })
  result.steps.audioSearch = sanitizeVkPayload(search, { summarizeItems: true })

  if (search.error) {
    result.verdict.search = 'FAIL'
    result.verdict.metadata = 'FAIL'
    result.verdict.httpStreamReachable = 'NOT_RUN'
    result.verdict.browserPlayback = 'NOT_PROBED'
    result.verdict.overall = 'AUDIO_API_DENIED'
    result.verdict.reason = `audio.search error ${search.error.error_code}: ${search.error.error_msg}`
    const owned = await vkMethod('audio.get', token, { count: 3 })
    result.steps.audioGet = sanitizeVkPayload(owned, { summarizeItems: true })
    writeArtifact('result.json', result)
    console.log(JSON.stringify(result.verdict, null, 2))
    process.exitCode = 5
    return
  }

  const searchItems = search.response?.items
  if (!Array.isArray(searchItems) || searchItems.length === 0) {
    result.verdict.search = 'FAIL_EMPTY'
    result.verdict.overall = 'AUDIO_SEARCH_EMPTY'
    result.verdict.reason =
      'audio.search без error, но items пуст — для search PASS нужны треки.'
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

  if (!meta?.hasUrl) {
    result.verdict.httpStreamReachable = 'FAIL_NO_URL'
    result.verdict.browserPlayback = 'NOT_PROBED'
    result.verdict.overall = 'SEARCH_OK_NO_STREAM_URL'
    result.verdict.reason =
      'Метаданные есть, url отсутствует. Browser playback не проверялся.'
    writeArtifact('result.json', result)
    process.exitCode = 7
    return
  }

  // HTTP reachability only — NOT browser playback.
  let httpProbe = { reachable: false }
  try {
    const head = await fetch(first.url, {
      method: 'GET',
      headers: { Range: 'bytes=0-1' },
      redirect: 'follow',
    })
    httpProbe = {
      reachable: head.ok || head.status === 206,
      status: head.status,
      contentType: head.headers.get('content-type'),
    }
    void head.body?.cancel?.()
  } catch (error) {
    httpProbe = {
      reachable: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  result.steps.httpStreamProbe = httpProbe
  result.verdict.httpStreamReachable = httpProbe.reachable
    ? 'HTTP_OK'
    : 'HTTP_FAIL'
  result.verdict.browserPlayback = 'NOT_PROBED'

  if (result.verdict.metadata === 'PASS' && httpProbe.reachable) {
    result.verdict.overall = 'SEARCH_AND_HTTP_OK'
    result.verdict.reason =
      'audio.search + метаданные + HTTP-доступность URL. Browser playback отдельно (нужен браузерный harness).'
    process.exitCode = 0
  } else if (result.verdict.metadata === 'PASS') {
    result.verdict.overall = 'SEARCH_OK_HTTP_FAIL'
    result.verdict.reason =
      'Поиск/метаданные ок, HTTP к URL не прошёл. Browser playback не проверялся.'
    process.exitCode = 8
  } else {
    result.verdict.overall = 'PARTIAL'
    result.verdict.reason = 'Неполный набор метаданных при наличии items.'
    process.exitCode = 9
  }

  writeArtifact('result.json', result)
  console.log(JSON.stringify(result.verdict, null, 2))
}

function sanitizeVkPayload(payload, options = {}) {
  if (!payload || typeof payload !== 'object') return payload
  const out = { httpStatus: payload.httpStatus ?? null }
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
    overall: 'PROBE_EXCEPTION',
    reason: error instanceof Error ? error.message : String(error),
  }
  writeArtifact('result.json', failed)
  console.error(failed)
  process.exitCode = 1
})
