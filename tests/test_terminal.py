"""
Tests for the two terminal tools: the live dashboard and the baseline monitor.
Every probe and tunnel here is a CLEARLY LABELLED TEST MOCK, not a measurement.
"""

import contextlib
import io
import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

from rich.console import Console

from core import config
from engine import dashboard
from engine.service import Service
from monitor import network_monitor
from tests.test_engine import (JITTERY, PROFILES, STEADY, Clock, FakeNet, FakeSession, FakeTunnel, fake_agent,
                               make_probe, svc_settings)


def screen(snapshot):
    """What the dashboard would print, as plain text."""
    console = Console(width=160, file=io.StringIO(), color_system=None)
    console.print(dashboard.render(snapshot))
    return console.file.getvalue()


class DashboardTest(unittest.TestCase):
    def service(self, samples, **settings):
        self.clock = Clock()
        return Service(svc_settings(mode="recommend", **settings), PROFILES, clock=self.clock, probe=make_probe(samples),
                       tunnel=FakeTunnel(), session=FakeSession(), net=FakeNet(), agent=fake_agent,
                       log_dir=tempfile.mkdtemp())

    def test_before_the_first_measurement(self):
        text = screen(self.service(STEADY).snapshot())
        self.assertIn("Measuring", text)
        self.assertIn("Waiting for enough samples", text)

    def test_measured_paths_and_decision(self):
        svc = self.service(JITTERY)
        for _ in range(3):
            svc.step()
            self.clock.t += 30
        text = screen(svc.snapshot())
        self.assertIn("game", text)
        self.assertIn("33.0 ms", text)     # the median of JITTERY
        self.assertIn("estimated", text)   # an estimate is always labelled
        self.assertIn(svc.last_decision["reason"][:40], text)

    def test_dead_target_shows_as_failed_not_as_a_number(self):
        svc = self.service([None] * 5, vps_ready=False, server_endpoint="")
        svc.step()
        text = screen(svc.snapshot())
        self.assertIn("failed", text)
        self.assertIn("100%", text)
        self.assertIn("not configured", text)


class NetworkMonitorTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.use(network_monitor, "tunnel_manager", FakeTunnel("not_installed"))
        self.use(network_monitor, "probe_target", make_probe(STEADY))
        self.use(network_monitor.netinfo, "direct_source_ip", lambda name: "192.0.2.10")
        self.use(config, "LOG_DIR", self.dir)
        self.use(config, "load_settings", lambda: svc_settings(vps_ready=False, server_endpoint=""))
        self.use(config, "load_profiles", lambda: PROFILES)

    def use(self, owner, name, value):
        patch = mock.patch.object(owner, name, value)
        patch.start()
        self.addCleanup(patch.stop)

    def main(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = network_monitor.main(list(args))
        return code, out.getvalue()

    def test_run_writes_a_log_that_analyze_can_read(self):
        code, text = self.main("run", "--minutes", "0.0001", "--interval", "0.01")
        self.assertEqual(code, 0)
        self.assertIn("cycles logged", text)
        log = next(self.dir.glob("network_monitor_*.jsonl"))
        entry = json.loads(log.read_text(encoding="utf-8").splitlines()[0])
        self.assertEqual((entry["route"], entry["tunnel_state"], entry["direct_source_ip"]),
                         ("direct", "not_installed", "192.0.2.10"))
        self.assertEqual([r["path"] for r in entry["results"]], ["direct"])  # no tunnel, no relay numbers
        code, report = self.main("analyze", str(log))
        self.assertEqual(code, 0)
        self.assertIn("game", report)

    def test_relay_leg_only_when_the_tunnel_runs(self):
        settings, targets = svc_settings(), config.profile_targets(PROFILES, "t")
        paths = lambda: [r["path"] for r in network_monitor.run_cycle(settings, targets, None)["results"]]
        self.assertEqual(paths(), ["direct"])
        network_monitor.tunnel_manager.state = "running"
        self.assertEqual(paths(), ["direct", "tunnel"])

    def test_failed_target_is_printed_as_failed(self):
        self.use(network_monitor, "probe_target", make_probe([None] * 5))
        self.assertIn("FAILED", self.main("run", "--minutes", "0.0001", "--interval", "0.01")[1])

    def test_unknown_profile_is_a_message_not_a_crash(self):
        code, text = self.main("run", "--profile", "nope", "--minutes", "0.0001")
        self.assertEqual(code, 1)
        self.assertIn("[!]", text)

    def test_one_log_per_day(self):
        self.assertEqual(network_monitor.log_path(datetime(2026, 1, 2)).name, "network_monitor_20260102.jsonl")


if __name__ == "__main__":
    unittest.main()
