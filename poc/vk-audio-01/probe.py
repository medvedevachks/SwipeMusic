#!/usr/bin/env python3
"""
VK-AUDIO-01 — probe of python273/vk_api VkAudio.get_iter / get_albums_iter mechanics.

Does NOT:
  - collect passwords/cookies via Swipe Music UI
  - use foreign OAuth client_ids / Kate password grant in this PoC
  - download audio files
  - write signed stream URLs into artifacts

Optional owner-supplied cookie only from local poc/vk-audio-01/.env (VK_REMIXSID).
"""

from __future__ import annotations

import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import requests

ROOT = Path(__file__).resolve().parent
ARTIFACTS = ROOT / "artifacts"
ENV_PATH = ROOT / ".env"

TRACKS_PER_USER_PAGE = 2000
ALBUMS_PER_USER_PAGE = 100
RE_ALBUM_ID = re.compile(r"act=audio_playlist(-?\d+)_(\d+)")
RE_ACCESS_HASH = re.compile(r"access_hash=(\w+)")


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def redact_cookie(value: str | None) -> str | None:
    if not value:
        return None
    if len(value) < 12:
        return "[redacted]"
    return f"{value[:4]}…{value[-4:]} (len={len(value)})"


def safe_host(url: str | None) -> str | None:
    if not url:
        return None
    try:
        return urlparse(url).hostname
    except Exception:
        return None


def summarize_track_from_list_row(row: list[Any]) -> dict[str, Any] | None:
    """Metadata from load_section list item WITHOUT reload_audio (no stream resolve)."""
    if not isinstance(row, list) or len(row) < 5:
        return None
    # Common layout in vk audio list rows: [id, owner_id, url?, title, artist, duration, ...]
    track_id = row[0]
    owner_id = row[1]
    maybe_url = row[2] if isinstance(row[2], str) else ""
    title = row[3] if isinstance(row[3], str) else None
    artist = row[4] if isinstance(row[4], str) else None
    duration = row[5] if len(row) > 5 and isinstance(row[5], (int, float)) else None
    covers_raw = row[14] if len(row) > 14 else ""
    has_cover = bool(covers_raw)
    return {
        "id": track_id,
        "owner_id": owner_id,
        "externalId": f"{owner_id}_{track_id}" if owner_id is not None and track_id is not None else None,
        "title": re.sub(r"<[^>]+>", "", title).strip() if title else None,
        "artist": re.sub(r"<[^>]+>", "", artist).strip() if artist else None,
        "duration": duration,
        "hasCoverHint": has_cover,
        "hasUrlField": bool(maybe_url) and "audio_api_unavailable" not in maybe_url,
        "urlHost": safe_host(maybe_url) if maybe_url.startswith("http") else None,
        # intentionally no url string
    }


def scrap_albums_html(html: str) -> list[dict[str, Any]]:
    try:
        from bs4 import BeautifulSoup
    except ImportError:
        return []
    soup = BeautifulSoup(html, "html.parser")
    albums: list[dict[str, Any]] = []
    for album in soup.find_all("div", {"class": "audioPlaylistsPage__item"}):
        link_el = album.select_one(".audioPlaylistsPage__itemLink")
        title_el = album.select_one(".audioPlaylistsPage__title")
        artist_el = album.select_one(".audioPlaylistsPage__author")
        if not link_el or not link_el.get("href"):
            continue
        href = link_el["href"]
        m = RE_ALBUM_ID.search(href)
        if not m:
            continue
        owner_id, album_id = (int(m.group(1)), int(m.group(2)))
        ah = RE_ACCESS_HASH.search(href)
        albums.append(
            {
                "id": album_id,
                "owner_id": owner_id,
                "title": title_el.text.strip() if title_el else None,
                "artist": artist_el.text.strip() if artist_el else None,
                "access_hash_present": bool(ah),
            }
        )
    return albums


def make_session(remixsid: str | None) -> requests.Session:
    s = requests.Session()
    s.headers.update(
        {
            "User-Agent": "SwipeMusic-VK-AUDIO-01/1.0 (+local-probe; not-official-vk-client)",
            "Accept": "application/json, text/javascript, */*; q=0.01",
        }
    )
    # Same default cookies VkAudio sets (harmless, not auth)
    s.cookies.set("remixaudio_show_alert_today", "0", domain=".vk.ru", path="/")
    s.cookies.set("remixmdevice", "1920/1080/2/!!-!!!!", domain=".vk.ru", path="/")
    if remixsid:
        s.cookies.set("remixsid", remixsid, domain=".vk.ru", path="/")
        s.cookies.set("remixsid", remixsid, domain=".vk.com", path="/")
    return s


def probe_load_section(
    session: requests.Session,
    owner_id: int,
    offset: int = 0,
) -> dict[str, Any]:
    """Mirror VkAudio.get_iter first HTTP call (act=load_section)."""
    try:
        resp = session.post(
            "https://m.vk.ru/audio",
            data={
                "act": "load_section",
                "owner_id": str(owner_id),
                "playlist_id": "-1",
                "offset": str(offset),
                "type": "playlist",
                "access_hash": "",
                "is_loading_all": "1",
            },
            headers={"X-Requested-With": "XMLHttpRequest"},
            allow_redirects=False,
            timeout=30,
        )
    except requests.RequestException as exc:
        return {"ok": False, "transport_error": str(exc)}

    out: dict[str, Any] = {
        "httpStatus": resp.status_code,
        "redirectLocationHost": safe_host(resp.headers.get("Location")),
        "contentType": resp.headers.get("Content-Type"),
        "bodyLen": len(resp.content),
    }
    if resp.status_code in (301, 302, 303, 307, 308):
        out["ok"] = False
        out["error"] = "REDIRECT"
        return out
    try:
        data = resp.json()
    except Exception:
        out["ok"] = False
        out["error"] = "NOT_JSON"
        out["bodyPreview"] = resp.text[:240]
        return out

    out["jsonKeys"] = list(data.keys()) if isinstance(data, dict) else type(data).__name__
    payload = None
    if isinstance(data, dict):
        payload = data.get("data")
    if not payload or not isinstance(payload, list) or not payload[0]:
        out["ok"] = False
        out["error"] = "EMPTY_OR_DENIED_DATA"
        if isinstance(data, dict):
            if "error" in data:
                out["vkError"] = data.get("error")
            loc = data.get("location")
            if isinstance(loc, str) and loc:
                out["jsonLocationHost"] = safe_host(loc)
                out["jsonLocationPath"] = urlparse(loc).path
            # type=4 + location login is the observed unauth mobile response shape
            if "type" in data:
                out["jsonType"] = data.get("type")
        return out

    section = payload[0]
    rows = section.get("list") if isinstance(section, dict) else None
    has_more = bool(section.get("hasMore")) if isinstance(section, dict) else False
    tracks_meta = []
    if isinstance(rows, list):
        for row in rows[:10]:
            meta = summarize_track_from_list_row(row)
            if meta:
                tracks_meta.append(meta)
    out["ok"] = True
    out["listCount"] = len(rows) if isinstance(rows, list) else 0
    out["hasMore"] = has_more
    out["tracksSample"] = tracks_meta
    out["metadataOnlyPossible"] = any(
        t.get("title") and t.get("artist") for t in tracks_meta
    )
    return out


def probe_albums(session: requests.Session, owner_id: int, offset: int = 0) -> dict[str, Any]:
    """Mirror VkAudio.get_albums_iter HTTP call."""
    try:
        resp = session.get(
            f"https://m.vk.ru/audio?act=audio_playlists{owner_id}",
            params={"offset": offset},
            allow_redirects=False,
            timeout=30,
        )
    except requests.RequestException as exc:
        return {"ok": False, "transport_error": str(exc)}

    out: dict[str, Any] = {
        "httpStatus": resp.status_code,
        "redirectLocationHost": safe_host(resp.headers.get("Location")),
        "bodyLen": len(resp.content),
    }
    if resp.status_code in (301, 302, 303, 307, 308):
        out["ok"] = False
        out["error"] = "REDIRECT"
        return out
    if not resp.text:
        out["ok"] = False
        out["error"] = "EMPTY_BODY"
        return out

    albums = scrap_albums_html(resp.text)
    looks_like_login = any(
        x in resp.text.lower()
        for x in (
            "login",
            "auth",
            "войдите",
            "sign in",
            "m.vk.ru/login",
            "vk_appauth_no",
        )
    )
    out["albumsParsed"] = len(albums)
    out["albumsSample"] = albums[:5]
    out["htmlHasPlaylistClass"] = "audioPlaylistsPage__item" in resp.text
    out["looksLikeLogin"] = looks_like_login
    if albums:
        out["ok"] = True
    else:
        out["ok"] = False
        out["error"] = "NO_ALBUMS_PARSED" + ("_LOGIN_HTML" if looks_like_login else "_HTML_CHANGED_OR_EMPTY")
    return out


def probe_pagination(session: requests.Session, owner_id: int, max_pages: int) -> dict[str, Any]:
    pages = []
    offset = 0
    for page in range(max_pages):
        part = probe_load_section(session, owner_id, offset=offset)
        pages.append({"offset": offset, **{k: part[k] for k in part if k != "tracksSample"}, "sampleSize": len(part.get("tracksSample") or [])})
        if not part.get("ok"):
            break
        if not part.get("hasMore"):
            pages[-1]["stopped"] = "NO_HAS_MORE"
            break
        offset += TRACKS_PER_USER_PAGE
        pages[-1]["stopped"] = "CONTINUE"
    else:
        if pages:
            pages[-1]["stopped"] = "MAX_PAGES"
    return {
        "pagesTried": len(pages),
        "pages": pages,
        "paginationObserved": any(p.get("hasMore") for p in pages)
        or (len(pages) > 1 and pages[0].get("ok")),
    }


def try_vkaudio_import_smoke() -> dict[str, Any]:
    """Import library and document constructor requirements — no password auth."""
    try:
        import vk_api
        from vk_api.audio import VkAudio
    except Exception as exc:
        return {"importOk": False, "error": str(exc)}

    info: dict[str, Any] = {
        "importOk": True,
        "vk_api_version": getattr(vk_api, "__version__", None),
        "has_get_iter": hasattr(VkAudio, "get_iter"),
        "has_get_albums_iter": hasattr(VkAudio, "get_albums_iter"),
        "constructorRequiresUsersGet": True,
        "note": (
            "VkAudio.__init__ calls vk.method('users.get') then scrapes m.vk.ru; "
            "vk_api.auth() normally obtains remixsid via login/password (not used here)."
        ),
    }
    # Attempt VkAudio without auth — expect failure
    try:
        session = vk_api.VkApi()
        VkAudio(session)
        info["constructWithoutAuth"] = "UNEXPECTED_OK"
    except Exception as exc:
        info["constructWithoutAuth"] = type(exc).__name__
        info["constructWithoutAuthMessage"] = str(exc)[:240]
    return info


def main() -> int:
    load_dotenv(ENV_PATH)
    remixsid = (os.environ.get("VK_REMIXSID") or "").strip() or None
    owner_env = (os.environ.get("VK_AUDIO_OWNER_ID") or "").strip()
    owner_id = int(owner_env) if owner_env.lstrip("-").isdigit() else 1
    max_pages = max(1, int(os.environ.get("VK_AUDIO_MAX_PAGES") or "2"))

    result: dict[str, Any] = {
        "task": "VK-AUDIO-01",
        "startedAt": datetime.now(timezone.utc).isoformat(),
        "reference": "https://github.com/python273/vk_api/blob/master/vk_api/audio.py",
        "authAnalysis": {
            "mechanism": (
                "VkAudio is NOT official audio.* API. It scrapes https://m.vk.ru/audio "
                "(load_section / reload_audio) and playlist HTML using the VkApi HTTP "
                "session cookies (remixsid), usually obtained via vk_api.VkApi(login, password).auth()."
            ),
            "passwordInSwipe": "FORBIDDEN_BY_TASK",
            "foreignOauthClients": "NOT_USED",
            "safeForProductPersonalImport": (
                "NO — requires account session cookies or password login outside official "
                "partner API; fragile HTML/XHR contract; ToS/risk for shipping in Swipe."
            ),
            "saferOwnerOperatedPath": (
                "Owner-run local script with owner-supplied remixsid in local .env only; "
                "metadata-only import possible if load_section list contains title/artist "
                "without calling reload_audio / downloading files."
            ),
        },
        "credentials": {
            "hasRemixsid": bool(remixsid),
            "remixsidPreview": redact_cookie(remixsid),
            "ownerIdUsed": owner_id,
        },
        "librarySmoke": try_vkaudio_import_smoke(),
        "scenarios": {},
        "overall": "INCONCLUSIVE",
    }

    # --- Scenario: without authenticated session ---
    anon = make_session(None)
    # warm like VkAudio
    try:
        anon.get("https://m.vk.ru/", timeout=20, allow_redirects=True)
    except requests.RequestException as exc:
        result["scenarios"]["warmupAnon"] = {"ok": False, "error": str(exc)}

    anon_section = probe_load_section(anon, owner_id=owner_id, offset=0)
    anon_albums = probe_albums(anon, owner_id=owner_id, offset=0)
    result["scenarios"]["withoutSession"] = {
        "get_iter_equivalent": anon_section,
        "get_albums_iter_equivalent": anon_albums,
        "status": (
            "FAIL_NO_ACCESS"
            if not anon_section.get("ok") and not anon_albums.get("albumsParsed")
            else "UNEXPECTED_PARTIAL"
        ),
    }

    # --- Scenario: with owner remixsid (optional) ---
    if remixsid:
        auth = make_session(remixsid)
        try:
            auth.get("https://m.vk.ru/", timeout=20, allow_redirects=True)
        except requests.RequestException as exc:
            result["scenarios"]["warmupAuth"] = {"ok": False, "error": str(exc)}

        # Resolve owner: try users page cookie identity is unknown; use env or self via vk
        resolved_owner = owner_id
        if not owner_env:
            # try to read id from m.vk.ru settings or audio page redirect — best-effort
            try:
                me = auth.get("https://m.vk.ru/audio", timeout=20, allow_redirects=True)
                m = re.search(r"audio_playlists(-?\d+)", me.text or "")
                if not m:
                    m = re.search(r'"id":\s*(-?\d+)', me.text or "")
                if m:
                    resolved_owner = int(m.group(1))
            except requests.RequestException:
                pass

        result["credentials"]["resolvedOwnerId"] = resolved_owner
        section0 = probe_load_section(auth, owner_id=resolved_owner, offset=0)
        albums0 = probe_albums(auth, owner_id=resolved_owner, offset=0)
        paging = probe_pagination(auth, owner_id=resolved_owner, max_pages=max_pages)

        fav_status = "FAIL"
        if section0.get("ok") and section0.get("listCount", 0) > 0:
            fav_status = "PASS"
        elif section0.get("ok") and section0.get("listCount", 0) == 0:
            fav_status = "PASS_EMPTY_LIBRARY"
        elif section0.get("error"):
            fav_status = f"FAIL_{section0.get('error')}"

        albums_status = "FAIL"
        if albums0.get("albumsParsed", 0) > 0:
            albums_status = "PASS"
        elif albums0.get("ok") and albums0.get("albumsParsed", 0) == 0:
            albums_status = "PASS_EMPTY_OR_HTML_CHANGED"
        elif albums0.get("error"):
            albums_status = f"FAIL_{albums0.get('error')}"

        meta_only = bool(section0.get("metadataOnlyPossible"))
        result["scenarios"]["withOwnerRemixsid"] = {
            "favorites_get_iter": {
                "status": fav_status,
                "load_section": {
                    k: section0[k]
                    for k in section0
                    if k != "tracksSample"
                },
                "tracksSample": section0.get("tracksSample"),
                "pagination": paging,
            },
            "get_albums_iter": {
                "status": albums_status,
                "probe": albums0,
            },
            "metadataOnlyWithoutDownload": {
                "status": "PASS" if meta_only else "FAIL_OR_UNAVAILABLE",
                "note": (
                    "Titles/artists taken from load_section list rows; "
                    "reload_audio / file download NOT called."
                ),
            },
        }
    else:
        result["scenarios"]["withOwnerRemixsid"] = {
            "status": "INCONCLUSIVE_NO_REMIXSID",
            "note": (
                "Owner did not place VK_REMIXSID in poc/vk-audio-01/.env. "
                "Authenticated favorites/pagination not executed (by policy)."
            ),
            "metadataOnlyWithoutDownload": {
                "status": "INCONCLUSIVE_NO_REMIXSID",
                "codePathReady": True,
                "note": "Code path extracts title/artist from list rows without reload_audio.",
            },
        }

    # Overall
    no_sess = result["scenarios"]["withoutSession"]["status"]
    with_sess = result["scenarios"]["withOwnerRemixsid"]
    if with_sess.get("status") == "INCONCLUSIVE_NO_REMIXSID":
        result["overall"] = "PARTIAL_UNAUTH_DOCUMENTED"
        result["reason"] = (
            f"withoutSession={no_sess}; authenticated scenarios INCONCLUSIVE_NO_REMIXSID; "
            "auth model documented as unsafe for in-app Swipe password/cookie capture."
        )
    else:
        fav = with_sess["favorites_get_iter"]["status"]
        alb = with_sess["get_albums_iter"]["status"]
        meta = with_sess["metadataOnlyWithoutDownload"]["status"]
        if fav.startswith("PASS") and (alb.startswith("PASS") or alb == "PASS_EMPTY_OR_HTML_CHANGED"):
            result["overall"] = "PASS_LOCAL_OWNER_SESSION"
        elif fav.startswith("FAIL") and alb.startswith("FAIL"):
            result["overall"] = "FAIL_SESSION_OR_CONTRACT"
        else:
            result["overall"] = "PARTIAL"
        result["reason"] = f"withoutSession={no_sess}; favorites={fav}; albums={alb}; metadataOnly={meta}"

    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    out_path = ARTIFACTS / "result.json"
    out_path.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"overall": result["overall"], "reason": result.get("reason"), "scenarios": {
        "withoutSession": result["scenarios"]["withoutSession"]["status"],
        "withOwnerRemixsid": with_sess.get("status")
        or {
            "favorites": with_sess.get("favorites_get_iter", {}).get("status"),
            "albums": with_sess.get("get_albums_iter", {}).get("status"),
            "metadataOnly": with_sess.get("metadataOnlyWithoutDownload", {}).get("status"),
        },
        "librarySmoke": result["librarySmoke"],
    }}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
