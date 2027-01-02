"""
Session report from the service logs: how steady each path was, and what the engine did.

  python -m monitor.report                          # today's service log
  python -m monitor.report logs/service_20261221.jsonl --md report.md
  python -m monitor.report logs/service_*.jsonl --json

Per target and path, from the raw probe samples: p50 / p95 / p99, spikes and failures.
A spike is a sample more than SPIKE_MS above that target's own median. The timeline has
one entry per 15 minutes of the direct path: loss if at least 1% of probes failed, spiky
if at least 5% of samples spiked, otherwise steady. Tunnel numbers
marked "estimated" (relay leg + VPS leg) are kept apart from end-to-end ones.
"""

import argparse
import json
import sys
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import jsonl
from telemetry.stats import percentile

SPIKE_MS = 20.0
LOSS_SHARE = 0.01   # a 15-minute block is "loss" when at least 1% of direct probes failed
SPIKE_SHARE = 0.05  # ... and "spiky" when at least 5% of its samples were spikes


def _r(x):
    return round(x, 2) if x is not None else None


def _read(files):
    """What the log files hold: samples per target and path, the cycles in order, and what the engine did."""
    log = SimpleNamespace(samples=defaultdict(list), cycles=Counter(), meta={}, per_cycle=[], events=Counter(),
                          decisions=Counter(), first=None, last=None, switches=[], network_changes=[], alerts=[])
    for e in (e for f in files for e in jsonl.entries(f) if e.get("schema") == 2):
        ts, kind = e.get("timestamp"), e.get("type")
        log.first, log.last = log.first or ts, ts or log.last
        log.events[kind] += 1
        if kind == "cycle":
            rows = []
            for r in e.get("results", []):
                if r.get("role") == "relay":
                    continue
                key = (r["name"], r.get("path", "direct"), bool(r.get("estimated")))
                values = r.get("samples") or []
                rows.append((key, values))
                log.meta[key] = (r.get("method"), r.get("label") or r["name"])
                log.cycles[key] += 1
                log.samples[key].extend(values)
            log.per_cycle.append((ts, rows))
        elif kind == "decision":
            log.decisions[e.get("code", "")] += 1
            if e.get("action") == "applied":
                log.switches.append({"timestamp": ts, "kind": "auto", "to": e.get("alternate")})
        elif kind in ("manual", "fallback") and e.get("action") == "applied":
            log.switches.append({"timestamp": ts, "kind": kind, "to": e.get("target") or "direct"})
        elif kind == "network_change":
            log.network_changes.append({"timestamp": ts, "from_ip": e.get("from_ip"), "to_ip": e.get("to_ip")})
        elif kind == "alert":
            log.alerts.append({"timestamp": ts, "reason": e.get("reason")})
    return log


def _state(b):
    n = b["samples"] or 1
    return "loss" if b["failed"] / n >= LOSS_SHARE else "spiky" if b["spikes"] / n >= SPIKE_SHARE else "steady"


def _timeline(per_cycle, medians, spike_ms):
    """One entry per 15 minutes of the direct path."""
    buckets = {}
    for ts, rows in per_cycle:
        try:
            t = datetime.fromisoformat(ts)
        except (TypeError, ValueError):
            continue
        slot = t.strftime("%Y-%m-%dT%H:") + f"{t.minute // 15 * 15:02d}"
        b = buckets.setdefault(slot, {"slot": slot, "cycles": 0, "samples": 0, "failed": 0, "spikes": 0})
        b["cycles"] += 1
        for key, values in rows:
            if key[1] != "direct":
                continue
            med = medians[key]
            b["samples"] += len(values)
            b["failed"] += sum(1 for x in values if x is None)
            b["spikes"] += sum(1 for x in values if x is not None and x > med + spike_ms)
    return [dict(b, state=_state(b)) for _, b in sorted(buckets.items())]


def build(files, spike_ms=SPIKE_MS):
    log = _read(files)
    answered = {k: sorted(s for s in v if s is not None) for k, v in log.samples.items()}
    medians = {k: percentile(v, 50) for k, v in answered.items()}
    targets = []
    for key in sorted(log.samples):
        name, path, est = key
        ok, med, sent = answered[key], medians[key], len(log.samples[key])
        targets.append({
            "target": name, "label": log.meta[key][1], "path": path, "estimated": est, "method": log.meta[key][0],
            "cycles": log.cycles[key], "samples": sent, "failed": sent - len(ok),
            "failure_pct": _r(100.0 * (sent - len(ok)) / sent) if sent else None,
            "p50": _r(med), "p95": _r(percentile(ok, 95)), "p99": _r(percentile(ok, 99)),
            "spikes": sum(1 for s in ok if s > med + spike_ms),
        })
    return {"files": [str(f) for f in files], "first": log.first, "last": log.last, "spike_ms": spike_ms,
            "cycles": log.events["cycle"], "targets": targets,
            "timeline": _timeline(log.per_cycle, medians, spike_ms), "decisions": dict(log.decisions),
            "switches": log.switches, "network_changes": log.network_changes, "alerts": log.alerts}


def to_markdown(rep):
    out = ["# Session report", "",
           f"{rep['first'] or '-'} to {rep['last'] or '-'}, {rep['cycles']} measurement cycles", "",
           f"A spike is a sample more than {rep['spike_ms']:g} ms above that target's median.", "",
           "| Target | Path | Method | Samples | Failed | p50 ms | p95 ms | p99 ms | Spikes |",
           "|---|---|---|---|---|---|---|---|---|"]
    for t in rep["targets"]:
        path = t["path"] + (" (estimated)" if t["estimated"] else "")
        out.append(f"| {t['target']} | {path} | {t['method']} | {t['samples']} | {t['failed']} ({t['failure_pct']}%) "
                   f"| {t['p50']} | {t['p95']} | {t['p99']} | {t['spikes']} |")
    out += ["", "## Engine", ""]
    out += [f"- {code or 'unknown'}: {n}" for code, n in sorted(rep["decisions"].items())] or ["- no decisions"]
    out.append(f"- route changes applied: {len(rep['switches'])}")
    out.append(f"- network changes: {len(rep['network_changes'])}")
    out.append(f"- alerts: {len(rep['alerts'])}")
    return "\n".join(out) + "\n"


def main(argv=None):
    from core import config
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("files", nargs="*")
    p.add_argument("--json", action="store_true", help="print JSON instead of markdown")
    p.add_argument("--md", help="also write the markdown report to this file")
    args = p.parse_args(argv)
    files = args.files or [config.LOG_DIR / f"service_{datetime.now():%Y%m%d}.jsonl"]
    files = [f for f in files if Path(f).is_file()]
    if not files:
        print("[!] no service log found; run the app or `python -m engine.service` first")
        return 1
    rep = build(files)
    if args.md:
        Path(args.md).write_text(to_markdown(rep), encoding="utf-8")
    print(json.dumps(rep, indent=2) if args.json else to_markdown(rep))
    return 0


if __name__ == "__main__":
    sys.exit(main())
