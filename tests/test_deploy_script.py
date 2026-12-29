"""
Runs scripts/deploy_vps.ps1 for real, with TEST MOCK ssh and scp commands that act like a server,
on throwaway data. No server is contacted. Needs WireGuard's wg.exe for the keypair.
"""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from tunnel import tunnel_manager as tm

ROOT = Path(__file__).resolve().parents[1]
SERVER_KEY = "A" * 43 + "="


@unittest.skipUnless(Path(tm.WG_EXE).exists() and (ROOT / "venv").exists(), "needs WireGuard and the venv")
class DeployScriptTest(unittest.TestCase):
    def deploy(self, answer, *args):
        d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, d, True)
        # like the real ssh, it also writes a warning to stderr
        (d / "ssh.cmd").write_text("@echo off\necho Warning: Permanently added the host. 1>&2\n"
                                   f"echo %* >> {d}\\calls.txt\n{answer}\n")
        (d / "scp.cmd").write_text(f"@echo off\necho %* >> {d}\\calls.txt\n")
        (d / "key").write_text("TEST MOCK")
        env = {**os.environ, "PATH": f"{d};{os.environ['PATH']}", "ARO_HOME": str(d / "home")}
        r = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass",
                            "-File", str(ROOT / "scripts/deploy_vps.ps1"),
                            "-VpsIp", "198.51.100.7", "-KeyFile", str(d / "key"), *args],
                           capture_output=True, text=True, env=env, timeout=60)
        saved = d / "home/config/settings.json"
        return r, json.loads(saved.read_text()) if saved.exists() else {}, d

    def test_full_run_finishes_the_local_settings(self):
        r, saved, d = self.deploy(f"echo SERVER_PUBLIC_KEY={SERVER_KEY}\necho SERVER_ENDPOINT=198.51.100.7:51820")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual((saved["vps_ready"], saved["server_endpoint"], saved["server_public_key"]),
                         (True, "198.51.100.7:51820", SERVER_KEY))
        conf = (d / "home/tunnel/configs" / f"{saved['tunnel_name']}.conf").read_text()
        private = next(x.split("= ", 1)[1] for x in conf.splitlines() if x.startswith("PrivateKey"))
        calls = (d / "calls.txt").read_text()
        self.assertIn(saved["client_public_key"], calls)
        self.assertNotIn(private, calls + r.stdout + r.stderr + json.dumps(saved))

    def test_a_failing_server_changes_nothing(self):
        r, saved, _ = self.deploy("exit /b 255")
        self.assertNotEqual(r.returncode, 0)
        self.assertFalse(saved["vps_ready"])

    def test_a_bad_user_name_is_refused(self):
        r, saved, _ = self.deploy("echo x", "-User", "ubuntu;reboot")
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(saved, {})


if __name__ == "__main__":
    unittest.main()
