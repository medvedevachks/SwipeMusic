# VK-BOT-01 Verdict

Date: 2026-12-11  
Branch: `feature/vk-bot-01-backend-experiment`

## Overall

**`INCONCLUSIVE_NO_TOKEN`**

Разрешённый `VK_ACCESS_TOKEN` в локальном `.env` **не задан**.  
Три целевых сценария **не** получили PASS/FAIL по music-данным — только инфраструктура PoC + реальный отказ API без токена (`15`).

Путь референса (vkhost + `VKAndroidApp`) **отклонён** и не тестировался как продуктовый кандидат.

| Scenario | Result |
| --- | --- |
| Search (title/artist/cover) | **INCONCLUSIVE_NO_TOKEN** |
| Get-by-id → browser play | **INCONCLUSIVE_NO_TOKEN** (`browserPlayback=NOT_PROBED`) |
| Favorites + playlists | **INCONCLUSIVE_NO_TOKEN** |
| Unauthenticated `audio.search` | **Observed** `error_code=15` token required |
| Full VK adapter readiness | **NO** |

## Можно ли двигаться к полноценному VK-адаптеру?

**Нет — не сейчас.**

Нужно одно из:

1. **Партнёрский / явно разрешённый** audio access + свой токен в `.env` → повтор `node probe.mjs` и browser Play на `:8795`;  
2. Либо оставаться на официальном **playlist widget** (VK-MUSIC-03…05) без search/library API.

Пока нет доказательства, что **разрешённый** токен отдаёт `audio.search` / `getById`+stream / `audio.get`+playlists, адаптер в production/library **не** начинать.

## Что реально работает сейчас

- Node PoC server + DEV UI (поиск/Play/библиотека **готовы кодом**).  
- Фиксация реальных кодов ошибок без моков.  
- Политика: без паролей, без чужих client id, без спуфа официального приложения.

## Что не работает / не доказано

- Реальный поиск с метаданными и обложками.  
- Воспроизведение трека по ID в `<audio>`.  
- Чтение избранного и плейлистов аккаунта.
