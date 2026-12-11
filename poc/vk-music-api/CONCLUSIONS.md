# VK-MUSIC-02 — чёткие выводы

Дата: 2026-12-11  
Ветка: `feature/vk-music-02-experimental`

## Что уточнено после ревью PoC

1. **`INCONCLUSIVE_NO_TOKEN` / отсутствие токена не доказывает**, что VK Music недоступна.
2. **Создавать VK ID Standalone «ради проверки» сейчас не требуется**: стандартный токен **не** даёт audio scope ([VK ID scopes](https://id.vk.ru/about/business/go/docs/ru/vkid/latest/vk-id/connection/work-with-user-info/scopes)).
3. **`VK_CLIENT_ID` в env не доказывает происхождение токена** — проверка убрана.
4. **HTTP Range к URL ≠ browser playback**. Node-probe максимум ставит `httpStreamReachable: HTTP_OK`; `browserPlayback` всегда `NOT_PROBED`, пока нет браузерного harness.
5. Референсы (vkpymusic / vk-music-bot-api) работают за счёт неофициальных клиентов/токенов — **обход auth в продукт не внедряем**.

---

## Матрица: DEV / разрешение VK / недоступно

| Возможность | Статус | Комментарий |
| --- | --- | --- |
| Разбор референсов (как они получают music) | **Можно на DEV** | Уже сделано в `REPORT.md` |
| Документировать официальный playlist widget | **Можно на DEV** | [Виджет «Плейлист»](https://dev.vk.ru/ru/widgets/playlist) |
| Встроить **конкретный** плейлист с hash из конструктора VK | **Можно на DEV** | Нужны `owner_id`, `playlist_id`, `hash` из UI конструктора; первые 5 треков на сайте |
| Deep link `vk.com/audio…` / `music/playlist/…` | **Можно на DEV** | Слушать вне Swipe (или вкладка VK), не in-app API |
| Парсинг ссылок → `externalId` / карточка трека | **Можно на DEV** | Без stream URL; replay = снова deep link / виджет |
| Поиск VK Music API (`audio.search`) своим Standalone/VK ID | **Недоступно без особого разрешения** | Публичный audio API отключён с 2016; VK ID без music scope |
| Библиотека / избранное / плейлисты пользователя через API | **Недоступно без особого разрешения** | То же |
| Стабильный stream URL в `<audio>` Swipe | **Недоступно без особого разрешения** + отдельно **browser CORS/play** | Даже при URL нужен браузерный тест |
| Полноценный сценарий search → play → swipe → replay как у Yandex | **Требует разрешения VK** (партнёрский music API/SDK) | Иначе только partial UX |
| Password grant / Kate / VK Android / vkhost Admin token | **Не используем** | ToS / неустойчиво / запрет обхода |
| Программный однотрековый embed с JS API как у video widget | **Не подтверждено / практически недоступно** | Официально задокументирован только playlist widget + hash из конструктора |

---

## Официальный веб-плеер — оставшиеся варианты

### A. Playlist widget (официально)

- `VK.Widgets.Playlist(element_id, owner_id, playlist_id, hash[, { width }])`
- `hash` **только** из конструктора виджета — не из публичного API
- На сайте: прослушивание **первых 5** треков; полный список — на vk.ru
- UI/брендинг VK — допустимо по продуктовому допущению
- **Не закрывает**: универсальный поиск, личная библиотека, произвольный трек без заранее известного hash

### B. Deep link / новая вкладка

- Открыть трек или плейлист во VK
- Стабильные id из URL: `{owner_id}_{audio_id}`
- **Не** in-Swipe playback control

### C. Партнёрский доступ (единственный путь к «как Yandex»)

- Запрос в VK (`devsupport@corp.vk.com` и актуальные партнёрские каналы)
- Нужны: search, library, playback (свой SDK или разрешённый stream)
- До ответа — не строить auth «под музыку» на VK ID

### D. Референсный путь (неофициальный)

- Описан в `REPORT.md` для понимания техники
- **Не** кандидат на внедрение в Swipe

---

## Что проверять на DEV дальше (без обхода)

1. **Widget smoke (опционально):** статическая HTML-страница в `poc/` с одним публичным плейлистом из конструктора → слышен ли звук в Chrome (это и есть browser playback widget-пути).
2. **Deep-link UX mock:** карточка «слушать во ВКонтакте» без API.
3. **Не** гонять Standalone token «для галочки» — ожидаемый исход известен (нет audio scope).
4. **Партнёрский запрос** — вне кода, продуктовое решение.

---

## Adapter / production

- Production и `VKMusicAdapter` **не меняем**, пока нет разрешённого канала данных.
- Experimental adapter в DEV — только после доказанного разрешённого search+playback (не HTTP Range).
