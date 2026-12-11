# ZAYCEV-03 — встроенный источник / штатный плеер

Branch: `feature/zaycev-web-player-poc`  
Date: 2026-12-11  
Production: **not modified**

## Verdict matrix

| Requirement | Result |
| --- | --- |
| 1. Сетевой доступ к `zaycev.net` через штатное подключение | **BLOCKED_NETWORK** |
| 2. Официальный embed/iframe URL найден на сайте | **BLOCKED_NETWORK** (UI недоступен; URL не выдумывался) |
| 3. Воспроизведение реального трека во встроенном плеере | **BLOCKED_NETWORK** |
| 4. DEV Swipe Music: поиск → Слушать → embed | **NOT_IMPLEMENTED** (заблокировано п.1–3) |
| 5. Mobile / PWA | **NOT_TESTED** (нет рабочего embed) |
| 6. Поиск возвращает реальные треки (title/artist/stable id) | **BLOCKED_NETWORK** |
| 7. Карточки / свайпы / каталоги / persist | **NOT_IMPLEMENTED** (нет реальных треков) |
| 8. Повторное открытие из каталога во встроенном плеере | **NOT_IMPLEMENTED** |
| PWA может использовать Zaycev как полноценный источник сейчас? | **No** |

## Что проверено по сети (штатное подключение)

1. Добавлен host-route `176.58.34.241/32 → 192.168.1.254` (Wi‑Fi gateway), трафик шёл мимо `happ-xray`.
2. TLS к apex с `localAddress=192.168.1.76` всё равно **ECONNRESET** до завершения handshake.
3. Обычный Chrome (CDP) на том же пути: `ERR_CONNECTION_CLOSED`.
4. Маршрут удалён после диагностики (система возвращена к предыдущему состоянию).

Доказательства:

- `artifacts/zaycev03/direct-wifi-tls.json`
- `artifacts/zaycev03/chrome-direct.json`
- `artifacts/zaycev03/chrome-direct-zaycev.png`
- предыдущие: `artifacts/diag/system-chrome-zaycev.png`, `artifacts/diag/network-report.json`

Вывод: блокер **не только VPN**. Даже штатный Wi‑Fi path к VIP `176.58.34.241` не устанавливает TLS. CDN (`img`/`api`) доступны; HTML-хост — нет. Это не чинится конфигом Playwright и не обходится без нарушения правил (TLS verify / защита сайта).

## Официальный embed

- В соглашении §6.1 есть **лицензия** на показ контента через плеер Сайта на сторонних сайтах посредством embed (iframe). См. `artifacts/agreement-6.1.txt`.
- **Конкретный embed/share UI и рабочий iframe `src` с страницы трека не получены**, потому что сайт локально не открывается.
- Вымышленные URL (`/embed/...` и т.п.) **не использовались** и в код приложения **не вносились**.

## Почему нет реализации адаптера «как будто работает»

Требования явно запрещают:

- фиктивные треки;
- подмену внешней вкладкой;
- извлечение аудиопотоков / обход ограничений.

Без локального доступа к HTML поиска и официальному embed нельзя честно дать:

- стабильные ID/ссылки из UI сайта;
- встроенный плеер с подтверждённым Play;
- повторное открытие из каталога во встроенном плеере.

Существующий stub `src/sources/adapters/zaycev/` (`isAvailable === false`, пустой search) **оставлен без «фейкового» наполнения**. Production-источники не менялись.

## Что нужно для разблокировки ZAYCEV-03

1. На DEV-машине (или другой сети) добиться открытия `https://zaycev.net/` в обычном Chrome без `ERR_CONNECTION_CLOSED`.
2. В UI трека найти штатный share/embed и зафиксировать реальный `iframe src` + скрин.
3. Подтвердить Play: `media.paused === false` и растущий `currentTime` **внутри** этого плеера.
4. Только после этого — DEV-адаптер:
   - search → `Track` с `sourceId: 'zaycev'`, `externalId`, title, artist, canonical page/embed URL;
   - карточки / свайпы / каталоги на существующих путях;
   - playback UI = iframe официального плеера (кнопки/реклама/лого Zaycev допустимы);
   - не подключать общий HTMLAudio-пайплайн Swipe к чужим стримам.

## Ограничения продукта (даже после разблокировки сети)

- Управление общим chrome Play/Pause Swipe → Zaycev iframe, скорее всего, **недоступно** (cross-origin; публичный control API не найден).
- Для ZAYCEV-03 это **допустимо**: штатные кнопки Zaycev остаются источником управления.
