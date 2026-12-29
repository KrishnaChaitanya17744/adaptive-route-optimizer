"""
Per-process network endpoints from Windows' own tables (no admin, no extra packages):
  * TCP: established connections with remote address + owning PID
  * UDP: local sockets with owning PID. Windows does not record UDP
    remote addresses, so finding a game's UDP server needs a capture (discovery/capture.py).
"""

import ipaddress

from tunnel import netinfo


def is_public(ip):
    try:
        return ipaddress.ip_address(ip).is_global
    except ValueError:
        return False


def endpoint_table():
    names = netinfo.processes()
    return [{**r, "process": names.get(r["pid"])} for r in netinfo.sockets()]


def for_process(rows, process):
    """Rows of one process (case-insensitive name match, '.exe' optional)."""
    want = process.lower() if process.lower().endswith(".exe") else process.lower() + ".exe"
    return [r for r in rows if (r.get("process") or "").lower() == want]


def tcp_remotes(rows):
    """Public TCP remote endpoints, most connections first: [(ip, port, count)]."""
    counts = {}
    for r in rows:
        if r["proto"] == "tcp" and is_public(r.get("remote")):
            key = (r["remote"], r["rport"])
            counts[key] = counts.get(key, 0) + 1
    return sorted(((ip, port, n) for (ip, port), n in counts.items()), key=lambda x: -x[2])


def udp_local_ports(rows):
    return {r["lport"]: r["pid"] for r in rows if r["proto"] == "udp"}


def top_processes(rows, limit=15):
    """Processes with the most public TCP flows or UDP sockets: [(name, tcp, udp)]."""
    stats = {}
    for r in rows:
        name = r.get("process") or f"pid {r['pid']}"
        tcp, udp = stats.get(name, (0, 0))
        if r["proto"] == "tcp" and is_public(r.get("remote")):
            tcp += 1
        elif r["proto"] == "udp":
            udp += 1
        stats[name] = (tcp, udp)
    return sorted(((n, t, u) for n, (t, u) in stats.items() if t or u), key=lambda x: -(x[1] + x[2]))[:limit]
