# VK-MUSIC-02 Verdict (corrected)

Date: 2026-12-11  
Branch: `feature/vk-music-02-experimental`

## Final status

| Item | Verdict |
| --- | --- |
| Reference analysis | **DONE** |
| Node probe without token | **`INCONCLUSIVE_NO_TOKEN`** — не доказательство недоступности Music |
| Standard VK ID / Standalone audio scope | **Отсутствует** (документация scopes) — приложение «ради проверки» **не требуем** |
| `VK_CLIENT_ID` as token-origin proof | **REMOVED** (ложное доказательство) |
| HTTP Range vs browser play | **Разделены**: Range → `httpStreamReachable`; browser → только `NOT_PROBED` / отдельный harness |
| Wire `VKMusicAdapter` | **NOT_DONE** |
| Full swipe → catalog → replay | **NOT_DONE** |
| Usable full VK Music in Swipe now? | **No** (нет разрешённого API) |
| Partial official widget / deep link on DEV? | **Да, технически** — см. `CONCLUSIONS.md` |

## Correct reading of previous `BLOCKED_NO_CREDENTIALS`

Статус означал только: «токен не подан в probe».  
Он **не** означал: «VK Music нельзя подключить никак».

## Evidence

- `CONCLUSIONS.md` — матрица DEV / permission / unavailable  
- `REPORT.md` — референсы + ограничения  
- `artifacts/result.json` — актуальный прогон (`INCONCLUSIVE_NO_TOKEN`)  
- Production не менялся  

## Next

Не создавать VK ID app для этой проверки.  
Опционально: widget smoke / deep-link UX на DEV; партнёрский запрос к VK для полного API.
