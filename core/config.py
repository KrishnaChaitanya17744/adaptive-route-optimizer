"""
Single place for paths, settings and target profiles.

Every other module reads configuration through here, so the tunnel name, IPs and engine
parameters have exactly one source of truth (config/settings.json + defaults below).
Set the ARO_HOME environment variable to point the app at another data folder (used by
tests and by the packaged build).
"""

import copy
import ipaddress
import json
import os
import re
import time
from pathlib import Path

ROOT = Path(os.environ.get("ARO_HOME") or Path(__file__).resolve().parent.parent)
CONFIG_DIR = ROOT / "config"
SETTINGS_FILE = CONFIG_DIR / "settings.json"
PROFILES_FILE = CONFIG_DIR / "profiles.json"
LOG_DIR = ROOT / "logs"
TUNNEL_CONF_DIR = ROOT / "tunnel" / "configs"

MODES = ("off", "recommend", "auto")
ROUTING_MODES = ("split", "full")
PROBE_METHODS = ("tcp", "icmp", "udp_echo")
TARGET_ROLES = ("anchor", "app_endpoint", "relay")
_KEY_RE = re.compile(r"^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$")
_ENDPOINT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.\-]{0,252}:(\d{1,5})$")
# wireguard-windows tunnel names: 1-32 chars of letters, digits and _=+.-
TUNNEL_NAME_RE = re.compile(r"^[A-Za-z0-9_=+.\-]{1,32}$")

DEFAULT_SETTINGS = {
    "vps_ready": False,
    "tunnel_name": "gaming-route",
    "client_tunnel_ip": "10.8.0.2",
    "server_tunnel_ip": "10.8.0.1",
    "server_endpoint": "",
    "server_public_key": "",
    "client_public_key": "",
    "mtu": 1420,
    "routing_mode": "split",
    "steered_prefixes": [],
    "echo_port": 51821,
    "agent_port": 51822,
    "mode": "recommend",
    "active_profile": "baseline",
    "protected_processes": [],
    "alerts": True,
    "lag_watch": True,
    "tray_ping": True,
    "ignored_games": [],
    "probe": {
        "count": 5,
        "interval_s": 0.2,
        "timeout_s": 2.0,
        "cycle_interval_s": 30,
        "echo_count": 50,
        "echo_interval_s": 0.02,
    },
    "engine": {
        "weights": {"latency": 0.4, "jitter": 0.4, "loss": 0.2},
        "loss_scale": 10.0,
        "switch_advantage_pct": 15.0,
        "jitter_critical_ms": 20.0,
        "loss_critical_pct": 2.0,
        "min_samples": 3,
        "cooldown_s": 60,
        "window_s": 300,
        "stale_after_s": 120,
        "decision_interval_s": 60,
    },
}


class ConfigError(ValueError):
    """Raised when a config file is present but invalid."""


def _merge(defaults, override):
    out = copy.deepcopy(defaults)
    for key, value in (override or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = value
    return out


def _require(cond, message):
    if not cond:
        raise ConfigError(message)


def validate_settings(s):
    _require(isinstance(s.get("vps_ready"), bool), "vps_ready must be true/false")
    _require(bool(TUNNEL_NAME_RE.match(str(s.get("tunnel_name", "")))),
             "tunnel_name must be 1-32 chars of letters, digits, _ = + . -")
    for key in ("client_tunnel_ip", "server_tunnel_ip"):
        try:
            ipaddress.IPv4Address(s[key])
        except (ValueError, KeyError):
            raise ConfigError(f"{key} must be an IPv4 address")
    for key in ("alerts", "lag_watch", "tray_ping"):
        _require(isinstance(s.get(key), bool), f"{key} must be true/false")
    for key in ("protected_processes", "ignored_games", "steered_prefixes"):
        _require(isinstance(s.get(key), list) and all(isinstance(x, str) for x in s[key]),
                 f"{key} must be a list of names")
    _require(isinstance(s.get("active_profile"), str), "active_profile must be a name")
    _require(s["mode"] in MODES, f"mode must be one of {MODES}")
    _require(s["routing_mode"] in ROUTING_MODES, f"routing_mode must be one of {ROUTING_MODES}")
    _require(isinstance(s["mtu"], int) and 1280 <= s["mtu"] <= 1500, "mtu must be an integer 1280-1500")
    for key in ("echo_port", "agent_port"):
        _require(isinstance(s[key], int) and 1 <= s[key] <= 65535, f"{key} must be 1-65535")
    for prefix in s["steered_prefixes"]:
        try:
            ipaddress.IPv4Network(prefix, strict=False)
        except ValueError:
            raise ConfigError(f"steered_prefixes entry is not an IPv4 prefix: {prefix!r}")
    if s["vps_ready"]:
        # both end up in the WireGuard config file, so nothing but an address and a key may pass
        endpoint = _ENDPOINT_RE.match(str(s["server_endpoint"]))
        _require(bool(endpoint) and 1 <= int(endpoint[1]) <= 65535,
                 "server_endpoint must be host:port when vps_ready is true")
        _require(bool(_KEY_RE.match(str(s["server_public_key"]))), "server_public_key must be a 44-char WireGuard key")
    for section in ("probe", "engine"):
        _require(isinstance(s[section], dict), f"{section} must be an object")
        for key, value in s[section].items():
            if key == "weights":
                _require(isinstance(value, dict)
                         and all(isinstance(w, (int, float)) and w >= 0 for w in value.values()),
                         "engine.weights must be non-negative numbers")
            else:
                _require(isinstance(value, (int, float)) and not isinstance(value, bool) and 0 < value < 1e6,
                         f"{section}.{key} must be a positive number")
    _require(s["probe"]["cycle_interval_s"] >= 5, "probe.cycle_interval_s must be at least 5 seconds")
    return s


def load_settings(path=None):
    path = Path(path or SETTINGS_FILE)
    raw = {}
    if path.exists():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except ValueError as e:  # not JSON, or not even text
            raise ConfigError(f"{path} is not valid JSON: {e}")
        _require(isinstance(raw, dict), f"{path} must hold a JSON object")
    return validate_settings(_merge(DEFAULT_SETTINGS, raw))


def save_settings(settings, path=None):
    path = Path(path or SETTINGS_FILE)
    validate_settings(settings)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)  # atomic: never leaves a half-written settings file


def validate_target(t):
    _require(isinstance(t, dict), "a target must be an object")
    _require(isinstance(t.get("name"), str) and t["name"], "target needs a name")
    _require(isinstance(t.get("host"), str) and t["host"], f"target {t.get('name')} needs a host")
    _require(t.get("method") in PROBE_METHODS, f"target {t['name']}: method must be one of {PROBE_METHODS}")
    _require(t.get("role", "anchor") in TARGET_ROLES, f"target {t['name']}: role must be one of {TARGET_ROLES}")
    _require(isinstance(t.get("measure", True), bool), f"target {t['name']}: measure must be true/false")
    if t["method"] != "icmp":
        _require(isinstance(t.get("port"), int) and 1 <= t["port"] <= 65535, f"target {t['name']}: port 1-65535")
    return t


def validate_profiles(data):
    _require(isinstance(data, dict) and isinstance(data.get("profiles"), dict) and data["profiles"],
             "profiles.json needs a 'profiles' object")
    for name, profile in data["profiles"].items():
        _require(isinstance(profile, dict) and isinstance(profile.get("targets", []), list),
                 f"profile {name} is not valid")
        processes = profile.get("processes", [])
        _require(isinstance(processes, list) and all(isinstance(p, str) for p in processes),
                 f"profile {name}: processes must be a list of names")
        for t in profile.get("targets", []):
            validate_target(t)
    return data


def load_profiles(path=None):
    path = Path(path or PROFILES_FILE)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ConfigError(f"{path} not found")
    except ValueError as e:
        raise ConfigError(f"{path} is not valid JSON: {e}")
    return validate_profiles(data)


def save_profiles(profiles, path=None):
    path = Path(path or PROFILES_FILE)
    validate_profiles(profiles)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(profiles, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def repair(default_profiles=None):
    """Make the config loadable before the app starts, and return what was changed, in plain words.
    A damaged file (power cut, bad edit) is renamed, never deleted, and replaced by the defaults;
    without this the app could not start again."""
    notes = []

    def set_aside(path):
        kept = path.with_name(f"{path.stem}.damaged-{time.strftime('%Y%m%d-%H%M%S')}{path.suffix}")
        os.replace(path, kept)
        return kept

    try:
        settings = load_settings()
    except ConfigError:
        notes.append("Your settings file was damaged, so the app started with default settings. "
                     f"The old file is kept as {set_aside(SETTINGS_FILE)}")
        settings = load_settings()
    try:
        profiles = load_profiles()
    except ConfigError:
        if not default_profiles:
            raise
        if PROFILES_FILE.exists():
            notes.append("Your profiles file was damaged, so the app started with the standard profiles. "
                         f"The old file is kept as {set_aside(PROFILES_FILE)}")
        profiles = load_profiles(default_profiles)
        save_profiles(profiles)
    if settings["active_profile"] not in profiles["profiles"]:
        settings["active_profile"] = next(iter(profiles["profiles"]))
        save_settings(settings)
        notes.append(f"The profile you used no longer exists, so {settings['active_profile']} is measured now")
    return notes


def profile_targets(profiles, name):
    try:
        return profiles["profiles"][name]["targets"]
    except KeyError:
        raise ConfigError(f"unknown profile {name!r}; available: {', '.join(profiles['profiles'])}")


def measurable(targets):
    """Targets that should be probed (measure: false = kept only as a steering destination)."""
    return [t for t in targets if t.get("measure", True)]


def tunnel_conf_path(settings):
    # wireguard.exe /installtunnelservice names the service after the conf file, so the
    # file name *is* the tunnel name.
    return TUNNEL_CONF_DIR / f"{settings['tunnel_name']}.conf"


def service_name(settings):
    return f"WireGuardTunnel${settings['tunnel_name']}"
