# VK-MUSIC-04 Verdict — сценарий Swipe

Date: 2026-12-11  
Branch: `feature/vk-music-04-swipe-scenario`

## Overall

**`PARTIAL_SCENARIO_OK`** — карточки / каталог / повторное открытие официального плейлиста работают на DEV.  
**Автовоспроизведение конкретной сохранённой песни — `NOT_SUPPORTED` / не заявляется.**  
**Полная интеграция в production Home/`sys_swipes` — `NOT_DONE` (и не цель этого шага).**

| # | Check | Result |
| --- | --- | --- |
| 1 | Iframe виджета на DEV-хосте (`127.0.0.1:8794`) | **PASS** — `widget_playlist.php` внутри страницы-хоста |
| 1b | Клик попадает в iframe на хосте | **PASS** (hit target = iframe) |
| 1c | Pause/audiostart UI **внутри iframe на хосте** в автоматизации | **INCONCLUSIVE** — cross-origin DOM недоступен; Pause на хосте не зафиксирован скрином. Тот же widget URL давал Pause+network в VK-MUSIC-03 |
| 2 | Экспериментальные карточки 5 реальных треков | **PASS** |
| 3 | Свайп (порог `SWIPE_THRESHOLD=70` из `swipeEngine`) → каталог | **PASS** (+ кнопка «В каталог») |
| 4 | Открытие сохранённой карточки → тот же официальный плейлист | **PASS** (с подсказкой externalId; без autoplay) |
| 5 | Ручной выбор/повтор песни в виджете | **PASS (возможности UI)** / autoplay-by-id **FAIL/NOT_SUPPORTED** |
| 6 | Мобильная ширина (~390px) + persist после reload | **PASS** (каталог 2 items после reload на 8794 и на `/dev/vk-widget-scenario`) |
| — | Full product PASS | **NOT_PASS** |

## Surfaces

1. **PoC host:** `http://127.0.0.1:8794/` (`poc/vk-swipe-scenario/`)  
2. **DEV Swipe route (только `import.meta.env.DEV`):** `http://127.0.0.1:5173/dev/vk-widget-scenario`  
   - `src/dev/vkWidgetScenario/*`  
   - маршрут в `App.tsx` за флагом DEV  

Каталог экспериментальный: `localStorage` ключ `swipe-music.dev.vk-music-04.catalog.v1`.  
**Не** писал в server `sys_swipes` / production library API (нужна auth-сессия и это смешало бы прод-данные).

## Limitations (зафиксировано)

1. Официальный виджет открывает **плейлист**, не одиночный трек; **нет** autoplay-by-`externalId`.  
2. Пользователь должен **вручную** нажать Play на нужной строке в iframe.  
3. Cross-origin iframe: parent не видит `<audio>` / Pause DOM; автоматизация не может честно заявить «слышен звук» без ручной/instrumented проверки внутри frame.  
4. Жесты на DEV-странице используют `swipeEngine` threshold + `@use-gesture`, но **не** полный `SwipeDeck`/Home pipeline (auth classification, queue).  
5. Production adapters / Sources / registry **не** переведены на VK.

## Evidence

- `artifacts/01-iframe-embedded-on-dev-host.png`  
- `artifacts/result.json`  
- DEV route screens / catalog after reload  

## What was not claimed

- Автостарт конкретной сохранённой песни  
- Закрытые API / чужие токены / фиктивный search/stream  
- Production merge readiness
