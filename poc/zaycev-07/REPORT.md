# ZAYCEV-07 — объединённый DEV-стенд

Ветка `feature/zaycev-07-dev-stand` от `develop`. PR #22, #23 и #24 не мержились: нужный код перенесён отдельно.

Один локальный стенд: http://127.0.0.1:8797/  
Поиск и плеер — один Chrome на zaycev.net. WebRTC — только `poc/zaycev-05/fixtures/tone.wav`. Звук Zaycev в мост не подключён.

## Приёмка

`node poc/zaycev-07/accept.mjs` — все шаги PASS. Доказательства: `artifacts/accept.json` и снимки экрана рядом.

| Шаг | Результат | Что подтвердил браузер |
|---|---|---|
| Поиск «Крылья» | PASS | 10 треков, выбран Rozhden `247742/24774258` |
| Play | PASS | открыта страница трека, в плеере «Крылья Rozhden», полоса прогресса пошла |
| Pause | PASS | воспроизведение остановилось, заливка стабильна |
| Тот же трек снова | PASS | снова «Крылья Rozhden» |
| Seek | PASS | заливка сдвинулась примерно на 563 px |
| Next | PASS | «Крылья Rozhden» → «Без тебя Rozhden» |
| Previous | PASS | обратно «Крылья Rozhden» |
| Поиск во время игры | PASS | поле поиска сайта, 10 хитов, плеер остался «Крылья Rozhden» и playing |
| Другой трек | PASS | `45560/4556017`, плеер «Без тебя Rozhden» |
| Захват звука | PASS как блокер | audio/video на странице: 0. В Swipe не передаётся |
| WebRTC-контракт | PASS | `tone.wav`, `connectedToZaycev: false`, bind `127.0.0.1` |

`playHit(hit)` сначала открывает `pageUrl` выбранного хита и только потом жмёт «Слушать». Успех — совпадение названия и исполнителя в `player-info` плюс движение полосы прогресса.

## WebRTC на тестовом тоне

`node poc/zaycev-05/smoke-webrtc.mjs` — `SMOKE_PASS`.  
Сигналинг `127.0.0.1:8799`, Opus, уровень громкости 1.79, затем пауза, стоп и повторное подключение (уровень 1.03). Источник — локальный `tone.wav`.

## Захват звука вкладки на своём тоне

Проба `node poc/zaycev-07/tab-capture-probe.mjs`. Машина: Windows `10.0.19045`, Chrome `158.0.8127.108`. Страница без `<audio>` и `<video>`, тон — `AudioContext` + oscillator, состояние `running`. Результат: `artifacts/tab-capture.json`.

| Механизм | Что умеет | Результат пробы | Для Windows Server 2019 |
|---|---|---|---|
| `getDisplayMedia` (`audio: true`, `preferCurrentTab`, `selfBrowserSurface: 'include'`) | Штатный захват звука вкладки, в том числе Web Audio, без своего media-элемента | API есть. Клик открыл ожидание разрешения. За 4 с диалог не подтверждён: `PermissionTimeout`, дорожек 0 | Нужна интерактивная сессия с рабочим столом. Служба в session 0 диалог не покажет. Server Core без рабочего стола не подходит. Desktop Experience — только если оператор сам разрешает показ вкладки и звук |
| `displaySurface`, `suppressLocalAudioPlayback` | Ограничения Screen Capture | Оба есть в `getSupportedConstraints` | Те же ограничения диалога |
| `HTMLMediaElement.captureStream` и `createMediaElementSource` | Захват конкретного элемента | На пробу не полагались: элементов 0. Для `tone.wav` этот путь уже работает в publisher | Подходит для своего файла, не для чужой вкладки |
| `chrome.tabCapture` | API расширения | В странице нет (`tabCaptureApi: false`) | Тоже требует расширение и жест пользователя |

Диалог разрешения не обходился. Поток Zaycev к этому вызову не подключался.

## Звук Zaycev в Swipe

Вердикт: **BLOCKED**. Ретрансляция не подключалась.

На странице трека Zaycev по-прежнему нет `<audio>` и `<video>`. `getDisplayMedia` мог бы снять звук вкладки только после ручного разрешения, и даже тогда это была бы передача чужой фонограммы. Права на ретрансляцию не подтверждены. Ссылки на поток не читались и не подменялись. Мост остаётся на локальном `tone.wav`.

## Защита

- Стенд слушает только `127.0.0.1`. Без bearer — 401. `NODE_ENV=production` — 403 `DEV_ONLY`. Чужой адрес — 403 `LOOPBACK_ONLY`. Токен пишется в `poc/zaycev-07/.dev-token` и в git не входит.
- HTML-прокси читает тело с потолком 2 МБ и обрывает чтение. Таймаут 12 с. Каждый редирект и конечный URL проверяются: только https, порт 443, хост Zaycev, адрес не из запрещённой сети. В production прокси отвечает 404.
- WebSocket моста: отдельный секрет `SWIPE_DEV_AUDIO_BRIDGE_TOKEN` не короче 16 символов, без встроенного значения и без передачи в query. Origin обязателен и должен быть loopback или из списка разрешённых. Второй viewer при живом первом получает `VIEWER_OCCUPIED`. В production мост выключен даже при флаге и секрете.
- Play/Pause в статусе моста меняются только после `audio-state` от браузера издателя.
- Прокси Vite для `/api/dev` есть в обычном `vite` и `preview`. В режиме `lan` этот прокси не добавляется.

## Проверки

- `npm test` — 1111 pass, 0 fail
- `node poc/zaycev-05/smoke-webrtc.mjs` — `SMOKE_PASS` (уровень 1.81, повтор 1.03) на `tone.wav`
- `npm run lint` — exit 0
- `npm run build` — exit 0

Яндекс Музыка, основной AudioPlayer и production-сборка плеера не менялись. Merge и deploy не делались.

Код этой доработки: `910a0930d9607ed4f49e15c30631b542e5a4b80d`.

## Запуск

```
npm run dev:zaycev-stand
```

Интерфейс: http://127.0.0.1:8797/

Для WebRTC-моста нужен `SWIPE_DEV_AUDIO_BRIDGE_TOKEN` длиной от 16 символов. Встроенного секрета нет.
