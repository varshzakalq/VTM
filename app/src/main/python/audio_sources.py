"""Multi-source audio fallback resolvers (JioSaavn, Alternate YouTube Upload, Audius).

Used automatically when primary yt-dlp YouTube extraction fails or is rejected upstream.
"""

import html
import re
import time
import requests

_AUDIUS_HOST_CACHE = {"ts": 0.0, "host": "https://discoveryprovider.audius.co"}
_SOURCE_HEALTH = {}  # source_name -> {"fails": int, "cooldown_until": float}
_SAAVN_HEADERS = {
    "User-Agent": "Mozilla/5.0",
    "Referer": "https://www.jiosaavn.com/",
}
_NOISE_TAGS = (
    "karaoke", "instrumental", "slowed", "reverb", "sped up",
    "nightcore", "lofi", "lo-fi", "8d", "remix", "cover", "ringtone",
)


def clean_track_query(title: str, artist: str):
    """Strip video/movie tags and extra artist credits for cross-platform matching."""
    t = html.unescape(str(title or "")).strip()
    t = re.sub(r"\([^)]*(?:official|video|audio|lyrics|from|feat\.?|ft\.?|remaster)[^)]*\)", " ", t, flags=re.I)
    t = re.sub(r"\[[^\]]*\]", " ", t)
    t = re.sub(r"\s+", " ", t).strip()

    a = html.unescape(str(artist or "")).strip()
    a = re.split(r"[,&|/]|feat\.?|ft\.?", a, maxsplit=1, flags=re.I)[0].strip()
    if a.lower() in ("unknown artist", "various artists", "--"):
        a = ""
    return t, a


def _tokens(text: str):
    return [w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if len(w) >= 2]


def _match_score(target_title: str, target_artist: str, cand_title: str, cand_artist: str) -> float:
    """Compute [0..1+] similarity score ensuring backup sources play the right track."""
    ct_low = html.unescape(cand_title or "").lower()
    ca_low = html.unescape(cand_artist or "").lower()
    tt_low = (target_title or "").lower()

    t_toks = _tokens(target_title)
    if not t_toks:
        return 0.0

    ct_words = set(_tokens(ct_low))
    hits = sum(1 for tok in t_toks if tok in ct_words or tok in ct_low)
    title_ratio = hits / len(t_toks)
    if title_ratio < 0.5:
        return 0.0

    score = title_ratio * 0.72
    if tt_low and tt_low in ct_low:
        score += 0.18

    a_toks = _tokens(target_artist)
    if a_toks:
        ca_hay = f"{ct_low} {ca_low}"
        a_hits = sum(1 for tok in a_toks if tok in ca_hay)
        score += (a_hits / len(a_toks)) * 0.25

    for nw in _NOISE_TAGS:
        if nw in ct_low and nw not in tt_low:
            score -= 0.35

    return score


def resolve_meta(vid: str, title: str = "", artist: str = ""):
    """Return (clean_title, first_artist), querying YouTube oEmbed if metadata wasn't provided."""
    if not (title or "").strip():
        try:
            r = requests.get(
                "https://www.youtube.com/oembed",
                params={"url": f"https://www.youtube.com/watch?v={vid}", "format": "json"},
                timeout=4,
            )
            if r.status_code == 200:
                d = r.json() or {}
                title = d.get("title") or ""
                artist = artist or d.get("author_name") or ""
        except Exception:
            pass
    return clean_track_query(title, artist)


def fetch_jiosaavn_stream(title: str, artist: str, probe_fn):
    """Resolve and probe a full-track audio stream from JioSaavn."""
    if not title:
        return None
    queries = [f"{title} {artist}".strip(), title]
    candidates = []
    for q in queries:
        try:
            r = requests.get(
                "https://www.jiosaavn.com/api.php",
                params={"__call": "search.getResults", "_format": "json", "_marker": "0", "q": q, "n": 5},
                headers={"User-Agent": "Mozilla/5.0"},
                timeout=6,
            )
            if r.status_code != 200:
                continue
            results = (r.json() or {}).get("results") or []
            for item in results:
                c_title = item.get("song") or ""
                c_artist = item.get("primary_artists") or item.get("singers") or ""
                sc = _match_score(title, artist, c_title, c_artist)
                enc = item.get("encrypted_media_url") or (item.get("more_info") or {}).get("encrypted_media_url")
                if enc and sc >= 0.52:
                    candidates.append((sc, enc))
            if candidates:
                break
        except Exception:
            continue

    candidates.sort(key=lambda x: x[0], reverse=True)
    for _, enc in candidates[:2]:
        for br in ("128", "96"):
            try:
                ar = requests.get(
                    "https://www.jiosaavn.com/api.php",
                    params={
                        "__call": "song.generateAuthToken",
                        "url": enc,
                        "bitrate": br,
                        "api_version": "4",
                        "_format": "json",
                        "ctx": "web6dot0",
                        "_marker": "0",
                    },
                    headers=_SAAVN_HEADERS,
                    timeout=6,
                )
                auth_url = (ar.json() or {}).get("auth_url") if ar.status_code == 200 else None
                if not auth_url:
                    continue
                playable, needs_proxy = probe_fn(auth_url, _SAAVN_HEADERS)
                if playable:
                    return auth_url, "m4a", dict(_SAAVN_HEADERS), needs_proxy, "jiosaavn"
            except Exception:
                continue
    return None


def _get_audius_host() -> str:
    now = time.time()
    if now - _AUDIUS_HOST_CACHE["ts"] < 15 * 60:
        return _AUDIUS_HOST_CACHE["host"]
    try:
        r = requests.get("https://api.audius.co", timeout=4)
        hosts = (r.json() or {}).get("data") or []
        if hosts:
            _AUDIUS_HOST_CACHE["host"] = hosts[0].rstrip("/")
            _AUDIUS_HOST_CACHE["ts"] = now
    except Exception:
        pass
    return _AUDIUS_HOST_CACHE["host"]


def fetch_audius_stream(title: str, artist: str, probe_fn):
    """Resolve and probe a full-track MP3 stream from Audius."""
    if not title:
        return None
    host = _get_audius_host()
    try:
        r = requests.get(
            f"{host}/v1/tracks/search",
            params={"query": f"{title} {artist}".strip(), "app_name": "VTM"},
            timeout=6,
        )
        if r.status_code != 200:
            return None
        tracks = (r.json() or {}).get("data") or []
        matches = []
        for tr in tracks[:6]:
            tid = tr.get("id")
            c_title = tr.get("title") or ""
            c_artist = (tr.get("user") or {}).get("name") or ""
            sc = _match_score(title, artist, c_title, c_artist)
            if tid and sc >= 0.62:
                matches.append((sc, tid))
        matches.sort(key=lambda x: x[0], reverse=True)
        for _, tid in matches[:2]:
            stream_url = f"{host}/v1/tracks/{tid}/stream?app_name=VTM"
            hdrs = {"User-Agent": "Mozilla/5.0"}
            playable, needs_proxy = probe_fn(stream_url, hdrs)
            if playable:
                return stream_url, "mp3", hdrs, needs_proxy, "audius"
    except Exception:
        pass
    return None


def fetch_yt_alt_stream(ytmusic, orig_vid: str, title: str, artist: str, extract_ytdlp_fn):
    """Search YouTube Music for an alternate official audio upload matching title/artist."""
    if not ytmusic or not title:
        return None
    try:
        res = ytmusic.search(f"{title} {artist}".strip(), filter="songs") or []
        alts = []
        for item in res[:6]:
            alt_vid = item.get("videoId")
            if not alt_vid or alt_vid == orig_vid:
                continue
            c_title = item.get("title") or ""
            c_artist = ", ".join(a["name"] for a in (item.get("artists") or []) if a.get("name"))
            sc = _match_score(title, artist, c_title, c_artist)
            if sc >= 0.62:
                alts.append((sc, alt_vid))
        alts.sort(key=lambda x: x[0], reverse=True)
        for _, alt_vid in alts[:2]:
            found = extract_ytdlp_fn(alt_vid)
            if found:
                url, ext, hdrs, needs_proxy = found
                return url, ext, hdrs, needs_proxy, "yt-alt"
    except Exception:
        pass
    return None


def _source_ready(name: str) -> bool:
    st = _SOURCE_HEALTH.get(name)
    return not st or time.time() >= st.get("cooldown_until", 0.0)


def _record_source_result(name: str, ok: bool) -> None:
    if ok:
        _SOURCE_HEALTH[name] = {"fails": 0, "cooldown_until": 0.0}
        return
    st = _SOURCE_HEALTH.setdefault(name, {"fails": 0, "cooldown_until": 0.0})
    st["fails"] = st.get("fails", 0) + 1
    if st["fails"] >= 3:
        st["cooldown_until"] = time.time() + 90.0


def resolve_fallback_sources(vid: str, ytmusic, extract_ytdlp_fn, probe_fn, title: str = "", artist: str = ""):
    """Try independent audio sources in order when primary yt-dlp extraction fails."""
    clean_title, clean_artist = resolve_meta(vid, title, artist)
    if not clean_title:
        return None

    chain = (
        ("jiosaavn", lambda: fetch_jiosaavn_stream(clean_title, clean_artist, probe_fn)),
        ("yt-alt", lambda: fetch_yt_alt_stream(ytmusic, vid, clean_title, clean_artist, extract_ytdlp_fn)),
        ("audius", lambda: fetch_audius_stream(clean_title, clean_artist, probe_fn)),
    )
    # Try healthy sources first; retry cooled-down sources only if nothing else succeeded
    ordered = sorted(chain, key=lambda item: (0 if _source_ready(item[0]) else 1))
    for name, resolver in ordered:
        res = resolver()
        if res is not None:
            _record_source_result(name, True)
            return res
        _record_source_result(name, False)
    return None
