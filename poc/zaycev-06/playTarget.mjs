export function normalizeLabel(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function playerMatchesHit(playerInfo, hit) {
  const info = normalizeLabel(playerInfo)
  const title = normalizeLabel(hit?.title)
  const artist = normalizeLabel(hit?.artist)
  if (!info || !title || !artist) {
    return { ok: false }
  }
  return { ok: info.includes(title) && info.includes(artist) }
}

function controlText(control) {
  return `${control?.text ?? ''} ${control?.title ?? ''} ${control?.aria ?? ''}`
}

/**
 * Страница трека сначала приходит без кнопки. После JS видна
 * [data-qa=listen-track-button] «Слушать». Скрытые track-play на карточках
 * не стартуют выбранный трек. player-play только продолжает уже этот трек.
 */
export function choosePlayControl({ controls, state, hit }) {
  const visible = (controls ?? []).filter((item) => item?.visible)
  const listen = visible.find((item) => item.qa === 'listen-track-button')
  const playerPlay = visible.find((item) => item.qa === 'player-play')
  const match = playerMatchesHit(state?.playerInfo, hit).ok
  if (state?.playing === true && match) {
    return { action: 'already' }
  }
  if (listen && !/пауз/i.test(controlText(listen))) {
    return { action: 'click', qa: 'listen-track-button' }
  }
  if (match && playerPlay) {
    return { action: 'click', qa: 'player-play' }
  }
  return { action: 'absent' }
}

export function summarizePlayControls(controls) {
  return (controls ?? [])
    .filter((item) => item?.qa || /слуш|пауз|play/i.test(controlText(item)))
    .slice(0, 20)
    .map((item) => ({
      qa: item.qa ?? null,
      text: item.text || null,
      aria: item.aria || null,
      title: item.title || null,
      visible: item.visible === true,
    }))
}
