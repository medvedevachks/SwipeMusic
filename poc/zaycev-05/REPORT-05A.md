# ZAYCEV-05A — запуск Audio Bridge + подготовка iPhone

**Дата:** 2026-12-14  
**Ветка:** `feature/zaycev-05-audio-bridge` (PR #23)  
**Вердикт стенда:** **PASS** (сервисы + TLS + WS + PC smoke)  
**Слышимый звук на iPhone:** **MANUAL_REQUIRED**

## Исправления

1. Playwright Chromium установлен в стабильный кэш `%LOCALAPPDATA%\ms-playwright` (не sandbox temp).
2. `publisherHost.mjs` запускает полный `chrome.exe` через `executablePath` (не `chrome-headless-shell`) и при отсутствии бинарника ставит browsers сам.
3. Добавлен `npm run dev:audio-bridge:install-browsers`.
4. LAN mkcert перевыпущен на текущий Wi‑Fi IP `192.168.1.76` (старый SAN был `192.168.0.205`).
5. Smoke больше не зависит от перезаписываемого `#status` лога.

## Node.js

| | |
|---|---|
| Сейчас | **v22.23.3** (`C:\Tools\node`) |
| Целевая | 24 |
| Совместимость PoC | **OK** на 22.23.3 (Playwright 1.66 + backend) |

Node 24 на машине не найден; блокер для DEV-стенда не подтверждён. Рекомендация: поставить Node 24 отдельно, не ломая текущий PATH, если нужна полная целевая матрица.

## Запущенные сервисы

| Сервис | Команда | Статус |
|--------|---------|--------|
| Auth | `npm run dev:auth` → `127.0.0.1:8787` | running |
| Vite LAN | `npm run dev:lan` → HTTPS `:5173` | running |
| Publisher | `npm run dev:audio-bridge:publisher` | running (`registered as publisher`) |

## Адрес для iPhone

```text
https://192.168.1.76:5173/dev/audio-bridge
```

Перед проверкой:

1. iPhone в той же Wi‑Fi (`192.168.1.0/24`).
2. Доверить mkcert CA на iPhone (профиль / корневой `rootCA.pem` из `%LOCALAPPDATA%\mkcert`) — **без** переноса `rootCA-key.pem`.
3. Войти в аккаунт Swipe Music.
4. Connect → Play. Publisher должен быть запущен на ПК.

## Проверки агента

| Проверка | Результат |
|----------|-----------|
| Chromium binary | PASS (`...\ms-playwright\chromium-1259\chrome-win64\chrome.exe`) |
| Publisher connect | PASS (`registered as publisher`) |
| LAN page HTTPS | PASS HTTP 200, TLS authorized, SAN includes `192.168.1.76` |
| `/api/dev/audio-bridge/status` без сессии | 401 (ожидаемо) |
| WebSocket signaling | PASS |
| `smoke-webrtc.mjs` | **SMOKE_PASS** (Opus, level≈1.69, reconnect OK) |
| `npm test` / `lint` / `build` | см. коммит / CI лог |

## Вердикт

**PASS** для DEV-стенда и PC/WebRTC.  
**MANUAL_REQUIRED** для реальной слышимости на iPhone.
