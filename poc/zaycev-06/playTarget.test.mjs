import assert from 'node:assert/strict'
import test from 'node:test'
import { playerMatchesHit } from './playTarget.mjs'

test('player info matches the selected title and artist', () => {
  assert.equal(
    playerMatchesHit('Крылья Rozhden', { title: 'Крылья', artist: 'Rozhden' }).ok,
    true,
  )
  assert.equal(
    playerMatchesHit('Без тебя Rozhden', { title: 'Крылья', artist: 'Rozhden' }).ok,
    false,
  )
  assert.equal(playerMatchesHit('', { title: 'Крылья', artist: 'Rozhden' }).ok, false)
})
