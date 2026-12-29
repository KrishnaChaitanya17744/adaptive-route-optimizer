"""
Find UDP remote peers per process with Windows' built-in packet monitor (pktmon, admin).

Flow: pktmon capture at the NICs for N seconds -> pktmon etl2pcap -> parse the pcapng here
(stdlib only) -> join the local UDP port of each packet with the owning PID from
Get-NetUDPEndpoint -> remote IP:port per process with packet rate.

Only headers are kept (packet size capped at 128 bytes); payloads are never inspected.
"""

import ipaddress
import struct
import subprocess
import tempfile
import time
from pathlib import Path

# ------------------------------------------------------------------ pcapng parsing
_SHB, _IDB, _EPB, _SPB = 0x0A0D0D0A, 0x00000001, 0x00000006, 0x00000003
LINK_ETHERNET, LINK_RAW, LINK_IPV4 = 1, 101, 228


def iter_packets(data):
    """Yield (linktype, timestamp_units, frame_bytes) from pcapng bytes."""
    pos, endian, links = 0, "<", []
    while pos + 12 <= len(data):
        btype = struct.unpack_from(endian + "I", data, pos)[0]
        if btype == _SHB:
            bom = data[pos + 8:pos + 12]
            endian = "<" if bom == b"\x4d\x3c\x2b\x1a" else ">"
            links = []
        blen = struct.unpack_from(endian + "I", data, pos + 4)[0]
        if blen < 12 or pos + blen > len(data):
            break
        body = data[pos + 8:pos + blen - 4]
        if btype == _IDB:
            links.append(struct.unpack_from(endian + "H", body, 0)[0])
        elif btype == _EPB and len(body) >= 20:
            iface, ts_hi, ts_lo, cap_len, _ = struct.unpack_from(endian + "5I", body, 0)
            link = links[iface] if iface < len(links) else LINK_ETHERNET
            yield link, (ts_hi << 32) | ts_lo, body[20:20 + cap_len]
        pos += blen


def parse_udp(link, frame):
    """Return (src_ip, sport, dst_ip, dport, length) for a UDP packet, else None."""
    if link == LINK_ETHERNET:
        if len(frame) < 14:
            return None
        etype, off = struct.unpack_from("!H", frame, 12)[0], 14
        while etype in (0x8100, 0x88A8) and len(frame) >= off + 4:  # VLAN tags
            etype, off = struct.unpack_from("!H", frame, off + 2)[0], off + 4
    elif link in (LINK_RAW, LINK_IPV4):
        if not frame:
            return None
        etype, off = (0x0800 if frame[0] >> 4 == 4 else 0x86DD), 0
    else:
        return None
    ip = frame[off:]
    if etype == 0x0800 and len(ip) >= 20 and ip[9] == 17:
        ihl = (ip[0] & 0x0F) * 4
        src, dst = str(ipaddress.IPv4Address(ip[12:16])), str(ipaddress.IPv4Address(ip[16:20]))
        total = struct.unpack_from("!H", ip, 2)[0]
        udp = ip[ihl:]
    elif etype == 0x86DD and len(ip) >= 40 and ip[6] == 17:
        src, dst = str(ipaddress.IPv6Address(ip[8:24])), str(ipaddress.IPv6Address(ip[24:40]))
        total = 40 + struct.unpack_from("!H", ip, 4)[0]
        udp = ip[40:]
    else:
        return None
    if len(udp) < 4:
        return None
    sport, dport = struct.unpack_from("!HH", udp, 0)
    return src, sport, dst, dport, total


def _public(ip):
    try:
        return ipaddress.ip_address(ip).is_global
    except ValueError:
        return False


def aggregate_udp(packets, port_to_pid, duration_s):
    """
    packets: iterable of parse_udp() tuples. port_to_pid: local UDP port -> PID.
    Returns [{pid, local_port, remote_ip, remote_port, packets, bytes, pps}] busiest first.
    A packet belongs to a local socket when one side's port is in port_to_pid and the other
    side's address is public.
    """
    flows = {}
    for src, sport, dst, dport, length in packets:
        if dport in port_to_pid and _public(src):
            key = (port_to_pid[dport], dport, src, sport)
        elif sport in port_to_pid and _public(dst):
            key = (port_to_pid[sport], sport, dst, dport)
        else:
            continue
        n, b = flows.get(key, (0, 0))
        flows[key] = (n + 1, b + length)
    out = [{"pid": pid, "local_port": lp, "remote_ip": rip, "remote_port": rp, "packets": n, "bytes": b,
            "pps": round(n / duration_s, 1) if duration_s else None}
           for (pid, lp, rip, rp), (n, b) in flows.items()]
    return sorted(out, key=lambda f: -f["packets"])


# ------------------------------------------------------------------ pktmon control (admin)
def run_pktmon(args, timeout=60):
    return subprocess.run(["pktmon"] + args, capture_output=True, text=True, timeout=timeout)


def capture(seconds, workdir=None, runner=run_pktmon):
    """Capture `seconds` of NIC traffic headers. Returns the pcapng bytes. Always stops pktmon."""
    work = Path(workdir or tempfile.mkdtemp(prefix="aro_capture_"))
    etl, pcap = work / "capture.etl", work / "capture.pcapng"
    started = runner(["start", "--capture", "--comp", "nics", "--pkt-size", "128", "--file-name", str(etl)])
    if started.returncode != 0:
        raise RuntimeError(f"pktmon start failed (admin needed?): {(started.stderr or started.stdout).strip()[:300]}")
    try:
        time.sleep(seconds)
    finally:
        runner(["stop"])
    conv = runner(["etl2pcap", str(etl), "--out", str(pcap)], timeout=120)
    if conv.returncode != 0 or not pcap.exists():
        raise RuntimeError(f"pktmon etl2pcap failed: {(conv.stderr or conv.stdout).strip()[:300]}")
    data = pcap.read_bytes()
    for f in (etl, pcap):
        f.unlink(missing_ok=True)
    return data


def udp_flows_from_pcap(data, port_to_pid, duration_s):
    pkts = (u for link, _, frame in iter_packets(data) if (u := parse_udp(link, frame)))
    return aggregate_udp(pkts, port_to_pid, duration_s)
