import json
import tempfile
import unittest
from pathlib import Path

from monitor import report


class ReportTest(unittest.TestCase):
    def build(self, *cycles):
        """Each cycle: (time, samples on the direct path)."""
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "service_20260101.jsonl"
            path.write_text("".join(json.dumps({
                "schema": 2, "type": "cycle", "timestamp": f"2026-01-01T{at}", "results": [
                    {"name": "a", "path": "direct", "method": "icmp", "samples": samples},
                    {"name": "relay_echo", "role": "relay", "path": "tunnel", "samples": [1.0]}]}) + "\n"
                for at, samples in cycles), encoding="utf-8")
            return report.build([path])

    def test_each_quarter_of_an_hour_is_judged(self):
        calm = [20.0] * 20
        rep = self.build(("20:00:00", calm), ("20:16:00", calm[:-1] + [90.0]), ("20:31:00", calm[:-1] + [None]))
        self.assertEqual([(b["slot"][11:], b["state"]) for b in rep["timeline"]],
                         [("20:00", "steady"), ("20:15", "spiky"), ("20:30", "loss")])
        (target,) = rep["targets"]  # the relay's own echo is not a target
        self.assertEqual([target[k] for k in ("samples", "failed", "spikes", "p50")], [60, 1, 1, 20.0])

    def test_nothing_answered(self):
        rep = self.build(("20:00:00", [None, None]))
        self.assertEqual((rep["timeline"][0]["state"], rep["targets"][0]["p50"], rep["targets"][0]["spikes"]),
                         ("loss", None, 0))


if __name__ == "__main__":
    unittest.main()
