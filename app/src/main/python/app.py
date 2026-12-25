import os
import threading
from datetime import timedelta
from flask import Flask
from routes import register_routes
from auth_db import init_db
from ytdlp_manager import (
    get_ytmusicapi,
    check_and_update_ytmusicapi,
    start_background_update_check,
)


class LazyYTMusic:
    """Thread-safe lazy YTMusic wrapper with self-healing PyPI hot-update on failures."""

    def __init__(self):
        self._lock = threading.Lock()
        self._client = None

    def _get(self):
        if self._client is None:
            with self._lock:
                if self._client is None:
                    mod = get_ytmusicapi()
                    self._client = mod.YTMusic()
        return self._client

    def reload(self):
        with self._lock:
            self._client = None

    def warm_async(self):
        threading.Thread(target=self._get, daemon=True).start()

    def _call(self, method_name: str, *args, **kwargs):
        try:
            return getattr(self._get(), method_name)(*args, **kwargs)
        except Exception:
            res = check_and_update_ytmusicapi(force=True)
            if res.get("updated"):
                self.reload()
                return getattr(self._get(), method_name)(*args, **kwargs)
            raise

    def search(self, *args, **kwargs):
        return self._call("search", *args, **kwargs)

    def get_playlist(self, *args, **kwargs):
        return self._call("get_playlist", *args, **kwargs)

    def get_watch_playlist(self, *args, **kwargs):
        return self._call("get_watch_playlist", *args, **kwargs)


def create_app():
    app = Flask(__name__)
    app.secret_key = os.environ.get("SECRET_KEY", "vtm-music-app-secret-key")
    app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(days=60)
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Lax"

    try:
        init_db()
    except Exception as e:
        print(f"[INIT DB ERROR] {e}", flush=True)

    ytmusic = LazyYTMusic()
    ytmusic.warm_async()
    register_routes(app, ytmusic)
    start_background_update_check()
    return app
