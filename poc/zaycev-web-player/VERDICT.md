# ZAYCEV-02 Verdict

Date: 2026-12-11  
Branch: `feature/zaycev-web-player-poc`

## Final status

| Item | Verdict |
| --- | --- |
| PLAY | **BLOCKED_NETWORK** |
| EMBED | **BLOCKED_NETWORK** (live); license text exists in §6.1, official share/embed UI **not reached** |
| External Play/Pause control API | **NOT_SUPPORTED** (no documented mechanism found; same-origin blocks parent control) |
| Usable in Swipe Music PWA now? | **No** |

## Evidence (real, not heuristic)

### Network / TLS

- DNS A for `zaycev.net`: `176.58.34.241` (no AAAA).
- TCP:443 to apex: OK (~2–5 ms) via `happ-xray` and via Ethernet bind `192.168.1.76`.
- TLS to apex: **ECONNRESET** before handshake completes (Node `tls`, `fetch`, Playwright Chromium, Playwright `channel: 'chrome'`, system Chrome over CDP).
- TLS OK to `img.zaycev.net` / `api.zaycev.net` (same org cert `*.zaycev.net`).
- Control destinations OK: `example.com`, `google.com`, `github.com`.
- Env `HTTP(S)_PROXY`: unset. Default route: `happ-xray`.
- CDN IPs accept TLS with SNI `zaycev.net` but return **404** for `/` (not the HTML app). Apex VIP is the site and resets TLS.

Artifacts:

- `artifacts/diag/network-report.json`
- `artifacts/diag/tls-reset-timeline.json`
- `artifacts/diag/bind-interface.json`
- `artifacts/diag/cdn-sni-http.json`
- `artifacts/diag/system-chrome-cdp.json`
- `artifacts/diag/system-chrome-zaycev.png` — Chrome: «Сайт zaycev.net неожиданно разорвал соединение» / `ERR_CONNECTION_CLOSED`
- `artifacts/diag/system-chrome-example.png` — same Chrome session loads control site
- `artifacts/diag/pw-headless-example.png` — Playwright control OK

### Play / Embed / Control

Not executed against live UI: page never loads locally.

- Search remote (previous WebFetch) only proves search URL shape; **not** counted as PLAY_PASS.
- Official track embed/share UI was **not** opened; no invented embed URL.
- Documented external Play/Pause bridge: **not found** → **NOT_SUPPORTED** for in-PWA transport control.

## Can Swipe Music PWA use this?

**Not with the current network path.** Local users behind this path cannot open `zaycev.net` at all (ordinary Chrome included). That is independent of Playwright.

Even after apex TLS works:

1. **In-tab / deep-link to official site** — only realistic integration without stream extraction.
2. **iframe embed** — only if the site’s own share/embed UI + framing headers allow it (§6.1 licenses display via Site player; not verified live here).
3. **Play/Pause/Next from Swipe chrome** — **NOT_SUPPORTED** without a documented postMessage/SDK API.

## What was not done (by design)

- No TLS verification disable (`rejectUnauthorized: false` / ignoreHTTPSErrors).
- No DRM/CAPTCHA bypass.
- No audio URL extraction / internal API playback wiring.
- No production source adapter changes.

## Unblock steps

1. Fix routing/VPN/firewall so ordinary Chrome can open `https://zaycev.net/` without `ERR_CONNECTION_CLOSED` (apex `176.58.34.241`).
2. Re-run `node diagnose-network.mjs` then `node explore.mjs` (no autoplay policy override).
3. Only then attempt official share/embed from the track page UI.
