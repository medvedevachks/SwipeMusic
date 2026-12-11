# Действия — VK-MUSIC-02 (скорректировано)

## Сейчас **не** нужно

- Создавать VK ID / Standalone приложение «чтобы проверить audio» — стандартный токен **без** audio scope.
- Подставлять `VK_CLIENT_ID` как доказательство происхождения токена.
- Считать отсутствие `.env` доказательством, что Music недоступна.
- Внедрять Kate / vkhost / password grant.

## Опционально на DEV (разрешённые пути)

1. **Playlist widget smoke**  
   Взять публичный плейлист → конструктор виджета VK → вставить `owner_id` / `playlist_id` / `hash` в статическую HTML в `poc/` → проверить звук в браузере.

2. **Deep link**  
   Карточка трека со ссылкой `vk.com/audio…` без API.

3. **Партнёрский запрос в VK**  
   Если нужен полный search → play → swipe как у Yandex — отдельное продуктовое решение, не код-обход.

## Опциональный probe

Если позже появится токен с **реально выданным** music/audio access (партнёрка):

```env
VK_ACCESS_TOKEN=...
VK_API_VERSION=5.199
VK_POC_QUERY=test
```

```bash
node probe.mjs
```

Смотреть поля `search`, `httpStreamReachable`, `browserPlayback` (**не** смешивать HTTP и browser).
