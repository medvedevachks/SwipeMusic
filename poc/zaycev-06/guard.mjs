const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function authorizeDevRequest(input) {
  if (input.nodeEnv === 'production') {
    return { ok: false, status: 403, error: 'DEV_ONLY' }
  }
  if (!LOOPBACK.has(input.remoteAddress ?? '')) {
    return { ok: false, status: 403, error: 'LOOPBACK_ONLY' }
  }
  const expected = `Bearer ${input.token}`
  if (!input.token || input.authorization !== expected) {
    return { ok: false, status: 401, error: 'UNAUTHORIZED' }
  }
  return { ok: true }
}
