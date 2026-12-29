"""
Every stop between this PC and a server, and where the delay is added.

  python -m telemetry.route [host]

Sends ICMP echoes with a growing TTL, all distances at once, through Windows' own IcmpSendEcho (what
tracert uses; no admin). Runs on demand, about 8 s.

A router may answer slowly on purpose while passing traffic on at full speed. So a stop only counts as
slow when everything after it is at least that slow too: `delay_ms` is the lowest median from that stop
to the end, and `added_ms` is what it adds to the stop before.
"""

import ipaddress
import socket
import sys
import time
from concurrent.futures import ThreadPoolExecutor, wait
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from telemetry import probes
from telemetry.fault import _private_block, hop_probe
from telemetry.stats import percentile, summarize
from tunnel import netinfo

ROUNDS, MAX_HOPS, NAMES_WAIT_S = 10, 30, 2.0
METHOD = (f"{ROUNDS} ICMP echoes per stop with a limited TTL, like tracert, 1 ms resolution. "
          "Replies travel back on their own "
          "route, which can differ. Loss isn't shown: so many echoes at once make routers and servers skip some "
          "on purpose. A stop that answers slowly while later ones are fast isn't counted as slow")


def stops(replies, dest_ip):
    """replies: {ttl: [(ip, rtt) or None, ...]}. Rows up to the destination, or to the last stop that answered."""
    rows = []
    for ttl in sorted(replies):
        answers = [r for r in replies[ttl] if r]
        ips = [ip for ip, _ in answers]
        ip = max(set(ips), key=ips.count) if ips else None  # load balancing: the stop seen most often
        rtts = [r[1] if r and r[0] == ip else None for r in replies[ttl]]
        rows.append({"hop": ttl, "ip": ip, "median_ms": percentile([r for r in rtts if r is not None], 50),
                     "reached": ip == dest_ip, "stats": summarize(rtts)})
        if ip == dest_ip:
            break
    while rows and rows[-1]["ip"] is None:
        rows.pop()
    floor = None
    for row in reversed(rows):
        if row["median_ms"] is not None:
            floor = row["median_ms"] if floor is None else min(floor, row["median_ms"])
        row["delay_ms"] = floor if row["median_ms"] is not None else None
    before = 0.0
    for row in rows:
        row["added_ms"] = None if row["delay_ms"] is None else row["delay_ms"] - before
        before = before if row["delay_ms"] is None else row["delay_ms"]
    return rows


def summary(rows):
    known = [r for r in rows if r["added_ms"] is not None]
    if not known:
        return "No stop on the way answered"
    total, top = known[-1]["delay_ms"], max(known, key=lambda r: r["added_ms"])
    end = "" if rows[-1]["reached"] else ". The server itself didn't answer, so this ends at the last stop that did"
    if total < 5:
        return f"The whole way takes {total:.0f} ms, so there is nothing to gain here{end}"
    return f"{top['added_ms']:.0f} of the {total:.0f} ms are added on the way to stop {top['hop']}{end}"


def names(ips, lookup=lambda ip: socket.gethostbyaddr(ip)[0]):
    """Host names the owners published, for as many as answer in time."""
    pool = ThreadPoolExecutor(max_workers=16)
    jobs = {pool.submit(lookup, ip): ip for ip in set(ips)}
    done, _ = wait(jobs, timeout=NAMES_WAIT_S)
    pool.shutdown(wait=False, cancel_futures=True)
    return {jobs[j]: j.result() for j in done if not j.exception()}


def place(row, gateway, left_home):
    ip = row["ip"]
    if not ip:
        return "silent"
    if row["reached"]:
        return "target"
    if ip == gateway:
        return "router"
    if ipaddress.ip_address(ip).is_global:
        return "public"
    # A second router at home shares the private block of the first. ISPs use such addresses inside their network
    # too, so once the way has left home every private address is theirs.
    return "home" if not left_home and gateway and _private_block(ip) == _private_block(gateway) else "isp"


def run(host="1.1.1.1", label=None, probe=lambda dest, ttl: hop_probe(dest, ttl, 600), rounds=ROUNDS, pause=0.2,
        gateway=None, lookup=names):
    dest = probes.resolve_ipv4(host)
    if gateway is None:
        gateway = next((r.get("gateway") for r in netinfo.default_routes() if r.get("prefix") == "0.0.0.0/0"), None)
    replies = {ttl: [] for ttl in range(1, MAX_HOPS + 1)}
    silent = {}
    with ThreadPoolExecutor(max_workers=MAX_HOPS) as pool:
        for i in range(rounds):
            for ttl, reply in zip(list(replies), pool.map(lambda t: probe(dest, t), list(replies))):
                replies[ttl].append(reply)
            if i == 0:  # no need to go further than the destination in the next rounds
                end = next((t for t, r in replies.items() if r[0] and r[0][0] == dest), MAX_HOPS)
                # one spare stop: the route may be a hop longer next time
                replies = {t: r for t, r in replies.items() if t <= end + 1}
            if i == 2:  # each silent stop costs a full timeout per round: three tries are enough
                silent = {t: r for t, r in replies.items() if not any(r)}
                replies = {t: r for t, r in replies.items() if t not in silent}
            time.sleep(pause)
    replies.update(silent)
    rows = stops(replies, dest)
    known = lookup([r["ip"] for r in rows if r["ip"]])
    left_home = False
    for r in rows:
        r["name"] = known.get(r["ip"])
        r["place"] = place(r, gateway, left_home)
        left_home = left_home or r["place"] in ("isp", "public")
    return {"target": label or host, "ip": dest, "stops": rows, "summary": summary(rows), "method": METHOD}


if __name__ == "__main__":
    res = run(sys.argv[1] if len(sys.argv) > 1 else "1.1.1.1")
    print(res["summary"])
    for s in res["stops"]:
        print(f"  {s['hop']:2}  {s['ip'] or '*':16} "
              + (f"{s['median_ms']:5.0f} ms  +{s['added_ms']:.0f}  {s['name'] or s['place']}"
                                                         if s["ip"] else "no answer"))
