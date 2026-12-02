import assert from 'node:assert/strict'
import test from 'node:test'
import { ProviderActionAttemptTracker } from './providerActionAttempt.ts'

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

test('older login settle does not clear newer overlapping login', () => {
  const tracker = new ProviderActionAttemptTracker()
  const first = tracker.begin('login')
  const second = tracker.begin('login')

  assert.equal(tracker.isCurrent(first), false)
  assert.equal(tracker.isCurrent(second), true)
  assert.equal(tracker.pendingActionId, 'login')

  // Старый login завершился (cancel/error) — не трогаем busy нового.
  assert.equal(tracker.clearIfCurrent(first), false)
  assert.equal(tracker.pendingActionId, 'login')
  assert.equal(tracker.currentAttempt, second)

  assert.equal(tracker.clearIfCurrent(second), true)
  assert.equal(tracker.pendingActionId, null)
})

test('overlapping login publishes only from the current attempt', async () => {
  const tracker = new ProviderActionAttemptTracker()
  const published: string[] = []

  const runLogin = async (label: string, gate: Promise<void>) => {
    const attempt = tracker.begin('login')
    const publish = (value: string) => {
      if (!tracker.isCurrent(attempt)) {
        return
      }
      published.push(value)
    }
    publish(`${label}:start`)
    await gate
    if (!tracker.isCurrent(attempt)) {
      return
    }
    publish(`${label}:done`)
    tracker.clearIfCurrent(attempt)
  }

  let releaseOld: () => void = () => undefined
  const oldGate = new Promise<void>((resolve) => {
    releaseOld = resolve
  })
  let releaseNew: () => void = () => undefined
  const newGate = new Promise<void>((resolve) => {
    releaseNew = resolve
  })

  const oldLogin = runLogin('old', oldGate)
  await delay(0)
  const newLogin = runLogin('new', newGate)

  releaseOld()
  await oldLogin
  assert.deepEqual(published, ['old:start', 'new:start'])

  releaseNew()
  await newLogin
  assert.deepEqual(published, ['old:start', 'new:start', 'new:done'])
  assert.equal(tracker.pendingActionId, null)
})
