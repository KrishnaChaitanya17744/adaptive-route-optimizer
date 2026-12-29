"""
WireGuard config generation for the Windows client and the VPS peer block.

Rules baked in:
  * never AllowedIPs = 0.0.0.0/0 (wireguard-windows would enable its kill-switch and the
    direct path could no longer be measured). Full mode uses 0.0.0.0/1 + 128.0.0.0/1.
  * split mode routes only the tunnel peer address + the steered prefixes.
  * MTU set explicitly. Split mode has no DNS line (system DNS stays untouched); full mode
    sends DNS through the tunnel too (FULL_DNS), otherwise lookups would leak past the relay.
"""

import getpass
import ipaddress
import os
import re
import subprocess
from pathlib import Path

FULL_ALLOWED = ["0.0.0.0/1", "128.0.0.0/1"]
FULL_DNS = "1.1.1.1, 1.0.0.1"
_KEY_RE = re.compile(r"^\s*PrivateKey\s*=\s*(\S+)\s*$", re.MULTILINE)


def allowed_ips(settings, prefixes=None):
    if settings["routing_mode"] == "full":
        return list(FULL_ALLOWED)
    out = [f"{settings['server_tunnel_ip']}/32"]
    for p in prefixes if prefixes is not None else settings["steered_prefixes"]:
        net = str(ipaddress.IPv4Network(p, strict=False))
        if net == "0.0.0.0/0":
            raise ValueError("refusing 0.0.0.0/0: it enables the wireguard-windows kill-switch")
        if net not in out:
            out.append(net)
    return out


def client_conf(settings, private_key, prefixes=None):
    endpoint = settings["server_endpoint"] or "VPS_IP:51820"
    server_key = settings["server_public_key"] or "SERVER_PUBLIC_KEY_PENDING"
    return (
        "[Interface]\n"
        f"PrivateKey = {private_key}\n"
        f"Address = {settings['client_tunnel_ip']}/32\n"
        f"MTU = {settings['mtu']}\n"
        + (f"DNS = {FULL_DNS}\n" if settings["routing_mode"] == "full" else "")
        + "\n"
        "[Peer]\n"
        f"PublicKey = {server_key}\n"
        f"Endpoint = {endpoint}\n"
        f"AllowedIPs = {', '.join(allowed_ips(settings, prefixes))}\n"
        "PersistentKeepalive = 25\n"
    )


def server_peer_block(settings, client_public_key):
    return (
        "\n[Peer]\n"
        "# Windows client (Adaptive Route Optimizer)\n"
        f"PublicKey = {client_public_key}\n"
        f"AllowedIPs = {settings['client_tunnel_ip']}/32\n"
    )


def read_private_key(conf_path):
    m = _KEY_RE.search(Path(conf_path).read_text(encoding="utf-8"))
    return m.group(1) if m else None


def restrict_acl(path):
    """Only Administrators, SYSTEM and the current user may read the file (it holds a private key)."""
    subprocess.run(
        ["icacls", str(path), "/inheritance:r",
         "/grant:r", "*S-1-5-32-544:F", "/grant:r", "*S-1-5-18:F", "/grant:r", f"{getpass.getuser()}:F"],
        capture_output=True, text=True, check=True,
    )


def write_secret(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)
    if os.name == "nt":
        restrict_acl(path)
