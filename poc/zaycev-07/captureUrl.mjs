export function capturePageUrl(value) {
  let url
  try {
    url = new URL(String(value ?? ''))
  } catch {
    return null
  }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/capture') {
    return null
  }
  if (url.username || url.password) {
    return null
  }
  const session = url.searchParams.get('session')
  const keys = [...url.searchParams.keys()]
  if (keys.length > 1 || (keys.length === 1 && keys[0] !== 'session')) {
    return null
  }
  if (session && !/^[0-9a-f-]{36}$/i.test(session)) {
    return null
  }
  return url.origin + url.pathname + (session ? `?session=${session}` : '')
}
