#!/usr/bin/env python3
"""
VPS-side probe agent (stdlib only). Measures the VPS -> target leg so the client can
estimate the tunnel path to a target it is not (yet) routing through the tunnel:
  estimated tunnel RTT = client->VPS (UDP echo through the tunnel) + VPS->target (this agent)

Safety:
  * listens on the WireGuard tunnel address only (10.8.0.1) and answers only peers inside
    the tunnel subnet, i.e. authenticated WireGuard clients;
  * refuses non-public destinations (no probing of the VPS's private network or cloud
    metadata service);
  * caps probes per request and requests per second.

Request (JSON over UDP): {"magic": "ARO-AGENT1", "id": "...", "method": "tcp"|"icmp",
                          "ip": "1.2.3.4", "port": 443, "count": 5, "interval": 0.2}
Reply: {"id": "...", "samples": [ms or null, ...], "error": null}

Usage:  python3 probe_agent.py --host 10.8.0.1 --port 51822 --subnet 10.8.0.0/24
"""

import argparse
import ipaddress
import json
import re
import socket
import subprocess
import time

MAGIC = "ARO-AGENT1"
MAX_COUNT = 20
_PING_TIME = re.compile(r"time[=<]([\d.]+)\s*ms")


def tcp_rtt(ip, port, timeout=2.0):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(timeout)
    try:
        t = time.perf_counter()
        rc = s.connect_ex((ip, port))
        return (time.perf_counter() - t) * 1000 if rc == 0 else None
    except OSError:
        return None
    finally:
        s.close()


def icmp_rtt(ip, timeout=2):
    try:
        out = subprocess.run(["ping", "-n", "-c", "1", "-W", str(int(timeout)), ip],
                             capture_output=True, text=True, timeout=timeout + 1).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = _PING_TIME.search(out)
    return float(m.group(1)) if m else None


def validate(req, src_ip, subnet):
    """Return an error string, or None if the request is acceptable."""
    if ipaddress.ip_address(src_ip) not in subnet:
        return "source not in tunnel subnet"
    if req.get("magic") != MAGIC:
        return "bad magic"
    try:
        dst = ipaddress.IPv4Address(str(req.get("ip")))
    except ValueError:
        return "bad ip"
    if not dst.is_global:
        return "destination must be a public address"
    if req.get("method") not in ("tcp", "icmp"):
        return "bad method"
    if req["method"] == "tcp" and not (isinstance(req.get("port"), int) and 1 <= req["port"] <= 65535):
        return "bad port"
    if not (isinstance(req.get("count"), int) and 1 <= req["count"] <= MAX_COUNT):
        return f"count must be 1-{MAX_COUNT}"
    interval = req.get("interval", 0.2)
    if not isinstance(interval, (int, float)) or not 0 <= interval <= 60:
        return "bad interval"
    return None


def measure(req):
    samples = []
    interval = min(max(float(req.get("interval", 0.2)), 0.05), 1.0)
    for i in range(req["count"]):
        samples.append(tcp_rtt(req["ip"], req["port"]) if req["method"] == "tcp" else icmp_rtt(req["ip"]))
        if i < req["count"] - 1:
            time.sleep(interval)
    return [round(s, 3) if s is not None else None for s in samples]


def serve(host, port, subnet, max_rps=5):
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind((host, port))
    subnet = ipaddress.ip_network(subnet)
    recent = []
    while True:
        data, addr = sock.recvfrom(2048)
        now = time.monotonic()
        recent = [t for t in recent if now - t < 1.0]
        if len(recent) >= max_rps:
            continue
        recent.append(now)
        try:
            req = json.loads(data)
        except (ValueError, RecursionError):
            continue
        if not isinstance(req, dict):
            continue
        err = validate(req, addr[0], subnet)
        reply = {"id": req.get("id"), "samples": [] if err else measure(req), "error": err}
        sock.sendto(json.dumps(reply).encode(), addr)


def main():
    p = argparse.ArgumentParser(description="ARO VPS probe agent")
    p.add_argument("--host", default="10.8.0.1")
    p.add_argument("--port", type=int, default=51822)
    p.add_argument("--subnet", default="10.8.0.0/24")
    a = p.parse_args()
    print(f"probe agent on {a.host}:{a.port}, clients from {a.subnet}", flush=True)
    serve(a.host, a.port, a.subnet)


if __name__ == "__main__":
    main()
