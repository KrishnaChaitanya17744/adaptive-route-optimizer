"""
Test a change: "desk", "next to the router", "with a cable", one short test each, then compare.

  python -m telemetry.trial "desk"          # measure and compare with the earlier tests
  python -m telemetry.trial --clear

Each test pings the router and an internet point at the same moments for about 20 s and is cut into
PARTS parts. Two tests only count as different when every part of one beats every part of the other.
By chance that happens about once in 126 comparisons, so ordinary ups and downs don't pass for a result.
"""

import json
import sys
import threading
from datetime import datetime
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import config
from telemetry import probes, wifi
from telemetry.stats import summarize
from tunnel import netinfo

TARGET, ROUNDS, PARTS, KEEP, LOST_MS = "1.1.1.1", 60, 5, 12, 1000.0
METHOD = (f"{ROUNDS} ICMP pings each to your router and to {TARGET} at the same moments. "
          "The average counts a lost reply as "
          f"{LOST_MS:.0f} ms. A difference counts only when all {PARTS} parts of one test "
          f"beat all {PARTS} parts of the other")
_lock = threading.Lock()


def _file():
    return config.LOG_DIR / "trials.json"


def load():
    try:
        return json.loads(_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []


def _save(trials):
    _file().parent.mkdir(parents=True, exist_ok=True)
    tmp = _file().with_suffix(".tmp")
    tmp.write_text(json.dumps(trials), encoding="utf-8")
    tmp.replace(_file())


def part_means(samples):
    size = len(samples) // PARTS
    parts = [samples[i * size:(i + 1) * size] for i in range(PARTS)]
    return [round(sum(LOST_MS if x is None else x for x in p) / len(p), 2) for p in parts]


def versus(a, b):
    """'better', 'worse' or 'same': test a against test b."""
    if max(a["parts"]) < min(b["parts"]):
        return "better"
    return "worse" if min(a["parts"]) > max(b["parts"]) else "same"


def compare(trials):
    """Every test against the first one, and one sentence on the best."""
    rows = [{**t, "average": round(sum(t["parts"]) / PARTS, 1), "against_first": versus(t, trials[0]) if i else None}
            for i, t in enumerate(trials)]
    if not rows:
        return {"trials": [], "summary": None, "method": METHOD}
    ranked = sorted(rows, key=lambda r: r["average"])
    best = ranked[0]
    if len(rows) == 1:
        text = "Now change one thing, then test again under another name"
    else:
        other = ranked[1] if best is rows[0] else rows[0]
        if versus(best, other) == "better":
            text = (f"{best['name']} is better than {other['name']}: "
                    f"{best['average']:.0f} ms on average against {other['average']:.0f} ms")
        else:
            text = (f"{best['name']} and {other['name']} are too close to call. "
                    "The difference is within your line's normal ups and downs")
    return {"trials": rows, "summary": text, "method": METHOD}


def measure(rounds=ROUNDS, pause=0.3, rtt=probes.icmp_rtt):
    route = next((r for r in netinfo.default_routes() if r.get("prefix") == "0.0.0.0/0"), {})
    ips = [TARGET] + ([route["gateway"]] if route.get("gateway") else [])
    internet, *router = probes.icmp_rounds(ips, rounds, pause, rtt=rtt)
    return {"connection": route.get("alias"), "wifi_signal_pct": wifi.signal_pct(),
            "router": summarize(router[0]) if router else None, "internet": summarize(internet),
            "parts": part_means(internet)}


def run(name, measure=measure):
    result = {"name": name, "at": datetime.now().isoformat(timespec="seconds"), **measure()}
    if not result["internet"]["received"]:
        raise OSError("No replies at all, so there is nothing to compare. Is this PC online?")
    with _lock:
        trials = load() + [result]
        if len(trials) > KEEP:  # the first one stays: the others are compared with it
            trials = trials[:1] + trials[-(KEEP - 1):]
        _save(trials)
    return compare(trials)


def clear():
    with _lock:
        _file().unlink(missing_ok=True)
    return compare([])


if __name__ == "__main__":
    res = clear() if "--clear" in sys.argv else run(sys.argv[1] if len(sys.argv) > 1 else "test")
    print(res["summary"] or "Cleared")
    for t in res["trials"]:
        print(f"  {t['name']:24} average {t['average']} ms  worst 5% {t['internet']['p95']}  "
              f"{t['against_first'] or 'first test'}")
