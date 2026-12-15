export type AudioBridgeSnapshot = {
  publisherConnected: boolean
  viewerConnected: boolean
  audio: string | null
}

/** Статус моста приходит как `{ state }`. Плоский ответ тестов тоже принимается. */
export function readAudioBridgeState(body: unknown): AudioBridgeSnapshot {
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const nested =
    record.state && typeof record.state === 'object'
      ? (record.state as Record<string, unknown>)
      : record
  return {
    publisherConnected: nested.publisherConnected === true,
    viewerConnected: nested.viewerConnected === true,
    audio: typeof nested.audio === 'string' ? nested.audio : null,
  }
}
