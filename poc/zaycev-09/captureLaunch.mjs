const TITLE_RE = /^SwipeZaycev-[A-Za-z0-9-]{6,40}$/

export function captureLaunchArgs(title) {
  if (title == null || title === '') return []
  if (typeof title !== 'string' || !TITLE_RE.test(title)) {
    throw new Error('BAD_CAPTURE_TITLE')
  }
  return [`--auto-select-tab-capture-source-by-title=${title}`]
}

export function captureTitleForSession(sessionId) {
  const clean = String(sessionId ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 24)
  if (clean.length < 6) {
    throw new Error('BAD_CAPTURE_TITLE')
  }
  return `SwipeZaycev-${clean}`
}
