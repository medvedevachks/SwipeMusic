import { useEffect, useId, useRef } from 'react'
import { VK_WIDGET_PLAYLIST } from './tracks.ts'

declare global {
  interface Window {
    VK?: {
      Widgets: {
        Playlist: (
          elementId: string,
          ownerId: number,
          playlistId: number,
          hash: string,
          options?: { width?: number },
        ) => void
      }
    }
  }
}

type Props = {
  /** Подсказка пользователю, какую песню выбрать вручную. */
  focusHint?: { title: string; artist: string; externalId: string } | null
}

/**
 * Официальный VK.Widgets.Playlist. Без autoplay-by-id (API не поддерживает).
 */
export function VkPlaylistEmbed({ focusHint }: Props) {
  const reactId = useId().replace(/:/g, '')
  const elementId = `${VK_WIDGET_PLAYLIST.elementId}_${reactId}`
  const mounted = useRef(false)

  useEffect(() => {
    let cancelled = false
    const scriptId = 'vk-openapi-js'
    const ensureScript = () =>
      new Promise<void>((resolve, reject) => {
        if (window.VK?.Widgets?.Playlist) {
          resolve()
          return
        }
        const existing = document.getElementById(scriptId)
        if (existing) {
          existing.addEventListener('load', () => resolve())
          existing.addEventListener('error', () =>
            reject(new Error('VK openapi load failed')),
          )
          return
        }
        const script = document.createElement('script')
        script.id = scriptId
        script.src = 'https://vk.com/js/api/openapi.js?169'
        script.async = true
        script.onload = () => resolve()
        script.onerror = () => reject(new Error('VK openapi load failed'))
        document.head.appendChild(script)
      })

    void ensureScript()
      .then(() => {
        if (cancelled || mounted.current) return
        const host = document.getElementById(elementId)
        if (!host || !window.VK?.Widgets?.Playlist) return
        host.innerHTML = ''
        window.VK.Widgets.Playlist(
          elementId,
          VK_WIDGET_PLAYLIST.ownerId,
          VK_WIDGET_PLAYLIST.playlistId,
          VK_WIDGET_PLAYLIST.hash,
        )
        mounted.current = true
      })
      .catch((error: unknown) => {
        console.warn('[vk-widget-poc]', error)
      })

    return () => {
      cancelled = true
    }
  }, [elementId])

  return (
    <div className="space-y-2">
      <div
        id={elementId}
        className="min-h-[380px] overflow-hidden rounded-xl bg-slate-950"
      />
      {focusHint ? (
        <p className="text-sm text-slate-400">
          Цель для ручного Play в виджете:{' '}
          <span className="text-slate-200">
            {focusHint.artist} — {focusHint.title}
          </span>{' '}
          <code className="text-xs text-slate-500">{focusHint.externalId}</code>
          . Автостарт этой песни официальный виджет не поддерживает.
        </p>
      ) : (
        <p className="text-sm text-slate-500">
          Выберите трек Play внутри официального iframe.
        </p>
      )}
    </div>
  )
}
