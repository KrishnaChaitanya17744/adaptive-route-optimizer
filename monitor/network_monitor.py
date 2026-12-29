"""
Baseline network monitor: measures the active profile's targets on the direct path at a
fixed interval and appends one JSON line per cycle to logs/network_monitor_YYYYMMDD.jsonl
(new file each day). If the tunnel is up it also measures the relay leg (UDP echo).

  python -m monitor.network_monitor run [--profile gaming] [--minutes 60] [--interval 30]
  python -m monitor.network_monitor test                  # 2-minute run
  python -m monitor.network_monitor analyze logs\\file.jsonl [more files...]
"""

import argparse
import json
import sys
import time
from datetime import datetime
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import config
from monitor import log_analysis
from telemetry.probes import probe_target
from tunnel import netinfo, tunnel_manager

SCHEMA = 2


def relay_target(settings):
    return {"name": "relay_echo", "host": settings["server_tunnel_ip"], "port": settings["echo_port"],
            "method": "udp_echo", "role": "relay", "label": "Our VPS echo listener through the tunnel (relay leg)"}


def run_cycle(settings, targets, direct_ip):
    state = tunnel_manager.service_state(settings)
    results = [probe_target(t, settings["probe"], source_ip=direct_ip, path="direct") for t in targets]
    if settings["vps_ready"] and state == "running":
        results.append(probe_target(relay_target(settings), settings["probe"],
                                    source_ip=settings["client_tunnel_ip"], path="tunnel"))
    return {
        "schema": SCHEMA,
        "type": "cycle",
        "timestamp": datetime.now().isoformat(timespec="milliseconds"),
        "tunnel_state": state,
        "route": tunnel_manager.route_state(settings, state),
        "direct_source_ip": direct_ip,
        "results": results,
    }


def log_path(now=None):
    return config.LOG_DIR / f"network_monitor_{(now or datetime.now()).strftime('%Y%m%d')}.jsonl"


def print_cycle(entry):
    print(f"\n[{entry['timestamp'][11:19]}] route={entry['route']} tunnel={entry['tunnel_state']}")
    for r in entry["results"]:
        if r["status"] == "ok":
            print(f"  {r['name']:18} {r['method']:8} p50 {r['p50']:7.2f} ms  p95 {r['p95']:7.2f}  "
                  f"jitter {r['jitter']:6.2f}  fail {r['failure_pct']:5.1f}%  [{r['path']}]")
        else:
            print(f"  {r['name']:18} {r['method']:8} FAILED  {'; '.join(r['errors'])}")


def monitor(profile=None, minutes=None, interval=None):
    settings = config.load_settings()
    profiles = config.load_profiles()
    profile = profile or settings["active_profile"]
    targets = config.measurable(config.profile_targets(profiles, profile))
    interval = interval or settings["probe"]["cycle_interval_s"]
    try:
        direct_ip = netinfo.direct_source_ip(settings["tunnel_name"])
    except (RuntimeError, OSError, ValueError):
        direct_ip = None  # unbound probes still use the normal route
    config.LOG_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Profile {profile}: {', '.join(t['name'] for t in targets)}")
    print(f"Interval {interval}s, {settings['probe']['count']} probes/target, direct source IP {direct_ip}")
    print(f"Logging to {config.LOG_DIR}\\network_monitor_<date>.jsonl  (Ctrl+C to stop)")
    end = time.time() + minutes * 60 if minutes else None
    cycles = 0
    try:
        while True:
            started = time.time()
            entry = run_cycle(settings, targets, direct_ip)
            with open(log_path(), "a", encoding="utf-8") as f:
                f.write(json.dumps(entry) + "\n")
            print_cycle(entry)
            cycles += 1
            if end and time.time() >= end:
                break
            time.sleep(max(0.0, interval - (time.time() - started)))
    except KeyboardInterrupt:
        print("\nStopped.")
    print(f"{cycles} cycles logged.")
    return cycles


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd")
    r = sub.add_parser("run")
    r.add_argument("--profile")
    r.add_argument("--minutes", type=float)
    r.add_argument("--interval", type=float)
    sub.add_parser("test")
    a = sub.add_parser("analyze")
    a.add_argument("files", nargs="+")
    args = p.parse_args(argv)
    try:
        if args.cmd == "analyze":
            print(log_analysis.format_report(log_analysis.analyze(args.files)))
        elif args.cmd == "test":
            monitor(minutes=2)
        else:
            monitor(getattr(args, "profile", None), getattr(args, "minutes", None), getattr(args, "interval", None))
    except config.ConfigError as e:
        print(f"[!] {e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
