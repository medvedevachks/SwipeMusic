import type { ProviderDeviceAuthView } from '../sdk/types'

export type DeviceAuthPhase = 'code' | 'waiting' | 'expired' | 'denied'

export function detectDeviceAuthPhase(
  deviceAuth: Pick<ProviderDeviceAuthView, 'statusMessage' | 'errorKind'>,
  remainingSec: number,
  browserOpened: boolean,
): DeviceAuthPhase {
  if (deviceAuth.errorKind === 'expired') {
    return 'expired'
  }
  if (deviceAuth.errorKind === 'denied') {
    return 'denied'
  }
  const lower = deviceAuth.statusMessage.toLowerCase()
  if (
    remainingSec <= 0 ||
    lower.includes('истёк') ||
    lower.includes('недействителен')
  ) {
    return 'expired'
  }
  if (lower.includes('отклон')) {
    return 'denied'
  }
  return browserOpened ? 'waiting' : 'code'
}
