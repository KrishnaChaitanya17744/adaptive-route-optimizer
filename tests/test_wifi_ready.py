"""
Tests for the Wi-Fi check, "Ready to play" and channel changes in the lag watch.
Every network and reply here is a CLEARLY LABELLED TEST MOCK, not a measurement.
"""

import time
import unittest

from engine import watch
from telemetry import fault, probes, ready, wifi
from telemetry.stats import answers_late
from tests.test_watch import rows

STEADY = {"sent": 25, "received": 25, "p50": 3.0, "p95": 6.0}
NET = {"sent": 25, "received": 25, "p50": 18.0, "p95": 24.0}
SHAKY = {"sent": 25, "received": 23, "p50": 54.0, "p95": 282.0}
LATE = {"sent": 25, "received": 22, "p50": 315.0, "p95": 731.0}  # a router slower than the internet behind it


def ie(kind, *body):
    return bytes([kind, len(body), *body])


def ap(name="home", last=1, dbm=-50, mhz=5220, raw=b""):
    return wifi.describe(name, bytes([2, last, last, last, last, 0]), dbm, mhz, raw)


class BeaconTest(unittest.TestCase):
    def test_channels_and_widths(self):
        self.assertEqual([wifi.channel_of(m) for m in (2412, 2437, 2484, 5180, 5825, 5955, 6115)],
                         [("2.4 GHz", 1), ("2.4 GHz", 6), ("2.4 GHz", 14), ("5 GHz", 36), ("5 GHz", 165),
                          ("6 GHz", 1), ("6 GHz", 33)])
        spans = {ie(61, 44, 0): (5210, 5230), ie(61, 44, 3): (5190, 5230), ie(61, 36, 1): (5210, 5250),
                 ie(192, 1, 42, 0): (5170, 5250), ie(192, 1, 42, 50): (5170, 5330),
                 ie(192, 0, 0, 0) + ie(61, 44, 3): (5190, 5230)}
        for raw, want in spans.items():
            self.assertEqual(wifi.span(5220, wifi.elements(raw)), want, raw)

    def test_load_and_cut_off_beacons(self):
        n = ap(raw=ie(0, 104) + ie(11, 34, 0, 158, 0, 0))
        self.assertEqual((n["devices"], n["busy_pct"]), (34, 62))
        self.assertIsNone(ap(raw=ie(11, 34, 0))["busy_pct"])
        self.assertEqual(wifi.elements(bytes([192, 5, 1])), {})
        self.assertEqual(wifi.elements(b""), {})


class JudgeTest(unittest.TestCase):
    def verdict(self, mine, *others, router=STEADY, net=NET):
        return wifi.judge(mine, [mine, *others], router, net)

    def test_the_first_cause_that_applies(self):
        wide = ie(192, 1, 42, 0)
        cases = [
            (self.verdict(ap(dbm=-78)), False, "weak"),
            (self.verdict(ap(mhz=2437), ap(last=2, dbm=-60)), False, "also on 5 GHz"),
            (self.verdict(ap(mhz=2437), ap(last=2, dbm=-80)), True, "on 2.4 GHz"),
            (self.verdict(ap(raw=ie(11, 9, 0, 200, 0, 0))), False, "crowded"),
            (self.verdict(ap(raw=wide), *(ap("x", i, -70, 5180) for i in (2, 3, 4))), False, "3 other access points"),
            (self.verdict(ap(), router={**STEADY, "received": 22, "p95": 84.0}), False, "your router's replies"),
            (self.verdict(ap(), router=LATE, net=SHAKY), False, "from the internet"),
            (self.verdict(ap(), router=LATE), True, "looks fine"),
            (self.verdict(ap()), True, "looks fine"),
            (self.verdict(ap(), router=None), True, "looks fine"),
        ]
        for (ok, summary, advice), want_ok, words in cases:
            self.assertEqual(ok, want_ok, summary)
            self.assertIn(words, summary)
            self.assertTrue(advice)

    def test_who_really_shares_the_channel(self):
        mine = ap(raw=ie(192, 1, 42, 0))
        same_box = {**ap("guest"), "bssid": bytes([6, 1, 1, 1, 1, 9])}
        quiet, elsewhere, real = ap("a", 2, -90, 5180), ap("b", 3, -60, 5745), ap("c", 4, -70, 5180)
        self.assertEqual(wifi.sharing(mine, [mine, same_box, quiet, elsewhere, real]), 1)


class ReadyTest(unittest.TestCase):
    def judge(self, mbps=0.1, signal=90, router=STEADY, internet=None):
        return ready.judge({"internet": internet or {"sent": 30, "received": 30, "p50": 18.0, "p95": 25.0},
                            "router": router, "wifi_signal_pct": signal}, mbps)

    def test_verdicts(self):
        bad = {"sent": 30, "received": 26, "p50": 60.0, "p95": 300.0}
        self.assertIn("too late to tell", self.judge(router=LATE, internet=SHAKY)["summary"])
        self.assertTrue(self.judge(router=LATE)["ready"])
        off = {"sent": 30, "received": 0, "p50": None, "p95": None}
        self.assertEqual((self.judge()["ready"], self.judge()["summary"]), (True, "Good to go"))
        self.assertIn("downloads", self.judge(mbps=40)["summary"])
        self.assertIn("closer", self.judge(signal=30)["summary"])
        self.assertIn("Wi-Fi or router", self.judge(router=bad, internet=bad)["summary"])
        self.assertIn("past your router", self.judge(internet=bad)["summary"])
        self.assertIn("offline", self.judge(router=off, internet=off)["summary"])

    def test_what_is_unknown_is_left_out(self):
        silent = {"sent": 30, "received": 0, "p50": None, "p95": None}
        for router in (None, silent):  # no router found, or one that ignores pings
            r = self.judge(mbps=None, signal=None, router=router)
            self.assertEqual((r["ready"], [c["key"] for c in r["checks"]]), (True, ["internet"]))


class LateRouterTest(unittest.TestCase):
    """A router that answers pings late is not the reason for the lag behind it."""

    def test_lag_watch(self):
        r = rows(300, s150={"n": 180.0, "r": 400.0})
        self.assertEqual(watch.find_moments(r)[0]["cause"], "local")
        for i, row in enumerate(r):
            row["r"] = 300.0 if i % 5 == 0 or i == 150 else 3.0
        self.assertEqual(watch.find_moments(r)[0]["cause"], "unknown")

    def test_losing_as_much_as_everything_behind_it_is_a_bad_link(self):
        lossy = {"sent": 30, "received": 20, "p50": 40.0, "p95": 300.0}
        self.assertFalse(answers_late(lossy, {**lossy, "p50": 60.0}))
        self.assertTrue(answers_late(lossy, {**lossy, "received": 30}))
        r = rows(300)
        for i, row in enumerate(r):
            if i % 3 == 0:
                row.update(n=None, r=None, i=None)
        self.assertEqual({m["cause"] for m in watch.find_moments(r)}, {"local"})

    def test_check_the_path(self):
        full = lambda s: {**s, "jitter": 90.0, "failure_pct": 100 * (1 - s["received"] / s["sent"])}
        verdict = lambda local, isp, net: fault.classify(
            [("local", full(local)), ("isp", isp), ("internet", full(net))], 90)[0]
        self.assertEqual(verdict(LATE, None, SHAKY), "unclear")
        good_isp = full({**SHAKY, "received": 25, "p50": 12.0}) | {"jitter": 1.0}  # its replies crossed the same Wi-Fi
        self.assertEqual(verdict(LATE, good_isp, SHAKY), "internet")
        self.assertIsNone(fault.advice("unclear")["relay_helps"])
        self.assertEqual(verdict(SHAKY, None, LATE), "local")
        silent = {"sent": 25, "received": 0, "p50": None, "p95": None, "jitter": None, "failure_pct": 100.0}
        self.assertEqual(fault.classify([("local", silent), ("isp", None), ("internet", silent)], 90)[0], "local")

    def test_a_slow_line_takes_no_longer_to_test(self):
        def slow(ip, timeout):
            time.sleep(0.3)
            return 300.0, None
        started = time.perf_counter()
        got = probes.icmp_rounds(["a", "b"], 10, 0.05, rtt=slow)
        self.assertEqual(got, [[300.0] * 10] * 2)
        self.assertLess(time.perf_counter() - started, 1.5)  # one after another it would be 3 s


class ChannelTest(unittest.TestCase):
    def test_lag_while_moving_between_access_points(self):
        r = rows(300, s150={"n": 180.0, "r": 160.0})
        for i, row in enumerate(r):
            row["c"] = 44 if i < 150 else 149
        moments = watch.find_moments(r)
        self.assertIn("moved from channel 44 to 149", moments[0]["text"])
        self.assertIn("once, and it lagged once", watch.wifi_moves(r, moments))
        self.assertEqual(watch.find_new_moments(r, [], 100), moments)

    def test_quiet_moves_and_older_sessions(self):
        r = rows(100)
        self.assertIsNone(watch.wifi_moves(r, []))  # sessions from before channels were noted
        r[10]["c"], r[50]["c"] = 44, 149
        self.assertIn("without any lag", watch.wifi_moves(r, watch.find_moments(r)))

    def test_silent_router_is_still_blamed_when_the_radio_was_away(self):
        r = rows(300, s150={"n": None})
        for i, row in enumerate(r):
            row.update(r=None, c=1 if i < 151 else 6)
        self.assertEqual(watch.find_moments(r)[0]["cause"], "local")


if __name__ == "__main__":
    unittest.main()
