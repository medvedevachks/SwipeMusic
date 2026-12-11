const { chromium } = require('C:/Users/Крис/SwipeMusic/poc/zaycev-web-player/node_modules/playwright');
const fs = require('fs');
const path = require('path');

(async () => {
  const outDir = path.join(__dirname, 'artifacts');
  fs.mkdirSync(outDir, { recursive: true });
  const result = {
    task: 'VK-MUSIC-05',
    date: new Date().toISOString(),
    page: 'http://127.0.0.1:5173/dev/vk-widget-scenario',
    checks: {},
    samples: [],
    errors: [],
  };

  const browser = await chromium.launch({
    channel: 'chrome',
    headless: false,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();

  const media = [];
  page.on('response', async (res) => {
    try {
      const url = res.url();
      const ct = (res.headers()['content-type'] || '').toLowerCase();
      if (
        ct.includes('audio') ||
        ct.includes('mpeg') ||
        ct.includes('mp4') ||
        /audio|audiostart|al_audio|audioplayer/i.test(url)
      ) {
        media.push({
          url: url.slice(0, 200),
          status: res.status(),
          ct,
          size: res.headers()['content-length'] || null,
        });
      }
    } catch (_) {}
  });

  try {
    await page.goto(result.page, { waitUntil: 'domcontentloaded', timeout: 60000 });
    for (let i = 0; i < 40; i++) {
      if ((await page.locator('iframe[src*="widget_playlist"]').count()) > 0) break;
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(2000);
    await page.screenshot({
      path: path.join(outDir, '01-dev-swipe-before-play.png'),
      fullPage: false,
    });

    const iframeEl = page.locator('iframe[src*="widget_playlist"]').first();
    result.checks.iframePresentOnDevSwipe =
      (await iframeEl.count()) > 0 ? 'PASS' : 'FAIL';
    const src = await iframeEl.getAttribute('src');
    result.iframeSrcHost = src ? new URL(src).host : null;
    result.iframeSrcHasDevReferrer = !!(src && src.includes('127.0.0.1%3A5173'));

    const frame =
      page.frames().find((f) => /widget_playlist/.test(f.url())) || null;
    if (!frame) {
      result.checks.iframeContentFrameAccess = 'FAIL';
      result.frameUrls = page.frames().map((f) => f.url());
      throw new Error('No widget_playlist frame');
    }
    result.checks.iframeContentFrameAccess = 'PASS';
    result.frameUrl = frame.url();
    await page.waitForTimeout(1500);

    const structure = await frame.evaluate(() => {
      return {
        title: document.title,
        url: location.href,
        htmlLen: document.documentElement.innerHTML.length,
        classes: [...document.querySelectorAll('[class]')]
          .slice(0, 40)
          .map((e) => e.className.toString().slice(0, 100)),
        audios: [...document.querySelectorAll('audio')].map((a) => ({
          paused: a.paused,
          t: a.currentTime,
          muted: a.muted,
          vol: a.volume,
          src: (a.currentSrc || a.src || '').slice(0, 120),
        })),
        textSample: document.body.innerText.slice(0, 700),
      };
    });
    fs.writeFileSync(
      path.join(outDir, 'iframe-dom-probe.json'),
      JSON.stringify(structure, null, 2),
    );

    let clicked = false;
    const playSelectors = [
      '.audio_row__play_btn',
      '.AudioRow__playButton',
      '.audio_pl_snippet__play',
      '.AudioPlaylistSnippet__play',
      '.audio_page_player_play',
      'button.audio_row__play',
      '[data-testid="audio_row_play"]',
    ];
    for (const sel of playSelectors) {
      const loc = frame.locator(sel);
      if ((await loc.count()) > 0) {
        await loc.first().click({ force: true, timeout: 5000 });
        clicked = true;
        result.clickTarget = sel;
        break;
      }
    }
    if (!clicked) {
      const box = await iframeEl.boundingBox();
      if (box) {
        await page.mouse.click(box.x + 28, box.y + 158);
        clicked = true;
        result.clickTarget = 'mouse.coords.row1';
        result.clickBox = box;
      }
    }
    result.checks.clickAttempted = clicked ? 'PASS' : 'FAIL';
    await page.waitForTimeout(2500);

    const sampleAudio = async (label) => {
      const sample = await frame.evaluate(() => {
        const mediaEls = [
          ...document.querySelectorAll('audio'),
          ...document.querySelectorAll('video'),
        ];
        const pauseUi = /pause|пауза/i.test(document.body.innerText);
        const playingUi = !!document.querySelector(
          '[class*="playing"], .audio_row_playing, .audio_row--playing, .AudioRow--active',
        );
        return {
          mediaCount: mediaEls.length,
          media: mediaEls.map((a) => ({
            tag: a.tagName,
            paused: a.paused,
            ended: a.ended,
            t: a.currentTime,
            muted: a.muted,
            volume: a.volume,
            readyState: a.readyState,
            src: (a.currentSrc || a.src || '').slice(0, 180),
          })),
          pauseUi,
          playingUi,
          bodySnippet: document.body.innerText.slice(0, 900),
        };
      });
      sample.label = label;
      sample.at = Date.now();
      result.samples.push(sample);
      return sample;
    };

    const playing = (s) =>
      (s.media || []).find((m) => m.paused === false && typeof m.t === 'number');

    let s1 = await sampleAudio('t0');
    await page.screenshot({
      path: path.join(outDir, '02-dev-swipe-after-click.png'),
      fullPage: false,
    });
    await page.waitForTimeout(3000);
    let s2 = await sampleAudio('t1');
    await page.screenshot({
      path: path.join(outDir, '03-dev-swipe-progress-window.png'),
      fullPage: false,
    });

    let progress = false;
    let soundCapable = false;
    const applyPair = (a, b) => {
      if (a && b) {
        progress = b.t > a.t + 0.4;
        soundCapable = b.muted === false && b.volume > 0;
      } else if (b && !a) {
        progress = b.t > 0.4;
        soundCapable = b.muted === false && b.volume > 0;
      }
    };
    applyPair(playing(s1), playing(s2));

    if (!progress) {
      const box = await iframeEl.boundingBox();
      if (box) {
        // header big play
        await page.mouse.click(box.x + 210, box.y + 72);
        result.clickTarget2 = 'mouse.coords.headerPlay';
        await page.waitForTimeout(2000);
        const s3 = await sampleAudio('t2_header');
        await page.waitForTimeout(2800);
        const s4 = await sampleAudio('t3_header');
        applyPair(playing(s3), playing(s4));
        await page.screenshot({
          path: path.join(outDir, '04-after-header-play.png'),
          fullPage: false,
        });

        // try clicking each audio_row text area
        if (!progress) {
          const rows = await frame.locator('.audio_row, [class*="AudioRow"]').count();
          result.rowCount = rows;
          if (rows > 0) {
            await frame.locator('.audio_row, [class*="AudioRow"]').first().click({
              force: true,
            });
            await page.waitForTimeout(2000);
            const s5 = await sampleAudio('t4_row');
            await page.waitForTimeout(2500);
            const s6 = await sampleAudio('t5_row');
            applyPair(playing(s5), playing(s6));
            await page.screenshot({
              path: path.join(outDir, '04b-after-row-click.png'),
              fullPage: false,
            });
          }
        }
      }
    }

    result.mediaNetwork = media.slice(0, 40);
    result.checks.timeProgress = progress ? 'PASS' : 'FAIL';
    result.checks.soundEvidence =
      soundCapable && progress ? 'PASS' : 'FAIL';
    result.checks.playbackConfirmedProgressAndSound =
      progress && soundCapable ? 'PASS' : 'FAIL';

    // Keep a playing sample if we somehow got it, then navigate away
    await page.goto('http://127.0.0.1:5173/', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await page.waitForTimeout(1500);
    const afterNav = {
      url: page.url(),
      frameUrls: page.frames().map((f) => f.url()),
      audios: [],
    };
    let iframeStillPlaying = false;
    for (const f of page.frames()) {
      try {
        const st = await f.evaluate(() =>
          [...document.querySelectorAll('audio')].map((a) => ({
            paused: a.paused,
            t: a.currentTime,
            src: (a.currentSrc || a.src || '').slice(0, 100),
          })),
        );
        afterNav.audios.push({ frame: f.url().slice(0, 120), st });
        if (st.some((a) => a.paused === false && a.t > 0)) iframeStillPlaying = true;
      } catch (_) {}
    }
    result.afterNavigation = afterNav;
    const stillHasVk = afterNav.frameUrls.some((s) => /widget_playlist/.test(s));
    result.checks.playbackPersistsAcrossDevNavigation = iframeStillPlaying
      ? 'PASS'
      : stillHasVk
        ? 'FAIL'
        : 'FAIL_IFRAME_UNMOUNTED';
    await page.screenshot({
      path: path.join(outDir, '05-after-navigate-home.png'),
      fullPage: false,
    });

    result.overall =
      result.checks.playbackConfirmedProgressAndSound === 'PASS'
        ? 'PASS_PLAYBACK_ON_DEV_SWIPE'
        : 'NOT_PASS_PLAYBACK_NOT_CONFIRMED';
  } catch (e) {
    result.errors.push(String(e && e.stack ? e.stack : e));
    result.overall = 'ERROR';
    try {
      await page.screenshot({ path: path.join(outDir, 'error.png'), fullPage: true });
    } catch (_) {}
  }

  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  console.log(
    JSON.stringify(
      {
        overall: result.overall,
        checks: result.checks,
        clickTarget: result.clickTarget,
        clickTarget2: result.clickTarget2,
        samples: result.samples.map((s) => ({
          label: s.label,
          media: s.media,
          pauseUi: s.pauseUi,
          playingUi: s.playingUi,
        })),
        mediaN: result.mediaNetwork?.length,
        errors: result.errors,
      },
      null,
      2,
    ),
  );
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
