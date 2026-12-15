export type ViewerConnectDecision = 'already' | 'refuse' | 'connect'

/** Второй LAN-клиент не открывает viewer, если слот уже занят или эта попытка уже получила отказ. */
export function decideViewerConnect(input: {
  viewerConnected: boolean
  weHoldViewer: boolean
  refusedThisAttempt: boolean
}): ViewerConnectDecision {
  if (input.weHoldViewer) {
    return 'already'
  }
  if (input.refusedThisAttempt || input.viewerConnected) {
    return 'refuse'
  }
  return 'connect'
}

export function viewerErrorStopsRetry(error: string): boolean {
  return error === 'VIEWER_OCCUPIED'
}

export type ViewerHelloDecision = 'take' | 'replace' | 'occupied'

/**
 * Слот один. Чужой открытый viewer не вытесняется.
 * Тот же id (перезагрузка той же вкладки) заменяет зависший сокет.
 * Уже закрытый сокет слот не держит.
 */
export function decideViewerHello(input: {
  current: { id: string | null; open: boolean } | null
  nextId: string | null
}): ViewerHelloDecision {
  if (!input.current || !input.current.open) {
    return 'take'
  }
  if (input.nextId && input.current.id === input.nextId) {
    return 'replace'
  }
  return 'occupied'
}
