"""
Does UDP get through from here, and does it behave like the pings this app measures with?

  python -m telemetry.udp

Games and WireGuard both use UDP. Some campus, office and hotel networks block it, and a relay can't work there.
Public STUN servers answer one small UDP packet with the address and port they saw it come from. Only the port is
looked at, to see whether the network keeps it the same. The address is never kept, shown or logged.
"""

import os
import socket
import struct
import sys
import time
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from telemetry import probes, trial
from telemetry.stats import summarize

SERVERS = [("Cloudflare", "stun.cloudflare.com", 3478), ("Google", "stun.l.google.com", 19302)]
ROUNDS, PAUSE_S = 40, 0.2
COOKIE = 0x2112A442
METHOD = (f"{ROUNDS} STUN requests (UDP) and {ROUNDS} ICMP pings to each server at the same moments, "
          "in about 8 seconds. An unanswered request can also be "
          "the server's choice. It doesn't show whether port 51820, WireGuard's usual one, is open: "
          "only your own server can")


def parse(data, tid):
    """The port the server saw (XOR-MAPPED-ADDRESS), 0 if the reply has none, None if it isn't our reply."""
    if len(data) < 20 or struct.unpack_from("!HHI", data)[0::2] != (0x0101, COOKIE) or data[8:20] != tid:
        return None
    i = 20
    while i + 8 <= len(data):
        kind, size = struct.unpack_from("!HH", data, i)
        if kind == 0x0020 and size >= 4:
            return struct.unpack_from("!H", data, i + 6)[0] ^ (COOKIE >> 16)
        i += 4 + (size + 3) // 4 * 4
    return 0


def ask(sock, ip, port, timeout=1.0):
    """(rtt_ms, port the server saw), or (None, None)."""
    tid = os.urandom(12)
    start = time.perf_counter()
    try:
        sock.sendto(struct.pack("!HHI", 1, 0, COOKIE) + tid, (ip, port))
        while (left := start + timeout - time.perf_counter()) > 0:
            sock.settimeout(left)
            try:
                data, sender = sock.recvfrom(2048)
            except ConnectionResetError:  # ICMP port unreachable, Windows-specific
                continue
            seen = parse(data, tid) if sender == (ip, port) else None
            if seen is not None:
                return (time.perf_counter() - start) * 1000, seen
    except OSError:
        pass
    return None, None


def stun_rtt(ip, port):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        return ask(sock, ip, port)[0]


def same_port(places):
    """Does one socket keep its outside port towards different servers? None when it can't be told."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        seen = [ask(sock, ip, port)[1] for ip, port in places]
    return len(set(seen)) == 1 if len(seen) > 1 and all(seen) else None


def against_ping(udp, ping):
    """'better', 'worse' or 'same' as ping, by the same strict rule as "test a change". None without both."""
    if not any(udp) or not any(ping):
        return None
    return trial.versus({"parts": trial.part_means(udp)}, {"parts": trial.part_means(ping)})


def judge(servers, same):
    """servers: [{name, udp, ping, against_ping}]."""
    heard = [s for s in servers if s["udp"]["received"]]
    if not heard:
        if any(s["ping"]["received"] for s in servers):
            return False, ("Pings get through but UDP doesn't. This network seems to block it, "
                           "so a relay can't work here and many online games won't either")
        return False, "No replies at all. Is this PC online?"
    views = {s["against_ping"] for s in heard}
    if views == {"worse"}:
        text = ("UDP gets through, but does worse than ping here. "
                "Your games may feel worse than the ping numbers in this app")
    elif views == {"better"}:
        text = ("UDP gets through, and does better than ping here. "
                "Your games may feel better than the ping numbers in this app")
    elif None in views:
        text = "UDP gets through"
    else:
        text = ("UDP gets through, and does neither better nor worse than ping. "
                "So the ping numbers in this app are a fair guide to it")
    if same is False:
        text += (". Your network changes the outside port for every server, "
                 "which can trouble voice chat and games hosted by a player")
    return True, text


def run(resolve=probes.resolve_ipv4, stun=stun_rtt, icmp=probes.icmp_rtt, nat=same_port, rounds=ROUNDS, pause=PAUSE_S):
    found = []
    for name, host, port in SERVERS:
        try:
            found.append((name, resolve(host), port))
        except OSError:
            continue
    if not found:
        raise OSError("Couldn't look up the test servers. Is this PC online?")
    same = nat([(ip, port) for _, ip, port in found])
    jobs = [job for _, ip, port in found
            for job in (lambda ip=ip, port=port: stun(ip, port), lambda ip=ip: icmp(ip, 1.0)[0])]
    series = probes.together(jobs, rounds, pause)
    servers = [{"name": name, "port": port, "udp": summarize(series[2 * i]), "ping": summarize(series[2 * i + 1]),
                "against_ping": against_ping(series[2 * i], series[2 * i + 1])}
               for i, (name, _, port) in enumerate(found)]
    works, summary = judge(servers, same)
    return {"works": works, "summary": summary, "servers": servers, "same_port": same, "method": METHOD}


if __name__ == "__main__":
    res = run()
    print(res["summary"])
    for s in res["servers"]:
        for kind in ("udp", "ping"):
            x = s[kind]
            print(f"  {s['name']:11} {kind:5} p50 {x['p50']}  p95 {x['p95']}  jitter {x['jitter']}  "
                  f"unanswered {x['failure_pct']}%")
