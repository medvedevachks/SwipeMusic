# ZAYCEV-04 — DEV integration

Branch: `feature/zaycev-04-dev-integration`  
Base: `develop`  
SHA: `c6676bb4d5e2349498fb70e4a9495f697e5d21f3`  
Date: 2026-12-14  
Production / Yandex: **not modified** for playback logic  
Checks: `npm test` 1094 pass; `npm run lint` exit 0; `npm run build` exit 0

## Verdict matrix

| Requirement | Result | Evidence |
| --- | --- | --- |
| 1. Real search: title, artist, cover, stable id, page URL | **PASS** | Live HTML parse; `artifacts/search.html`, unit test + DOM probe |
| 2. Official share/embed on track page | **PASS (share) / FAIL (embed)** | Share: VK/OK/Telegram/Copy link. **No embed iframe UI** on track page — URL not invented |
| 3. DEV flow search → card → swipe → catalog → save → reopen | **PASS (metadata path)** | Tracks map to `Track`; swipe/catalog use existing canonical library; play opens official page |
| 4. Playback via confirmed official player/embed | **PASS with fallback** | Embed absent → **external track page** (`openZaycevTrackInSite`); labeled «На сайте Zaycev» |
| 5. Integrate metadata; no second AudioPlayer; not PLAYABLE in engine | **PASS** | `checkTrackAvailability` → `UNSUPPORTED`; `getPlaybackCandidates` → `[]`; no stream URL |
| 6. Catalog persist after reload + user isolation | **PASS (reuse)** | No new store; `/api/me` library + session cookie; SourceCopy `zaycev:{folder}/{id}` |

Historical `BLOCKED_NETWORK` (ZAYCEV-02/03): obsolete after Happ `proxySites` for `zaycev.net`.

## Confirmed public shape

- Search URL: `https://zaycev.net/search?query_search=…&type=all`
- Track URL: `https://zaycev.net/pages/{folder}/{trackId}.shtml`
- Stable `externalId`: `{folder}/{trackId}` (e.g. `247742/24774258`)
- SSR markers: `data-qa="track-link"`, `artist-link`, `track-duration`
- Cover: `cdnimg.zaycev.net/commonImage/...`
- Share UI: social + copy link only; **no «Встроить» / iframe src**

## Implementation (DEV)

- `src/sources/adapters/zaycev/*` — parser + adapter (`isAvailable` only in DEV)
- `server/http/zaycevDevFetch.ts` — DEV HTML proxy `/api/dev/zaycev-html` (host allowlist, SSRF guards; **404 in production**)
- Vite proxy for the DEV route
- Search / CatalogDetail: zaycev-only → open official page (not AudioPlayer)

## Explicit non-goals / bans respected

- No audio stream extraction
- No TLS verify disable
- No fake tracks
- No invented `/embed/...` URLs
- Production NODE_ENV blocks HTML proxy

## Screenshots

- `artifacts/search-krylya.png` — live search results page
- Prior PoC screens under `feature/zaycev-03-source` remain historical for TLS

## How to verify locally

1. Happ routes `zaycev.net` via proxy (not broken direct).
2. `npm run dev:auth` + `npm run dev`
3. Sources: Zaycev enabled in DEV
4. Search «Крылья» → cards with Zaycev badge «На сайте Zaycev»
5. Tap play → official track page tab
6. Swipe into catalog → reload → same `externalId` / reopen page
