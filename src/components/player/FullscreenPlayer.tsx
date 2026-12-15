import { useDrag } from '@use-gesture/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { getDirectionFromMovement } from '../../config/gestureConfig'
import { useFullscreenPlayer } from '../../hooks/useFullscreenPlayer'
import {
  isFavoritesPlayback,
  isUserCatalogPlayback,
  resolveCatalogPlaybackTitle,
} from '../../navigation/catalogFullscreen'
import {
  FAVORITES_PLAYER_GESTURE_CONFIG,
  formatFavoritesGestureHint,
  needsSwipeInboxEnsure,
  resolveFavoritesLikeNotice,
} from '../../navigation/favoritesPlayerActions'
import { resolvePlayerSessionLabel } from '../../navigation/fullscreenPlayer'
import {
  canFullscreenLike,
  resolveCatalogCommitTrack,
  resolveFullscreenActionTrack,
  shouldDismissCatalogOnTrackChange,
} from '../../navigation/fullscreenPlayerActions'
import { captureAuthSession, isAuthSessionCurrent } from '../../services/auth/sessionEpoch'
import { sourceTrackKeyOf } from '../../services/canonical/mapCanonical'
import { canonicalItemForTrack, isSourceCopyLiked } from '../../services/canonical/selectors'
import { removeSortedCanonicalFromSwipesQueue } from '../../services/canonical/swipeInboxQueue'
import { commitCatalogChoice } from '../../services/canonical/userOrganization'
import { createCategoryConfirmed } from '../../services/catalogs/createCategoryConfirmed'
import { beginSearchFlowCommand } from '../../services/continuation/searchFlowDiag'
import { SAVE_FAILED_MESSAGE } from '../../services/libraryPersistence/statusStore'
import { getPlaybackIntent } from '../../services/playbackIntent'
import { openManualSourceAlternatives } from '../../services/runtimeFallback/fallbackUxRuntime'
import { isSessionSwitchIntegrationEnabled } from '../../services/sessionSwitch/featureFlag'
import { getSessionSwitchAppRuntime } from '../../services/sessionSwitch/integration/sessionSwitchAppRuntime'
import { classifySwipeTrack } from '../../services/swipeClassification'
import {
  SWIPE_THRESHOLD,
  SWIPE_VERTICAL_THRESHOLD,
  resolveSwipeAction,
} from '../../services/swipeEngine'
import { useCanonicalLibraryStore } from '../../store/canonicalLibraryStore'
import { useCollectionStore } from '../../store/collectionStore'
import { usePlaybackFallbackUxStore } from '../../store/playbackFallbackUxStore'
import { useGlobalPlayerStore } from '../../store/playerStore'
import type { SwipeDirection } from '../../types/gesture'
import type { Track } from '../../types/track'
import { presentZaycevPlayer } from '../../services/zaycevPlayback/decide'
import { zaycevLegacyMedia } from '../../services/zaycevPlayback/legacyControls'
import { useZaycevSession } from '../../services/zaycevPlayback/zaycevSession'
import { getSourceDisplayName } from '../../utils/sourceDisplay'
import { SwipeHeartBurst } from '../SwipeHeartBurst'
import {
  createTrackLikeInFlightGate,
  prefersReducedMotion,
  resolveFullscreenLikeAsyncError,
  resolveFullscreenLikeAsyncUi,
  type FullscreenLikeAsyncUi,
  type SwipeHeartPhase,
} from '../swipeHeartVisual'
import CategoryPickerSheet from '../CategoryPickerSheet'
import {
  CloseIcon,
  HeartIcon,
  MoreIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  QueueListIcon,
  RepeatIcon,
  ShuffleIcon,
} from '../icons'
import PlayerProgressBar from './PlayerProgressBar'
import PlayerVolumeControl from './PlayerVolumeControl'

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const

/**
 * Overlay поверх текущего раздела. Состояние только из playerStore / SessionSwitch.
 * Не создаёт AudioPlayer и не меняет сессию при open/close.
 */
export default function FullscreenPlayer() {
  const { isOpen, close } = useFullscreenPlayer()
  if (!isOpen) {
    return null
  }
  return <FullscreenPlayerPanel onClose={close} />
}

function FullscreenPlayerPanel({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  const currentTrack = useGlobalPlayerStore((s) => s.currentTrack)
  const pendingTrack = useGlobalPlayerStore((s) => s.pendingTrack)
  const storePlaying = useGlobalPlayerStore((s) => s.playing)
  const buffering = useGlobalPlayerStore((s) => s.buffering)
  const loading = useGlobalPlayerStore((s) => s.loading)
  const currentTime = useGlobalPlayerStore((s) => s.currentTime)
  const duration = useGlobalPlayerStore((s) => s.duration)
  const repeatMode = useGlobalPlayerStore((s) => s.repeatMode)
  const shuffleMode = useGlobalPlayerStore((s) => s.shuffleMode)
  const error = useGlobalPlayerStore((s) => s.error)
  const queue = useGlobalPlayerStore((s) => s.queue)
  const queueLength = queue.length
  const queueIndex = useGlobalPlayerStore((s) => s.queueIndex)
  const playbackContext = useGlobalPlayerStore((s) => s.playbackContext)
  const ownsPlayerError = usePlaybackFallbackUxStore((s) => s.model.ownsPlayerError)

  const volume = useGlobalPlayerStore((s) => s.volume)
  const muted = useGlobalPlayerStore((s) => s.muted)
  const playbackRate = useGlobalPlayerStore((s) => s.playbackRate)
  const pause = useGlobalPlayerStore((s) => s.pause)
  const resume = useGlobalPlayerStore((s) => s.resume)
  const next = useGlobalPlayerStore((s) => s.next)
  const previous = useGlobalPlayerStore((s) => s.previous)
  const seek = useGlobalPlayerStore((s) => s.seek)
  const setVolume = useGlobalPlayerStore((s) => s.setVolume)
  const toggleMute = useGlobalPlayerStore((s) => s.toggleMute)
  const setMuted = useGlobalPlayerStore((s) => s.setMuted)
  const setPlaybackRate = useGlobalPlayerStore((s) => s.setPlaybackRate)
  const cycleRepeatMode = useGlobalPlayerStore((s) => s.cycleRepeatMode)
  const toggleShuffle = useGlobalPlayerStore((s) => s.toggleShuffle)

  const itemsById = useCanonicalLibraryStore((s) => s.itemsById)
  const sourceKeyToCanonicalId = useCanonicalLibraryStore((s) => s.sourceKeyToCanonicalId)
  const canonicalLookup = useMemo(
    () => ({ itemsById, sourceKeyToCanonicalId }),
    [itemsById, sourceKeyToCanonicalId],
  )
  const allCategories = useCollectionStore((s) => s.categories)
  const categories = useMemo(
    () => allCategories.filter((category) => category.id !== 'sys_swipes'),
    [allCategories],
  )

  const [menuOpen, setMenuOpen] = useState(false)
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [catalogTrack, setCatalogTrack] = useState<Track | null>(null)
  const [catalogBusy, setCatalogBusy] = useState(false)
  const [likeInFlightTrackId, setLikeInFlightTrackId] = useState<string | null>(
    null,
  )
  const [notice, setNotice] = useState<string | null>(null)
  const [heart, setHeart] = useState<{
    phase: SwipeHeartPhase
    token: number
    trackId: string
  } | null>(null)
  const heartTokenRef = useRef(0)
  const heartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const displayTrackIdRef = useRef<string | null>(null)
  const likeInFlightGateRef = useRef(createTrackLikeInFlightGate())

  const zaycev = useZaycevSession()
  const zaycevView = presentZaycevPlayer({
    phase: zaycev.phase,
    title: zaycev.title,
    artist: zaycev.artist,
    heard: zaycev.heard,
  })
  const storeTrack = pendingTrack ?? currentTrack
  const displayTrack = zaycevView.active && zaycev.track
    ? { ...zaycev.track, title: zaycevView.title ?? zaycev.track.title, artist: zaycevView.artist ?? zaycev.track.artist }
    : storeTrack
  const playing = zaycevView.active ? zaycevView.playing : storePlaying
  const switching = zaycevView.active ? zaycev.phase === 'starting' : Boolean(pendingTrack)
  const canControl = zaycevView.active
    ? zaycevView.canTransport
    : Boolean(currentTrack) && !switching
  const busy = switching || (!zaycevView.active && (buffering || loading))
  const launching = busy && !playing
  const actionTrack = resolveFullscreenActionTrack({ currentTrack, pendingTrack })

  const catalogStale = shouldDismissCatalogOnTrackChange({
    catalogOpen,
    pinnedTrackId: catalogTrack?.id,
    currentTrackId: currentTrack?.id,
  })
  const catalogSheetOpen = catalogOpen && !catalogStale

  const activeSessionId = isSessionSwitchIntegrationEnabled()
    ? (getSessionSwitchAppRuntime()?.store.getActiveSessionId() ?? null)
    : null
  const sessionLabel = resolvePlayerSessionLabel({
    context: playbackContext,
    activeSessionId,
  })
  const showCatalogQueue = isUserCatalogPlayback({
    context: playbackContext,
    activeSessionId,
  })
  const favoritesMode = isFavoritesPlayback({
    context: playbackContext,
    activeSessionId,
  })
  const catalogTitle = showCatalogQueue
    ? resolveCatalogPlaybackTitle(playbackContext)
    : null
  const activeQueueTrackId = (pendingTrack ?? currentTrack)?.id ?? null
  const [dragDirection, setDragDirection] = useState<SwipeDirection | null>(null)
  const [dragProgress, setDragProgress] = useState(0)
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 })
  const [dragSettling, setDragSettling] = useState(false)

  const liked = actionTrack
    ? isSourceCopyLiked(canonicalLookup, sourceTrackKeyOf(actionTrack))
    : false
  const actionCanonicalItem = actionTrack
    ? canonicalItemForTrack(canonicalLookup, actionTrack)
    : null
  const allowInboxEnsure =
    favoritesMode && needsSwipeInboxEnsure(actionCanonicalItem)
  const likeBusyForActionTrack = Boolean(
    actionTrack && likeInFlightTrackId === actionTrack.id,
  )
  const likeEnabled = canFullscreenLike({
    actionTrack,
    liked,
    likeBusy: likeBusyForActionTrack,
    allowInboxEnsure,
  })
  const alternativeCount = displayTrack
    ? (canonicalItemForTrack(canonicalLookup, displayTrack)?.copies.length ?? 0)
    : 0
  const favoritesGestureHint = favoritesMode
    ? formatFavoritesGestureHint(FAVORITES_PLAYER_GESTURE_CONFIG)
    : null

  const progress = zaycevLegacyMedia(zaycevView.active, currentTime, duration)
  const sourceLabel = zaycevView.active
    ? zaycevView.sourceLabel
    : displayTrack
      ? getSourceDisplayName(displayTrack.sourceId)
      : null
  const coverStyle = displayTrack?.coverUrl
    ? { backgroundImage: `url(${displayTrack.coverUrl})` }
    : { backgroundColor: displayTrack?.coverColor ?? 'var(--color-accent)' }

  const clearCatalogSheet = () => {
    setCatalogOpen(false)
    setCatalogTrack(null)
    setCatalogBusy(false)
  }

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null
    closeButtonRef.current?.focus()
    return () => {
      const mini = document.querySelector(
        '[data-testid="mini-player-open-fullscreen"]',
      ) as HTMLElement | null
      if (mini && typeof mini.focus === 'function') {
        mini.focus()
        return
      }
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus()
      }
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return
      }
      if (catalogSheetOpen) {
        clearCatalogSheet()
        return
      }
      if (menuOpen) {
        setMenuOpen(false)
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [onClose, catalogSheetOpen, menuOpen])

  const togglePlay = () => {
    if (zaycevView.active) {
      if (zaycevView.playing || zaycev.phase === 'starting') {
        void zaycev.pause()
        return
      }
      if (zaycev.phase === 'paused') {
        void zaycev.resume()
        return
      }
      void zaycev.recover()
      return
    }
    if (playing) {
      pause()
      return
    }
    void resume()
  }

  const transportNext = useCallback(() => {
    if (useZaycevSession.getState().phase !== 'idle') {
      void useZaycevSession.getState().next()
      return
    }
    void next()
  }, [next])

  const transportPrevious = useCallback(() => {
    if (useZaycevSession.getState().phase !== 'idle') {
      void useZaycevSession.getState().previous()
      return
    }
    void previous()
  }, [previous])

  const dismissHeart = useCallback((token: number, holdMs: number) => {
    if (heartTimerRef.current) {
      clearTimeout(heartTimerRef.current)
    }
    heartTimerRef.current = setTimeout(() => {
      heartTimerRef.current = null
      setHeart((current) => (current?.token === token ? null : current))
    }, holdMs)
  }, [])

  useEffect(() => {
    displayTrackIdRef.current = displayTrack?.id ?? null
  }, [displayTrack?.id])

  useEffect(() => {
    return () => {
      if (heartTimerRef.current) {
        clearTimeout(heartTimerRef.current)
      }
    }
  }, [])

  // Смена трека / выход из Избранного: не рисовать устаревшее сердечко.
  const visibleHeart =
    favoritesMode && heart && heart.trackId === displayTrack?.id ? heart : null

  const applyFullscreenLikeUi = useCallback(
    (
      ui: FullscreenLikeAsyncUi,
      token: number,
      trackId: string,
    ) => {
      if (ui.kind === 'ignore') {
        return
      }
      if (ui.kind === 'error') {
        setHeart(null)
        setNotice(ui.notice)
        return
      }
      setNotice(ui.notice)
      setHeart({ phase: ui.heartPhase, token, trackId })
      dismissHeart(token, ui.dismissMs)
    },
    [dismissHeart],
  )

  const onLike = useCallback(() => {
    if (!likeEnabled || !actionTrack) {
      return
    }
    const trackIdAtStart = actionTrack.id
    // Per-track: повторный save того же трека блокируем; другие треки — нет.
    if (!likeInFlightGateRef.current.tryBegin(trackIdAtStart)) {
      return
    }
    setLikeInFlightTrackId(trackIdAtStart)
    setNotice(null)
    const likeSession = captureAuthSession()
    const token = heartTokenRef.current + 1
    heartTokenRef.current = token
    if (heartTimerRef.current) {
      clearTimeout(heartTimerRef.current)
      heartTimerRef.current = null
    }
    const releaseInFlight = () => {
      likeInFlightGateRef.current.end(trackIdAtStart)
      setLikeInFlightTrackId((current) =>
        current === trackIdAtStart ? null : current,
      )
    }
    const result = classifySwipeTrack(actionTrack, 'like')
    if (result.kind === 'applied' && result.saved) {
      void result.saved
        .then((savedOk) => {
          const successNotice = resolveFavoritesLikeNotice({
            savedOk: true,
            saveFailedMessage: SAVE_FAILED_MESSAGE,
          }).message
          const ui = resolveFullscreenLikeAsyncUi({
            savedOk,
            authCurrent: isAuthSessionCurrent(likeSession),
            trackStillCurrent: displayTrackIdRef.current === trackIdAtStart,
            tokenCurrent: heartTokenRef.current === token,
            favoritesMode,
            reduceMotion: prefersReducedMotion(),
            successNotice,
            saveFailedMessage: SAVE_FAILED_MESSAGE,
          })
          applyFullscreenLikeUi(ui, token, trackIdAtStart)
        })
        .catch(() => {
          const ui = resolveFullscreenLikeAsyncError({
            authCurrent: isAuthSessionCurrent(likeSession),
            trackStillCurrent: displayTrackIdRef.current === trackIdAtStart,
            tokenCurrent: heartTokenRef.current === token,
            favoritesMode,
            saveFailedMessage: SAVE_FAILED_MESSAGE,
          })
          applyFullscreenLikeUi(ui, token, trackIdAtStart)
        })
        .finally(releaseInFlight)
      return
    }
    releaseInFlight()
  }, [
    actionTrack,
    applyFullscreenLikeUi,
    favoritesMode,
    likeEnabled,
  ])

  const openCatalog = useCallback(() => {
    if (!actionTrack) {
      return
    }
    setCatalogTrack(actionTrack)
    setCatalogOpen(true)
    setNotice(null)
  }, [actionTrack])

  const openQueue = () => {
    navigate('/queue', { replace: true })
  }

  const applyFavoritesGesture = useCallback(
    (direction: SwipeDirection) => {
      if (zaycevView.active || !favoritesMode || !actionTrack || !canControl) {
        return
      }
      const decision = resolveSwipeAction({
        track: actionTrack,
        direction,
        gestureConfig: FAVORITES_PLAYER_GESTURE_CONFIG,
        canGoPrevious: queueIndex > 0 || queueLength > 1,
      })
      if (decision.action === 'like') {
        onLike()
        return
      }
      if (decision.action === 'categorize') {
        openCatalog()
        return
      }
      if (decision.action === 'skip') {
        clearCatalogSheet()
        beginSearchFlowCommand('FullscreenPlayer.Favorites.Next')
        transportNext()
        return
      }
      if (decision.action === 'previous' && decision.canGoPrevious) {
        clearCatalogSheet()
        transportPrevious()
      }
    },
    [
      actionTrack,
      canControl,
      favoritesMode,
      onLike,
      openCatalog,
      zaycevView.active,
      transportNext,
      transportPrevious,
      queueIndex,
      queueLength,
    ],
  )

  // FAV-02 hotfix: жесты на карточке (обложка + meta), как у SwipeDeck.
  // preventScroll:false — иначе touch отменяет вертикальные ↑/↓.
  // filterTaps:false — не глушить pointer/mouse commit.
  const bindFavoritesGesture = useDrag(
    ({ active, movement: [mx, my], velocity: [vx, vy], last }) => {
      if (zaycevView.active || !favoritesMode || catalogSheetOpen || menuOpen || !canControl) {
        return
      }
      const direction = getDirectionFromMovement(mx, my, 28)
      const distance = Math.hypot(mx, my)
      const threshold =
        direction === 'up' || direction === 'down'
          ? SWIPE_VERTICAL_THRESHOLD
          : SWIPE_THRESHOLD
      const progress = Math.min(1, distance / threshold)
      if (active) {
        setDragSettling(false)
        setDragDirection(direction)
        setDragProgress(progress)
        setDragOffset({ x: mx, y: my })
        return
      }
      if (!last) {
        return
      }
      const flick = Math.hypot(vx, vy) > 0.35
      const passed =
        distance >= threshold || (flick && distance > 32 && Boolean(direction))
      setDragDirection(null)
      setDragProgress(0)
      setDragOffset({ x: 0, y: 0 })
      setDragSettling(true)
      if (!passed || !direction) {
        return
      }
      const decision = resolveSwipeAction({
        track: actionTrack!,
        direction,
        gestureConfig: FAVORITES_PLAYER_GESTURE_CONFIG,
        canGoPrevious: queueIndex > 0 || queueLength > 1,
      })
      if (decision.action === 'previous' && !decision.canGoPrevious) {
        return
      }
      applyFavoritesGesture(direction)
    },
    {
      filterTaps: false,
      preventScroll: false,
    },
  )

  const favoritesCardStyle = favoritesMode
    ? {
        transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0) rotate(${dragOffset.x / 28}deg)`,
        transition: dragSettling ? 'transform 220ms ease' : 'none',
        willChange: 'transform' as const,
      }
    : undefined

  return (
    <div
      className="fullscreen-player"
      role="dialog"
      aria-modal="true"
      aria-label="Полноэкранный плеер"
      data-testid="fullscreen-player"
    >
      <div className="fullscreen-player-frame">
        <header className="fullscreen-player-top">
          <button
            ref={closeButtonRef}
            type="button"
            className="deck-key deck-key-utility min-h-11 min-w-11"
            aria-label="Свернуть плеер"
            data-testid="fullscreen-player-close"
            onClick={onClose}
          >
            <CloseIcon className="h-5 w-5" />
          </button>
          <div className="min-w-0 text-center">
            <p
              className="truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--color-accent)]"
              data-testid="fullscreen-player-session"
            >
              {sessionLabel}
            </p>
            {catalogTitle ? (
              <p
                className="truncate text-xs text-[var(--color-muted)]"
                data-testid="fullscreen-player-catalog-title"
              >
                {catalogTitle}
              </p>
            ) : null}
          </div>
          <div className="relative">
            <button
              type="button"
              className="deck-key deck-key-utility min-h-11 min-w-11"
              aria-label="Меню плеера"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <MoreIcon className="h-5 w-5" />
            </button>
            {menuOpen ? (
              <div className="deck-menu absolute right-0 top-12 z-40 min-w-[12rem] overflow-hidden py-1">
                <button
                  type="button"
                  className="block min-h-11 w-full px-3 py-2 text-left text-sm text-[var(--color-fg)] hover:bg-[var(--color-surface-hover)]"
                  onClick={() => {
                    setMenuOpen(false)
                    openQueue()
                  }}
                >
                  Очередь ({queueLength})
                </button>
                {sourceLabel ? (
                  <p className="px-3 py-2 text-xs text-[var(--color-muted)]">
                    Источник: {sourceLabel}
                  </p>
                ) : null}
                {alternativeCount >= 2 && actionTrack && !zaycevView.active ? (
                  <button
                    type="button"
                    className="block min-h-11 w-full px-3 py-2 text-left text-sm text-[var(--color-fg)] hover:bg-[var(--color-surface-hover)]"
                    onClick={() => {
                      setMenuOpen(false)
                      void openManualSourceAlternatives(actionTrack)
                    }}
                  >
                    Источники композиции
                  </button>
                ) : null}
                <button
                  type="button"
                  className="block min-h-11 w-full px-3 py-2 text-left text-sm text-[var(--color-fg)] hover:bg-[var(--color-surface-hover)]"
                  onClick={() => {
                    if (zaycevView.active) return
                    toggleShuffle()
                    setMenuOpen(false)
                  }}
                >
                  Shuffle: {shuffleMode}
                </button>
                <button
                  type="button"
                  className="block min-h-11 w-full px-3 py-2 text-left text-sm text-[var(--color-fg)] hover:bg-[var(--color-surface-hover)]"
                  onClick={() => {
                    if (zaycevView.active) return
                    cycleRepeatMode()
                    setMenuOpen(false)
                  }}
                >
                  Repeat: {repeatMode}
                </button>
                <div className="border-t border-[var(--color-border)] px-3 py-2">
                  <p className="mb-1 text-[10px] uppercase text-[var(--color-muted)]">Скорость</p>
                  <div className="flex flex-wrap gap-1">
                    {PLAYBACK_RATES.map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        className={[
                          'rounded-full border border-[var(--color-border)] px-2 py-1 text-xs',
                          playbackRate === rate
                            ? 'bg-[var(--color-accent)] text-white'
                            : 'bg-[var(--color-surface)] text-[var(--color-fg)]',
                        ].join(' ')}
                        onClick={() => {
                          if (zaycevView.active) return
                          setPlaybackRate(rate)
                          setMenuOpen(false)
                        }}
                      >
                        {rate}x
                      </button>
                    ))}
                  </div>
                </div>
                <div className="border-t border-[var(--color-border)] px-3 py-2">
                  <PlayerVolumeControl
                    volume={volume}
                    muted={muted}
                    disabled={zaycevView.active}
                    onToggleMute={() => {
                      if (zaycevView.active) return
                      toggleMute()
                    }}
                    onVolumeChange={(nextVolume) => {
                      if (zaycevView.active) return
                      setVolume(nextVolume)
                      if (muted && nextVolume > 0) {
                        setMuted(false)
                      }
                    }}
                  />
                </div>
              </div>
            ) : null}
          </div>
        </header>

        <div
          className={[
            'fullscreen-player-swipe-card',
            favoritesMode ? 'fullscreen-player-swipe-card--gestures' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          data-testid="fullscreen-player-favorites-gesture"
          data-drag-direction={dragDirection ?? undefined}
          data-drag-progress={favoritesMode ? String(dragProgress) : undefined}
          style={favoritesCardStyle}
          {...(favoritesMode ? bindFavoritesGesture() : {})}
        >
          <div className="fullscreen-player-art-wrap">
            <div className="fullscreen-player-art-stage">
              <div
                className="fullscreen-player-art rounded-[1.5rem] bg-cover bg-center"
                style={coverStyle}
                aria-hidden
              />
              {visibleHeart ? (
                <div data-testid="fullscreen-player-like-heart">
                  <SwipeHeartBurst
                    key={visibleHeart.token}
                    phase={visibleHeart.phase}
                    token={visibleHeart.token}
                    className="fullscreen-player-swipe-heart"
                    onFlyEnd={(endedToken) => {
                      setHeart((currentHeart) =>
                        currentHeart?.token === endedToken &&
                        currentHeart.phase === 'fly'
                          ? null
                          : currentHeart,
                      )
                    }}
                  />
                </div>
              ) : null}
            </div>
          </div>

          <div className="fullscreen-player-meta">
            <h2 className="truncate font-display text-2xl font-semibold tracking-tight text-[var(--color-fg)] sm:text-3xl">
              {displayTrack?.title ?? 'Ничего не играет'}
            </h2>
            <p className="truncate text-base text-[var(--color-muted)]">
              {displayTrack?.artist ?? 'Выберите композицию в любом разделе'}
            </p>
            {sourceLabel ? (
              <p className="truncate text-xs font-medium uppercase tracking-[0.14em] text-[var(--color-accent)]">
                {zaycevView.sourceLabel ? `Источник: ${sourceLabel}` : sourceLabel}
              </p>
            ) : null}
            {zaycevView.active && zaycev.message ? (
              <p className="mt-1 text-xs text-rose-300" data-testid="zaycev-fullscreen-status" role="status">
                {zaycev.message}
                {zaycev.action ? (
                  <button
                    type="button"
                    className="ml-2 underline"
                    onClick={() => void zaycev.recover()}
                  >
                    {zaycev.action === 'open-capture' ? 'Открыть захват' : 'Повторить'}
                  </button>
                ) : null}
              </p>
            ) : null}
            {favoritesGestureHint ? (
              <p
                className="mt-1 text-xs text-[var(--color-muted)]"
                data-testid="fullscreen-player-favorites-gesture-hint"
              >
                {favoritesGestureHint}
              </p>
            ) : null}
            {switching || buffering || loading ? (
              <p className="mt-1 text-xs text-[var(--color-accent)]">
                {switching ? 'Переключение…' : 'Загрузка…'}
              </p>
            ) : null}
          </div>
        </div>

        <div className="fullscreen-player-progress">
          <PlayerProgressBar
            currentTime={progress.currentTime}
            duration={progress.duration}
            disabled={!progress.seekEnabled || !canControl}
            onSeek={(time) => {
              if (!progress.seekEnabled || zaycevView.active) return
              seek(time)
            }}
          />
        </div>

        <div className="fullscreen-player-transport" data-testid="fullscreen-player-transport">
          <button
            type="button"
            className="deck-key deck-key-utility min-h-11 min-w-11"
            aria-label="Shuffle"
            aria-pressed={shuffleMode === 'ON'}
            disabled={zaycevView.active || !canControl}
            onClick={() => {
              if (zaycevView.active) return
              toggleShuffle()
            }}
          >
            <ShuffleIcon className="h-5 w-5" />
          </button>
          <button
            type="button"
            className="deck-key deck-key-side min-h-12 min-w-12"
            aria-label="Предыдущий"
            disabled={!canControl}
            onClick={() => {
              clearCatalogSheet()
              transportPrevious()
            }}
          >
            <PreviousIcon className="h-6 w-6" />
          </button>
          <button
            type="button"
            className="deck-key deck-key-primary min-h-14 min-w-14"
            aria-label={playing ? 'Пауза' : launching ? 'Запуск' : 'Воспроизведение'}
            aria-pressed={playing}
            aria-busy={launching || undefined}
            disabled={!canControl}
            onClick={togglePlay}
          >
            {playing ? (
              <PauseIcon />
            ) : launching ? (
              <span className="h-6 w-6 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none" />
            ) : (
              <PlayIcon className="translate-x-0.5" />
            )}
          </button>
          <button
            type="button"
            className="deck-key deck-key-side min-h-12 min-w-12"
            aria-label="Следующий"
            disabled={!canControl}
            onClick={() => {
              clearCatalogSheet()
              beginSearchFlowCommand('FullscreenPlayer.Next')
              transportNext()
            }}
          >
            <NextIcon className="h-6 w-6" />
          </button>
          <button
            type="button"
            className="deck-key deck-key-utility min-h-11 min-w-11"
            aria-label={`Repeat: ${repeatMode}`}
            aria-pressed={repeatMode !== 'OFF'}
            disabled={zaycevView.active || !canControl}
            onClick={() => {
              if (zaycevView.active) return
              cycleRepeatMode()
            }}
          >
            <span className="relative">
              <RepeatIcon className="h-5 w-5" />
              {repeatMode === 'ONE' ? (
                <span className="absolute -right-1.5 -top-1.5 text-[9px] font-semibold leading-none">
                  1
                </span>
              ) : null}
            </span>
          </button>
        </div>

        <div className="fullscreen-player-actions">
          <button
            type="button"
            className="deck-key deck-key-utility min-h-11 min-w-11"
            aria-label={liked ? 'В избранном' : 'Лайк'}
            aria-pressed={liked}
            data-testid="fullscreen-player-like"
            disabled={zaycevView.active || !likeEnabled}
            onClick={() => {
              if (zaycevView.active) return
              onLike()
            }}
          >
            <HeartIcon className="h-5 w-5" filled={liked} />
          </button>
          <button
            type="button"
            className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-sm font-medium text-[var(--color-fg)] disabled:opacity-40"
            data-testid="fullscreen-player-catalog"
            disabled={zaycevView.active || !actionTrack || catalogBusy}
            onClick={() => {
              if (zaycevView.active) return
              openCatalog()
            }}
          >
            В каталог
          </button>
          <button
            type="button"
            className="deck-key deck-key-utility min-h-11 min-w-11"
            aria-label={`Очередь, ${queueLength}`}
            onClick={openQueue}
          >
            <QueueListIcon className="h-5 w-5" />
          </button>
        </div>

        {showCatalogQueue && queueLength > 0 ? (
          <div
            className="fullscreen-player-catalog-list"
            data-testid="fullscreen-player-catalog-list"
            role="list"
            aria-label={catalogTitle ? `Композиции: ${catalogTitle}` : 'Композиции каталога'}
          >
            {queue.map((track, index) => {
              const isCurrent =
                track.id === activeQueueTrackId ||
                (activeQueueTrackId == null && index === queueIndex)
              return (
                <button
                  key={track.id}
                  type="button"
                  role="listitem"
                  className={[
                    'fullscreen-player-catalog-row',
                    isCurrent ? 'is-current' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-current={isCurrent ? 'true' : undefined}
                  data-testid={`fullscreen-player-catalog-track-${track.id}`}
                  disabled={zaycevView.active || (!canControl && !isCurrent)}
                  onClick={() => {
                    if (zaycevView.active || (isCurrent && playing)) {
                      return
                    }
                    clearCatalogSheet()
                    void getPlaybackIntent().playFromQueue({ track })
                  }}
                >
                  <span className="fullscreen-player-catalog-row-index" aria-hidden>
                    {index + 1}
                  </span>
                  <span className="fullscreen-player-catalog-row-meta min-w-0">
                    <span className="block truncate text-sm font-medium text-[var(--color-fg)]">
                      {track.title}
                    </span>
                    <span className="block truncate text-xs text-[var(--color-muted)]">
                      {track.artist}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        ) : null}

        {error && !ownsPlayerError && !zaycevView.active ? (
          <p className="px-1 text-center text-sm text-rose-500" role="alert">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="px-1 text-center text-sm text-[var(--color-fg)]" role="status">
            {notice}
          </p>
        ) : null}
      </div>

      <CategoryPickerSheet
        open={catalogSheetOpen}
        trackTitle={catalogTrack?.title}
        categories={categories}
        onClose={() => {
          if (catalogBusy) {
            return
          }
          clearCatalogSheet()
        }}
        onCreateCategory={createCategoryConfirmed}
        onSelect={(categoryId) => {
          const track = resolveCatalogCommitTrack({
            pinnedTrack: catalogTrack,
            currentTrack,
          })
          if (!track || catalogBusy) {
            clearCatalogSheet()
            return
          }
          const category = useCollectionStore
            .getState()
            .categories.find((item) => item.id === categoryId)
          const sessionAtStart = captureAuthSession()
          setCatalogBusy(true)
          void commitCatalogChoice(track, categoryId, category).then((result) => {
            setCatalogBusy(false)
            if (result.status === 'failed') {
              setNotice(SAVE_FAILED_MESSAGE)
              return
            }
            if (result.status === 'partial') {
              // Разбор inbox не завершён — очередь не трогаем; sheet для retry.
              setNotice(
                'Сохранено в каталог, но не удалось убрать из «Свайпов». Нажмите каталог ещё раз.',
              )
              return
            }
            // Успех: снять только с inbox sys_swipes (no-op для очереди sys_favorites).
            // FAV-02: зеркало внешних favorites и текущий звук/Next не трогаем.
            if (
              result.canonicalTrackId &&
              isAuthSessionCurrent(sessionAtStart)
            ) {
              removeSortedCanonicalFromSwipesQueue(result.canonicalTrackId)
            }
            setNotice(
              favoritesMode
                ? 'Сохранено в каталог. В Избранном источника трек остаётся.'
                : null,
            )
            clearCatalogSheet()
          })
        }}
      />
    </div>
  )
}
