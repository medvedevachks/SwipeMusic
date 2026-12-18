import { randomBytes, randomUUID } from 'node:crypto'

type Closable = { close: (code: number, reason: string) => void }

export type DirectoryHub = {
  state: {
    enabled: boolean
    publisherConnected: boolean
    viewerConnected: boolean
  }
  publisher: { socket: Closable } | null
  viewer: { socket: Closable } | null
}

export type UserBridge<THub extends DirectoryHub = DirectoryHub> = {
  sessionId: string
  userId: string
  publisherToken: string
  captureTitle: string
  hub: THub
}

export function createBridgeDirectory<THub extends DirectoryHub>(createHub: () => THub, legacy: THub) {
  const sessions = new Map<string, UserBridge<THub>>()
  const byUser = new Map<string, string>()
  const byToken = new Map<string, string>()

  function open(userId: string): UserBridge<THub> {
    const existingId = byUser.get(userId)
    if (existingId) {
      const existing = sessions.get(existingId)
      if (existing) return existing
    }
    const sessionId = randomUUID()
    const bridge: UserBridge<THub> = {
      sessionId,
      userId,
      publisherToken: randomBytes(24).toString('base64url'),
      captureTitle: `SwipeZaycev-${sessionId.replace(/-/g, '').slice(0, 16)}`,
      hub: createHub(),
    }
    sessions.set(sessionId, bridge)
    byUser.set(userId, sessionId)
    byToken.set(bridge.publisherToken, sessionId)
    return bridge
  }

  function close(userId: string): void {
    const sessionId = byUser.get(userId)
    if (!sessionId) return
    const bridge = sessions.get(sessionId)
    byUser.delete(userId)
    if (!bridge) return
    byToken.delete(bridge.publisherToken)
    sessions.delete(sessionId)
    for (const client of [bridge.hub.publisher, bridge.hub.viewer]) {
      try {
        client?.socket.close(4001, 'session closed')
      } catch {
        /* ignore */
      }
    }
    bridge.hub.publisher = null
    bridge.hub.viewer = null
    bridge.hub.state.publisherConnected = false
    bridge.hub.state.viewerConnected = false
  }

  return {
    legacy,
    open,
    close,
    sessionCount: () => sessions.size,
    hubForToken(token: string): UserBridge<THub> | null {
      const sessionId = byToken.get(token)
      return sessionId ? sessions.get(sessionId) ?? null : null
    },
    hubForUser(userId: string): UserBridge<THub> | null {
      const sessionId = byUser.get(userId)
      return sessionId ? sessions.get(sessionId) ?? null : null
    },
    allHubs(): THub[] {
      return [legacy, ...[...sessions.values()].map((session) => session.hub)]
    },
  }
}

export type BridgeDirectory = ReturnType<typeof createBridgeDirectory>
