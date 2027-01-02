"""API tests against a real HTTP server on a random port, with the TEST MOCK service from test_engine."""

import http.client
import json
import re
import socket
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

    def test_the_engine_and_the_app_have_the_same_version(self):
        package = Path(__file__).resolve().parents[1] / "ui" / "package.json"
        self.assertEqual(server.VERSION, json.loads(package.read_text(encoding="utf-8"))["version"])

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

    def raw(self, request):
        """Send bytes as they are, for requests no well-behaved client makes. Returns the whole answer."""
        with socket.create_connection(self.httpd.server_address, timeout=5) as s:
            s.sendall(request.replace("HOST", "127.0.0.1:%d" % self.httpd.server_address[1]).encode("latin-1"))
            s.shutdown(socket.SHUT_WR)
            return b"".join(iter(lambda: s.recv(65536), b"")).decode()

    def test_malformed_requests_are_refused(self):
        auth = f"Authorization: Bearer {TOKEN}\r\n"
        for name, request, expected in (
                ("length is not a number", "GET /api/health HTTP/1.1\r\nHost: HOST\r\nContent-Length: x\r\n\r\n", "400"),
                ("length is negative", f"POST /api/mode HTTP/1.1\r\nHost: HOST\r\n{auth}Content-Length: -5\r\n\r\n", "400"),
                ("chunked", f"POST /api/mode HTTP/1.1\r\nHost: HOST\r\n{auth}Transfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
                 "400"),
                ("token with an accent", "GET /api/status HTTP/1.1\r\nHost: HOST\r\nAuthorization: Bearer \xe9\r\n\r\n",
                 "401")):
            with self.subTest(name):
                answer = self.raw(request)
                self.assertEqual(answer.split(" ")[1] if answer else "no answer", expected)

    def test_an_oversized_body_is_never_taken_for_the_next_request(self):
        hidden = "GET /api/health HTTP/1.1\r\nHost: HOST\r\n\r\n"
        for name, sent in (("right at the start", ""), ("past the part that is read", "x" * server.MAX_BODY)):
            with self.subTest(name):
                try:
                    answer = self.raw("POST /api/mode HTTP/1.1\r\nHost: HOST\r\nContent-Length: 2000000\r\n\r\n"
                                      + sent + hidden)
                except ConnectionError:  # closed while data was still coming: refused just as well
                    continue
                self.assertLessEqual(answer.count("HTTP/1.1 "), 1, answer)

    def test_other_websites_cannot_read_answers_without_the_token(self):
        for path, token, readable in (("/api/health", None, False), ("/api/status", None, False),
                                      ("/api/status", TOKEN, True)):
            with self.subTest(path=path, token=bool(token)):
                c = http.client.HTTPConnection(*self.httpd.server_address, timeout=5)
                self.addCleanup(c.close)
                c.request("GET", path, headers={"Origin": "https://evil.example",
                                                **({"Authorization": f"Bearer {token}"} if token else {})})
                r = c.getresponse()
                r.read()
                self.assertEqual(r.getheader("Access-Control-Allow-Origin") is not None, readable)

    def test_wrong_types_are_the_senders_mistake(self):
        for method, path, body in (
                ("GET", "/api/history?limit=lots", None),
                ("POST", "/api/discovery", {"process": "game.exe", "capture_s": "soon"}),
                ("POST", "/api/discovery", {"process": "game.exe", "capture_s": None}),
                ("POST", "/api/discovery/save", {"profile": "t", "endpoints": ["45.10.20.30"]}),
                ("POST", "/api/discovery/save", {"profile": "t", "endpoints": {"ip": "45.10.20.30"}}),
                ("PUT", "/api/settings", {"active_profile": ["gaming"]}),
                ("PUT", "/api/profiles", {"profiles": {"baseline": 5}}),
                ("PUT", "/api/profiles", {"profiles": {"baseline": {"targets": ["1.1.1.1"]}}}),
                ("PUT", "/api/profiles", {"profiles": {"baseline": {"targets": [], "processes": 5}}})):
            with self.subTest(path=path, body=body):
                self.assertEqual(self.call(method, path, body)[0], 400)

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


class RejectedProfilesTest(unittest.TestCase):
    """A refused change must leave the file on disk as it was."""

    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.file = Path(d.name) / "profiles.json"
        self.good = {"profiles": {"baseline": {"targets": [{"name": "a", "host": "1.1.1.1", "method": "icmp"}]}}}
        self.file.write_text(json.dumps(self.good), encoding="utf-8")
        for name, value in (("PROFILES_FILE", self.file), ("SETTINGS_FILE", self.file.with_name("settings.json"))):
            patch = mock.patch.object(config, name, value)
            patch.start()
            self.addCleanup(patch.stop)
        self.api = server.Api(Service(svc_settings(active_profile="baseline"), json.loads(json.dumps(self.good)),
                                      tunnel=FakeTunnel(), session=FakeSession(), net=FakeNet(), log_dir=d.name))

    def test_refused_profiles_are_not_saved(self):
        for name, body in (("no profiles left", {"profiles": {}}),
                           ("the one in use is gone", {"profiles": {"other": {"targets": []}}}),
                           ("a target without a port", {"profiles": {"baseline": {"targets": [
                               {"name": "a", "host": "1.1.1.1", "method": "tcp"}]}}})):
            with self.subTest(name):
                with self.assertRaises(server.ApiError) as e:
                    self.api.put_profiles(body)
                self.assertEqual(e.exception.status, 400)
                self.assertEqual(json.loads(self.file.read_text(encoding="utf-8")), self.good)
                self.assertEqual(self.api.service.profiles, self.good)

    def test_accepted_profiles_are_saved_and_used(self):
        new = {"profiles": {**self.good["profiles"], "gaming": {"targets": [], "processes": ["cs2.exe"]}}}
        self.assertEqual(self.api.put_profiles(new), new)
        self.assertEqual(config.load_profiles(), new)
        self.assertEqual(self.api.service.profiles, new)


if __name__ == "__main__":
    unittest.main()
