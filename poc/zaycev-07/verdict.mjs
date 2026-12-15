export function zaycevCaptureVerdict(dom) {
  const technical = []
  const audio = dom?.audioElementCount ?? 0
  const video = dom?.videoElementCount ?? 0
  if (audio === 0 && video === 0) {
    technical.push('NO_MEDIA_ELEMENT')
  }
  technical.push('NO_SILENT_OUTPUT_TAP')
  if (dom?.getDisplayMedia) {
    technical.push('GET_DISPLAY_MEDIA_NEEDS_USER_SHARE')
  }
  return {
    forwardToSwipe: false,
    status: 'BLOCKED',
    technical,
    license: 'RETRANSMISSION_NOT_LICENSED',
  }
}

export function webrtcToneContract(verdict) {
  return {
    ok: true,
    transport: 'tone.wav',
    connectedToZaycev: false,
    signalingPath: '/api/dev/audio-bridge/ws',
    bind: '127.0.0.1',
    zaycev: verdict,
  }
}
