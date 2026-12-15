# ZAYCEV-07 — объединённый DEV-стенд

Ветка `feature/zaycev-07-dev-stand` от `develop`. PR #22, #23 и #24 не мержились: нужный код перенесён отдельно.

Один локальный стенд: http://127.0.0.1:8797/  
Поиск и плеер — один Chrome на zaycev.net. Звук уходит в WebRTC только после ручного «Поделиться звуком вкладки» в Chrome.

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

## ZAYCEV-07B — вкладка Chrome → WebRTC → iPhone

Путь: страница `http://127.0.0.1:<порт>/capture` в том же Chrome, что и Zaycev. Кнопка «Включить свой тон» запускает `AudioContext` и oscillator. «Разрешить звук этой вкладки» и «Разрешить звук вкладки Zaycev» вызывают штатный `getDisplayMedia` только из клика. Видеодорожки останавливаются. Если аудиодорожек нет, страница объясняет галочку «Поделиться звуком вкладки» и мост не открывает. Флаги авторазрешения не используются.

Play, Pause, Next, Previous и поиск идут в Browser Bot через `POST /api/dev/zaycev-stand/command`. Интерфейс показывает название и playing только из `after` или `playerInfoAfter` в ответе браузера.

### Ручная проверка 2026-12-15

`node poc/zaycev-07/tab-share-probe.mjs`. Windows `10.0.19045`, Chrome `158.0.8127.108`, аргументов запуска нет. Снимок: `artifacts/tab-share.png`. JSON: `artifacts/tab-share.json`.

| Шаг | Результат |
|---|---|
| Свой тон | Страница подтвердила: «Свой тон играет в этой вкладке» |
| Клик «Разрешить звук этой вкладки» | `getDisplayMedia` не завершился за 6 с. Статус остался: «Открыто окно Chrome…» |
| Дорожки и мост | `<audio>`/`<video>`: 0. WebSocket моста не открывался |
| Вкладка Zaycev | Не подключалась: свой тон до iPhone не дошёл |
| iPhone | Песню не слышал. RTP не публиковался, потому что Chrome не вернул аудиодорожку |

Причина остановки конкретная: после пользовательского клика промис `navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: true, preferCurrentTab: true, selfBrowserSurface: 'include' })` не перешёл ни в успех, ни в отказ за 6 секунд. На снимке страницы окна выбора вкладки нет: это интерфейс Chrome вне страницы, и «Поделиться» не нажимался. Без этого вызова дорожек 0, издательский сокет не создаётся, Opus на iPhone не уходит.

Критерий PASS (на iPhone слышна выбранная песня, Play/Pause и смена трека с DEV-интерфейса) не выполнен. Ссылки на поток не извлекались, файлы не писались.

## Защита

- Стенд слушает только `127.0.0.1`. Без bearer — 401. `NODE_ENV=production` — 403 `DEV_ONLY`. Чужой адрес — 403 `LOOPBACK_ONLY`. Токен пишется в `poc/zaycev-07/.dev-token` и в git не входит.
- HTML-прокси читает тело с потолком 2 МБ. Один срок 12 с на всю цепочку редиректов и чтение тела: новый хоп не получает новый полный таймаут. Каждый редирект и конечный URL проверяются: только https, порт 443, хост Zaycev, адрес не из запрещённой сети. В production прокси отвечает 404.
- WebSocket моста: отдельный секрет `SWIPE_DEV_AUDIO_BRIDGE_TOKEN` не короче 16 символов, без встроенного значения и без передачи в query. Origin обязателен. В development дополнительно разрешён только `https://<частный IPv4>:5173`. Второй viewer при живом первом получает `VIEWER_OCCUPIED`. В production мост выключен даже при флаге и секрете.
- Команды стенда с телефона идут через сессию на `POST /api/dev/zaycev-stand/command`. Токен стенда остаётся на auth-сервере. HTML-прокси в LAN-режим Vite не входит.
- Play/Pause в статусе моста меняются только после `audio-state` от браузера издателя. Состояние песни в DEV-интерфейсе берётся из ответа бота.
- Прокси Vite для `/api/dev` есть в обычном `vite` и `preview`. В режиме `lan` проксируются только `/api/dev/audio-bridge` (WebSocket) и `/api/dev/zaycev-stand`.

## Проверки

- `npm test` — 1115 pass, 0 fail
- `node poc/zaycev-07/tab-share-probe.mjs` — тон в вкладке есть, `getDisplayMedia` за 6 с не завершился, дорожек 0, WebSocket не открыт
- `npm run lint` — exit 0 (прежние предупреждения в AlbumPage, ArtistPage, ProviderAuthPanel)
- `npm run build` — exit 0

Яндекс Музыка, основной AudioPlayer и production не менялись. Merge и deploy не делались.

Код ZAYCEV-07B: `4da48cc8d035da5dccb6a03b2e462ab829d7d1ac`. Предыдущая защита: `910a0930d9607ed4f49e15c30631b542e5a4b80d`.

## Запуск

```
npm run dev:zaycev-stand
```

Интерфейс: http://127.0.0.1:8797/

Для WebRTC-моста нужен `SWIPE_DEV_AUDIO_BRIDGE_TOKEN` длиной от 16 символов. Встроенного секрета нет.

На компьютере: «Открыть захват в Chrome бота», затем «Разрешить звук этой вкладки» или «Разрешить звук вкладки Zaycev». В окне Chrome вручную включить звук вкладки и нажать «Поделиться». На iPhone в той же сети: `npm run dev:lan`, страница DEV Audio Bridge, Connect. Кнопки песни ходят в бота.
