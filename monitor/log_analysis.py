"""
Reads every log format this project has produced and summarises it per target and path.

  schema 1, monitor  : {"timestamp", "route_mode", "targets": {name: {avg, jitter, loss, ...}}}
  schema 1, service  : {"timestamp", "event_type": "measurement"|"decision", "data": {...}}
  schema 2           : {"schema": 2, "type": "cycle"|"decision", "timestamp", "results": [...]}

Schema-1 numbers are labelled as such: their jitter is a 5-sample stdev and "loss" is TCP
connect failures.
"""

import json
import statistics
from collections import defaultdict
from datetime import datetime
from pathlib import Path

from telemetry.stats import percentile


def _path(route):
    return "tunnel" if route in ("tunneled", "tunnel") else (route or "direct")


def records_from_entry(entry):
    """Yield normalised per-target records from one log line (dict)."""
    ts = entry.get("timestamp")
    if entry.get("schema") == 2:
        for r in entry.get("results", []) if entry.get("type") == "cycle" else []:
            yield {"ts": ts, "target": r["name"], "method": r["method"], "path": r.get("path", "direct"),
                   "ok": r.get("status") == "ok", "center": r.get("p50"), "p95": r.get("p95"),
                   "jitter": r.get("jitter"), "failure": r.get("failure_pct"),
                   "samples": [s for s in r.get("samples", []) if s is not None], "schema": 2}
    elif "targets" in entry:
        for name, r in entry["targets"].items():
            yield {"ts": ts, "target": name, "method": "tcp", "path": _path(entry.get("route_mode")),
                   "ok": r.get("status") == "ok" and r.get("avg") is not None, "center": r.get("avg"),
                   "p95": None, "jitter": r.get("jitter"), "failure": r.get("loss"), "samples": [], "schema": 1}
    elif entry.get("event_type") == "measurement":
        d = entry.get("data", {})
        m = d.get("measurement", {})
        yield {"ts": ts, "target": "1.1.1.1:443 (v1 service)", "method": "tcp", "path": _path(d.get("route")),
               "ok": m.get("status") == "ok", "center": m.get("avg"), "p95": None, "jitter": m.get("jitter"),
               "failure": m.get("loss"), "samples": [], "schema": 1}


def _is_decision(entry):
    return entry.get("event_type") == "decision" or (entry.get("schema") == 2 and entry.get("type") == "decision")


def _mean(xs):
    xs = [x for x in xs if x is not None]
    return round(statistics.mean(xs), 2) if xs else None


def analyze(files):
    report = {"files": [], "lines": 0, "bad_lines": 0, "schemas": set(),
              "decisions": {"total": 0, "switch": 0}, "targets": {}}
    groups = defaultdict(list)
    for f in files:
        report["files"].append(str(f))
        for line in Path(f).read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            report["lines"] += 1
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                report["bad_lines"] += 1
                continue
            if _is_decision(entry):
                report["decisions"]["total"] += 1
                data = entry.get("data", entry)
                if data.get("should_switch") or data.get("action") in ("recommend", "apply"):
                    report["decisions"]["switch"] += 1
                continue
            for rec in records_from_entry(entry):
                report["schemas"].add(rec["schema"])
                groups[(rec["target"], rec["path"], rec["method"])].append(rec)

    for (target, path, method), recs in sorted(groups.items()):
        ok = [r for r in recs if r["ok"]]
        raw = [s for r in ok for s in r["samples"]]
        centers = [r["center"] for r in ok if r["center"] is not None]
        hours = defaultdict(list)
        for r in ok:
            try:
                hours[datetime.fromisoformat(r["ts"]).strftime("%H")].append(r)
            except (TypeError, ValueError):
                pass
        report["targets"][f"{target} [{path}, {method}]"] = {
            "cycles": len(recs),
            "ok_cycles": len(ok),
            "first": recs[0]["ts"], "last": recs[-1]["ts"],
            "median_ms": round(percentile(raw or centers, 50), 2) if (raw or centers) else None,
            "p95_ms": round(percentile(raw, 95), 2) if raw else None,
            "best_ms": round(min(raw or centers), 2) if (raw or centers) else None,
            "worst_ms": round(max(raw or centers), 2) if (raw or centers) else None,
            "jitter_mean_ms": _mean(r["jitter"] for r in ok),
            "failure_mean_pct": _mean(r["failure"] for r in recs),
            "schema1": any(r["schema"] == 1 for r in recs),
            "hours": {h: {"median_ms": round(percentile([r["center"] for r in rs], 50), 2),
                          "jitter_mean_ms": _mean(r["jitter"] for r in rs), "cycles": len(rs)}
                      for h, rs in sorted(hours.items())},
        }
    report["schemas"] = sorted(report["schemas"])
    return report


def format_report(rep):
    out = [f"Files: {', '.join(rep['files'])}",
           f"Lines: {rep['lines']} (unreadable: {rep['bad_lines']}), schemas: {rep['schemas']}, "
           f"decisions: {rep['decisions']['total']} (switch recommended/applied: {rep['decisions']['switch']})"]
    for name, t in rep["targets"].items():
        out.append(f"\n{name}")
        out.append(f"  cycles {t['cycles']} (ok {t['ok_cycles']})  {t['first']} -> {t['last']}")
        out.append(f"  median {t['median_ms']} ms  p95 {t['p95_ms']} ms  best {t['best_ms']}  worst {t['worst_ms']}")
        out.append(f"  jitter (mean) {t['jitter_mean_ms']} ms  failure (mean) {t['failure_mean_pct']}%")
        if t["schema1"]:
            out.append("  note: schema-1 data - jitter is a 5-sample stdev, "
                       "failure = TCP connect failures, p95 unavailable")
        if len(t["hours"]) > 1:
            out.append("  by hour: " + "  ".join(f"{h}h {v['median_ms']}ms/{v['jitter_mean_ms']}j"
                                                  for h, v in t["hours"].items()))
    return "\n".join(out)
