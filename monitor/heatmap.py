"""
Lag heatmap: for each hour of the last days, the share of direct-path probes that spiked or got no
reply, from the service logs. Also the hours that were usually steadiest and worst.
"""

import re
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

from monitor import report

DAYS = 14
MIN_DAYS = 3      # an hour needs this many measured days before it counts as "usual"
MIN_PROBES = 60   # ... and a cell this many probes before it is coloured
_NAME = re.compile(r"^service_\d{8}\.jsonl$")


@lru_cache(maxsize=64)
def _hours(path, _mtime, spike_ms):
    out = defaultdict(lambda: [0, 0])
    for b in report.build([path], spike_ms)["timeline"]:
        cell = out[(b["slot"][:10], int(b["slot"][11:13]))]
        cell[0] += b["samples"]
        cell[1] += b["failed"] + b["spikes"]
    return dict(out)


def usual(cells):
    """[{hour, days, bad_pct}] for hours measured on enough days, each day weighing the same."""
    per_hour = defaultdict(list)
    for c in cells:
        per_hour[c["hour"]].append(c["bad_pct"])
    return [{"hour": h, "days": len(v), "bad_pct": round(sum(v) / len(v), 2)}
            for h, v in sorted(per_hour.items()) if len(v) >= MIN_DAYS]


def build(log_dir, spike_ms=report.SPIKE_MS, days=DAYS):
    files = sorted(p for p in Path(log_dir).glob("service_*.jsonl") if _NAME.match(p.name))[-days:]
    cells = [{"day": day, "hour": hour, "samples": n, "bad_pct": round(100 * bad / n, 2)}
             for f in files for (day, hour), (n, bad) in sorted(_hours(str(f), f.stat().st_mtime, spike_ms).items())
             if n >= MIN_PROBES]
    hours = usual(cells)
    return {"cells": cells, "spike_ms": spike_ms, "min_days": MIN_DAYS, "hours": hours,
            "best": min(hours, key=lambda h: h["bad_pct"]) if len(hours) >= 6 else None,
            "worst": max(hours, key=lambda h: h["bad_pct"]) if len(hours) >= 6 else None}
