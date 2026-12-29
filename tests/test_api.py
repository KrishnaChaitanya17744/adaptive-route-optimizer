"""API tests against a real HTTP server on a random port, with the TEST MOCK service from test_engine."""

import json
import re
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from api import server
from core import config
from engine.service import Service
from tests.test_engine import (PROFILES, Clock, FakeNet, FakeSession, FakeTunnel, fake_agent, make_probe,
                               svc_settings, STEADY)

TOKEN = "t" * 32


class FakeDiscovery:
    """TEST MOCK of the discovery modules."""
    endpoints = SimpleNamespace(
        endpoint_table=lambda: [],
        top_processes=lambda rows: [("game.exe", 3, 2)],
        is_public=lambda ip: not ip.startswith("10."),
    )
    anchors = SimpleNamespace(anchors_for=lambda ip, name, port, proto, allow_traceroute: [
        {"name": f"{name}_icmp", "host": ip, "method": "icmp", "role": "app_endpoint", "label": "mock"}])
    cli = SimpleNamespace(
        discover=lambda process, capture_s: {"process": process, "tcp": [], "udp": [], "udp_sockets": [5000]},
        candidates=lambda res: [("45.10.20.30", 7000, "udp", "60 pkt/s")],
    )


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.patches = [mock.patch.object(config, "save_settings"), mock.patch.object(config, "save_profiles"),
                       mock.patch.object(config, "load_profiles", side_effect=lambda: cls.saved_profiles)]
        for p in cls.patches:
            p.start()
        cls.saved_profiles = json.loads(json.dumps(PROFILES))
        cls.svc = Service(svc_settings(mode="recommend"), json.loads(json.dumps(PROFILES)), clock=Clock(),
                          probe=make_probe(STEADY), tunnel=FakeTunnel(), session=FakeSession(), net=FakeNet(),
                          agent=fake_agent, log_dir=tempfile.mkdtemp())
        cls.svc.step()
        ready = threading.Event()
        holder = {}

        def on_ready(httpd):
            holder["httpd"] = httpd
            ready.set()

        cls.thread = threading.Thread(target=server.serve, args=(cls.svc, 0, TOKEN),
                                      kwargs={"discovery": FakeDiscovery(), "ready": on_ready}, daemon=True)
        cls.thread.start()
        assert ready.wait(5)
        cls.httpd = holder["httpd"]
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.svc.stop()
        cls.httpd.shutdown()
        for p in cls.patches:
            p.stop()

    def call(self, method, path, body=None, token=TOKEN, headers=None):
        req = urllib.request.Request(self.base + path, method=method,
                                     data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Content-Type": "application/json", **(headers or {})})
        if token:
            req.add_header("Authorization", f"Bearer {token}")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_health_without_token(self):
        status, body = self.call("GET", "/api/health", token=None)
        self.assertEqual((status, body["ok"]), (200, True))

    def test_token_required(self):
        self.assertEqual(self.call("GET", "/api/status", token=None)[0], 401)
        self.assertEqual(self.call("GET", "/api/status", token="wrong" * 8)[0], 401)

    def test_dns_rebinding_host_rejected(self):
        self.assertEqual(self.call("GET", "/api/health", headers={"Host": "evil.example:80"})[0], 403)

    def test_status_has_live_cycle(self):
        status, body = self.call("GET", "/api/status")
        self.assertEqual(status, 200)
        self.assertEqual(body["mode"], "recommend")
        self.assertTrue(body["last_cycle"]["results"])

    def test_settings_whitelist_and_validation(self):
        self.assertEqual(self.call("PUT", "/api/settings", {"tunnel_name": "x"})[0], 400)
        self.assertEqual(self.call("PUT", "/api/settings", {"mode": "nonsense"})[0], 400)
        self.assertEqual(self.call("PUT", "/api/settings", {"active_profile": "missing"})[0], 400)
        status, body = self.call("POST", "/api/mode", {"mode": "off"})
        self.assertEqual((status, body["mode"]), (200, "off"))
        self.assertEqual(self.svc.mode, "off")
        self.call("POST", "/api/mode", {"mode": "recommend"})

    def test_history_and_unknown_route(self):
        status, events = self.call("GET", "/api/history?limit=5")
        self.assertEqual(status, 200)
        self.assertTrue(any(e["kind"] == "cycle" for e in events))
        self.assertEqual(self.call("GET", "/api/nope")[0], 404)

    def test_log_analyze_rejects_traversal(self):
        self.assertEqual(self.call("GET", "/api/logs/analyze?file=..%5C..%5Cconfig%5Csettings.json")[0], 404)

    def test_discovery_flow(self):
        status, procs = self.call("GET", "/api/discovery/processes")
        self.assertEqual(procs[0]["process"], "game.exe")
        self.assertEqual(self.call("POST", "/api/discovery", {"process": "bad;name"})[0], 400)
        status, res = self.call("POST", "/api/discovery", {"process": "game.exe"})
        self.assertEqual(res["candidates"][0]["ip"], "45.10.20.30")
        self.assertEqual(self.call("POST", "/api/discovery/save",
                                   {"profile": "t", "endpoints": [{"ip": "10.1.1.1"}]})[0], 400)
        status, saved = self.call("POST", "/api/discovery/save",
                                  {"profile": "t", "process": "game.exe",
                                   "endpoints": [{"ip": "45.10.20.30", "port": 7000, "proto": "udp"}]})
        self.assertEqual(status, 200)
        self.assertEqual(saved["added"][0]["host"], "45.10.20.30")

    def test_tunnel_action_errors_are_409(self):
        with mock.patch.object(server.tunnel_manager, "install",
                               side_effect=server.tunnel_manager.TunnelError("needs admin")):
            status, body = self.call("POST", "/api/tunnel/install")
        self.assertEqual((status, body["error"]), (409, "needs admin"))
        self.assertEqual(self.call("POST", "/api/tunnel/explode")[0], 404)

    def test_every_endpoint_requires_the_token(self):
        source = (Path(__file__).resolve().parents[1] / "api" / "server.py").read_text(encoding="utf-8")
        routes = {r for r in re.findall(r'"(/api/[a-z/]+)"', source)} - {"/api/health", "/api/tunnel/"}
        routes.add("/api/tunnel/install")
        self.assertGreater(len(routes), 25)
        for route in sorted(routes):
            for method in ("GET", "POST", "PUT"):
                with self.subTest(route=route, method=method):
                    self.assertEqual(self.call(method, route, {} if method != "GET" else None, token=None)[0], 401)

    def test_refused_request_is_read_before_the_answer(self):
        for _ in range(20):
            self.assertEqual(self.call("POST", "/api/settings", {"x": "y" * 200_000}, token=None)[0], 401)

    def test_shutdown_requires_token(self):
        self.assertEqual(self.call("POST", "/api/shutdown", token=None)[0], 401)

    def test_event_stream_delivers_events(self):
        req = urllib.request.Request(f"{self.base}/api/events?token={TOKEN}")
        with urllib.request.urlopen(req, timeout=5) as r:
            threading.Timer(0.2, self.svc.step).start()
            line = r.readline().decode()
            while not line.startswith("event:"):
                line = r.readline().decode()
        self.assertIn(line.strip(), ("event: cycle", "event: decision"))


if __name__ == "__main__":
    unittest.main()
