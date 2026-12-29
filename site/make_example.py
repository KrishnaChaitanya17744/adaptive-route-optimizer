"""
Makes the example match the website shows: site/src/example.json.

The timings are invented (seeded, so every run gives the same match). Everything said about them is not:
causes, wording, headline and advice come from the app's own analysis in engine/.

  python site/make_example.py
"""

import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from engine import fixes, watch  # noqa: E402

SECONDS = 7200
TARGET = "Cloudflare anycast edge nearest to you (ICMP)"


def match(seed, plan, seconds=SECONDS):
    """Rows like the lag watch writes them. plan: {cause: how many lag moments}."""
    rng = random.Random(seed)
    rows, drift = [], 0.0
    for t in range(seconds):
        drift = 0.97 * drift + rng.gauss(0, 0.5)
        router = 2.2 + abs(rng.gauss(0, 0.8)) + (rng.random() < 0.03) * rng.uniform(2, 7)
        isp = router + 7 + abs(rng.gauss(0, 1))
        rows.append({"t": t, "r": router, "i": isp, "n": isp + 21 + drift + abs(rng.gauss(0, 1.8)),
                     "d": rng.uniform(0.1, 0.6), "u": rng.uniform(0.1, 0.3), "w": 86 + round(rng.uniform(-4, 4))})
    causes = [c for c, n in plan.items() for _ in range(n)]
    rng.shuffle(causes)
    slot = (seconds - 240) / max(1, len(causes))
    for k, cause in enumerate(causes):
        start = int(150 + slot * k + rng.uniform(0, 0.6 * slot))
        length = rng.choice([3, 4, 6, 8, 11, 15, 21])
        peak = rng.choice([70, 95, 130, 180, 240, 330, 420]) * rng.uniform(0.85, 1.1)
        for j in range(length):
            row = rows[min(seconds - 1, start + j)]
            swell = (0.35 + 0.65 * min(1, 2.2 * min(j + 1, length - j) / length)) * rng.uniform(0.55, 1)
            extra = max(30, peak * swell)
            row["n"] += extra
            if cause in ("local", "busy", "isp"):
                row["i"] += extra * rng.uniform(0.85, 0.98)
            if cause in ("local", "busy"):
                row["r"] += extra * rng.uniform(0.8, 0.95)
            if cause == "busy":
                row["d"] = rng.uniform(62, 88)
    return [{k: (v if k in "tw" else round(v, 1)) for k, v in r.items()} for r in rows]


def session(sid, rows):
    header = {"id": sid, "app": "Example match", "started": "2026-01-01T20:00:00", "target": TARGET}
    return watch.analyze(header, rows, [])


def main():
    rows = match(11, {"local": 19, "beyond": 11, "isp": 6, "busy": 4})
    now = session("20260101_200000", rows)
    past = [session("20251230_210000", match(5, {"local": 6, "beyond": 2, "busy": 1}, 3300)),
            session("20251228_193000", match(8, {}, 2700))]
    out = {"n": [round(r["n"]) for r in rows], "r": [round(r["r"]) for r in rows],
           "d": [round(r["d"]) for r in rows], "session": now, "past": past, "fixes": fixes.rank([now])}
    path = ROOT / "site" / "src" / "example.json"
    path.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(now["headline"], now["by_cause"], now["advice"], out["fixes"]["summary"], out["fixes"]["relay"], sep="\n")
    for f in out["fixes"]["fixes"]:
        print(" ", f)


if __name__ == "__main__":
    main()
