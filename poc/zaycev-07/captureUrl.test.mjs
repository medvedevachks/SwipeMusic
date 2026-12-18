import assert from 'node:assert/strict'
import test from 'node:test'
import { capturePageUrl } from './captureUrl.mjs'

test('capture page url stays on loopback', () => {
  assert.equal(capturePageUrl('http://127.0.0.1:8797/capture'), 'http://127.0.0.1:8797/capture')
  assert.equal(
    capturePageUrl('http://127.0.0.1:8797/capture?session=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'),
    'http://127.0.0.1:8797/capture?session=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  )
  assert.equal(capturePageUrl('http://127.0.0.1:8797/capture?token=secret'), null)
  assert.equal(capturePageUrl('https://127.0.0.1:8797/capture'), null)
  assert.equal(capturePageUrl('http://192.168.1.20:8797/capture'), null)
  assert.equal(capturePageUrl('http://127.0.0.1:8797/other'), null)
})
