# VK-MUSIC-03 Verdict — официальный плеер VK

Date: 2026-12-11  
Branch: `feature/vk-music-03-official-player`

## Overall

**`PARTIAL_OFFICIAL_WIDGET_OK`** — официальный виджет плейлиста реально встраивается и запускает воспроизведение (UI + audioplayer/network).  
**Полноценная интеграция Swipe Music (карточки / свайпы / каталог → свой AudioPlayer) — `NOT_PASS`.**

| Check | Result |
| --- | --- |
| Конструктор найден | **PASS** — [dev.vk.ru/ru/widgets/playlist](https://dev.vk.ru/ru/widgets/playlist) |
| Реальный embed публичного плейлиста | **PASS** — `VK.Widgets.Playlist(..., -147845620, 5, 'c09c1c34cdf7190efb')` |
| Рендер на DEV-странице | **PASS** — `http://127.0.0.1:8793/` → iframe `widget_playlist.php` |
| Выбор конкретного трека в виджете | **PASS** — per-row Play; Pause на активном треке |
| Стабильный ID трека | **PASS (наблюдаемый)** — `-2001846219_157846219` в DOM/`href` |
| Повторно открыть **этот** трек через официальный widget API | **NOT_SUPPORTED** |
| Full Swipe integration PASS | **NOT_PASS** |

## Evidence

- `artifacts/01-official-constructor.png` — конструктор на docs  
- `artifacts/02-embed-on-dev-page.png` — виджет на локальной DEV-странице  
- `artifacts/03-widget-play-pause-ui.png` — Pause на конкретном треке  
- `artifacts/result.json` — ids, network (`al_audio.php`, `mail_audiostart`, audioplayer chunks)

Документация VK: на сайте слушаются **первые 5** треков; полный список — на vk.ru.

## Track ID / catalog

Можно **сохранить**:

1. Идентичность плейлиста: `owner_id` + `playlist_id` + `hash` (для повторного embed).  
2. Идентичность трека из UI: `externalId` = `{owner}_{audio_id}` и deep link `https://vk.ru/audio…`.

Нельзя официально:

- программно стартовать сохранённый трек внутри виджета (нет JS API seek/play-by-id в docs);  
- встроить один трек как отдельный music widget (есть playlist widget, не single-track player API как у video).

Повтор из каталога реалистично только как: снова показать виджет **того же плейлиста** (без гарантии старта с нужного трека) **или** deep link во VK.

## Совместимость со Swipe (карточки / свайпы)

| Аспект | Оценка |
| --- | --- |
| Замена `AudioPlayer` / `PlaybackResolver` | Нет — чужой iframe-плеер |
| Одна карточка = один трек | Плохо стыкуется: виджет = блок плейлиста + UI VK |
| Свайпы | Жесты Swipe конфликтуют с кликами внутри iframe |
| Каталог | Можно хранить metadata + deep link / playlist triple; playback path ≠ текущий pipeline |
| Поиск VK | Виджет не даёт search |

## Ограничения (зафиксировано)

1. Только официальный **playlist** widget + `hash` из конструктора.  
2. Preview **5 треков** на сайте.  
3. Playback внутри виджета VK, не в HTMLAudio Swipe.  
4. Нет официального API «сохранить трек → снова сыграть его в embed».  
5. Полный сценарий search → swipe → catalog → replay **не** закрыт.

## What was not done

- Нет чужих токенов / закрытых API / скачивания.  
- Основной код Swipe Music и production **не менялись**.  
- Не объявляем full integration PASS.
