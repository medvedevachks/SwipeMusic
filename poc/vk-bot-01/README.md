# VK-BOT-01 — backend experiment (Node)

Минимальный DEV PoC подключения VK Music API через **Node.js** (как backend Swipe), без FastAPI/MongoDB и без спуфа официального клиента VK.

См. **[REPORT.md](./REPORT.md)** и **[VERDICT.md](./VERDICT.md)**.

```bash
cp .env.example .env   # только разрешённый VK_ACCESS_TOKEN
npm run probe
npm run serve          # http://127.0.0.1:8795/
```

Референс [TraftG/vk-music-bot-api](https://github.com/TraftG/vk-music-bot-api) изучен; его vkhost/`VKAndroidApp` путь **не** переносится.
