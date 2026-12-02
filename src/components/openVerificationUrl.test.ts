import assert from 'node:assert/strict'
import test from 'node:test'
import { openVerificationUrl } from './openVerificationUrl.ts'

test('openVerificationUrl writes location after about:blank and clears opener', () => {
  const calls: Array<{ url: string; target?: string }> = []
  const location = { href: 'about:blank' }
  const child = {
    opener: {} as unknown,
    location,
    close() {
      // no-op
    },
  }

  const result = openVerificationUrl(
    'https://oauth.yandex.ru/device',
    (url, target) => {
      calls.push({ url: String(url), target })
      assert.equal(url, 'about:blank')
      assert.equal(target, '_blank')
      return child as unknown as Window
    },
  )

  assert.equal(result.opened, true)
  assert.equal(calls.length, 1)
  assert.equal(child.opener, null)
  assert.equal(location.href, 'https://oauth.yandex.ru/device')
})

test('openVerificationUrl reports blocked popup', () => {
  const result = openVerificationUrl('https://oauth.yandex.ru/device', () => null)
  assert.equal(result.opened, false)
})
