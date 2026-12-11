# VK-MUSIC-02 — отчёт по референсам и PoC

Дата: 2026-12-11  
Ветка: `feature/vk-music-02-experimental`  
Статус интеграции в Swipe Music: **не подключена** (нет доказательства разрешённого music access).

## 1. Референсы — как устроен доступ

### [issamansur/vkpymusic](https://github.com/issamansur/vkpymusic)

| Механизм | Как сделано |
| --- | --- |
| Auth | `TokenReceiver(login, password)` → password grant к oauth.vk.com с **чужим** `Client` |
| Default client | `VkMobileClient` → `client_id=2274003` (VK Android) |
| Альтернатива | `KateMobileClient` → `client_id=2685278` (Kate Mobile) + client_secret в исходниках |
| Поиск | `Service.search_songs_by_text` → VK `audio.search` |
| Библиотека | `get_songs_by_userid` → `audio.get` |
| Плейлисты | `get_songs_by_playlist_id` / playlist helpers → audio playlist methods |
| Стрим | поле `song.url` из ответа API; есть `save_music` (скачивание — **у нас запрещено**) |
| UA | User-Agent мобильного клиента вместе с токеном |

Подтверждено issue-трекером библиотеки: «только эти клиенты … могут получать scope=music» ([issue #37](https://github.com/issamansur/vkpymusic/issues/37)).

### [TraftG/vk-music-bot-api](https://github.com/TraftG/vk-music-bot-api)

| Механизм | Как сделано |
| --- | --- |
| Auth | Токен «VK Admin» с [vkhost.github.io](https://vkhost.github.io/) в `.env` (`VK_TOKEN`) |
| UA | `VKAndroidApp/5.52-4543` (`.env.example`) |
| Поиск | Прямой `GET audio.search` + тот же UA |
| Download | Через `vkpymusic.Service.get_songs_by_id` → MP3 (у нас запрещено) |
| Зависимость | Обёртка над тем же неофициальным music-доступом |

Оба референса **не** используют публичный VK ID music scope (его нет). Они зависят от токена, выданного как будто официальным/сторонним мобильным клиентом.

## 2. Политика этого PoC

Разрешено:

- User access token **своего** приложения (VK ID Standalone / свой `VK_CLIENT_ID`).
- Вызовы `users.get`, `audio.search`, `audio.get` для доказательства.
- HTTP Range/HEAD-проверка stream URL **без** сохранения файла.

Запрещено:

- `client_id` 2685278 / 2274003 и любые другие чужие клиенты.
- Логин/пароль VK в Swipe / PoC.
- Скачивание и запись аудио на диск.
- Моки, фиктивный PASS, обход denylist.

## 3. Официальные ограничения VK (подтверждено)

- Публичный `audio.*` для сторонних приложений отключён с 16.12.2016: [Roadmap](https://dev.vk.ru/ru/reference/roadmap).
- VK ID scopes: только `vkid.personal_info` / `email` / `phone` — [scopes](https://id.vk.ru/about/business/go/docs/ru/vkid/latest/vk-id/connection/work-with-user-info/scopes).
- С 07.09.2026 — ужесточение: только документированные методы.

Следствие: успешный VK ID login **не** равен доступу к музыке.

## 4. Аудиоссылки (из референсов + типичное поведение VK)

| Свойство | Оценка |
| --- | --- |
| Формат | HTTPS URL в поле `url` объекта audio (часто mp3 или m3u8) |
| Срок жизни | Короткий; в URL часто есть `ex=` / expire-параметры → нужен повторный `audio.getById` / search |
| Хранение | **Нельзя** кэшировать файл; допустимо кэшировать `owner_id`+`id` и обновлять URL |
| CORS | Даже при живом URL браузерный `<audio crossorigin>` может упереться в CORS CDN — проверяется только после PASS search |

## 5. Сессия на пользователя (если когда-нибудь появится разрешённый доступ)

Рекомендуемая модель (по аналогии с Yandex provider session, без реализации сейчас):

1. У каждого пользователя Swipe — своя encrypted provider-session (`access_token`, опционально refresh, `oauthClientId`, `user_id` VK).
2. Токены только на сервере (AES-GCM + `PROVIDER_SESSION_KEY`), не в `localStorage`.
3. Refresh / reauth без передачи пароля VK в Swipe (только OAuth своего приложения или партнёрский SDK).
4. Stream URL не персистить в БД каталога — только `externalId = "{owner_id}_{audio_id}"`; URL резолвить при play.
5. Никогда не принимать/хранить Kate/VK Android client secrets в продукте.

## 6. Риски неофициальных методов

- Нарушение ToS VK; блокировка пользователя/приложения.
- Ломается при ротации клиентов (Kate/Android).
- Политика 2026 режет недокументированные методы.
- Юридический риск распространения стримов / скачивания.
- Для продукта Swipe — **неприемлемо** как постоянная архитектура.

## 7. Что сделано в репозитории

- `poc/vk-music-api/probe.mjs` — реальный probe против `api.vk.com`.
- `forbiddenClients.mjs` — denylist чужих client_id.
- `probe.test.mjs` — регрессия denylist / отсутствие секретов.
- Артефакт `artifacts/result.json` после прогона.
- Production / другие источники **не менялись**; `VKMusicAdapter` остаётся заглушкой.
