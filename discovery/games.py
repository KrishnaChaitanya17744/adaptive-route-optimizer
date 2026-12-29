"""
Which games are installed, and which one is running.

There is no built-in game list. The launchers record what they installed and where, and a running
program whose file lies inside one of those folders is that game. Read-only, no admin:
Steam, Epic, Riot, GOG, Ubisoft Connect and Xbox. A running game is never read or changed: Windows is
only asked where the program file is, as Task Manager does.
"""

import json
import os
import re
import string
import sys
import winreg
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tunnel import netinfo

# Programs in a game's folder that aren't the game: launchers, crash reporters, anti-cheat, installers.
_HELPER = re.compile(r"crash|launcher|helper|report|setup|unins|redist|cheat|eac|battleye|beservice|updat|install|"
                     r"overlay|webhelper|cefprocess|subprocess|leagueclient|riotclient|^valorant\.exe$", re.IGNORECASE)
# Things Steam sells that aren't games but often stay open all day.
_NOT_GAMES = {"228980", "431960", "250820", "993090", "629520", "388080", "365670"}
_RIOT = {"valorant": "VALORANT", "league_of_legends": "League of Legends", "teamfighttactics": "Teamfight Tactics",
         "bacon": "Legends of Runeterra", "lion": "2XKO"}
# Readable names for apps known by file name only (the profiles' apps, or a game kept somewhere unusual).
TITLES = {"valorant-win64-shipping.exe": "VALORANT", "cs2.exe": "Counter-Strike 2", "r5apex.exe": "Apex Legends",
          "r5apex_dx12.exe": "Apex Legends", "robloxplayerbeta.exe": "Roblox", "mstsc.exe": "Remote Desktop",
          "parsecd.exe": "Parsec"}


def title(exe):
    return TITLES.get(exe.lower()) or re.sub(r"\.exe$", "", exe, flags=re.IGNORECASE)


def _reg(root, path, name):
    try:
        with winreg.OpenKey(root, path) as k:
            return winreg.QueryValueEx(k, name)[0]
    except OSError:
        return None


def _subkeys(root, path):
    try:
        with winreg.OpenKey(root, path) as k:
            return [winreg.EnumKey(k, i) for i in range(winreg.QueryInfoKey(k)[0])]
    except OSError:
        return []


def _text(path):
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _vdf(text, key):
    """Values of `key` in Valve's text format."""
    return [v.replace("\\\\", "\\") for v in re.findall(rf'"{key}"\s+"([^"]*)"', text)]


def steam(root):
    root = Path(root)
    folders = _vdf(_text(root / "steamapps" / "libraryfolders.vdf"), "path") or [str(root)]
    for lib in folders:
        for manifest in sorted((Path(lib) / "steamapps").glob("appmanifest_*.acf")):
            text = _text(manifest)
            appid, name, folder = (next(iter(_vdf(text, k)), None) for k in ("appid", "name", "installdir"))
            if name and folder and appid not in _NOT_GAMES:
                yield name, Path(lib) / "steamapps" / "common" / folder, None


def epic(manifests):
    for item in sorted(Path(manifests).glob("*.item")):
        try:
            m = json.loads(_text(item))
            if "games" in m.get("AppCategories", ["games"]):
                yield m["DisplayName"], Path(m["InstallLocation"]), m.get("LaunchExecutable") or None
        except (ValueError, KeyError, TypeError):
            continue


def riot(metadata):
    for product in sorted(Path(metadata).glob("*.live")):
        name = _RIOT.get(product.name.removesuffix(".live"))
        folder = re.search(r'product_install_full_path:\s*"([^"]+)"',
                           _text(product / f"{product.name}.product_settings.yaml"))
        if name and folder:
            yield name, Path(folder.group(1)), "VALORANT.exe" if name == "VALORANT" else None


def _gog():
    base = r"SOFTWARE\WOW6432Node\GOG.com\Games"
    for k in _subkeys(winreg.HKEY_LOCAL_MACHINE, base):
        name, folder, exe = (_reg(winreg.HKEY_LOCAL_MACHINE, rf"{base}\{k}", v) for v in ("gameName", "path", "exe"))
        if name and folder:
            yield name, Path(folder), exe


def _ubisoft():
    base = r"SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs"
    for k in _subkeys(winreg.HKEY_LOCAL_MACHINE, base):
        folder = _reg(winreg.HKEY_LOCAL_MACHINE, rf"{base}\{k}", "InstallDir")
        if folder:
            yield Path(folder).name, Path(folder), None


def _xbox():
    for drive in string.ascii_uppercase[2:]:
        root = Path(f"{drive}:/XboxGames")
        for folder in sorted(p for p in root.iterdir() if p.is_dir()) if root.is_dir() else []:
            if (folder / "Content").is_dir():
                yield folder.name, folder, None


def _main_exe(folder):
    """The biggest program at the top of a game's folder that isn't a helper. Used for its icon."""
    found = [p for sub in ("", "Content") for p in (folder / sub).glob("*.exe") if not _HELPER.search(p.name)]
    return max(found, key=lambda p: p.stat().st_size, default=None)


def _sources():
    data = os.environ.get("PROGRAMDATA", r"C:\ProgramData")
    steam_root = _reg(winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath")
    return [("Steam", steam(steam_root) if steam_root else ()),
            ("Epic", epic(Path(data) / "Epic" / "EpicGamesLauncher" / "Data" / "Manifests")),
            ("Riot", riot(Path(data) / "Riot Games" / "Metadata")),
            ("GOG", _gog()), ("Ubisoft", _ubisoft()), ("Xbox", _xbox())]


def installed(sources=None):
    """[{name, launcher, folder, exe}] sorted by name; games whose folder is gone are left out."""
    found = {}
    for launcher, games in _sources() if sources is None else sources:
        try:
            for name, folder, exe in games:
                if folder.is_dir():
                    exe = folder / exe if exe else _main_exe(folder)
                    found.setdefault(os.path.normcase(os.path.normpath(folder)), {
                        "name": name, "launcher": launcher, "folder": str(folder),
                        "exe": str(exe) if exe and exe.is_file() else None})
        except OSError:
            continue  # a drive or launcher that can't be read must not hide the others
    return sorted(found.values(), key=lambda g: g["name"].lower())


class Finder:
    """Matches running programs to installed games. Each program's path is looked up once."""

    def __init__(self, scan=installed, path_of=netinfo.process_path):
        self.scan, self.path_of = scan, path_of
        self.games, self._folders, self._seen = [], [], {}

    def refresh(self):
        self.games = self.scan()
        self._folders = [(os.path.normcase(os.path.normpath(g["folder"])) + os.sep, g) for g in self.games]
        self._seen = {}

    def _match(self, pid, exe):
        if _HELPER.search(exe):
            return None
        path = self.path_of(pid)
        path = os.path.normcase(path) if path else ""
        return next((g["name"] for folder, g in self._folders if path.startswith(folder)), None)

    def running(self, processes, by_name=()):
        """{title: set of exe names} for the games in `processes` ({pid: exe}), plus apps in `by_name`."""
        known = {n.lower() for n in by_name}
        self._seen = {k: v for k, v in self._seen.items() if processes.get(k[0]) == k[1]}
        out = {}
        for pid, exe in processes.items():
            if (pid, exe) not in self._seen:
                self._seen[(pid, exe)] = self._match(pid, exe)
            name = self._seen[(pid, exe)] or (title(exe) if exe.lower() in known else None)
            if name:
                out.setdefault(name, set()).add(exe)
        return out


if __name__ == "__main__":
    finder = Finder()
    finder.refresh()
    for g in finder.games:
        print(f"{g['name']:34} {g['launcher']:8} {g['folder']}")
    print("running:", ", ".join(finder.running(netinfo.processes())) or "none")
