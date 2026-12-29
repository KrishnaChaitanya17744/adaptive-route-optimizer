"""
Relay scout: before renting a server, time the trip from this PC to the regions you could rent in.

  python -m telemetry.scout

It times a TCP handshake to a public address each provider runs in that region. That is only half
of a relay's path (you -> relay). The other half (relay -> game server) is unknown until a relay exists.
"""

import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from telemetry import probes
from telemetry.stats import summarize

ROUNDS = 20
# Region-specific public endpoints, each checked to answer on 443 (2026-12-28).
PLACES = [
    ("AWS", "Mumbai", "ec2.ap-south-1.amazonaws.com"),
    ("AWS", "Hyderabad", "ec2.ap-south-2.amazonaws.com"),
    ("AWS", "Singapore", "ec2.ap-southeast-1.amazonaws.com"),
    ("Azure", "Pune (Central India)", "centralindia.api.cognitive.microsoft.com"),
    ("Oracle Cloud", "Mumbai", "iaas.ap-mumbai-1.oraclecloud.com"),
    ("Oracle Cloud", "Hyderabad", "iaas.ap-hyderabad-1.oraclecloud.com"),
    ("Vultr", "Mumbai", "bom-in-ping.vultr.com"),
    ("Vultr", "Bangalore", "blr-in-ping.vultr.com"),
    ("Vultr", "Delhi", "del-in-ping.vultr.com"),
    ("Vultr", "Singapore", "sgp-ping.vultr.com"),
]
METHOD = (f"{ROUNDS} TCP handshakes to a public address of each provider in that region, port 443. "
          "Sorted by the worst 5%, "
          "because a relay is for steadiness")


def run(places=PLACES, rounds=ROUNDS, rtt=probes.tcp_rtt, pause=0.3):
    """All places in the same rounds, so a bad moment on your line hits every one of them."""
    def resolve(host):
        try:
            return probes.resolve_ipv4(host)
        except OSError:
            return None

    with ThreadPoolExecutor(max_workers=5) as pool:
        ips = list(pool.map(resolve, [p[2] for p in places]))
        samples = [[] for _ in places]
        for _ in range(rounds):
            for i, value in enumerate(pool.map(lambda ip: rtt(ip, 443, 1.5)[0] if ip else None, ips)):
                samples[i].append(value)
            time.sleep(pause)
    rows = [{"provider": p, "region": r, "host": h, **summarize(s)} for (p, r, h), s in zip(places, samples)]
    rows.sort(key=lambda x: (x["received"] == 0, x["failure_pct"], x["p95"] or 0))
    return {"places": rows, "method": METHOD}


if __name__ == "__main__":
    for row in run()["places"]:
        print(f"{row['provider']:14}{row['region']:24} p50 {row['p50']}  p95 {row['p95']}  "
              f"jitter {row['jitter']}  fail {row['failure_pct']}%")
