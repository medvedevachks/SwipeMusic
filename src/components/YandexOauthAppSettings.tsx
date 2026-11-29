import { useCallback, useEffect, useState } from 'react'
import {
  clearYandexOauthApp,
  readYandexOauthApp,
  saveYandexOauthApp,
  type YandexOauthAppView,
} from '../sources/adapters/yandex-music/oauthAppClient'

/**
 * Форма client_id / client_secret для Яндекс Device Flow.
 * Секрет уходит только в PUT /oauth-app и шифруется на сервере.
 */
export function YandexOauthAppSettings({
  onChanged,
}: {
  onChanged?: () => void
}) {
  const [view, setView] = useState<YandexOauthAppView | null>(null)
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [scope, setScope] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const next = await readYandexOauthApp()
      setView(next)
      setError(null)
    } catch (err) {
      setView(null)
      setError(err instanceof Error ? err.message : 'Не удалось загрузить настройки')
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const onSave = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await saveYandexOauthApp({
        clientId: clientId.trim(),
        ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
        ...(scope.trim() ? { scope: scope.trim() } : {}),
      })
      setView(next)
      setClientSecret('')
      setNotice('Сохранено в защищённой БД вашего аккаунта')
      onChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка сохранения')
    } finally {
      setBusy(false)
    }
  }

  const onClear = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await clearYandexOauthApp()
      setView(next)
      setClientId('')
      setClientSecret('')
      setScope('')
      setNotice('OAuth-приложение удалено')
      onChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка удаления')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      className="space-y-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
      data-testid="yandex-oauth-app-settings"
    >
      <div className="space-y-1">
        <h3 className="font-display text-base font-semibold text-[var(--color-fg)]">
          OAuth-приложение Яндекса
        </h3>
        <p className="text-sm text-[var(--color-muted)]">
          client_id и client_secret хранятся зашифрованно в БД для вашего
          пользователя. Секрет не используется во фронтенде при опросе токена.
        </p>
      </div>

      {view?.configured ? (
        <p className="text-sm text-[var(--color-accent)]">
          Настроено · client_id {view.clientIdPreview}
          {view.scope ? ` · scope ${view.scope}` : ''}
        </p>
      ) : (
        <p className="text-sm text-amber-700 dark:text-amber-400">
          Укажите client_id в настройках
        </p>
      )}

      <label className="block space-y-1 text-sm">
        <span className="text-[var(--color-muted)]">client_id</span>
        <input
          className="w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-[var(--color-fg)]"
          value={clientId}
          autoComplete="off"
          spellCheck={false}
          placeholder={view?.clientIdPreview ?? 'Ваш client_id'}
          onChange={(event) => setClientId(event.target.value)}
        />
      </label>

      <label className="block space-y-1 text-sm">
        <span className="text-[var(--color-muted)]">
          client_secret{view?.hasSecret ? ' (оставьте пустым, чтобы не менять)' : ''}
        </span>
        <input
          type="password"
          className="w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-[var(--color-fg)]"
          value={clientSecret}
          autoComplete="new-password"
          spellCheck={false}
          onChange={(event) => setClientSecret(event.target.value)}
        />
      </label>

      <label className="block space-y-1 text-sm">
        <span className="text-[var(--color-muted)]">scope (необязательно)</span>
        <input
          className="w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-[var(--color-fg)]"
          value={scope}
          autoComplete="off"
          spellCheck={false}
          placeholder={view?.scope ?? ''}
          onChange={(event) => setScope(event.target.value)}
        />
      </label>

      {error ? (
        <p className="text-sm text-rose-600 dark:text-rose-400" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="text-sm text-[var(--color-accent)]" role="status">
          {notice}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded-xl bg-[var(--color-accent)] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40"
          disabled={busy || !clientId.trim() || (!clientSecret.trim() && !view?.hasSecret)}
          onClick={() => {
            void onSave()
          }}
        >
          Сохранить
        </button>
        {view?.configured ? (
          <button
            type="button"
            className="rounded-xl border border-rose-300 px-4 py-2.5 text-sm font-medium text-rose-600 disabled:opacity-40 dark:border-rose-800 dark:text-rose-400"
            disabled={busy}
            onClick={() => {
              void onClear()
            }}
          >
            Удалить
          </button>
        ) : null}
      </div>
    </section>
  )
}
