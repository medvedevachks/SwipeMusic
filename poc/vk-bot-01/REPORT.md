# VK-BOT-01 — отчёт

Date: 2026-12-11  
Branch: `feature/vk-bot-01-backend-experiment`  
Репозиторий: `medvedevachks/SwipeMusic`  
Референс (изучен, **не портирован**): [TraftG/vk-music-bot-api](https://github.com/TraftG/vk-music-bot-api)

## Что сделано

1. Изучен референс и существующий `poc/vk-music-api/` (VK-MUSIC-02).  
2. Создана отдельная DEV-ветка.  
3. Поднят **Node.js** PoC (`node:http`) в стиле backend Swipe Music — **без** FastAPI/MongoDB.  
4. Три сценария прогнаны через `probe.mjs` + минимальный DEV UI на `:8795`.  
5. Референсный путь **vkhost Admin + `VKAndroidApp` UA** сознательно **не** используется (запрет на имитацию официального клиента / чужие OAuth).

## Сценарии

| # | Сценарий | Статус | Доказательство |
| --- | --- | --- | --- |
| 1 | Поиск VK → названия, исполнители, обложки | **INCONCLUSIVE_NO_TOKEN** | Нет `VK_ACCESS_TOKEN` в `poc/vk-bot-01/.env`. Без токена API: `error_code=15` «Access denied: token required» |
| 2 | Трек по ID → воспроизведение в браузере | **INCONCLUSIVE_NO_TOKEN** | Play UI есть (`/api/track/:id/stream` proxy), но без токена не вызывался. `browserPlayback=NOT_PROBED` |
| 3 | Избранное и плейлисты своего аккаунта | **INCONCLUSIVE_NO_TOKEN** | Эндпоинт `/api/library` готов; без токена не исполнялся |

Дополнительно (безопасно, без токена):

```json
"unauthenticatedAudioSearch": {
  "httpStatus": 200,
  "error": { "error_code": 15, "error_msg": "Access denied: token required" }
}
```

## Референс vs наша политика

| TraftG/vk-music-bot-api | VK-BOT-01 |
| --- | --- |
| FastAPI + MongoDB | Node `http` PoC |
| Токен «VK Admin» с [vkhost.github.io](https://vkhost.github.io/) | Только локальный разрешённый `VK_ACCESS_TOKEN` |
| UA `VKAndroidApp/…` | UA `SwipeMusic-VK-BOT-01/1.0` (без спуфа) |
| Скачивание MP3 | Нет скачивания; stream proxy только для DEV Play |
| Telegram Mini App | Не переносим |

## Артефакты

- `artifacts/result.json` — сырой прогон probe  
- `artifacts/01-dev-ui-no-token.png` — DEV UI без токена  
- `artifacts/02-dev-ui-search-no-token.png` — поиск → `NO_TOKEN`  
- `VERDICT.md` — итог и «можно ли к адаптеру»

## Безопасность

- `.env` / токены / подписанные audio URL **не** в Git.  
- В логах и `result.json` — только `tokenPreview`, `hasUrl`, `urlHost`, метаданные.  
- Production и основная library **не** менялись. Merge/deploy не делались.

## Как повторить (когда появится разрешённый токен)

```bash
cp poc/vk-bot-01/.env.example poc/vk-bot-01/.env
# вписать VK_ACCESS_TOKEN с реальным audio access (не vkhost/Android)
cd poc/vk-bot-01
node probe.mjs
node server.mjs
# http://127.0.0.1:8795/
```
