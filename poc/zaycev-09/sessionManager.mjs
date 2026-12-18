const OCCUPYING = new Set(['starting', 'ready', 'playing', 'paused', 'stopping'])
const IDLEABLE = new Set(['ready', 'paused', 'playing'])

function clientView(session) {
  return {
    id: session.id,
    state: session.state,
    error: session.error,
    restarts: session.restarts,
    capture: session.capture,
  }
}

export function createSessionManager(options) {
  const maxSessions = options.maxSessions
  const idleMs = options.idleMs
  const maxRestarts = options.maxRestarts ?? 2
  const now = options.now ?? (() => Date.now())
  const sessions = new Map()
  let tail = Promise.resolve()

  if (!Number.isInteger(maxSessions) || maxSessions < 1) {
    throw new Error('BAD_SESSION_LIMIT')
  }

  function exclusive(task) {
    const run = tail.then(task, task)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function occupying() {
    return [...sessions.values()].filter((session) => OCCUPYING.has(session.state))
  }

  function owned(userId) {
    return occupying().find((session) => session.userId === userId) ?? null
  }

  function dropTerminal(userId) {
    for (const [id, session] of sessions) {
      if (session.userId === userId && !OCCUPYING.has(session.state)) sessions.delete(id)
    }
  }

  async function releaseHub(session) {
    if (!session || session.hubReleased) return
    session.hubReleased = true
    await options.releaseUser?.(session.userId)
  }

  function bindCrash(session) {
    const worker = session.worker
    worker?.onCrash?.((reason) => {
      if (session.worker !== worker || session.ignoreCrash) return
      if (session.state === 'stopping' || session.state === 'stopped') return
      void fail(session.userId, reason)
    })
  }

  async function finish(session) {
    session.ignoreCrash = true
    const worker = session.worker
    session.worker = null
    await worker?.stop?.().catch(() => undefined)
    session.state = 'stopped'
    await releaseHub(session)
    sessions.delete(session.id)
  }

  async function open(userId) {
    return exclusive(async () => {
      if (typeof userId !== 'string' || userId.length === 0) {
        return { ok: false, error: 'USER_REQUIRED' }
      }
      const existing = owned(userId)
      if (existing) {
        existing.lastUsed = now()
        return { ok: true, session: clientView(existing) }
      }
      dropTerminal(userId)
      if (occupying().length >= maxSessions) {
        return {
          ok: false,
          error: 'SESSION_LIMIT',
          message: `Свободных сессий нет. Лимит ${maxSessions}.`,
        }
      }
      const id = options.createId()
      const session = {
        id,
        userId,
        state: 'starting',
        error: null,
        restarts: 0,
        lastUsed: now(),
        captureTitle: options.captureTitle(id),
        capture: null,
        worker: null,
        ignoreCrash: false,
        hubReleased: false,
      }
      sessions.set(id, session)
      try {
        session.worker = await options.workerFactory(session)
        bindCrash(session)
        const started = await session.worker.start()
        session.capture = started?.capture ?? null
        session.state = 'ready'
        session.error = null
        return { ok: true, session: clientView(session) }
      } catch (error) {
        session.state = 'failed'
        session.error = error instanceof Error ? error.message : String(error)
        session.ignoreCrash = true
        const worker = session.worker
        session.worker = null
        await worker?.stop?.().catch(() => undefined)
        await releaseHub(session)
        const failed = clientView(session)
        sessions.delete(id)
        return { ok: false, error: session.error, session: failed }
      }
    })
  }

  async function command(userId, op, payload) {
    return exclusive(async () => {
      const session = owned(userId)
      if (!session || !session.worker || session.state === 'starting' || session.state === 'stopping') {
        return { ok: false, error: 'NO_SESSION' }
      }
      session.lastUsed = now()
      const result = await session.worker.command(op, payload)
      if (op === 'play' && result?.ok) session.state = 'playing'
      if (op === 'pause' && result?.ok) session.state = 'paused'
      if (op === 'resume' && result?.ok) session.state = 'playing'
      if (!result?.ok && result?.error) session.error = result.error
      return result
    })
  }

  async function stop(userId) {
    return exclusive(async () => {
      const session = owned(userId)
      if (!session) {
        dropTerminal(userId)
        return { ok: true, stopped: false }
      }
      session.state = 'stopping'
      await finish(session)
      return { ok: true, stopped: true, state: 'stopped', id: session.id }
    })
  }

  async function fail(userId, reason) {
    return exclusive(async () => {
      const session = owned(userId)
      if (!session || session.state === 'stopping') return { ok: false, error: 'NO_SESSION' }
      session.restarts += 1
      session.error = reason
      session.ignoreCrash = true
      const previous = session.worker
      session.worker = null
      await previous?.stop?.().catch(() => undefined)
      session.ignoreCrash = false
      if (session.restarts > maxRestarts) {
        session.state = 'failed'
        await releaseHub(session)
        const failed = clientView(session)
        sessions.delete(session.id)
        return { ok: false, error: 'RESTART_LIMIT', session: failed }
      }
      session.state = 'starting'
      try {
        session.worker = await options.workerFactory(session)
        bindCrash(session)
        const started = await session.worker.start()
        session.capture = started?.capture ?? null
        session.state = 'ready'
        session.error = null
        session.lastUsed = now()
        return { ok: true, session: clientView(session) }
      } catch (error) {
        session.state = 'failed'
        session.error = error instanceof Error ? error.message : String(error)
        session.ignoreCrash = true
        const worker = session.worker
        session.worker = null
        await worker?.stop?.().catch(() => undefined)
        await releaseHub(session)
        const failed = clientView(session)
        sessions.delete(session.id)
        return { ok: false, error: 'RESTART_FAILED', session: failed }
      }
    })
  }

  async function listening(session) {
    if (typeof session.worker?.listening === 'function') {
      try {
        return (await session.worker.listening()) === true
      } catch {
        return true
      }
    }
    return session.state === 'playing'
  }

  async function sweep() {
    return exclusive(async () => {
      const stopped = []
      for (const session of [...sessions.values()]) {
        if (!IDLEABLE.has(session.state)) continue
        if (now() - session.lastUsed < idleMs) continue
        if (await listening(session)) continue
        await finish(session)
        stopped.push(session.id)
      }
      return stopped
    })
  }

  return {
    open,
    command,
    stop,
    fail,
    sweep,
    status(userId) {
      const session = [...sessions.values()].find((item) => item.userId === userId) ?? null
      if (!session) return null
      return clientView(session)
    },
    occupancy() {
      return { active: occupying().length, limit: maxSessions }
    },
  }
}
