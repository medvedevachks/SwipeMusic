import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DeviceLoginGeneration,
  waitUntilAborted,
} from './deviceLoginGeneration.ts'

test('Connect → expired → Retry → new code survives old abort cleanup', async () => {
  const generation = new DeviceLoginGeneration()
  let pendingCode: string | null = null
  let pendingError: 'expired' | null = null

  const attempt1 = generation.begin()
  pendingCode = 'OLD-CODE'
  const abort1 = new AbortController()

  // Имитация expired: модалка остаётся, login паркуется до abort.
  pendingError = 'expired'
  const oldAttemptFinishing = (async () => {
    await waitUntilAborted(abort1.signal)
    // Как в beginLogin catch: чистим pending только если попытка ещё актуальна.
    if (generation.isCurrent(attempt1)) {
      pendingCode = null
      pendingError = null
    }
  })()

  // Retry: инвалидация + новый Device Flow с новым кодом.
  generation.invalidate()
  abort1.abort()
  const attempt2 = generation.begin()
  pendingCode = 'NEW-CODE'
  pendingError = null
  assert.equal(generation.isCurrent(attempt2), true)
  assert.equal(generation.isCurrent(attempt1), false)

  await oldAttemptFinishing

  assert.equal(pendingCode, 'NEW-CODE')
  assert.equal(pendingError, null)
})

test('cancel invalidates attempt so parked cleanup is a no-op', async () => {
  const generation = new DeviceLoginGeneration()
  let pendingCode: string | null = 'CODE'
  const attempt = generation.begin()
  const abort = new AbortController()

  const parked = (async () => {
    await waitUntilAborted(abort.signal)
    if (generation.isCurrent(attempt)) {
      pendingCode = null
    }
  })()

  generation.invalidate()
  abort.abort()
  await parked
  // Cancel сам чистит UI-состояние отдельно; важно, что parked не гоняет повторный clear
  // поверх уже начатой следующей попытки — здесь после invalidate код мог бы остаться
  // если cancel ещё не очистил, но clear от старой попытки не сработает.
  assert.equal(pendingCode, 'CODE')
})
