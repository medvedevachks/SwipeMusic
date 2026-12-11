# Zaycev Web Player PoC

- ZAYCEV-03 (source / embed): **[ZAYCEV03.md](./ZAYCEV03.md)** → **BLOCKED_NETWORK**, no fake source
- ZAYCEV-02 (browser play): **[VERDICT.md](./VERDICT.md)**

## Summary

| Check | Result |
| --- | --- |
| PLAY | **BLOCKED_NETWORK** |
| EMBED | **BLOCKED_NETWORK** (UI not reached) |
| External Play/Pause | **NOT_SUPPORTED** |
| PWA Swipe Music usable now | **No** |

## Key proof

Ordinary system Chrome (CDP) shows:

> Не удается получить доступ к сайту  
> Сайт **zaycev.net** неожиданно разорвал соединение  
> `ERR_CONNECTION_CLOSED`

Same session loads `example.com` successfully.

See:

- `artifacts/diag/system-chrome-zaycev.png`
- `artifacts/diag/system-chrome-example.png`
- `artifacts/diag/network-report.json`

## Commands

```bash
cd poc/zaycev-web-player
npm install
npx playwright install chromium
node diagnose-network.mjs
node explore.mjs
npx --yes serve -p 8799 .
```

`explore.mjs` does **not** set `--autoplay-policy=no-user-gesture-required`.

## Constraints honored

- No TLS verify bypass
- No DRM/CAPTCHA bypass
- No audio stream extraction / internal API playback
- Production adapters unchanged
- No invented embed URLs
