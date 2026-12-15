import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

type BridgeState = {
  enabled: boolean
  publisherConnected: boolean
  viewerConnected: boolean
  audio: 'idle' | 'playing' | 'paused' | 'stopped'
  lastError: string | null
  updatedAt: string
}

type ConnPhase = 'idle' | 'connecting' | 'connected' | 'webrtc' | 'error'

function wsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}/api/dev/audio-bridge/ws`
}

export default function DevAudioBridge() {
  const [phase, setPhase] = useState<ConnPhase>('idle')
  const [state, setState] = useState<BridgeState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [remoteLive, setRemoteLive] = useState(false)
  const [codecHint, setCodecHint] = useState<string>('—')
  const [query, setQuery] = useState('Крылья')
  const [botBusy, setBotBusy] = useState<string | null>(null)
  const [botView, setBotView] = useState<{ playing?: boolean; playerInfo?: string | null } | null>(null)
  const [hits, setHits] = useState<
    Array<{ title: string; artist: string; externalId: string; pageUrl: string }>
  >([])

  const wsRef = useRef<WebSocket | null>(null)
  const pcRef = useRef<RTCPeerConnection | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const pendingIce = useRef<RTCIceCandidateInit[]>([])

  const cleanupPeer = useCallback(() => {
    pendingIce.current = []
    if (pcRef.current) {
      try {
        pcRef.current.close()
      } catch {
        /* ignore */
      }
      pcRef.current = null
    }
    setRemoteLive(false)
    if (audioRef.current) {
      audioRef.current.srcObject = null
    }
  }, [])

  const disconnect = useCallback(() => {
    cleanupPeer()
    if (wsRef.current) {
      try {
        wsRef.current.close()
      } catch {
        /* ignore */
      }
      wsRef.current = null
    }
    setPhase('idle')
  }, [cleanupPeer])

  const send = useCallback((payload: unknown) => {
    const ws = wsRef.current
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload))
    }
  }, [])

  const ensurePeer = useCallback(() => {
    if (pcRef.current) {
      return pcRef.current
    }
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    })
    pcRef.current = pc

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        send({ type: 'ice', candidate: ev.candidate.toJSON() })
      }
    }

    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track])
      if (audioRef.current) {
        audioRef.current.srcObject = stream
        void audioRef.current.play().catch(() => {
          /* autoplay may need gesture; Connect is a gesture */
        })
      }
      setRemoteLive(true)
      setPhase('webrtc')
    }

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        setError(`WebRTC ${pc.connectionState}`)
      }
    }

    return pc
  }, [send])

  const connect = useCallback(() => {
    setError(null)
    disconnect()
    setPhase('connecting')

    const ws = new WebSocket(wsUrl())
    wsRef.current = ws

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'hello', role: 'viewer' }))
    }

    ws.onmessage = async (ev) => {
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(String(ev.data)) as Record<string, unknown>
      } catch {
        return
      }

      if (msg.type === 'registered' || msg.type === 'hello-ack' || msg.type === 'state') {
        if (msg.state && typeof msg.state === 'object') {
          setState(msg.state as BridgeState)
        }
        if (msg.type === 'registered') {
          setPhase('connected')
        }
        return
      }

      if (msg.type === 'offer' && msg.sdp) {
        const pc = ensurePeer()
        await pc.setRemoteDescription(msg.sdp as RTCSessionDescriptionInit)
        for (const candidate of pendingIce.current) {
          await pc.addIceCandidate(candidate)
        }
        pendingIce.current = []
        const answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        send({ type: 'answer', sdp: pc.localDescription })

        const receiver = pc.getReceivers().find((r) => r.track?.kind === 'audio')
        const params = receiver?.getParameters?.()
        const codec = params?.codecs?.[0]?.mimeType
        if (codec) {
          setCodecHint(codec)
        }
        return
      }

      if (msg.type === 'ice' && msg.candidate) {
        const candidate = msg.candidate as RTCIceCandidateInit
        if (!pcRef.current || !pcRef.current.remoteDescription) {
          pendingIce.current.push(candidate)
          return
        }
        try {
          await pcRef.current.addIceCandidate(candidate)
        } catch (err) {
          setError(err instanceof Error ? err.message : 'ICE failed')
        }
        return
      }

      if (msg.type === 'error') {
        setError(String(msg.error ?? 'error'))
        setPhase('error')
      }
    }

    ws.onerror = () => {
      setError('WebSocket error')
      setPhase('error')
    }

    ws.onclose = () => {
      cleanupPeer()
      if (wsRef.current === ws) {
        wsRef.current = null
        setPhase((prev) => (prev === 'idle' ? prev : 'idle'))
      }
    }
  }, [cleanupPeer, disconnect, ensurePeer, send])

  const runBot = useCallback(async (op: string, extra?: Record<string, unknown>) => {
    setBotBusy(op)
    setError(null)
    try {
      const res = await fetch('/api/dev/zaycev-stand/command', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op, ...extra }),
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        after?: { playing?: boolean; playerInfo?: string | null }
        playbackAfter?: boolean
        playerInfoAfter?: string | null
        hits?: Array<{ title: string; artist: string; externalId: string; pageUrl: string }>
      }
      if (json.after) {
        setBotView(json.after)
      } else if (json.playerInfoAfter !== undefined) {
        setBotView({ playing: json.playbackAfter === true, playerInfo: json.playerInfoAfter })
      }
      if (Array.isArray(json.hits)) {
        setHits(json.hits)
      }
      if (!res.ok || json.ok === false) {
        setError(json.error ?? `bot ${res.status}`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'bot failed')
    } finally {
      setBotBusy(null)
    }
  }, [])

  useEffect(() => () => disconnect(), [disconnect])

  useEffect(() => {
    void fetch('/api/dev/audio-bridge/status', { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`status ${res.status}`)
        }
        const body = (await res.json()) as { state: BridgeState }
        setState(body.state)
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'status failed')
      })
  }, [])

  return (
    <div className="mx-auto flex min-h-svh max-w-lg flex-col gap-4 px-4 py-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">DEV Audio Bridge</h1>
        <Link className="text-sm text-[var(--color-muted)] underline" to="/">
          На главную
        </Link>
      </div>
      <p className="text-sm text-[var(--color-muted)]">
        Слушайте здесь звук вкладки Chrome после ручного «Поделиться звуком вкладки». Кнопки
        песни ходят в Browser Bot. Строка состояния появляется только из ответа браузера.
      </p>
      <ol className="list-decimal pl-5 text-sm text-[var(--color-muted)]">
        <li>На компьютере откройте стенд и «Открыть захват в Chrome бота».</li>
        <li>В окне Chrome включите звук вкладки руками. Флаги разрешения не используются.</li>
        <li>На этом устройстве нажмите Connect. Для своего тона выберите вкладку захвата, для песни — вкладку Zaycev.</li>
      </ol>

      <audio ref={audioRef} autoPlay playsInline controls className="w-full" />

      <div className="grid grid-cols-2 gap-2 text-sm">
        <div>WS: {phase}</div>
        <div>Remote: {remoteLive ? 'live' : '—'}</div>
        <div>Publisher: {state?.publisherConnected ? 'on' : 'off'}</div>
        <div>Audio: {state?.audio ?? '—'}</div>
        <div>Codec: {codecHint}</div>
        <div>Updated: {state?.updatedAt ? new Date(state.updatedAt).toLocaleTimeString() : '—'}</div>
      </div>

      {error || state?.lastError ? (
        <p className="text-sm text-red-400">{error || state?.lastError}</p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded-md bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-white"
          onClick={connect}
        >
          Connect
        </button>
        <button
          type="button"
          className="rounded-md border border-[var(--color-border)] px-4 py-2 text-sm"
          onClick={disconnect}
        >
          Disconnect
        </button>
      </div>

      <div className="flex flex-col gap-2 text-sm">
        <div>
          Браузер:{' '}
          {botView
            ? `${botView.playing ? 'играет' : 'пауза'} — ${botView.playerInfo ?? 'без названия'}`
            : 'подтверждения ещё нет'}
        </div>
        {botBusy ? <div>Ждём ответ браузера: {botBusy}</div> : null}
        <div className="flex gap-2">
          <input
            className="min-w-0 flex-1 rounded-md border border-[var(--color-border)] px-2 py-1"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button
            type="button"
            className="rounded-md border border-[var(--color-border)] px-3 py-1"
            onClick={() => void runBot('search', { query })}
            disabled={botBusy !== null}
          >
            Найти
          </button>
        </div>
        <ul className="flex flex-col gap-1">
          {hits.map((hit) => (
            <li key={hit.externalId}>
              <button
                type="button"
                className="text-left underline"
                onClick={() => void runBot('play', { hit })}
                disabled={botBusy !== null}
              >
                {hit.artist} — {hit.title}
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-md border px-3 py-1" disabled={botBusy !== null} onClick={() => void runBot('pause')}>
            Пауза
          </button>
          <button type="button" className="rounded-md border px-3 py-1" disabled={botBusy !== null} onClick={() => void runBot('next')}>
            Дальше
          </button>
          <button type="button" className="rounded-md border px-3 py-1" disabled={botBusy !== null} onClick={() => void runBot('previous')}>
            Назад
          </button>
          <button type="button" className="rounded-md border px-3 py-1" disabled={botBusy !== null} onClick={() => void runBot('open-capture')}>
            Окно захвата
          </button>
        </div>
      </div>
    </div>
  )
}
