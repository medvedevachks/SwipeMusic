import { useEffect, useRef, useState } from 'react'
import type { ProviderDeviceAuthView } from '../sdk/types'

type Phase = 'code' | 'waiting' | 'expired' | 'denied'

type ProviderDeviceAuthModalProps = {
  deviceAuth: ProviderDeviceAuthView
  onCancel: () => void
  onRetry: () => void
}

function formatRemaining(totalSec: number): string {
  const safe = Math.max(0, totalSec)
  const minutes = Math.floor(safe / 60)
  const seconds = String(safe % 60).padStart(2, '0')
  return `${minutes}:${seconds}`
}

function detectPhase(
  statusMessage: string,
  remainingSec: number,
  browserOpened: boolean,
): Phase {
  const lower = statusMessage.toLowerCase()
  if (
    remainingSec <= 0 ||
    lower.includes('истёк') ||
    lower.includes('недействителен')
  ) {
    return 'expired'
  }
  if (lower.includes('отклон')) {
    return 'denied'
  }
  return browserOpened ? 'waiting' : 'code'
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    return false
  }
}

/**
 * Модальный Device Flow: сначала крупный код, Яндекс открывается только по кнопке.
 */
export function ProviderDeviceAuthModal({
  deviceAuth,
  onCancel,
  onRetry,
}: ProviderDeviceAuthModalProps) {
  const [remainingSec, setRemainingSec] = useState(() =>
    Math.max(0, Math.ceil((deviceAuth.expiresAt - Date.now()) / 1000)),
  )
  const [browserOpened, setBrowserOpened] = useState(false)
  const [copied, setCopied] = useState(false)
  const [manualCopy, setManualCopy] = useState(false)
  const [popupBlocked, setPopupBlocked] = useState(false)
  const codeRef = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    const tick = () => {
      setRemainingSec(
        Math.max(0, Math.ceil((deviceAuth.expiresAt - Date.now()) / 1000)),
      )
    }
    tick()
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [deviceAuth.expiresAt])

  const phase = detectPhase(
    deviceAuth.statusMessage,
    remainingSec,
    browserOpened,
  )

  const selectCodeForManualCopy = () => {
    const node = codeRef.current
    if (!node) {
      return
    }
    const selection = window.getSelection()
    if (!selection) {
      return
    }
    const range = document.createRange()
    range.selectNodeContents(node)
    selection.removeAllRanges()
    selection.addRange(range)
  }

  const copyAndOpen = async () => {
    const ok = await copyText(deviceAuth.userCode)
    setCopied(ok)
    setManualCopy(!ok)
    if (!ok) {
      selectCodeForManualCopy()
    }

    // Не передаём noopener в features: иначе window.open всегда вернёт null
    // даже при успешном открытии вкладки, и UI ошибочно покажет «не открылось».
    let opened: Window | null = null
    try {
      opened = window.open(deviceAuth.verificationUrl, '_blank')
      if (opened) {
        opened.opener = null
      }
    } catch {
      opened = null
    }
    setPopupBlocked(!opened)
    setBrowserOpened(true)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4"
      data-testid="provider-device-auth"
    >
      <button
        type="button"
        className="absolute inset-0 bg-black/45 backdrop-blur-[2px]"
        aria-label="Отменить подключение"
        onClick={onCancel}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="provider-device-auth-title"
        className="relative z-10 flex w-full max-w-md flex-col rounded-t-3xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-[0_-20px_50px_-28px_rgba(20,33,43,0.45)] sm:rounded-3xl sm:shadow-xl"
        style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="space-y-1">
            <h2
              id="provider-device-auth-title"
              className="font-display text-lg font-semibold text-[var(--color-fg)]"
            >
              Подключение Яндекс Музыки
            </h2>
            <p className="text-sm text-[var(--color-muted)]">
              {phase === 'code'
                ? 'Скопируйте код и подтвердите вход в Яндексе'
                : phase === 'waiting'
                  ? 'Подтвердите вход в открывшемся окне Яндекса'
                  : phase === 'expired'
                    ? 'Время действия кода закончилось'
                    : 'Вход не подтверждён'}
            </p>
          </div>
          <button
            type="button"
            className="rounded-lg px-2 py-1 text-sm text-[var(--color-muted)] hover:text-[var(--color-fg)]"
            onClick={onCancel}
          >
            Отмена
          </button>
        </div>

        {phase === 'code' || phase === 'waiting' ? (
          <>
            <p
              ref={codeRef}
              className="select-all rounded-2xl bg-[var(--color-bg)] px-3 py-5 text-center font-display text-3xl font-semibold tracking-[0.22em] text-[var(--color-fg)] sm:text-4xl"
              data-testid="provider-device-user-code"
            >
              {deviceAuth.userCode}
            </p>

            {manualCopy ? (
              <p className="mt-3 text-sm text-amber-700 dark:text-amber-400">
                Не удалось скопировать автоматически — выделите код выше и
                скопируйте вручную.
              </p>
            ) : null}
            {copied && phase === 'waiting' ? (
              <p className="mt-3 text-sm text-[var(--color-muted)]">
                Код скопирован
              </p>
            ) : null}
            {popupBlocked && phase === 'waiting' ? (
              <p className="mt-3 text-sm text-amber-700 dark:text-amber-400">
                Окно Яндекса не открылось.{' '}
                <a
                  href={deviceAuth.verificationUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium underline underline-offset-2"
                >
                  Открыть вручную
                </a>
              </p>
            ) : null}

            <div className="mt-5 space-y-3">
              {phase === 'code' ? (
                <button
                  type="button"
                  className="w-full rounded-xl bg-[var(--color-accent)] px-4 py-3 text-sm font-medium text-white"
                  data-testid="provider-device-copy-open"
                  onClick={() => {
                    void copyAndOpen()
                  }}
                >
                  Скопировать код и открыть Яндекс
                </button>
              ) : (
                <div className="space-y-2 rounded-2xl bg-[var(--color-bg)] px-4 py-3">
                  <p
                    className="text-sm font-medium text-[var(--color-fg)]"
                    data-testid="provider-device-status"
                  >
                    Ожидаем подтверждения…
                  </p>
                  <p
                    className="text-sm text-[var(--color-muted)]"
                    data-testid="provider-device-timer"
                  >
                    Осталось {formatRemaining(remainingSec)}
                  </p>
                </div>
              )}

              {phase === 'waiting' ? (
                <button
                  type="button"
                  className="w-full rounded-xl border border-[var(--color-border)] px-4 py-2.5 text-sm font-medium text-[var(--color-fg)]"
                  onClick={() => {
                    void copyAndOpen()
                  }}
                >
                  Открыть Яндекс снова
                </button>
              ) : null}

              <button
                type="button"
                className="w-full rounded-xl px-4 py-2.5 text-sm font-medium text-[var(--color-muted)]"
                onClick={onCancel}
              >
                Отменить
              </button>
            </div>
          </>
        ) : null}

        {phase === 'expired' ? (
          <div className="space-y-4">
            <p
              className="text-sm text-[var(--color-muted)]"
              data-testid="provider-device-status"
            >
              Запросите новый код и повторите вход.
            </p>
            <p
              className="text-sm text-[var(--color-muted)]"
              data-testid="provider-device-timer"
            >
              Осталось 0:00
            </p>
            <button
              type="button"
              className="w-full rounded-xl bg-[var(--color-accent)] px-4 py-3 text-sm font-medium text-white"
              data-testid="provider-device-retry"
              onClick={onRetry}
            >
              Получить новый код
            </button>
            <button
              type="button"
              className="w-full rounded-xl px-4 py-2.5 text-sm font-medium text-[var(--color-muted)]"
              onClick={onCancel}
            >
              Отменить
            </button>
          </div>
        ) : null}

        {phase === 'denied' ? (
          <div className="space-y-4">
            <p
              className="text-sm text-[var(--color-muted)]"
              data-testid="provider-device-status"
            >
              Можно попробовать ещё раз, когда будете готовы.
            </p>
            <button
              type="button"
              className="w-full rounded-xl bg-[var(--color-accent)] px-4 py-3 text-sm font-medium text-white"
              data-testid="provider-device-retry"
              onClick={onRetry}
            >
              Попробовать снова
            </button>
            <button
              type="button"
              className="w-full rounded-xl px-4 py-2.5 text-sm font-medium text-[var(--color-muted)]"
              onClick={onCancel}
            >
              Отменить
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

type ConnectedFlashProps = {
  open: boolean
  title?: string
}

export function ProviderConnectedFlash({
  open,
  title = 'Подключено',
}: ConnectedFlashProps) {
  if (!open) {
    return null
  }
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4"
      data-testid="provider-connected-flash"
    >
      <div className="absolute inset-0 bg-black/45 backdrop-blur-[2px]" />
      <div
        role="status"
        aria-live="polite"
        className="relative z-10 w-full max-w-sm rounded-t-3xl border border-[var(--color-border)] bg-[var(--color-surface)] px-6 py-8 text-center shadow-xl sm:rounded-3xl"
        style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}
      >
        <p className="font-display text-2xl font-semibold text-[var(--color-fg)]">
          {title}
        </p>
        <p className="mt-2 text-sm text-[var(--color-muted)]">
          Яндекс Музыка готова к работе
        </p>
      </div>
    </div>
  )
}
