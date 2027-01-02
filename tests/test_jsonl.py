import tempfile
import unittest
from pathlib import Path

from core import jsonl


class JsonLinesTest(unittest.TestCase):
    def test_damaged_and_odd_lines_are_skipped(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "x.jsonl"
            path.write_text('{"a": 1}\n\n5\n["a"]\nnull\n{"a": 2}\n{"a": 3, "b', encoding="utf-8")
            self.assertEqual(list(jsonl.entries(path)), [{"a": 1}, {"a": 2}])


if __name__ == "__main__":
    unittest.main()
