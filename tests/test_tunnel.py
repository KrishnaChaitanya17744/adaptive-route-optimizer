import base64
import subprocess
import unittest
from pathlib import Path
from unittest import mock

from core import config
from tunnel import netinfo, tunnel_manager as tm, wgconf

KEY = "A" * 43 + "="


def settings(**kw):
    s = config._merge(config.DEFAULT_SETTINGS, kw)
    return config.validate_settings(s)


def proc(rc=0, out="", err=""):
    return subprocess.CompletedProcess([], rc, out, err)


SC_RUNNING_EN = ("SERVICE_NAME: WireGuardTunnel$gaming-route\n"
                 "        TYPE               : 10  WIN32_OWN_PROCESS\n        STATE              : 4  RUNNING\n")
SC_STOPPED_DE = "SERVICE_NAME: x\n        STATUS             : 1  BEENDET\n        STATE              : 1  BEENDET\n"


class ScParsingTest(unittest.TestCase):
    def test_states_are_numeric_not_english(self):
        self.assertEqual(tm.parse_sc_state(0, SC_RUNNING_EN), "running")
        self.assertEqual(tm.parse_sc_state(0, SC_STOPPED_DE), "stopped")
        self.assertEqual(tm.parse_sc_state(1060, ""), "not_installed")
        self.assertEqual(tm.parse_sc_state(0, "garbage"), "unknown")

    def test_route_state(self):
        self.assertEqual(tm.route_state(settings(), "stopped"), "direct")
        self.assertEqual(tm.route_state(settings(), "running"), "direct")  # split, nothing steered
        self.assertEqual(tm.route_state(settings(steered_prefixes=["1.2.3.0/24"]), "running"), "tunnel")
        self.assertEqual(tm.route_state(settings(routing_mode="full"), "running"), "tunnel")


class WgDumpTest(unittest.TestCase):
    def test_private_key_dropped(self):
        dump = ("PRIVATEKEYSECRET=\tPUBKEY=\t51820\toff\n"
                "PEERKEY=\t(none)\t1.2.3.4:51820\t10.8.0.1/32,5.6.7.0/24\t1734690000\t1000\t2000\t25\n")
        d = tm.parse_wg_dump(dump)
        self.assertNotIn("PRIVATEKEYSECRET", str(d))
        self.assertEqual(d["peers"][0]["allowed_ips"], ["10.8.0.1/32", "5.6.7.0/24"])
        self.assertEqual(d["peers"][0]["keepalive"], 25)
        self.assertIsNone(tm.parse_wg_dump(""))


class ConfTest(unittest.TestCase):
    def test_split_and_full_allowed_ips_never_slash_zero(self):
        self.assertEqual(wgconf.allowed_ips(settings()), ["10.8.0.1/32"])
        self.assertEqual(wgconf.allowed_ips(settings(), ["5.6.7.8"]), ["10.8.0.1/32", "5.6.7.8/32"])
        self.assertEqual(wgconf.allowed_ips(settings(routing_mode="full")), ["0.0.0.0/1", "128.0.0.0/1"])
        with self.assertRaises(ValueError):
            wgconf.allowed_ips(settings(), ["0.0.0.0/0"])

    def test_client_conf_contents(self):
        s = settings(vps_ready=True, server_endpoint="1.2.3.4:51820", server_public_key=KEY)
        text = wgconf.client_conf(s, "PRIV")
        self.assertIn("MTU = 1420", text)
        self.assertIn("Address = 10.8.0.2/32", text)
        self.assertNotIn("DNS", text)
        self.assertNotIn("0.0.0.0/0", text)
        self.assertIn("Endpoint = 1.2.3.4:51820", text)

    def test_peer_block_uses_settings_ip(self):
        self.assertIn("AllowedIPs = 10.8.0.9/32", wgconf.server_peer_block(settings(client_tunnel_ip="10.8.0.9"), "K"))


class ControlTest(unittest.TestCase):
    def test_install_refuses_without_vps(self):
        with mock.patch.object(tm, "is_admin", return_value=True):
            with self.assertRaises(tm.TunnelError):
                tm.install(settings())

    def test_control_requires_admin(self):
        with mock.patch.object(tm, "run", return_value=proc(0, SC_RUNNING_EN)), \
             mock.patch.object(tm, "is_admin", return_value=False):
            with self.assertRaises(tm.TunnelError):
                tm.stop(settings())

    def test_start_after_install_does_not_call_sc_start(self):
        calls = []
        states = iter([proc(1060), proc(0, SC_RUNNING_EN)])

        def fake_run(args, timeout=30):
            calls.append(args)
            return next(states) if args[0] == "sc" else proc(0)

        s = settings(vps_ready=True, server_endpoint="1.2.3.4:51820", server_public_key=KEY)
        with mock.patch.object(tm, "run", fake_run), mock.patch.object(tm, "is_admin", return_value=True), \
             mock.patch("pathlib.Path.exists", return_value=True):
            self.assertEqual(tm.start(s), "running")
        self.assertFalse(any(a[:2] == ["sc", "start"] for a in calls))
        self.assertTrue(any("/installtunnelservice" in a for a in calls))


@unittest.skipUnless(__import__("os").path.exists(tm.WG_EXE), "WireGuard not installed")
class KeygenTest(unittest.TestCase):
    def test_keypair_persisted_in_conf_and_reused(self):
        import tempfile
        from pathlib import Path
        from tunnel import keygen
        conf = Path(tempfile.mkdtemp()) / "gaming-route.conf"
        s = settings()
        with mock.patch.object(config, "tunnel_conf_path", return_value=conf), \
             mock.patch.object(config, "save_settings"):
            first = keygen.configure(s)
            second = keygen.configure(s)
            vps = keygen.configure(s, server_key=KEY, endpoint="1.2.3.4")
        self.assertTrue(first["created"])
        self.assertFalse(second["created"])
        self.assertEqual(first["public_key"], second["public_key"])
        text = conf.read_text()
        self.assertIn("PrivateKey = ", text)
        self.assertIn("Endpoint = 1.2.3.4:51820", text)
        self.assertTrue(s["vps_ready"])
        self.assertNotIn("PrivateKey", str(s))  # settings hold public keys only
        self.assertEqual(vps["public_key"], first["public_key"])


class NetinfoTest(unittest.TestCase):
    def test_pick_direct_ip_skips_tunnel(self):
        routes = [{"alias": "gaming-route", "prefix": "0.0.0.0/1", "ip": "10.8.0.2", "metric": 5},
                  {"alias": "gaming-route", "prefix": "0.0.0.0/0", "ip": "10.8.0.2", "metric": 1},
                  {"alias": "Wi-Fi", "prefix": "0.0.0.0/0", "ip": "192.168.1.5", "metric": 35}]
        self.assertEqual(netinfo.pick_direct_source_ip(routes, "gaming-route"), "192.168.1.5")
        self.assertIsNone(netinfo.pick_direct_source_ip([], "x"))


class MissingWireGuardTest(unittest.TestCase):
    def test_missing_wg_exe_is_a_clear_tunnel_error(self):
        with mock.patch.object(tm.subprocess, "run", side_effect=FileNotFoundError):
            with self.assertRaises(tm.TunnelError) as cm:
                tm.run([tm.WG_EXE, "show"])
        self.assertIn("wireguard.com/install", str(cm.exception))


class InstallerScriptTest(unittest.TestCase):
    """scripts/installer_wireguard.ps1 with a fake service list and -WhatIf: changes nothing."""

    def test_uninstall_only_removes_this_apps_tunnel(self):
        script = Path(__file__).resolve().parents[1] / "scripts" / "installer_wireguard.ps1"
        ours = r"C:\Users\a\AppData\Roaming\Adaptive Route Optimizer\data\tunnel\configs\my-relay.conf"
        fake = "\n".join([
            "function Get-CimInstance {",
            "  [pscustomobject]@{ Name = 'WireGuardTunnel$my-relay'; "
            f"PathName = 'wireguard.exe /tunnelservice \"{ours}\"' }}",
            "  [pscustomobject]@{ Name = 'WireGuardTunnel$work-vpn'; "
            "PathName = 'wireguard.exe /tunnelservice C:\\vpn\\work-vpn.conf' }",
            "}",
            f"& '{script}' remove -WhatIf",
            "exit $LASTEXITCODE"])
        encoded = base64.b64encode(fake.encode("utf-16-le")).decode()
        proc = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
                              capture_output=True, text=True, timeout=60)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("tunnel to remove: my-relay", proc.stdout)
        self.assertNotIn("work-vpn", proc.stdout)


if __name__ == "__main__":
    unittest.main()
