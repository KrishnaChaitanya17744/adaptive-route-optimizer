"""
Engine and service tests. Everything network/tunnel-related here is a CLEARLY LABELLED
TEST MOCK (FakeTunnel, fake_probe, ...): no real measurements are involved.
"""

import copy
import tempfile
import unittest

from core import config
from engine import route_engine
from engine.route_engine import RouteDecisionEngine
from engine.service import Service
from tunnel.tunnel_manager import TunnelError

KEY = "B" * 42 + "A="
STEADY = [30, 31, 30, 32, 31]
JITTERY = [30, 70, 28, 75, 33]


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def params(**kw):
    p = copy.deepcopy(config.DEFAULT_SETTINGS["engine"])
    p.update(kw)
    return p


class EngineTest(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.e = RouteDecisionEngine(params(), self.clock)
        self.e.sync_route("direct")

    def feed(self, direct, tunnel, n=3, step=30):
        for _ in range(n):
            if direct is not None:
                self.e.add_cycle("direct", direct)
            if tunnel is not None:
                self.e.add_cycle("tunnel", tunnel)
            self.clock.t += step

    def test_unsynced_engine_never_decides(self):
        e = RouteDecisionEngine(params(), self.clock)
        self.assertEqual(e.decide()["code"], "unsynced")

    def test_needs_samples_on_both_routes(self):
        self.feed(STEADY, None)
        self.assertEqual(self.e.decide()["code"], "insufficient_alternate")

    def test_jittery_direct_recommends_tunnel(self):
        self.feed(JITTERY, STEADY)
        d = self.e.decide()
        self.assertTrue(d["should_switch"])
        self.assertEqual(d["alternate"], "tunnel")

    def test_worse_tunnel_stays(self):
        self.feed(STEADY, [60, 62, 61, 60, 63])
        d = self.e.decide()
        self.assertFalse(d["should_switch"])
        self.assertEqual(d["code"], "acceptable")

    def test_small_advantage_below_threshold(self):
        self.feed([30, 31, 30, 31, 30], [28, 29, 28, 29, 28])
        self.assertEqual(self.e.decide()["code"], "acceptable")

    def test_cooldown_blocks_second_switch(self):
        self.feed(JITTERY, STEADY)
        self.e.record_switch("tunnel")
        self.feed(STEADY, JITTERY, n=1)
        self.assertEqual(self.e.decide()["code"], "cooldown")

    def test_stale_samples_ignored(self):
        self.feed(JITTERY, STEADY)
        self.clock.t += 10_000
        self.assertIn(self.e.decide()["code"], ("insufficient_current", "insufficient_alternate"))

    def test_all_failing_current_is_critical(self):
        self.feed([None] * 5, STEADY)
        d = self.e.decide()
        self.assertTrue(d["should_switch"])
        self.assertEqual(d["code"], "critical")

    def test_alternate_down_never_switches(self):
        self.feed(JITTERY, [None] * 5)
        self.assertEqual(self.e.decide()["code"], "alternate_down")

    def test_both_degraded_stays(self):
        self.feed(JITTERY, [30, 90, 25, 95, 30])
        d = self.e.decide()
        self.assertFalse(d["should_switch"])
        self.assertEqual(d["code"], "both_degraded")

    def test_demo_simulation_switches(self):
        self.assertTrue(route_engine.simulate_routing_decision()["should_switch"])


# ------------------------------------------------------------------- service with mocks
class FakeTunnel:
    """TEST MOCK of tunnel.tunnel_manager."""
    TunnelError = TunnelError

    def __init__(self, state="running", admin=True):
        self.state, self.admin, self.applied = state, admin, []
        self.fail_apply = False

    def service_state(self, s):
        return self.state

    def route_state(self, s, state=None):
        state = state or self.state
        return "tunnel" if state == "running" and (s["routing_mode"] == "full" or s["steered_prefixes"]) else "direct"

    def is_admin(self):
        return self.admin

    def health(self, s):
        return {"state": self.state, "healthy": True, "handshake_age_s": 10}

    def apply_route(self, s, target, prefixes=None):
        if self.fail_apply:
            raise TunnelError("mock failure")
        self.applied.append((target, prefixes))
        s["steered_prefixes"] = list(prefixes or []) if target == "tunnel" else []
        return target


class FakeSession:
    """TEST MOCK of engine.session."""

    def __init__(self, active=False):
        self.active = active

    def protected_activity(self, names):
        return []

    def session_active(self, rows, prefixes):
        return self.active, "mock session" if self.active else "none"


class FakeNet:
    def direct_source_ip(self, name):
        return "192.0.2.10"

    def processes(self):
        return {}


def make_probe(direct, relay_ok=True, tunnel_samples=STEADY):
    """TEST MOCK probe: returns canned samples per path."""
    from telemetry.stats import summarize

    def probe(target, cfg, source_ip=None, path="direct"):
        if target["method"] == "udp_echo":
            samples = [5.0] * 10 if relay_ok else [None] * 10
        else:
            samples = direct if path == "direct" else tunnel_samples
        r = {"name": target["name"], "host": target["host"], "method": target["method"],
             "role": target.get("role", "anchor"), "path": path, "ip": "203.0.113.7", "samples": samples,
             "errors": []}
        r.update(summarize(samples))
        r["status"] = "ok" if r["received"] else "failed"
        return r
    return probe


def fake_agent(*a, **kw):
    return [25.0, 26.0, 25.0, 26.0, 25.0]


PROFILES = {"profiles": {"t": {"targets": [
    {"name": "game", "host": "203.0.113.7", "port": 7000, "method": "tcp", "role": "app_endpoint", "label": "x"}],
    "processes": ["game.exe"]}}}


def svc_settings(**kw):
    s = config._merge(config.DEFAULT_SETTINGS, dict(vps_ready=True, server_endpoint="198.51.100.1:51820",
                                                    server_public_key=KEY, active_profile="t", mode="auto"))
    s["engine"]["decision_interval_s"] = 1
    return config.validate_settings(config._merge(s, kw))


class ServiceTest(unittest.TestCase):
    def make(self, settings=None, tunnel=None, session=None, direct=JITTERY, relay_ok=True):
        self.clock = Clock()
        self.tunnel = tunnel or FakeTunnel()
        return Service(settings or svc_settings(), PROFILES, clock=self.clock,
                       probe=make_probe(direct, relay_ok), tunnel=self.tunnel,
                       session=session or FakeSession(), net=FakeNet(), agent=fake_agent,
                       log_dir=tempfile.mkdtemp())

    def run_cycles(self, svc, n=3):
        out = None
        for _ in range(n):
            out = svc.step()
            self.clock.t += 30
        return out

    def test_no_vps_reports_unavailable_never_invents_tunnel(self):
        svc = self.make(settings=svc_settings(vps_ready=False, mode="recommend", server_endpoint=""))
        cycle, decision = self.run_cycles(svc)
        self.assertEqual(cycle["tunnel_status"], "unavailable: VPS not configured")
        self.assertTrue(all(r["path"] == "direct" for r in cycle["results"]))
        self.assertEqual(decision["code"], "insufficient_alternate")

    def test_unsteered_target_uses_labelled_estimate(self):
        svc = self.make(settings=svc_settings(mode="recommend"))
        cycle, _ = svc.step()
        est = [r for r in cycle["results"] if r["path"] == "tunnel" and r["name"] == "game"][0]
        self.assertTrue(est["estimated"])
        self.assertEqual(est["samples"][0], 30.0)  # 5 ms relay + 25 ms VPS->target
        self.assertIn("ESTIMATE", est["method_note"])

    def test_recommend_mode_does_not_apply(self):
        svc = self.make(settings=svc_settings(mode="recommend"))
        _, decision = self.run_cycles(svc)
        self.assertEqual(decision["action"], "recommend")
        self.assertEqual(self.tunnel.applied, [])

    def test_auto_applies_and_syncs_route(self):
        svc = self.make()
        _, decision = self.run_cycles(svc)
        self.assertEqual(decision["action"], "applied")
        self.assertEqual(self.tunnel.applied, [("tunnel", ["203.0.113.0/24"])])
        self.assertEqual(svc.engine.current_route, "tunnel")

    def test_session_active_defers(self):
        svc = self.make(session=FakeSession(active=True))
        _, decision = self.run_cycles(svc)
        self.assertEqual(decision["action"], "deferred")
        self.assertEqual(self.tunnel.applied, [])

    def test_auto_without_admin_is_blocked(self):
        svc = self.make(tunnel=FakeTunnel(admin=False))
        _, decision = self.run_cycles(svc)
        self.assertEqual(decision["action"], "blocked")

    def test_apply_failure_reported_and_route_resynced(self):
        t = FakeTunnel()
        t.fail_apply = True
        svc = self.make(tunnel=t)
        _, decision = self.run_cycles(svc)
        self.assertEqual(decision["action"], "failed")
        self.assertEqual(svc.engine.current_route, "direct")

    def test_route_read_from_os_at_start(self):
        svc = self.make(settings=svc_settings(steered_prefixes=["203.0.113.7/32"], mode="recommend"))
        svc.step()
        self.assertEqual(svc.engine.current_route, "tunnel")

    def test_relay_dead_falls_back_to_direct(self):
        svc = self.make(settings=svc_settings(steered_prefixes=["203.0.113.7/32"]), relay_ok=False, direct=STEADY)
        svc.step()
        self.assertEqual(svc.engine.current_route, "tunnel")  # one bad cycle is not enough
        svc.step()
        fb = [e["data"] for e in svc.events if e["kind"] == "fallback"][0]
        self.assertEqual(fb["action"], "applied")
        self.assertEqual(svc.engine.current_route, "direct")

    def test_manual_switch_respects_gate_unless_forced(self):
        svc = self.make(settings=svc_settings(mode="off"), session=FakeSession(active=True))
        svc.step()
        self.assertEqual(svc.manual_switch("tunnel")["action"], "deferred")
        self.assertEqual(svc.manual_switch("tunnel", force=True)["action"], "applied")
        self.assertEqual(svc.manual_switch("tunnel")["action"], "none")
        with self.assertRaises(ValueError):
            svc.manual_switch("sideways")

    def test_snapshot_is_json_serialisable(self):
        import json
        svc = self.make(settings=svc_settings(mode="recommend"))
        self.run_cycles(svc, 1)
        json.dumps(svc.snapshot())


if __name__ == "__main__":
    unittest.main()
