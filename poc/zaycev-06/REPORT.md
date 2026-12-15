# ZAYCEV-06 — Browser Bot

Branch: `feature/zaycev-06-browser-bot`  
Implementation SHA: `ba376edcac849e6fff1d2131a5b61d7370dc2ff8`  
Base: `develop` (`a0ea335`)  
Date: 2026-12-15  
Production / Yandex / AudioPlayer / WebRTC: **not modified**

PR #22 (Zaycev search + external page) and PR #23 (WebRTC tone bridge) were read and **not merged**. This bot drives the official site UI in one Chrome. It does not attach WebRTC and does not pull audio URLs.

## Verdict

| Step | Result | Evidence |
| --- | --- | --- |
| DEV token required; loopback only | **PASS** | unauthenticated `GET /api/state` → 401 |
| Open `https://zaycev.net/` in one persistent Chrome | **PASS** | page title of the portal |
| Search «Крылья» | **PASS** | 10 real hits; Rozhden `247742/24774258`, cover `cdnimg.zaycev.net`, page `/pages/247742/24774258.shtml` |
| Open that track | **PASS** | URL and title «Крылья - Rozhden…» |
| Play via штатная «Слушать» (`data-qa=listen-track-button`) | **PASS** | label became «На паузу», player shows «Крылья Rozhden», progress fill advanced |
| Pause (`data-qa=player-pause`) | **PASS** | `playing: false`, progress fill stable |
| Seek by click on the player progress bar | **PASS** | fill width jumped by ~568px |
| Next (`data-qa=player-next`) | **PASS** | player text changed «Крылья Rozhden» → «Без тебя Rozhden» |
| Embed iframe | **not found** | track page share is VK / OK / Telegram / copy link only. No embed control, no invented URL |
| `npm test` | **PASS** | 1091 pass, 0 fail |
| `npm run lint` | **PASS** | exit 0 (existing React warnings only) |
| `npm run build` | **PASS** | `tsc -b && vite build` exit 0 | |

Full machine log: `artifacts/accept.json`. Screenshots: `artifacts/search.png`, `track.png`, `play.png`, `pause.png`, `seek.png`, `next.png`.

## What this is

- `poc/zaycev-06/server.mjs` — DEV HTTP on `127.0.0.1:8796` only. `NODE_ENV=production` → 403. Missing bearer → 401.
- `ui.html` — buttons for search / open / play / pause / next / previous / seek. Not a second AudioPlayer.
- `bot.mjs` — one Playwright Chrome (`channel: chrome`, persistent profile). Clicks site controls only.
- Unit tests: `guard.test.mjs`, `parseHits.test.mjs` (SSR shape; empty HTML yields no tracks).

## How to run

```bash
cd poc/zaycev-06
npm install
node server.mjs
# http://127.0.0.1:8796/
node accept.mjs
```

Happ must route `zaycev.net` through the proxy. Direct TLS to apex `176.58.34.241` still resets on this network; after the active Happ profile lists `domain:zaycev.net` under proxy sites, both direct and SOCKS return HTTP 200.

## Limits

- No audio element in the DOM (`audioCount` stayed 0). Proof of playback is the site's own player: pause control, progress fill, and track label — not a stream URL.
- Seek is a click on the progress bar, not a volume slider (`data-qa=player-volume` is not used).
- One browser session, one user. Token file `.dev-token` is local and gitignored.
- Previous is implemented (`player-previous`) but was not part of this acceptance sequence.
- Do not merge PR #22/#23 automatically and do not deploy.
