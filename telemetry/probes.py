"""
The one and only measurement module.

Three probe methods, each honest about what it measures:
  tcp       TCP handshake time of connect(). No admin needed. A lost SYN shows up as a
            timeout / connect failure (or a ~1 s+ spike), so failures are *connect
            failures*, not packet loss.
  icmp      ICMP echo RTT (icmplib, unprivileged). Many hosts rate-limit or drop ICMP.
  udp_echo  UDP echo to our own listener (relay/udp_echo.py). The only method that gives
            real UDP packet loss, reordering and jitter — the traffic type games use.

Every probe can be bound to a source IP. Binding to the physical NIC's address or to the
tunnel address picks the path (direct vs tunnel) so both can be measured side by side.
"""

import json
import os
import socket
import struct
import time
from concurrent.futures import ThreadPoolExecutor

import icmplib

from relay.udp_echo import MAGIC
from telemetry.stats import summarize

LABELS = {
    "tcp": "TCP handshake RTT (connect time); failures are connect failures, not packet loss",
    "icmp": "ICMP echo RTT; some hosts rate-limit or drop ICMP",
    "udp_echo": "UDP echo RTT to our own listener; failures are real UDP packet loss",
}

_ECHO_HEADER = struct.Struct("!4s4sIQ")  # magic, run id, sequence, send time (ns)


def resolve_ipv4(host):
    return socket.getaddrinfo(host, None, socket.AF_INET)[0][4][0]


def tcp_rtt(ip, port, timeout=2.0, source_ip=None):
    """Return (rtt_ms, error). rtt_ms is None on failure."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.settimeout(timeout)
        if source_ip:
            sock.bind((source_ip, 0))
        start = time.perf_counter()
        rc = sock.connect_ex((ip, port))
        elapsed = (time.perf_counter() - start) * 1000
        return (elapsed, None) if rc == 0 else (None, f"connect error {rc}")
    except OSError as e:
        return None, f"{type(e).__name__}: {e}"
    finally:
        sock.close()


def icmp_rtt(ip, timeout=2.0, source_ip=None):
    """Return (rtt_ms, error) for one ICMP echo."""
    try:
        host = icmplib.ping(ip, count=1, timeout=timeout, privileged=False, source=source_ip)
    except (icmplib.exceptions.ICMPLibError, OSError) as e:
        return None, f"{type(e).__name__}: {e}"
    return (host.rtts[0], None) if host.rtts else (None, "no reply")


def together(probes, rounds, pause):
    """[[result per round] per probe]: all probes at the same moment, every `pause` seconds. A slow reply
    doesn't hold up the next round, so a bad line takes no longer to test than a good one."""
    with ThreadPoolExecutor(max_workers=32) as pool:
        started, jobs = time.perf_counter(), []
        for i in range(rounds):
            time.sleep(max(0.0, started + i * pause - time.perf_counter()))
            jobs.append([pool.submit(p) for p in probes])
        return [[row[k].result() for row in jobs] for k in range(len(probes))]


def icmp_rounds(ips, rounds, pause, timeout=1.0, rtt=icmp_rtt):
    return together([lambda ip=ip: rtt(ip, timeout)[0] for ip in ips], rounds, pause)


def udp_echo_series(ip, port, count=50, interval=0.02, timeout=1.0, source_ip=None):
    """
    Send `count` sequenced datagrams to a UDP echo listener.
    Returns (samples, reordered): samples[i] is the RTT of datagram i in ms or None if lost.
    """
    run_id = os.urandom(4)
    samples = [None] * count
    sent_at = {}
    highest, reordered = -1, 0
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        if source_ip:
            sock.bind((source_ip, 0))

        def drain(deadline):
            nonlocal highest, reordered
            while True:
                remaining = deadline - time.perf_counter()
                if remaining <= 0:
                    return
                sock.settimeout(remaining)
                try:
                    data, _ = sock.recvfrom(2048)
                except socket.timeout:
                    return
                except ConnectionResetError:  # ICMP port unreachable, Windows-specific
                    continue
                now = time.perf_counter()
                if len(data) < _ECHO_HEADER.size:
                    continue
                magic, rid, seq, _ = _ECHO_HEADER.unpack_from(data)
                if magic != MAGIC or rid != run_id or not 0 <= seq < count or samples[seq] is not None:
                    continue
                samples[seq] = (now - sent_at[seq]) * 1000
                if seq < highest:
                    reordered += 1
                highest = max(highest, seq)

        for seq in range(count):
            t = time.perf_counter()
            sent_at[seq] = t
            try:
                sock.sendto(_ECHO_HEADER.pack(MAGIC, run_id, seq, time.time_ns()), (ip, port))
            except OSError:
                pass  # counted as lost
            drain(t + interval)
        drain(time.perf_counter() + timeout)
    finally:
        sock.close()
    return samples, reordered


def probe_target(target, probe_cfg, source_ip=None, path="direct"):
    """
    Measure one target (a dict from profiles.json) and return a JSON-friendly result.
    `path` is just a label ("direct" / "tunnel") recorded with the result.
    """
    method = target["method"]
    result = {
        "name": target["name"],
        "host": target["host"],
        "port": target.get("port"),
        "method": method,
        "role": target.get("role", "anchor"),
        "label": target.get("label", ""),
        "method_note": LABELS[method],
        "path": path,
        "source_ip": source_ip,
        "timestamp": time.time(),
    }
    errors = []
    reordered = None
    try:
        ip = resolve_ipv4(target["host"])
    except OSError as e:
        ip = None
        errors.append(f"dns: {e}")
    result["ip"] = ip

    if ip is None:
        samples = [None] * (probe_cfg["echo_count"] if method == "udp_echo" else probe_cfg["count"])
    elif method == "udp_echo":
        samples, reordered = udp_echo_series(ip, target["port"], probe_cfg["echo_count"],
                                             probe_cfg["echo_interval_s"], probe_cfg["timeout_s"], source_ip)
        if all(s is None for s in samples):
            errors.append("no echo replies")
    else:
        samples = []
        for i in range(probe_cfg["count"]):
            if method == "tcp":
                rtt, err = tcp_rtt(ip, target["port"], probe_cfg["timeout_s"], source_ip)
            else:
                rtt, err = icmp_rtt(ip, probe_cfg["timeout_s"], source_ip)
            samples.append(rtt)
            if err and err not in errors:
                errors.append(err)
            if i < probe_cfg["count"] - 1:
                time.sleep(probe_cfg["interval_s"])

    result["samples"] = [round(s, 3) if s is not None else None for s in samples]
    result["errors"] = errors[:3]
    if reordered is not None:
        result["reordered"] = reordered
    result.update(summarize(samples))
    result["status"] = "ok" if result["received"] else "failed"
    return result


def agent_query(agent_ip, agent_port, target_ip, method, port=None, count=5, interval=0.2,
                timeout=8.0, source_ip=None):
    """
    Ask the VPS probe agent (relay/probe_agent.py) to measure VPS -> target.
    Returns a list of samples (ms / None) or raises OSError / ValueError on failure.
    """
    req_id = os.urandom(4).hex()
    req = {"magic": "ARO-AGENT1", "id": req_id, "method": method, "ip": target_ip,
           "port": port, "count": count, "interval": interval}
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        if source_ip:
            sock.bind((source_ip, 0))
        sock.settimeout(timeout)
        sock.sendto(json.dumps(req).encode(), (agent_ip, agent_port))
        while True:
            data, _ = sock.recvfrom(4096)
            reply = json.loads(data)
            if reply.get("id") == req_id:
                break
    finally:
        sock.close()
    if reply.get("error"):
        raise ValueError(f"agent refused: {reply['error']}")
    return reply["samples"]


def estimated_tunnel_result(target, relay_result, vps_samples):
    """
    Combine relay leg (client->VPS UDP echo) with VPS->target samples into an ESTIMATED
    tunnel-path result. Pairs sample i of each leg so variability of both legs shows up.
    """
    relay = [s for s in relay_result["samples"]]
    combined = [a + b if a is not None and b is not None else None for a, b in zip(relay, vps_samples)]
    out = {k: v for k, v in relay_result.items() if k in ("source_ip", "timestamp")}
    out.update({
        "name": target["name"], "host": target["host"], "port": target.get("port"), "method": target["method"],
        "role": target.get("role", "anchor"), "label": target.get("label", ""), "path": "tunnel",
        "estimated": True,
        "method_note": "ESTIMATE: relay leg (UDP echo through tunnel) + VPS->target leg (probe agent), "
                       "not one end-to-end probe",
        "ip": None, "samples": [round(s, 3) if s is not None else None for s in combined], "errors": [],
    })
    out.update(summarize(combined))
    out["status"] = "ok" if out["received"] else "failed"
    return out
