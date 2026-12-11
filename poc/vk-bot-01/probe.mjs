/**
 * VK-BOT-01 — three scenarios against api.vk.com via Node (Swipe-style).
 * Does not copy TraftG FastAPI/MongoDB. Does not spoof official VK clients.
 *
 * Usage: node probe.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadPocEnv, pocRoot } from './lib/loadEnv.mjs'
import {
  redactToken,
  sanitizeVkPayload,
  summarizePlaylist,
  summarizeTrack,
} from './lib/sanitize.mjs'
import { createVkApi } from './lib/vkApi.mjs'

const ARTIFACTS = join(pocRoot(), 'artifacts')

function writeResult(data) {
  mkdirSync(ARTIFACTS, { recursive: true })
  const path = join(ARTIFACTS, 'result.json')
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return path
}

async function probeHttpStream(url) {
  if (!url) return { reachable: false, reason: 'NO_URL' }
  try {
    const head = await fetch(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-1' },
      redirect: 'follow',
    })
    void head.body?.cancel?.()
    return {
      reachable: head.ok || head.status === 206,
      status: head.status,
      contentType: head.headers.get('content-type'),
    }
  } catch (error) {
    return {
      reachable: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

async function main() {
  loadPocEnv()
  const token = process.env.VK_ACCESS_TOKEN?.trim() || ''
  const apiVersion = process.env.VK_API_VERSION?.trim() || '5.199'
  const query = process.env.VK_POC_QUERY?.trim() || 'test'
  const api = createVkApi({ token, apiVersion })

  const result = {
    task: 'VK-BOT-01',
    startedAt: new Date().toISOString(),
    apiVersion,
    query,
    policy: {
      noPasswordGrant: true,
      noForeignOauthClients: true,
      noOfficialClientSpoof: true,
      referenceRejected:
        'TraftG/vk-music-bot-api uses vkhost Admin + VKAndroidApp UA — not used here',
      stack: 'Node.js (poc server), not FastAPI/MongoDB',
    },
    credentials: {
      hasToken: Boolean(token),
      tokenPreview: token ? redactToken(token) : null,
    },
    scenarios: {
      search: { status: 'NOT_RUN' },
      getByIdPlayback: { status: 'NOT_RUN', browserPlayback: 'NOT_PROBED' },
      favoritesAndPlaylists: { status: 'NOT_RUN' },
    },
    steps: {},
    overall: 'INCONCLUSIVE',
  }

  // Baseline: unauthenticated call always recorded for real error codes.
  const noTokenApi = createVkApi({ token: '', apiVersion })
  const unauth = await noTokenApi.audioSearch(query, 1)
  result.steps.unauthenticatedAudioSearch = sanitizeVkPayload(unauth)

  if (!token) {
    result.scenarios.search.status = 'INCONCLUSIVE_NO_TOKEN'
    result.scenarios.getByIdPlayback.status = 'INCONCLUSIVE_NO_TOKEN'
    result.scenarios.favoritesAndPlaylists.status = 'INCONCLUSIVE_NO_TOKEN'
    result.overall = 'INCONCLUSIVE_NO_TOKEN'
    result.reason =
      'VK_ACCESS_TOKEN не задан в poc/vk-bot-01/.env. Без разрешённого токена сценарии 1–3 не исполнялись. unauthenticatedAudioSearch зафиксирован.'
    writeResult(result)
    console.log(JSON.stringify({ overall: result.overall, scenarios: result.scenarios, unauth: result.steps.unauthenticatedAudioSearch }, null, 2))
    return
  }

  const profile = await api.usersGet()
  result.steps.usersGet = sanitizeVkPayload(profile)
  const profileOk =
    Array.isArray(profile.response) && profile.response.length > 0
  if (!profileOk) {
    result.overall = 'TOKEN_INVALID'
    result.reason = 'users.get не вернул профиль'
    result.scenarios.search.status = 'NOT_RUN'
    result.scenarios.getByIdPlayback.status = 'NOT_RUN'
    result.scenarios.favoritesAndPlaylists.status = 'NOT_RUN'
    if (profile.error) {
      result.scenarios.search.status = 'FAIL'
      result.scenarios.search.error = profile.error
    }
    writeResult(result)
    console.log(JSON.stringify({ overall: result.overall, steps: result.steps }, null, 2))
    process.exitCode = 4
    return
  }

  const ownerId = profile.response[0].id
  result.credentials.userId = ownerId

  // --- Scenario 1: search ---
  const search = await api.audioSearch(query, 8)
  result.steps.audioSearch = sanitizeVkPayload(search, { summarizeItems: true })
  if (search.error) {
    result.scenarios.search = {
      status: 'FAIL',
      error_code: search.error.error_code,
      error_msg: search.error.error_msg,
    }
  } else {
    const items = search.response?.items
    if (!Array.isArray(items) || items.length === 0) {
      result.scenarios.search = { status: 'FAIL_EMPTY' }
    } else {
      const sample = items.slice(0, 5).map(summarizeTrack)
      const metaOk = sample.every((t) => t?.title && t?.artist)
      const covers = sample.filter((t) => t?.hasCover).length
      result.scenarios.search = {
        status: metaOk ? 'PASS' : 'FAIL_INCOMPLETE_METADATA',
        count: search.response.count ?? items.length,
        sample,
        coversPresent: covers,
      }
    }
  }

  // --- Scenario 2: getById + HTTP stream (browser separately) ---
  let trackId = null
  if (result.scenarios.search.status === 'PASS') {
    trackId = result.scenarios.search.sample[0]?.externalId
  }
  if (!trackId && !search.error) {
    // try owned audios for an id
    const ownedProbe = await api.audioGet(3)
    const ownedItems = ownedProbe.response?.items
    if (Array.isArray(ownedItems) && ownedItems[0]) {
      trackId = `${ownedItems[0].owner_id}_${ownedItems[0].id}`
    }
  }

  if (!trackId) {
    result.scenarios.getByIdPlayback = {
      status: result.scenarios.search.status === 'FAIL' ? 'FAIL_UPSTREAM' : 'FAIL_NO_ID',
      browserPlayback: 'NOT_PROBED',
      note: 'Нет track id для audio.getById',
    }
  } else {
    const byId = await api.audioGetById(trackId)
    result.steps.audioGetById = sanitizeVkPayload(byId, { summarizeItems: true })
    if (byId.error) {
      result.scenarios.getByIdPlayback = {
        status: 'FAIL',
        error_code: byId.error.error_code,
        error_msg: byId.error.error_msg,
        browserPlayback: 'NOT_PROBED',
      }
    } else {
      const item = Array.isArray(byId.response)
        ? byId.response[0]
        : byId.response?.items?.[0]
      const meta = summarizeTrack(item)
      result.steps.getByIdTrack = meta
      if (!meta?.hasUrl) {
        result.scenarios.getByIdPlayback = {
          status: 'FAIL_NO_URL',
          browserPlayback: 'NOT_PROBED',
          track: meta,
        }
      } else {
        const http = await probeHttpStream(item.url)
        result.steps.httpStreamProbe = http
        result.scenarios.getByIdPlayback = {
          status: http.reachable ? 'PASS_HTTP' : 'FAIL_HTTP',
          browserPlayback: 'NOT_PROBED',
          note:
            'Node HTTP Range ≠ browser <audio>. Browser check: open DEV UI Play on poc server.',
          track: meta,
          http,
        }
      }
    }
  }

  // --- Scenario 3: favorites (audio.get) + playlists ---
  const owned = await api.audioGet(10)
  result.steps.audioGet = sanitizeVkPayload(owned, { summarizeItems: true })
  const playlists = await api.audioGetPlaylists(ownerId, 10)
  result.steps.audioGetPlaylists = (() => {
    if (playlists.error) {
      return {
        httpStatus: playlists.httpStatus,
        error: {
          error_code: playlists.error.error_code,
          error_msg: playlists.error.error_msg,
        },
      }
    }
    const items = playlists.response?.items
    return {
      httpStatus: playlists.httpStatus,
      count: playlists.response?.count ?? (Array.isArray(items) ? items.length : null),
      items: Array.isArray(items)
        ? items.slice(0, 5).map(summarizePlaylist)
        : [],
    }
  })()

  const favOk =
    !owned.error &&
    Array.isArray(owned.response?.items) &&
    owned.response.items.length > 0
  const plOk =
    !playlists.error &&
    Array.isArray(playlists.response?.items)

  if (owned.error && playlists.error) {
    result.scenarios.favoritesAndPlaylists = {
      status: 'FAIL',
      audioGet: owned.error,
      audioGetPlaylists: playlists.error,
    }
  } else if (favOk || plOk) {
    result.scenarios.favoritesAndPlaylists = {
      status: favOk && plOk ? 'PASS' : 'PARTIAL',
      favoritesCount: owned.response?.count ?? owned.response?.items?.length ?? null,
      playlistsCount: playlists.response?.count ?? null,
      favoritesSample: (owned.response?.items || []).slice(0, 3).map(summarizeTrack),
      playlistsSample: (playlists.response?.items || [])
        .slice(0, 3)
        .map(summarizePlaylist),
      errors: {
        audioGet: owned.error || null,
        audioGetPlaylists: playlists.error || null,
      },
    }
  } else {
    result.scenarios.favoritesAndPlaylists = {
      status: 'FAIL_EMPTY_OR_DENIED',
      audioGet: owned.error || { empty: true },
      audioGetPlaylists: playlists.error || { empty: true },
    }
  }

  const s1 = result.scenarios.search.status
  const s2 = result.scenarios.getByIdPlayback.status
  const s3 = result.scenarios.favoritesAndPlaylists.status
  if (s1 === 'PASS' && (s2 === 'PASS_HTTP' || s2 === 'PASS') && (s3 === 'PASS' || s3 === 'PARTIAL')) {
    result.overall = 'PARTIAL_OK_NEEDS_BROWSER_PLAY'
  } else if (s1 === 'FAIL' || s2 === 'FAIL' || s3 === 'FAIL') {
    result.overall = 'AUDIO_API_DENIED_OR_FAIL'
  } else {
    result.overall = 'PARTIAL'
  }
  result.reason = `search=${s1}; getById=${s2}; library=${s3}`

  writeResult(result)
  console.log(
    JSON.stringify(
      {
        overall: result.overall,
        reason: result.reason,
        scenarios: result.scenarios,
      },
      null,
      2,
    ),
  )
}

main().catch((error) => {
  const failed = {
    task: 'VK-BOT-01',
    overall: 'PROBE_EXCEPTION',
    reason: error instanceof Error ? error.message : String(error),
  }
  writeResult(failed)
  console.error(failed)
  process.exitCode = 1
})
