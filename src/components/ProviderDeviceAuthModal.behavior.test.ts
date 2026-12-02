import assert from 'node:assert/strict'
import { createServer, type ViteDevServer } from 'vite'
import { Window } from 'happy-dom'
import { after, before, describe, test } from 'node:test'
import reactPlugin from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ProviderDeviceAuthView } from '../sdk/types.ts'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))

type ReactModule = typeof import('react')
type ReactDomModule = typeof import('react-dom/client')
type ModalModule = typeof import('./ProviderDeviceAuthModal.tsx')

let dom: Window
let server: ViteDevServer | undefined
let react: ReactModule
let reactDom: ReactDomModule
let ProviderDeviceAuthModal: ModalModule['ProviderDeviceAuthModal']
let root: ReturnType<ReactDomModule['createRoot']> | undefined
let openCalls: string[] = []
let clipboardWrites: string[] = []

function installGlobal(name: string, value: unknown): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
  if (descriptor && descriptor.configurable === false) {
    return
  }
  Object.defineProperty(globalThis, name, {
    configurable: true,
    enumerable: true,
    writable: true,
    value,
  })
}

function installDom(window: Window): void {
  const source = window as unknown as Record<string, unknown>
  installGlobal('window', window)
  installGlobal('document', window.document)
  installGlobal('navigator', window.navigator)
  for (const name of [
    'HTMLElement',
    'Element',
    'Node',
    'DocumentFragment',
    'Event',
    'MouseEvent',
    'MutationObserver',
    'Document',
  ]) {
    if (source[name] != null) {
      installGlobal(name, source[name])
    }
  }
  installGlobal('getSelection', window.getSelection.bind(window))
  installGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (value: string) => {
        clipboardWrites.push(value)
      },
    },
  })

  window.open = ((url?: string | URL) => {
    openCalls.push(String(url ?? ''))
    if (String(url) === 'about:blank') {
      const location = { href: 'about:blank' }
      return {
        opener: window as unknown,
        location,
        close() {
          // no-op
        },
      } as unknown as Window
    }
    return null
  }) as typeof window.open
}

function deviceAuth(
  overrides?: Partial<ProviderDeviceAuthView>,
): ProviderDeviceAuthView {
  return {
    userCode: 'ABCD-1234',
    verificationUrl: 'https://oauth.yandex.ru/device',
    expiresAt: Date.now() + 120_000,
    statusMessage: 'Введите код в Яндексе',
    ...overrides,
  }
}

async function renderModal(
  auth: ProviderDeviceAuthView,
  handlers: { onCancel: () => void; onRetry: () => void },
): Promise<void> {
  const container = dom.document.createElement('div')
  dom.document.body.replaceChildren(container)
  root?.unmount()
  root = reactDom.createRoot(container as unknown as Element)
  await react.act(async () => {
    root?.render(
      react.createElement(ProviderDeviceAuthModal, {
        deviceAuth: auth,
        onCancel: handlers.onCancel,
        onRetry: handlers.onRetry,
      }),
    )
  })
}

before(async () => {
  dom = new Window({ url: 'http://127.0.0.1:5173/' })
  installDom(dom)
  server = await createServer({
    configFile: false,
    root: ROOT,
    plugins: [reactPlugin()],
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
    resolve: { external: true },
    ssr: { external: true },
  })
  react = (await import('react')) as unknown as ReactModule
  reactDom = (await import('react-dom/client')) as unknown as ReactDomModule
  ProviderDeviceAuthModal = (
    (await server.ssrLoadModule(
      '/src/components/ProviderDeviceAuthModal.tsx',
    )) as ModalModule
  ).ProviderDeviceAuthModal
})

after(async () => {
  root?.unmount()
  await server?.close()
  await dom?.happyDOM.close()
})

describe('ProviderDeviceAuthModal behaviour', { concurrency: false }, () => {
  test('cancel invokes onCancel and does not open Yandex', async () => {
    openCalls = []
    let cancelled = 0
    let retried = 0
    await renderModal(deviceAuth(), {
      onCancel: () => {
        cancelled += 1
      },
      onRetry: () => {
        retried += 1
      },
    })

    const cancel = dom.document.querySelector(
      '[data-testid="provider-device-cancel"]',
    ) as HTMLButtonElement | null
    assert.ok(cancel)
    await react.act(async () => {
      cancel.click()
    })
    assert.equal(cancelled, 1)
    assert.equal(retried, 0)
    assert.equal(openCalls.length, 0)
  })

  test('copy-and-open uses user gesture path via about:blank then verification URL', async () => {
    openCalls = []
    clipboardWrites = []
    installDom(dom)
    await renderModal(deviceAuth(), {
      onCancel: () => undefined,
      onRetry: () => undefined,
    })

    const cta = dom.document.querySelector(
      '[data-testid="provider-device-copy-open"]',
    ) as HTMLButtonElement | null
    assert.ok(cta)
    await react.act(async () => {
      cta.click()
    })

    assert.equal(openCalls[0], 'about:blank')
    assert.match(
      dom.document.body.textContent ?? '',
      /Ожидаем подтверждения/,
    )
    assert.equal(
      dom.document.querySelector('[data-testid="provider-device-popup-blocked"]'),
      null,
    )

    await react.act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    assert.deepEqual(clipboardWrites, ['ABCD-1234'])
  })

  test('blocked popup shows manual fallback link', async () => {
    openCalls = []
    window.open = (() => null) as typeof window.open
    await renderModal(deviceAuth(), {
      onCancel: () => undefined,
      onRetry: () => undefined,
    })
    const cta = dom.document.querySelector(
      '[data-testid="provider-device-copy-open"]',
    ) as HTMLButtonElement | null
    assert.ok(cta)
    await react.act(async () => {
      cta.click()
    })
    const blocked = dom.document.querySelector(
      '[data-testid="provider-device-popup-blocked"]',
    )
    assert.ok(blocked)
    const manual = blocked?.querySelector('a') as HTMLAnchorElement | null
    assert.ok(manual)
    assert.equal(manual.getAttribute('href'), 'https://oauth.yandex.ru/device')
    assert.match(manual.getAttribute('rel') ?? '', /noopener/)
    installDom(dom)
  })

  test('expired error keeps modal and retry fires onRetry', async () => {
    let retried = 0
    let cancelled = 0
    await renderModal(
      deviceAuth({
        errorKind: 'expired',
        statusMessage: 'Код истёк',
        expiresAt: Date.now() - 1000,
      }),
      {
        onCancel: () => {
          cancelled += 1
        },
        onRetry: () => {
          retried += 1
        },
      },
    )

    assert.match(
      dom.document.body.textContent ?? '',
      /Время действия кода закончилось/,
    )
    const retry = dom.document.querySelector(
      '[data-testid="provider-device-retry"]',
    ) as HTMLButtonElement | null
    assert.ok(retry)
    await react.act(async () => {
      retry.click()
    })
    assert.equal(retried, 1)
    assert.equal(cancelled, 0)
  })

  test('denied error keeps modal with retry', async () => {
    let retried = 0
    await renderModal(
      deviceAuth({
        errorKind: 'denied',
        statusMessage: 'Вход не подтверждён',
      }),
      {
        onCancel: () => undefined,
        onRetry: () => {
          retried += 1
        },
      },
    )
    assert.match(dom.document.body.textContent ?? '', /Вход не подтверждён/)
    const retry = dom.document.querySelector(
      '[data-testid="provider-device-retry"]',
    ) as HTMLButtonElement | null
    assert.ok(retry)
    await react.act(async () => {
      retry.click()
    })
    assert.equal(retried, 1)
  })
})
