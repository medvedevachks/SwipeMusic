import { useState } from 'react'
import { LocalMusicPanel } from '../components/LocalMusicPanel'
import { ProviderAuthPanel } from '../components/ProviderAuthPanel'
import { ProviderSupportBadge } from '../components/ProviderSupportBadge'
import { DevMediaSessionPanel } from '../components/DevMediaSessionPanel'
import { DevPlaybackPanel } from '../components/DevPlaybackPanel'
import { DevYandexLogPanel } from '../components/DevYandexLogPanel'
import { YandexOauthAppSettings } from '../components/YandexOauthAppSettings'
import {
  disablePlugin,
  enablePlugin,
  isProviderConnectedStatus,
  pluginRegistry,
} from '../sdk'
import { bootstrapMusicSources, sourceTypeLabel } from '../sources'
import { isDemoSourceId } from '../sources/demoSource'
import { useSourceManagerStore } from '../store/sourceManagerStore'
import type { SourceType } from '../types/source'

const ADDABLE_TYPES: SourceType[] = ['api', 'scraper', 'filesystem']

function capabilityLabels(sourceId: string): string[] {
  const caps = pluginRegistry.getCapabilities(sourceId)
  if (!caps) {
    return []
  }
  return (Object.keys(caps) as Array<keyof typeof caps>).filter(
    (key) => caps[key],
  )
}

export default function Sources() {
  bootstrapMusicSources()
  const [yandexCredEpoch, setYandexCredEpoch] = useState(0)
  const [yandexConnected, setYandexConnected] = useState(false)

  const allSources = useSourceManagerStore((state) => state.sources)
  const sources = allSources.filter((source) => !isDemoSourceId(source.id))
  const addSource = useSourceManagerStore((state) => state.addSource)
  const removeSource = useSourceManagerStore((state) => state.removeSource)
  const enableSource = useSourceManagerStore((state) => state.enableSource)
  const disableSource = useSourceManagerStore((state) => state.disableSource)

  const showLocalPanel = sources.some((source) => {
    const caps = pluginRegistry.getCapabilities(source.id)
    return caps?.library === true && source.type === 'filesystem'
  })

  const authPlugins = sources.filter((source) => {
    const caps = pluginRegistry.getCapabilities(source.id)
    return (
      caps?.authentication === true &&
      pluginRegistry.getAuthenticationProvider(source.id) != null
    )
  })

  return (
    <section className="space-y-5 pb-4">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-[var(--color-fg)]">
          Источники
        </h1>
        <p className="text-sm text-[var(--color-muted)]">
          Provider Plugin SDK · UI смотрит на capabilities, не на имя источника
        </p>
      </div>

      {showLocalPanel ? <LocalMusicPanel /> : null}

      {import.meta.env.DEV ? <DevPlaybackPanel /> : null}
      {import.meta.env.DEV ? <DevMediaSessionPanel /> : null}
      {import.meta.env.DEV ? <DevYandexLogPanel /> : null}

      {authPlugins.map((source) => (
        <div key={source.id} className="space-y-3">
          {source.id === 'yandex-music' && !yandexConnected ? (
            <YandexOauthAppSettings
              onChanged={() => setYandexCredEpoch((value) => value + 1)}
            />
          ) : null}
          <ProviderAuthPanel
            key={`${source.id}-${source.id === 'yandex-music' ? yandexCredEpoch : 0}`}
            pluginId={source.id}
            name={source.name}
            onStatusChange={
              source.id === 'yandex-music'
                ? (descriptor) => {
                    setYandexConnected(
                      isProviderConnectedStatus(descriptor.status),
                    )
                  }
                : undefined
            }
          />
        </div>
      ))}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded-xl bg-[var(--color-accent)] px-4 py-2.5 text-sm font-medium text-white"
          onClick={() => {
            const type =
              ADDABLE_TYPES[Math.floor(Math.random() * ADDABLE_TYPES.length)]
            addSource({
              name: `Новый источник (${sourceTypeLabel(type)})`,
              type,
              enabled: false,
            })
          }}
        >
          Добавить источник
        </button>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]">
        <table className="min-w-full text-left text-sm">
          <thead className="border-b border-[var(--color-border)] text-xs uppercase tracking-wide text-[var(--color-muted)]">
            <tr>
              <th className="px-3 py-3 font-medium">Название</th>
              <th className="px-3 py-3 font-medium">Capabilities</th>
              <th className="px-3 py-3 font-medium">Включён</th>
              <th className="px-3 py-3 font-medium">Приоритет</th>
              <th className="px-3 py-3 font-medium">Действия</th>
            </tr>
          </thead>
          <tbody>
            {sources.map((source) => {
              const caps = capabilityLabels(source.id)
              return (
                <tr
                  key={source.id}
                  className="border-b border-[var(--color-border)] last:border-b-0"
                >
                  <td className="px-3 py-3 font-medium text-[var(--color-fg)]">
                    <div className="space-y-1">
                      <span>{source.name}</span>
                      {(() => {
                        const manifest = pluginRegistry.has(source.id)
                          ? pluginRegistry.getManifest(source.id)
                          : null
                        if (!manifest?.supportLevel) {
                          return null
                        }
                        return (
                          <ProviderSupportBadge
                            level={manifest.supportLevel}
                            description={manifest.supportDescription}
                          />
                        )
                      })()}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-[var(--color-muted)]">
                    {caps.length > 0 ? caps.join(', ') : sourceTypeLabel(source.type)}
                  </td>
                  <td className="px-3 py-3">
                    <span
                      className={
                        source.enabled
                          ? 'text-[var(--color-accent)]'
                          : 'text-[var(--color-muted)]'
                      }
                    >
                      {source.enabled ? 'Да' : 'Нет'}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-[var(--color-muted)]">
                    {source.priority}
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex flex-wrap gap-2">
                      {source.enabled ? (
                        <button
                          type="button"
                          className="rounded-lg border border-[var(--color-border)] px-2.5 py-1.5 text-xs text-[var(--color-fg)] disabled:opacity-40"
                          disabled={source.id === 'mock' && source.enabled}
                          onClick={() => {
                            if (pluginRegistry.has(source.id)) {
                              disablePlugin(source.id)
                            } else {
                              disableSource(source.id)
                            }
                          }}
                        >
                          Отключить
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="rounded-lg border border-[var(--color-border)] px-2.5 py-1.5 text-xs text-[var(--color-fg)]"
                          onClick={() => {
                            if (pluginRegistry.has(source.id)) {
                              enablePlugin(source.id)
                            } else {
                              enableSource(source.id)
                            }
                          }}
                        >
                          Включить
                        </button>
                      )}
                      <button
                        type="button"
                        className="rounded-lg border border-rose-300 px-2.5 py-1.5 text-xs text-rose-600 disabled:opacity-40 dark:border-rose-800 dark:text-rose-400"
                        disabled={source.id === 'mock'}
                        onClick={() => removeSource(source.id)}
                      >
                        Удалить
                      </button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
