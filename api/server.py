"""
Local HTTP API for the desktop UI (stdlib only).

Binds to 127.0.0.1 only. Every /api/* route except /api/health needs the per-run token
(Authorization: Bearer <token>, or ?token= for the EventSource stream). The Host header is
checked to block DNS-rebinding attacks from web pages.

  GET  /api/health                      liveness (no token)
  GET  /api/status                      service snapshot (routes, last cycle, decision, tunnel)
  GET  /api/history?limit=N             recent events (cycle / decision / fallback)
  GET  /api/events                      Server-Sent Events stream of the same events
  GET  /api/settings      PUT /api/settings      (whitelisted keys, validated)
  GET  /api/profiles      PUT /api/profiles      (validated)
  POST /api/mode          {"mode": "off|recommend|auto"}
  POST /api/route         {"route": "direct|tunnel", "force": false}   manual switch (session gate unless force)
  GET  /api/tunnel                      tunnel health
  POST /api/tunnel/{install|start|stop|uninstall|verify}
  GET  /api/games                       installed games and watched apps, with their lag watch history
  GET  /api/discovery/processes
  POST /api/discovery     {"process": "x.exe", "capture_s": 0..120}
  POST /api/discovery/save {"profile": "gaming", "process": "x.exe", "endpoints": [{"ip","port","proto"}]}
  GET  /api/logs          GET /api/logs/analyze?file=<name>
  GET  /api/report?file=<name>          session report (default: today's service log)
  POST /api/diagnose                    fault localisation: router / ISP / beyond (~15 s)
  POST /api/bufferbloat                 latency idle vs down/uploading (~30 s, up to ~200 MB; user-started only)
  GET  /api/watch                       lag watch: the running session, last two minutes
  POST /api/watch         {"action": "start|stop|mark"}
  GET  /api/sessions                    finished sessions, newest first
  GET  /api/sessions/view?id=<id>       one session with its timeline and lag moments
  GET  /api/heatmap                     share of bad probes per hour, last 14 days
  POST /api/scout                       time the trip to regions a relay could be rented in (~15 s)
  POST /api/wifi                        band, channel, neighbours and how busy the air is (~8 s, one scan)
  POST /api/ready                       ready to play: line, router, signal, own traffic (~8 s)
  GET  /api/fixes                       how many recorded lag moments each fix could have avoided at best
  POST /api/udp                         does UDP get through, and does it behave like ping (~8 s)
  POST /api/links                       compare the connections this PC has right now (~10 s)
  POST /api/path          {"target": name}      every stop on the way and where delay is added (~8 s)
  GET  /api/trials                      "test a change" results, compared with the first one
  POST /api/trials        {"name": "desk"} measures ~20 s; {"clear": true} starts over
  POST /api/shutdown                    stop the backend (the UI may not be able to kill an elevated process)
"""

import copy
import hmac
import json
import logging
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from core import config
from discovery import games as games_mod
from engine import fixes as fixes_mod, watch as watch_mod
from monitor import heatmap as heatmap_mod, log_analysis, report as report_mod
from telemetry.stats import percentile
from tunnel import tunnel_manager

VERSION = "1.0.0-beta.3"  # the same as in ui/package.json
SETTINGS_EDITABLE = {"mode", "active_profile", "routing_mode", "protected_processes", "alerts", "lag_watch",
                     "tray_ping", "ignored_games",
                     "probe", "engine"}
_LOG_NAME = re.compile(r"^[\w.\-]+\.jsonl$")
MAX_BODY = 1_000_000


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def _whole(value, name):
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        raise ApiError(400, f"{name} must be a whole number")


class Api:
    """Route handlers; kept separate from HTTP plumbing so they are easy to test."""

    def __init__(self, service, discovery=None):
        self.service = service
        self.discovery = discovery  # module-like object (tests inject a fake)
        self.tunnel_lock = threading.Lock()
        self.diagnose_lock = threading.Lock()

    # ---- read ----
    def status(self, q):
        return self.service.snapshot()

    def history(self, q):
        limit = max(1, min(_whole(q.get("limit", ["100"])[0], "limit"), 300))
        with self.service.lock:
            return list(self.service.events)[-limit:]

    def get_settings(self, q):
        return self.service.settings

    def get_profiles(self, q):
        return self.service.profiles

    def tunnel(self, q):
        s = self.service.settings
        try:
            health = tunnel_manager.health(s)
        except tunnel_manager.TunnelError as e:
            health = {"state": "error", "error": str(e)}
        return {"health": health, "tunnel_name": s["tunnel_name"], "vps_ready": s["vps_ready"],
                "server_endpoint": s["server_endpoint"], "routing_mode": s["routing_mode"],
                "steered_prefixes": s["steered_prefixes"], "elevated": tunnel_manager.is_admin()}

    def logs(self, q):
        files = sorted(config.LOG_DIR.glob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)
        return [{"name": p.name, "bytes": p.stat().st_size, "modified": p.stat().st_mtime} for p in files]

    def analyze_log(self, q):
        name = q.get("file", [""])[0]
        if not _LOG_NAME.match(name) or not (config.LOG_DIR / name).is_file():
            raise ApiError(404, "unknown log file")
        return log_analysis.analyze([config.LOG_DIR / name])

    def report(self, q):
        name = q.get("file", [""])[0] or f"service_{time.strftime('%Y%m%d')}.jsonl"
        path = config.LOG_DIR / name
        if not _LOG_NAME.match(name) or not path.is_file():
            raise ApiError(404, "no service log for that day yet")
        return report_mod.build([path], self.service.settings["engine"]["jitter_critical_ms"])

    def diagnose(self, body):
        from telemetry import fault
        s = self.service.settings
        anchors = [t for t in self.service.targets() if t.get("role", "anchor") == "anchor"]
        with self.diagnose_lock:
            return fault.run(anchors[0] if anchors else None, jitter_ms=s["engine"]["jitter_critical_ms"])

    def bufferbloat(self, body):
        from telemetry import bufferbloat
        with self.diagnose_lock:
            return bufferbloat.run()

    def heatmap(self, q):
        return heatmap_mod.build(config.LOG_DIR, self.service.settings["engine"]["jitter_critical_ms"])

    def scout(self, body):
        from telemetry import scout
        with self.diagnose_lock:
            return scout.run()

    def fixes(self, q):
        w = self.service.watch
        return fixes_mod.rank(watch_mod.recent(w.out_dir, w.writing(), limit=fixes_mod.SESSIONS))

    def udp(self, body):
        from telemetry import udp
        with self.diagnose_lock:
            try:
                return udp.run()
            except OSError as e:
                raise ApiError(409, str(e))

    def links(self, body):
        from telemetry import links
        with self.diagnose_lock:
            return links.run(self.service.settings["tunnel_name"])

    def wifi(self, body):
        from telemetry import wifi
        with self.diagnose_lock:
            try:
                return wifi.run()
            except OSError as e:
                raise ApiError(409, str(e))

    def ready(self, body):
        from telemetry import ready
        with self.diagnose_lock:
            return ready.run()

    def route_view(self, body):
        from telemetry import route
        targets = [t for t in self.service.targets() if t.get("role", "anchor") != "relay"]
        t = next((t for t in targets if t["name"] == body.get("target")), targets[0] if targets else None)
        if body.get("target") and (not t or t["name"] != body["target"]):
            raise ApiError(404, "that target isn't in the active profile")
        with self.diagnose_lock:
            try:
                return route.run(*((t["host"], t.get("label")) if t else ()))
            except OSError as e:
                raise ApiError(409, f"couldn't trace the route: {e}")

    def trials(self, q):
        from telemetry import trial
        return trial.compare(trial.load())

    def trial_action(self, body):
        from telemetry import trial
        if body.get("clear"):
            return trial.clear()
        name = " ".join(str(body.get("name", "")).split())[:40]
        if not name:
            raise ApiError(400, "give the test a name, such as desk")
        with self.diagnose_lock:
            try:
                return trial.run(name)
            except OSError as e:
                raise ApiError(409, str(e))

    def watch(self, q):
        return self.service.watch.live()

    def sessions(self, q):
        return watch_mod.recent(self.service.watch.out_dir, self.service.watch.writing())

    def session(self, q):
        found = watch_mod.load(self.service.watch.out_dir, q.get("id", [""])[0])
        if not found:
            raise ApiError(404, "unknown session")
        return found

    def watch_action(self, body):
        action, watch = body.get("action"), self.service.watch
        if action == "stop":
            self.service.stop_watch()
            return {"active": False}
        if action not in ("start", "mark"):
            raise ApiError(400, "action must be start, stop or mark")
        verdict = watch.mark() if action == "mark" else None
        if verdict:
            return {"active": True, "verdict": verdict}
        self.service.start_watch()
        return {"active": True, "verdict": None}

    def games(self, q):
        """Installed games, plus other apps with a lag watch history, each with its own sessions."""
        svc = self.service
        if not svc.games.games:
            svc.games.refresh()
        rows = {g["name"]: {**g, "sessions": []} for g in svc.games.games}
        # shortcut: history looks at the newest 100 sessions; keep a small index file if people collect more
        for s in watch_mod.recent(svc.watch.out_dir, svc.watch.writing(), limit=100):
            if s["app"] == watch_mod.MANUAL:
                continue
            name = games_mod.title(s["app"])
            row = rows.setdefault(name, {"name": name, "launcher": None, "folder": None, "exe": None, "sessions": []})
            row["sessions"].append({k: s[k] for k in ("id", "started", "seconds", "headline", "typical_ms", "worst_ms")}
                                   | {"moments": len(s["moments"])})
        for r in rows.values():
            typical = [s["typical_ms"] for s in r["sessions"] if s["typical_ms"] is not None]
            r.update(running=r["name"] in svc.running_apps, ignored=r["name"] in svc.settings["ignored_games"],
                     typical_ms=percentile(typical, 50))
        newest = sorted(rows.values(), key=lambda r: r["sessions"][0]["started"] if r["sessions"] else "", reverse=True)
        return sorted(newest, key=lambda r: not r["running"])

    def processes(self, q):
        rows = self._disc().endpoints.endpoint_table()
        return [{"process": n, "public_tcp": t, "udp_sockets": u}
                for n, t, u in self._disc().endpoints.top_processes(rows)]

    # ---- write ----
    def put_settings(self, body):
        unknown = set(body) - SETTINGS_EDITABLE
        if unknown:
            raise ApiError(400, f"not editable here: {sorted(unknown)}")
        self.service.pick_up_settings()
        new = config._merge(self.service.settings, body)
        if isinstance(new["protected_processes"], list):  # "cs2" means cs2.exe
            new["protected_processes"] = [n if n.lower().endswith(".exe") else f"{n}.exe"
                                          for n in (str(x).strip() for x in new["protected_processes"]) if n]
        try:
            config.validate_settings(new)
        except config.ConfigError as e:
            raise ApiError(400, str(e))
        if new["active_profile"] not in self.service.profiles["profiles"]:
            raise ApiError(400, f"unknown profile {new['active_profile']!r}")
        config.save_settings(new)
        self.service.reload(settings=new)
        return new

    def put_profiles(self, body):
        try:
            config.validate_profiles(body)
        except config.ConfigError as e:
            raise ApiError(400, str(e))
        if self.service.settings["active_profile"] not in body["profiles"]:
            raise ApiError(400, "the active profile cannot be removed")
        config.save_profiles(body)  # only now: a refused change leaves the file as it was
        self.service.reload(profiles=body)
        return body

    def set_route(self, body):
        try:
            return self.service.manual_switch(body.get("route"), force=bool(body.get("force")))
        except ValueError as e:
            raise ApiError(400, str(e))

    def set_mode(self, body):
        return self.put_settings({"mode": body.get("mode")})

    def tunnel_action(self, action):
        if action not in ("install", "start", "stop", "uninstall", "verify"):
            raise ApiError(404, "unknown tunnel action")
        s = copy.deepcopy(self.service.settings)
        with self.tunnel_lock:
            try:
                if action == "verify":
                    return {"checks": [{"check": c, "ok": ok, "detail": d} for c, ok, d in tunnel_manager.verify(s)]}
                state = getattr(tunnel_manager, action)(s)
            except tunnel_manager.TunnelError as e:
                raise ApiError(409, str(e))
        self.service.sync_route()
        return {"state": state}

    def discover(self, body):
        process = str(body.get("process", ""))
        capture_s = _whole(body.get("capture_s", 0), "capture_s")
        if not re.match(r"^[\w.\- ]{1,64}(\.exe)?$", process, re.IGNORECASE):
            raise ApiError(400, "invalid process name")
        if not 0 <= capture_s <= 120:
            raise ApiError(400, "capture_s must be 0-120")
        try:
            res = self._disc().cli.discover(process, capture_s)
        except SystemExit as e:  # the CLI helper signals user errors this way
            raise ApiError(400, str(e).lstrip("[!] "))
        except RuntimeError as e:
            raise ApiError(409, str(e))
        res["candidates"] = [{"ip": ip, "port": port, "proto": proto, "why": why}
                             for ip, port, proto, why in self._disc().cli.candidates(res)]
        return res

    def save_discovery(self, body):
        profile, process = str(body.get("profile", "")), str(body.get("process", ""))
        eps = body.get("endpoints") or []
        if not re.match(r"^[\w\-]{1,32}$", profile) or not eps:
            raise ApiError(400, "profile name and endpoints required")
        if not isinstance(eps, list) or not all(isinstance(e, dict) and isinstance(e.get("ip"), str) for e in eps):
            raise ApiError(400, "endpoints must be a list of {ip, port, proto}")
        profiles = copy.deepcopy(self.service.profiles)
        prof = profiles["profiles"].setdefault(profile, {"name": profile, "description": "", "targets": []})
        prof.setdefault("processes", [])
        if process and process not in prof["processes"]:
            prof["processes"].append(process)
        base = (process.lower().removesuffix(".exe").split("-")[0] or "app")[:20]
        names = {t["name"] for t in prof["targets"]}
        added = []
        for i, ep in enumerate(eps[:5], 1):
            if not self._disc().endpoints.is_public(ep.get("ip")):
                raise ApiError(400, f"not a public address: {ep.get('ip')}")
            for t in self._disc().anchors.anchors_for(ep["ip"], f"{base}{i}", ep.get("port"), ep.get("proto", "udp"),
                                                      allow_traceroute=tunnel_manager.is_admin()):
                if t["name"] not in names:
                    prof["targets"].append(t)
                    names.add(t["name"])
                    added.append(t)
        self.put_profiles(profiles)
        return {"added": added}

    def _disc(self):
        if self.discovery is None:
            from types import SimpleNamespace
            from discovery import anchors, endpoints
            import discovery.__main__ as cli
            self.discovery = SimpleNamespace(anchors=anchors, endpoints=endpoints, cli=cli)
        return self.discovery


def make_handler(api, token, port_ref):
    get_routes = {"/api/status": api.status, "/api/history": api.history, "/api/settings": api.get_settings,
                  "/api/profiles": api.get_profiles, "/api/tunnel": api.tunnel, "/api/logs": api.logs,
                  "/api/logs/analyze": api.analyze_log, "/api/discovery/processes": api.processes,
                  "/api/report": api.report, "/api/watch": api.watch, "/api/sessions": api.sessions,
                  "/api/fixes": api.fixes,
                  "/api/sessions/view": api.session, "/api/heatmap": api.heatmap,
                  "/api/games": api.games, "/api/trials": api.trials}
    post_routes = {"/api/mode": api.set_mode, "/api/route": api.set_route,
                   "/api/discovery": api.discover, "/api/discovery/save": api.save_discovery,
                   "/api/diagnose": api.diagnose, "/api/bufferbloat": api.bufferbloat, "/api/watch": api.watch_action,
                   "/api/scout": api.scout, "/api/links": api.links, "/api/udp": api.udp,
                   "/api/wifi": api.wifi, "/api/ready": api.ready,
                   "/api/path": api.route_view, "/api/trials": api.trial_action}
    put_routes = {"/api/settings": api.put_settings, "/api/profiles": api.put_profiles}

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "aro-backend"

        def log_message(self, fmt, *args):  # quiet: the UI polls a lot
            pass

        def _cors(self):
            """Lets a page read the answer. The UI's origin is "null" (file://), which any page can have too,
            so the token decides: without it a page can read nothing, not even which program answers here."""
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")

        def _drain(self):
            """Read what the client sent before answering: Windows drops the answer if data is left unread."""
            if not self.body_read and self.length:
                self.connection.settimeout(2)
                try:
                    self.rfile.read(min(self.length, MAX_BODY))
                except TimeoutError:  # it promised more than it sent
                    self.close_connection = True
            self.body_read = True

        def _read_length(self):
            """How much body follows. When that is unclear the connection is closed after the answer, so that
            what is left of the body can't be taken for the next request."""
            given = self.headers.get("Content-Length") or "0"
            clear = given.isascii() and given.isdigit() and "Transfer-Encoding" not in self.headers
            self.length = int(given[:20]) if clear else MAX_BODY
            if not clear or self.length > MAX_BODY:
                self.close_connection = True
            if not clear:
                raise ApiError(400, "bad Content-Length")

        def _send(self, status, payload):
            self._drain()
            body = json.dumps(payload, default=str).encode()
            self.send_response(status)
            if self.trusted:
                self._cors()
            if self.close_connection:
                self.send_header("Connection", "close")
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _host_ok(self):
            host = (self.headers.get("Host") or "").lower()
            return host in (f"127.0.0.1:{port_ref[0]}", f"localhost:{port_ref[0]}")

        def _authorized(self, query):
            supplied = (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip() \
                or query.get("token", [""])[0]
            return hmac.compare_digest(supplied.encode("utf-8", "replace"), token.encode())

        def _body(self):
            if self.length > MAX_BODY:
                raise ApiError(413, "body too large")
            self.body_read = True
            try:
                data = json.loads(self.rfile.read(self.length) or b"{}")
            except (ValueError, RecursionError):  # not JSON, not text, or nested absurdly deep
                raise ApiError(400, "invalid JSON")
            if not isinstance(data, dict):
                raise ApiError(400, "JSON object expected")
            return data

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def _dispatch(self, method):
            url = urlparse(self.path)
            query = parse_qs(url.query)
            self.body_read, self.trusted, self.length = False, False, 0
            try:
                self._read_length()
                if not self._host_ok():
                    raise ApiError(403, "bad Host header")
                if url.path == "/api/health":
                    return self._send(200, {"ok": True, "version": VERSION, "elevated": tunnel_manager.is_admin()})
                if not self._authorized(query):
                    raise ApiError(401, "missing or wrong token")
                self.trusted = True
                if method == "GET" and url.path == "/api/events":
                    return self._stream()
                if method == "GET" and url.path in get_routes:
                    return self._send(200, get_routes[url.path](query))
                if method == "POST" and url.path == "/api/shutdown":
                    self._send(200, {"ok": True})
                    api.service.stop()
                    threading.Thread(target=self.server.shutdown, daemon=True).start()
                    return None
                if method == "POST" and url.path.startswith("/api/tunnel/"):
                    return self._send(200, api.tunnel_action(url.path.rsplit("/", 1)[1]))
                if method == "POST" and url.path in post_routes:
                    return self._send(200, post_routes[url.path](self._body()))
                if method == "PUT" and url.path in put_routes:
                    return self._send(200, put_routes[url.path](self._body()))
                raise ApiError(404, "not found")
            except ApiError as e:
                self._send(e.status, {"error": str(e)})
            except ConnectionError:  # client went away (incl. closed event streams)
                pass
            except Exception as e:  # keep the backend alive; report instead
                logging.getLogger("aro").error("%s %s", method, url.path, exc_info=True)
                self._send(500, {"error": f"{type(e).__name__}: {e}"})

        def do_GET(self):
            self._dispatch("GET")

        def do_POST(self):
            self._dispatch("POST")

        def do_PUT(self):
            self._dispatch("PUT")

        def _stream(self):
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            svc = api.service
            last = svc.version
            while not svc.stop_event.is_set():
                with svc.changed:
                    svc.changed.wait(timeout=15)
                    new = [e for e in svc.events if e["v"] > last]
                if new:
                    last = new[-1]["v"]
                    chunk = "".join(f"event: {e['kind']}\ndata: {json.dumps(e, default=str)}\n\n" for e in new)
                else:
                    chunk = ": keepalive\n\n"
                self.wfile.write(chunk.encode())
                self.wfile.flush()

    return Handler


class _Server(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        if isinstance(sys.exc_info()[1], ConnectionError):
            return  # a client closing a keep-alive connection is normal, not an error
        super().handle_error(request, client_address)


def serve(service, port, token, discovery=None, ready=None):
    port_ref = [port]
    httpd = _Server(("127.0.0.1", port), make_handler(Api(service, discovery), token, port_ref))
    httpd.daemon_threads = True
    port_ref[0] = httpd.server_address[1]
    if ready is not None:
        ready(httpd)
    try:
        httpd.serve_forever(poll_interval=0.5)
    finally:
        httpd.server_close()
