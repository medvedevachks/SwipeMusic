# VK-MUSIC-02 — отчёт (скорректированный)

Дата: 2026-12-11  
Ветка: `feature/vk-music-02-experimental`

См. также: **`CONCLUSIONS.md`** (матрица выводов), **`VERDICT.md`**.

## 1. Референсы

### [issamansur/vkpymusic](https://github.com/issamansur/vkpymusic)

| Механизм | Как сделано |
| --- | --- |
| Auth | `TokenReceiver(login, password)` + client `2274003` / `2685278` |
| Поиск / библиотека / плейлисты | `audio.*` через полученный токен |
| Стрим | `song.url`; есть скачивание (у нас запрещено) |

Community: music scope связан с этими клиентами, не с произвольным Standalone.

### [TraftG/vk-music-bot-api](https://github.com/TraftG/vk-music-bot-api)

| Механизм | Как сделано |
| --- | --- |
| Auth | Токен «VK Admin» (vkhost) + UA `VKAndroidApp/…` |
| Поиск | `audio.search` |
| Download | через vkpymusic |

**Вывод для продукта:** техника референсов ≠ разрешённый путь Swipe. Обход auth не внедряем.

## 2. Официальные факты

- Публичный audio API для third-party отключён с 16.12.2016 — [Roadmap](https://dev.vk.ru/ru/reference/roadmap).
- VK ID scopes: `vkid.personal_info` / `email` / `phone` — [scopes](https://id.vk.ru/about/business/go/docs/ru/vkid/latest/vk-id/connection/work-with-user-info/scopes).
- Официальный music embed: [виджет плейлиста](https://dev.vk.ru/ru/widgets/playlist) (`hash` из конструктора; ~5 треков на сайте).

## 3. Политика PoC (после коррекции)

- Нет требования создать VK ID app для этой фазы.
- Нет проверки `VK_CLIENT_ID` как «доказательства» токена.
- `INCONCLUSIVE_NO_TOKEN` ≠ Music недоступна.
- `httpStreamReachable` ≠ `browserPlayback`.
- Без скачивания файлов, без password grant в коде.

## 4. Аудиоссылки (когда появятся легально)

- Короткие TTL (`ex=` / expire) → не кэшировать файл; хранить `owner_id`+`id`, обновлять URL.
- HTTP OK с Node **не** доказывает play в `<audio>` (CORS, MSE, cookies).

## 5. Сессия на пользователя (если будет партнёрский API)

Как в Yandex-паттерне: encrypted per-user session на сервере, без пароля VK в клиенте, stream URL не персистить в каталоге. Детали — без реализации до разрешения VK.

## 6. Production

Не изменялся. `VKMusicAdapter` — заглушка.
