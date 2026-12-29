"""
Fault localisation: is a bad connection your Wi-Fi/router, your ISP, or further out?

  python -m telemetry.fault            # one check, printed

Runs on demand (about 15 s), never in the measurement loop:
  1. Windows `tracert` (works without admin) finds your router and the first ISP hop.
  2. 20 rounds, in each at the same moment: an ICMP ping to the router, a TTL-limited probe to the
     ISP hop (ISP routers often ignore pings but do send "time expired", which is what tracert
     times), and the profile's first anchor with its own method.
  3. Wi-Fi signal from Windows' WLAN service when on Wi-Fi.
The first segment that looks bad is the likely culprit. Routers often answer pings at low
priority, so a slow hop *followed by fast hops* is not blamed; every result says this.
"""

import ctypes
import ipaddress
import re
import socket
import subprocess
import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from telemetry import probes, wifi
from telemetry.stats import answers_late, summarize

PINGS = 20
METHOD_NOTE = (f"{PINGS} rounds, all three timed at the same moments. Router: ICMP ping. ISP hop: TTL-limited probe, "
               "timed like tracert (1 ms resolution). Routers may answer slowly on purpose, "
               "so hop numbers are indicative, not exact")
_HOP_RE = re.compile(r"^\s*(\d+)\s+.*?(\d{1,3}(?:\.\d{1,3}){3})\s*$")


def parse_tracert(text):
    """[(hop_number, ip)] from `tracert -d` output; hops that timed out are skipped."""
    return [(int(m.group(1)), m.group(2)) for m in map(_HOP_RE.match, text.splitlines()) if m]


def _private_block(ip):
    a = ipaddress.IPv4Address(ip)
    for net in ("192.168.0.0/16", "172.16.0.0/12", "10.0.0.0/8"):
        if a in ipaddress.IPv4Network(net):
            return net
    return None


def pick_isp_hop(hops, gateway):
    """First hop after your own network. Hops in the same private block as the gateway
    (a mesh node behind the main router, say) still count as your network."""
    # shortcut: assumes your LAN uses one private block (192.168.x.x is typical); an ISP that
    # also hands out 192.168.x.x inside its network is then counted as yours
    home = _private_block(gateway) if gateway else None
    for _, ip in hops:
        if ip == gateway or (home and _private_block(ip) == home):
            continue
        return ip
    return None


class _IpOptions(ctypes.Structure):
    _fields_ = [("Ttl", ctypes.c_ubyte), ("Tos", ctypes.c_ubyte), ("Flags", ctypes.c_ubyte),
                ("OptionsSize", ctypes.c_ubyte), ("OptionsData", ctypes.c_void_p)]


class _EchoReply(ctypes.Structure):
    _fields_ = [("Address", ctypes.c_uint32), ("Status", ctypes.c_ulong), ("RoundTripTime", ctypes.c_ulong),
                ("DataSize", ctypes.c_ushort), ("Reserved", ctypes.c_ushort), ("Data", ctypes.c_void_p),
                ("Options", _IpOptions)]


_TTL_EXPIRED = 11013  # IP_TTL_EXPIRED_TRANSIT


def hop_probe(dest_ip, ttl, timeout_ms=1000):
    """(ip, RTT in ms) of whoever answers an echo to `dest_ip` with the given TTL: a router on the way
    or the destination. Via Windows IcmpSendEcho (what tracert uses; no admin). None if no reply."""
    iphlp = ctypes.WinDLL("iphlpapi")
    iphlp.IcmpCreateFile.restype = ctypes.c_void_p
    handle = iphlp.IcmpCreateFile()
    try:
        opts = _IpOptions(Ttl=ttl)
        buf = ctypes.create_string_buffer(ctypes.sizeof(_EchoReply) + 64)
        dest = int.from_bytes(socket.inet_aton(dest_ip), "little")
        n = iphlp.IcmpSendEcho(ctypes.c_void_p(handle), ctypes.c_uint32(dest), b"aro-fault", 9,
                               ctypes.byref(opts), buf, len(buf), timeout_ms)
        if not n:
            return None
        reply = _EchoReply.from_buffer(buf)
        addr = socket.inet_ntoa(reply.Address.to_bytes(4, "little"))
        return (addr, float(reply.RoundTripTime)) if reply.Status in (0, _TTL_EXPIRED) else None
    finally:
        iphlp.IcmpCloseHandle(ctypes.c_void_p(handle))


def ttl_probe(dest_ip, ttl, hop_ip, timeout_ms=1000):
    """RTT (ms) of the reply from `hop_ip`, a router `ttl` stops away towards `dest_ip`. None if no reply."""
    reply = hop_probe(dest_ip, ttl, timeout_ms)
    return reply[1] if reply and reply[0] == hop_ip else None


def trace_hops(dest_ip):
    """[(hop_number, ip)] of the first six hops towards `dest_ip`; empty if tracert fails."""
    try:
        return parse_tracert(subprocess.run(["tracert", "-d", "-h", "6", "-w", "600", dest_ip], capture_output=True,
                                            text=True, timeout=60).stdout)
    except (OSError, subprocess.SubprocessError):
        return []


def find_isp_hop(dest_ip, gateway):
    """(ip, ttl) of the first hop inside the ISP, or None."""
    hops = trace_hops(dest_ip)
    isp = pick_isp_hop(hops, gateway)
    return next(((ip, n) for n, ip in hops if ip == isp), None) if isp else None


class _IfRow(ctypes.Structure):  # MIB_IFROW
    _fields_ = [("wszName", ctypes.c_wchar * 256), ("dwIndex", ctypes.c_ulong), ("dwType", ctypes.c_ulong),
                ("dwMtu", ctypes.c_ulong), ("dwSpeed", ctypes.c_ulong), ("dwPhysAddrLen", ctypes.c_ulong),
                ("bPhysAddr", ctypes.c_ubyte * 8), ("dwAdminStatus", ctypes.c_ulong), ("dwOperStatus", ctypes.c_ulong),
                ("dwLastChange", ctypes.c_ulong), ("dwInOctets", ctypes.c_ulong), ("dwInUcastPkts", ctypes.c_ulong),
                ("dwInNUcastPkts", ctypes.c_ulong), ("dwInDiscards", ctypes.c_ulong), ("dwInErrors", ctypes.c_ulong),
                ("dwInUnknownProtos", ctypes.c_ulong), ("dwOutOctets", ctypes.c_ulong),
                ("dwOutUcastPkts", ctypes.c_ulong),
                ("dwOutNUcastPkts", ctypes.c_ulong), ("dwOutDiscards", ctypes.c_ulong), ("dwOutErrors", ctypes.c_ulong),
                ("dwOutQLen", ctypes.c_ulong), ("dwDescrLen", ctypes.c_ulong), ("bDescr", ctypes.c_ubyte * 256)]


def interface_bytes(if_index):
    """(bytes received, bytes sent) of a network adapter; 32-bit counters that wrap. None if unknown."""
    if if_index is None:
        return None
    row = _IfRow(dwIndex=if_index)
    if ctypes.WinDLL("iphlpapi").GetIfEntry(ctypes.byref(row)) != 0:
        return None
    return row.dwInOctets, row.dwOutOctets


def _bad(summary, jitter_ms, loss_pct):
    if not summary or not summary["sent"]:
        return False
    return summary["received"] == 0 or summary["failure_pct"] >= loss_pct or summary["jitter"] > jitter_ms


def classify(segments, wifi_signal, jitter_ms=20.0, loss_pct=20.0):
    """
    segments: ordered [(key, summary-or-None)] for "local", "isp", "internet".
    Returns (verdict_key, sentence). A bad hop is only blamed if the hops after it are
    bad too - otherwise it is a router answering pings at low priority.
    """
    keys = [k for k, s in segments if s]
    stats = dict(segments)
    bad = {k: _bad(stats[k], jitter_ms, loss_pct) for k in keys}
    # replies that come later than those from further out are the router's own slowness, unless it's all silent
    late = {k: stats[k]["received"] > 0 and any(answers_late(stats[k], stats[j]) for j in keys[i + 1:])
            for i, k in enumerate(keys)}
    if wifi_signal is not None and wifi_signal < 40:
        return "local", f"Weak Wi-Fi signal ({wifi_signal}%). Move closer to the router or use a cable"
    for i, k in enumerate(keys):
        if bad[k] and not late[k] and all(bad[j] for j in keys[i + 1:]):
            if i and bad[keys[i - 1]]:  # and it answers late, or it would have been blamed
                return "unclear", ("The connection is unsteady, but a router on the way answers pings too late to tell "
                                   "whether the problem starts at your Wi-Fi or behind it")
            return k, {"local": "The problem starts at your router or Wi-Fi",
                       "isp": "Your router looks fine; the problem starts inside your ISP",
                       "internet": "Your router and ISP look fine; the problem is beyond your ISP"}[k]
    return "none", "No problem found on any segment right now"


# Can a relay fix it? Relay traffic still crosses your Wi-Fi, router and the ISP's access network,
# so a relay can only route around problems that start beyond the ISP. None = nothing to fix.
ADVICE = {
    "local": (False, "A relay can't fix this: relay traffic crosses the same Wi-Fi and router. "
                     "Fix the local link first (closer to the router, 5 GHz, or a cable)"),
    "isp": (False, "A relay can't fix this: relay traffic still leaves through your ISP's first hop. "
                   "Try the hotspot, or report it to your ISP with this result"),
    "internet": (True, "A relay may help: it takes a different route past your ISP. "
                       "Compare both paths once a relay is set up"),
    "unclear": (None, "Not known yet. First compare with a cable, or with your phone's connection: "
                      "a relay can't fix Wi-Fi, "
                      "only what starts past your ISP"),
    "none": (None, "Nothing to fix right now. If games still lag, try \"Lag when the line is busy\": "
                   "downloads on your network are a common cause"),
}


def advice(verdict):
    helps, text = ADVICE[verdict]
    return {"relay_helps": helps, "text": text}


def run(anchor=None, gateway=None, jitter_ms=20.0):
    """One full check. `anchor` is a profile target used for the internet segment."""
    from tunnel import netinfo
    if gateway is None:
        try:
            gateway = next((r.get("gateway") for r in netinfo.default_routes()
                            if r.get("prefix") == "0.0.0.0/0" and r.get("gateway")), None)
        except (RuntimeError, OSError, ValueError):
            gateway = None
    dest = anchor["host"] if anchor else "1.1.1.1"
    try:
        dest_ip = probes.resolve_ipv4(dest)
        hops = trace_hops(dest_ip)
    except OSError:
        dest_ip, hops = None, []
    gateway = gateway or (hops[0][1] if hops else None)
    isp = pick_isp_hop(hops, gateway)
    isp_ttl = next((n for n, ip in hops if ip == isp), None)
    jobs = {}
    if gateway:
        jobs["local"] = lambda: probes.icmp_rtt(gateway, 1.0)[0]
    if isp:
        jobs["isp"] = lambda: ttl_probe(dest_ip, isp_ttl, isp)
    if anchor:
        jobs["internet"] = ((lambda: None) if not dest_ip else
                            (lambda: probes.tcp_rtt(dest_ip, anchor["port"], 1.0)[0]) if anchor["method"] == "tcp" else
                            (lambda: probes.icmp_rtt(dest_ip, 1.0)[0]))
    timed = dict(zip(jobs, map(summarize, probes.together(list(jobs.values()), PINGS, 0.25))))
    segments = [(k, timed.get(k)) for k in ("local", "isp", "internet")]
    signal = wifi.signal_pct()
    verdict, sentence = classify(segments, signal, jitter_ms)
    names = {"local": f"Your router ({gateway})" if gateway else "Your router",
             "isp": f"First ISP hop ({isp})" if isp else "First ISP hop",
             "internet": anchor.get("label") or anchor["name"] if anchor else "Internet"}
    return {"verdict": verdict, "summary": sentence, "advice": advice(verdict), "wifi_signal_pct": signal,
            "method": METHOD_NOTE,
            "segments": [{"key": k, "name": names[k], "stats": s} for k, s in segments]}


if __name__ == "__main__":
    from core import config
    settings, profiles = config.load_settings(), config.load_profiles()
    anchors = [t for t in config.measurable(config.profile_targets(profiles, settings["active_profile"]))
               if t.get("role", "anchor") == "anchor"]
    res = run(anchors[0] if anchors else None, jitter_ms=settings["engine"]["jitter_critical_ms"])
    print(f"{res['summary']}  (Wi-Fi signal: {res['wifi_signal_pct']}%)")
    for seg in res["segments"]:
        s = seg["stats"]
        print(f"  {seg['name']:34} " + (f"p50 {s['p50']} ms  jitter {s['jitter']} ms  fail {s['failure_pct']}%"
                                        if s and s.get("received") else "no replies / not found"))
    print(f"  method: {res['method']}")
