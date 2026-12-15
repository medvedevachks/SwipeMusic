import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { authorizeDevRequest } from './guard.mjs'

const token = 'test-token'

test('DEV bot rejects missing token, non-loopback, and production', () => {
  assert.equal(
    authorizeDevRequest({
      nodeEnv: 'development',
      remoteAddress: '127.0.0.1',
      authorization: 'Bearer wrong',
      token,
    }).status,
    401,
  )
  assert.equal(
    authorizeDevRequest({
      nodeEnv: 'development',
      remoteAddress: '10.0.0.8',
      authorization: `Bearer ${token}`,
      token,
    }).error,
    'LOOPBACK_ONLY',
  )
  assert.equal(
    authorizeDevRequest({
      nodeEnv: 'production',
      remoteAddress: '127.0.0.1',
      authorization: `Bearer ${token}`,
      token,
    }).error,
    'DEV_ONLY',
  )
  assert.equal(
    authorizeDevRequest({
      nodeEnv: 'development',
      remoteAddress: '::1',
      authorization: `Bearer ${token}`,
      token,
    }).ok,
    true,
  )
})

test('a closed player tab reopens in the same Chrome before a second launch', () => {
  const bot = readFileSync(new URL('./bot.mjs', import.meta.url), 'utf8')
  const start = bot.slice(bot.indexOf('async start()'), bot.indexOf('async stop()'))
  const reopen = start.indexOf('reopenPlayer()')
  const launch = start.indexOf('launchPersistentContext')
  assert.ok(reopen > 0 && launch > reopen)
  const read = bot.slice(bot.indexOf('async readState()'), bot.indexOf('async search('))
  assert.match(read, /BROWSER_OFFLINE/)
  assert.match(read, /pageClosed\(\)/)
})
