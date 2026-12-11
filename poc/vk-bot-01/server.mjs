/**
 * VK-BOT-01 DEV server — Node.js http (Swipe-style), not FastAPI.
 * Serves minimal search + Play UI. Token only from local .env.
 * Never logs signed audio URLs.
 */
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join, extname } from 'node:path'
import { loadPocEnv, pocRoot } from './lib/loadEnv.mjs'
import { createVkApi } from './lib/vkApi.mjs'
import { summarizeTrack, summarizePlaylist, redactToken } from './lib/sanitize.mjs'

loadPocEnv()

const PORT = Number(process.env.VK_BOT_POC_PORT || 8795)
const token = process.env.VK_ACCESS_TOKEN?.trim() || ''
const apiVersion = process.env.VK_API_VERSION?.trim() || '5.199'
const api = createVkApi({ token, apiVersion })
const publicDir = join(pocRoot(), 'public')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function requireToken(res) {
  if (!token) {
    sendJson(res, 503, {
      error: 'NO_TOKEN',
      message:
        'Задайте VK_ACCESS_TOKEN в poc/vk-bot-01/.env (разрешённый токен). vkhost/Android UA не поддерживаются.',
    })
    return false
  }
  return true
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/status') {
    sendJson(res, 200, {
      task: 'VK-BOT-01',
      hasToken: Boolean(token),
      tokenPreview: token ? redactToken(token) : null,
      apiVersion,
      policy: {
        noOfficialClientSpoof: true,
        noPasswordGrant: true,
      },
    })
    return
  }

  if (url.pathname === '/api/search' && req.method === 'GET') {
    if (!requireToken(res)) return
    const q = (url.searchParams.get('q') || '').trim()
    if (!q) {
      sendJson(res, 400, { error: 'EMPTY_QUERY' })
      return
    }
    const data = await api.audioSearch(q, 12)
    if (data.error) {
      sendJson(res, 502, {
        error: 'VK_API',
        error_code: data.error.error_code,
        error_msg: data.error.error_msg,
      })
      return
    }
    const items = Array.isArray(data.response?.items)
      ? data.response.items.map(summarizeTrack)
      : []
    sendJson(res, 200, {
      count: data.response?.count ?? items.length,
      items,
    })
    return
  }

  if (url.pathname === '/api/library' && req.method === 'GET') {
    if (!requireToken(res)) return
    const profile = await api.usersGet()
    if (
      profile.error ||
      !Array.isArray(profile.response) ||
      !profile.response[0]
    ) {
      sendJson(res, 502, {
        error: 'VK_API',
        ...(profile.error
          ? {
              error_code: profile.error.error_code,
              error_msg: profile.error.error_msg,
            }
          : { error_msg: 'users.get failed' }),
      })
      return
    }
    const ownerId = profile.response[0].id
    const owned = await api.audioGet(20)
    const playlists = await api.audioGetPlaylists(ownerId, 20)
    sendJson(res, 200, {
      favorites: owned.error
        ? {
            error_code: owned.error.error_code,
            error_msg: owned.error.error_msg,
          }
        : {
            count: owned.response?.count ?? null,
            items: (owned.response?.items || []).map(summarizeTrack),
          },
      playlists: playlists.error
        ? {
            error_code: playlists.error.error_code,
            error_msg: playlists.error.error_msg,
          }
        : {
            count: playlists.response?.count ?? null,
            items: (playlists.response?.items || []).map(summarizePlaylist),
          },
    })
    return
  }

  const streamMatch = url.pathname.match(/^\/api\/track\/(-?\d+_\d+)\/stream$/)
  if (streamMatch && req.method === 'GET') {
    if (!requireToken(res)) return
    const trackId = streamMatch[1]
    const byId = await api.audioGetById(trackId)
    if (byId.error) {
      sendJson(res, 502, {
        error: 'VK_API',
        error_code: byId.error.error_code,
        error_msg: byId.error.error_msg,
      })
      return
    }
    const item = Array.isArray(byId.response)
      ? byId.response[0]
      : byId.response?.items?.[0]
    const audioUrl = item && typeof item.url === 'string' ? item.url : ''
    if (!audioUrl) {
      sendJson(res, 404, { error: 'NO_STREAM_URL', trackId })
      return
    }
    // Proxy bytes so browser <audio> is same-origin; do not log URL.
    const range = req.headers.range
    const upstream = await fetch(audioUrl, {
      headers: range ? { Range: range } : undefined,
      redirect: 'follow',
    })
    const headers = {
      'Cache-Control': 'no-store',
      'Content-Type':
        upstream.headers.get('content-type') || 'audio/mpeg',
    }
    const len = upstream.headers.get('content-length')
    if (len) headers['Content-Length'] = len
    const cr = upstream.headers.get('content-range')
    if (cr) headers['Content-Range'] = cr
    const ar = upstream.headers.get('accept-ranges')
    if (ar) headers['Accept-Ranges'] = ar
    res.writeHead(upstream.status, headers)
    if (!upstream.body) {
      res.end()
      return
    }
    const reader = upstream.body.getReader()
    const pump = async () => {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!res.write(Buffer.from(value))) {
          await new Promise((resolve) => res.once('drain', resolve))
        }
      }
      res.end()
    }
    pump().catch(() => {
      try {
        res.end()
      } catch {
        /* ignore */
      }
    })
    return
  }

  sendJson(res, 404, { error: 'NOT_FOUND' })
}

function serveStatic(res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname
  if (rel.includes('..')) {
    res.writeHead(400)
    res.end('bad path')
    return
  }
  const filePath = join(publicDir, rel)
  if (!existsSync(filePath)) {
    res.writeHead(404)
    res.end('not found')
    return
  }
  const data = readFileSync(filePath)
  res.writeHead(200, {
    'Content-Type': MIME[extname(filePath)] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  })
  res.end(data)
}

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`)
  if (url.pathname.startsWith('/api/')) {
    void handleApi(req, res, url).catch((error) => {
      console.error('[vk-bot-01]', error instanceof Error ? error.name : 'Error')
      if (!res.headersSent) sendJson(res, 500, { error: 'INTERNAL' })
    })
    return
  }
  serveStatic(res, url.pathname)
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`VK-BOT-01 DEV http://127.0.0.1:${PORT}/`)
  console.log(`token: ${token ? redactToken(token) : 'MISSING'}`)
})
