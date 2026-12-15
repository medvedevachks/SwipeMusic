/** Пока Zaycev в плеере, прогресс и seek Яндекса не показываем: своего seek ещё нет. */
export function zaycevLegacyMedia(active: boolean, currentTime: number, duration: number) {
  if (active) {
    return { currentTime: 0, duration: 0, seekEnabled: false }
  }
  return { currentTime, duration, seekEnabled: duration > 0 }
}
