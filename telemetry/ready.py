"""
Ready to play? Eight seconds before a match: is the line steady, and is anything using it?

  python -m telemetry.ready
"""

import sys
import time
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from telemetry import fault, trial
from telemetry.stats import answers_late
from tunnel import netinfo

ROUNDS, PAUSE_S = 30, 0.25
BUSY_MBPS = 10.0
UNSTEADY_MS = 20.0
METHOD = (f"{ROUNDS} ICMP pings each to your router and to {trial.TARGET} in about 8 seconds, "
          "and how much this PC moved meanwhile. "
          "It can't see the game server, your FPS or what comes later")


def _unsteady(s):
    """At least two lost replies, or one in twenty at least UNSTEADY_MS above the typical one."""
    return s["sent"] - s["received"] >= 2 or not s["received"] or s["p95"] - s["p50"] > UNSTEADY_MS


def judge(m, mbps):
    """m: what trial.measure returns. One entry per thing checked, and one sentence to act on."""
    net, router, signal = m["internet"], m["router"], m["wifi_signal_pct"]
    checks = []

    def add(key, title, ok, text, fix=None):
        checks.append({"key": key, "title": title, "ok": ok, "text": text, "fix": None if ok else fix})

    if mbps is not None:
        add("traffic", "This PC's traffic", mbps < BUSY_MBPS,
            f"{mbps:.0f} Mbit/s right now" if mbps >= 1 else "Nothing big running",
            "Pause downloads, updates and cloud sync first")
    if signal is not None:
        add("signal", "Wi-Fi signal", signal >= 40, f"{signal}%", "Move closer to the router, or use a cable")
    said = lambda s: (f"{s['p50']:.0f} ms typical, worst 5% {s['p95']:.0f} ms" if s["received"] else "No replies") + (
        f", {s['sent'] - s['received']} lost" if 0 < s["received"] < s["sent"] else "")
    known = not answers_late(router, net)
    local_bad = known and _unsteady(router)
    if known:
        add("router", "To your router", not local_bad, said(router),
            "Your Wi-Fi or router is unsteady. Run the Wi-Fi check, or use a cable")
    add("internet", "To the internet", not _unsteady(net), said(net),
        "This PC looks offline" if not net["received"] else
        "It comes from your side: fix that first" if local_bad else
        "The line past your router is unsteady. Run Check the path to see where" if known else
        "Your connection is unsteady, and your router answers pings too late to tell whether it's the Wi-Fi. "
        "Compare with a cable")
    bad = [c for c in checks if not c["ok"]]
    return {"ready": not bad, "summary": "Good to go" if not bad else bad[0]["fix"], "checks": checks, "method": METHOD}


def run():
    index = next((r.get("index") for r in netinfo.default_routes() if r.get("prefix") == "0.0.0.0/0"), None)
    before, started = fault.interface_bytes(index), time.perf_counter()
    m = trial.measure(ROUNDS, PAUSE_S)
    after, seconds = fault.interface_bytes(index), time.perf_counter() - started
    mbps = max(((b - a) % 2**32) * 8 / 1e6 / seconds for a, b in zip(before, after)) if before and after else None
    return judge(m, mbps)


if __name__ == "__main__":
    res = run()
    print(res["summary"])
    for c in res["checks"]:
        print(f"  {'ok ' if c['ok'] else 'FIX'} {c['title']:20} {c['text']}")
