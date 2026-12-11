# VK-AUDIO-01 Verdict

Date: 2026-12-11  
Branch: `feature/vk-audio-01-vkaudio-probe`  
Overall: **`PARTIAL_UNAUTH_DOCUMENTED`**

| # | Question | Verdict |
| --- | --- | --- |
| 1 | Auth safe for in-app personal import? | **FAIL / UNSAFE for Swipe** — password/`remixsid` scrape, not partner API |
| 2 | Favorites + pagination on current VK (authed) | **INCONCLUSIVE_NO_REMIXSID** |
| 3 | Without authenticated session | **FAIL_NO_ACCESS** — `load_section` → `login.vk.ru`; albums HTML without playlist items; `VkAudio()` → API **15** |
| 4 | Metadata-only without downloading audio | **INCONCLUSIVE** empirically / **YES in code path** (skip `reload_audio`) |

## Can we build a Swipe VK adapter on VkAudio?

**No.**

Use official partner API or already-accepted playlist widget path instead — not `m.vk.ru` scraping via `vk_api.audio`.
