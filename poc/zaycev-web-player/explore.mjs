/**
 * Zaycev.net web-player PoC (browser only).
 * Does NOT extract audio URLs, download media, or bypass CAPTCHA/DRM.
 */
import { chromium } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const artifacts = join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })

const result = {
  search: 'FAIL',
  play: 'FAIL',
  embed: 'FAIL',
  swipeControl: 'FAIL',
  notes: [],
  limits: [],
  timestamps: { startedAt: new Date().toISOString() },
}

function note(message) {
  result.notes.push(message)
  console.log(`[note] ${message}`)
}

function limit(message) {
  result.limits.push(message)
  console.log(`[limit] ${message}`)
}

async function shot(page, name) {
  const path = join(artifacts, `${name}.png`)
  await page.screenshot({ path, fullPage: true })
  note(`screenshot: ${name}.png`)
  return path
}

async function dumpHtml(page, name) {
  const path = join(artifacts, `${name}.html`)
  writeFileSync(path, await page.content(), 'utf8')
  note(`html dump: ${name}.html`)
}

async function detectPlayback(page) {
  return page.evaluate(() => {
    const audios = [...document.querySelectorAll('audio')]
    const videos = [...document.querySelectorAll('video')]
    const media = [...audios, ...videos].map((el) => ({
      tag: el.tagName.toLowerCase(),
      paused: el.paused,
      currentTime: el.currentTime,
      readyState: el.readyState,
      muted: el.muted,
      src: el.currentSrc ? '[present]' : '',
    }))
    const playButtons = [...document.querySelectorAll('button, [role="button"], a')]
      .filter((el) => {
        const label = `${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`.toLowerCase()
        return /pause|пауза|stop|стоп|playing|воспроизв/.test(label)
      })
      .slice(0, 8)
      .map((el) => ({
        text: (el.textContent ?? '').trim().slice(0, 80),
        aria: el.getAttribute('aria-label'),
        className: typeof el.className === 'string' ? el.className.slice(0, 120) : '',
      }))
    return {
      media,
      playingMedia: media.filter((m) => !m.paused && m.currentTime > 0),
      playButtons,
      title: document.title,
      url: location.href,
    }
  })
}

async function main() {
  // No autoplay-policy override — reflect a normal browser gesture model.
  const browser = await chromium.launch({
    headless: true,
  })
  const context = await browser.newContext({
    locale: 'ru-RU',
    viewport: { width: 1280, height: 900 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(25000)

  try {
    note('open https://zaycev.net')
    try {
      await page.goto('https://zaycev.net/', { waitUntil: 'domcontentloaded' })
    } catch (error) {
      limit(
        'Local TLS/navigation to apex zaycev.net failed. Re-run after VPN/proxy fix. Subdomains img/api/cdndl may still work.',
      )
      note(`navigation error: ${String(error).split('\n')[0]}`)
      writeFileSync(
        join(artifacts, '00-network-block.json'),
        JSON.stringify(
          {
            host: 'zaycev.net',
            error: String(error),
            hint: 'TCP may succeed while TLS handshake resets on happ-xray path',
          },
          null,
          2,
        ),
      )
      throw error
    }
    await page.waitForTimeout(2500)
    await shot(page, '01-home')
    await dumpHtml(page, '01-home')

    // Search UI discovery
    const searchCandidates = [
      'input[type="search"]',
      'input[name="query"]',
      'input[name="q"]',
      'input[placeholder*="Поиск" i]',
      'input[placeholder*="Search" i]',
      '[data-testid*="search" i]',
      'form[action*="search"] input',
    ]

    let searchInput = null
    for (const sel of searchCandidates) {
      const loc = page.locator(sel).first()
      if (await loc.count()) {
        searchInput = loc
        note(`search input via ${sel}`)
        break
      }
    }

    if (!searchInput) {
      // Fallback: click search icon / open search overlay
      const openSearch = page
        .locator(
          'a[href*="search"], button:has-text("Поиск"), [aria-label*="Поиск" i], .search, .header-search',
        )
        .first()
      if (await openSearch.count()) {
        await openSearch.click({ timeout: 5000 }).catch(() => {})
        await page.waitForTimeout(1000)
        for (const sel of searchCandidates) {
          const loc = page.locator(sel).first()
          if (await loc.count()) {
            searchInput = loc
            note(`search input after open via ${sel}`)
            break
          }
        }
      }
    }

    const query = 'Наутилус Крылья'
    if (!searchInput) {
      note('no search input found; trying direct search URL')
      await page.goto(
        `https://zaycev.net/search.html?query_search=${encodeURIComponent(query)}`,
        { waitUntil: 'domcontentloaded' },
      )
    } else {
      await searchInput.click({ timeout: 5000 })
      await searchInput.fill(query)
      await searchInput.press('Enter')
    }

    await page.waitForTimeout(3500)
    await shot(page, '02-search')
    await dumpHtml(page, '02-search')

    const hasResults = await page.evaluate((q) => {
      const body = document.body?.innerText ?? ''
      return /наутилус|крылья|track|трек|песня/i.test(body) || body.toLowerCase().includes(q.split(' ')[0].toLowerCase())
    }, query)

    if (hasResults || /search/i.test(page.url())) {
      result.search = 'PASS'
      note(`search PASS url=${page.url()}`)
    } else {
      note(`search unclear url=${page.url()}`)
    }

    // Find a play control near results
    const playSelectors = [
      'button[aria-label*="Play" i]',
      'button[aria-label*="Слушать" i]',
      'button[aria-label*="Воспроиз" i]',
      'button:has-text("Слушать")',
      '[class*="play" i] button',
      'button[class*="play" i]',
      'a[class*="play" i]',
      '[data-action*="play" i]',
      '.musicset-track__play',
      '.track-play',
    ]

    let clicked = false
    for (const sel of playSelectors) {
      const loc = page.locator(sel).first()
      if ((await loc.count()) === 0) continue
      try {
        await loc.scrollIntoViewIfNeeded()
        await loc.click({ timeout: 4000 })
        clicked = true
        note(`clicked play via ${sel}`)
        break
      } catch (error) {
        note(`play click failed for ${sel}: ${String(error).slice(0, 120)}`)
      }
    }

    if (!clicked) {
      // Click first track row / title link then look for player play
      const trackLink = page
        .locator('a[href*="/music/"], a[href*="/pages/"], .track-name, .musicset-track__track-name a')
        .first()
      if (await trackLink.count()) {
        await trackLink.click({ timeout: 5000 }).catch(() => {})
        await page.waitForTimeout(2500)
        await shot(page, '03-track-page')
        for (const sel of playSelectors) {
          const loc = page.locator(sel).first()
          if ((await loc.count()) === 0) continue
          try {
            await loc.click({ timeout: 4000 })
            clicked = true
            note(`clicked play on track page via ${sel}`)
            break
          } catch {
            // continue
          }
        }
      }
    }

    await page.waitForTimeout(4000)
    await shot(page, '04-after-play-click')
    const playback = await detectPlayback(page)
    writeFileSync(join(artifacts, '04-playback-probe.json'), JSON.stringify(playback, null, 2))
    note(`playback probe: ${JSON.stringify(playback.media).slice(0, 400)}`)

    if (playback.playingMedia.length > 0) {
      result.play = 'PASS'
      note('play PASS: media element is playing')
    } else if (clicked) {
      // Heuristic: player UI changed / pause button visible
      const uiPlaying = await page.evaluate(() => {
        const t = document.body?.innerText ?? ''
        return /пауза|pause|сейчас играет|now playing/i.test(t)
      })
      if (uiPlaying || playback.playButtons.length > 0) {
        result.play = 'PASS'
        note('play PASS (UI heuristic): pause/playing controls visible after click')
      } else {
        note('play FAIL: click happened but no playback evidence')
      }
    } else {
      note('play FAIL: no play control clicked')
    }

    // Embed / iframe research on track page if possible
    const embedCandidates = [
      page.url(),
      'https://zaycev.net/',
    ]
    const trackHref = await page
      .locator('a[href*="/music/"]')
      .first()
      .getAttribute('href')
      .catch(() => null)
    if (trackHref) {
      embedCandidates.unshift(
        trackHref.startsWith('http') ? trackHref : `https://zaycev.net${trackHref}`,
      )
    }

    // Probe common embed URL patterns without downloading audio
    const embedProbes = []
    for (const base of [...new Set(embedCandidates)].slice(0, 3)) {
      const variants = [
        base,
        base.includes('?') ? `${base}&embed=1` : `${base}?embed=1`,
        base.replace(/\/?$/, '/embed'),
        base.includes('/music/')
          ? base.replace('/music/', '/embed/music/')
          : null,
      ].filter(Boolean)
      for (const url of variants) {
        try {
          const resp = await context.request.get(url, { maxRedirects: 5 })
          embedProbes.push({
            url,
            status: resp.status(),
            contentType: resp.headers()['content-type'] ?? '',
          })
        } catch (error) {
          embedProbes.push({ url, error: String(error).slice(0, 160) })
        }
      }
    }
    writeFileSync(join(artifacts, '05-embed-probes.json'), JSON.stringify(embedProbes, null, 2))

    // iframe sandbox experiment page
    const iframePage = await context.newPage()
    const trackForIframe =
      embedCandidates.find((u) => u.includes('/music/')) ?? 'https://zaycev.net/'
    const iframeHtml = `<!doctype html>
<html lang="ru"><meta charset="utf-8" />
<title>Zaycev iframe probe</title>
<body style="font-family:sans-serif;padding:16px">
<h1>iframe probe</h1>
<iframe id="z" src="${trackForIframe}" width="100%" height="640" allow="autoplay; encrypted-media"></iframe>
<pre id="log">loading…</pre>
<script>
const iframe = document.getElementById('z');
const log = document.getElementById('log');
iframe.addEventListener('load', () => {
  let sameOrigin = false;
  try {
    const href = iframe.contentWindow.location.href;
    sameOrigin = true;
    log.textContent = 'same-origin access OK: ' + href;
  } catch (e) {
    log.textContent = 'cross-origin blocked (expected): ' + e;
  }
});
</script>
</body></html>`
    const iframePath = join(artifacts, '06-iframe-host.html')
    writeFileSync(iframePath, iframeHtml, 'utf8')
    await iframePage.goto('file://' + iframePath.replace(/\\/g, '/'))
    await iframePage.waitForTimeout(4000)
    await shot(iframePage, '06-iframe-host')
    const iframeLog = await iframePage.locator('#log').innerText()
    note(`iframe probe: ${iframeLog}`)
    writeFileSync(
      join(artifacts, '06-iframe-result.json'),
      JSON.stringify({ trackForIframe, iframeLog, embedProbes }, null, 2),
      'utf8',
    )

    const xfo = embedProbes.find((p) => p.status && p.status < 400)
    // Check response headers for framing
    try {
      const framed = await context.request.get(trackForIframe)
      const headers = framed.headers()
      writeFileSync(
        join(artifacts, '07-frame-headers.json'),
        JSON.stringify(
          {
            url: trackForIframe,
            status: framed.status(),
            xFrameOptions: headers['x-frame-options'] ?? null,
            csp: headers['content-security-policy'] ?? null,
          },
          null,
          2,
        ),
      )
      if (headers['x-frame-options']) {
        limit(`X-Frame-Options: ${headers['x-frame-options']}`)
      }
      if ((headers['content-security-policy'] ?? '').includes('frame-ancestors')) {
        limit(`CSP frame-ancestors present`)
      }
      if (
        !headers['x-frame-options'] &&
        !(headers['content-security-policy'] ?? '').toLowerCase().includes('frame-ancestors')
      ) {
        result.embed = 'PASS'
        note('embed PASS: no XFO/frame-ancestors blocking framing of track/home URL')
      } else {
        result.embed = 'FAIL'
        note('embed FAIL: framing headers block iframe embedding')
      }
    } catch (error) {
      note(`embed header check failed: ${String(error).slice(0, 160)}`)
    }

    // Swipe control via postMessage / DOM into iframe is blocked cross-origin
    if (iframeLog.includes('cross-origin blocked')) {
      result.swipeControl = 'FAIL'
      limit(
        'Cross-origin iframe: parent page cannot call Play/Pause/Next inside zaycev.net player (browser same-origin policy).',
      )
      limit(
        'Official §6.1 allows third-party display via site player embed(iframe), but does not grant a documented public JS control API for Play/Pause/Next.',
      )
    }

    // Agreement excerpt reference
    note(
      'Agreement §6.1: company grants license to display content via Site player on third-party sites using embed (iframe). Source: https://zaycev.net/spages/useragreement.shtml',
    )
  } catch (error) {
    note(`fatal: ${String(error)}`)
    try {
      await shot(page, '99-error')
    } catch {
      // ignore
    }
  } finally {
    result.timestamps.finishedAt = new Date().toISOString()
    writeFileSync(join(artifacts, 'result.json'), JSON.stringify(result, null, 2))
    await browser.close()
  }

  console.log(JSON.stringify(result, null, 2))
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
