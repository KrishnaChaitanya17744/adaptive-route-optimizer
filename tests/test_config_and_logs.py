import json
import tempfile
import unittest
from pathlib import Path

from core import config
from monitor import log_analysis


class ConfigTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())

    def write(self, name, data):
        p = self.dir / name
        p.write_text(json.dumps(data), encoding="utf-8")
        return p

    def test_defaults_fill_missing_keys(self):
        s = config.load_settings(self.write("s.json", {"tunnel_name": "abc"}))
        self.assertEqual(s["tunnel_name"], "abc")
        self.assertEqual(s["engine"]["cooldown_s"], 60)
        self.assertEqual(s["mtu"], 1420)

    def test_nested_override_keeps_other_defaults(self):
        s = config.load_settings(self.write("s.json", {"engine": {"cooldown_s": 90}}))
        self.assertEqual(s["engine"]["cooldown_s"], 90)
        self.assertEqual(s["engine"]["min_samples"], 3)

    def test_invalid_values_rejected(self):
        for bad in ({"tunnel_name": "has space"}, {"mode": "yolo"}, {"client_tunnel_ip": "10.8.0.999"},
                    {"steered_prefixes": ["nope"]}, {"vps_ready": True}, {"engine": {"cooldown_s": -1}}):
            with self.subTest(bad=bad), self.assertRaises(config.ConfigError):
                config.load_settings(self.write("s.json", bad))

    def test_save_roundtrip(self):
        p = self.dir / "out.json"
        s = config.load_settings(self.write("s.json", {}))
        s["mode"] = "auto"
        config.save_settings(s, p)
        self.assertEqual(config.load_settings(p)["mode"], "auto")

    def test_service_name_follows_conf_name(self):
        s = config.load_settings(self.write("s.json", {}))
        self.assertEqual(config.service_name(s), "WireGuardTunnel$gaming-route")
        self.assertEqual(config.tunnel_conf_path(s).name, "gaming-route.conf")

    def test_real_profiles_valid_and_no_fake_game_server(self):
        profiles = config.load_profiles()
        hosts = [t["host"] for p in profiles["profiles"].values() for t in p["targets"]]
        self.assertNotIn("172.65.217.212", hosts)
        for p in profiles["profiles"].values():
            for t in p["targets"]:
                self.assertTrue(t.get("label"), f"{t['name']} needs a label saying what it measures")

    def test_bad_target_rejected(self):
        p = self.write("p.json", {"profiles": {"x": {"targets": [{"name": "a", "host": "h", "method": "ftp"}]}}})
        with self.assertRaises(config.ConfigError):
            config.load_profiles(p)


class LogAnalysisTest(unittest.TestCase):
    def test_reads_all_schemas(self):
        lines = [
            {"timestamp": "2026-05-17T01:00:23", "route_mode": "direct",
             "targets": {"google_https": {"status": "ok", "avg": 20.0, "jitter": 1.0, "loss": 0.0}}},
            {"timestamp": "2026-05-16T00:45:28", "event_type": "measurement",
             "data": {"route": "direct", "measurement": {"status": "ok", "avg": 30.0, "jitter": 2.0, "loss": 0.0}}},
            {"timestamp": "2026-05-16T00:46:28", "event_type": "decision", "data": {"should_switch": False}},
            {"schema": 2, "type": "cycle", "timestamp": "2026-12-20T10:00:00", "results": [
                {"name": "cf", "method": "tcp", "path": "direct", "status": "ok", "p50": 15.0, "p95": 18.0,
                 "jitter": 1.5, "failure_pct": 0.0, "samples": [14.0, 15.0, 18.0, None]}]},
        ]
        f = Path(tempfile.mkdtemp()) / "mixed.jsonl"
        f.write_text("\n".join(json.dumps(x) for x in lines) + "\n\nnot json\n", encoding="utf-8")
        rep = log_analysis.analyze([f])
        self.assertEqual(rep["schemas"], [1, 2])
        self.assertEqual(rep["bad_lines"], 1)
        self.assertEqual(rep["decisions"]["total"], 1)
        self.assertEqual(rep["targets"]["cf [direct, tcp]"]["p95_ms"], 17.7)
        self.assertTrue(rep["targets"]["google_https [direct, tcp]"]["schema1"])
        self.assertIn("schema-1", log_analysis.format_report(rep))


if __name__ == "__main__":
    unittest.main()
