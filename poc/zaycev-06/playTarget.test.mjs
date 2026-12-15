import assert from 'node:assert/strict'
import test from 'node:test'
import { choosePlayControl, playerMatchesHit, summarizePlayControls } from './playTarget.mjs'

test('play control waits for the page button and does not use a hidden card button', () => {
  const absent = choosePlayControl({
    controls: [],
    state: { playing: false, playerInfo: null },
    hit: { title: 'Без тебя', artist: 'Rozhden' },
  })
  assert.equal(absent.action, 'absent')

  const hiddenCard = choosePlayControl({
    controls: [
      { qa: 'track-play', aria: 'Начать воспроизведение трека', visible: false, text: '' },
    ],
    state: { playing: true, playerInfo: 'Крылья Rozhden' },
    hit: { title: 'Без тебя', artist: 'Rozhden' },
  })
  assert.equal(hiddenCard.action, 'absent')

  const listen = choosePlayControl({
    controls: [
      { qa: 'listen-track-button', title: 'Слушать', text: 'Слушать', visible: true },
      { qa: 'player-pause', visible: true, text: '' },
    ],
    state: { playing: true, playerInfo: 'Крылья Rozhden' },
    hit: { title: 'Без тебя', artist: 'Rozhden' },
  })
  assert.deepEqual(listen, { action: 'click', qa: 'listen-track-button' })

  const already = choosePlayControl({
    controls: [
      { qa: 'listen-track-button', title: 'Слушать', text: 'На паузу', visible: true },
    ],
    state: { playing: true, playerInfo: 'Без тебя Rozhden' },
    hit: { title: 'Без тебя', artist: 'Rozhden' },
  })
  assert.equal(already.action, 'already')

  const resume = choosePlayControl({
    controls: [{ qa: 'player-play', visible: true, text: '' }],
    state: { playing: false, playerInfo: 'Без тебя Rozhden' },
    hit: { title: 'Без тебя', artist: 'Rozhden' },
  })
  assert.deepEqual(resume, { action: 'click', qa: 'player-play' })

  const wrongBar = choosePlayControl({
    controls: [{ qa: 'player-play', visible: true, text: '' }],
    state: { playing: false, playerInfo: 'Крылья Rozhden' },
    hit: { title: 'Без тебя', artist: 'Rozhden' },
  })
  assert.equal(wrongBar.action, 'absent')

  assert.deepEqual(
    summarizePlayControls([
      { qa: 'listen-track-button', text: 'Слушать', title: 'Слушать', aria: null, visible: true },
      { qa: null, text: 'Войти', visible: true },
    ]),
    [{ qa: 'listen-track-button', text: 'Слушать', aria: null, title: 'Слушать', visible: true }],
  )
})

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
