"""
Tests for the VISION follow-ups: per-target statistics, dead-target handling, network
changes, alerts, fault localisation, session report and replay. Sample data here is a
CLEARLY LABELLED TEST MOCK, not real measurements.
"""

import json
import tempfile
import unittest
from pathlib import Path

from engine import replay as replay_mod
from engine.service import comparison_series
from monitor import report
from telemetry import fault
from telemetry.stats import summarize, summarize_series
from tests.test_engine import Clock, FakeNet, FakeSession, FakeTunnel, make_probe, params, svc_settings
from engine.service import Service


class PerTargetStatsTest(unittest.TestCase):
    def test_two_steady_targets_have_no_jitter(self):
        # pooled, the 15 -> 19 ms step between targets would read as ~4 ms of jitter
        s = summarize_series({"a": [15.0] * 5, "b": [19.0] * 5})
        self.assertEqual(s["jitter"], 0.0)
        self.assertGreater(summarize([15.0] * 5 + [19.0] * 5)["jitter"], 0)
        self.assertEqual(s["p95"], 17.0)
        self.assertEqual(s["sent"], 10)

    def test_failures_count_across_targets(self):
        s = summarize_series({"a": [10.0, None], "b": [None, None]})
        self.assertEqual(s["failure_pct"], 75.0)
        self.assertEqual(s["p50"], 10.0)


class DeadTargetTest(unittest.TestCase):
    def r(self, name, samples):
        return {"name": name, "role": "anchor", "path": "direct", "samples": samples}

    def test_dead_target_left_out_when_another_answers(self):
        excluded = []
        out = comparison_series([self.r("a", [10.0, 11.0]), self.r("b", [None, None])], {"anchor"}, "direct", excluded)
        self.assertEqual(list(out), ["a"])
        self.assertEqual(excluded, ["direct:b"])

    def test_total_outage_is_kept(self):
        out = comparison_series([self.r("a", [None]), self.r("b", [None])], {"anchor"}, "direct", [])
        self.assertEqual(set(out), {"a", "b"})


class NetSeq(FakeNet):
    def __init__(self, ips):
        self.ips = list(ips)

    def direct_source_ip(self, name):
        return self.ips.pop(0) if len(self.ips) > 1 else self.ips[0]


def service(direct, net=None, **settings):
    clock = Clock()
    svc = Service(svc_settings(vps_ready=False, mode="recommend", **settings),
                  {"profiles": {"t": {"targets": [
                      {"name": "a", "host": "203.0.113.7", "port": 443, "method": "tcp", "label": "x"}]}}},
                  clock=clock, probe=make_probe(direct), tunnel=FakeTunnel(state="not_installed"),
                  session=FakeSession(), net=net or FakeNet(), agent=None, log_dir=tempfile.mkdtemp())
    return svc, clock


def kinds(svc):
    return [e["kind"] for e in svc.events]


class NetworkChangeTest(unittest.TestCase):
    def test_new_network_restarts_window(self):
        svc, clock = service([30.0] * 5, net=NetSeq(["192.168.1.5", "192.168.1.5", "192.168.43.2"]))
        for _ in range(3):
            svc.step()
            clock.t += 30
        self.assertEqual(kinds(svc).count("network_change"), 1)
        self.assertEqual(svc.engine.routes["direct"].cycle_count(), 1)


class AlertTest(unittest.TestCase):
    def test_alert_once_when_degraded_without_vps(self):
        svc, clock = service([30.0, 90.0, 25.0, 95.0, 30.0])  # TEST MOCK: jitter far above 20 ms
        for _ in range(4):
            svc.step()
            clock.t += 61
        alerts = [e["data"] for e in svc.events if e["kind"] == "alert"]
        self.assertEqual(len(alerts), 1)
        self.assertEqual(alerts[0]["state"], "degraded")

    def test_steady_path_never_alerts(self):
        svc, clock = service([30.0, 31.0, 30.0, 31.0, 30.0])
        for _ in range(4):
            svc.step()
            clock.t += 61
        self.assertNotIn("alert", kinds(svc))


TRACERT = """
Tracing route to 1.1.1.1 over a maximum of 6 hops

  1     3 ms     5 ms     2 ms  192.168.68.1
  2     4 ms     2 ms     3 ms  192.168.29.1
  3     *        *        *     Request timed out.
  4     9 ms     5 ms     5 ms  10.8.168.1
  5    <1 ms     6 ms     7 ms  172.16.5.10
"""


def stats(samples):
    return summarize(samples)


class FaultTest(unittest.TestCase):
    def test_parse_and_pick_isp_hop(self):
        hops = fault.parse_tracert(TRACERT)
        self.assertEqual(hops[0], (1, "192.168.68.1"))
        self.assertEqual(len(hops), 4)
        self.assertEqual(fault.pick_isp_hop(hops, "192.168.68.1"), "10.8.168.1")

    def test_blames_first_bad_segment_that_stays_bad(self):
        good, bad = stats([5.0] * 10), stats([5.0, None, None, 40.0, None, 5.0, None, 5.0, None, None])
        self.assertEqual(fault.classify([("local", bad), ("isp", bad), ("internet", bad)], 90)[0], "local")
        self.assertEqual(fault.classify([("local", good), ("isp", bad), ("internet", bad)], 90)[0], "isp")
        self.assertEqual(fault.classify([("local", good), ("isp", good), ("internet", bad)], 90)[0], "internet")

    def test_slow_router_with_good_hops_after_is_not_blamed(self):
        good, bad = stats([5.0] * 10), stats([None] * 10)
        self.assertEqual(fault.classify([("local", bad), ("isp", good), ("internet", good)], 90)[0], "none")

    def test_weak_wifi_is_local(self):
        good = stats([5.0] * 10)
        self.assertEqual(fault.classify([("local", good), ("isp", good), ("internet", good)], 25)[0], "local")


def write_log(lines):
    f = Path(tempfile.mkdtemp()) / "service_20261221.jsonl"
    f.write_text("\n".join(json.dumps(x) for x in lines) + "\n", encoding="utf-8")
    return f


def cycle(ts, samples):
    return {"schema": 2, "type": "cycle", "timestamp": ts, "comparison_roles": ["anchor"],
            "results": [{"name": "a", "path": "direct", "method": "tcp", "role": "anchor", "samples": samples}]}


class ReportAndReplayTest(unittest.TestCase):
    def setUp(self):
        self.log = write_log([cycle(f"2026-12-21T10:00:{i * 10:02d}", [20.0, 21.0, 60.0, None, 20.0]) for i in range(5)]
                             + [{"schema": 2, "type": "network_change", "timestamp": "2026-12-21T10:01:00",
                                 "from_ip": "a", "to_ip": "b"}])

    def test_report_counts_spikes_and_failures(self):
        rep = report.build([self.log])
        t = rep["targets"][0]
        self.assertEqual((t["samples"], t["failed"], t["spikes"]), (25, 5, 5))
        self.assertEqual(len(rep["network_changes"]), 1)
        self.assertIn("| a | direct |", report.to_markdown(rep))

    def test_replay_is_labelled_and_flags_critical(self):
        res = replay_mod.replay([self.log], params(min_samples=2, decision_interval_s=10))
        self.assertIn("REPLAY", res["label"])
        self.assertEqual(res["cycles"], 5)
        self.assertGreater(res["critical_decisions"], 0)  # 20% failures > 2% limit
        self.assertEqual(res["would_switch"], [])  # no tunnel data recorded


if __name__ == "__main__":
    unittest.main()


class FailbackAndDnsTest(unittest.TestCase):
    def test_fallback_forgets_relay_history(self):
        from tests.test_engine import ServiceTest, STEADY, svc_settings as ss
        t = ServiceTest()
        svc = t.make(settings=ss(steered_prefixes=["203.0.113.7/32"]), relay_ok=False, direct=STEADY)
        svc.engine.add_cycle("tunnel", {"x": [5.0] * 5}, svc.clock())  # TEST MOCK: old good relay data
        svc.step()
        svc.step()
        self.assertEqual(svc.engine.current_route, "direct")
        self.assertEqual(svc.engine.routes["tunnel"].cycle_count(), 0)

    def test_dns_only_in_full_mode(self):
        from core import config
        from tunnel import wgconf
        s = config._merge(config.DEFAULT_SETTINGS, {})
        self.assertNotIn("DNS", wgconf.client_conf(s, "k"))
        s["routing_mode"] = "full"
        self.assertIn("DNS = 1.1.1.1", wgconf.client_conf(s, "k"))


class BufferbloatGradeTest(unittest.TestCase):
    def test_grades(self):
        from telemetry import bufferbloat
        self.assertEqual(bufferbloat.grade(2)[0], "A")
        self.assertEqual(bufferbloat.grade(20)[0], "B")
        self.assertEqual(bufferbloat.grade(80)[0], "C")
        self.assertEqual(bufferbloat.grade(400)[0], "D")
        self.assertEqual(bufferbloat.grade(None)[0], "?")
        idle, calm, slow, dead = (dict(p50=a, p95=b, sent=9)
                                  for a, b in ((15.0, 20.0), (17.0, 24.0), (90.0, 200.0), (None, None)))
        self.assertEqual(bufferbloat.verdict(idle, [("downloading", calm), ("uploading", calm)])[0], "A")
        letter, text, extra, _ = bufferbloat.verdict(idle, [("downloading", calm), ("uploading", slow)])
        self.assertEqual((letter, extra), ("C", 75.0))
        self.assertIn("uploading", text)
        self.assertEqual(bufferbloat.verdict(idle, [("downloading", calm), ("uploading", dead)])[0], "D")
        self.assertEqual(bufferbloat.verdict(idle, [("downloading", calm), ("uploading", dead | {"sent": 0})])[0], "A")
        self.assertEqual(bufferbloat.verdict(dead, [("downloading", dead), ("uploading", dead)])[0], "?")


class RelayAdviceAndAppWatchTest(unittest.TestCase):
    def test_relay_only_helps_beyond_the_isp(self):
        from telemetry import fault
        self.assertFalse(fault.advice("local")["relay_helps"])
        self.assertFalse(fault.advice("isp")["relay_helps"])
        self.assertTrue(fault.advice("internet")["relay_helps"])
        self.assertIsNone(fault.advice("none")["relay_helps"])

    def test_app_start_and_stop_events(self):
        from tests.test_engine import ServiceTest, svc_settings as ss
        t = ServiceTest()
        svc = t.make(settings=ss(mode="recommend", protected_processes=["game.exe"]))
        svc.net.processes = lambda: {7: "game.exe"}  # TEST MOCK: a protected game that is running
        t.run_cycles(svc, 4)
        apps = [e["data"] for e in svc.events if e["kind"] == "app"]
        self.assertEqual([(a["app"], a["state"]) for a in apps], [("game", "started")])
        self.assertIn("typical", apps[0]["reason"])
        self.assertIn("game.exe", svc.protected_processes())
        svc.net.processes = dict
        svc.check_apps()
        svc.stop()
        self.assertEqual([e["data"]["state"] for e in svc.events if e["kind"] == "app"], ["started", "stopped"])
