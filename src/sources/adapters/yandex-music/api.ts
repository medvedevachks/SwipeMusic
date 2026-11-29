import { md5Hex } from './md5.ts'
import { pushYandexDevLog } from './devLog.ts'
import {
  parseLikedTrackRefsPayload,
  resolveHydratedTracksForBatch,
} from './likedTracksParse.ts'
import { yandexMusicRequestHeaders } from './requestHeaders.ts'
import type {
  YandexAccountStatus,
  YandexAlbumWithTracks,
  YandexArtistAlbumsPage,
  YandexArtistBrief,
  YandexArtistHit,
  YandexArtistTracksPage,
  YandexDownloadInfo,
  YandexPlaylistShort,
  YandexSearchResponse,
  YandexTrack,
} from './types.ts'

const API_BASE = '/api/yandex-music'
const STREAM_URL_TTL_MS = 45_000
const streamUrlCache = new Map<string, { url: string; at: number }>()

function readStreamCache(trackId: string): string | null {
  const hit = streamUrlCache.get(trackId)
  if (!hit) {
    return null
  }
  if (Date.now() - hit.at > STREAM_URL_TTL_MS) {
    streamUrlCache.delete(trackId)
    return null
  }
  return hit.url
}

function storeStreamCache(trackId: string, url: string): void {
  streamUrlCache.set(trackId, { url, at: Date.now() })
}

export type YandexAuthFailureReason =
  | 'TEMPORARY'
  | 'EXPIRED'
  | 'REVOKED'
  | 'REAUTH_REQUIRED'

export class YandexApiError extends Error {
  readonly status: number
  readonly code: string
  readonly soft: boolean
  readonly reason: YandexAuthFailureReason | null

  constructor(
    message: string,
    status: number,
    code = 'UPSTREAM',
    options?: { soft?: boolean; reason?: YandexAuthFailureReason | null },
  ) {
    super(message)
    this.name = 'YandexApiError'
    this.status = status
    this.code = code
    this.soft = options?.soft === true
    this.reason = options?.reason ?? null
  }
}

type ApiEnvelope<T> = {
  invocationInfo?: unknown
  result?: T
  error?: { name?: string; message?: string }
}

export class YandexMusicApiClient {

  async getAccountStatus(signal?: AbortSignal): Promise<YandexAccountStatus> {
    return this.getJson<YandexAccountStatus>('/account/status', signal)
  }

  async searchTracks(
    query: string,
    options?: { page?: number; pageSize?: number; signal?: AbortSignal },
  ): Promise<{ tracks: YandexTrack[]; total: number }> {
    const params = new URLSearchParams({
      text: query,
      type: 'track',
      page: String(options?.page ?? 0),
      nocorrect: 'false',
    })
    pushYandexDevLog({
      stage: 'request',
      message: 'GET /search',
      detail: `q=${query}`,
    })
    const result = await this.getJson<YandexSearchResponse>(
      `/search?${params.toString()}`,
      options?.signal,
      { logHttp: true },
    )
    const tracks = result.tracks?.results ?? []
    return {
      tracks,
      total: result.tracks?.total ?? tracks.length,
    }
  }

  async searchArtists(
    query: string,
    options?: { page?: number; signal?: AbortSignal },
  ): Promise<{ artists: YandexArtistHit[]; total: number }> {
    const params = new URLSearchParams({
      text: query,
      type: 'artist',
      page: String(options?.page ?? 0),
      nocorrect: 'false',
    })
    pushYandexDevLog({
      stage: 'request',
      message: 'GET /search?type=artist',
      detail: `q=${query};page=${options?.page ?? 0}`,
    })
    const result = await this.getJson<YandexSearchResponse>(
      `/search?${params.toString()}`,
      options?.signal,
      { logHttp: true },
    )
    const artists = result.artists?.results ?? []
    return {
      artists,
      total: result.artists?.total ?? artists.length,
    }
  }

  async getArtistBrief(
    artistId: string,
    signal?: AbortSignal,
  ): Promise<YandexArtistBrief> {
    return this.getJson<YandexArtistBrief>(
      `/artists/${encodeURIComponent(artistId)}/brief-info`,
      signal,
    )
  }

  async getArtistTracksPage(
    artistId: string,
    options?: { page?: number; signal?: AbortSignal },
  ): Promise<YandexArtistTracksPage> {
    const params = new URLSearchParams({
      page: String(options?.page ?? 0),
    })
    return this.getJson<YandexArtistTracksPage>(
      `/artists/${encodeURIComponent(artistId)}/tracks?${params.toString()}`,
      options?.signal,
    )
  }

  async getArtistDirectAlbumsPage(
    artistId: string,
    options?: { page?: number; signal?: AbortSignal },
  ): Promise<YandexArtistAlbumsPage> {
    const params = new URLSearchParams({
      page: String(options?.page ?? 0),
    })
    return this.getJson<YandexArtistAlbumsPage>(
      `/artists/${encodeURIComponent(artistId)}/direct-albums?${params.toString()}`,
      options?.signal,
    )
  }

  async getAlbumWithTracks(
    albumId: string,
    signal?: AbortSignal,
  ): Promise<YandexAlbumWithTracks> {
    return this.getJson<YandexAlbumWithTracks>(
      `/albums/${encodeURIComponent(albumId)}/with-tracks`,
      signal,
    )
  }

  /**
   * Только refs избранного — без гидратации полных треков.
   * Битая схема ответа (нет library/tracks) → ошибка, не пустой список.
   */
  async getLikedTrackRefs(
    userId: number | string,
    signal?: AbortSignal,
  ): Promise<string[]> {
    pushYandexDevLog({
      stage: 'library',
      message: 'GET likes/tracks refs',
      detail: `uid=${userId}`,
    })
    const result = await this.getJson<unknown>(
      `/users/${userId}/likes/tracks`,
      signal,
    )
    const parsed = parseLikedTrackRefsPayload(result)
    if (!parsed.ok) {
      throw new YandexApiError(
        `Liked track refs invalid: ${parsed.reason}`,
        502,
        'INVALID_LIKES_PAYLOAD',
      )
    }
    return parsed.refs
  }

  async getLikedTracks(
    userId: number | string,
    signal?: AbortSignal,
  ): Promise<YandexTrack[]> {
    const ids = await this.getLikedTrackRefs(userId, signal)
    if (ids.length === 0) {
      return []
    }
    return this.getTracksByIds(ids, signal)
  }

  /**
   * Пакетная гидратация треков без накопления всего массива у вызывающего.
   * Невалидный/пустой ответ батча → [] (для MediaIndex и прочих best-effort путей).
   */
  async *iterateTracksByIds(
    ids: readonly string[],
    signal?: AbortSignal,
    chunkSize = 50,
  ): AsyncGenerator<YandexTrack[], void, void> {
    const list = ids.map((item) => item.trim()).filter(Boolean)
    for (let offset = 0; offset < list.length; offset += chunkSize) {
      if (signal?.aborted) {
        const error = new Error('Aborted')
        error.name = 'AbortError'
        throw error
      }
      const chunk = list.slice(offset, offset + chunkSize)
      const params = new URLSearchParams({
        'track-ids': chunk.join(','),
        'with-positions': 'true',
      })
      const result = await this.getJson<YandexTrack[]>(
        `/tracks?${params.toString()}`,
        signal,
      )
      yield Array.isArray(result) ? result : []
    }
  }

  /**
   * Строгая гидратация для зеркала избранного: incomplete batch прерывает sync
   * (без complete/prune). Unavailable id закрываются stub-треком.
   */
  async *iterateLikedTracksByRefs(
    ids: readonly string[],
    signal?: AbortSignal,
    chunkSize = 50,
  ): AsyncGenerator<YandexTrack[], void, void> {
    const list = ids.map((item) => item.trim()).filter(Boolean)
    for (let offset = 0; offset < list.length; offset += chunkSize) {
      if (signal?.aborted) {
        const error = new Error('Aborted')
        error.name = 'AbortError'
        throw error
      }
      const chunk = list.slice(offset, offset + chunkSize)
      const params = new URLSearchParams({
        'track-ids': chunk.join(','),
        'with-positions': 'true',
      })
      const result = await this.getJson<unknown>(
        `/tracks?${params.toString()}`,
        signal,
      )
      const resolved = resolveHydratedTracksForBatch(chunk, result)
      if (!resolved.ok) {
        throw new YandexApiError(
          `Liked tracks hydration incomplete: ${resolved.reason}`,
          502,
          'INCOMPLETE_HYDRATION',
        )
      }
      yield resolved.tracks
    }
  }

  async getTracksByIds(
    ids: string | string[],
    signal?: AbortSignal,
  ): Promise<YandexTrack[]> {
    const list = (Array.isArray(ids) ? ids : ids.split(','))
      .map((item) => item.trim())
      .filter(Boolean)
    if (list.length === 0) {
      return []
    }

    const tracks: YandexTrack[] = []
    for await (const chunk of this.iterateTracksByIds(list, signal)) {
      tracks.push(...chunk)
    }
    return tracks
  }

  async getPlaylists(
    userId: number | string,
    signal?: AbortSignal,
  ): Promise<YandexPlaylistShort[]> {
    const result = await this.getJson<YandexPlaylistShort[]>(
      `/users/${userId}/playlists/list`,
      signal,
    )
    return Array.isArray(result) ? result : []
  }

  async getPlaylistTracks(
    userId: number | string,
    kind: number,
    signal?: AbortSignal,
  ): Promise<YandexTrack[]> {
    const result = await this.getJson<{
      tracks?: Array<{ track?: YandexTrack | null }>
    }>(`/users/${userId}/playlists/${kind}`, signal)
    return (result.tracks ?? [])
      .map((item) => item.track)
      .filter((track): track is YandexTrack => Boolean(track?.id))
  }

  async getDownloadInfo(
    trackId: string,
    signal?: AbortSignal,
  ): Promise<YandexDownloadInfo[]> {
    const result = await this.getJson<YandexDownloadInfo[]>(
      `/tracks/${encodeURIComponent(trackId)}/download-info`,
      signal,
    )
    return Array.isArray(result) ? result : []
  }

  async resolveDirectStreamUrl(
    trackId: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const cached = readStreamCache(trackId)
    if (cached) {
      return cached
    }
    const infos = await this.getDownloadInfo(trackId, signal)
    const preferred =
      infos
        .filter((item) => !item.preview && item.downloadInfoUrl)
        .sort(
          (a, b) => (b.bitrateInKbps ?? 0) - (a.bitrateInKbps ?? 0),
        )[0] ?? infos.find((item) => item.downloadInfoUrl)

    if (!preferred?.downloadInfoUrl) {
      return null
    }

    let metaUrl = preferred.downloadInfoUrl
    try {
      const parsed = new URL(preferred.downloadInfoUrl)
      if (parsed.protocol === 'https:') {
        metaUrl = `/api/yandex-fetch?url=${encodeURIComponent(preferred.downloadInfoUrl)}`
      }
    } catch {
      // keep absolute URL
    }

    const metaResponse = await fetch(metaUrl, { signal })
    if (!metaResponse.ok) {
      pushYandexDevLog({
        stage: 'error',
        message: 'download-info meta failed',
        detail: `HTTP ${metaResponse.status}; track=${trackId}`,
      })
      return null
    }

    const xml = await metaResponse.text()
    const host = xmlMatch(xml, 'host')
    const path = xmlMatch(xml, 'path')
    const ts = xmlMatch(xml, 'ts')
    const s = xmlMatch(xml, 's')
    if (!host || !path || !ts) {
      return null
    }

    const sign =
      s ||
      md5Hex(`XGRlBW9FXlekgbPrRHuSiA${path.slice(1)}${ts}`)
    const streamUrl = `https://${host}/get-mp3/${sign}/${ts}${path}`
    storeStreamCache(trackId, streamUrl)
    return streamUrl
  }

  private async getJson<T>(
    path: string,
    signal?: AbortSignal,
    options?: { logHttp?: boolean },
  ): Promise<T> {
    const response = await fetch(`${API_BASE}${path}`, {
      headers: yandexMusicRequestHeaders(),
      credentials: 'include',
      signal,
    })

    if (options?.logHttp) {
      pushYandexDevLog({
        stage: 'http',
        message: `HTTP ${response.status}`,
        detail: path.split('?')[0],
      })
    }

    const text = await response.text()
    if (!response.ok) {
      const hint =
        response.status === 431
          ? ' (Request Header Fields Too Large — обычно Cookie через proxy; перезапустите dev-сервер)'
          : ''
      const parsedError = readErrorPayload(text)
      pushYandexDevLog({
        stage: 'error',
        message: 'Yandex Music API error',
        detail: `HTTP ${response.status}${hint}`,
      })
      throw new YandexApiError(
        `Yandex Music API ${response.status}${hint}`,
        response.status,
        parsedError.code,
        { soft: parsedError.soft, reason: parsedError.reason },
      )
    }

    const parsed = JSON.parse(text) as ApiEnvelope<T> | T
    if (
      parsed &&
      typeof parsed === 'object' &&
      'result' in parsed &&
      (parsed as ApiEnvelope<T>).result !== undefined
    ) {
      const envelope = parsed as ApiEnvelope<T>
      if (envelope.error) {
        throw new YandexApiError(
          envelope.error.message ?? envelope.error.name ?? 'Yandex API error',
          response.status,
        )
      }
      return envelope.result as T
    }
    return parsed as T
  }
}

function readErrorPayload(text: string): {
  code: string
  soft: boolean
  reason: YandexAuthFailureReason | null
} {
  try {
    const parsed = JSON.parse(text) as {
      error?: unknown
      soft?: unknown
      reason?: unknown
    }
    const code =
      typeof parsed.error === 'string' &&
      parsed.error.length > 0 &&
      parsed.error.length < 64 &&
      !parsed.error.includes(' ')
        ? parsed.error
        : 'UPSTREAM'
    const reason =
      parsed.reason === 'TEMPORARY' ||
      parsed.reason === 'EXPIRED' ||
      parsed.reason === 'REVOKED' ||
      parsed.reason === 'REAUTH_REQUIRED'
        ? parsed.reason
        : null
    return {
      code,
      soft:
        parsed.soft === true ||
        reason === 'TEMPORARY' ||
        reason === 'REAUTH_REQUIRED',
      reason,
    }
  } catch {
    return { code: 'UPSTREAM', soft: false, reason: null }
  }
}

function xmlMatch(xml: string, tag: string): string | null {
  const match = xml.match(new RegExp(`<${tag}>([^<]+)</${tag}>`, 'i'))
  return match?.[1] ?? null
}
