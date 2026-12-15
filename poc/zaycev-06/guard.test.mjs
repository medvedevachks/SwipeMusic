import assert from 'node:assert/strict'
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
