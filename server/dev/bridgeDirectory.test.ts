import assert from 'node:assert/strict'
import test from 'node:test'
import { createBridgeDirectory, type DirectoryHub } from './bridgeDirectory.ts'

function hub(): DirectoryHub & { closed: string[] } {
  return {
    state: { enabled: true, publisherConnected: false, viewerConnected: false },
    publisher: null,
    viewer: null,
    closed: [],
  }
}

test('users do not share a publisher token or hub', () => {
  const legacy = hub()
  const directory = createBridgeDirectory(hub, legacy)
  const first = directory.open('user-a')
  const second = directory.open('user-b')
  assert.notEqual(first.sessionId, second.sessionId)
  assert.notEqual(first.publisherToken, second.publisherToken)
  assert.notEqual(first.hub, second.hub)
  assert.equal(directory.hubForToken(first.publisherToken)?.userId, 'user-a')
  assert.equal(directory.hubForUser('user-b')?.hub, second.hub)
  assert.equal(directory.hubForToken('user-b'), null)
  assert.equal(directory.open('user-a').sessionId, first.sessionId)
})

test('closing one user keeps the other stream', () => {
  const directory = createBridgeDirectory(hub, hub())
  const first = directory.open('user-a')
  const second = directory.open('user-b')
  const closed: string[] = []
  first.hub.viewer = {
    socket: {
      close(code: number, reason: string) {
        closed.push(`${code}:${reason}`)
      },
    },
  }
  directory.close('user-a')
  assert.deepEqual(closed, ['4001:session closed'])
  assert.equal(directory.hubForUser('user-a'), null)
  assert.equal(directory.hubForUser('user-b')?.sessionId, second.sessionId)
  assert.equal(directory.hubForToken(first.publisherToken), null)
})
