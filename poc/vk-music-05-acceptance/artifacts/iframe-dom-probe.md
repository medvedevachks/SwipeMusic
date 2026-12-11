# iframe DOM probe (VK-MUSIC-05)

Captured from `contentFrame` of the widget on `http://127.0.0.1:5173/dev/vk-widget-scenario`.

- title: ВКонтакте | Playlist Widget
- url host: `vk.com/widget_playlist.php`
- DEV referrer in src: `url=http://127.0.0.1:5173/dev/vk-widget-scenario`
- `document.querySelectorAll('audio')`: empty (0)
- snippet classes include: `wplaylist`, `audio_pl_snippet2`, `audio_pl_snippet__button_play`
- UI later showed elapsed `0:06` → `0:09` on track «Все решено» while `audio/mp4` loaded from `*.vkuser.net`
