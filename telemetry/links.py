"""
Compare the internet connections this PC has right now (Wi-Fi, cable, a phone on USB tethering).

  python -m telemetry.links

Every connection is probed in the same second, each probe tied to that connection's own address.
Nothing is rerouted: your traffic stays where Windows put it.
"""

import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from telemetry import probes
from telemetry.stats import summarize
from tunnel import netinfo

ROUNDS = 20
TARGET = "1.1.1.1"
METHOD = (f"{ROUNDS} TCP handshakes to {TARGET}:443 on every connection in the same seconds, "
          "each tied to that connection's "
          "own address. Uses a few kilobytes")
_FROM_RE = re.compile(r"\b(\d+\.\d+\.\d+\.\d+)\b")


def first_hop(source_ip):
    """Address of the first router a packet from `source_ip` meets, or None. Windows' ping with a
    TTL of 1 (no admin): proof of which connection the probes really leave through."""
    try:
        out = subprocess.run(["ping", "-S", source_ip, "-i", "1", "-n", "1", "-w", "1000", TARGET],
                             capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    return next((ip for ip in _FROM_RE.findall(out) if ip not in (source_ip, TARGET)), None)


def verdict(links):
    """One sentence on which connection was steadier, and by how much."""
    ok = sorted((x for x in links if x["received"]), key=lambda x: (x["failure_pct"], x["p95"]))
    if len(links) < 2:
        return "Only one connection is up, so there is nothing to compare"
    if not ok:
        return "None of your connections got a reply"
    if len(ok) == 1:
        return f"Only {ok[0]['name']} got replies"
    best, second = ok[0], ok[1]
    if best["failure_pct"] == second["failure_pct"] and second["p95"] - best["p95"] < 5:
        return f"{best['name']} and {second['name']} are about equally steady right now"
    return (f"{best['name']} is steadier right now: worst 5% at {best['p95']:.0f} ms, "
            f"against {second['p95']:.0f} ms on {second['name']}")


def run(tunnel_name, routes=None, rtt=probes.tcp_rtt, hop=first_hop, rounds=ROUNDS, pause=0.3):
    routes = netinfo.default_routes() if routes is None else routes
    found = {}
    for r in routes:
        if r.get("prefix") == "0.0.0.0/0" and r.get("ip") and r.get("alias") != tunnel_name:
            found.setdefault(r["ip"], r)
    routes = list(found.values())
    samples = {ip: [] for ip in found}
    if routes:
        with ThreadPoolExecutor(max_workers=len(routes)) as pool:
            hops = list(pool.map(hop, found))
            for _ in range(rounds):
                for ip, value in zip(found, pool.map(lambda ip: rtt(TARGET, 443, 1.5, ip)[0], found)):
                    samples[ip].append(value)
                time.sleep(pause)
    links = [{"name": r["alias"], "in_use": i == 0, "gateway": r.get("gateway"),
              "path_confirmed": hops[i] == r.get("gateway") if hops[i] else None, **summarize(samples[r["ip"]])}
             for i, r in enumerate(routes)]
    return {"links": links, "summary": verdict(links), "method": METHOD}


if __name__ == "__main__":
    from core import config
    res = run(config.load_settings()["tunnel_name"])
    print(res["summary"])
    for x in res["links"]:
        print(f"  {x['name']:24} p50 {x['p50']}  p95 {x['p95']}  jitter {x['jitter']}  "
              f"fail {x['failure_pct']}%  path confirmed: {x['path_confirmed']}")
