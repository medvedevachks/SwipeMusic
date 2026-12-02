/**
 * Уникальные попытки UI-action: старый login после Retry не должен
 * сбрасывать busy/pendingAction и публиковать устаревший статус.
 */
export class ProviderActionAttemptTracker {
  private seq = 0
  private active: { actionId: string; attempt: number } | null = null

  begin(actionId: string): number {
    this.seq += 1
    this.active = { actionId, attempt: this.seq }
    return this.seq
  }

  isCurrent(attempt: number): boolean {
    return this.active?.attempt === attempt
  }

  /** Сбросить active только если завершается именно эта попытка. */
  clearIfCurrent(attempt: number): boolean {
    if (!this.isCurrent(attempt)) {
      return false
    }
    this.active = null
    return true
  }

  get pendingActionId(): string | null {
    return this.active?.actionId ?? null
  }

  get currentAttempt(): number | null {
    return this.active?.attempt ?? null
  }
}
