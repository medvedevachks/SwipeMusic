import { useEffect, useRef, useState } from 'react'
import { createRemoteCandidateQueue } from '../../services/devAudioBridge/audioPath.ts'
import { readAudioBridgeState } from '../../services/zaycevPlayback/bridgeState.ts'
import {
  currentZaycevPhoneConnection,
  noteZaycevPhoneAudio,
  readPhoneAudioStats,
  resetZaycevPhoneAudio,
} from '../../services/zaycevPlayback/phoneAudio.ts'
import {
  readZaycevListenRole,
  readZaycevViewerId,
  ZAYCEV_LISTEN_ROLE_KEY,
  type ZaycevListenRole,
} from '../../services/zaycevPlayback/listenRole.ts'
import { decideViewerConnect, viewerErrorStopsRetry } from '../../services/zaycevPlayback/viewerClaim.ts'
import { useZaycevSession, zaycevCommandGeneration } from '../../services/zaycevPlayback/zaycevSession'

const SILENT_WAV =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA='

function wsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}/api/dev/audio-bridge/ws`
}

/**
 * Слушатель для iPhone в обычном Swipe. На ПК звук остаётся у вкладки Chrome,
 * чтобы не занимать единственного viewer и не дублировать трек.
 * Захват вкладки по-прежнему только вручную.
 */
export default function ZaycevLanListener() {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const peerRef = useRef<RTCPeerConnection | null>(null)
  const [needsGesture, setNeedsGesture] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [role, setRole] = useState<ZaycevListenRole>(() =>
    readZaycevListenRole(typeof window === 'undefined' ? null : window.localStorage),
  )

  useEffect(() => {
    if (import.meta.env.DEV !== true || role !== 'receiver') {
      return
    }
    const viewerId = readZaycevViewerId(window.sessionStorage)
    let stopped = false
    let connecting = false
    let socket: WebSocket | null = null
    let peer: RTCPeerConnection | null = null
    const pending = createRemoteCandidateQueue<RTCIceCandidateInit | null>()
    let chain = Promise.resolve()

    const close = () => {
      const hadPeer = peer != null
      const currentSocket = socket
      socket = null
      connecting = false
      peer?.close()
      peer = null
      peerRef.current = null
      if (currentSocket) {
        currentSocket.onclose = null
        currentSocket.close()
      }
      if (audioRef.current) {
        audioRef.current.srcObject = null
      }
      if (hadPeer) {
        resetZaycevPhoneAudio()
      }
    }

    const connect = async () => {
      if (stopped || socket || connecting) {
        return
      }
      connecting = true
      let iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]
      let policy: RTCIceTransportPolicy = 'all'
      try {
        const ice = await fetch('/api/dev/audio-bridge/ice', { credentials: 'include' })
        if (ice.ok) {
          const body = (await ice.json()) as { policy?: string; iceServers?: RTCIceServer[] }
          if (Array.isArray(body.iceServers) && body.iceServers.length > 0) {
            iceServers = body.iceServers
          }
          if (body.policy === 'relay') {
            policy = 'relay'
          }
        }
      } catch {
        setNote('TURN ещё не ответил.')
      }
      if (stopped || policy !== 'relay') {
        connecting = false
        if (policy !== 'relay') {
          setNote('Локальный TURN не подтверждён. Звук на телефон не включается.')
        }
        return
      }
      socket = new WebSocket(wsUrl())
      connecting = false
      socket.onopen = () => {
        socket?.send(JSON.stringify({ type: 'hello', role: 'viewer', viewerId }))
      }
      socket.onmessage = (event) => {
        chain = chain.then(async () => {
          let message: Record<string, unknown>
          try {
            message = JSON.parse(String(event.data)) as Record<string, unknown>
          } catch {
            return
          }
          if (message.type === 'error') {
            const error = String(message.error ?? 'WebRTC не подключился')
            if (viewerErrorStopsRetry(error)) {
              refusedGeneration = zaycevCommandGeneration()
              setNote('Звук уже слушает другое устройство. Этот экран не перехватывает его.')
              close()
              return
            }
            setNote(error)
            return
          }
          if (message.type === 'ice') {
            if (message.candidate == null) {
              return
            }
            const candidate = message.candidate as RTCIceCandidateInit
            if (pending.accept(candidate) === 'queued' || !peer) {
              return
            }
            await peer.addIceCandidate(candidate).catch(() => undefined)
            return
          }
          if (message.type !== 'offer' || !message.sdp) {
            return
          }
          peer = new RTCPeerConnection({ iceServers, iceTransportPolicy: policy })
          peerRef.current = peer
          resetZaycevPhoneAudio()
          peer.onicecandidate = (candidateEvent) => {
            if (!candidateEvent.candidate || socket?.readyState !== WebSocket.OPEN) {
              return
            }
            socket.send(JSON.stringify({ type: 'ice', candidate: candidateEvent.candidate.toJSON() }))
          }
          peer.ontrack = (trackEvent) => {
            const element = audioRef.current
            if (!element) {
              return
            }
            element.srcObject = trackEvent.streams[0] ?? new MediaStream([trackEvent.track])
            void element.play().then(() => setNeedsGesture(false)).catch(() => setNeedsGesture(true))
          }
          await peer.setRemoteDescription(message.sdp as RTCSessionDescriptionInit)
          for (const candidate of pending.flush()) {
            if (candidate) {
              await peer.addIceCandidate(candidate).catch(() => undefined)
            }
          }
          const answer = await peer.createAnswer()
          await peer.setLocalDescription(answer)
          socket?.send(JSON.stringify({ type: 'answer', sdp: peer.localDescription }))
        })
      }
      socket.onclose = () => {
        close()
      }
    }

    let refusedGeneration = -1
    const quiet = new Set([
      'idle',
      'failed',
      'needs-chrome',
      'needs-turn',
      'needs-login',
      'needs-capture',
    ])
    const timer = window.setInterval(() => {
      const phase = useZaycevSession.getState().phase
      if (quiet.has(phase)) {
        close()
        if (audioRef.current) {
          audioRef.current.srcObject = null
        }
        return
      }
      const currentPeer = peerRef.current
      if (currentPeer) {
        const connection = currentZaycevPhoneConnection()
        void currentPeer.getStats().then((stats) => {
          const reports: Array<{
            type?: string
            kind?: string
            packetsReceived?: number
            audioLevel?: number
          }> = []
          stats.forEach((report) => {
            reports.push(report)
          })
          const sample = readPhoneAudioStats(reports)
          noteZaycevPhoneAudio({ connection, ...sample })
        }).catch(() => undefined)
      }
      if (phase !== 'starting' && phase !== 'playing' && phase !== 'paused') {
        return
      }
      void fetch('/api/dev/audio-bridge/status', { credentials: 'include' })
        .then(async (response) => {
          if (!response.ok) {
            return
          }
          const bridge = readAudioBridgeState(await response.json())
          const claim = decideViewerConnect({
            viewerConnected: bridge.viewerConnected,
            weHoldViewer: socket != null,
            refusedThisAttempt: refusedGeneration === zaycevCommandGeneration(),
          })
          if (claim === 'refuse') {
            refusedGeneration = zaycevCommandGeneration()
            setNote('Звук уже слушает другое устройство. Этот экран не перехватывает его.')
            return
          }
          if (claim === 'already') {
            return
          }
          if (bridge.publisherConnected && bridge.audio === 'playing') {
            await connect()
          }
        })
        .catch(() => undefined)
    }, 1000)

    const releaseOnLeave = (event: PageTransitionEvent) => {
      if (event.persisted) {
        return
      }
      const current = socket
      if (current && current.readyState === WebSocket.OPEN) {
        current.send(JSON.stringify({ type: 'bye' }))
      }
      close()
    }
    window.addEventListener('pagehide', releaseOnLeave)

    return () => {
      stopped = true
      window.removeEventListener('pagehide', releaseOnLeave)
      window.clearInterval(timer)
      const current = socket
      if (current && current.readyState === WebSocket.OPEN) {
        current.send(JSON.stringify({ type: 'bye' }))
      }
      close()
    }
  }, [role])

  if (import.meta.env.DEV !== true) {
    return null
  }

  const chooseRole = (next: ZaycevListenRole) => {
    window.localStorage.setItem(ZAYCEV_LISTEN_ROLE_KEY, next)
    setRole(next)
    if (next === 'control') {
      setNote(null)
    }
  }

  return (
    <div className="px-3 pb-1 text-xs text-[var(--color-muted)]" data-testid="zaycev-lan-listener">
      <p>
        {role === 'receiver'
          ? 'Этот экран принимает звук Zaycev.'
          : 'Локальный режим: только управление, WebRTC не открывается.'}
      </p>
      <button
        type="button"
        className="min-h-11 rounded-md border border-[var(--color-border)] px-3 py-1"
        onClick={() => chooseRole(role === 'receiver' ? 'control' : 'receiver')}
      >
        {role === 'receiver' ? 'Только управление' : 'Слушать на этом устройстве'}
      </button>
      {role === 'receiver' ? <audio ref={audioRef} autoPlay playsInline /> : null}
      {note ? <p>{note}</p> : null}
      {needsGesture ? (
        <button
          type="button"
          className="min-h-11 rounded-md border border-[var(--color-border)] px-3 py-1"
          onClick={() => {
            const element = audioRef.current
            if (!element) {
              return
            }
            if (!element.srcObject) {
              element.src = SILENT_WAV
            }
            void element.play().then(() => setNeedsGesture(false)).catch(() => setNeedsGesture(true))
          }}
        >
          Включить звук
        </button>
      ) : null}
    </div>
  )
}
