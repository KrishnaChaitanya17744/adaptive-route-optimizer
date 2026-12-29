"""
WireGuard client key + config generation.

The private key is generated once and lives ONLY inside tunnel/configs/<tunnel_name>.conf
(ACL: Administrators, SYSTEM, you). settings.json stores public keys only.

  python -m tunnel.keygen                      # no VPS yet: create keypair + pending conf, print public key
  python -m tunnel.keygen --server-key KEY --endpoint 1.2.3.4:51820
                                               # VPS ready: finish conf, write server peer block, vps_ready=true
  python -m tunnel.keygen --force              # replace the keypair (the VPS peer must be updated too)
"""

import argparse
import subprocess
import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import config
from tunnel import wgconf
from tunnel.tunnel_manager import WG_EXE


def generate_keypair(wg_exe=WG_EXE):
    private = subprocess.check_output([wg_exe, "genkey"], text=True).strip()
    public = subprocess.check_output([wg_exe, "pubkey"], input=private, text=True).strip()
    return private, public


def public_from_private(private, wg_exe=WG_EXE):
    return subprocess.check_output([wg_exe, "pubkey"], input=private, text=True).strip()


def ensure_keypair(settings, force=False, wg_exe=WG_EXE):
    """Return (private, public, created). Reuses the key in the existing conf unless force."""
    conf = config.tunnel_conf_path(settings)
    private = None if force or not conf.exists() else wgconf.read_private_key(conf)
    if private:
        return private, public_from_private(private, wg_exe), False
    private, public = generate_keypair(wg_exe)
    return private, public, True


def configure(settings, server_key=None, endpoint=None, force=False, wg_exe=WG_EXE):
    private, public, created = ensure_keypair(settings, force, wg_exe)
    settings["client_public_key"] = public
    if server_key and endpoint:
        if ":" not in endpoint:
            endpoint = f"{endpoint}:51820"
        settings.update(server_public_key=server_key.strip(), server_endpoint=endpoint.strip(), vps_ready=True)
    config.validate_settings(settings)  # before anything is written
    conf = config.tunnel_conf_path(settings)
    wgconf.write_secret(conf, wgconf.client_conf(settings, private))
    peer_file = conf.parent / "server_peer_block.conf"
    peer_file.write_text(wgconf.server_peer_block(settings, public), encoding="utf-8")
    config.save_settings(settings)
    return {"public_key": public, "created": created, "conf": conf, "peer_block": peer_file}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--server-key", help="VPS WireGuard public key (printed by vps_setup.sh)")
    p.add_argument("--endpoint", help="VPS public IP[:port], default port 51820")
    p.add_argument("--force", action="store_true", help="generate a new keypair even if one exists")
    p.add_argument("--show-key", action="store_true", help="only print this PC's public key")
    args = p.parse_args(argv)
    if bool(args.server_key) != bool(args.endpoint):
        p.error("--server-key and --endpoint go together")
    try:
        settings = config.load_settings()
        if args.show_key:
            print(settings["client_public_key"])
            return 0
        res = configure(settings, args.server_key, args.endpoint, args.force)
    except (config.ConfigError, subprocess.CalledProcessError, OSError) as e:
        print(f"[!] {e}")
        return 1
    print(f"[+] {'New' if res['created'] else 'Existing'} client keypair. Public key: {res['public_key']}")
    print(f"[+] Client config: {res['conf']} (private key inside, access restricted)")
    print(f"[+] Server peer block: {res['peer_block']}")
    if settings["vps_ready"]:
        print("[+] vps_ready = true. Next: install the tunnel as administrator")
    else:
        print("[i] No VPS yet - the conf is pending. Re-run with --server-key and --endpoint once the VPS exists.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
