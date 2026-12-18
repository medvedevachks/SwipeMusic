import assert from 'node:assert/strict'
import test from 'node:test'
import { createSessionManager } from './sessionManager.mjs'
import { captureLaunchArgs, captureTitleForSession } from './captureLaunch.mjs'

function harness(maxSessions = 3) {
  let clock = 1_000
  const workers = []
  const manager = createSessionManager({
    maxSessions,
    idleMs: 50,
    maxRestarts: 2,
    now: () => clock,
    createId: () => `id-${workers.length + 1}-${Math.random().toString(16).slice(2, 8)}`,
    captureTitle: captureTitleForSession,
    async workerFactory(session) {
      const worker = {
        sessionId: session.id,
        userId: session.userId,
        started: 0,
        stopped: 0,
        ops: [],
        async start() {
          this.started += 1
        },
        async stop() {
          this.stopped += 1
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
    advance(ms) {
      clock += ms
    },
  }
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

test('capture launch selects one titled tab and rejects unsafe flags', () => {
  const title = captureTitleForSession('abc-123456')
  const args = captureLaunchArgs(title)
  assert.equal(args.length, 1)
  assert.match(args[0], /^--auto-select-tab-capture-source-by-title=SwipeZaycev-/)
  assert.equal(args.some((arg) => /fake|disable-web-security|screen/i.test(arg)), false)
  assert.throws(() => captureLaunchArgs('--use-fake-ui-for-media-stream'), /BAD_CAPTURE_TITLE/)
  assert.deepEqual(captureLaunchArgs(null), [])
})
