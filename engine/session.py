"""
Session gate: is a latency-sensitive session live right now?

Switching routes changes the public source address of steered traffic, which drops live
UDP game sessions and TCP sessions (RDP, calls, trading). So automatic changes are only
applied when no protected process has a realtime socket open / a flow to the affected
prefixes. Conservative by design: any UDP socket owned by a protected process counts as a
live session (Windows doesn't expose UDP remote addresses without a capture).
"""

import ipaddress
import re

from tunnel import netinfo

_NAME_RE = re.compile(r"^[\w.\- ]{1,64}\.exe$", re.IGNORECASE)


def valid_process_names(names):
    return [n for n in dict.fromkeys(names) if _NAME_RE.match(n)]


def protected_activity(process_names):
    """Rows for the named programs that are running: the process, then its sockets."""
    wanted = {n.lower() for n in valid_process_names(process_names)}
    pids = {pid: name for pid, name in netinfo.processes().items() if name.lower() in wanted} if wanted else {}
    if not pids:
        return []
    return [{"kind": "process", "pid": pid, "name": name} for pid, name in pids.items()] + \
        [{"kind": r["proto"], **r} for r in netinfo.sockets() if r["pid"] in pids]


def session_active(rows, prefixes):
    """Return (active, reason) from protected_activity() rows."""
    names = {r["pid"]: r["name"] for r in rows if r.get("kind") == "process"}
    nets = [ipaddress.ip_network(p, strict=False) for p in prefixes]
    for r in rows:
        if r.get("kind") == "udp":
            return True, f"{names.get(r['pid'], r['pid'])} has a UDP socket open (realtime session likely)"
    for r in rows:
        if r.get("kind") == "tcp":
            try:
                addr = ipaddress.ip_address(r["remote"])
            except ValueError:
                continue
            if any(addr in n for n in nets if n.version == addr.version):
                return True, f"{names.get(r['pid'], r['pid'])} has a live TCP flow to {addr}"
    return False, "no protected session active"
