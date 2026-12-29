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

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from telemetry.stats import percentile

SPIKE_MS = 20.0
LOSS_SHARE = 0.01   # a 15-minute block is "loss" when at least 1% of direct probes failed
SPIKE_SHARE = 0.05  # ... and "spiky" when at least 5% of its samples were spikes


def _r(x):
    return round(x, 2) if x is not None else None


def build(files, spike_ms=SPIKE_MS):
    samples, sent, cycles = defaultdict(list), Counter(), Counter()
    meta = {}
    events = Counter()
    decisions = Counter()
    first = last = None
    switches, network_changes, alerts = [], [], []
    per_cycle = []  # (timestamp, [(key, samples)]) for the day strip
    for f in files:
        for line in Path(f).read_text(encoding="utf-8").splitlines():
            try:
                e = json.loads(line)
            except json.JSONDecodeError:
                continue
            if e.get("schema") != 2:
                continue
            ts = e.get("timestamp")
            first, last = first or ts, ts or last
            kind = e.get("type")
            events[kind] += 1
            if kind == "cycle":
                per_cycle.append((ts, [((r["name"], r.get("path", "direct"), bool(r.get("estimated"))),
                                        r.get("samples") or []) for r in e.get("results", [])
                                       if r.get("role") != "relay"]))
                for r in e.get("results", []):
                    if r.get("role") == "relay":
                        continue
                    key = (r["name"], r.get("path", "direct"), bool(r.get("estimated")))
                    meta[key] = (r.get("method"), r.get("label") or r["name"])
                    cycles[key] += 1
                    sent[key] += len(r.get("samples") or [])
                    samples[key].extend(r.get("samples") or [])
            elif kind == "decision":
                decisions[e.get("code", "")] += 1
            if kind in ("manual", "fallback") and e.get("action") == "applied":
                switches.append({"timestamp": ts, "kind": kind, "to": e.get("target") or "direct"})
            if kind == "decision" and e.get("action") == "applied":
                switches.append({"timestamp": ts, "kind": "auto", "to": e.get("alternate")})
            if kind == "network_change":
                network_changes.append({"timestamp": ts, "from_ip": e.get("from_ip"), "to_ip": e.get("to_ip")})
            if kind == "alert":
                alerts.append({"timestamp": ts, "reason": e.get("reason")})

    medians = {k: percentile([s for s in v if s is not None], 50) for k, v in samples.items()}
    buckets = {}
    for ts, rows in per_cycle:
        try:
            t = datetime.fromisoformat(ts)
        except (TypeError, ValueError):
            continue
        slot = t.strftime("%Y-%m-%dT%H:") + f"{t.minute // 15 * 15:02d}"
        b = buckets.setdefault(slot, {"slot": slot, "cycles": 0, "samples": 0, "failed": 0, "spikes": 0})
        b["cycles"] += 1
        for key, smp in rows:
            if key[1] != "direct":
                continue
            b["samples"] += len(smp)
            b["failed"] += sum(1 for x in smp if x is None)
            med = medians.get(key)
            b["spikes"] += sum(1 for x in smp if x is not None and med is not None and x > med + spike_ms)
    def state(b):
        n = b["samples"] or 1
        return "loss" if b["failed"] / n >= LOSS_SHARE else "spiky" if b["spikes"] / n >= SPIKE_SHARE else "steady"
    timeline = [dict(b, state=state(b)) for _, b in sorted(buckets.items())]

    targets = []
    for key in sorted(samples):
        name, path, est = key
        ok = [s for s in samples[key] if s is not None]
        med = percentile(ok, 50)
        targets.append({
            "target": name, "label": meta[key][1], "path": path, "estimated": est, "method": meta[key][0],
            "cycles": cycles[key],
            "samples": sent[key], "failed": sent[key] - len(ok),
            "failure_pct": _r(100.0 * (sent[key] - len(ok)) / sent[key]) if sent[key] else None,
            "p50": _r(med), "p95": _r(percentile(ok, 95)), "p99": _r(percentile(ok, 99)),
            "spikes": sum(1 for s in ok if s > med + spike_ms) if ok else 0,
        })
    return {"files": [str(f) for f in files], "first": first, "last": last, "spike_ms": spike_ms,
            "cycles": events["cycle"], "targets": targets, "timeline": timeline, "decisions": dict(decisions),
            "switches": switches, "network_changes": network_changes, "alerts": alerts}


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
