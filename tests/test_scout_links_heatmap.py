"""Tests for the relay scout, connection comparison and heatmap. All numbers are LABELLED TEST MOCKS."""

import json
import tempfile
import unittest
from pathlib import Path

from monitor import heatmap
from telemetry import links, scout


def route(alias, ip, gw="192.0.2.1"):
    return {"alias": alias, "ip": ip, "gateway": gw, "prefix": "0.0.0.0/0"}


class ScoutTest(unittest.TestCase):
    def test_steadiest_first_and_dead_last(self):
        speed = {"127.0.0.1": 30.0, "127.0.0.2": 12.0, "127.0.0.3": None}
        places = [("A", "x", "127.0.0.1"), ("B", "y", "127.0.0.3"), ("C", "z", "127.0.0.2")]
        out = scout.run(places, rounds=3, rtt=lambda ip, port, t: (speed[ip], None), pause=0)
        self.assertEqual([p["provider"] for p in out["places"]], ["C", "A", "B"])
        self.assertEqual(out["places"][2]["failure_pct"], 100.0)


class LinksTest(unittest.TestCase):
    def run_links(self, routes, speed):
        return links.run("aro", routes=routes, rounds=4, pause=0, hop=lambda ip: "192.0.2.1",
                         rtt=lambda t, p, to, ip: (speed[ip], None))

    def test_steadier_connection_wins_and_tunnel_is_left_out(self):
        out = self.run_links([route("Wi-Fi", "a"), route("aro", "t"), route("USB", "b", "198.51.100.1")],
                             {"a": 60.0, "b": 25.0})
        self.assertEqual([x["name"] for x in out["links"]], ["Wi-Fi", "USB"])
        self.assertTrue(out["summary"].startswith("USB is steadier"))
        self.assertEqual([x["path_confirmed"] for x in out["links"]], [True, False])

    def test_one_none_or_silent(self):
        self.assertIn("Only one connection", self.run_links([route("Wi-Fi", "a")], {"a": 20.0})["summary"])
        self.assertEqual(self.run_links([], {})["links"], [])
        self.assertIn("None", self.run_links([route("a", "a"), route("b", "b")], {"a": None, "b": None})["summary"])


class HeatmapTest(unittest.TestCase):
    def test_hours_and_usual(self):
        d = Path(tempfile.mkdtemp())
        for day in ("20261201", "20261202", "20261203"):
            iso = f"{day[:4]}-{day[4:6]}-{day[6:]}"
            lines = []
            for hour in range(8, 15):
                bad = [90.0] if hour == 12 else [20.0]
                for i in range(20):
                    lines.append(json.dumps({"schema": 2, "type": "cycle", "timestamp": f"{iso}T{hour:02d}:{i:02d}:00",
                                             "results": [{"name": "a", "path": "direct",
                                                          "role": "anchor", "method": "tcp",
                                                          "samples": [20.0] * 4 + bad}]}))
            (d / f"service_{day}.jsonl").write_text("\n".join(lines), encoding="utf-8")
        out = heatmap.build(d)
        self.assertEqual(len(out["cells"]), 21)
        self.assertEqual((out["worst"]["hour"], out["worst"]["bad_pct"]), (12, 20.0))
        self.assertEqual(out["best"]["bad_pct"], 0.0)
        self.assertEqual(heatmap.build(tempfile.mkdtemp())["cells"], [])


if __name__ == "__main__":
    unittest.main()
