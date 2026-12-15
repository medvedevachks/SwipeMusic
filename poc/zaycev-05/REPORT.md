# ZAYCEV-05 — DEV Audio Bridge PoC

**Дата:** 2026-12-14  
**Ветка:** `feature/zaycev-05-audio-bridge`  
**Вердикт:** **PARTIAL** (PC/smoke PASS, телефон — `MANUAL_REQUIRED`)  
**05A follow-up:** см. `REPORT-05A.md` — publisher Chromium fix + LAN HTTPS для iPhone; стенд **PASS**, звук на телефоне всё ещё `MANUAL_REQUIRED`.

## Цель

Chrome на сервере → захват аудио → Opus/WebRTC → браузер (телефон/ПК) на DEV-странице `/dev/audio-bridge`.

## Архитектура

```
┌─────────────────────┐     WS signaling      ┌──────────────────────┐
│ Playwright Chromium │◄────(offer/answer/ICE)─►│ Viewer (phone / PC) │
│ publisher.html      │                        │ /dev/audio-bridge   │
│ HTML5 Audio tone    │     WebRTC Opus RTP    │ <audio> remote      │
│ Web Audio capture   │───────────────────────►│                     │
└─────────┬───────────┘                        └──────────▲──────────┘
          │ publisher token                      session cookie
          ▼                                                │
┌─────────────────────────────────────────────────────────┴──────────┐
│ Auth server 127.0.0.1:8787                                         │
│  GET  /api/dev/audio-bridge/status                                 │
│  GET  /api/dev/audio-bridge/viewer (smoke HTML, session)           │
│  WS   /api/dev/audio-bridge/ws                                     │
└────────────────────────────────────────────────────────────────────┘
```

### Захват звука (выбор)

| Вариант | Результат |
|--------|-----------|
| WASAPI / VB-Cable / loopback | Не выбран как primary: на Windows Server часто нет рабочего render endpoint / требует драйверов. |
| **Web Audio в Chrome** (`MediaElementSource` → `MediaStreamDestination` → `RTCPeerConnection`) | **Выбран.** Работает в Playwright Chromium без системного loopback. Open-source, бесплатно. |

Эксперимент: на машине есть Realtek/Intel audio endpoints (`OK`). Для PoC захват **внутри** Chrome достаточнен и надёжнее loopback.

Кодек: `RTCRtpSender.setCodecPreferences` → **Opus**.

### Защита DEV

- HTTP/WS bridge включён если `NODE_ENV !== 'production'` **или** `SWIPE_DEV_AUDIO_BRIDGE=1`.
- В production без флага → `404`.
- Viewer: только cookie-сессия (`sm_session`).
- Publisher: только token (`SWIPE_DEV_AUDIO_BRIDGE_TOKEN`, default `dev-audio-bridge-local`) через `Authorization: Bearer`, query `?token=`, или `Sec-WebSocket-Protocol: bearer.<token>`.
- UI-маршрут `/dev/audio-bridge` только при `import.meta.env.DEV` + `RequireAuth`.
- Backend слушает только `127.0.0.1` (как раньше). TLS не отключался, наружу новые порты не открывались.

### Что не трогали

- Yandex Music, production AudioPlayer, Zaycev streams — не используются.
- Нет multi-user / K8s / платных SFU.

## Файлы

| Путь | Назначение |
|------|------------|
| `server/dev/audioBridge.ts` | Signaling hub + status/viewer HTTP |
| `server/http/server.ts` | Attach WS upgrade |
| `server/dev/audioBridge.test.ts` | Auth + relay tests |
| `poc/zaycev-05/publisher.html` | Chrome publisher |
| `poc/zaycev-05/publisherHost.mjs` | Playwright host |
| `poc/zaycev-05/generate-tone.mjs` | Собственный 440 Hz WAV |
| `poc/zaycev-05/fixtures/tone.wav` | Тестовый файл |
| `poc/zaycev-05/viewer-smoke.html` | Same-origin viewer для smoke |
| `poc/zaycev-05/smoke-webrtc.mjs` | Автоматический PC smoke |
| `src/pages/DevAudioBridge.tsx` | DEV UI |
| `src/App.tsx` | Route `/dev/audio-bridge` |
| `vite.config.ts` | Proxy `/api/dev` + `ws: true` |

## Запуск (DEV)

Терминал 1 — auth:

```bash
npm run dev:auth
```

Терминал 2 — Vite (для телефона в LAN — `npm run dev:lan` + mkcert):

```bash
npm run dev
# или
npm run dev:lan
```

Терминал 3 — publisher:

```bash
npm run dev:audio-bridge:tone
npm run dev:audio-bridge:publisher
```

Браузер:

1. Войти в аккаунт Swipe Music.
2. Открыть `/dev/audio-bridge`.
3. **Connect** → дождаться `Publisher: on`.
4. **Play** / **Pause** / **Stop**.
5. После Stop: снова Connect + Play.

Опционально: `SWIPE_AUDIO_BRIDGE_HEADED=1` для видимого Chrome publisher.

## Проверки

### Автоматические

```text
node --experimental-strip-types --test server/dev/audioBridge.test.ts
→ 3/3 pass

node poc/zaycev-05/smoke-webrtc.mjs
→ SMOKE_PASS
  level ≈ 1.76 (analyser)
  reconnectLevel ≈ 1.03
  codec prefer Opus (audio/opus)
  Play/Pause/Stop + reconnect OK
```

### Телефон

**MANUAL_REQUIRED** — в этой сессии телефон не был доступен агенту. Нужна ручная проверка:

1. `npm run dev:lan` (HTTPS LAN).
2. Publisher на сервере.
3. Телефон в той же сети → `https://<LAN-IP>:5173/dev/audio-bridge`.
4. Услышать тон 440 Hz, Play/Pause/Stop, reconnect.

## Вердикт

| Критерий | Статус |
|----------|--------|
| Chrome играет тестовый звук | PASS (smoke + publisher logs) |
| Захват → WebRTC Opus | PASS (`audio/opus`, analyser > 0) |
| Play/Pause/Stop | PASS (smoke) |
| Reconnect | PASS (smoke) |
| DEV auth | PASS (tests) |
| Звук реально слышен на телефоне | **MANUAL_REQUIRED** |

**Итого: PARTIAL** — рабочий DEV PoC на PC доказан smoke; телефонный PASS ждёт ручной проверки.
