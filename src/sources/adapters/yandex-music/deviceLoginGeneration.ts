/**
 * Поколение Device Flow: завершение старой попытки не трогает состояние новой.
 */
export class DeviceLoginGeneration {
  private id = 0

  /** Старт новой попытки login / Device Flow. */
  begin(): number {
    this.id += 1
    return this.id
  }

  /** Инвалидация текущей попытки (cancel / смена сессии). */
  invalidate(): number {
    this.id += 1
    return this.id
  }

  isCurrent(attemptId: number): boolean {
    return this.id === attemptId
  }

  get current(): number {
    return this.id
  }
}

export function waitUntilAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true })
  })
}
