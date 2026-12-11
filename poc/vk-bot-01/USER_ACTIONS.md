# VK-BOT-01 — действия оператора

1. Получить **разрешённый** токен с audio access (партнёрка VK / официально выданный доступ).  
   **Не** использовать vkhost Admin, password grant, Kate/VK Android client.
2. Записать в `poc/vk-bot-01/.env`:
   ```
   VK_ACCESS_TOKEN=...
   ```
3. `node probe.mjs` → обновить `artifacts/result.json`.  
4. `node server.mjs` → проверить поиск, Play, «Библиотека» в браузере.  
5. Не коммитить `.env` и подписанные URL.
