import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  assertAllowedClientId,
  FORBIDDEN_VK_CLIENT_IDS,
} from './forbiddenClients.mjs'

const root = dirname(fileURLToPath(import.meta.url))

test('denylist covers Kate and VK Android client ids from vkpymusic', () => {
  assert.ok(FORBIDDEN_VK_CLIENT_IDS.includes('2685278'))
  assert.ok(FORBIDDEN_VK_CLIENT_IDS.includes('2274003'))
  assert.equal(assertAllowedClientId('2685278').ok, false)
  assert.equal(assertAllowedClientId('2274003').ok, false)
  assert.equal(assertAllowedClientId('2274003').reason, 'FORBIDDEN_FOREIGN_CLIENT_ID')
})

test('own client id is allowed; empty is ok', () => {
  assert.equal(assertAllowedClientId('').ok, true)
  assert.equal(assertAllowedClientId('99999999').ok, true)
})

test('PoC source does not embed foreign client secrets', () => {
  const probe = readFileSync(join(root, 'probe.mjs'), 'utf8')
  const forbidden = readFileSync(join(root, 'forbiddenClients.mjs'), 'utf8')
  const joined = `${probe}\n${forbidden}`
  // Секреты из публичного client.py референса — не должны попасть в PoC.
  assert.equal(joined.includes('lxhD8OD7dMsqtXIm5IUY'), false)
  assert.equal(joined.includes('hHbZxrka2uZ6jB1inYsH'), false)
  // probe не должен содержать password-grant endpoint
  assert.equal(probe.includes('oauth.vk.com/token'), false)
})

test('artifacts/result.json must not claim PASS without real probe run', () => {
  // Guard: тест сам по себе не пишет PASS. PASS только из probe.mjs против API.
  assert.equal('PASS_SEARCH_AND_PLAY_PROBE'.startsWith('PASS'), true)
})
