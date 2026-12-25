import os
import random
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests
from flask import Flask, request, jsonify, session, render_template, redirect, url_for, send_file, Response, stream_with_context
from auth_db import register_user, authenticate_user, get_user_by_id
from ytdlp_manager import get_ytdlp, get_status as ytdlp_status, check_and_update as update_ytdlp
from audio_sources import resolve_fallback_sources


def artists_text(item):
    names = [a['name'] for a in item.get('artists') or [] if a.get('name')]
    return ", ".join(names) or 'Unknown Artist'


def last_thumb(item):
    thumbs = item.get('thumbnails') or item.get('thumbnail') or []
    return thumbs[-1]['url'] if thumbs else ''


LOGIN_REQUIRED = False   # set True to force login

HOME_QUERIES = [
    "trending hits", "chill vibes", "workout music", "road trip songs",
    "bollywood hits", "lofi beats", "party songs", "acoustic covers"
]

GENRES = {
    'indie': ["indie songs", "new indie music", "indie pop hits", "indie rock new"],
    'pop': ["pop hits", "new pop songs", "top pop music"],
    'hindi': ["hindi songs", "new bollywood songs", "latest hindi hits", "hindi indie"],
    'english': ["english songs", "new english hits", "top english songs"],
    'punjabi': ["punjabi songs", "new punjabi hits", "latest punjabi songs", "punjabi pop"],
    'tamil': ["tamil songs", "latest tamil hits", "new tamil songs"],
    'telugu': ["telugu songs", "latest telugu hits", "new telugu songs"],
    'lofi': ["lofi beats", "lofi hindi", "chill lofi songs"],
    'hiphop': ["hip hop songs", "desi hip hop", "new rap songs"],
    'rock': ["rock songs", "classic rock hits", "new rock music"],
    'romantic': ["romantic hindi songs", "love songs", "romantic english songs"],
    'retro': ["90s hindi songs", "old hindi classics", "retro bollywood hits"],
    'kpop': ["kpop songs", "new kpop hits", "kpop popular"],
    'workout': ["workout music", "gym songs", "gym motivation songs"],
    'devotional': ["bhakti songs", "devotional songs", "bhajan"],
}

# ---- In-Memory TTL Caches ----
_cache_lock = threading.Lock()
_discover_cache = {'ts': 0.0, 'data': []}
_genre_cache = {}   # key -> {'ts': float, 'data': list}
_stream_cache = {}  # vid -> {'ts': float, 'url': str, 'ext': str}

DISCOVER_TTL_SEC = 20 * 60
GENRE_TTL_SEC = 15 * 60
STREAM_TTL_SEC = 45 * 60

_SAFE_ID_RE = re.compile(r'^[A-Za-z0-9_-]{3,64}$')
_dl_lock = threading.Lock()
_download_jobs = {}  # vid -> {'status', 'progress', 'bytes', 'total', 'size_mb', 'error', 'cancelled'}
_cancelled_downloads = set()


def _is_dl_cancelled(vid: str) -> bool:
    return bool(_download_jobs.get(vid, {}).get('cancelled') or (vid in _cancelled_downloads))


def _downloads_dir() -> Path:
    base = os.environ.get("APP_DATA_DIR") or os.path.dirname(os.path.abspath(__file__))
    p = Path(base) / "downloads"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _find_offline_file(vid: str):
    if not _SAFE_ID_RE.match(vid or ''):
        return None
    d = _downloads_dir()
    for ext in ('m4a', 'webm', 'mp3', 'ogg', 'opus'):
        candidate = d / f"{vid}.{ext}"
        if candidate.is_file() and candidate.stat().st_size > 1024:
            return candidate
    return None


def _search_tracks_youtube_style(ytmusic, query: str):
    """Return YouTube Music's natural semantic order (Top result -> Songs/Videos), deduped by videoId."""
    with ThreadPoolExecutor(2) as ex:
        f_all = ex.submit(ytmusic.search, query)
        f_songs = ex.submit(ytmusic.search, query, filter="songs")
        try:
            all_res = f_all.result(timeout=12) or []
        except Exception:
            all_res = []
        try:
            song_res = f_songs.result(timeout=12) or []
        except Exception:
            song_res = []

    seen = set()
    tracks = []
    # Preserve unfiltered YouTube results first (Top result + videos/tracks), then fill from songs filter
    for item in (*all_res, *song_res):
        vid = item.get('videoId')
        if not vid or vid in seen:
            continue
        seen.add(vid)
        tracks.append({
            'id': vid,
            'title': item.get('title', 'Unknown Title'),
            'artist': artists_text(item),
            'thumbnail': last_thumb(item),
        })
        if len(tracks) >= 20:
            break
    return tracks


def _pick_audio_candidates(info: dict):
    if not info:
        return []
    formats = info.get('formats') or []
    audio_formats = [
        f for f in formats
        if f.get('url') and f.get('acodec') not in (None, 'none')
    ]
    candidates = []
    if audio_formats:
        progressive = [
            f for f in audio_formats
            if f.get('protocol') not in ('m3u8', 'm3u8_native') and '.m3u8' not in (f.get('url') or '')
        ]
        pure_prog = [f for f in progressive if f.get('vcodec') in (None, 'none')]
        pure_any = [f for f in audio_formats if f.get('vcodec') in (None, 'none')]

        def sort_key(f):
            return (
                1 if f.get('protocol') not in ('m3u8', 'm3u8_native') and '.m3u8' not in (f.get('url') or '') else 0,
                1 if f.get('vcodec') in (None, 'none') else 0,
                1 if f.get('ext') == 'm4a' else 0,
                f.get('abr') or f.get('tbr') or 0,
            )

        ordered = sorted(pure_prog or pure_any or progressive or audio_formats, key=sort_key, reverse=True)
        seen_urls = set()
        for f in ordered:
            u = f.get('url')
            if not u or u in seen_urls:
                continue
            seen_urls.add(u)
            headers = dict(f.get('http_headers') or info.get('http_headers') or {})
            candidates.append((u, (f.get('ext') or 'm4a'), headers))
            if len(candidates) >= 3:
                break
    elif info.get('url'):
        candidates.append((info['url'], (info.get('ext') or 'm4a'), dict(info.get('http_headers') or {})))
    return candidates


def _probe_stream(url: str, headers: dict):
    """Verify upstream stream actually accepts bytes (not 403) and check if bare WebView access works."""
    if not url:
        return False, True
    is_hls = '.m3u8' in url
    probe_headers = dict(headers or {})
    probe_headers.setdefault('User-Agent', 'Mozilla/5.0')
    if not is_hls:
        probe_headers['Range'] = 'bytes=0-1'
    try:
        r = requests.get(url, headers=probe_headers, stream=True, timeout=6)
        ok = r.status_code < 400
        r.close()
        if not ok:
            return False, True
    except Exception:
        return False, True

    bare_headers = {} if is_hls else {'Range': 'bytes=0-1'}
    try:
        r_bare = requests.get(url, headers=bare_headers, stream=True, timeout=5)
        needs_proxy = r_bare.status_code >= 400
        r_bare.close()
    except Exception:
        needs_proxy = True
    return True, needs_proxy


_vid_locks_guard = threading.Lock()
_vid_locks = {}


def _get_vid_lock(vid: str) -> threading.Lock:
    with _vid_locks_guard:
        if len(_vid_locks) > 256:
            _vid_locks.clear()
        lk = _vid_locks.get(vid)
        if lk is None:
            lk = threading.Lock()
            _vid_locks[vid] = lk
        return lk


def _extract_via_ytdlp(target_vid: str, allow_update: bool = False):
    """Run yt-dlp across JS-runtime-free client profiles and probe each candidate."""
    url_target = f"https://www.youtube.com/watch?v={target_vid}"
    client_profiles = [
        ({'player_client': ['android_sdkless']}, '0.0.0.0'),
        ({'player_client': ['android_sdkless']}, None),
        ({'player_client': ['tv_embedded']}, None),
        (None, None),
        ({'player_client': ['web_safari']}, None),
        ({'player_client': ['ios']}, None),
    ]
    last_err = None
    rounds = 2 if allow_update else 1
    for attempt_round in range(rounds):
        yt_dlp = get_ytdlp()
        for yt_args, src_addr in client_profiles:
            ydl_opts = {
                'format': 'bestaudio/best',
                'noplaylist': True,
                'quiet': True,
                'no_warnings': True,
                'socket_timeout': 10,
                'js_runtimes': {},
            }
            if yt_args is not None:
                ydl_opts['extractor_args'] = {'youtube': yt_args}
            if src_addr is not None:
                ydl_opts['source_address'] = src_addr
            try:
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    info = ydl.extract_info(url_target, download=False)
                for stream_url, ext, headers in _pick_audio_candidates(info):
                    playable, needs_proxy = _probe_stream(stream_url, headers)
                    if playable:
                        return stream_url, ext, headers, needs_proxy, None
                    last_err = RuntimeError('Upstream stream rejected probe')
            except Exception as e:
                last_err = e
        if allow_update and attempt_round == 0:
            res = update_ytdlp(force=True)
            if not res.get('updated'):
                break
    return None, None, {}, True, last_err


def _cache_stream(vid: str, stream_url: str, ext: str, headers: dict, needs_proxy: bool, source: str):
    with _cache_lock:
        if len(_stream_cache) > 120:
            oldest = sorted(_stream_cache.items(), key=lambda kv: kv[1]['ts'])[:40]
            for k, _ in oldest:
                _stream_cache.pop(k, None)
        _stream_cache[vid] = {
            'ts': time.time(),
            'url': stream_url,
            'ext': ext,
            'headers': headers,
            'needs_proxy': needs_proxy,
            'source': source,
        }


def _extract_stream_with_fallback(
    vid: str,
    force_refresh: bool = False,
    skip_primary: bool = False,
    ytmusic=None,
    title: str = '',
    artist: str = '',
):
    """Resolve playable audio via yt-dlp first, then JioSaavn, Alternate YouTube, and Audius."""
    now = time.time()
    if not force_refresh and not skip_primary:
        with _cache_lock:
            cached = _stream_cache.get(vid)
            if cached and (now - cached['ts'] < STREAM_TTL_SEC):
                return (
                    cached['url'],
                    cached['ext'],
                    dict(cached.get('headers') or {}),
                    bool(cached.get('needs_proxy', False)),
                    cached.get('source', 'ytdlp'),
                )

    with _get_vid_lock(vid):
        if not force_refresh and not skip_primary:
            with _cache_lock:
                cached = _stream_cache.get(vid)
                if cached and (time.time() - cached['ts'] < STREAM_TTL_SEC):
                    return (
                        cached['url'],
                        cached['ext'],
                        dict(cached.get('headers') or {}),
                        bool(cached.get('needs_proxy', False)),
                        cached.get('source', 'ytdlp'),
                    )

        last_err = None
        if not skip_primary:
            stream_url, ext, headers, needs_proxy, last_err = _extract_via_ytdlp(vid, allow_update=True)
            if stream_url:
                _cache_stream(vid, stream_url, ext, headers, needs_proxy, 'ytdlp')
                return stream_url, ext, headers, needs_proxy, 'ytdlp'

        # Primary yt-dlp extraction failed or skipped -> try alternative audio sources!
        def _alt_yt_extract(alt_vid: str):
            u, e, h, np_flag, _ = _extract_via_ytdlp(alt_vid, allow_update=False)
            return (u, e, h, np_flag) if u else None

        fb = resolve_fallback_sources(
            vid,
            ytmusic,
            _alt_yt_extract,
            _probe_stream,
            title=title,
            artist=artist,
        )
        if fb is not None:
            stream_url, ext, headers, needs_proxy, src_name = fb
            _cache_stream(vid, stream_url, ext, headers, needs_proxy, src_name)
            return stream_url, ext, headers, needs_proxy, src_name

    raise RuntimeError(str(last_err or 'No audio stream found across all sources'))


def song(i):
    return {
        'id': i.get('videoId'),
        'title': i.get('title', 'Unknown Title'),
        'artist': artists_text(i),
        'thumbnail': last_thumb(i),
    }


def register_routes(app, ytmusic):

    @app.before_request
    def gate():
        if (LOGIN_REQUIRED and not session.get('user_id') and request.path.startswith('/api/')
                and request.path not in ('/api/login', '/api/register', '/api/auth/status')):
            return jsonify({'error': 'login required'}), 401

    @app.after_request
    def no_cache(resp):
        if request.path.startswith('/api/') and not request.path.startswith('/api/offline/'):
            resp.headers['Cache-Control'] = 'no-store'
        return resp

    @app.route('/')
    def index():
        user_id = session.get('user_id')
        if LOGIN_REQUIRED and not user_id:
            return render_template('login.html')
        username = (get_user_by_id(user_id) if user_id else '') or ''
        return render_template('index.html', username=username)

    @app.route('/api/auth/status')
    def auth_status():
        user_id = session.get('user_id')
        username = (get_user_by_id(user_id) if user_id else '') or ''
        return jsonify({
            'authenticated': bool(user_id) if LOGIN_REQUIRED else True,
            'username': username
        })

    @app.route('/api/home')
    @app.route('/api/discover')
    def home_playlists():
        now = time.time()
        with _cache_lock:
            if _discover_cache['data'] and (now - _discover_cache['ts'] < DISCOVER_TTL_SEC):
                return jsonify(_discover_cache['data'])

        def one(q):
            try:
                for r in ytmusic.search(q, filter="playlists", limit=5):
                    b = r.get('browseId') or ''
                    if b:
                        return {
                            'id': b[2:] if b.startswith('VL') else b,
                            'title': r.get('title', ''),
                            'thumbnail': last_thumb(r),
                        }
            except Exception as e:
                print(f"[HOME ERROR] {e}", flush=True)
            return None

        with ThreadPoolExecutor(4) as ex:
            res = [r for r in ex.map(one, random.sample(HOME_QUERIES, 4)) if r]

        with _cache_lock:
            if res:
                _discover_cache['ts'] = time.time()
                _discover_cache['data'] = res
            elif _discover_cache['data']:
                return jsonify(_discover_cache['data'])
        return jsonify(res)

    @app.route('/api/playlist/<pid>')
    def remote_playlist(pid):
        try:
            d = ytmusic.get_playlist(pid, limit=30)
            return jsonify({'tracks': [song(t) for t in d.get('tracks', []) if t.get('videoId')]})
        except Exception as e:
            return jsonify({'error': str(e)}), 500

    @app.route('/api/genre/<name>')
    @app.route('/api/genres/<name>')
    def genre(name):
        qs = GENRES.get(name)
        if not qs:
            return jsonify([])
        now = time.time()
        with _cache_lock:
            cached = _genre_cache.get(name)
            if cached and (now - cached['ts'] < GENRE_TTL_SEC):
                return jsonify(cached['data'])
        try:
            r = [song(i) for i in ytmusic.search(random.choice(qs), filter="songs") if i.get('videoId')]
            random.shuffle(r)
            out = r[:20]
            if out:
                with _cache_lock:
                    _genre_cache[name] = {'ts': time.time(), 'data': out}
            return jsonify(out)
        except Exception as e:
            with _cache_lock:
                stale = _genre_cache.get(name)
                if stale and stale['data']:
                    return jsonify(stale['data'])
            return jsonify({'error': str(e)}), 500

    @app.route('/login')
    def login():
        if session.get('user_id'):
            return redirect(url_for('index'))
        return render_template('login.html')

    @app.route('/api/login', methods=['POST'])
    def api_login():
        data = request.get_json() or {}
        login_id = data.get('username', '').strip()
        password = data.get('password', '')

        user_id, actual_username, error = authenticate_user(login_id, password)
        if error:
            return jsonify({'error': error}), 401

        session.permanent = True
        session['user_id'] = user_id
        session['username'] = actual_username
        return jsonify({'success': True, 'username': actual_username})

    @app.route('/api/register', methods=['POST'])
    def api_register():
        data = request.get_json() or {}
        username = data.get('username', '').strip()
        email = data.get('email', '').strip()
        password = data.get('password', '')

        user_id, error = register_user(username, email, password)
        if error:
            return jsonify({'error': error}), 400

        session.permanent = True
        session['user_id'] = user_id
        session['username'] = username
        return jsonify({'success': True, 'username': username})

    @app.route('/logout')
    def logout():
        session.clear()
        return redirect(url_for('index'))

    @app.route('/api/search', methods=['GET'])
    def search():
        query = request.args.get('q', '').strip()
        if not query:
            return jsonify([])
        try:
            return jsonify(_search_tracks_youtube_style(ytmusic, query))
        except Exception as e:
            print(f"[SEARCH ERROR] {e}", flush=True)
            return jsonify({'error': str(e)}), 500

    @app.route('/api/stream', methods=['GET'])
    @app.route('/api/stream/<video_id>', methods=['GET'])
    def get_stream(video_id=None):
        vid = (video_id or request.args.get('id', '')).strip()
        if not vid:
            return jsonify({'error': 'Missing video id'}), 400

        offline_path = _find_offline_file(vid)
        if offline_path is not None:
            return jsonify({'stream_url': f'/api/offline/{vid}', 'offline': True, 'source': 'offline'})

        title = request.args.get('title', '').strip()
        artist = request.args.get('artist', '').strip()
        try:
            stream_url, _ext, _hdrs, needs_proxy, source = _extract_stream_with_fallback(
                vid, ytmusic=ytmusic, title=title, artist=artist
            )
            audio_q = f"/api/audio/{vid}"
            if needs_proxy and (title or artist):
                from urllib.parse import urlencode
                audio_q += '?' + urlencode({k: v for k, v in (('title', title), ('artist', artist)) if v})
            return jsonify({
                'stream_url': audio_q if needs_proxy else stream_url,
                'proxied': needs_proxy,
                'source': source,
            })
        except Exception as e:
            print(f"[STREAM ERROR] Failed to fetch stream for {vid}: {e}", flush=True)
            return jsonify({'error': f"Failed to extract stream: {e}"}), 500

    @app.route('/api/audio/<video_id>', methods=['GET'])
    def proxy_audio(video_id):
        vid = str(video_id or '').strip()
        if not _SAFE_ID_RE.match(vid):
            return jsonify({'error': 'Invalid video id'}), 400

        range_header = request.headers.get('Range')
        wants_refresh = request.args.get('refresh') == '1'
        title = request.args.get('title', '').strip()
        artist = request.args.get('artist', '').strip()
        upstream = None
        ext = 'm4a'

        for attempt in range(2):
            try:
                stream_url, ext, yt_headers, _, _src = _extract_stream_with_fallback(
                    vid,
                    force_refresh=(wants_refresh or attempt == 1),
                    skip_primary=(attempt == 1),
                    ytmusic=ytmusic,
                    title=title,
                    artist=artist,
                )
            except Exception as e:
                return jsonify({'error': str(e)}), 502

            req_headers = dict(yt_headers or {})
            req_headers.setdefault('User-Agent', 'Mozilla/5.0')
            if range_header:
                req_headers['Range'] = range_header

            try:
                upstream = requests.get(stream_url, headers=req_headers, stream=True, timeout=15)
                if upstream.status_code in (403, 410) and attempt == 0:
                    upstream.close()
                    upstream = None
                    continue
                break
            except Exception as e:
                if attempt == 1:
                    return jsonify({'error': str(e)}), 502

        if upstream is None or upstream.status_code >= 400:
            code = upstream.status_code if upstream is not None else 502
            if upstream is not None:
                upstream.close()
            return jsonify({'error': f'Upstream stream error {code}'}), 502

        mime_map = {
            'm4a': 'audio/mp4',
            'mp4': 'audio/mp4',
            'webm': 'audio/webm',
            'ogg': 'audio/ogg',
            'opus': 'audio/opus',
            'mp3': 'audio/mpeg',
        }
        resp_headers = {
            'Accept-Ranges': upstream.headers.get('Accept-Ranges', 'bytes'),
        }
        for h in ('Content-Length', 'Content-Range'):
            if upstream.headers.get(h):
                resp_headers[h] = upstream.headers[h]

        content_type = upstream.headers.get('Content-Type') or mime_map.get(ext, 'audio/mp4')

        def generate():
            try:
                for chunk in upstream.iter_content(chunk_size=65536):
                    if chunk:
                        yield chunk
            finally:
                upstream.close()

        return Response(
            stream_with_context(generate()),
            status=upstream.status_code,
            headers=resp_headers,
            content_type=content_type,
        )

    @app.route('/api/related', methods=['GET'])
    @app.route('/api/related/<video_id>', methods=['GET'])
    def get_related_tracks(video_id=None):
        vid = (video_id or request.args.get('id', '')).strip()
        if not vid:
            return jsonify({'tracks': []})

        try:
            watch_playlist = ytmusic.get_watch_playlist(videoId=vid, limit=10)
            tracks = []
            for track in watch_playlist.get('tracks', []):
                item_vid = track.get('videoId')
                if not item_vid or item_vid == vid:
                    continue
                tracks.append({
                    'id': item_vid,
                    'title': track.get('title', 'Unknown Title'),
                    'artist': artists_text(track),
                    'thumbnail': last_thumb(track)
                })
            return jsonify({'tracks': tracks})
        except Exception as e:
            print(f"[RELATED ERROR] {e}", flush=True)
            return jsonify({'error': str(e)}), 500

    # ---- Real Offline Downloads ----

    @app.route('/api/downloads', methods=['GET'])
    def list_downloads():
        files = []
        for p in _downloads_dir().iterdir():
            if p.is_file() and not p.name.endswith('.tmp'):
                files.append({
                    'id': p.stem,
                    'size_mb': round(p.stat().st_size / (1024 * 1024), 2),
                })
        return jsonify({'files': files})

    def _run_download_job(vid: str, title: str, artist: str):
        tmp = None
        try:
            with _dl_lock:
                if _is_dl_cancelled(vid):
                    _cancelled_downloads.discard(vid)
                    return
                _download_jobs[vid] = {
                    'id': vid, 'status': 'resolving', 'progress': 3,
                    'bytes': 0, 'total': 0, 'size_mb': 0.0, 'error': '', 'cancelled': False,
                }

            stream_url, ext, yt_headers, _, _ = _extract_stream_with_fallback(
                vid, ytmusic=ytmusic, title=title, artist=artist
            )
            with _dl_lock:
                if _is_dl_cancelled(vid):
                    _cancelled_downloads.discard(vid)
                    return
                _download_jobs[vid]['status'] = 'downloading'
                _download_jobs[vid]['progress'] = 10

            ext = ext if ext in ('m4a', 'webm', 'mp3', 'ogg', 'opus') else 'm4a'
            dest = _downloads_dir() / f"{vid}.{ext}"
            tmp = _downloads_dir() / f"{vid}.{ext}.tmp"
            dl_headers = dict(yt_headers or {})
            dl_headers.setdefault('User-Agent', 'Mozilla/5.0')

            cancelled = False
            with requests.get(stream_url, stream=True, timeout=45, headers=dl_headers) as r:
                r.raise_for_status()
                total = int(r.headers.get('Content-Length') or 0)
                downloaded = 0
                with _dl_lock:
                    if vid in _download_jobs:
                        _download_jobs[vid]['total'] = total
                with open(tmp, 'wb') as f:
                    for chunk in r.iter_content(chunk_size=32768):
                        with _dl_lock:
                            if _is_dl_cancelled(vid):
                                cancelled = True
                                break
                        if chunk:
                            f.write(chunk)
                            downloaded += len(chunk)
                            if total > 0:
                                pct = min(99, 10 + int((downloaded / total) * 89))
                            else:
                                # Smooth progression when upstream omits Content-Length
                                pct = min(95, 10 + int(85 * (downloaded / (downloaded + 1_500_000))))
                            with _dl_lock:
                                if vid in _download_jobs:
                                    _download_jobs[vid]['bytes'] = downloaded
                                    _download_jobs[vid]['progress'] = pct

            if cancelled:
                try:
                    if tmp:
                        tmp.unlink(missing_ok=True)
                except OSError:
                    pass
                with _dl_lock:
                    _cancelled_downloads.discard(vid)
                return

            with _dl_lock:
                if _is_dl_cancelled(vid):
                    _cancelled_downloads.discard(vid)
                    try:
                        if tmp:
                            tmp.unlink(missing_ok=True)
                    except OSError:
                        pass
                    return

            if not tmp.is_file() or tmp.stat().st_size <= 1024:
                if tmp:
                    tmp.unlink(missing_ok=True)
                raise RuntimeError('Downloaded file was empty')

            tmp.replace(dest)
            size_mb = round(dest.stat().st_size / (1024 * 1024), 2)
            with _dl_lock:
                _download_jobs[vid] = {
                    'id': vid, 'status': 'done', 'progress': 100,
                    'bytes': dest.stat().st_size, 'total': dest.stat().st_size,
                    'size_mb': size_mb, 'error': '', 'cancelled': False,
                }
        except Exception as e:
            if tmp:
                tmp.unlink(missing_ok=True)
            print(f"[DOWNLOAD ERROR] {vid}: {e}", flush=True)
            with _dl_lock:
                _download_jobs[vid] = {
                    'id': vid, 'status': 'error', 'progress': 0,
                    'bytes': 0, 'total': 0, 'size_mb': 0.0, 'error': str(e), 'cancelled': False,
                }

    @app.route('/api/download', methods=['POST'])
    def download_track():
        data = request.get_json() or {}
        vid = str(data.get('id') or '').strip()
        if not _SAFE_ID_RE.match(vid):
            return jsonify({'error': 'Invalid track id'}), 400

        existing = _find_offline_file(vid)
        if existing is not None:
            size_mb = round(existing.stat().st_size / (1024 * 1024), 2)
            done = {'ok': True, 'id': vid, 'status': 'done', 'progress': 100, 'size_mb': size_mb, 'offline_url': f'/api/offline/{vid}'}
            with _dl_lock:
                _download_jobs[vid] = done
            return jsonify(done)

        title = str(data.get('title') or '').strip()
        artist = str(data.get('artist') or '').strip()

        if data.get('async'):
            with _dl_lock:
                _cancelled_downloads.discard(vid)
                cur = _download_jobs.get(vid)
                if cur and cur.get('status') in ('resolving', 'downloading') and not cur.get('cancelled'):
                    return jsonify({'ok': True, **cur}), 202
                _download_jobs[vid] = {
                    'id': vid, 'status': 'resolving', 'progress': 2,
                    'bytes': 0, 'total': 0, 'size_mb': 0.0, 'error': '', 'cancelled': False,
                }
            threading.Thread(target=_run_download_job, args=(vid, title, artist), daemon=True).start()
            return jsonify({'ok': True, 'started': True, 'id': vid, 'status': 'resolving', 'progress': 2}), 202

        with _dl_lock:
            _cancelled_downloads.discard(vid)
        _run_download_job(vid, title, artist)
        with _dl_lock:
            res = dict(_download_jobs.get(vid) or {})
        if res.get('status') == 'done':
            return jsonify({'ok': True, 'id': vid, 'size_mb': res['size_mb'], 'offline_url': f'/api/offline/{vid}'})
        return jsonify({'error': res.get('error') or 'Download failed'}), 500

    @app.route('/api/download/progress/<video_id>', methods=['GET'])
    def download_progress(video_id):
        vid = str(video_id or '').strip()
        if not _SAFE_ID_RE.match(vid):
            return jsonify({'error': 'Invalid track id'}), 400
        existing = _find_offline_file(vid)
        if existing is not None:
            size_mb = round(existing.stat().st_size / (1024 * 1024), 2)
            return jsonify({'id': vid, 'status': 'done', 'progress': 100, 'size_mb': size_mb, 'offline_url': f'/api/offline/{vid}'})
        with _dl_lock:
            job = dict(_download_jobs.get(vid) or {'id': vid, 'status': 'idle', 'progress': 0})
        return jsonify(job)

    @app.route('/api/download/<video_id>', methods=['DELETE'])
    def delete_download(video_id):
        vid = str(video_id or '').strip()
        with _dl_lock:
            _cancelled_downloads.add(vid)
            if vid in _download_jobs:
                _download_jobs[vid]['cancelled'] = True
                _download_jobs.pop(vid, None)
        p = _find_offline_file(vid)
        if p is not None:
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass
        for ext in ('m4a', 'webm', 'mp3', 'ogg', 'opus'):
            try:
                (_downloads_dir() / f"{vid}.{ext}.tmp").unlink(missing_ok=True)
            except OSError:
                pass
        return jsonify({'ok': True, 'id': vid})

    @app.route('/api/offline/<video_id>', methods=['GET'])
    def serve_offline(video_id):
        p = _find_offline_file(str(video_id or '').strip())
        if p is None:
            return jsonify({'error': 'Offline file not found'}), 404
        mime_map = {
            '.m4a': 'audio/mp4',
            '.webm': 'audio/webm',
            '.mp3': 'audio/mpeg',
            '.ogg': 'audio/ogg',
            '.opus': 'audio/opus',
        }
        return send_file(p, mimetype=mime_map.get(p.suffix, 'audio/mp4'), conditional=True)

    # ---- Runtime yt-dlp Status & Updater ----

    @app.route('/api/ytdlp/status', methods=['GET'])
    def api_ytdlp_status():
        return jsonify(ytdlp_status())

    @app.route('/api/ytdlp/update', methods=['POST'])
    def api_ytdlp_update():
        res = update_ytdlp(force=True)
        if res.get('ytmusicapi_updated') and hasattr(ytmusic, 'reload'):
            ytmusic.reload()
        return jsonify(res), (200 if res.get('ok') else 500)
