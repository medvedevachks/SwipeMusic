# VK-AUDIO-01 — отчёт

Date: 2026-12-11  
Branch: `feature/vk-audio-01-vkaudio-probe`  
Референс: [python273/vk_api `audio.py`](https://github.com/python273/vk_api/blob/master/vk_api/audio.py)

## Scope

Проверка `VkAudio.get_iter()` и `get_albums_iter()`:

1. устройство авторизации и безопасность для личного импорта;  
2. избранное + пагинация на актуальном VK;  
3. поведение без авторизованной сессии;  
4. импорт только метаданных без скачивания аудио.

**Не делалось:** UI, сбор паролей/cookies через Swipe, чужие OAuth-клиенты, production, merge/deploy.

## 1. Авторизация (анализ кода)

| Факт | Деталь |
| --- | --- |
| Не официальный `audio.*` API | Скрейп `https://m.vk.ru/audio` (`act=load_section`, `reload_audio`) и HTML плейлистов |
| Сессия | Cookie `remixsid` в `VkApi.http` (обычно после `VkApi(login, password).auth()`) |
| Конструктор `VkAudio` | Сразу вызывает `vk.method('users.get')` → нужен API-токен/сессия |
| Пагинация `get_iter` | `offset += 2000` пока `hasMore` |
| Пагинация `get_albums_iter` | `GET ...?act=audio_playlists{owner_id}&offset=` шаг 100 |
| Stream URL | Отдельный `reload_audio` (+ опциональный decode m3u8) |

**Безопасно ли для личного импорта внутри Swipe Music?**  
**Нет для продукта.** Нужны пароль или cookies аккаунта вне партнёрского API; HTML/XHR контракт хрупкий; сбор паролей/cookies через приложение запрещён задачей и политикой.

Допустимый **локальный** вариант только у владельца: сам кладёт `VK_REMIXSID` в `poc/vk-audio-01/.env` и гоняет `probe.py` на своей машине — не через UI Swipe.

## 2–4. Прогон 2026-12-11 (этот ПК)

`VK_REMIXSID` **не** задан → аутентифицированные избранное/пагинация = **INCONCLUSIVE** (по политике, без сбора сессии).

| Проверка | Результат | Доказательство |
| --- | --- | --- |
| `VkAudio` import / наличие | **PASS** (smoke) | `vk_api==11.10.1`, есть `get_iter` / `get_albums_iter` |
| `VkAudio()` без auth | **FAIL** конкретно | `ApiError: [15] Access denied: token required` |
| `get_iter` без сессии (`load_section`) | **FAIL** | HTTP 200 JSON без `data[0]`; `location` → `login.vk.ru`, `type: 4` |
| `get_albums_iter` без сессии | **FAIL** | HTML ~131KB без `audioPlaylistsPage__item`, похоже на login/shell |
| Избранное + пагинация **с** сессией | **INCONCLUSIVE_NO_REMIXSID** | Owner cookie не предоставлен локально |
| Metadata-only без download | **INCONCLUSIVE_NO_REMIXSID** (путь в коде готов) | Парсинг title/artist из list rows **без** `reload_audio`; на живых данных не подтверждён |

Сырой артефакт: `artifacts/result.json`.

## Вывод для продукта

- Повторять путь `vk_api.audio` в Swipe **нельзя** как штатный импорт (пароль/cookie scraping).  
- Без сессии актуальный VK **не** отдаёт избранное/альбомы этим методом — зафиксированы конкретные ответы, не моки.  
- Metadata-only **архитектурно возможен** (не вызывать `reload_audio` / не качать файлы), но требует валидной owner-сессии вне приложения.  
- Полноценный адаптер на этом механизме — **NO**.
