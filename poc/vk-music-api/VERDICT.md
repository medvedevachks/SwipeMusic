# VK-MUSIC-02 Verdict

Date: 2026-12-11  
Branch: `feature/vk-music-02-experimental`

## Final status

| Item | Verdict |
| --- | --- |
| Reference analysis (vkpymusic / vk-music-bot-api) | **DONE** |
| Allowed-credentials search (`audio.search`) | **BLOCKED_NO_CREDENTIALS** (нет своего `VK_ACCESS_TOKEN` в среде) |
| Metadata | **NOT_RUN** (нужен токен) |
| Browser stream probe | **NOT_RUN** (нужен токен) |
| Wire `VKMusicAdapter` into DEV Swipe | **NOT_DONE** (нет доказательства разрешённого music access) |
| Full swipe → catalog → replay | **NOT_DONE** |
| Usable in Swipe Music now? | **No** |

## Why not fake PASS

Референсы получают music только через:

1. Password grant + **чужой** `client_id` `2274003` / `2685278` (vkpymusic), или  
2. Токен «VK Admin» с vkhost + UA Android (vk-music-bot-api).

Задание явно запрещает чужие `client_id` и передачу паролей VK в Swipe.  
Официальный VK ID **не** выдаёт music scope.  
Поэтому без **вашего** user token своего приложения нельзя честно поставить `PASS_SEARCH_AND_PLAY_PROBE`.

## Evidence in repo

- `REPORT.md` — разбор референсов, ограничения, сессии, риски.
- `forbiddenClients.mjs` — отказ Kate/VK Android.
- `artifacts/result.json` — фактический прогон probe (см. `overall`).
- `npm test` в этой папке — denylist / no embedded secrets.

## Adapter decision

`src/sources/adapters/vk-music` **не** расширялся под «успешную» интеграцию.  
Подключение к DEV Swipe Music — только после `overall: PASS_SEARCH_AND_PLAY_PROBE` на своём токене.

## Next (user)

См. `USER_ACTIONS.md`. После заполнения `.env` снова: `node probe.mjs`.
