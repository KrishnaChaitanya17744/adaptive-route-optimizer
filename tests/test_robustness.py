"""
Things that go wrong on real PCs: a damaged file, a crash, a full disk, another program on the port.
Launcher files below are CLEARLY LABELLED TEST MOCKS in the launchers' own formats.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

from core import config
from discovery import games
from engine import watch
from engine.service import Service
from tests import test_engine as mocks
from tests.test_engine import FakeTunnel, svc_settings
from tunnel import netinfo

PROFILES = {"profiles": {"general": {"name": "general", "description": "", "targets": [
    {"name": "a", "host": "1.1.1.1", "port": 443, "method": "tcp", "label": "x"}]}}}


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


class RepairTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.defaults = write(self.dir / "defaults.json", json.dumps(PROFILES))
        for name in ("SETTINGS_FILE", "PROFILES_FILE"):
            p = mock.patch.object(config, name, self.dir / "config" / f"{name.split('_')[0].lower()}.json")
            p.start()
            self.addCleanup(p.stop)

    def test_first_start_needs_no_files_and_says_nothing(self):
        notes = config.repair(self.defaults)
        self.assertEqual(config.load_profiles(), PROFILES)
        self.assertEqual([n for n in notes if "damaged" in n], [])

    def test_damaged_files_are_kept_and_replaced(self):
        for broken in ("{", "[]", '{"probe": 3}', "\0\0\0\0", '{"mode": "warp"}'):
            with self.subTest(broken=broken):
                write(config.SETTINGS_FILE, broken)
                write(config.PROFILES_FILE, broken)
                notes = config.repair(self.defaults)
                self.assertGreaterEqual(len(notes), 2)
                self.assertEqual(config.load_settings()["mode"], config.DEFAULT_SETTINGS["mode"])
                kept = sorted(config.SETTINGS_FILE.parent.glob("*.damaged-*"))
                self.assertIn(broken, [p.read_text(encoding="utf-8") for p in kept])
                for p in kept:
                    p.unlink()

    def test_without_defaults_a_damaged_profiles_file_is_left_alone(self):
        write(config.PROFILES_FILE, "{")
        with self.assertRaises(config.ConfigError):
            config.repair()
        self.assertTrue(config.PROFILES_FILE.exists())


class ValidationTest(unittest.TestCase):
    def test_nothing_can_slip_into_the_wireguard_file(self):
        for bad in ("1.2.3.4:51820\nPostUp = calc.exe", "1.2.3.4", "1.2.3.4:99999", " :1"):
            with self.subTest(bad=bad), self.assertRaises(config.ConfigError):
                svc_settings(server_endpoint=bad)
        with self.assertRaises(config.ConfigError):
            svc_settings(server_public_key="B" * 43 + "\n")

    def test_wrong_types_are_refused(self):
        for bad in ({"protected_processes": "cs2.exe"}, {"lag_watch": "yes"}, {"ignored_games": [1]},
                    {"probe": {"cycle_interval_s": 0.1}}, {"engine": {"window_s": True}}):
            with self.subTest(bad=bad), self.assertRaises(config.ConfigError):
                svc_settings(**bad)


class LoopTest(unittest.TestCase):
    def test_a_crash_in_one_cycle_does_not_stop_measuring(self):
        svc = mocks.ServiceTest().make()
        svc.check_apps = lambda: None
        svc.settings["probe"]["cycle_interval_s"] = 0.01
        calls, real = [], svc.measure

        def measure():
            calls.append(1)
            if len(calls) < 3:
                raise subprocess.TimeoutExpired("TEST MOCK", 1)
            if len(calls) == 5:
                svc.stop_event.set()
            return real()
        svc.measure = measure
        with self.assertLogs("aro", "ERROR"):
            svc.run()
        self.assertEqual(len(calls), 5)
        self.assertEqual([e["kind"] for e in svc.events].count("problem"), 1)
        self.assertIsNone(svc.snapshot()["error"])

    def test_a_log_that_cannot_be_written_is_survived(self):
        svc = mocks.ServiceTest().make()
        svc.log_dir = write(Path(tempfile.mkdtemp()) / "a-file-not-a-folder", "")
        with self.assertLogs("aro", "WARNING"):
            self.assertTrue(svc.measure()["results"])

    def test_old_logs_go_and_sessions_stay(self):
        svc = mocks.ServiceTest().make()
        old = f"service_{datetime.now() - timedelta(days=90):%Y%m%d}.jsonl"
        for name in (old, "service_notes.jsonl", "sessions/20200101_000000.jsonl"):
            write(svc.log_dir / name, "")
        svc.measure()
        left = {p.relative_to(svc.log_dir).as_posix() for p in svc.log_dir.rglob("*.jsonl")}
        self.assertNotIn(old, left)
        self.assertLessEqual({"service_notes.jsonl", "sessions/20200101_000000.jsonl"}, left)

    def test_settings_written_by_the_vps_setup_are_not_overwritten(self):
        with mock.patch.object(config, "SETTINGS_FILE", Path(tempfile.mkdtemp()) / "settings.json"):
            svc = mocks.ServiceTest().make(settings=svc_settings(vps_ready=False))
            config.save_settings(svc_settings(server_endpoint="198.51.100.9:51820"))
            svc.pick_up_settings()
            self.assertTrue(svc.settings["vps_ready"])
            self.assertEqual(svc.settings["server_endpoint"], "198.51.100.9:51820")

    def test_closing_the_app_goes_back_to_direct(self):
        svc = mocks.ServiceTest().make(settings=svc_settings(steered_prefixes=["203.0.113.7/32"]))
        svc.step()
        svc.leave_relay()
        self.assertEqual(svc.tunnel.applied[-1][0], "direct")
        untouched = mocks.ServiceTest().make(tunnel=FakeTunnel(admin=False))
        untouched.step()
        untouched.leave_relay()
        self.assertEqual(untouched.tunnel.applied, [])


class SleepTest(unittest.TestCase):
    def test_time_asleep_is_not_watched_time(self):
        rows = [{"t": float(t), "n": 20.0} for t in [*range(60), *range(4000, 4060)]]
        self.assertEqual(watch.watched_seconds(rows), 118)


class WindowsFactsTest(unittest.TestCase):
    def test_this_process_and_its_socket_are_seen(self):
        import socket
        self.assertIn("python", netinfo.processes()[os.getpid()].lower())
        self.assertTrue(Path(netinfo.process_path(os.getpid())).is_file())
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.bind(("127.0.0.1", 0))
            mine = [r for r in netinfo.sockets() if r["pid"] == os.getpid() and r["proto"] == "udp"]
            self.assertIn(("127.0.0.1", s.getsockname()[1]), [(r["local"], r["lport"]) for r in mine])

    def test_a_process_ending_is_noticed(self):
        p = subprocess.Popen([sys.executable, "-c", "pass"])
        netinfo.wait_for_exit(p.pid)
        self.assertIsNotNone(p.wait(timeout=5))


class GamesTest(unittest.TestCase):
    """TEST MOCK launcher files in a temporary folder."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())

    def game(self, *parts):
        write(self.dir.joinpath(*parts), "")
        return self.dir.joinpath(*parts)

    def test_steam_libraries_epic_and_riot(self):
        lib = str(self.dir / "lib").replace("\\", "\\\\")
        write(self.dir / "steam/steamapps/libraryfolders.vdf", f'"libraryfolders"\n{{ "0" {{ "path"\t\t"{lib}" }} }}')
        for appid, name, folder in ((730, "Counter-Strike 2", "cs"), (431960, "Wallpaper Engine", "wp")):
            write(self.dir / f"lib/steamapps/appmanifest_{appid}.acf",
                  f'"AppState"\n{{\n\t"appid"\t"{appid}"\n\t"name"\t\t"{name}"\n\t"installdir"\t\t"{folder}"\n}}')
            self.game("lib/steamapps/common", folder, "game/bin/win64/cs2.exe")
        self.game("epic/Fort/Game.exe")
        write(self.dir / "m/a.item", json.dumps({"DisplayName": "Fort", "InstallLocation": str(self.dir / "epic/Fort"),
                                                 "LaunchExecutable": "Game.exe", "AppCategories": ["public", "games"]}))
        write(self.dir / "m/b.item", "{")
        self.game("riot/VALORANT/live/VALORANT.exe")
        write(self.dir / "r/valorant.live/valorant.live.product_settings.yaml",
              f'product_install_full_path: "{(self.dir / "riot/VALORANT/live").as_posix()}"')
        found = games.installed([("Steam", games.steam(self.dir / "steam")), ("Epic", games.epic(self.dir / "m")),
                                 ("Riot", games.riot(self.dir / "r"))])
        self.assertEqual([(g["name"], g["launcher"]) for g in found],
                         [("Counter-Strike 2", "Steam"), ("Fort", "Epic"), ("VALORANT", "Riot")])
        self.assertTrue(found[1]["exe"].endswith("Game.exe"))

    def test_running_matches_the_folder_and_skips_helpers(self):
        folder = self.dir / "Game"
        paths = {1: folder / "bin/game.exe", 2: folder / "CrashReporter.exe", 3: self.dir / "Game2/other.exe", 4: None}
        asked = []

        def path_of(pid):
            asked.append(pid)
            return str(paths[pid]) if paths[pid] else None
        finder = games.Finder(lambda: [{"name": "The Game", "launcher": "Steam", "folder": str(folder)}], path_of)
        finder.refresh()
        procs = {1: "game.exe", 2: "CrashReporter.exe", 3: "other.exe", 4: "cs2.exe"}
        want = {"The Game": {"game.exe"}, "Counter-Strike 2": {"cs2.exe"}}
        self.assertEqual(finder.running(procs, ["CS2.exe"]), want)
        self.assertEqual(finder.running(procs, ["CS2.exe"]), want)
        self.assertEqual(asked, [1, 3, 4])  # each program asked about once, helpers never
        self.assertEqual(finder.running({1: "reused.exe"}), {"The Game": {"reused.exe"}})


class RealProcessTest(unittest.TestCase):
    def test_a_real_program_in_a_game_folder_is_found_and_its_end_noticed(self):
        with tempfile.TemporaryDirectory() as d:
            exe = Path(d) / "The Game" / "bin" / "thegame.exe"  # TEST MOCK: Windows' ping under another name
            exe.parent.mkdir(parents=True)
            exe.write_bytes((Path(os.environ["SystemRoot"]) / "System32/PING.EXE").read_bytes())
            finder = games.Finder(lambda: [{"name": "The Game", "launcher": "Steam", "folder": str(exe.parents[1])}])
            finder.refresh()
            p = subprocess.Popen([str(exe), "-n", "30", "127.0.0.1"], stdout=subprocess.DEVNULL)
            try:
                self.assertEqual(finder.running(netinfo.processes()), {"The Game": {"thegame.exe"}})
            finally:
                p.kill()
                p.wait()
            self.assertEqual(finder.running(netinfo.processes()), {})


if __name__ == "__main__":
    unittest.main()
