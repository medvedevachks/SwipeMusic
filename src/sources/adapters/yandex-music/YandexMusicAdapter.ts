import { createProviderStorage } from '../../../sdk/storage'
import type {
  AuthenticationProvider,
  ProviderStatusDescriptor,
} from '../../../sdk/types'
import { getMediaIndex, indexTracksForSource } from '../../../services/mediaIndex'
import { useAuthStore } from '../../../store/authStore'
import {
  disconnectYandexAccount,
  reconcileYandexConnection,
} from './reconcileSession'
import {
  deleteYandexConnection,
  readYandexConnection,
  saveYandexConnection,
} from './sessionClient'
import type { PlaybackCandidate } from '../../../services/playbackResolver'
import type { TrackAvailabilityProbe } from '../../../types/playbackAvailability'
import type { MusicSourceAdapter, SearchResult } from '../../MusicSourceAdapter'
import type {
  FetchTracksParams,
  FetchTracksResult,
  MusicSourceCapability,
  MusicSourceKind,
} from '../../types'
import type { SourceType } from '../../../types/source'
import type { Track } from '../../../types/track'
import {
  YandexMusicApiClient,
  YandexApiError,
  type YandexAuthFailureReason,
} from './api'
import { runYandexDeviceAuth } from './auth'
import {
  formatYandexSearchCursor,
  parseYandexSearchCursor,
  resolveYandexSearchExhausted,
} from './yandexSearchPaging.ts'
import { pushYandexDevLog } from './devLog'
import { syncSourceFavorites } from '../../../services/sourceFavorites'
import { mapYandexTrackToTrack } from './mapTrack'
import { buildYandexPlaybackCandidates } from './playbackCandidates'
import { probeYandexTrackAvailability } from './trackAvailability'
import type {
  YandexAuthSession,
  YandexDeviceCode,
  YandexSyncMeta,
} from './types'
import {
  DeviceLoginGeneration,
  waitUntilAborted,
} from './deviceLoginGeneration'

const SOURCE_ID = 'yandex-music'
const SESSION_KEY = 'authSession'
const OWNER_KEY = 'cacheOwnerUserId'
const SYNC_KEY = 'syncMeta'
const PLAYLISTS_KEY = 'playlists'
const TRACKS_KEY = 'libraryTracks'

type PlaylistCache = Array<{ id: string; name: string; trackIds: string[] }>

const EMPTY_SYNC: YandexSyncMeta = {
  lastSyncedAt: null,
  trackCount: 0,
  playlistCount: 0,
  displayName: null,
  uid: null,
  hasPlus: false,
}

/**
 * Яндекс Музыка через внутренний API (experimental).
 * Plugin-first: Search / Library / Auth / PlaybackCandidate.
 */
export class YandexMusicAdapter implements MusicSourceAdapter {
  readonly id = SOURCE_ID
  readonly label = 'Яндекс Музыка'
  readonly type: SourceType = 'api'
  readonly kind: MusicSourceKind = 'official-api'
  readonly capabilities: readonly MusicSourceCapability[] = [
    'browse',
    'search',
    'library',
    'preview',
    'auth',
  ]
  readonly supportsSearch = true
  readonly supportsStreaming = true
  readonly supportsPagination = true

  private readonly storage = createProviderStorage(SOURCE_ID)
  private tracks: Track[] = []
  private playlists: PlaylistCache = []
  private syncMeta: YandexSyncMeta = { ...EMPTY_SYNC }
  private ready: Promise<void>
  private api: YandexMusicApiClient
  private syncing = false
  private connected = false
  /** Временный сбой vs подтверждённый обрыв — чтобы не показывать ложный Connected. */
  private authHealth:
    | 'ok'
    | 'temporary'
    | 'reauth'
    | 'expired'
    | 'revoked' = 'ok'
  private pendingDevice: YandexDeviceCode | null = null
  private pendingDeviceExpiresAt: number | null = null
  private pendingDeviceStatus = 'Ожидаем подтверждения…'
  private pendingDeviceError: 'expired' | 'denied' | null = null
  private oauthAppConfigured: boolean | null = null
  private authAbort: AbortController | null = null
  private readonly loginGeneration = new DeviceLoginGeneration()
  private bindGeneration = 0
  private unsubscribeAuth: (() => void) | null = null

  constructor() {
    this.api = new YandexMusicApiClient()
    this.ready = this.bindAccount()
    this.unsubscribeAuth = useAuthStore.subscribe((state, previous) => {
      const nextId = state.user?.id ?? null
      const prevId = previous.user?.id ?? null
      if (nextId === prevId) {
        return
      }
      // Смена сессии во время OAuth: отменить poll, не переносить токен.
      this.loginGeneration.invalidate()
      this.authAbort?.abort()
      this.authAbort = null
      this.clearPendingDevice()
      this.connected = false
      this.authHealth = 'ok'
      this.clearMemory()
      void this.bindAccount()
    })
  }

  private clearPendingDevice(): void {
    this.pendingDevice = null
    this.pendingDeviceExpiresAt = null
    this.pendingDeviceStatus = 'Ожидаем подтверждения…'
    this.pendingDeviceError = null
  }

  /** Только abort Device Flow — без delete connection / clear library. */
  private async cancelLogin(): Promise<void> {
    this.loginGeneration.invalidate()
    this.authAbort?.abort()
    this.authAbort = null
    this.clearPendingDevice()
    pushYandexDevLog({ stage: 'auth', message: 'device flow cancelled' })
  }

  async initialize(): Promise<void> {
    await this.ready
    await this.bindAccount()
    pushYandexDevLog({
      stage: 'register',
      message: 'YandexMusicAdapter initialized',
      detail: 'experimental internal API',
    })
  }

  isAvailable(): boolean {
    return this.connected
  }

  async dispose(): Promise<void> {
    this.authAbort?.abort()
    this.unsubscribeAuth?.()
    this.unsubscribeAuth = null
  }

  async fetchTracks(params?: FetchTracksParams): Promise<FetchTracksResult> {
    await this.ready
    if (!this.isAvailable()) {
      return { tracks: [], nextCursor: null }
    }
    if (this.tracks.length === 0) {
      await this.syncLibrary(params?.signal)
    }
    const offset = params?.cursor ? Number.parseInt(params.cursor, 10) || 0 : 0
    const limit = params?.limit ?? 50
    const slice = this.tracks.slice(offset, offset + limit)
    const nextOffset = offset + slice.length
    return {
      tracks: slice,
      nextCursor:
        nextOffset < this.tracks.length ? String(nextOffset) : null,
    }
  }

  async search(
    query: string,
    params?: Omit<FetchTracksParams, 'query'>,
  ): Promise<SearchResult> {
    await this.ready
    if (!this.isAvailable()) {
      return { tracks: [], nextCursor: null }
    }
    const normalized = query.trim()
    if (!normalized) {
      return { tracks: [], nextCursor: null }
    }
    try {
      const { page: pageNum, fetched: fetchedBefore } = parseYandexSearchCursor(
        params?.cursor,
      )
      const page = await this.api.searchTracks(normalized, {
        page: pageNum,
        signal: params?.signal,
      })
      const tracks = page.tracks.map((item) => mapYandexTrackToTrack(item))
      const fetchedAfter = fetchedBefore + tracks.length
      pushYandexDevLog({
        stage: 'search',
        message: `Tracks received: ${tracks.length}`,
        detail: `page=${pageNum};total=${page.total};fetched=${fetchedAfter}`,
      })
      // Неофициальный /search — поисковый индекс, не дискография артиста.
      // Конец: пустая страница или fetched >= total (без угадывания page size).
      const exhausted = resolveYandexSearchExhausted({
        tracksOnPage: tracks.length,
        total: page.total,
        fetchedBefore,
      })
      return {
        tracks,
        nextCursor: exhausted
          ? null
          : formatYandexSearchCursor(pageNum + 1, fetchedAfter),
      }
    } catch (error) {
      pushYandexDevLog({
        stage: 'error',
        message: 'search failed',
        detail: error instanceof Error ? error.message : String(error),
      })
      throw error
    }
  }

  async getTrack(trackId: string): Promise<Track | null> {
    await this.ready
    const local =
      this.tracks.find(
        (track) => track.id === trackId || track.externalId === trackId,
      ) ?? null
    if (local) {
      return local
    }
    if (!this.isAvailable()) {
      return null
    }
    const externalId = trackId.startsWith(`${SOURCE_ID}:`)
      ? trackId.slice(SOURCE_ID.length + 1)
      : trackId
    try {
      const rows = await this.api.getTracksByIds(externalId)
      const row = rows.find((item) => String(item.id) === String(externalId))
      return row ? mapYandexTrackToTrack(row) : null
    } catch {
      return null
    }
  }

  async getStream(track: Track): Promise<string> {
    await this.ready
    if (!this.isAvailable()) {
      throw new Error('Yandex Music: нет сессии')
    }
    const url = await this.api.resolveDirectStreamUrl(track.externalId)
    if (!url) {
      if (track.previewUrl) {
        return track.previewUrl
      }
      throw new Error('Yandex Music: stream URL недоступен')
    }
    return url
  }

  async getCover(track: Track): Promise<string | undefined> {
    return track.coverUrl ?? undefined
  }

  async getPlaybackCandidates(track: Track): Promise<PlaybackCandidate[]> {
    await this.ready
    return buildYandexPlaybackCandidates(track, {
      api: this.isAvailable() ? this.api : null,
      authenticated: this.isAvailable(),
      hasPlus: this.syncMeta.hasPlus,
    })
  }

  /**
   * Availability без playback: только /tracks metadata.
   * Не вызывает resolveDirectStreamUrl / getDownloadInfo / getPlaybackCandidates.
   */
  async checkTrackAvailability(track: Track): Promise<TrackAvailabilityProbe> {
    await this.ready
    const externalId = track.externalId?.trim()
      ? track.externalId
      : track.id.startsWith(`${SOURCE_ID}:`)
        ? track.id.slice(SOURCE_ID.length + 1)
        : track.id

    return probeYandexTrackAvailability({
      isAvailable: this.isAvailable(),
      hasPlus: this.syncMeta.hasPlus,
      externalId,
      getTracksByIds: (ids) => this.api.getTracksByIds(ids),
    })
  }

  getPlaylists(): PlaylistCache {
    return this.playlists
  }

  createAuthenticationProvider(): AuthenticationProvider {
    return {
      isAuthenticated: async () => {
        await this.ready
        return this.isAvailable()
      },
      login: async () => {
        await this.beginLogin()
      },
      logout: async () => {
        await this.logout()
      },
      cancelLogin: async () => {
        await this.cancelLogin()
      },
      getStatus: async () => this.getConnectionStatus(),
      getProfile: async () => {
        await this.ready
        if (!this.syncMeta.displayName) {
          return null
        }
        return { displayName: this.syncMeta.displayName }
      },
      syncLibrary: async () => {
        this.syncing = true
        try {
          const count = await this.syncLibrary()
          return { trackCount: count }
        } finally {
          this.syncing = false
        }
      },
      getLastSyncedAt: async () => {
        await this.ready
        return this.syncMeta.lastSyncedAt
      },
    }
  }

  private async beginLogin(): Promise<void> {
    const loginUserId = useAuthStore.getState().user?.id ?? null
    if (!loginUserId) {
      throw new Error('Нужна сессия Swipe Music')
    }
    const attemptId = this.loginGeneration.begin()
    this.authAbort?.abort()
    const abort = new AbortController()
    this.authAbort = abort
    this.clearPendingDevice()
    this.pendingDeviceStatus = 'Готовим код…'
    this.authHealth = 'ok'
    pushYandexDevLog({ stage: 'auth', message: 'login started (device flow)' })

    const isCurrent = () => this.loginGeneration.isCurrent(attemptId)

    try {
      const { readYandexOauthApp } = await import('./oauthAppClient')
      try {
        const app = await readYandexOauthApp()
        this.oauthAppConfigured = app.configured
        if (!app.configured) {
          throw Object.assign(
            new Error('OAuth-клиент Яндекса не настроен администратором'),
            {
              code: 'oauth_app_required' as const,
            },
          )
        }
      } catch (error) {
        if (
          error instanceof Error &&
          (error as { code?: string }).code === 'oauth_app_required'
        ) {
          throw error
        }
        // Если статус oauth-app не прочитать — device/code вернёт OAUTH_APP_REQUIRED.
      }

      // Браузер и буфер обмена — только из UI по нажатию кнопки (не автоматически).
      const connected = await runYandexDeviceAuth({
        signal: abort.signal,
        onCode: (code) => {
          if (!isCurrent()) {
            return
          }
          this.pendingDevice = code
          this.pendingDeviceExpiresAt = Date.now() + code.expiresIn * 1000
          this.pendingDeviceStatus = 'Введите код в Яндексе'
          this.pendingDeviceError = null
        },
        onStatus: (event) => {
          if (!isCurrent()) {
            return
          }
          this.pendingDeviceStatus = event.message
          if (event.expiresAt) {
            this.pendingDeviceExpiresAt = event.expiresAt
          }
          if (event.userCode && this.pendingDevice) {
            this.pendingDevice = {
              ...this.pendingDevice,
              userCode: event.userCode,
              verificationUrl:
                event.verificationUrl ?? this.pendingDevice.verificationUrl,
            }
          }
        },
      })

      if (!isCurrent()) {
        throw Object.assign(new Error('Yandex OAuth aborted'), {
          code: 'cancelled' as const,
        })
      }

      const currentUserId = useAuthStore.getState().user?.id ?? null
      if (!currentUserId || currentUserId !== loginUserId) {
        this.clearPendingDevice()
        this.connected = false
        throw Object.assign(
          new Error('Сессия Swipe Music сменилась во время OAuth'),
          { code: 'session_mismatch' as const },
        )
      }

      // Токены уже сохранены на backend в device/token; legacy PUT session не нужен.
      this.clearPendingDevice()
      this.pendingDeviceStatus = 'Подключено'
      this.connected = true
      this.authHealth = 'ok'
      await this.storage.setJson(OWNER_KEY, loginUserId)
      this.applyProfile(connected.profile)
      await this.storage.remove(SESSION_KEY)
      try {
        await this.refreshAccount()
      } catch (error) {
        if (error instanceof YandexApiError && error.status === 401) {
          await this.applyAuthFailure(error)
        } else {
          pushYandexDevLog({
            stage: 'error',
            message: 'account refresh failed',
          })
        }
      }
      pushYandexDevLog({
        stage: 'auth',
        message: 'login success',
        detail: this.syncMeta.displayName ?? undefined,
      })
      const { platformEventBus } = await import('../../../sdk/EventBus')
      platformEventBus.emit('SourceAuthenticated', { sourceId: SOURCE_ID })
    } catch (error) {
      const code =
        error instanceof Error
          ? ((error as { code?: string }).code ?? null)
          : null
      if (code === 'cancelled' || !isCurrent()) {
        if (isCurrent()) {
          this.clearPendingDevice()
        }
        throw Object.assign(new Error('Yandex OAuth aborted'), {
          code: 'cancelled' as const,
        })
      }
      const keepModal =
        this.pendingDevice != null &&
        (code === 'expired_token' ||
          code === 'access_denied' ||
          code === 'unknown_device_code' ||
          code === 'device_code_reused')
      if (keepModal) {
        this.pendingDeviceError =
          code === 'access_denied' ? 'denied' : 'expired'
        this.pendingDeviceStatus =
          code === 'access_denied'
            ? 'Вход не подтверждён'
            : 'Код истёк'
        this.pendingDeviceExpiresAt = Date.now()
        // Держим модалку до Отмена / Получить новый код.
        await waitUntilAborted(abort.signal)
        // Старый abort после Retry не должен стереть новый код.
        if (isCurrent()) {
          this.clearPendingDevice()
        }
        throw Object.assign(new Error('Yandex OAuth aborted'), {
          code: 'cancelled' as const,
        })
      }
      if (isCurrent()) {
        this.clearPendingDevice()
      }
      throw error
    }
  }

  private async logout(): Promise<void> {
    this.loginGeneration.invalidate()
    this.authAbort?.abort()
    this.authAbort = null
    this.clearPendingDevice()
    this.connected = false
    this.authHealth = 'ok'
    await disconnectYandexAccount({
      deleteRemote: () => deleteYandexConnection(),
      removeLegacy: () => this.storage.remove(SESSION_KEY),
      clearLibrary: () => this.clearStoredLibrary(),
    })
    pushYandexDevLog({ stage: 'auth', message: 'logout' })
  }

  private async getConnectionStatus(): Promise<ProviderStatusDescriptor> {
    await this.ready
    const title = this.label

    if (this.pendingDevice) {
      return {
        status: 'syncing',
        title,
        description: 'Подтвердите вход в Яндексе',
        severity: this.pendingDeviceError ? 'warning' : 'info',
        actions: [
          { id: 'cancel_login', label: 'Отмена', variant: 'danger' },
        ],
        deviceAuth: {
          userCode: this.pendingDevice.userCode,
          verificationUrl: this.pendingDevice.verificationUrl,
          expiresAt: this.pendingDeviceExpiresAt ?? Date.now(),
          statusMessage: this.pendingDeviceStatus,
          ...(this.pendingDeviceError
            ? { errorKind: this.pendingDeviceError }
            : {}),
        },
      }
    }

    await this.bindAccount()

    if (
      this.authHealth === 'expired' ||
      this.authHealth === 'revoked' ||
      this.authHealth === 'reauth' ||
      !this.isAvailable()
    ) {
      if (this.oauthAppConfigured === null) {
        try {
          const { readYandexOauthApp } = await import('./oauthAppClient')
          this.oauthAppConfigured = (await readYandexOauthApp()).configured
        } catch {
          this.oauthAppConfigured = null
        }
      }
      const needsApp = this.oauthAppConfigured === false
      const reauth =
        this.authHealth === 'expired' ||
        this.authHealth === 'revoked' ||
        this.authHealth === 'reauth'
      return {
        status: reauth ? 'error' : 'disconnected',
        title,
        description: reauth
          ? this.authHealth === 'revoked'
            ? 'Доступ отозван — подключите Яндекс снова'
            : this.authHealth === 'reauth'
              ? 'Нужно подключить Яндекс снова'
              : 'Срок доступа истёк — подключите снова'
          : needsApp
            ? 'Подключение Яндекса временно недоступно'
            : 'Нажмите «Подключить» — покажем код для входа в Яндекс.',
        severity: reauth || needsApp ? 'warning' : 'neutral',
        actions: [
          {
            id: 'login',
            label: reauth ? 'Подключить снова' : 'Подключить',
            variant: 'primary',
            disabled: needsApp,
            hint: needsApp
              ? 'Попробуйте позже или обратитесь к администратору'
              : undefined,
          },
        ],
        setup: reauth
          ? undefined
          : {
              title: 'Как подключить',
              description:
                'Мы покажем короткий код. Его нужно подтвердить в Яндексе.',
              steps: [
                { title: 'Нажмите «Подключить»' },
                {
                  title: 'Скопируйте код и откройте Яндекс',
                },
                {
                  title: 'Подтвердите вход — окно закроется само',
                },
              ],
            },
      }
    }

    if (this.syncing) {
      return {
        status: 'syncing',
        title,
        description: 'Синхронизация библиотеки…',
        severity: 'info',
        actions: [],
      }
    }

    const connectedLabel = this.syncMeta.displayName
      ? `Подключено · ${this.syncMeta.displayName}`
      : 'Подключено'
    return {
      status: this.syncMeta.hasPlus ? 'connected_premium' : 'connected_free',
      title,
      description:
        this.authHealth === 'temporary'
          ? `${connectedLabel} · временная ошибка сети`
          : connectedLabel,
      severity: this.authHealth === 'temporary' ? 'warning' : 'success',
      actions: [
        {
          id: 'sync',
          label: 'Синхронизировать библиотеку',
          variant: 'secondary',
        },
        { id: 'logout', label: 'Отключить', variant: 'danger' },
      ],
      details: [
        {
          label: 'Plus',
          value: this.syncMeta.hasPlus ? 'yes' : 'no',
        },
        {
          label: 'Tracks',
          value: String(this.syncMeta.trackCount),
        },
        ...(this.syncMeta.lastSyncedAt
          ? [
              {
                label: 'Sync',
                value: new Date(this.syncMeta.lastSyncedAt).toLocaleString(),
              },
            ]
          : []),
      ],
    }
  }

  async syncLibrary(signal?: AbortSignal): Promise<number> {
    await this.ready
    if (!this.isAvailable() || this.syncMeta.uid == null) {
      await this.refreshAccount(signal)
    }
    if (!this.isAvailable() || this.syncMeta.uid == null) {
      return 0
    }

    pushYandexDevLog({
      stage: 'library',
      message: 'syncLibrary started',
    })

    // Refs сначала: подтверждённый полный список (в т.ч. пустой) без гидратации всех треков.
    let likedRefs: string[] = []
    let likedRefsComplete = false
    try {
      likedRefs = await this.api.getLikedTrackRefs(this.syncMeta.uid, signal)
      likedRefsComplete = true
    } catch (error) {
      pushYandexDevLog({
        stage: 'error',
        message: 'liked refs failed',
        detail: error instanceof Error ? error.message : String(error),
      })
    }

    const byId = new Map<string, Track>()

    // FAV-01F/G: потоковая запись зеркала; prune только после listComplete + полной гидратации.
    try {
      const favoritesSync = await syncSourceFavorites({
        sourceId: SOURCE_ID,
        signal,
        source: {
          listComplete: likedRefsComplete,
          batches: (async function* (adapter: YandexMusicAdapter) {
            if (!likedRefsComplete) {
              return
            }
            for await (const chunk of adapter.api.iterateLikedTracksByRefs(
              likedRefs,
              signal,
            )) {
              const mapped = chunk.map((item) =>
                mapYandexTrackToTrack(item, ['favorite']),
              )
              for (const track of mapped) {
                byId.set(track.id, track)
              }
              yield mapped
            }
          })(this),
        },
      })
      pushYandexDevLog({
        stage: 'library',
        message: 'source favorites sync',
        detail:
          favoritesSync.status === 'synced'
            ? `upserted=${favoritesSync.upserted};pruned=${favoritesSync.pruned};sync=${favoritesSync.syncId}`
            : favoritesSync.status === 'error'
              ? `error=${favoritesSync.message}`
              : favoritesSync.reason,
      })
    } catch (error) {
      pushYandexDevLog({
        stage: 'error',
        message: 'source favorites sync failed',
        detail: error instanceof Error ? error.message : String(error),
      })
    }

    // Если favorites sync не прошёл, всё равно наполняем MediaIndex потоково.
    if (likedRefsComplete && byId.size === 0 && likedRefs.length > 0) {
      for await (const chunk of this.api.iterateTracksByIds(likedRefs, signal)) {
        for (const item of chunk) {
          const mapped = mapYandexTrackToTrack(item, ['favorite'])
          byId.set(mapped.id, mapped)
        }
      }
    }

    const playlistsRaw = await this.api.getPlaylists(this.syncMeta.uid, signal)
    const playlistCache: PlaylistCache = []

    for (const playlist of playlistsRaw.slice(0, 30)) {
      try {
        const rows = await this.api.getPlaylistTracks(
          this.syncMeta.uid,
          playlist.kind,
          signal,
        )
        const trackIds: string[] = []
        for (const row of rows) {
          const mapped = mapYandexTrackToTrack(row)
          trackIds.push(mapped.id)
          if (!byId.has(mapped.id)) {
            byId.set(mapped.id, mapped)
          }
        }
        playlistCache.push({
          id: String(playlist.kind),
          name: playlist.title,
          trackIds,
        })
      } catch (error) {
        pushYandexDevLog({
          stage: 'error',
          message: 'playlist sync failed',
          detail:
            error instanceof Error ? error.message : String(error),
        })
      }
    }

    this.tracks = [...byId.values()]
    this.playlists = playlistCache
    this.syncMeta = {
      ...this.syncMeta,
      lastSyncedAt: new Date().toISOString(),
      trackCount: this.tracks.length,
      playlistCount: this.playlists.length,
    }

    await this.storage.setJson(TRACKS_KEY, this.tracks)
    await this.storage.setJson(PLAYLISTS_KEY, this.playlists)
    await this.storage.setJson(SYNC_KEY, this.syncMeta)

    await indexTracksForSource(SOURCE_ID, this.tracks)

    pushYandexDevLog({
      stage: 'library',
      message: 'syncLibrary done',
      detail: `tracks=${this.tracks.length}`,
    })

    return this.tracks.length
  }

  private async refreshAccount(signal?: AbortSignal): Promise<void> {
    if (!this.isAvailable() && this.authHealth !== 'temporary') {
      return
    }
    try {
      const status = await this.api.getAccountStatus(signal)
      this.syncMeta = {
        ...this.syncMeta,
        uid: status.account?.uid ?? null,
        displayName:
          status.account?.displayName ??
          status.account?.login ??
          this.syncMeta.displayName,
        hasPlus: Boolean(status.plus?.hasPlus),
      }
      this.authHealth = 'ok'
      await this.storage.setJson(SYNC_KEY, this.syncMeta)
    } catch (error) {
      if (error instanceof YandexApiError && error.status === 401) {
        await this.applyAuthFailure(error)
      }
      throw error
    }
  }

  /**
   * TEMPORARY — сессия на сервере жива, UI остаётся Connected с предупреждением.
   * EXPIRED / REVOKED — сервер инвалидировал; Connected снимаем.
   */
  private async applyAuthFailure(error: YandexApiError): Promise<void> {
    const reason: YandexAuthFailureReason =
      error.reason ??
      (error.soft ? 'TEMPORARY' : 'REVOKED')
    pushYandexDevLog({
      stage: 'error',
      message: 'account auth failure',
      detail: reason,
    })
    if (reason === 'TEMPORARY') {
      const view = await readYandexConnection()
      if (view.kind === 'status' && view.connected) {
        this.connected = true
        this.authHealth = 'temporary'
        return
      }
      this.connected = false
      this.authHealth = 'reauth'
      this.clearMemory()
      return
    }
    if (reason === 'REAUTH_REQUIRED') {
      // Нет refresh ≠ отзыв: сессия на сервере может остаться, Connected не показываем.
      this.connected = false
      this.authHealth = 'reauth'
      await this.storage.remove(SESSION_KEY)
      this.clearMemory()
      return
    }
    this.connected = false
    this.authHealth = reason === 'EXPIRED' ? 'expired' : 'revoked'
    await this.storage.remove(SESSION_KEY)
    this.clearMemory()
  }

  private async bindAccount(): Promise<void> {
    const generation = ++this.bindGeneration
    const userId = useAuthStore.getState().user?.id ?? null
    if (!userId) {
      this.connected = false
      this.authHealth = 'ok'
      this.clearMemory()
      return
    }

    const outcome = await reconcileYandexConnection({
      userId,
      readStatus: () => readYandexConnection(),
      saveLegacy: (legacy) => saveYandexConnection(legacy),
      storage: {
        readLegacy: () => this.storage.getJson<YandexAuthSession>(SESSION_KEY),
        removeLegacy: () => this.storage.remove(SESSION_KEY),
        readOwner: async () => {
          const owner = await this.storage.getJson<string>(OWNER_KEY)
          return typeof owner === 'string' ? owner : null
        },
        writeOwner: (ownerId) => this.storage.setJson(OWNER_KEY, ownerId),
        clearLibrary: () => this.clearStoredLibrary(),
      },
    })
    if (generation !== this.bindGeneration) {
      return
    }
    this.connected = outcome.connected
    if (!outcome.connected) {
      if (this.authHealth !== 'expired' && this.authHealth !== 'revoked') {
        this.authHealth = 'ok'
      }
      this.clearMemory()
      return
    }
    this.authHealth = 'ok'
    await this.loadLibraryCache()
    this.applyProfile(outcome.profile)
  }

  private applyProfile(
    profile: { displayName: string | null; hasPlus: boolean; uid: number | null } | null,
  ): void {
    if (!profile) {
      return
    }
    this.syncMeta = {
      ...this.syncMeta,
      displayName: profile.displayName ?? this.syncMeta.displayName,
      hasPlus: profile.hasPlus,
      uid: profile.uid ?? this.syncMeta.uid,
    }
  }

  private clearMemory(): void {
    this.tracks = []
    this.playlists = []
    this.syncMeta = { ...EMPTY_SYNC }
  }

  private async clearStoredLibrary(): Promise<void> {
    this.clearMemory()
    await this.storage.remove(TRACKS_KEY)
    await this.storage.remove(PLAYLISTS_KEY)
    await this.storage.remove(SYNC_KEY)
    const index = getMediaIndex()
    await index.whenReady()
    index.replaceSource(SOURCE_ID, [])
  }

  private async loadLibraryCache(): Promise<void> {
    const sync = await this.storage.getJson<YandexSyncMeta>(SYNC_KEY)
    if (sync) {
      this.syncMeta = { ...EMPTY_SYNC, ...sync }
    }
    this.tracks = (await this.storage.getJson<Track[]>(TRACKS_KEY)) ?? []
    this.playlists = (await this.storage.getJson<PlaylistCache>(PLAYLISTS_KEY)) ?? []
  }
}

let singleton: YandexMusicAdapter | null = null

export function createYandexMusicAdapter(): YandexMusicAdapter {
  return getYandexMusicAdapter()
}

export function getYandexMusicAdapter(): YandexMusicAdapter {
  if (!singleton) {
    singleton = new YandexMusicAdapter()
  }
  return singleton
}
