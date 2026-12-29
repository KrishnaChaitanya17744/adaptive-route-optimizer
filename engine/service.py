"""
Adaptive routing service: measure both paths -> decide -> (session gate) -> apply -> log.

  python -m engine.service                       # recommend mode (default from settings)
  python -m engine.service --dashboard           # same, with the live terminal dashboard
  python -m engine.service --mode auto           # auto-apply (needs admin + VPS)
  python -m engine.service --minutes 5 --profile gaming

Honesty rules enforced here:
  * the tunnel side is reported as `unavailable` (never invented) when no VPS/tunnel exists;
  * tunnel numbers for targets not yet routed through the tunnel are marked `estimated`
    (relay leg + VPS->target leg);
  * the active route is always read from the OS, never assumed.
Logs: logs/service_YYYYMMDD.jsonl (schema 2: "cycle" and "decision" lines).
"""

import argparse
import ipaddress
import json
import logging
import sys
import threading
import time
from collections import deque
from datetime import datetime, timedelta
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import config
from discovery import games as games_mod
from engine import session as session_mod
from engine import watch as watch_mod
from engine.route_engine import RouteDecisionEngine, other
from telemetry import probes
from tunnel import netinfo
from tunnel import tunnel_manager

SCHEMA = 2
APP_POLL_S = 5        # how often to look for a game that started or closed
LIBRARY_SCAN_S = 600  # how often to re-read what the launchers have installed
LOG_DAYS = 60         # older service logs are deleted (about 5 MB a day); lag watch sessions are kept
RELAY_FAIL_LIMIT = 2  # consecutive cycles of 100% relay loss before falling back to direct


def comparison_roles(targets):
    """Compare on the app's real servers when the profile has them, else on the anchors."""
    return {"app_endpoint"} if any(t.get("role") == "app_endpoint" for t in targets) else {"anchor"}


def comparison_series(results, roles, path, excluded):
    """{target: samples} for the engine. A target with zero replies is left out while another
    target on the same path answers: that is a dead or blocking target, not path loss. If
    every target fails they all stay in - that is a real outage. Left-out targets are
    appended to `excluded` as "path:name"."""
    series = {r["name"]: r["samples"] for r in results
              if r.get("role") in roles and r.get("samples") is not None}
    alive = {k: v for k, v in series.items() if any(x is not None for x in v)}
    if alive and len(alive) < len(series):
        excluded.extend(f"{path}:{k}" for k in series if k not in alive)
        return alive
    return series


def _for_log(data):
    """The log line without what repeats in every result: the method's description and the cycle's time."""
    if data.get("type") != "cycle":
        return data
    return {**data, "results": [{k: v for k, v in r.items() if k not in ("method_note", "timestamp", "source_ip")}
                                for r in data["results"]]}


def _iso(ts):
    return datetime.fromtimestamp(ts).isoformat(timespec="milliseconds")


class Service:
    def __init__(self, settings=None, profiles=None, *, clock=time.time, probe=probes.probe_target,
                 tunnel=tunnel_manager, session=session_mod, net=netinfo, agent=probes.agent_query,
                 log_dir=None, games=None):
        self.settings = settings or config.load_settings()
        self.profiles = profiles or config.load_profiles()
        self.clock, self.probe, self.tunnel = clock, probe, tunnel
        self.session, self.net, self.agent = session, net, agent
        self.log_dir = Path(log_dir) if log_dir else config.LOG_DIR
        self.watch = watch_mod.LagWatch(self.log_dir / "sessions", self._watch_sampler, self._session_ended)
        self.engine = RouteDecisionEngine(self.settings["engine"], clock)
        self.lock = threading.RLock()
        self.changed = threading.Condition(self.lock)
        self.events = deque(maxlen=300)
        self.version = 0
        self.last_cycle = None
        self.last_cycle_at = None
        self.last_decision = None
        self.tunnel_health = None
        self.relay_fail_streak = 0
        self.network_ip = None
        self.alerting = False
        self.running_apps = {}  # title -> exe names, for games and other known apps open now
        self.games = games or games_mod.Finder()
        self.library_scanned = None
        self.last_error = None
        self.notices = []  # what start-up had to repair, for the UI
        self.settings_seen = self._settings_stamp()
        self.unwatched = set()  # apps you pressed Stop on; watched again after they close
        self.last_decision_at = None
        self.stop_event = threading.Event()
        self.started_at = clock()

    # --- configuration ----------------------------------------------------------------
    @property
    def mode(self):
        return self.settings["mode"]

    def profile(self):
        return self.profiles["profiles"][self.settings["active_profile"]]

    def all_targets(self):
        return config.profile_targets(self.profiles, self.settings["active_profile"])

    def targets(self):
        return config.measurable(self.all_targets())

    def protected_processes(self):
        """Never cut off by an automatic switch: your list, the profile's apps and any game open now."""
        playing = [exe for exes in self.running_apps.values() for exe in sorted(exes)]
        return list(dict.fromkeys(self.settings["protected_processes"] + self.profile().get("processes", []) + playing))

    @staticmethod
    def _settings_stamp():
        try:
            return config.SETTINGS_FILE.stat().st_mtime_ns
        except OSError:
            return None

    def pick_up_settings(self):
        """The VPS setup writes the settings file while the app runs. Take its values over, so that
        saving anything here later doesn't put the old ones back."""
        stamp = self._settings_stamp()
        if stamp in (None, self.settings_seen):
            return
        self.settings_seen = stamp
        fresh = config.load_settings()
        if fresh != self.settings:
            self.reload(settings=fresh)

    def watched_processes(self):
        """Apps watched by file name, on top of the installed games: every profile's apps and your list."""
        known = [n for p in self.profiles["profiles"].values() for n in p.get("processes", [])]
        return list(dict.fromkeys(self.settings["protected_processes"] + known))

    # --- lag watch --------------------------------------------------------------------
    def _watch_target(self):
        """(ip, source ip, label) of the internet point, on the path the traffic takes now."""
        s = self.settings
        if self.engine.current_route == "tunnel":
            return s["server_tunnel_ip"], s["client_tunnel_ip"], "Your relay, through the tunnel (ICMP)"
        target = next((t for t in self.targets() if t["method"] == "icmp"), None)
        host = target["host"] if target else "1.1.1.1"
        label = target["label"] if target else "Cloudflare anycast edge nearest to you (ICMP)"
        return probes.resolve_ipv4(host), self.net.direct_source_ip(s["tunnel_name"]), label

    def _watch_sampler(self):
        ip, source, _ = self._watch_target()
        return watch_mod.Sampler(ip, source)

    def start_watch(self, app=watch_mod.MANUAL):
        try:
            label = self._watch_target()[2]
        except (RuntimeError, OSError, ValueError):
            label = "Internet"
        self.watch.start(app, label)

    def stop_watch(self):
        """Your Stop holds until that app closes; the next start of it is watched again."""
        if self.watch.app:
            self.unwatched.add(self.watch.app)
        self.watch.stop()

    def _session_ended(self, s):
        self._emit("session", {"schema": SCHEMA, "type": "session", "timestamp": _iso(self.clock()), "id": s["id"],
                               "app": s["app"], "reason": s["headline"], "moments": len(s["moments"]),
                               "marks": len(s["marks"]), "notify": self.settings["alerts"]})

    def _follow_apps(self, running):
        """Keep the lag watch on a running app; a watch you started by hand gives way to an app."""
        if not self.settings["lag_watch"]:
            if self.watch.app and self.watch.app != watch_mod.MANUAL:
                self.watch.stop()
            return
        self.unwatched &= running
        running = running - self.unwatched - set(self.settings["ignored_games"])
        if self.watch.app in running or (self.watch.app and not running and self.watch.app == watch_mod.MANUAL):
            return
        if self.watch.app:
            self.watch.stop()
        if running:
            self.start_watch(sorted(running)[0])

    def app_prefixes(self):
        """Prefixes of the profile's real app endpoints (what gets steered)."""
        out = []
        for t in self.all_targets():
            if t.get("role") == "app_endpoint":
                try:
                    ip = probes.resolve_ipv4(t["host"])
                except OSError:
                    continue
                # shortcut: /24 per endpoint because game servers move between hosts of one
                # datacenter block between matches; upgrade to the provider's real prefix list if needed
                net = str(ipaddress.IPv4Network(f"{ip}/24", strict=False))
                if net not in out:
                    out.append(net)
        return out

    def reload(self, settings=None, profiles=None):
        with self.lock:
            if settings is not None:
                self.settings = config.validate_settings(settings)
                self.engine.update_params(self.settings["engine"])
            if profiles is not None:
                self.profiles = profiles
            self._emit("config", {"mode": self.mode, "profile": self.settings["active_profile"]}, log=False)

    # --- events / logging ---------------------------------------------------------------
    def _emit(self, kind, data, log=True):
        with self.lock:
            self.version += 1
            self.events.append({"v": self.version, "kind": kind, "data": data})
            self.changed.notify_all()
        if log:
            path = self.log_dir / f"service_{datetime.now().strftime('%Y%m%d')}.jsonl"
            try:
                new_day = not path.exists()
                self.log_dir.mkdir(parents=True, exist_ok=True)
                with open(path, "a", encoding="utf-8") as f:
                    f.write(json.dumps(_for_log(data), default=str) + "\n")
                if new_day:
                    self._prune_logs()
            except OSError:  # full disk, file locked: keep measuring
                logging.getLogger("aro").warning("could not write the service log", exc_info=True)

    def _prune_logs(self):
        oldest = f"service_{datetime.now() - timedelta(days=LOG_DAYS):%Y%m%d}.jsonl"
        for p in self.log_dir.glob("service_" + "[0-9]" * 8 + ".jsonl"):
            if p.name < oldest:
                p.unlink()

    # --- measurement ------------------------------------------------------------------
    def sync_route(self):
        state = self.tunnel.service_state(self.settings)
        self.engine.sync_route(self.tunnel.route_state(self.settings, state))
        return state

    def _relay_target(self):
        return {"name": "relay_echo", "host": self.settings["server_tunnel_ip"], "port": self.settings["echo_port"],
                "method": "udp_echo", "role": "relay", "label": "Our VPS echo listener through the tunnel (relay leg)"}

    def _routed_through_tunnel(self, ip):
        if self.settings["routing_mode"] == "full":
            return True
        try:
            addr = ipaddress.IPv4Address(ip)
        except (ValueError, TypeError):
            return False
        return any(addr in ipaddress.IPv4Network(p) for p in self.settings["steered_prefixes"])

    def _tunnel_side(self, state, targets, direct_results):
        s = self.settings
        if not s["vps_ready"]:
            return [], "unavailable: VPS not configured"
        if state != "running":
            return [], f"unavailable: tunnel service {state}"
        relay = self.probe(self._relay_target(), s["probe"], source_ip=s["client_tunnel_ip"], path="tunnel")
        results = [relay]
        self.relay_fail_streak = self.relay_fail_streak + 1 if relay["status"] == "failed" else 0
        if relay["status"] == "failed":
            return results, "degraded: relay echo not answering"
        for t, d in zip(targets, direct_results):
            if self._routed_through_tunnel(d.get("ip")):
                results.append(self.probe(t, s["probe"], source_ip=s["client_tunnel_ip"], path="tunnel"))
                continue
            if not d.get("ip") or t["method"] == "udp_echo":
                continue
            try:
                vps = self.agent(s["server_tunnel_ip"], s["agent_port"], d["ip"], t["method"], t.get("port"),
                                 count=s["probe"]["count"], interval=s["probe"]["interval_s"],
                                 source_ip=s["client_tunnel_ip"])
                results.append(probes.estimated_tunnel_result(t, relay, vps))
            except (OSError, ValueError) as e:
                results.append({"name": t["name"], "path": "tunnel", "status": "failed", "estimated": True,
                                "errors": [f"probe agent: {e}"], "method": t["method"], "role": t.get("role")})
        return results, "ok"

    def measure(self):
        s = self.settings
        state = self.sync_route()
        try:
            direct_ip = self.net.direct_source_ip(s["tunnel_name"])
        except (RuntimeError, OSError, ValueError):
            direct_ip = None
        targets = self.targets()
        direct = [self.probe(t, s["probe"], source_ip=direct_ip, path="direct") for t in targets]
        tunnel_results, tunnel_status = self._tunnel_side(state, targets, direct)

        roles = comparison_roles(targets)
        excluded = []
        now = self.clock()
        self._note_network(direct_ip, now)
        self.engine.add_cycle("direct", comparison_series(direct, roles, "direct", excluded), now)
        tun_series = comparison_series(tunnel_results, roles, "tunnel", excluded)
        if tun_series:
            self.engine.add_cycle("tunnel", tun_series, now)
        entry = {"schema": SCHEMA, "type": "cycle", "timestamp": _iso(now), "tunnel_state": state,
                 "route": self.engine.current_route, "direct_source_ip": direct_ip, "tunnel_status": tunnel_status,
                 "comparison_roles": sorted(roles), "excluded_targets": excluded,
                 "results": direct + tunnel_results}
        with self.lock:
            self.last_cycle, self.last_cycle_at = entry, self.clock()
        self._emit("cycle", entry)
        return entry

    def _note_network(self, direct_ip, now):
        """A new direct source address means a different network (Wi-Fi <-> hotspot, new
        router). Old samples describe the old network, so the engine starts a fresh window."""
        # shortcut: identifies the network by the NIC address only; two networks handing out the
        # same address go unnoticed - add the gateway MAC if that turns out to matter
        if direct_ip is None:
            return
        before, self.network_ip = self.network_ip, direct_ip
        if before is None or before == direct_ip:
            return
        for m in self.engine.routes.values():
            m.clear()
        self.watch.network_changed()
        self._emit("network_change", {"schema": SCHEMA, "type": "network_change", "timestamp": _iso(now),
                                      "from_ip": before, "to_ip": direct_ip,
                                      "note": "new network detected; measurement window restarted",
                                      "notify": self.settings["alerts"]})

    # --- health / fallback --------------------------------------------------------------
    def check_health(self):
        s = self.settings
        if not s["vps_ready"]:
            self.tunnel_health = {"state": "unconfigured", "healthy": False}
            return None
        try:
            self.tunnel_health = self.tunnel.health(s)
        except tunnel_manager.TunnelError as e:
            self.tunnel_health = {"state": "error", "healthy": False, "error": str(e)}
        if self.engine.current_route != "tunnel":
            return None
        stale = self.tunnel_health.get("handshake_age_s") is not None and not self.tunnel_health.get("healthy")
        if self.relay_fail_streak < RELAY_FAIL_LIMIT and not stale:
            return None
        reason = "relay echo dead" if self.relay_fail_streak >= RELAY_FAIL_LIMIT else "handshake stale"
        event = {"schema": SCHEMA, "type": "fallback", "timestamp": _iso(self.clock()), "reason": reason}
        # Failback hysteresis: forget the relay's old (good) samples, so it must earn min_samples
        # fresh healthy cycles - plus the switch cooldown - before it is suggested again.
        self.engine.routes["tunnel"].clear()
        if self.mode == "auto" and self.tunnel.is_admin():
            try:
                event["route_after"] = self.tunnel.apply_route(s, "direct")
                self.engine.record_switch("direct")
                event["action"] = "applied"
            except tunnel_manager.TunnelError as e:
                event.update(action="failed", error=str(e))
        else:
            event["action"] = "alert"
        self._emit("fallback", event)
        return event

    # --- decision ---------------------------------------------------------------------
    def decide(self):
        d = self.engine.decide()
        d["mode"] = self.mode
        d["action"] = "none"
        if d["should_switch"] and self.mode == "recommend":
            d["action"] = "recommend"
        elif d["should_switch"] and self.mode == "auto":
            d.update(self._auto_apply(d["alternate"]))
        entry = {"schema": SCHEMA, "type": "decision", **d, "timestamp": _iso(d["timestamp"])}
        for r in entry["routes"].values():
            r["last_ts"] = _iso(r["last_ts"]) if r["last_ts"] else None
        with self.lock:
            self.last_decision = entry
        self.last_decision_at = self.clock()
        self._emit("decision", entry)
        self._alert_if_degraded(entry)
        return entry

    def check_apps(self):
        """Game-launch check: when a game or protected app starts, watch it and say how the path in use
        is doing right then. Cheap enough to run every few seconds."""
        now = time.monotonic()
        if self.library_scanned is None or now - self.library_scanned > LIBRARY_SCAN_S:
            self.library_scanned = now
            self.games.refresh()
        running = self.games.running(self.net.processes(), self.watched_processes())
        self._follow_apps(set(running))
        started, stopped = sorted(set(running) - set(self.running_apps)), sorted(set(self.running_apps) - set(running))
        self.running_apps = running
        if not started and not stopped:
            return
        cur = self.engine.current_route
        report = self.engine.route_report(cur) if cur else None
        s = report["summary"] if report and not report["stale"] else None
        event = {"schema": SCHEMA, "type": "app", "timestamp": _iso(self.clock()), "route": cur}
        for name in started:
            if s and s.get("p50") is not None:
                health = "unsteady" if report["critical"] else "steady"
                text = (f"{cur} path {health}: {s['p50']:.1f} ms typical, jitter {s['jitter']:.1f} ms, "
                        f"{s['failure_pct']:.1f}% no reply over the last "
                        f"{self.settings['engine']['window_s'] / 60:g} min")
            else:
                text = "no recent measurements of the path in use yet"
            self._emit("app", {**event, "state": "started", "app": name, "healthy": bool(s) and not report["critical"],
                               "reason": text, "notify": self.settings["alerts"]})
        for name in stopped:
            self._emit("app", {**event, "state": "stopped", "app": name, "reason": "closed", "notify": False})

    def _alert_if_degraded(self, decision):
        """One alert when the route in use turns critical (even with no alternative), and one
        when it recovers. Works without a VPS: it only reads the current route's window."""
        cur = decision.get("current")
        report = decision["routes"].get(cur) if cur else None
        critical = bool(report and report["critical"] and not report["stale"])
        if critical == self.alerting:
            return
        self.alerting = critical
        s = report["summary"] if report else {}
        reason = (f"{cur} path degraded: jitter {s.get('jitter')} ms, failures {s.get('failure_pct')}% "
                  f"(limits {self.settings['engine']['jitter_critical_ms']} ms / "
                  f"{self.settings['engine']['loss_critical_pct']}%)") if critical else f"{cur} path back to normal"
        self._emit("alert", {"schema": SCHEMA, "type": "alert", "timestamp": decision["timestamp"],
                             "route": cur, "state": "degraded" if critical else "recovered", "reason": reason,
                             "notify": self.settings["alerts"]})

    def _auto_apply(self, target, session_gate=True):
        s = self.settings
        if not s["vps_ready"]:
            return {"action": "blocked", "action_reason": "VPS not configured"}
        if not self.tunnel.is_admin():
            return {"action": "blocked", "action_reason": "auto mode needs the backend running as administrator"}
        prefixes = self.app_prefixes()
        if target == "tunnel" and s["routing_mode"] == "split" and not prefixes:
            return {"action": "blocked", "action_reason": "no app endpoints to steer - run discovery first"}
        active, why = False, ""
        if session_gate:
            try:
                rows = self.session.protected_activity(self.protected_processes())
                active, why = self.session.session_active(rows, prefixes or s["steered_prefixes"])
            except (RuntimeError, OSError, ValueError) as e:
                active, why = True, f"could not check sessions ({e}) - not risking a drop"
        if active:
            return {"action": "deferred", "action_reason": f"{why}; will apply between sessions"}
        try:
            new_route = self.tunnel.apply_route(s, target, prefixes)
        except tunnel_manager.TunnelError as e:
            self.sync_route()
            return {"action": "failed", "action_reason": str(e)}
        self.sync_route()
        if new_route != target:
            return {"action": "failed", "action_reason": f"route is {new_route} after applying {target}"}
        self.engine.record_switch(target)
        return {"action": "applied", "action_reason": f"now on {target}"}

    def manual_switch(self, target, force=False):
        """User-requested route change. Same safety checks as auto unless force=True skips the session gate."""
        if target not in ("direct", "tunnel"):
            raise ValueError("route must be 'direct' or 'tunnel'")
        self.sync_route()
        if self.engine.current_route == target:
            return {"action": "none", "action_reason": f"already on {target}"}
        result = self._auto_apply(target, session_gate=not force)
        self._emit("manual", {"schema": SCHEMA, "type": "manual", "timestamp": _iso(self.clock()),
                              "target": target, **result})
        return result

    # --- loop ---------------------------------------------------------------------------
    def step(self):
        """One cycle: measure, health check, and decide when the decision interval is due."""
        cycle = self.measure()
        self.check_health()
        due = self.last_decision_at is None or \
            self.clock() - self.last_decision_at >= self.settings["engine"]["decision_interval_s"]
        if due and self.mode == "off":
            self.last_decision_at = self.clock()
        decision = self.decide() if due and self.mode != "off" else None
        self.check_apps()
        return cycle, decision

    def _guarded(self, work):
        """Run one piece of the loop. Whatever goes wrong is reported and logged; measuring goes on."""
        try:
            result = work()
        except Exception as e:
            message = f"{type(e).__name__}: {e}"
            if message != self.last_error:  # once per problem, not once per cycle
                self.last_error = message
                logging.getLogger("aro").error("measuring loop", exc_info=True)
                self._emit("problem", {"type": "problem", "timestamp": _iso(self.clock()), "error": message}, log=False)
            return None
        return result

    def run(self, minutes=None, on_step=None):
        end = time.monotonic() + minutes * 60 if minutes else None
        while not self.stop_event.is_set():
            due = time.monotonic() + self.settings["probe"]["cycle_interval_s"]
            self._guarded(self.pick_up_settings)
            result = self._guarded(self.step)
            if result:
                self.last_error = None
                if on_step:
                    on_step(*result)
            if end and time.monotonic() >= end:
                break
            while (time.monotonic() < due
                   and not self.stop_event.wait(min(APP_POLL_S, max(0.1, due - time.monotonic())))):
                self._guarded(self.check_apps)

    def stop(self):
        self.stop_event.set()
        with self.lock:
            self.changed.notify_all()  # lets open event streams end now
        self.watch.stop()

    def leave_relay(self):
        """Closing the app: nobody would notice a dead relay any more, so traffic goes back to direct."""
        if self.engine.current_route != "tunnel" or not self.tunnel.is_admin():
            return
        try:
            self.tunnel.apply_route(self.settings, "direct")
            self._emit("manual", {"schema": SCHEMA, "type": "manual", "timestamp": _iso(self.clock()),
                                  "target": "direct",
                                  "action": "applied", "action_reason": "the app was closed"})
        except tunnel_manager.TunnelError:
            logging.getLogger("aro").error("could not go back to direct on exit", exc_info=True)

    def ping(self):
        """Typical round trip on the path in use now: the lag watch's last 10 s, else the last cycle."""
        recent = self.watch.typical()
        if recent is not None:
            return round(recent, 1)
        cycle = self.last_cycle
        values = [r["p50"] for r in cycle["results"] if r["path"] == cycle["route"] and r.get("p50") is not None
                  and r.get("role") in cycle["comparison_roles"]] if cycle else []
        return round(sum(values) / len(values), 1) if values else None

    def snapshot(self):
        ping, watching = self.ping(), self.watch.app
        with self.lock:
            return {
                "ping_ms": ping,
                "watching": watching,
                "running": sorted(self.running_apps),
                "measured_s_ago": round(self.clock() - self.last_cycle_at) if self.last_cycle_at else None,
                "error": self.last_error,
                "notices": self.notices,
                "degraded": self.alerting,
                "version": self.version,
                "mode": self.mode,
                "profile": self.settings["active_profile"],
                "vps_ready": self.settings["vps_ready"],
                "routing_mode": self.settings["routing_mode"],
                "current_route": self.engine.current_route,
                "elevated": self.tunnel.is_admin(),
                "tunnel": self.tunnel_health,
                "last_cycle": self.last_cycle,
                "last_decision": self.last_decision,
                "switch_history": list(self.engine.switch_history),
                "started_at": _iso(self.started_at),
            }


def print_step(cycle, decision):
    print(f"\n[{cycle['timestamp'][11:19]}] route={cycle['route']} tunnel={cycle['tunnel_status']}")
    for r in cycle["results"]:
        if r.get("status") == "ok":
            est = " (estimated)" if r.get("estimated") else ""
            print(f"  {r['path']:6} {r['name']:18} p50 {r['p50']:7.2f}  p95 {r['p95']:7.2f}  "
                  f"jitter {r['jitter']:6.2f}  fail {r['failure_pct']:5.1f}%{est}")
        else:
            print(f"  {r['path']:6} {r['name']:18} FAILED {'; '.join(r.get('errors', []))}")
    if decision:
        print(f"  decision [{decision['mode']}] {decision['code']}: {decision['reason']} -> action {decision['action']}"
              + (f" ({decision['action_reason']})" if decision.get("action_reason") else ""))


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--mode", choices=config.MODES)
    p.add_argument("--profile")
    p.add_argument("--minutes", type=float)
    p.add_argument("--dashboard", action="store_true")
    args = p.parse_args(argv)
    try:
        settings = config.load_settings()
        if args.mode:
            settings["mode"] = args.mode
        if args.profile:
            settings["active_profile"] = args.profile
        svc = Service(settings)
        svc.targets()  # validates the profile name early
    except config.ConfigError as e:
        print(f"[!] {e}")
        return 1
    if svc.mode == "auto" and not (settings["vps_ready"] and tunnel_manager.is_admin()):
        print("[!] auto mode needs vps_ready=true and an elevated terminal; it will only report 'blocked'.")
    if args.dashboard:
        from engine.dashboard import run_dashboard
        run_dashboard(svc, args.minutes)
    else:
        print(f"Mode {svc.mode}, profile {settings['active_profile']}, logs in {svc.log_dir} (Ctrl+C to stop)")
        try:
            svc.run(args.minutes, on_step=print_step)
        except KeyboardInterrupt:
            print("\nStopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
