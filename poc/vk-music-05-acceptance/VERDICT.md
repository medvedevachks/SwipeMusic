# VK-MUSIC-05 — финальная приёмка официального виджета

Date: 2026-12-11  
Branch: `feature/vk-music-05-final-acceptance`  
Page under test: `http://127.0.0.1:5173/dev/vk-widget-scenario` (только `import.meta.env.DEV`)

## Overall

**`PASS_PLAYBACK_ON_DEV_SWIPE`** — реальное воспроизведение **внутри iframe на DEV Swipe** подтверждено прогрессом времени в UI виджета и загрузкой `audio/mp4` с CDN VK.  
**Навигация по DEV-приложению — `FAIL_IFRAME_UNMOUNTED`**: при уходе с маршрута iframe размонтируется, воспроизведение не сохраняется.  
**Интеграция PoC-свайпов / `localStorage`-каталога в основную библиотеку — не делалась (`NOT_INTEGRATED`, как требовалось).**  
**Production / adapters / `sys_swipes` — не трогались.**

Полный product PASS (единый AudioPlayer, replay-by-id, persist сессии) — **не заявлен**.

| # | Check | Result |
| --- | --- | --- |
| 1 | Play внутри iframe на DEV Swipe (не отдельная страница VK) | **PASS** — iframe `widget_playlist.php`, `url=` referrer = `127.0.0.1:5173/dev/vk-widget-scenario` |
| 2 | Прогресс времени + звуковой поток | **PASS** — UI `0:06` → `0:09` на активном треке; сеть `audio/mp4` с `*.vkuser.net` (чанки до ~1 MB); `mail_audiostart` / `al_audio.php` |
| 3 | Сохранение воспроизведения при навигации по DEV-приложению | **FAIL_IFRAME_UNMOUNTED** — после перехода на `/` фрейма виджета нет |
| 4 | PoC свайпы / localStorage не в основной library | **PASS (not integrated)** — только `src/dev/vkWidgetScenario/*` + DEV-route в `App.tsx` |
| 5 | Autoplay конкретной сохранённой песни | **NOT_SUPPORTED** (без изменений к VK-MUSIC-03/04) |

## Evidence

| File | What |
| --- | --- |
| `artifacts/01-dev-swipe-before-play.png` | Виджет на DEV до клика |
| `artifacts/02-dev-swipe-after-click.png` | Pause + progress bar на треке внутри iframe на DEV |
| `artifacts/03-dev-swipe-progress-window.png` | Продолжение playback UI на DEV |
| `artifacts/04-after-header-play.png` | Elapsed **0:09**, Pause на «Все решено» |
| `artifacts/05-after-navigate-home.png` | После `/` — iframe нет |
| `artifacts/iframe-dom-probe.json` | Frame = `vk.com/widget_playlist.php` с DEV referrer |
| `artifacts/result.json` | Сырые samples + network |

### Ключевые факты из `result.json`

- Samples `t2_header` / `t3_header` (body text виджета на DEV): elapsed **`0:06` → `0:09`**.
- Network на той же странице: `content-type: audio/mp4` с `ok1-17.vkuser.net` (размеры 1311 / 108335 / **1072046** байт).
- `<audio>` в DOM iframe **не** обнаружен (плеер VK, вероятно, вне простого `<audio>` / через свой runtime) — критерий звука закрыт **медиапотоком + прогрессом UI**, не акустическим микрофоном хоста.

## Limitations (финальные)

1. Playback живёт **только** в официальном iframe VK, не в `AudioPlayer` / Session Engine Swipe.  
2. Уход с DEV-маршрута **убивает** плеер (размонтирование React-дерева). Persist между экранами приложения **нет**.  
3. Нет официального autoplay / seek по `externalId`.  
4. Экспериментальные карточки и `localStorage` каталог — **DEV PoC**, не library / не production sync.  
5. Preview плейлиста на сайте — первые ~5 треков (ограничение VK).  
6. PoC дальше **не расширять** без нового решения.

## Decision

Официальный playlist widget **пригоден как встраиваемый плеер на DEV** с ручным Play.  
Он **не** закрывает целевой путь Swipe (swipe → catalog → свой движок → offline).  
Дальнейшая продуктовая интеграция — отдельное решение; текущий PoC заморожен.
