# Действия пользователя — VK-MUSIC-02

Нужен **только** токен **вашего** приложения. Пароль VK и чужие client_id не принимаем.

## Шаги

1. Откройте кабинет VK ID / создание приложений:  
   https://id.vk.ru/about/business  
   (или актуальный раздел Standalone / сайт в VK для разработчиков).

2. Создайте **своё** приложение (Standalone / сайт). Запомните **свой** `client_id`.

3. Получите **user access token** для этого `client_id` официальным OAuth/Implicit своего приложения.  
   - Не используйте Kate (`2685278`), VK Android (`2274003`), vkhost «VK Admin».  
   - Не вводите логин/пароль VK в Swipe Music и не кладите пароль в `.env`.

4. Создайте файл `poc/vk-music-api/.env` (файл в `.gitignore`):

```env
VK_ACCESS_TOKEN=сюда_ваш_токен
VK_CLIENT_ID=сюда_ваш_client_id
VK_API_VERSION=5.199
VK_POC_QUERY=test
```

5. В каталоге PoC:

```bash
node probe.mjs
node --test probe.test.mjs
```

6. Пришлите / закоммитьте обновлённый `artifacts/result.json` **без** полного токена (probe уже редактирует preview).

## Ожидаемые исходы

| `verdict.overall` | Значение |
| --- | --- |
| `PASS_SEARCH_AND_PLAY_PROBE` | Разрешённый токен реально даёт search + URL — можно обсуждать experimental adapter |
| `BLOCKED_AUDIO_API` | Токен живой (`users.get` ок), но `audio.search` отвергнут — это и есть доказательство блока на официальном приложении |
| `BLOCKED_FOREIGN_CLIENT` | В `.env` попал запрещённый client_id |
| `BLOCKED_NO_CREDENTIALS` | Токен не задан |

Любой исход кроме PASS — **не** имитируем интеграцию в UI.
