import assert from 'node:assert/strict'
import test from 'node:test'
import {
  readZaycevListenRole,
  readZaycevViewerId,
  ZAYCEV_LISTEN_ROLE_KEY,
  ZAYCEV_VIEWER_ID_KEY,
} from './listenRole.ts'

function memory() {
  const values = new Map<string, string>()
  return {
    getItem(key: string) {
      return values.get(key) ?? null
    },
    setItem(key: string, value: string) {
      values.set(key, value)
    },
  }
}

test('listen role defaults to control until this device opts in', () => {
  const store = memory()
  assert.equal(readZaycevListenRole(null), 'control')
  assert.equal(readZaycevListenRole(store), 'control')
  store.setItem(ZAYCEV_LISTEN_ROLE_KEY, 'receiver')
  assert.equal(readZaycevListenRole(store), 'receiver')
  store.setItem(ZAYCEV_LISTEN_ROLE_KEY, 'control')
  assert.equal(readZaycevListenRole(store), 'control')
})

test('viewer id stays on the same tab and is not a hostname', () => {
  const store = memory()
  const first = readZaycevViewerId(store)
  assert.equal(readZaycevViewerId(store), first)
  assert.equal(store.getItem(ZAYCEV_VIEWER_ID_KEY), first)
  assert.equal(first.includes('192.168.'), false)
})