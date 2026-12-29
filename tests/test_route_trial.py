"""
Tests for the hop-by-hop route and "test a change". All replies here are CLEARLY LABELLED TEST MOCKS.
"""

import random
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from core import config
from telemetry import route, trial

GW, ISP, FAR, DEST = "192.168.1.1", "10.20.0.1", "8.8.4.4", "1.1.1.1"


class RouteTest(unittest.TestCase):
    def go(self, way, rounds=3):
        """way: {ttl: (ip, rtt)}; the destination answers every distance past its own, as it does for real."""
        end = max(way)
        probe = lambda dest, ttl: way.get(ttl) if ttl <= end else (way[end] if way[end][0] == dest else None)
        return route.run(DEST, probe=probe, rounds=rounds, pause=0, gateway=GW,
                         lookup=lambda ips: {FAR: "core1.example.net"})

    def test_delay_is_put_where_it_is_added(self):
        r = self.go({1: (GW, 2.0), 2: (ISP, 6.0), 4: (FAR, 26.0), 5: (DEST, 28.0)}, rounds=5)
        self.assertEqual([s["place"] for s in r["stops"]], ["router", "isp", "silent", "public", "target"])
        self.assertEqual([s["added_ms"] for s in r["stops"]], [2.0, 4.0, None, 20.0, 2.0])
        self.assertEqual(r["stops"][3]["name"], "core1.example.net")
        self.assertIn("20 of the 28 ms are added on the way to stop 4", r["summary"])

    def test_a_stop_that_only_answers_slowly_is_not_blamed(self):
        r = self.go({1: (GW, 2.0), 2: (ISP, 90.0), 3: (DEST, 12.0)})
        self.assertEqual(r["stops"][1]["delay_ms"], 12.0)
        self.assertEqual(sum(s["added_ms"] for s in r["stops"]), 12.0)

    def test_a_silent_server_ends_at_the_last_stop_that_answered(self):
        r = self.go({1: (GW, 2.0), 2: (ISP, 9.0)})
        self.assertEqual(len(r["stops"]), 2)
        self.assertIn("didn't answer", r["summary"])

    def test_nothing_answers(self):
        silent = route.run(DEST, probe=lambda d, t: None, rounds=1, pause=0, gateway=GW, lookup=lambda i: {})
        self.assertEqual(silent["stops"], [])

    def test_a_second_router_at_home_is_not_the_isp(self):
        r = self.go({1: (GW, 2.0), 2: ("192.168.7.1", 3.0), 3: (ISP, 6.0), 4: ("192.168.9.9", 7.0),
                     5: (DEST, 9.0)}, rounds=5)
        self.assertEqual([s["place"] for s in r["stops"]], ["router", "home", "isp", "isp", "target"])


class TrialTest(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        p = mock.patch.object(config, "LOG_DIR", Path(d.name) / "logs")
        p.start()
        self.addCleanup(p.stop)

    def add(self, name, samples):
        stats = trial.summarize(samples)
        return trial.run(name, lambda: {"connection": "x", "wifi_signal_pct": None, "router": None, "internet": stats,
                                        "parts": trial.part_means(samples)})

    def test_a_clear_difference_is_named(self):
        self.add("desk", [30.0, 34.0] * 30)
        r = self.add("cable", [20.0, 22.0] * 30)
        self.assertTrue(r["summary"].startswith("cable is better than desk: 21 ms on average against 32 ms"),
                        r["summary"])
        self.assertEqual([t["against_first"] for t in r["trials"]], [None, "better"])
        self.assertEqual(self.add("attic", [60.0] * 60)["trials"][2]["against_first"], "worse")

    def test_one_spike_does_not_make_a_result(self):
        self.add("desk", [20.0] * 59 + [90.0])
        self.assertIn("too close to call", self.add("cable", [19.9] * 30 + [20.1] * 30)["summary"])

    def test_the_same_line_rarely_looks_different(self):
        rnd = random.Random(7)
        parts = lambda: {"parts": trial.part_means([20 + rnd.expovariate(0.3) for _ in range(60)])}
        wrong = sum(trial.versus(parts(), parts()) != "same" for _ in range(2000))
        self.assertLess(wrong / 2000, 0.02)  # 1 in 126 expected

    def test_lost_replies_count_and_no_replies_are_refused(self):
        self.assertGreater(max(trial.part_means([20.0] * 59 + [None])), 100)
        with self.assertRaises(OSError):
            self.add("offline", [None] * 60)
        self.assertEqual(trial.load(), [])

    def test_the_first_test_is_kept_and_clear_starts_over(self):
        for i in range(trial.KEEP + 3):
            self.add(f"t{i}", [20.0] * 60)
        names = [t["name"] for t in trial.load()]
        self.assertEqual((names[0], names[-1], len(names)), ("t0", f"t{trial.KEEP + 2}", trial.KEEP))
        self.assertEqual(trial.clear()["trials"], [])

    def test_a_damaged_file_starts_over(self):
        self.add("desk", [20.0] * 60)
        trial._file().write_text("[{", encoding="utf-8")
        self.assertEqual(trial.load(), [])


if __name__ == "__main__":
    unittest.main()
