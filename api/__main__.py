"""
Backend entry point: runs the routing service + the local API.

  python -m api [--port 47110] [--token-file PATH]

The desktop app writes a random token to a file and starts this (elevated, via UAC, when
tunnel control is wanted). Without --token-file a token is generated and printed.
Only one backend can run per port (the bind fails for a second one). With --parent-pid the
backend stops when that process ends, so a crashed desktop app never leaves one behind.
Problems go to logs/backend.log.
"""

import argparse
import logging
import secrets
import sys
import threading
from logging.handlers import RotatingFileHandler
from pathlib import Path

from api.server import serve
from core import config
from engine.service import Service
from tunnel import netinfo


def _log_to_file():
    config.LOG_DIR.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(config.LOG_DIR / "backend.log", maxBytes=1_000_000, backupCount=1,
                                  encoding="utf-8", delay=True)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log = logging.getLogger("aro")
    log.addHandler(handler)
    log.setLevel(logging.INFO)
    threading.excepthook = lambda a: log.error("thread %s stopped", a.thread and a.thread.name,
                                               exc_info=(a.exc_type, a.exc_value, a.exc_traceback))
    return log


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--port", type=int, default=47110)
    p.add_argument("--token-file")
    p.add_argument("--parent-pid", type=int, help="stop when this process ends")
    p.add_argument("--default-profiles", help="profiles to start from when there are none, or damaged ones")
    args = p.parse_args(argv)
    token = Path(args.token_file).read_text(encoding="utf-8").strip() if args.token_file else secrets.token_urlsafe(24)
    if len(token) < 16:
        print("[!] token too short", file=sys.stderr)
        return 2
    log = _log_to_file()
    try:
        notices = config.repair(args.default_profiles)
        svc = Service()
        svc.targets()
    except config.ConfigError as e:
        log.error("cannot start: %s", e)
        print(f"[!] {e}", file=sys.stderr)
        return 1
    svc.notices = notices
    for n in notices:
        log.warning(n)
    worker = threading.Thread(target=svc.run, daemon=True, name="service")
    worker.start()

    def follow_parent(httpd):
        netinfo.wait_for_exit(args.parent_pid)
        if not svc.stop_event.is_set():
            log.warning("the desktop app is gone, stopping")
        httpd.shutdown()

    def ready(httpd):
        if args.parent_pid:
            threading.Thread(target=follow_parent, args=(httpd,), daemon=True, name="parent").start()
        print(f"ARO backend on http://127.0.0.1:{httpd.server_address[1]}", flush=True)
        if not args.token_file:
            print(f"token: {token}", flush=True)

    try:
        serve(svc, args.port, token, ready=ready)
    except OSError as e:
        print(f"[!] cannot listen on 127.0.0.1:{args.port} ({e}) - is another backend running?", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        pass
    finally:
        svc.stop()
        svc.leave_relay()
    return 0


if __name__ == "__main__":
    sys.exit(main())
