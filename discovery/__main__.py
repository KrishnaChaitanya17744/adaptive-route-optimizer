"""
Discover which remote endpoints an application talks to (generic: any game / app).

  python -m discovery                                  # list busiest processes
  python -m discovery --process VALORANT-Win64-Shipping.exe
  python -m discovery --process VALORANT-Win64-Shipping.exe --capture 30 --save gaming
                         (capture needs an elevated terminal; run it while in a match)

Without --capture only TCP remotes are visible (Windows keeps no UDP remote addresses).
--save adds the top endpoints + anchors to that profile in config/profiles.json.
"""

import argparse
import sys

from core import config
from discovery import anchors, capture, endpoints
from tunnel.tunnel_manager import is_admin


def discover(process, capture_s=0, top=3):
    rows = endpoints.endpoint_table()
    mine = endpoints.for_process(rows, process)
    if not mine:
        raise SystemExit(f"[!] {process} has no network sockets (is it running?)")
    result = {"process": process, "tcp": endpoints.tcp_remotes(mine), "udp": [], "capture": None}
    ports = endpoints.udp_local_ports(mine)
    if capture_s:
        if not is_admin():
            raise SystemExit("[!] --capture needs an elevated terminal (pktmon requires administrator)")
        data = capture.capture(capture_s)
        ports.update(endpoints.udp_local_ports(endpoints.for_process(endpoints.endpoint_table(), process)))
        result["udp"] = capture.udp_flows_from_pcap(data, ports, capture_s)
        result["capture"] = f"{capture_s}s"
    result["udp_sockets"] = sorted(ports)
    return result


def candidates(result, top=3):
    """Best endpoints to measure/steer: busiest UDP flows first (realtime), then TCP."""
    out = [(f["remote_ip"], f["remote_port"], "udp", f"{f['pps']} pkt/s") for f in result["udp"][:top]]
    seen = {ip for ip, *_ in out}
    for ip, port, n in result["tcp"]:
        if len(out) >= top:
            break
        if ip not in seen:
            out.append((ip, port, "tcp", f"{n} connection(s)"))
            seen.add(ip)
    return out


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--process")
    p.add_argument("--capture", type=int, default=0, metavar="SECONDS")
    p.add_argument("--top", type=int, default=3)
    p.add_argument("--save", metavar="PROFILE")
    args = p.parse_args(argv)

    if not args.process:
        print(f"{'process':40} {'public TCP':>10} {'UDP sockets':>12}")
        for name, tcp, udp in endpoints.top_processes(endpoints.endpoint_table()):
            print(f"{name:40} {tcp:>10} {udp:>12}")
        print("\nNext: python -m discovery --process <name.exe> [--capture 30]")
        return 0

    res = discover(args.process, args.capture, args.top)
    print(f"{args.process}: UDP sockets on local ports {res['udp_sockets'] or 'none'}")
    if res["udp"]:
        print(f"UDP peers seen in {res['capture']} capture:")
        for f in res["udp"][:10]:
            print(f"  {f['remote_ip']}:{f['remote_port']:<6} {f['packets']:>6} pkts  {f['pps']:>7} pkt/s  "
                  f"(local port {f['local_port']})")
    elif res["udp_sockets"]:
        print("UDP remote peers unknown - re-run elevated with --capture 30 while the app is active.")
    print("TCP remotes:" if res["tcp"] else "No public TCP remotes.")
    for ip, port, n in res["tcp"][:10]:
        print(f"  {ip}:{port}  ({n} connection(s))")

    cands = candidates(res, args.top)
    print("\nSuggested endpoints:", ", ".join(f"{ip}:{port}/{proto} [{why}]" for ip, port, proto, why in cands)
          or "none")
    if args.save and cands:
        profiles = config.load_profiles()
        prof = profiles["profiles"].setdefault(args.save, {"name": args.save, "description": "", "targets": []})
        prof.setdefault("processes", [])
        if args.process not in prof["processes"]:
            prof["processes"].append(args.process)
        existing = {t["name"] for t in prof["targets"]}
        base = args.process.lower().removesuffix(".exe").split("-")[0]
        for i, (ip, port, proto, _) in enumerate(cands, 1):
            for t in anchors.anchors_for(ip, f"{base}{i}", port, proto, allow_traceroute=is_admin()):
                if t["name"] not in existing:
                    prof["targets"].append(t)
                    existing.add(t["name"])
                    print(f"  + {t['name']}: {t['label']}")
        config.save_profiles(profiles)
        print(f"Saved to profile '{args.save}'. Use it: set active_profile in config/settings.json or the UI.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
