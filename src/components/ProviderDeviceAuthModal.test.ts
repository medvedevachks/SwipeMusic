import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { friendlyProviderAuthError } from './providerAuthErrors.ts'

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
    friendlyProviderAuthError('OAuth-клиент Яндекса не настроен администратором') ??
      '',
    /временно недоступно/i,
  )
  assert.match(
    friendlyProviderAuthError('Сеть недоступна. Проверьте соединение и повторите.') ??
      '',
    /Нет связи/i,
  )
})

test('device auth modal copies only on CTA and does not auto-open Yandex', () => {
  const modal = readFileSync(
    new URL('./ProviderDeviceAuthModal.tsx', import.meta.url),
    'utf8',
  )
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

  assert.match(modal, /Скопировать код и открыть Яндекс/)
  assert.match(modal, /Ожидаем подтверждения/)
  assert.match(modal, /Получить новый код/)
  assert.match(modal, /provider-connected-flash|Подключено/)
  assert.match(modal, /sm:items-center/)
  assert.match(modal, /selectCodeForManualCopy|вручную/)

  assert.match(panel, /ProviderDeviceAuthModal/)
  assert.match(panel, /ProviderConnectedFlash/)

  // Адаптер больше не открывает Яндекс и не пишет в clipboard сам.
  assert.equal(adapter.includes('openBrowser:'), false)
  assert.equal(adapter.includes('navigator.clipboard.writeText'), false)
})
