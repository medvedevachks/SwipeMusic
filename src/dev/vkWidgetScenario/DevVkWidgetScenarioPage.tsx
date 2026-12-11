import { useCallback, useMemo, useState } from 'react'
import { useDrag } from '@use-gesture/react'
import { animated, useSpring } from '@react-spring/web'
import { SWIPE_THRESHOLD } from '../../services/swipeEngine'
import { VkPlaylistEmbed } from './VkPlaylistEmbed.tsx'
import {
  readVkWidgetCatalog,
  saveVkWidgetTrack,
  writeVkWidgetCatalog,
  type VkWidgetCatalogItem,
} from './catalogStorage.ts'
import {
  VK_WIDGET_POC_TRACKS,
  type VkWidgetPocTrack,
} from './tracks.ts'

function TrackSwipeCard({
  track,
  onSave,
  onOpen,
}: {
  track: VkWidgetPocTrack
  onSave: (track: VkWidgetPocTrack) => void
  onOpen: (track: VkWidgetPocTrack) => void
}) {
  const [{ x, rot }, api] = useSpring(() => ({ x: 0, rot: 0 }))
  const bind = useDrag(
    ({ down, movement: [mx], last }) => {
      if (down) {
        api.start({ x: mx, rot: mx / 28, immediate: true })
        return
      }
      if (last) {
        if (mx > SWIPE_THRESHOLD) {
          onSave(track)
        }
        api.start({ x: 0, rot: 0 })
      }
    },
    { axis: 'x', filterTaps: true },
  )

  return (
    <animated.article
      {...bind()}
      style={{ x, rotateZ: rot, touchAction: 'none' }}
      className="rounded-2xl border border-slate-700 bg-slate-900/90 p-4 shadow-lg"
    >
      <h3 className="text-base font-semibold text-slate-50">{track.title}</h3>
      <p className="mt-1 text-sm text-slate-400">{track.artist}</p>
      <p className="mt-2 break-all font-mono text-[11px] text-slate-500">
        {track.externalId}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded-full bg-sky-600 px-3 py-1.5 text-sm text-white"
          onClick={() => onSave(track)}
        >
          В каталог
        </button>
        <button
          type="button"
          className="rounded-full bg-slate-700 px-3 py-1.5 text-sm text-slate-100"
          onClick={() => onOpen(track)}
        >
          Показать плейлист
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Свайп вправо (&gt; {SWIPE_THRESHOLD}px, как в swipeEngine) → каталог
      </p>
    </animated.article>
  )
}

/**
 * DEV-only сценарий VK-MUSIC-04.
 * Production routes / adapters не меняет поведение вне import.meta.env.DEV.
 */
export default function DevVkWidgetScenarioPage() {
  const [catalog, setCatalog] = useState<VkWidgetCatalogItem[]>(() =>
    readVkWidgetCatalog(),
  )
  const [focus, setFocus] = useState<VkWidgetPocTrack | null>(null)
  const [log, setLog] = useState<string[]>([])

  const pushLog = useCallback((message: string) => {
    setLog((prev) => [`${new Date().toISOString()}  ${message}`, ...prev].slice(0, 30))
  }, [])

  const onSave = useCallback(
    (track: VkWidgetPocTrack) => {
      const next = saveVkWidgetTrack(track)
      setCatalog(next)
      pushLog(`save ${track.externalId}`)
    },
    [pushLog],
  )

  const onOpen = useCallback(
    (track: VkWidgetPocTrack) => {
      setFocus(track)
      pushLog(
        `open playlist for ${track.externalId} (manual Play in iframe; no autoplay-by-id)`,
      )
      document.getElementById('vk-widget-poc-embed')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      })
    },
    [pushLog],
  )

  const deck = useMemo(() => VK_WIDGET_POC_TRACKS, [])

  if (!import.meta.env.DEV) {
    return <p className="p-6 text-slate-300">Только DEV.</p>
  }

  return (
    <div className="mx-auto max-w-xl space-y-6 px-4 py-6 text-slate-100">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-sky-400">
          DEV · VK-MUSIC-04
        </p>
        <h1 className="text-xl font-semibold">VK виджет + свайп-карточки</h1>
        <p className="text-sm text-slate-400">
          Пять реальных треков из официального плейлиста. Без закрытых API и без
          фиктивного поиска/stream. Автовоспроизведение конкретной песни не
          заявляется.
        </p>
      </header>

      <section id="vk-widget-poc-embed" className="space-y-2">
        <h2 className="text-sm font-medium text-slate-300">Официальный плейлист</h2>
        <VkPlaylistEmbed
          focusHint={
            focus
              ? {
                  title: focus.title,
                  artist: focus.artist,
                  externalId: focus.externalId,
                }
              : null
          }
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-slate-300">Карточки (свайп)</h2>
        <div className="grid gap-3">
          {deck.map((track) => (
            <TrackSwipeCard
              key={track.id}
              track={track}
              onSave={onSave}
              onOpen={onOpen}
            />
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-slate-300">
            Каталог ({catalog.length})
          </h2>
          <button
            type="button"
            className="text-xs text-rose-300"
            onClick={() => {
              writeVkWidgetCatalog([])
              setCatalog([])
              pushLog('catalog cleared')
            }}
          >
            Очистить
          </button>
        </div>
        {catalog.length === 0 ? (
          <p className="text-sm text-slate-500">Пока пусто.</p>
        ) : (
          <ul className="divide-y divide-slate-800 rounded-xl border border-slate-800">
            {catalog.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-3 px-3 py-3"
              >
                <div>
                  <p className="text-sm font-medium">{item.title}</p>
                  <p className="text-xs text-slate-400">{item.artist}</p>
                </div>
                <button
                  type="button"
                  className="rounded-full bg-sky-700 px-3 py-1 text-xs text-white"
                  onClick={() => onOpen(item)}
                >
                  Открыть
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          className="text-xs text-slate-400 underline"
          onClick={() => {
            const next = readVkWidgetCatalog()
            setCatalog(next)
            pushLog(`reloaded from localStorage: ${next.length}`)
          }}
        >
          Перечитать после reload
        </button>
      </section>

      <section>
        <h2 className="mb-2 text-sm font-medium text-slate-300">Лог</h2>
        <pre className="max-h-48 overflow-auto rounded-lg bg-black/50 p-3 text-[11px] text-slate-400">
          {log.join('\n') || '—'}
        </pre>
      </section>
    </div>
  )
}
