"""
Measurable stand-ins ("anchors") for endpoints that ignore probes.

Game servers usually drop unsolicited packets, so we measure the *path*: the endpoint
itself over ICMP if it answers, otherwise the last router on the way to it that answers
(traceroute; needs admin for ICMP time-exceeded replies). Each anchor's label says exactly
what it is so no number is presented as "the game server ping" when it isn't.
"""

import ipaddress

import icmplib

from telemetry.probes import icmp_rtt


def answers_icmp(ip, tries=3):
    return any(icmp_rtt(ip, timeout=1.5)[0] is not None for _ in range(tries))


def last_responsive_hop(ip, max_hops=30):
    """Closest public router before `ip` that answers, or None. Needs administrator rights."""
    try:
        hops = icmplib.traceroute(ip, count=1, timeout=1, max_hops=max_hops, fast=True)
    except (icmplib.exceptions.ICMPLibError, OSError):
        return None
    candidates = [h for h in hops if h.address != ip and ipaddress.ip_address(h.address).is_global]
    return candidates[-1].address if candidates else None


def anchors_for(ip, name, port=None, proto="udp", allow_traceroute=True):
    """Profile target entries for one discovered endpoint (endpoint itself + nearest anchor)."""
    out = []
    if answers_icmp(ip):
        out.append({"name": f"{name}_icmp", "host": ip, "method": "icmp", "role": "app_endpoint",
                    "label": f"{name} endpoint {ip} itself (ICMP; the app uses {proto.upper()} {port})"})
    else:
        # Not measurable itself but still the address to steer; probed via TCP only if it was a TCP flow.
        if proto == "tcp" and port:
            out.append({"name": f"{name}_tcp", "host": ip, "port": int(port), "method": "tcp",
                        "role": "app_endpoint", "label": f"{name} endpoint {ip}:{port} (TCP handshake)"})
        else:
            out.append({"name": f"{name}_ep", "host": ip, "method": "icmp", "role": "app_endpoint", "measure": False,
                        "label": f"{name} endpoint {ip} (does not answer probes; kept for steering only)"})
        hop = last_responsive_hop(ip) if allow_traceroute else None
        if hop:
            out.append({"name": f"{name}_hop", "host": hop, "method": "icmp", "role": "anchor",
                        "label": f"Last answering router before {name} endpoint {ip} (ICMP)"})
    return out
