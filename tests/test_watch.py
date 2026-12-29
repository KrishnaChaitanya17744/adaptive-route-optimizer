"""
Tests for the lag watch. Every row here is a CLEARLY LABELLED TEST MOCK, not a measurement.
"""

import json
import tempfile
import time
import unittest
from pathlib import Path

from engine import watch


def rows(n=200, **changes):
    """n steady seconds; changes maps a second to the values that differ in it."""
    out = [{"t": float(i), "n": 20.0 + i % 2, "r": 3.0, "i": 8.0, "d": 0.2, "u": 0.1, "w": 80} for i in range(n)]
    for key, values in changes.items():
        out[int(key[1:])].update(values)
    return out


def causes(r):
    return [m["cause"] for m in watch.find_moments(r)]


class CauseTest(unittest.TestCase):
    def test_steady_line_has_no_moments(self):
        self.assertEqual(watch.find_moments(rows()), [])
        self.assertEqual(watch.find_moments([]), [])

    def test_each_segment_is_blamed(self):
        self.assertEqual(causes(rows(s100={"n": 90.0, "i": 75.0, "r": 70.0})), ["local"])
        self.assertEqual(causes(rows(s100={"n": 90.0, "i": 75.0})), ["isp"])
        self.assertEqual(causes(rows(s100={"n": 90.0})), ["beyond"])
        self.assertEqual(causes(rows(s100={"n": 90.0, "d": 80.0})), ["busy"])

    def test_router_spike_alone_is_not_lag(self):
        self.assertEqual(causes(rows(s100={"r": 200.0})), [])

    def test_silent_hops_are_never_blamed(self):
        r = rows(s100={"n": 90.0})
        for x in r:
            x["i"] = None
        self.assertEqual(causes(r), ["past"])
        for x in r:
            x["r"] = None
        self.assertEqual(causes(r), ["unknown"])

    def test_isp_hop_not_found_yet_is_not_a_lost_reply(self):
        r = rows(s30={"n": 90.0}, s100={"n": 90.0})
        for x in r[:40]:
            del x["i"]
        self.assertEqual(causes(r), ["past", "beyond"])

    def test_every_known_cause_says_what_to_try(self):
        for cause in set(watch.CAUSES) - {"unknown"}:
            self.assertTrue(watch.advice({cause: 2, "unknown": 1}, True), cause)
        self.assertIn("cable", watch.advice({"local": 1}, True))
        self.assertNotIn("closer", watch.advice({"local": 1}, False))  # no Wi-Fi advice on a cable
        self.assertIsNone(watch.advice({}, True))

    def test_steady_download_is_not_blamed_for_every_spike(self):
        r = rows(s100={"n": 90.0})
        for x in r:
            x["d"] = 25.0
        self.assertEqual(causes(r), ["beyond"])

    def test_neighbouring_seconds_are_one_moment(self):
        found = watch.find_moments(rows(s100={"n": 90.0}, s102={"n": None}, s150={"n": 60.0}))
        self.assertEqual([(m["start"], m["end"], m["lost"]) for m in found], [(100.0, 102.0, 1), (150.0, 150.0, 0)])

    def test_total_outage_has_lost_replies_and_no_crash(self):
        r = rows(40)
        for x in r:
            x["n"] = None
        self.assertEqual(watch.find_moments(r)[0]["lost"], 40)


class LiveMomentsTest(unittest.TestCase):
    def test_short_way_finds_the_same_as_the_whole_session(self):
        spike, lost = {"n": 90.0}, {"n": None}
        r = rows(700, s100=spike, s299=spike, s301=spike, s330=spike, s400=lost, s599=lost, s600=lost,
                 s602={"n": 90.0, "r": 80.0}, s640={"n": 90.0, "i": 80.0})
        for n in range(1, 700):  # wherever the last full pass stopped, also in the middle of a moment
            for upto in (n, min(700, n + 1), min(700, n + watch.SETTLE_ROWS - 1)):
                self.assertEqual(watch.find_new_moments(r[:upto], watch.find_moments(r[:n]), n),
                                 watch.find_moments(r[:upto]), (n, upto))


class MarkTest(unittest.TestCase):
    def test_verdicts(self):
        r = rows(s100={"n": 90.0, "i": 75.0, "r": 70.0})
        found = watch.find_moments(r)
        self.assertIn("Wi-Fi or router", watch.judge_mark(105, found, r)["text"])
        self.assertIs(watch.judge_mark(160, found, r)["network"], False)
        self.assertIsNone(watch.judge_mark(900, found, r)["network"])


class PatternTest(unittest.TestCase):
    def test_regular_and_irregular(self):
        self.assertIn("60 s", watch.find_pattern([{"start": 60.0 * k} for k in range(8)]))
        self.assertIsNone(watch.find_pattern([{"start": float(k)} for k in (0, 15, 100, 130, 400, 410, 900)]))


class FakeSampler:
    """TEST MOCK of watch.Sampler."""

    def sample(self, tick):
        return rows(1)[0] | {"t": 0}

    def close(self):
        pass


class SessionFileTest(unittest.TestCase):
    def test_file_round_trip(self):
        d = Path(tempfile.mkdtemp())
        body = [{"id": "20261228_100000", "app": "x.exe", "target": "t", "started": "2026-12-28T10:00:00"},
                *rows(s100={"n": 90.0}), {"mark": 105.0}]
        (d / "20261228_100000.jsonl").write_text("\n".join(map(json.dumps, body)) + '\n{"t": 9', encoding="utf-8")
        s = watch.load(d, "20261228_100000")
        self.assertEqual((len(s["moments"]), s["marks"][0]["network"]), (1, True))
        self.assertLessEqual(len(s["timeline"]), watch.BUCKETS)
        self.assertEqual(max(b["n"] for b in s["timeline"]), 90.0)
        self.assertEqual(len(watch.recent(d)), 1)
        self.assertIsNone(watch.load(d, "../../settings"))

    def test_watch_lifecycle(self):
        ended, d = [], Path(tempfile.mkdtemp())
        w = watch.LagWatch(d, FakeSampler, ended.append, interval=0.01)
        self.assertIsNone(w.mark())
        w.start("x.exe", "t")
        time.sleep(0.3)
        self.assertTrue(w.live()["rows"])
        self.assertEqual(watch.recent(d, w.writing()), [])
        self.assertIs(w.mark()["network"], False)
        w.stop()
        self.assertEqual((ended, list(d.glob("*"))), ([], []))  # under 30 s: not kept
        old, watch.MIN_SESSION_S = watch.MIN_SESSION_S, 0
        try:
            w.start("x.exe", "t")
            time.sleep(0.3)
            w.mark()
            w.stop()
        finally:
            watch.MIN_SESSION_S = old
        self.assertEqual((ended[0]["app"], len(ended[0]["marks"])), ("x.exe", 1))
        self.assertEqual(w.live(), {"active": False})
        self.assertEqual((w.rows, w.marks), ([], []))  # on disk, so not kept in memory


class FollowAppsTest(unittest.TestCase):
    def test_start_stop_and_your_stop_holds_until_the_app_closes(self):
        from tests.test_engine import ServiceTest
        svc = ServiceTest().make()
        svc.watch.make_sampler, svc.watch.interval = FakeSampler, 0.01
        svc._follow_apps({"game.exe"})
        self.assertEqual(svc.watch.app, "game.exe")
        svc.stop_watch()
        svc._follow_apps({"game.exe"})
        self.assertIsNone(svc.watch.app)
        svc._follow_apps(set())
        svc._follow_apps({"game.exe"})
        self.assertEqual(svc.watch.app, "game.exe")
        svc._follow_apps(set())
        self.assertIsNone(svc.watch.app)
        svc.start_watch()  # by hand: stays without an app, gives way to one
        svc._follow_apps(set())
        self.assertEqual(svc.watch.app, watch.MANUAL)
        svc._follow_apps({"game.exe"})
        self.assertEqual(svc.watch.app, "game.exe")
        svc.settings["lag_watch"] = False
        svc._follow_apps({"game.exe"})
        self.assertIsNone(svc.watch.app)


if __name__ == "__main__":
    unittest.main()
