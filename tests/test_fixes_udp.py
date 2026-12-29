"""
Tests for "What would fix your lag" and the UDP check.
Every session and reply here is a CLEARLY LABELLED TEST MOCK, not a measurement.
"""

import socket
import struct
import threading
import unittest

from engine import fixes, watch
from telemetry import udp


def session(seconds=3600, **by_cause):
    return {"seconds": seconds, "by_cause": by_cause}


class FixesTest(unittest.TestCase):
    def test_no_verdict_before_there_is_enough(self):
        self.assertFalse(fixes.rank([])["ready"])
        early = fixes.rank([session(1800, local=30)])
        self.assertEqual((early["ready"], early["fixes"], early["relay"]), (False, [], None))
        self.assertIn("30 of 60 minutes", early["summary"])
        self.assertIn("needs no fixing", fixes.rank([session(7200, beyond=2)])["summary"])

    def test_home_trouble_means_no_relay(self):
        r = fixes.rank([session(local=6, busy=2), session(local=3, beyond=1)])
        self.assertEqual([f["key"] for f in r["fixes"]][:2], ["home", "traffic"])
        self.assertIn("9 of your 12", r["summary"])
        self.assertIn("Don't pay for a relay", r["relay"])
        self.assertIn("1 of 12", r["relay"])

    def test_trouble_past_the_isp_is_worth_a_relay(self):
        r = fixes.rank([session(beyond=8, local=2)])
        self.assertEqual(r["fixes"][0]["key"], "relay")
        self.assertIn("worth trying: 8 of 10", r["summary"])
        self.assertIsNone(r["relay"])  # not said twice
        self.assertNotIn("cost less", r["summary"])
        self.assertIn("cost less", fixes.rank([session(beyond=6, local=5)])["summary"])

    def test_untraced_lag_only_widens_the_range(self):
        r = fixes.rank([session(unknown=6, past=2, beyond=2)])
        relay = next(f for f in r["fixes"] if f["key"] == "relay")
        self.assertEqual((relay["sure"], relay["most"]), (2, 10))
        self.assertIn("2 to 10 of 10", r["relay"])
        self.assertIn("couldn't be traced", r["summary"])

    def test_every_cause_is_somebodys_job(self):
        covered = {c for _, _, cause, maybe in fixes.FIXES for c in (cause, *maybe)}
        self.assertEqual(covered, set(watch.CAUSES))


def reply(tid, port, kind=0x0101):
    attr = struct.pack("!HHBBHI", 0x0020, 8, 0, 1, port ^ (udp.COOKIE >> 16), 0)
    other = struct.pack("!HH3sx", 0x8022, 3, b"abc")  # an odd-sized attribute first, to test the padding
    return struct.pack("!HHI", kind, len(other + attr), udp.COOKIE) + tid + other + attr


class StunTest(unittest.TestCase):
    def test_parse(self):
        tid = b"x" * 12
        self.assertEqual(udp.parse(reply(tid, 54321), tid), 54321)
        self.assertIsNone(udp.parse(reply(b"y" * 12, 54321), tid))   # somebody else's reply
        self.assertIsNone(udp.parse(reply(tid, 1, kind=0x0111), tid))  # an error reply
        self.assertIsNone(udp.parse(b"short", tid))
        self.assertEqual(udp.parse(reply(tid, 1)[:20], tid), 0)

    def test_real_sockets_on_this_pc(self):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as server:
            server.bind(("127.0.0.1", 0))
            server.settimeout(5)

            def answer():
                for _ in range(2):
                    data, sender = server.recvfrom(100)
                    server.sendto(b"noise", sender)
                    server.sendto(reply(data[8:20], sender[1]), sender)

            t = threading.Thread(target=answer)
            t.start()
            place = server.getsockname()
            self.assertTrue(udp.same_port([place, place]))
            t.join()
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as client:
                self.assertIsNone(udp.ask(client, *place, timeout=0.05)[0])  # nobody answers any more


class UdpVerdictTest(unittest.TestCase):
    def check(self, stun, ping, same=True):
        return udp.run(resolve=lambda h: h, stun=lambda ip, port: stun, icmp=lambda ip, t: (ping, None),
                       nat=lambda places: same, rounds=10, pause=0)

    def test_blocked_is_not_the_same_as_offline(self):
        blocked = self.check(None, 20.0, None)
        self.assertFalse(blocked["works"])
        self.assertIn("block", blocked["summary"])
        self.assertIn("online?", self.check(None, None, None)["summary"])

    def test_compared_with_ping(self):
        self.assertIn("fair guide", self.check(20.0, 20.0)["summary"])
        self.assertIn("does worse", self.check(60.0, 20.0)["summary"])
        self.assertIn("does better", self.check(20.0, 60.0)["summary"])
        self.assertEqual(self.check(20.0, None)["summary"], "UDP gets through")

    def test_changing_ports_are_mentioned(self):
        self.assertIn("outside port", self.check(20.0, 20.0, same=False)["summary"])

    def test_no_dns(self):
        def fail(host):
            raise OSError
        with self.assertRaises(OSError):
            udp.run(resolve=fail)


if __name__ == "__main__":
    unittest.main()
