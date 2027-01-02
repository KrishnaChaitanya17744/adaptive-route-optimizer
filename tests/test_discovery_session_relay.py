import ipaddress
import json
import socket
import struct
import threading
import unittest
from unittest import mock

from discovery import capture, endpoints
from engine import session
from relay import probe_agent


def block(btype, body):
    body += b"\x00" * (-len(body) % 4)
    total = 12 + len(body)
    return struct.pack("<II", btype, total) + body + struct.pack("<I", total)


def udp_frame(src, sport, dst, dport, payload=b"x" * 20):
    udp = struct.pack("!HHHH", sport, dport, 8 + len(payload), 0) + payload
    ip = struct.pack("!BBHHHBBH4s4s", 0x45, 0, 20 + len(udp), 0, 0, 64, 17, 0,
                     ipaddress.IPv4Address(src).packed, ipaddress.IPv4Address(dst).packed)
    return b"\xaa" * 6 + b"\xbb" * 6 + b"\x08\x00" + ip + udp


def pcapng(frames):
    shb = block(0x0A0D0D0A, struct.pack("<IHHq", 0x1A2B3C4D, 1, 0, -1))
    idb = block(0x00000001, struct.pack("<HHI", 1, 0, 128))
    epbs = b"".join(block(0x00000006, struct.pack("<5I", 0, 0, i, len(f), len(f)) + f) for i, f in enumerate(frames))
    return shb + idb + epbs


class CaptureParserTest(unittest.TestCase):
    def test_udp_flows_attributed_to_process(self):
        frames = [udp_frame("192.168.1.5", 50000, "45.10.20.30", 7001)] * 30 + \
                 [udp_frame("45.10.20.30", 7001, "192.168.1.5", 50000)] * 30 + \
                 [udp_frame("192.168.1.5", 50001, "46.1.2.3", 53)] * 2 + \
                 [udp_frame("192.168.1.5", 50000, "192.168.1.1", 1900)] * 5   # private peer ignored
        flows = capture.udp_flows_from_pcap(pcapng(frames), {50000: 4242, 50001: 99}, duration_s=10)
        self.assertEqual(flows[0]["remote_ip"], "45.10.20.30")
        self.assertEqual((flows[0]["pid"], flows[0]["packets"], flows[0]["pps"]), (4242, 60, 6.0))
        self.assertEqual(len(flows), 2)

    def test_non_udp_and_garbage_ignored(self):
        self.assertIsNone(capture.parse_udp(1, b"\x00" * 10))
        self.assertEqual(list(capture.iter_packets(b"garbage")), [])

    def test_capture_always_stops_pktmon(self):
        calls = []

        def runner(args, timeout=60):
            calls.append(args[0])
            import subprocess
            return subprocess.CompletedProcess(args, 1 if args[0] == "etl2pcap" else 0, "", "boom")

        with mock.patch("time.sleep"), self.assertRaises(RuntimeError):
            capture.capture(1, runner=runner)
        self.assertEqual(calls, ["start", "stop", "etl2pcap"])


class EndpointsTest(unittest.TestCase):
    ROWS = [
        {"proto": "tcp", "pid": 1, "process": "Game.exe", "remote": "45.10.20.30", "rport": 443, "lport": 1},
        {"proto": "tcp", "pid": 1, "process": "Game.exe", "remote": "45.10.20.30", "rport": 443, "lport": 2},
        {"proto": "tcp", "pid": 1, "process": "Game.exe", "remote": "127.0.0.1", "rport": 80, "lport": 3},
        {"proto": "udp", "pid": 1, "process": "Game.exe", "remote": None, "rport": None, "lport": 50000},
        {"proto": "tcp", "pid": 2, "process": "other.exe", "remote": "8.8.8.8", "rport": 443, "lport": 4},
    ]

    def test_filters_and_groups(self):
        mine = endpoints.for_process(self.ROWS, "game")
        self.assertEqual(len(mine), 4)
        self.assertEqual(endpoints.tcp_remotes(mine), [("45.10.20.30", 443, 2)])
        self.assertEqual(endpoints.udp_local_ports(mine), {50000: 1})
        self.assertEqual(endpoints.top_processes(self.ROWS)[0], ("Game.exe", 2, 1))

    def test_private_ranges_not_public(self):
        for ip in ("10.0.0.1", "172.16.5.5", "192.168.0.1", "100.64.0.1", "127.0.0.1", "::1", "fe80::1"):
            self.assertFalse(endpoints.is_public(ip), ip)
        self.assertTrue(endpoints.is_public("1.1.1.1"))


class SessionTest(unittest.TestCase):
    def test_process_names_validated_against_injection(self):
        self.assertEqual(session.valid_process_names(["ok.exe", "x'; rm -rf.exe", "a b.exe", "noext"]),
                         ["ok.exe", "a b.exe"])

    def test_udp_socket_means_active(self):
        rows = [{"kind": "process", "pid": 5, "name": "game.exe"}, {"kind": "udp", "pid": 5, "lport": 1}]
        active, why = session.session_active(rows, [])
        self.assertTrue(active)
        self.assertIn("game.exe", why)

    def test_tcp_flow_only_counts_inside_prefixes(self):
        rows = [{"kind": "tcp", "pid": 5, "remote": "45.10.20.30", "rport": 443}]
        self.assertTrue(session.session_active(rows, ["45.10.20.0/24"])[0])
        self.assertFalse(session.session_active(rows, ["198.51.100.0/24"])[0])
        self.assertFalse(session.session_active([], ["45.10.20.0/24"])[0])


class ProbeAgentTest(unittest.TestCase):
    NET = ipaddress.ip_network("10.8.0.0/24")
    OK = {"magic": "ARO-AGENT1", "method": "tcp", "ip": "1.1.1.1", "port": 443, "count": 3}

    def test_valid_request_accepted(self):
        self.assertIsNone(probe_agent.validate(self.OK, "10.8.0.2", self.NET))

    def test_rejections(self):
        cases = [
            ("10.9.0.2", {}),                                  # outside tunnel subnet
            ("10.8.0.2", {"ip": "169.254.169.254"}),           # cloud metadata
            ("10.8.0.2", {"ip": "10.0.0.5"}),                  # VPS private network
            ("10.8.0.2", {"count": 500}),
            ("10.8.0.2", {"method": "http"}),
            ("10.8.0.2", {"magic": "nope"}),
            ("10.8.0.2", {"port": 0}),
            ("10.8.0.2", {"ip": 16843009}),                    # 1.1.1.1 as a number
            ("10.8.0.2", {"interval": "soon"}),
            ("10.8.0.2", {"interval": None}),
            ("10.8.0.2", {"interval": float("nan")}),
        ]
        for src, override in cases:
            with self.subTest(src=src, override=override):
                self.assertIsNotNone(probe_agent.validate(dict(self.OK, **override), src, self.NET))

    def test_it_keeps_answering_after_nonsense(self):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as free:
            free.bind(("127.0.0.1", 0))
            address = free.getsockname()
        threading.Thread(target=probe_agent.serve, args=(*address, "127.0.0.0/8"), kwargs={"max_rps": 1000},
                         daemon=True).start()
        nonsense = [b"", b"\xff", b"[]", b"[" * 2000, json.dumps(dict(self.OK, interval="soon")).encode(),
                    json.dumps(dict(self.OK, ip=16843009)).encode()]
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.settimeout(0.5)
            ask = json.dumps({"magic": "nope", "id": "still there"}).encode()

            def answered():
                for _ in range(10):  # it may still be starting
                    try:
                        s.sendto(ask, address)
                        while True:
                            if json.loads(s.recv(2048))["id"] == "still there":
                                return True
                    except OSError:
                        continue
                return False
            self.assertTrue(answered())
            for data in nonsense:
                with self.subTest(data[:40]):
                    s.sendto(data, address)
                    self.assertTrue(answered())


if __name__ == "__main__":
    unittest.main()
