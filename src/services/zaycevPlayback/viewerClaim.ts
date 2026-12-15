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
