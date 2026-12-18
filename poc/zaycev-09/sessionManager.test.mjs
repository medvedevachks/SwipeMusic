import assert from 'node:assert/strict'
import test from 'node:test'
import { createSessionManager } from './sessionManager.mjs'
import { captureConfirmed, captureLaunchArgs, captureTitleForSession } from './captureLaunch.mjs'

function harness(maxSessions = 3, hooks = {}) {
  let clock = 1_000
  const workers = []
  const released = []
  const manager = createSessionManager({
    maxSessions,
    idleMs: 50,
    maxRestarts: 2,
    now: () => clock,
    createId: () => `id-${workers.length + 1}-${Math.random().toString(16).slice(2, 8)}`,
    captureTitle: captureTitleForSession,
    async releaseUser(userId) {
      released.push(userId)
    },
    async workerFactory(session) {
      const worker = {
        sessionId: session.id,
        userId: session.userId,
        started: 0,
        stopped: 0,
        ops: [],
        crashHandler: null,
        onCrash(handler) {
          this.crashHandler = handler
        },
        emit(reason) {
          this.crashHandler?.(reason)
        },
        async start() {
          if (hooks.failStart) throw new Error('CAPTURE_UNCONFIRMED')
          await new Promise((resolve) => setTimeout(resolve, 15))
          this.started += 1
          return { capture: { audioTracks: 1, publisherConnected: true, surface: 'browser' } }
        },
        async stop() {
          this.stopped += 1
          const handler = this.crashHandler
          handler?.('browser closed')
          this.crashHandler = null
        },
        async command(op) {
          this.ops.push(op)
          return { ok: true }
        },
      }
      workers.push(worker)
      return worker
    },
  })
  return {
    manager,
    workers,
    released,
    advance(ms) {
      clock += ms
    },
  }
}

async function until(predicate) {
  const started = Date.now()
  while (Date.now() - started < 1000) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail('timed out')
}

test('three users get separate workers and a fourth is refused', async () => {
  const { manager, workers } = harness()
  const opened = []
  for (const userId of ['a', 'b', 'c']) {
    const result = await manager.open(userId)
    assert.equal(result.ok, true)
    opened.push(result.session.id)
  }
  assert.equal(new Set(opened).size, 3)
  assert.equal(new Set(workers.map((worker) => worker.sessionId)).size, 3)
  const limited = await manager.open('d')
  assert.equal(limited.ok, false)
  assert.equal(limited.error, 'SESSION_LIMIT')
  assert.equal(workers.length, 3)
})

test('stopping one user does not stop the others', async () => {
  const { manager, workers } = harness()
  await manager.open('a')
  await manager.open('b')
  await manager.open('c')
  const stopped = await manager.stop('b')
  assert.equal(stopped.stopped, true)
  assert.equal(workers[1].stopped, 1)
  assert.equal(workers[0].stopped, 0)
  assert.equal(workers[2].stopped, 0)
  const again = await manager.command('b', 'pause')
  assert.equal(again.error, 'NO_SESSION')
  const kept = await manager.command('a', 'pause')
  assert.equal(kept.ok, true)
  assert.deepEqual(workers[0].ops, ['pause'])
})

test('a crashed worker restarts twice and then stays failed', async () => {
  const { manager, workers } = harness()
  await manager.open('a')
  await manager.open('b')
  const first = await manager.fail('b', 'tab closed')
  assert.equal(first.ok, true)
  const second = await manager.fail('b', 'tab closed')
  assert.equal(second.ok, true)
  const third = await manager.fail('b', 'tab closed')
  assert.equal(third.error, 'RESTART_LIMIT')
  assert.equal(workers[0].stopped, 0)
  const still = await manager.command('a', 'next')
  assert.equal(still.ok, true)
})

test('idle sessions are removed without a restart loop', async () => {
  const { manager, workers, advance } = harness()
  await manager.open('a')
  advance(49)
  assert.deepEqual(await manager.sweep(), [])
  advance(1)
  const swept = await manager.sweep()
  assert.equal(swept.length, 1)
  assert.equal(workers[0].stopped, 1)
  assert.deepEqual(await manager.sweep(), [])
})

test('a failed start frees the slot and the same user can retry', async () => {
  const broken = harness(1, { failStart: true })
  const failed = await broken.manager.open('a')
  assert.equal(failed.ok, false)
  assert.equal(failed.error, 'CAPTURE_UNCONFIRMED')
  assert.equal(failed.session.state, 'failed')
  assert.deepEqual(broken.released, ['a'])
  assert.deepEqual(broken.manager.occupancy(), { active: 0, limit: 1 })
  const retry = harness(1)
  const opened = await retry.manager.open('a')
  assert.equal(opened.ok, true)
  assert.equal(opened.session.state, 'ready')
})

test('after the restart limit the user can start again', async () => {
  const { manager, released } = harness(1)
  await manager.open('a')
  assert.equal((await manager.fail('a', 'tab closed')).ok, true)
  assert.equal((await manager.fail('a', 'tab closed')).ok, true)
  const limited = await manager.fail('a', 'tab closed')
  assert.equal(limited.error, 'RESTART_LIMIT')
  assert.equal(limited.session.state, 'failed')
  assert.deepEqual(released, ['a'])
  assert.deepEqual(manager.occupancy(), { active: 0, limit: 1 })
  const again = await manager.open('a')
  assert.equal(again.ok, true)
  assert.equal(again.session.restarts, 0)
})

test('status does not list another user', async () => {
  const { manager } = harness()
  await manager.open('alpha-user')
  await manager.open('beta-user')
  const own = manager.status('alpha-user')
  assert.equal(own.userId, undefined)
  assert.equal(JSON.stringify(own).includes('beta-user'), false)
  assert.equal(manager.status('missing'), null)
  assert.deepEqual(manager.occupancy(), { active: 2, limit: 3 })
  assert.equal(manager.snapshot, undefined)
})

test('concurrent opens keep one worker per user and the configured limit', async () => {
  const { manager, workers } = harness(3)
  const same = await Promise.all([manager.open('a'), manager.open('a'), manager.open('a')])
  assert.equal(same.every((result) => result.ok && result.session.id === same[0].session.id), true)
  assert.equal(workers.length, 1)
  const raced = await Promise.all(['b', 'c', 'd', 'e'].map((userId) => manager.open(userId)))
  assert.equal(raced.filter((result) => result.ok).length, 2)
  assert.equal(raced.filter((result) => result.error === 'SESSION_LIMIT').length, 2)
  assert.equal(workers.length, 3)
})

test('concurrent play commands stay on the same worker', async () => {
  const { manager, workers } = harness()
  await manager.open('a')
  const played = await Promise.all(Array.from({ length: 8 }, () => manager.command('a', 'play', { hit: { externalId: '1' } })))
  assert.equal(played.every((result) => result.ok), true)
  assert.equal(workers.length, 1)
  assert.equal(workers[0].ops.length, 8)
  assert.equal(workers[0].stopped, 0)
  assert.equal(manager.status('a').state, 'playing')
})

test('an actual browser close restarts twice and then releases only that user', async () => {
  const { manager, workers, released } = harness()
  await manager.open('a')
  await manager.open('b')
  const runningB = () => workers.filter((worker) => worker.userId === 'b' && worker.started === 1)
  workers[1].emit('browser closed')
  await until(() => runningB().length === 2)
  runningB().at(-1).emit('browser closed')
  await until(() => runningB().length === 3)
  runningB().at(-1).emit('browser closed')
  await until(() => released.includes('b') && manager.occupancy().active === 1)
  assert.equal(released.includes('a'), false)
  assert.equal(workers[0].stopped, 0)
  const kept = await manager.command('a', 'pause')
  assert.equal(kept.ok, true)
  const retry = await manager.open('b')
  assert.equal(retry.ok, true)
})

test('playback keeps the session past the idle timeout', async () => {
  const { manager, workers, advance } = harness()
  await manager.open('a')
  await manager.command('a', 'play')
  advance(1_000)
  assert.deepEqual(await manager.sweep(), [])
  assert.equal(workers[0].stopped, 0)
  workers[0].listening = async () => true
  await manager.command('a', 'pause')
  advance(1_000)
  assert.deepEqual(await manager.sweep(), [])
  workers[0].listening = async () => false
  advance(50)
  assert.equal((await manager.sweep()).length, 1)
  assert.equal(workers[0].stopped, 1)
})

test('capture confirmation requires a browser tab, an audio track and a publisher', () => {
  assert.equal(captureConfirmed({ audioTracks: 1, publisherConnected: true, surface: 'browser' }), true)
  assert.equal(captureConfirmed({ audioTracks: 0, publisherConnected: true, surface: 'browser' }), false)
  assert.equal(captureConfirmed({ audioTracks: 1, publisherConnected: false, surface: 'browser' }), false)
  assert.equal(captureConfirmed({ audioTracks: 1, publisherConnected: true, surface: 'monitor' }), false)
  assert.equal(captureConfirmed({ audioTracks: 1, publisherConnected: true, surface: 'browser', error: 'NotAllowedError' }), false)
  assert.equal(captureConfirmed(null), false)
})

test('capture launch selects one titled tab and rejects unsafe flags', () => {
  const title = captureTitleForSession('abc-123456')
  const args = captureLaunchArgs(title)
  assert.equal(args.length, 1)
  assert.match(args[0], /^--auto-select-tab-capture-source-by-title=SwipeZaycev-/)
  assert.equal(args.some((arg) => /fake|disable-web-security|screen/i.test(arg)), false)
  assert.throws(() => captureLaunchArgs('--use-fake-ui-for-media-stream'), /BAD_CAPTURE_TITLE/)
  assert.deepEqual(captureLaunchArgs(null), [])
})
