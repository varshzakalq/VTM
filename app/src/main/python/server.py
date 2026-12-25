import os
import socket
import threading

_port = None

def start(data_dir):
    global _port
    if _port is not None:
        return _port

    os.environ["APP_DATA_DIR"] = data_dir
    from ytdlp_manager import activate_hot_update_path
    activate_hot_update_path()

    from app import create_app
    flask_app = create_app()

    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(("127.0.0.1", 5483))
    except OSError:
        s.bind(("127.0.0.1", 0))
    _port = s.getsockname()[1]
    s.close()

    threading.Thread(
        target=lambda: flask_app.run(
            host="127.0.0.1", port=_port, debug=False, use_reloader=False, threaded=True
        ),
        daemon=True,
    ).start()
    return _port
