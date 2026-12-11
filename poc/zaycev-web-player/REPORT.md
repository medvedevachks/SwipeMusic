# Zaycev Web Player PoC

Branch: `feature/zaycev-web-player-poc`  
Mode: browser / official site UI only (no audio URL extraction, no DRM/CAPTCHA bypass, no downloads, no mass scraping).  
Production sources: unchanged.

## Results

| Check | Status | Evidence |
| --- | --- | --- |
| Search | **PASS (remote)** | WebFetch `https://zaycev.net/search.html?query_search=Наутилус%20Крылья` → страница «Результаты поиска…» |
| Play (site Play button) | **BLOCKED_NETWORK** | Local Playwright/Chrome: `net::ERR_CONNECTION_CLOSED` / TLS `ECONNRESET` to apex `zaycev.net` |
| Embed / iframe | **INCONCLUSIVE locally** / **license PASS** | §6.1 agreement allows Site player embed(iframe); live framing not verified here because apex TLS fails |
| Control from Swipe Music (Play/Pause/Next) | **FAIL** | Cross-origin iframe cannot be scripted; no public control API found |
| Working fallback | **PASS (design)** | Open official UI in a separate tab (`dev-poc.html`) |

Artifacts: `artifacts/result.json`, screenshots when available, `dev-poc.html`.

## What ran locally

1. Feature branch created from `develop`.
2. Playwright Chromium installed under `poc/zaycev-web-player`.
3. `node explore.mjs` attempted navigation to `https://zaycev.net/` → connection closed during TLS.
4. Connectivity differential:
   - `zaycev.net` apex: TLS fail
   - `img.zaycev.net`, `api.zaycev.net`, `cdndl.zaycev.net`: TLS OK
5. Cursor IDE browser also failed with Chrome error page for `zaycev.net`.

## Agreement §6.1 (official)

Source: https://zaycev.net/spages/useragreement.shtml

> 6.1. Компания предоставляет каждому пользователю Сайта неисключительную, безвозмездную, действующую во всем мире лицензию на доступ к контенту и его использование в пределах, допускаемых функционалом Сайта, в том числе на отображение его с помощью плеера Сайта на сайтах третьих лиц посредством технологии embed (iframe), а также создание временных технических копий контента и видео-превью такого контента.

Interpretation for Swipe Music:

- Displaying the **official Site player** via embed/iframe is contemplated by the agreement.
- That is **not** permission to pull raw streams into Swipe’s own `<audio>` element.
- §6.1 does not document a JS bridge for host-page Play/Pause/Next.

## Best confirmed approach

Until apex `zaycev.net` is reachable from the DEV machine:

1. Use `poc/zaycev-web-player/dev-poc.html`:
   - «Открыть поиск во вкладке» → official search/player UX
   - «Попробовать iframe» → framing probe (may be blank under current network)
2. Do **not** wire this into production source adapters yet.
3. After VPN/proxy allows TLS to `zaycev.net`, re-run:

```bash
cd poc/zaycev-web-player
node explore.mjs
```

Expected next evidence: screenshots `02-search.png`, `04-after-play-click.png`, `04-playback-probe.json` with playing media / pause UI.

## Technical limits

- Local path uses interface `happ-xray`; TCP:443 succeeds, TLS handshake to apex fails.
- Same-origin policy blocks parent control of `zaycev.net` iframe.
- Autoplay requires user gesture in browsers.
- API hosts respond, but this PoC intentionally avoids API stream usage.

## How to open DEV PoC

```bash
cd poc/zaycev-web-player
npx --yes serve -p 8799 .
# open http://127.0.0.1:8799/dev-poc.html
```

Or open `dev-poc.html` directly as a file (tab open still works; iframe may be stricter).
