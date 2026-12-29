"""
Adaptive route decision engine (pure logic: no I/O, time is injectable, fully unit-tested).

Each route ("direct", "tunnel") gets one measurement cycle at a time: {target: [RTT samples
in ms, None = failed probe]} (a plain list counts as one target). The engine keeps a time window of cycles per route,
scores each route from p95 latency, jitter and failure rate, and decides whether the
alternate route is clearly better — with minimum-sample, staleness, cooldown and
hysteresis rules. It never assumes which route is active: the service syncs that from
the OS (sync_route) at start-up and after every change.

Lower score = better.
"""

import sys
import time
from collections import deque
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from telemetry.stats import summarize_series

ROUTES = ("direct", "tunnel")


def other(route):
    return "tunnel" if route == "direct" else "direct"


class RouteMetrics:
    def __init__(self, name):
        self.name = name
        self.cycles = deque()  # (timestamp, {target: [samples]})

    def add_cycle(self, samples, ts):
        self.cycles.append((ts, {k: list(v) for k, v in samples.items()} if isinstance(samples, dict)
                            else {"_": list(samples)}))

    def prune(self, now, window_s):
        while self.cycles and now - self.cycles[0][0] > window_s:
            self.cycles.popleft()

    def cycle_count(self):
        return len(self.cycles)

    def last_ts(self):
        return self.cycles[-1][0] if self.cycles else None

    def summary(self):
        series = {}
        for _, cycle in self.cycles:
            for target, samples in cycle.items():
                series.setdefault(target, []).extend(samples)
        return summarize_series(series)

    def clear(self):
        self.cycles.clear()


class RouteDecisionEngine:
    def __init__(self, params, clock=time.time):
        self.p = params
        self.clock = clock
        self.routes = {r: RouteMetrics(r) for r in ROUTES}
        self.current_route = None  # unknown until sync_route()
        self.last_switch_time = None
        self.switch_history = []

    # --- inputs -----------------------------------------------------------------------
    def sync_route(self, route):
        if route not in ROUTES:
            raise ValueError(f"unknown route {route!r}")
        self.current_route = route

    def add_cycle(self, route, samples, ts=None):
        if route not in ROUTES:
            raise ValueError(f"unknown route {route!r}")
        self.routes[route].add_cycle(samples, self.clock() if ts is None else ts)

    def update_params(self, params):
        self.p = params

    # --- scoring ----------------------------------------------------------------------
    def score(self, summary):
        if summary["received"] == 0:
            return None
        w = self.p["weights"]
        return round(summary["p95"] * w["latency"]
                     + summary["jitter"] * w["jitter"]
                     + summary["failure_pct"] * self.p["loss_scale"] * w["loss"], 3)

    def is_critical(self, summary):
        if summary["received"] == 0:
            return summary["sent"] > 0  # everything failing is critical
        return summary["jitter"] > self.p["jitter_critical_ms"] or summary["failure_pct"] > self.p["loss_critical_pct"]

    def route_report(self, route, now=None):
        now = self.clock() if now is None else now
        m = self.routes[route]
        m.prune(now, self.p["window_s"])
        s = m.summary()
        last = m.last_ts()
        return {
            "route": route,
            "cycles": m.cycle_count(),
            "summary": s,
            "score": self.score(s),
            "critical": self.is_critical(s) if s["sent"] else False,
            "stale": last is None or now - last > self.p["stale_after_s"],
            "last_ts": last,
        }

    # --- decision ---------------------------------------------------------------------
    def decide(self, now=None):
        """Return a decision dict. should_switch=True means: move to `alternate`."""
        now = self.clock() if now is None else now
        cur, alt = self.current_route, other(self.current_route) if self.current_route else None
        out = {"timestamp": now, "current": cur, "alternate": alt, "should_switch": False,
               "code": "", "reason": "", "routes": {r: self.route_report(r, now) for r in ROUTES},
               "params": {k: self.p[k] for k in ("switch_advantage_pct", "jitter_critical_ms",
                                                 "loss_critical_pct", "min_samples", "cooldown_s")}}

        def verdict(code, reason, switch=False):
            out.update(code=code, reason=reason, should_switch=switch)
            return out

        if cur is None:
            return verdict("unsynced", "Current route not read from the OS yet")
        c, a = out["routes"][cur], out["routes"][alt]
        need = self.p["min_samples"]
        if c["stale"] or c["cycles"] < need:
            return verdict("insufficient_current", f"Need {need} recent cycles on {cur} (have {c['cycles']})")
        if a["stale"] or a["cycles"] < need:
            return verdict("insufficient_alternate", f"Need {need} recent cycles on {alt} (have {a['cycles']})")
        if self.last_switch_time is not None:
            since = now - self.last_switch_time
            if since < self.p["cooldown_s"]:
                return verdict("cooldown", f"Cooldown active ({int(since)}s / {self.p['cooldown_s']}s)")
        if a["score"] is None:
            return verdict("alternate_down", f"{alt} has no successful samples")
        if c["score"] is None or c["critical"]:
            cs = c["summary"]
            if a["critical"] and c["score"] is not None and a["score"] >= c["score"]:
                return verdict("both_degraded", f"Both routes degraded; {cur} is not worse - staying")
            detail = "all probes failing" if c["score"] is None else \
                f"jitter {cs['jitter']} ms, failure {cs['failure_pct']}%"
            return verdict("critical", f"CRITICAL on {cur} ({detail}); {alt} is healthier", True)
        improvement = (c["score"] - a["score"]) / c["score"] * 100 if c["score"] > 0 else 0.0
        out["improvement_pct"] = round(improvement, 1)
        if improvement >= self.p["switch_advantage_pct"]:
            return verdict("better", f"{alt} is {improvement:.1f}% better (score {a['score']} vs {c['score']})", True)
        return verdict("acceptable", f"{cur} is fine ({alt} would be {improvement:.1f}% better, "
                                     f"threshold {self.p['switch_advantage_pct']}%)")

    def record_switch(self, new_route, now=None):
        now = self.clock() if now is None else now
        self.switch_history.append({"timestamp": now, "from": self.current_route, "to": new_route})
        self.current_route = new_route
        self.last_switch_time = now


def simulate_routing_decision():
    """
    DEMO with SIMULATED numbers (clearly labelled - not real measurements): the direct
    route develops jitter, the tunnel stays steady, and the engine recommends switching.
    """
    from core.config import DEFAULT_SETTINGS
    t = [0.0]
    engine = RouteDecisionEngine(DEFAULT_SETTINGS["engine"], clock=lambda: t[0])
    engine.sync_route("direct")
    print("SIMULATION - synthetic samples, not real measurements")
    for i in range(4):
        t[0] = i * 30.0
        engine.add_cycle("direct", [30, 55, 28, 61, 33])   # jittery Wi-Fi
        engine.add_cycle("tunnel", [34, 35, 33, 36, 34])   # steadier relay
    d = engine.decide()
    for r in ("direct", "tunnel"):
        s = d["routes"][r]["summary"]
        print(f"  {r:7} p95 {s['p95']:6.2f} ms  jitter {s['jitter']:5.2f} ms  fail {s['failure_pct']}%  "
              f"score {d['routes'][r]['score']}")
    print(f"  decision: switch={d['should_switch']} ({d['code']}) - {d['reason']}")
    return d


if __name__ == "__main__":
    simulate_routing_decision()
