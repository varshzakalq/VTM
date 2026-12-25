"""Runtime self-updater and failsafe loader for yt-dlp (GitHub) and ytmusicapi (PyPI).

Downloads pure-Python wheels with SHA-256 verification into APP_DATA_DIR/py_updates
and rolls back cleanly to the APK-bundled packages if a runtime update fails.
"""

import hashlib
import os
import shutil
import sys
import threading
import time
import zipfile
from pathlib import Path

import requests

GITHUB_LATEST_URL = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest"
PYPI_YTMUSIC_URL = "https://pypi.org/pypi/ytmusicapi/json"
CHECK_INTERVAL_SEC = 12 * 3600
FORCE_COOLDOWN_SEC = 10 * 60

_lock = threading.Lock()
_ytdlp_mod = None
_ytmusicapi_mod = None
_last_force_ytdlp = 0.0
_last_force_ytm = 0.0
_bg_started = False


def _updates_dir() -> Path:
    base = os.environ.get("APP_DATA_DIR") or os.path.dirname(os.path.abspath(__file__))
    p = Path(base) / "py_updates"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _active_dir(pkg: str = "yt_dlp") -> Path:
    return _updates_dir() / ("active" if pkg == "yt_dlp" else f"{pkg}_active")


def _last_check_file(pkg: str = "yt_dlp") -> Path:
    return _updates_dir() / ("last_check.txt" if pkg == "yt_dlp" else f"last_check_{pkg}.txt")


def _purge_pkg_modules(prefixes):
    for name in list(sys.modules.keys()):
        if any(name == p or name.startswith(p + ".") for p in prefixes):
            sys.modules.pop(name, None)


def activate_hot_update_path():
    """Put any previously verified runtime updates at the front of sys.path."""
    for pkg in ("yt_dlp", "ytmusicapi"):
        active = _active_dir(pkg)
        if (active / pkg / "__init__.py").is_file():
            s = str(active)
            if s not in sys.path:
                sys.path.insert(0, s)


def get_ytdlp():
    """Lazily import yt_dlp, falling back to bundled APK copy if an update is corrupt."""
    global _ytdlp_mod
    with _lock:
        if _ytdlp_mod is not None:
            return _ytdlp_mod
        activate_hot_update_path()
        try:
            import yt_dlp
            _ytdlp_mod = yt_dlp
            return _ytdlp_mod
        except Exception as exc:
            print(f"[YTDLP HOTLOAD FALLBACK] {exc}", flush=True)
            active = _active_dir("yt_dlp")
            s = str(active)
            if s in sys.path:
                sys.path.remove(s)
            shutil.rmtree(active, ignore_errors=True)
            _purge_pkg_modules(("yt_dlp", "yt_dlp_ejs"))
            import yt_dlp
            _ytdlp_mod = yt_dlp
            return _ytdlp_mod


def get_ytmusicapi():
    """Lazily import ytmusicapi, falling back to bundled APK copy if an update is corrupt."""
    global _ytmusicapi_mod
    with _lock:
        if _ytmusicapi_mod is not None:
            return _ytmusicapi_mod
        activate_hot_update_path()
        try:
            import ytmusicapi
            _ytmusicapi_mod = ytmusicapi
            return _ytmusicapi_mod
        except Exception as exc:
            print(f"[YTMUSICAPI HOTLOAD FALLBACK] {exc}", flush=True)
            active = _active_dir("ytmusicapi")
            s = str(active)
            if s in sys.path:
                sys.path.remove(s)
            shutil.rmtree(active, ignore_errors=True)
            _purge_pkg_modules(("ytmusicapi",))
            import ytmusicapi
            _ytmusicapi_mod = ytmusicapi
            return _ytmusicapi_mod


def _pkg_version(mod, attr_path=("__version__",)) -> str:
    cur = mod
    for part in attr_path:
        cur = getattr(cur, part, None)
        if cur is None:
            break
    if cur:
        return str(cur)
    try:
        from importlib.metadata import version as meta_version
        return str(meta_version(getattr(mod, "__name__", "")))
    except Exception:
        return "unknown"


def get_status() -> dict:
    yt_active = _active_dir("yt_dlp")
    is_hot_yt = (yt_active / "yt_dlp" / "__init__.py").is_file()
    try:
        yt_ver = _pkg_version(get_ytdlp(), ("version", "__version__"))
    except Exception:
        yt_ver = "unknown"

    ym_active = _active_dir("ytmusicapi")
    is_hot_ym = (ym_active / "ytmusicapi" / "__init__.py").is_file()
    ym_ver = "unknown"
    try:
        ver_file = _updates_dir() / "ytmusicapi_version.txt"
        if is_hot_ym and ver_file.is_file():
            ym_ver = ver_file.read_text().strip() or ym_ver
        if ym_ver == "unknown":
            ym_mod = get_ytmusicapi()
            ym_ver = _pkg_version(ym_mod, ("__version__",))
    except Exception:
        ym_ver = "unknown"

    return {
        "version": yt_ver,
        "source": "runtime-update" if is_hot_yt else "bundled-apk",
        "ytmusicapi_version": ym_ver,
        "ytmusicapi_source": "runtime-update" if is_hot_ym else "bundled-apk",
    }


def _parse_sha256_sums(text: str, filename: str):
    for line in text.splitlines():
        parts = line.strip().split()
        if len(parts) >= 2:
            digest = parts[0].lower()
            name = parts[-1].lstrip("*")
            if name == filename and len(digest) == 64:
                return digest
    return None


def _safe_extract_prefixes(whl_path: Path, dest_dir: Path, prefixes: tuple, required_pkg: str):
    if dest_dir.exists():
        shutil.rmtree(dest_dir, ignore_errors=True)
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_resolved = dest_dir.resolve()
    with zipfile.ZipFile(whl_path, "r") as zf:
        for member in zf.infolist():
            if not any(member.filename.startswith(px) for px in prefixes):
                continue
            target = (dest_dir / member.filename).resolve()
            if not str(target).startswith(str(dest_resolved)):
                raise ValueError(f"Unsafe zip member path: {member.filename}")
            if member.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(member, "r") as src, open(target, "wb") as dst:
                    shutil.copyfileobj(src, dst)
    if not (dest_dir / required_pkg / "__init__.py").is_file():
        raise ValueError(f"Extracted wheel did not contain {required_pkg}/__init__.py")


def _download_verify_swap(url: str, expected_sha: str, pkg: str, prefixes: tuple) -> None:
    up_dir = _updates_dir()
    tmp_whl = up_dir / f"{pkg}_latest.whl.tmp"
    h = hashlib.sha256()
    with requests.get(url, stream=True, timeout=30) as r:
        r.raise_for_status()
        with open(tmp_whl, "wb") as f:
            for chunk in r.iter_content(chunk_size=65536):
                if chunk:
                    f.write(chunk)
                    h.update(chunk)

    if h.hexdigest().lower() != expected_sha.lower():
        tmp_whl.unlink(missing_ok=True)
        raise ValueError("Checksum verification failed")

    staging = up_dir / f"staging_{pkg}"
    _safe_extract_prefixes(tmp_whl, staging, prefixes, pkg)
    tmp_whl.unlink(missing_ok=True)

    with _lock:
        active = _active_dir(pkg)
        backup = up_dir / f"backup_{pkg}"
        if backup.exists():
            shutil.rmtree(backup, ignore_errors=True)
        if active.exists():
            active.rename(backup)
        staging.rename(active)
        shutil.rmtree(backup, ignore_errors=True)
        activate_hot_update_path()
        _purge_pkg_modules(tuple(p.rstrip("/") for p in prefixes))


def check_and_update_ytdlp(force: bool = False) -> dict:
    """Download and verify latest pure-Python yt-dlp wheel from official GitHub releases."""
    global _ytdlp_mod, _last_force_ytdlp
    now = time.time()

    if force and (now - _last_force_ytdlp < FORCE_COOLDOWN_SEC):
        return {"ok": True, "updated": False, "message": "yt-dlp recently checked"}

    if not force:
        try:
            chk = _last_check_file("yt_dlp")
            if chk.is_file() and (now - float(chk.read_text().strip() or 0) < CHECK_INTERVAL_SEC):
                return {"ok": True, "updated": False, "message": "yt-dlp up to date (cached)"}
        except Exception:
            pass
    else:
        _last_force_ytdlp = now

    try:
        current_ver = get_status().get("version", "")
        resp = requests.get(
            GITHUB_LATEST_URL,
            headers={"Accept": "application/vnd.github+json", "User-Agent": "VTM-App"},
            timeout=10,
        )
        resp.raise_for_status()
        release = resp.json()
        latest_tag = str(release.get("tag_name") or "").strip()

        try:
            _last_check_file("yt_dlp").write_text(str(time.time()))
        except Exception:
            pass

        if latest_tag and latest_tag == current_ver:
            return {"ok": True, "updated": False, "message": f"yt-dlp {latest_tag} is latest"}

        assets = release.get("assets") or []
        whl_asset = next(
            (a for a in assets if str(a.get("name", "")).endswith("-py3-none-any.whl") and "yt_dlp" in a.get("name", "")),
            None,
        )
        sums_asset = next((a for a in assets if a.get("name") == "SHA2-256SUMS"), None)
        if not whl_asset or not sums_asset:
            return {"ok": False, "updated": False, "message": "yt-dlp release assets not found"}

        sums_text = requests.get(sums_asset["browser_download_url"], timeout=10).text
        expected_sha = _parse_sha256_sums(sums_text, whl_asset["name"])
        if not expected_sha:
            return {"ok": False, "updated": False, "message": "yt-dlp SHA256 missing"}

        _download_verify_swap(
            whl_asset["browser_download_url"],
            expected_sha,
            "yt_dlp",
            ("yt_dlp/", "yt_dlp_ejs/"),
        )
        with _lock:
            _ytdlp_mod = None
        new_ver = get_status().get("version", latest_tag)
        return {"ok": True, "updated": True, "message": f"Updated yt-dlp to {new_ver}"}
    except Exception as exc:
        return {"ok": False, "updated": False, "message": f"yt-dlp: {exc}"}


def check_and_update_ytmusicapi(force: bool = False) -> dict:
    """Download and verify latest pure-Python ytmusicapi wheel from official PyPI JSON API."""
    global _ytmusicapi_mod, _last_force_ytm
    now = time.time()

    if force and (now - _last_force_ytm < FORCE_COOLDOWN_SEC):
        return {"ok": True, "updated": False, "message": "ytmusicapi recently checked"}

    if not force:
        try:
            chk = _last_check_file("ytmusicapi")
            if chk.is_file() and (now - float(chk.read_text().strip() or 0) < CHECK_INTERVAL_SEC):
                return {"ok": True, "updated": False, "message": "ytmusicapi up to date (cached)"}
        except Exception:
            pass
    else:
        _last_force_ytm = now

    try:
        cur_ver = get_status().get("ytmusicapi_version", "")
        ver_file = _updates_dir() / "ytmusicapi_version.txt"
        if ver_file.is_file():
            cur_ver = ver_file.read_text().strip() or cur_ver

        resp = requests.get(PYPI_YTMUSIC_URL, headers={"User-Agent": "VTM-App"}, timeout=10)
        resp.raise_for_status()
        data = resp.json() or {}
        latest_ver = str((data.get("info") or {}).get("version") or "").strip()

        try:
            _last_check_file("ytmusicapi").write_text(str(time.time()))
        except Exception:
            pass

        if latest_ver and latest_ver == cur_ver:
            return {"ok": True, "updated": False, "message": f"ytmusicapi {latest_ver} is latest"}

        whl_file = next(
            (
                u for u in (data.get("urls") or [])
                if u.get("packagetype") == "bdist_wheel"
                and str(u.get("filename", "")).endswith("py3-none-any.whl")
                and (u.get("digests") or {}).get("sha256")
            ),
            None,
        )
        if not whl_file:
            return {"ok": False, "updated": False, "message": "ytmusicapi wheel not found on PyPI"}

        _download_verify_swap(
            whl_file["url"],
            whl_file["digests"]["sha256"],
            "ytmusicapi",
            ("ytmusicapi/",),
        )
        try:
            ver_file.write_text(latest_ver)
        except Exception:
            pass
        with _lock:
            _ytmusicapi_mod = None
        return {"ok": True, "updated": True, "message": f"Updated ytmusicapi to {latest_ver}"}
    except Exception as exc:
        return {"ok": False, "updated": False, "message": f"ytmusicapi: {exc}"}


def check_and_update(force: bool = False) -> dict:
    """Check and hot-update both yt-dlp and ytmusicapi safely."""
    yt_res = check_and_update_ytdlp(force=force)
    ym_res = check_and_update_ytmusicapi(force=force)
    st = get_status()
    updated = bool(yt_res.get("updated") or ym_res.get("updated"))
    ok = bool(yt_res.get("ok") or ym_res.get("ok"))
    msg = f"{yt_res.get('message', '')} · {ym_res.get('message', '')}".strip(" ·")
    return {
        "ok": ok,
        "updated": updated,
        "ytdlp_updated": bool(yt_res.get("updated")),
        "ytmusicapi_updated": bool(ym_res.get("updated")),
        "message": msg,
        **st,
    }


def start_background_update_check():
    global _bg_started
    if _bg_started:
        return
    _bg_started = True
    threading.Thread(target=check_and_update, kwargs={"force": False}, daemon=True).start()
