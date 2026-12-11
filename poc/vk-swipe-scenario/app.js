import { PLAYLIST, TRACKS, STORAGE_KEY } from './tracks.js'

const statusEl = document.getElementById('status')
const deckEl = document.getElementById('deck')
const catalogEl = document.getElementById('catalog')
const lines = []

function log(msg) {
  const line = `${new Date().toISOString()}  ${msg}`
  lines.push(line)
  statusEl.textContent = lines.slice(-40).join('\n')
  console.log('[vk-music-04]', msg)
}

function readCatalog() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeCatalog(items) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items))
}

function ensureWidget() {
  if (window.__vkWidgetReady) return
  try {
    VK.Widgets.Playlist(
      PLAYLIST.elementId,
      PLAYLIST.ownerId,
      PLAYLIST.playlistId,
      PLAYLIST.hash,
    )
    window.__vkWidgetReady = true
    log(
      `widget init ok oid=${PLAYLIST.ownerId} pid=${PLAYLIST.playlistId} (no auto-seek to track)`,
    )
  } catch (error) {
    log(`widget init FAIL: ${error?.message || error}`)
  }
  setTimeout(() => {
    const iframe = document.querySelector('#vk_host iframe')
    log(
      iframe
        ? `iframe on DEV host: ${iframe.src.slice(0, 120)}…`
        : 'iframe MISSING on DEV host',
    )
    window.__vkMusic04 = {
      host: location.href,
      hasIframe: Boolean(iframe),
      iframeSrc: iframe?.src || null,
      catalogCount: readCatalog().length,
    }
  }, 1200)
}

function scrollToWidget(reason) {
  document.getElementById('vk_host')?.scrollIntoView({
    behavior: 'smooth',
    block: 'start',
  })
  log(`show playlist widget (${reason}). Manual track select required.`)
}

function saveTrack(track) {
  const catalog = readCatalog()
  if (catalog.some((row) => row.id === track.id)) {
    log(`already in catalog: ${track.title}`)
    renderCatalog()
    return
  }
  const row = {
    ...track,
    savedAt: new Date().toISOString(),
    playlist: { ...PLAYLIST },
  }
  catalog.push(row)
  writeCatalog(catalog)
  log(`PASS save → catalog: ${track.artist} — ${track.title} (${track.externalId})`)
  renderCatalog()
}

function openSaved(track) {
  ensureWidget()
  scrollToWidget(`open saved ${track.externalId}`)
  // Explicit: widget cannot auto-start this externalId.
  log(
    `LIMITATION: no official autoplay-by-id. Highlight target: ${track.externalId}. User must press Play on that row in the iframe.`,
  )
  const note = document.createElement('div')
  note.className = 'hint'
  note.id = 'open-hint'
  note.textContent = `Цель: ${track.artist} — ${track.title} (${track.externalId}). Выберите Play вручную в виджете.`
  const host = document.getElementById('vk_host')
  document.getElementById('open-hint')?.remove()
  host?.parentElement?.insertBefore(note, host.nextSibling)
}

function renderCatalog() {
  const catalog = readCatalog()
  if (!catalog.length) {
    catalogEl.innerHTML = '<p class="hint">Пусто. Свайпните карточку вправо.</p>'
    return
  }
  catalogEl.innerHTML = catalog
    .map(
      (track) => `
      <div class="catalog-item" data-id="${track.id}">
        <div>
          <strong>${escapeHtml(track.title)}</strong>
          <div class="artist">${escapeHtml(track.artist)}</div>
          <div class="meta">${escapeHtml(track.externalId)}</div>
        </div>
        <div class="actions">
          <button type="button" class="primary" data-open="${track.id}">Открыть плейлист</button>
        </div>
      </div>`,
    )
    .join('')
  catalogEl.querySelectorAll('[data-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const track = catalog.find((row) => row.id === btn.getAttribute('data-open'))
      if (track) openSaved(track)
    })
  })
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function bindSwipe(card, track) {
  let startX = 0
  let currentX = 0
  let dragging = false

  const onStart = (x) => {
    dragging = true
    startX = x
    currentX = x
    card.classList.add('dragging')
  }
  const onMove = (x) => {
    if (!dragging) return
    currentX = x
    const dx = currentX - startX
    card.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`
  }
  const onEnd = () => {
    if (!dragging) return
    dragging = false
    card.classList.remove('dragging')
    const dx = currentX - startX
    card.style.transform = ''
    if (dx > 80) {
      saveTrack(track)
      card.style.opacity = '0.45'
      log(`swipe RIGHT → save ${track.externalId}`)
    } else if (dx < -80) {
      log(`swipe LEFT → skip ${track.externalId}`)
      card.style.opacity = '0.35'
    }
  }

  card.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button')) return
    card.setPointerCapture(event.pointerId)
    onStart(event.clientX)
  })
  card.addEventListener('pointermove', (event) => onMove(event.clientX))
  card.addEventListener('pointerup', onEnd)
  card.addEventListener('pointercancel', onEnd)
}

function renderDeck() {
  deckEl.innerHTML = TRACKS.map(
    (track) => `
    <article class="track-card" data-id="${track.id}">
      <h3>${escapeHtml(track.title)}</h3>
      <div class="artist">${escapeHtml(track.artist)}</div>
      <div class="meta">${escapeHtml(track.id)}</div>
      <div class="actions">
        <button type="button" class="primary" data-save>В каталог</button>
        <button type="button" data-open>Показать плейлист</button>
      </div>
    </article>`,
  ).join('')

  deckEl.querySelectorAll('.track-card').forEach((card) => {
    const track = TRACKS.find((row) => row.id === card.getAttribute('data-id'))
    if (!track) return
    bindSwipe(card, track)
    card.querySelector('[data-save]')?.addEventListener('click', () => saveTrack(track))
    card.querySelector('[data-open]')?.addEventListener('click', () => openSaved(track))
  })
}

document.getElementById('btnClear')?.addEventListener('click', () => {
  writeCatalog([])
  renderCatalog()
  log('catalog cleared')
})
document.getElementById('btnReloadView')?.addEventListener('click', () => {
  renderCatalog()
  log(`reload from storage: ${readCatalog().length} item(s)`)
})

ensureWidget()
renderDeck()
renderCatalog()
log(`ready on ${location.href}; tracks=${TRACKS.length}`)
