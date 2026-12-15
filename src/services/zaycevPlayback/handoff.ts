import { otherSourceShouldStopZaycev, type ZaycevPhase } from './decide.ts'

export type HandoffWatch = {
  playing: boolean
  currentTrack: { sourceId?: string | null } | null
  pendingTrack: { sourceId?: string | null } | null
}

/**
 * Счётчик держателей: cleanup StrictMode снимает подписку,
 * повторный mount вешает её снова. Два живых эффекта делят одну подписку.
 */
export function createZaycevSourceHandoff(deps: {
  subscribe: (listener: (state: HandoffWatch) => void) => () => void
  stop: () => void
  phase: () => ZaycevPhase
}): () => () => void {
  let holders = 0
  let unsubscribe: (() => void) | null = null
  let releasing = false
  return () => {
    holders += 1
    if (!unsubscribe) {
      unsubscribe = deps.subscribe((state) => {
        if (releasing) {
          return
        }
        if (
          !otherSourceShouldStopZaycev({
            phase: deps.phase(),
            audioPlaying: state.playing,
            audioSourceId: state.currentTrack?.sourceId ?? null,
            pendingSourceId: state.pendingTrack?.sourceId ?? null,
          })
        ) {
          return
        }
        releasing = true
        try {
          deps.stop()
        } finally {
          releasing = false
        }
      })
    }
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      holders -= 1
      if (holders <= 0) {
        holders = 0
        unsubscribe?.()
        unsubscribe = null
      }
    }
  }
}
