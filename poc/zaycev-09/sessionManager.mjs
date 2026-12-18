const ACTIVE = new Set(['starting', 'ready', 'playing', 'paused', 'failed'])

function view(session) {
  return {
    id: session.id,
    userId: session.userId,
    state: session.state,
    error: session.error,
    restarts: session.restarts,
    captureTitle: session.captureTitle,
  }
}

export function createSessionManager(options) {
  const maxSessions = options.maxSessions
  const idleMs = options.idleMs
  const maxRestarts = options.maxRestarts ?? 2
  const now = options.now ?? (() => Date.now())
  const sessions = new Map()

  if (!Number.isInteger(maxSessions) || maxSessions < 1) {
    throw new Error('BAD_SESSION_LIMIT')
  }

  function activeSessions() {
    return [...sessions.values()].filter((session) => ACTIVE.has(session.state))
  }

  function owned(userId) {
    return activeSessions().find((session) => session.userId === userId) ?? null
  }

  async function open(userId) {
    if (typeof userId !== 'string' || userId.length === 0) {
      return { ok: false, error: 'USER_REQUIRED' }
    }
    const existing = owned(userId)
    if (existing) {
      existing.lastUsed = now()
      return { ok: true, session: view(existing) }
    }
    if (activeSessions().length >= maxSessions) {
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
      worker: null,
    }
    sessions.set(id, session)
    try {
      session.worker = await options.workerFactory(session)
      await session.worker.start()
      session.state = 'ready'
      session.error = null
    } catch (error) {
      session.state = 'failed'
      session.error = error instanceof Error ? error.message : String(error)
      await session.worker?.stop?.().catch(() => undefined)
    }
    return { ok: session.state === 'ready', session: view(session), error: session.error }
  }

  async function command(userId, op, payload) {
    const session = owned(userId)
    if (!session || !session.worker) {
      return { ok: false, error: 'NO_SESSION' }
    }
    session.lastUsed = now()
    const result = await session.worker.command(op, payload)
    if (op === 'play' && result?.ok) session.state = 'playing'
    if (op === 'pause' && result?.ok) session.state = 'paused'
    if (op === 'resume' && result?.ok) session.state = 'playing'
    if (!result?.ok && result?.error) session.error = result.error
    return result
  }

  async function stop(userId) {
    const session = owned(userId)
    if (!session) return { ok: true, stopped: false }
    session.state = 'stopping'
    await session.worker?.stop?.().catch(() => undefined)
    session.state = 'stopped'
    session.worker = null
    return { ok: true, stopped: true, id: session.id }
  }

  async function fail(userId, reason) {
    const session = owned(userId)
    if (!session) return { ok: false, error: 'NO_SESSION' }
    session.restarts += 1
    if (session.restarts > maxRestarts) {
      session.state = 'failed'
      session.error = reason
      await session.worker?.stop?.().catch(() => undefined)
      session.worker = null
      return { ok: false, error: 'RESTART_LIMIT', session: view(session) }
    }
    session.state = 'starting'
    session.error = reason
    try {
      await session.worker?.stop?.().catch(() => undefined)
      session.worker = await options.workerFactory(session)
      await session.worker.start()
      session.state = 'ready'
      session.error = null
      return { ok: true, session: view(session) }
    } catch (error) {
      session.state = 'failed'
      session.error = error instanceof Error ? error.message : String(error)
      return { ok: false, error: 'RESTART_FAILED', session: view(session) }
    }
  }

  async function sweep() {
    const stale = activeSessions().filter((session) => now() - session.lastUsed >= idleMs)
    const stopped = []
    for (const session of stale) {
      await stop(session.userId)
      stopped.push(session.id)
    }
    return stopped
  }

  return {
    open,
    command,
    stop,
    fail,
    sweep,
    snapshot() {
      return activeSessions().map(view)
    },
  }
}
