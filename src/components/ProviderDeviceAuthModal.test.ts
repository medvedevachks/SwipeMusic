import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { friendlyProviderAuthError } from './providerAuthErrors.ts'
import { detectDeviceAuthPhase } from './providerDeviceAuthPhase.ts'

test('friendlyProviderAuthError hides cancel and softens technical failures', () => {
  assert.equal(friendlyProviderAuthError('Yandex OAuth aborted'), null)
  assert.equal(friendlyProviderAuthError('Ожидание отменено'), null)
  assert.match(
    friendlyProviderAuthError('Код истёк') ?? '',
    /новый код/i,
  )
  assert.match(
    friendlyProviderAuthError('Доступ отклонён пользователем') ?? '',
    /не подтверждён/i,
  )
  assert.match(
    friendlyProviderAuthError(
      'OAuth-клиент Яндекса не настроен администратором',
    ) ?? '',
    /временно недоступно/i,
  )
})

test('detectDeviceAuthPhase prefers explicit errorKind over timer heuristics', () => {
  assert.equal(
    detectDeviceAuthPhase(
      { statusMessage: 'ok', errorKind: 'expired' },
      120,
      false,
    ),
    'expired',
  )
  assert.equal(
    detectDeviceAuthPhase(
      { statusMessage: 'ok', errorKind: 'denied' },
      120,
      true,
    ),
    'denied',
  )
  assert.equal(
    detectDeviceAuthPhase({ statusMessage: 'Введите код' }, 60, false),
    'code',
  )
  assert.equal(
    detectDeviceAuthPhase({ statusMessage: 'Введите код' }, 60, true),
    'waiting',
  )
})

test('adapter cancel path and panel wiring avoid logout for device cancel', () => {
  const panel = readFileSync(
    new URL('./ProviderAuthPanel.tsx', import.meta.url),
    'utf8',
  )
  const adapter = readFileSync(
    new URL(
      '../sources/adapters/yandex-music/YandexMusicAdapter.ts',
      import.meta.url,
    ),
    'utf8',
  )
  assert.match(panel, /runAction\('cancel_login'\)/)
  assert.match(panel, /auth\.cancelLogin/)
  assert.equal(panel.includes("void runAction('logout')"), false)
  assert.equal(panel.includes('await auth.logout()'), true) // disconnect only
  assert.match(panel, /case 'cancel_login':[\s\S]*?await auth\.cancelLogin\(\)/)
  assert.equal(
    /case 'cancel_login':[\s\S]*?auth\.logout\(\)/.test(panel),
    false,
  )
  assert.match(adapter, /async cancelLogin\(/)
  assert.match(adapter, /device flow cancelled/)
  assert.match(adapter, /loginGeneration/)
  assert.match(adapter, /id: 'cancel_login'/)
  assert.equal(adapter.includes("label: 'Отмена'"), true)
  assert.equal(adapter.includes("id: 'logout', label: 'Отмена'"), false)

  const cancelBody = adapter.slice(
    adapter.indexOf('private async cancelLogin'),
    adapter.indexOf('async initialize'),
  )
  assert.equal(cancelBody.includes('disconnectYandexAccount'), false)
  assert.equal(cancelBody.includes('clearStoredLibrary'), false)
  assert.equal(cancelBody.includes('deleteYandexConnection'), false)
})
