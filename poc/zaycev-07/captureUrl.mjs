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
  return url.origin + url.pathname
}
