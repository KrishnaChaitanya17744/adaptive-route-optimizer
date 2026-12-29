import socket
import threading
import unittest

from core import config
from relay import udp_echo
from telemetry import probes, stats


class StatsTest(unittest.TestCase):
    def test_percentile_interpolates(self):
        self.assertEqual(stats.percentile([10, 20, 30, 40], 50), 25)
        self.assertEqual(stats.percentile([5], 95), 5)
        self.assertIsNone(stats.percentile([], 50))

    def test_successive_jitter_reacts_to_spike(self):
        self.assertEqual(stats.successive_jitter([10, 10, 10]), 0)
        self.assertEqual(stats.successive_jitter([10, 30, 10]), 20)

    def test_summarize_counts_failures(self):
        s = stats.summarize([10.0, None, 20.0, None])
        self.assertEqual((s["sent"], s["received"], s["failure_pct"]), (4, 2, 50.0))
        self.assertEqual((s["min"], s["max"], s["p50"], s["jitter"]), (10.0, 20.0, 15.0, 10.0))

    def test_summarize_all_failed(self):
        s = stats.summarize([None, None])
        self.assertEqual(s["failure_pct"], 100.0)
        self.assertIsNone(s["p95"])


class EchoServerTest(unittest.TestCase):
    def test_handle_rejects_foreign_and_oversized(self):
        lim = udp_echo.RateLimiter(100, 10)
        self.assertIsNone(udp_echo.handle(b"hello", ("1.2.3.4", 1), lim))
        self.assertIsNone(udp_echo.handle(udp_echo.MAGIC + b"x" * 2000, ("1.2.3.4", 1), lim))
        self.assertEqual(udp_echo.handle(udp_echo.MAGIC + b"ok", ("1.2.3.4", 1), lim), udp_echo.MAGIC + b"ok")

    def test_rate_limiter_caps_burst(self):
        lim = udp_echo.RateLimiter(rate_pps=1, burst=3)
        allowed = [lim.allow("1.1.1.1", now=0.0) for _ in range(5)]
        self.assertEqual(allowed, [True, True, True, False, False])
        self.assertTrue(lim.allow("1.1.1.1", now=2.0))


class ProbeTest(unittest.TestCase):
    PROBE = dict(config.DEFAULT_SETTINGS["probe"], count=3, interval_s=0.01, timeout_s=1.0,
                 echo_count=30, echo_interval_s=0.005)

    def test_tcp_probe_local_listener(self):
        srv = socket.socket()
        srv.bind(("127.0.0.1", 0))
        srv.listen(10)
        port = srv.getsockname()[1]
        try:
            r = probes.probe_target({"name": "local", "host": "127.0.0.1", "port": port, "method": "tcp"},
                                    self.PROBE, source_ip="127.0.0.1")
        finally:
            srv.close()
        self.assertEqual(r["status"], "ok")
        self.assertEqual(r["received"], 3)
        self.assertIn("connect failures", r["method_note"])

    def test_tcp_probe_closed_port_fails(self):
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        s.close()
        r = probes.probe_target({"name": "closed", "host": "127.0.0.1", "port": port, "method": "tcp"}, self.PROBE)
        self.assertEqual(r["status"], "failed")
        self.assertEqual(r["failure_pct"], 100.0)
        self.assertTrue(r["errors"])

    def test_udp_echo_roundtrip(self):
        stop, ready = threading.Event(), threading.Event()
        t = threading.Thread(target=udp_echo.serve, kwargs=dict(host="127.0.0.1", port=0, stop_event=stop,
                                                                ready_event=ready), daemon=True)
        t.start()
        self.assertTrue(ready.wait(5))
        try:
            r = probes.probe_target({"name": "echo", "host": "127.0.0.1", "port": ready.port, "method": "udp_echo"},
                                    self.PROBE)
        finally:
            stop.set()
            t.join(2)
        self.assertEqual(r["received"], 30)
        self.assertEqual(r["reordered"], 0)
        self.assertEqual(r["failure_pct"], 0.0)

    def test_udp_echo_no_listener_is_total_loss(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        s.close()
        samples, _ = probes.udp_echo_series("127.0.0.1", port, count=5, interval=0.001, timeout=0.2)
        self.assertEqual(samples, [None] * 5)

    def test_dns_failure_is_reported(self):
        r = probes.probe_target({"name": "bad", "host": "no-such-host.invalid", "port": 443, "method": "tcp"},
                                self.PROBE)
        self.assertEqual(r["status"], "failed")
        self.assertTrue(r["errors"][0].startswith("dns"))


if __name__ == "__main__":
    unittest.main()
