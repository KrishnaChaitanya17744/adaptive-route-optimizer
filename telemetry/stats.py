"""
Summary statistics for a series of RTT samples.

A sample is a float (RTT in ms) or None (the probe failed / no reply).
Jitter here is the mean absolute difference between consecutive successful RTTs —
the instantaneous delay variation that RFC 3550 smooths into its jitter estimate.
It reacts to spikes far better than the standard deviation of a handful of samples.
"""

import math
import statistics


def percentile(values, pct):
    """Linear-interpolated percentile (pct in 0..100) of a non-empty list."""
    if not values:
        return None
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    rank = (len(ordered) - 1) * pct / 100.0
    lo, hi = math.floor(rank), math.ceil(rank)
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (rank - lo)


def successive_jitter(rtts):
    """Mean |RTT[i] - RTT[i-1]| over consecutive successful samples."""
    if len(rtts) < 2:
        return 0.0 if rtts else None
    return statistics.fmean(abs(b - a) for a, b in zip(rtts, rtts[1:]))


LATE_MS = 5.0  # routers are timed to 1 ms at best, and nobody's lag hides in less than this


def answers_late(hop, beyond):
    """True when a router's own replies say nothing about the way through it: it skips far more pings than
    what lies behind it, or answers later. Routers may treat pings to themselves as the least urgent job.
    Losing as many as everything behind it is different: that is what a bad link looks like."""
    if not hop or not hop["received"]:
        return True
    if not beyond or not beyond["received"]:
        return False
    return (hop["received"] / hop["sent"] < beyond["received"] / beyond["sent"] - 0.2
            or hop["p50"] > beyond["p50"] + LATE_MS)


def summarize(samples):
    """Summarise a list of RTT samples (None = failed) into a JSON-friendly dict."""
    sent = len(samples)
    ok = [s for s in samples if s is not None]
    received = len(ok)
    out = {
        "sent": sent,
        "received": received,
        "failure_pct": round(100.0 * (sent - received) / sent, 1) if sent else None,
        "mean": None, "min": None, "max": None, "p50": None, "p95": None,
        "jitter": None, "stdev": None,
    }
    if ok:
        out.update({
            "mean": round(statistics.fmean(ok), 2),
            "min": round(min(ok), 2),
            "max": round(max(ok), 2),
            "p50": round(percentile(ok, 50), 2),
            "p95": round(percentile(ok, 95), 2),
            "jitter": round(successive_jitter(ok), 2),
            "stdev": round(statistics.stdev(ok), 2) if received > 1 else 0.0,
        })
    return out


def summarize_series(series):
    """
    Summarise a path measured against several targets: {target: [samples]}.

    Each target is summarised on its own first, then combined. Pooling raw samples would
    count the gap between two targets (say 15 ms vs 19 ms) as jitter and mix their p95s.
    Latency/jitter figures are the mean of the per-target figures; sent/received are totals.
    """
    parts = [summarize(s) for s in series.values() if s]
    sent = sum(p["sent"] for p in parts)
    received = sum(p["received"] for p in parts)
    out = summarize([])
    out.update(sent=sent, received=received,
               failure_pct=round(100.0 * (sent - received) / sent, 1) if sent else None)
    ok = [p for p in parts if p["received"]]
    if ok:
        for key in ("mean", "p50", "p95", "jitter", "stdev"):
            out[key] = round(statistics.fmean(p[key] for p in ok), 2)
        out["min"] = min(p["min"] for p in ok)
        out["max"] = max(p["max"] for p in ok)
    return out
