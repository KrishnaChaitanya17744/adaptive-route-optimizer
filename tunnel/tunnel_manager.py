"""
WireGuard tunnel control for Windows (wireguard-windows tunnel service).

Library functions return values or raise TunnelError — they never print or exit — so the
service and the API can import them. The CLI at the bottom is a thin wrapper.

Service name: wireguard.exe /installtunnelservice <path> names the service after the conf
file, so the conf is always written as tunnel/configs/<tunnel_name>.conf and the service is
WireGuardTunnel$<tunnel_name>  (single source: settings.tunnel_name).

Usage (elevated terminal for anything but `status`):
  venv\\Scripts\\python.exe -m tunnel.tunnel_manager status|install|start|stop|restart|uninstall|verify|steer <prefix>...
"""

import ctypes
import re
import subprocess
import sys
import time
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import config
from tunnel import wgconf

WG_DIR = Path(r"C:\Program Files\WireGuard")
WIREGUARD_EXE = str(WG_DIR / "wireguard.exe")
WG_EXE = str(WG_DIR / "wg.exe")
HANDSHAKE_HEALTHY_S = 180  # WireGuard re-handshakes every ~2 min while traffic flows

# sc.exe STATE codes are numeric on every Windows language; the words after them are localised.
_STATES = {1: "stopped", 2: "starting", 3: "stopping", 4: "running", 5: "continuing", 6: "pausing", 7: "paused"}
_STATE_RE = re.compile(r"STATE\s*:\s*(\d+)")


class TunnelError(RuntimeError):
    pass


def run(args, timeout=30):
    """Command runner; tests replace this with a fake."""
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError:
        if str(args[0]).startswith(str(WG_DIR)):
            raise TunnelError("WireGuard for Windows is not installed (get it from https://www.wireguard.com/install/)")
        raise


def is_admin():
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except (AttributeError, OSError):
        return False


def require_admin():
    if not is_admin():
        raise TunnelError("administrator rights required: open an elevated terminal (Run as administrator)")


def parse_sc_state(returncode, stdout):
    if returncode == 1060:
        return "not_installed"
    m = _STATE_RE.search(stdout or "")
    return _STATES.get(int(m.group(1)), "unknown") if m else "unknown"


def service_state(settings):
    proc = run(["sc", "query", config.service_name(settings)])
    return parse_sc_state(proc.returncode, proc.stdout)


def route_state(settings, state=None):
    """Which route the app's traffic takes right now: 'tunnel' or 'direct' (read from the OS)."""
    state = state or service_state(settings)
    if state != "running":
        return "direct"
    if settings["routing_mode"] == "full" or settings["steered_prefixes"]:
        return "tunnel"
    return "direct"  # split mode, tunnel up for measurement only


def wait_for(settings, wanted, timeout=15.0, poll=0.5):
    deadline = time.monotonic() + timeout
    state = service_state(settings)
    while state != wanted and time.monotonic() < deadline:
        time.sleep(poll)
        state = service_state(settings)
    return state


def _check(proc, what):
    if proc.returncode != 0:
        raise TunnelError(f"{what} failed ({proc.returncode}): {(proc.stderr or proc.stdout).strip()[:300]}")


def install(settings):
    """Install the tunnel service. wireguard.exe starts it too, so we only wait for RUNNING."""
    require_admin()
    if not settings["vps_ready"]:
        raise TunnelError("VPS not configured yet (vps_ready is false) - see docs/VPS_SETUP.md")
    conf = config.tunnel_conf_path(settings)
    if not conf.exists():
        raise TunnelError(f"config not found: {conf} - run: python -m tunnel.keygen")
    _check(run([WIREGUARD_EXE, "/installtunnelservice", str(conf)]), "installtunnelservice")
    state = wait_for(settings, "running")
    if state != "running":
        raise TunnelError(f"tunnel installed but state is {state}")
    return state


def start(settings):
    state = service_state(settings)
    if state == "running":
        return state
    if state == "not_installed":
        return install(settings)
    require_admin()
    proc = run(["sc", "start", config.service_name(settings)])
    if proc.returncode not in (0, 1056):  # 1056 = already running
        _check(proc, "sc start")
    state = wait_for(settings, "running")
    if state != "running":
        raise TunnelError(f"tunnel did not start (state: {state})")
    return state


def stop(settings):
    state = service_state(settings)
    if state in ("not_installed", "stopped"):
        return state
    require_admin()
    proc = run(["sc", "stop", config.service_name(settings)])
    if proc.returncode not in (0, 1062):  # 1062 = not started
        _check(proc, "sc stop")
    state = wait_for(settings, "stopped")
    if state != "stopped":
        raise TunnelError(f"tunnel did not stop (state: {state})")
    return state


def uninstall(settings):
    if service_state(settings) == "not_installed":
        return "not_installed"
    require_admin()
    _check(run([WIREGUARD_EXE, "/uninstalltunnelservice", settings["tunnel_name"]]), "uninstalltunnelservice")
    return wait_for(settings, "not_installed")


def restart(settings):
    stop(settings)
    return start(settings)


def parse_wg_dump(text):
    """
    Parse `wg show <name> dump`. The first line carries the interface PRIVATE key: it is
    dropped here and never returned or logged.
    """
    lines = [ln for ln in (text or "").strip().splitlines() if ln.strip()]
    if not lines:
        return None
    iface = lines[0].split("\t")
    out = {"public_key": iface[1] if len(iface) > 1 else None,
           "listen_port": int(iface[2]) if len(iface) > 2 and iface[2].isdigit() else None,
           "peers": []}
    for ln in lines[1:]:
        f = ln.split("\t")
        if len(f) < 8:
            continue
        out["peers"].append({
            "public_key": f[0],
            "endpoint": None if f[2] == "(none)" else f[2],
            "allowed_ips": [] if f[3] == "(none)" else f[3].split(","),
            "latest_handshake": int(f[4]),
            "rx_bytes": int(f[5]),
            "tx_bytes": int(f[6]),
            "keepalive": None if f[7] == "off" else int(f[7]),
        })
    return out


def wg_show(settings):
    require_admin()
    proc = run([WG_EXE, "show", settings["tunnel_name"], "dump"])
    _check(proc, "wg show")
    return parse_wg_dump(proc.stdout)


def health(settings, now=None):
    """State + handshake age. healthy = running and handshake younger than 3 minutes."""
    state = service_state(settings)
    info = {"state": state, "route": route_state(settings, state), "handshake_age_s": None,
            "healthy": False, "rx_bytes": None, "tx_bytes": None}
    if state != "running" or not is_admin():
        return info
    dump = wg_show(settings)
    peer = dump["peers"][0] if dump and dump["peers"] else None
    if peer and peer["latest_handshake"]:
        age = int((now or time.time()) - peer["latest_handshake"])
        info.update(handshake_age_s=age, healthy=age < HANDSHAKE_HEALTHY_S,
                    rx_bytes=peer["rx_bytes"], tx_bytes=peer["tx_bytes"])
    return info


def write_conf(settings, prefixes=None):
    """(Re)write the client conf from settings, keeping the existing private key."""
    path = config.tunnel_conf_path(settings)
    key = wgconf.read_private_key(path) if path.exists() else None
    if not key:
        raise TunnelError(f"no private key in {path} - run: python -m tunnel.keygen")
    wgconf.write_secret(path, wgconf.client_conf(settings, key, prefixes))
    return path


def set_steering(settings, prefixes):
    """
    Route exactly `prefixes` through the tunnel (split mode).
    Persists them in settings + conf, then applies live with `wg set`; if the live update
    fails, falls back to a service restart (which re-reads the conf and re-adds routes).
    Returns how it was applied: 'saved' (tunnel not running), 'live' or 'restart'.
    """
    if settings["routing_mode"] != "split":
        raise TunnelError("steering prefixes only applies to routing_mode 'split'")
    allowed = wgconf.allowed_ips(settings, prefixes)  # validates, refuses 0.0.0.0/0
    settings["steered_prefixes"] = [str(p) for p in allowed[1:]]
    config.save_settings(settings)
    write_conf(settings)
    if service_state(settings) != "running":
        return "saved"
    require_admin()
    peer_key = settings["server_public_key"]
    proc = run([WG_EXE, "set", settings["tunnel_name"], "peer", peer_key, "allowed-ips", ",".join(allowed)])
    routes_ok = proc.returncode == 0 and _sync_routes(settings, allowed)
    if routes_ok:
        return "live"
    restart(settings)
    return "restart"


_SYNC_ROUTES_PS = r"""
$alias = '{alias}'
$want = @({want})
$have = @(Get-NetRoute -InterfaceAlias $alias -AddressFamily IPv4 -ErrorAction Stop |
          Where-Object {{ $_.DestinationPrefix -notlike '255.*' -and $_.DestinationPrefix -notlike '224.*' -and
                          $_.DestinationPrefix -ne '{own}' }} | ForEach-Object DestinationPrefix)
foreach ($p in $want) {{ if ($have -notcontains $p) {{ New-NetRoute -DestinationPrefix $p -InterfaceAlias $alias -NextHop 0.0.0.0 -RouteMetric 5 -PolicyStore ActiveStore -ErrorAction Stop | Out-Null }} }}
foreach ($p in $have) {{ if ($want -notcontains $p) {{ Remove-NetRoute -DestinationPrefix $p -InterfaceAlias $alias -Confirm:$false -ErrorAction Stop }} }}
"""


def _sync_routes(settings, allowed):
    script = _SYNC_ROUTES_PS.format(
        alias=settings["tunnel_name"],
        want=",".join(f"'{p}'" for p in allowed),
        own=f"{settings['client_tunnel_ip']}/32",
    )
    proc = run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], timeout=30)
    return proc.returncode == 0


def apply_route(settings, target, prefixes=None):
    """
    Move the app's traffic to `target` ('tunnel' or 'direct'). Then re-reads the real state.
    split mode: tunnel stays up (needed to keep measuring it); only steering changes.
    full mode:  the tunnel service itself is started/stopped.
    """
    if target not in ("tunnel", "direct"):
        raise ValueError(target)
    if not settings["vps_ready"]:
        raise TunnelError("VPS not configured (vps_ready is false)")
    if settings["routing_mode"] == "full":
        start(settings) if target == "tunnel" else stop(settings)
    else:
        start(settings)
        if target == "tunnel":
            if not prefixes:
                raise TunnelError("no prefixes to steer: discover the app's endpoints first")
            set_steering(settings, prefixes)
        else:
            set_steering(settings, [])
    return route_state(settings)


def verify(settings):
    """End-to-end checks of the tunnel. Returns a list of (check, ok, detail)."""
    from telemetry.probes import probe_target  # local import keeps status/start light
    from urllib.request import urlopen
    import json

    checks = []
    st = health(settings)
    checks.append(("service running", st["state"] == "running", st["state"]))
    checks.append(("recent handshake", st["healthy"],
                   f"{st['handshake_age_s']} s ago" if st["handshake_age_s"] is not None else "none / needs admin"))
    echo = probe_target({"name": "relay_echo", "host": settings["server_tunnel_ip"], "port": settings["echo_port"],
                         "method": "udp_echo", "role": "relay"},
                        dict(config.load_settings()["probe"], echo_count=20), source_ip=settings["client_tunnel_ip"],
                        path="tunnel")
    checks.append(("UDP echo via tunnel", echo["status"] == "ok",
                   f"p50 {echo['p50']} ms, jitter {echo['jitter']} ms, loss {echo['failure_pct']}%"))
    try:
        with urlopen("https://api.ipify.org?format=json", timeout=5) as r:
            public_ip = json.loads(r.read())["ip"]
    except OSError as e:
        public_ip = f"error: {e}"
    vps_ip = settings["server_endpoint"].rsplit(":", 1)[0]
    if settings["routing_mode"] == "full":
        checks.append(("public IP is the VPS", public_ip == vps_ip, f"{public_ip} (VPS {vps_ip})"))
    else:
        checks.append(("public IP (split mode: stays yours)", True, public_ip))
    return checks


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    cmd = argv[0].lower() if argv else "status"
    try:
        settings = config.load_settings()
        if cmd == "status":
            h = health(settings)
            print(f"Tunnel name     : {settings['tunnel_name']}  (service {config.service_name(settings)})")
            print(f"VPS configured  : {'yes' if settings['vps_ready'] else 'no'}")
            print(f"Service state   : {h['state']}")
            print(f"App route       : {h['route']}  (routing_mode={settings['routing_mode']}, "
                  f"steered={settings['steered_prefixes'] or 'none'})")
            age = h["handshake_age_s"]
            print(f"Last handshake  : {f'{age} s ago' if age is not None else 'n/a (not running or not elevated)'}")
        elif cmd in ("install", "start", "stop", "restart", "uninstall"):
            print(f"{cmd}: {globals()[cmd](settings)}")
        elif cmd == "verify":
            for name, ok, detail in verify(settings):
                print(f"[{'OK' if ok else 'FAIL'}] {name}: {detail}")
        elif cmd == "steer":
            print(f"steering {argv[1:] or 'nothing'}: {set_steering(settings, argv[1:])}")
        else:
            print(__doc__)
            return 2
    except (TunnelError, config.ConfigError, ValueError) as e:
        print(f"[!] {e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
