import { useCallback, useEffect, useRef, useState } from 'react'
import {
  enablePlugin,
  isProviderConnectedStatus,
  pluginRegistry,
  type AuthenticationProvider,
  type ProviderStatusAction,
  type ProviderStatusActionId,
  type ProviderStatusDescriptor,
  type ProviderStatusSeverity,
} from '../sdk'
import { getPlayerManager } from '../services/audioPlayer'
import { sourceManager } from '../sources'
import { ProviderSupportBadge } from './ProviderSupportBadge'
import {
  ProviderConnectedFlash,
  ProviderDeviceAuthModal,
} from './ProviderDeviceAuthModal'
import { friendlyProviderAuthError } from './providerAuthErrors'
import { ProviderActionAttemptTracker } from './providerActionAttempt'
import {
  isProviderActionLocked,
  watchLoginStatus,
} from './watchLoginStatus'

type ProviderAuthPanelProps = {
  pluginId: string
  /** Fallback title, если дескриптор ещё не загружен. */
  name: string
  /** Уведомление о смене статуса (например, скрыть OAuth-форму при Connected). */
  onStatusChange?: (descriptor: ProviderStatusDescriptor) => void
}

type PanelState = {
  descriptor: ProviderStatusDescriptor | null
  busy: boolean
  actionError: string | null
  pendingAction: ProviderStatusActionId | null
}

function severityClass(severity: ProviderStatusSeverity): string {
  switch (severity) {
    case 'error':
      return 'text-rose-600 dark:text-rose-400'
    case 'warning':
      return 'text-amber-700 dark:text-amber-400'
    case 'success':
      return 'text-[var(--color-accent)]'
    case 'info':
    case 'neutral':
    default:
      return 'text-[var(--color-muted)]'
  }
}

function actionButtonClass(variant: ProviderStatusAction['variant']): string {
  switch (variant) {
    case 'primary':
      return 'rounded-xl bg-[var(--color-accent)] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40'
    case 'danger':
      return 'rounded-xl border border-rose-300 px-4 py-2.5 text-sm font-medium text-rose-600 disabled:opacity-40 dark:border-rose-800 dark:text-rose-400'
    case 'secondary':
    default:
      return 'rounded-xl border border-[var(--color-border)] px-4 py-2.5 text-sm font-medium text-[var(--color-fg)] disabled:opacity-40'
  }
}

async function resolveDescriptor(
  auth: AuthenticationProvider,
  fallbackTitle: string,
): Promise<ProviderStatusDescriptor> {
  if (auth.getStatus) {
    return auth.getStatus()
  }

  const authenticated = await auth.isAuthenticated()
  const profile = authenticated
    ? ((await auth.getProfile?.()) ?? null)
    : null
  const lastSyncedAt = authenticated
    ? ((await auth.getLastSyncedAt?.()) ?? null)
    : null

  if (authenticated) {
    const details =
      lastSyncedAt != null
        ? [{ label: 'Sync', value: new Date(lastSyncedAt).toLocaleString() }]
        : undefined
    return {
      status: 'connected_premium',
      title: fallbackTitle,
      description: profile?.displayName
        ? `Connected · ${profile.displayName}`
        : 'Connected',
      severity: 'success',
      actions: [
        ...(auth.syncLibrary
          ? [
              {
                id: 'sync' as const,
                label: 'Sync library',
                variant: 'secondary' as const,
              },
            ]
          : []),
        { id: 'logout', label: 'Disconnect', variant: 'danger' },
      ],
      details,
    }
  }

  return {
    status: 'disconnected',
    title: fallbackTitle,
    description: 'Not connected',
    severity: 'neutral',
    actions: [{ id: 'login', label: 'Connect', variant: 'primary' }],
  }
}

/**
 * Универсальная панель источника.
 * Рендерит только поля ProviderStatusDescriptor — без текстов и спец-веток.
 */
export function ProviderAuthPanel({
  pluginId,
  name,
  onStatusChange,
}: ProviderAuthPanelProps) {
  const [state, setState] = useState<PanelState>({
    descriptor: null,
    busy: false,
    actionError: null,
    pendingAction: null,
  })
  const [connectedFlash, setConnectedFlash] = useState(false)
  const pendingActionRef = useRef<ProviderStatusActionId | null>(null)
  const actionAttemptsRef = useRef(new ProviderActionAttemptTracker())
  const suppressLoginError = useRef(false)
  const sawDeviceAuth = useRef(false)

  const resolveAuth = useCallback((): AuthenticationProvider | null => {
    return pluginRegistry.getAuthenticationProvider(pluginId)
  }, [pluginId])

  const publishDescriptor = useCallback(
    (descriptor: ProviderStatusDescriptor) => {
      setState((prev) => ({
        ...prev,
        descriptor,
        actionError: null,
      }))
      onStatusChange?.(descriptor)
    },
    [onStatusChange],
  )

  const refresh = useCallback(async () => {
    const auth = resolveAuth()
    if (!auth) {
      publishDescriptor({
        status: 'error',
        title: name,
        description: 'Authentication unavailable',
        severity: 'error',
        actions: [],
      })
      return
    }

    try {
      try {
        await sourceManager.getAdapter(pluginId).initialize()
      } catch {
        // Ошибки init отражает getStatus провайдера.
      }

      const descriptor = await resolveDescriptor(auth, name)

      if (
        isProviderConnectedStatus(descriptor.status) &&
        !pluginRegistry.isEnabled(pluginId)
      ) {
        enablePlugin(pluginId)
      }

      if (!isProviderConnectedStatus(descriptor.status)) {
        getPlayerManager().releaseDevice(pluginId)
      }

      publishDescriptor(descriptor)
    } catch (error) {
      publishDescriptor({
        status: 'error',
        title: name,
        description:
          error instanceof Error ? error.message : 'Provider status error',
        severity: 'error',
        actions: [],
      })
    }
  }, [name, pluginId, publishDescriptor, resolveAuth])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const runAction = async (actionId: ProviderStatusActionId) => {
    const previousAction = pendingActionRef.current
    const attempt = actionAttemptsRef.current.begin(actionId)
    const isCurrentAttempt = () => actionAttemptsRef.current.isCurrent(attempt)
    pendingActionRef.current = actionId
    setState((prev) => ({
      ...prev,
      busy: true,
      actionError: null,
      pendingAction: actionId,
    }))
    try {
      const auth = resolveAuth()
      if (!auth) {
        throw new Error('Authentication unavailable')
      }

      switch (actionId) {
        case 'login':
          if (!pluginRegistry.isEnabled(pluginId)) {
            enablePlugin(pluginId)
          }
          suppressLoginError.current = false
          await watchLoginStatus({
            login: () => auth.login(),
            readStatus: () => resolveDescriptor(auth, name),
            publish: (descriptor) => {
              if (!isCurrentAttempt()) {
                return
              }
              publishDescriptor(descriptor)
            },
            isCancelled: () =>
              suppressLoginError.current || !isCurrentAttempt(),
          })
          break
        case 'logout':
          if (previousAction === 'login') {
            suppressLoginError.current = true
          }
          await auth.logout()
          getPlayerManager().releaseDevice(pluginId)
          break
        case 'cancel_login':
          if (previousAction === 'login') {
            suppressLoginError.current = true
          }
          // Только abort Device Flow — никогда не logout/disconnect.
          if (!auth.cancelLogin) {
            break
          }
          await auth.cancelLogin()
          break
        case 'sync': {
          const syncAction = state.descriptor?.actions.find(
            (item) => item.id === 'sync',
          )
          if (syncAction?.disabled) {
            break
          }
          if (!auth.syncLibrary) {
            throw new Error('Sync is not supported')
          }
          await auth.syncLibrary()
          break
        }
        case 'reconnect_device':
          await getPlayerManager().reconnectDevice(pluginId)
          break
        default:
          break
      }

      if (!isCurrentAttempt()) {
        return
      }
      await refresh()
    } catch (error) {
      if (!isCurrentAttempt()) {
        return
      }
      if (!actionAttemptsRef.current.clearIfCurrent(attempt)) {
        return
      }
      pendingActionRef.current = null
      const raw =
        error instanceof Error ? error.message : String(error)
      const friendly = friendlyProviderAuthError(raw)
      setState((prev) => ({
        ...prev,
        busy: false,
        pendingAction: null,
        actionError: friendly,
      }))
      return
    }
    if (!isCurrentAttempt()) {
      return
    }
    if (!actionAttemptsRef.current.clearIfCurrent(attempt)) {
      return
    }
    pendingActionRef.current = null
    setState((prev) => ({ ...prev, busy: false, pendingAction: null }))
  }

  const descriptor = state.descriptor
  const manifest = pluginRegistry.has(pluginId)
    ? pluginRegistry.getManifest(pluginId)
    : null
  const supportLevel = manifest?.supportLevel ?? 'official'
  const supportDescription = manifest?.supportDescription

  useEffect(() => {
    if (descriptor?.deviceAuth) {
      sawDeviceAuth.current = true
      return
    }
    if (
      !sawDeviceAuth.current ||
      !descriptor ||
      !isProviderConnectedStatus(descriptor.status)
    ) {
      return
    }
    sawDeviceAuth.current = false
    const show = window.setTimeout(() => {
      setConnectedFlash(true)
    }, 0)
    const hide = window.setTimeout(() => {
      setConnectedFlash(false)
    }, 1600)
    return () => {
      window.clearTimeout(show)
      window.clearTimeout(hide)
    }
  }, [descriptor])

  if (!descriptor) {
    return (
      <section
        className="space-y-2 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
        aria-busy="true"
      >
        <h2 className="font-display text-lg font-semibold text-[var(--color-fg)]">
          {name}
        </h2>
        <ProviderSupportBadge
          level={supportLevel}
          description={supportDescription}
        />
      </section>
    )
  }

  const setup = descriptor.deviceAuth ? undefined : descriptor.setup
  const showInlineDetails =
    !descriptor.deviceAuth &&
    Boolean(descriptor.details && descriptor.details.length > 0)

  return (
    <section className="space-y-4 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
      <div className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="font-display text-lg font-semibold text-[var(--color-fg)]">
            {descriptor.title}
          </h2>
          <ProviderSupportBadge level={supportLevel} />
        </div>
        {supportDescription ? (
          <p className="text-xs text-[var(--color-muted)]">{supportDescription}</p>
        ) : null}
        <p className={`text-sm ${severityClass(descriptor.severity)}`}>
          {descriptor.deviceAuth
            ? 'Следуйте шагам в окне подключения'
            : descriptor.description}
        </p>
      </div>

      {setup ? (
        <div className="space-y-3">
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]">
              {setup.title}
            </p>
            <p className="text-sm text-[var(--color-muted)]">
              {setup.description}
            </p>
          </div>
          {setup.steps.length > 0 ? (
            <ol className="list-decimal space-y-2 pl-5 text-sm text-[var(--color-muted)]">
              {setup.steps.map((step) => (
                <li key={step.title}>
                  <span className="text-[var(--color-fg)]">{step.title}</span>
                  {step.description ? (
                    <p className="mt-0.5 text-[var(--color-muted)]">
                      {step.description}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : null}
          {setup.documentationUrl ? (
            <a
              href={setup.documentationUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex rounded-xl border border-[var(--color-border)] px-4 py-2.5 text-sm font-medium text-[var(--color-fg)]"
            >
              {setup.documentationLabel ?? setup.documentationUrl}
            </a>
          ) : null}
        </div>
      ) : null}

      {showInlineDetails ? (
        <ul className="space-y-1 text-xs text-[var(--color-muted)]">
          {descriptor.details?.map((detail) => (
            <li key={detail.label}>
              {detail.label}: {detail.value}
            </li>
          ))}
        </ul>
      ) : null}

      {state.actionError ? (
        <p className="text-sm text-rose-600 dark:text-rose-400">
          {state.actionError}
        </p>
      ) : null}

      {!descriptor.deviceAuth && descriptor.actions.length > 0 ? (
        <div className="flex flex-wrap items-start gap-3">
          {descriptor.actions.map((action) => (
            <div key={action.id} className="flex max-w-full flex-col gap-1">
              <button
                type="button"
                className={actionButtonClass(action.variant)}
                disabled={isProviderActionLocked(
                  state.pendingAction,
                  state.busy,
                  action.id,
                  action.disabled,
                )}
                onClick={() => {
                  void runAction(action.id)
                }}
              >
                {action.label}
              </button>
              {action.disabled && action.hint ? (
                <p className="text-xs text-[var(--color-muted)]">{action.hint}</p>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {descriptor.deviceAuth ? (
        <ProviderDeviceAuthModal
          key={`${descriptor.deviceAuth.userCode}:${descriptor.deviceAuth.errorKind ?? 'ok'}`}
          deviceAuth={descriptor.deviceAuth}
          onCancel={() => {
            void runAction('cancel_login')
          }}
          onRetry={() => {
            void (async () => {
              suppressLoginError.current = true
              try {
                const auth = resolveAuth()
                if (auth?.cancelLogin) {
                  await auth.cancelLogin()
                }
              } catch {
                // Повтор важнее ошибки отмены Device Flow.
              }
              suppressLoginError.current = false
              await runAction('login')
            })()
          }}
        />
      ) : null}

      <ProviderConnectedFlash open={connectedFlash} />
    </section>
  )
}
