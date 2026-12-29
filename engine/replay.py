"""
REPLAY MODE (test tool): run the decision engine over recorded service logs.

  python -m engine.replay logs/service_20261221.jsonl
  python -m engine.replay logs/service_*.jsonl --set switch_advantage_pct=10 --set jitter_critical_ms=15

Use it to see how different thresholds would have decided on real recorded data, without
a VPS and without touching the network. Output is labelled REPLAY: these are decisions the
engine *would* have made, never live results, and nothing here talks to the UI or tunnel.
"""

import argparse
import copy
import json
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import config
from engine.route_engine import RouteDecisionEngine
from engine.service import comparison_series


def replay(files, params, start_route="direct"):
    """Feed every recorded cycle to a fresh engine; decide at the recorded decision interval.
    The route stays `start_route` (replay can't know what a switch would have changed)."""
    clock = [0.0]
    engine = RouteDecisionEngine(params, clock=lambda: clock[0])
    engine.sync_route(start_route)
    codes, would_switch, last_decision = Counter(), [], None
    critical = 0
    cycles = 0
    for f in files:
        for line in Path(f).read_text(encoding="utf-8").splitlines():
            try:
                e = json.loads(line)
            except json.JSONDecodeError:
                continue
            if e.get("schema") == 2 and e.get("type") == "network_change":
                for m in engine.routes.values():
                    m.clear()
            if e.get("schema") != 2 or e.get("type") != "cycle":
                continue
            clock[0] = datetime.fromisoformat(e["timestamp"]).timestamp()
            roles = set(e.get("comparison_roles") or ["anchor"])
            results = e.get("results", [])
            for path in ("direct", "tunnel"):
                series = comparison_series([r for r in results if r.get("path") == path], roles, path, [])
                if series:
                    engine.add_cycle(path, series, clock[0])
            cycles += 1
            if last_decision is None or clock[0] - last_decision >= params["decision_interval_s"]:
                d = engine.decide()
                last_decision = clock[0]
                codes[d["code"]] += 1
                critical += d["routes"][start_route]["critical"]
                if d["should_switch"]:
                    would_switch.append({"timestamp": e["timestamp"], "code": d["code"], "reason": d["reason"]})
    return {"label": "REPLAY of recorded data - not live", "cycles": cycles, "codes": dict(codes),
            "would_switch": would_switch, "critical_decisions": critical, "params": params}


def _set(params, item):
    key, _, value = item.partition("=")
    if key not in params or key == "weights":
        raise SystemExit(f"[!] unknown engine parameter {key!r}; choose from "
                         f"{', '.join(k for k in params if k != 'weights')}")
    params[key] = float(value)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("files", nargs="+")
    p.add_argument("--set", action="append", default=[], metavar="KEY=VALUE", help="override an engine parameter")
    p.add_argument("--start-route", choices=("direct", "tunnel"), default="direct")
    args = p.parse_args(argv)
    params = copy.deepcopy(config.load_settings()["engine"])
    for item in args.set:
        _set(params, item)
    res = replay([f for f in args.files if Path(f).is_file()], params, args.start_route)
    print(res["label"])
    print(f"cycles replayed: {res['cycles']}")
    for code, n in sorted(res["codes"].items()):
        print(f"  {code}: {n}")
    print(f"{args.start_route} path critical at {res['critical_decisions']} decisions (would alert)")
    print(f"would switch: {len(res['would_switch'])} times")
    for w in res["would_switch"][:10]:
        print(f"  {w['timestamp']}  {w['code']}: {w['reason']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
