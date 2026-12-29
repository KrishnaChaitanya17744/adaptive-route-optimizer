import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  Activity as Pulse,
  AppWindow,
  Gauge,
  History,
  type LucideIcon,
  ScanSearch,
  Server,
  SlidersHorizontal,
} from "lucide-react";
import { Button, Notice } from "./components/ui";
import { MiniSwitch } from "./components/MiniSwitch";
import { PathGlyph } from "./components/PathGlyph";
import { Splash } from "./components/Splash";
import { Stage } from "./components/Stage";
import icon from "./icon.png";
import { useBackend } from "./useBackend";
import { Activity } from "./views/Activity";
import { Apps } from "./views/Apps";
import { Checks } from "./views/Checks";
import { Overview } from "./views/Overview";
import { Relay } from "./views/Relay";
import { Settings } from "./views/Settings";
import { Watch } from "./views/Watch";

export type View = "overview" | "watch" | "checks" | "apps" | "activity" | "relay" | "settings";
const NAV: { id: View; label: string; icon: LucideIcon }[] = [
  { id: "overview", label: "Overview", icon: Gauge },
  { id: "watch", label: "Lag watch", icon: Pulse },
  { id: "checks", label: "Checks", icon: ScanSearch },
  { id: "apps", label: "Apps", icon: AppWindow },
  { id: "activity", label: "Activity", icon: History },
  { id: "relay", label: "Relay", icon: Server },
  { id: "settings", label: "Settings", icon: SlidersHorizontal },
];
const MODE_WORDS = { off: "Decisions off", recommend: "Suggest mode", auto: "Automatic mode" } as const;

export function App() {
  const data = useBackend();
  const [view, setView] = useState<View>("overview");
  const [session, setSession] = useState<string | null>(null); // the past lag watch to open
  const [noticesRead, setNoticesRead] = useState(false);
  const s = data.status;
  useDesktopNotifications(data.events);
  const [splash, setSplash] = useState(true); // start-up only; later restarts show the inline notice
  const hideSplash = useCallback(() => setSplash(false), []);

  const route = s?.current_route ?? null;
  const routeWord = route === "tunnel" ? "Relay" : route === "direct" ? "Direct" : "Checking";
  return (
    <>
      {splash && (
        <Splash
          started={!!s}
          measured={data.cycles.length > 0}
          failed={data.backend.state === "error"}
          onDone={hideSplash}
        />
      )}
      <div className="shell" aria-hidden={splash || undefined}>
        <nav className="rail" aria-label="Main">
          <div className="brand">
            <img src={icon} width={32} height={32} alt="" />
            <span>Route Optimizer</span>
          </div>
          <ul style={{ "--at": NAV.findIndex((n) => n.id === view) } as CSSProperties}>
            {NAV.map(({ id, label, icon: Icon }) => (
              <li key={id}>
                <button
                  type="button"
                  aria-current={view === id ? "page" : undefined}
                  onClick={() => {
                    setSession(null);
                    setView(id);
                  }}
                >
                  <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
                  {label}
                </button>
              </li>
            ))}
          </ul>
          <div className="rail-foot">
            <MiniSwitch />
            <div className="rail-foot-label">Your traffic</div>
            <div className="rail-route">
              <PathGlyph active={route} />
              {routeWord}
            </div>
            <div className="rail-meta">
              {data.backend.state === "running" && s ? MODE_WORDS[s.mode] : backendWords(data.backend.state)}
              {s?.elevated ? ", administrator" : ""}
            </div>
          </div>
        </nav>

        <main className="main" id="main">
          {data.backend.state === "error" && (
            <Notice tone="bad">
              {data.backend.message ??
                "The measurement service isn't responding. It restarts by itself; if this stays, restart the app."}
            </Notice>
          )}
          {data.backend.state === "running" && s?.error && (s.measured_s_ago ?? 0) > 120 && (
            <Notice tone="warn">
              No new measurements for {Math.round(s.measured_s_ago! / 60)} min, so the numbers below are old. The last
              problem was: {s.error}
            </Notice>
          )}
          {s && s.notices.length > 0 && !noticesRead && (
            <Notice tone="warn" action={<Button onClick={() => setNoticesRead(true)}>OK</Button>}>
              {s.notices.map((n) => (
                <p key={n}>{n}</p>
              ))}
            </Notice>
          )}
          <div className="content">
            <Stage view={view} opening={splash} lagging={!!s?.degraded} />
            <div className="view" key={view}>
              {view === "overview" && <Overview data={data} openWatch={() => setView("watch")} />}
              {view === "watch" && <Watch open={session} />}
              {view === "checks" && <Checks status={s} />}
              {view === "apps" && (
                <Apps
                  status={s}
                  openSession={(id) => {
                    setSession(id);
                    setView("watch");
                  }}
                />
              )}
              {view === "activity" && <Activity events={data.events} />}
              {view === "relay" && <Relay status={s} refresh={data.refresh} />}
              {view === "settings" && <Settings status={s} refresh={data.refresh} />}
            </div>
          </div>
        </main>
      </div>
    </>
  );
}

function capital(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function backendWords(state: string) {
  return (
    { starting: "Starting the service", stopped: "Service stopped", error: "Service not responding" }[state] ?? state
  );
}

/** Desktop notifications for suggestions, switches, fallbacks, alerts and network changes (not routine checks). */
function useDesktopNotifications(events: { v: number; kind: string; data: any }[]) {
  const seen = useRef<number>(Number.POSITIVE_INFINITY);
  useEffect(() => {
    if (!events.length) return;
    const newest = events[events.length - 1].v;
    if (seen.current === Number.POSITIVE_INFINITY) {
      seen.current = newest; // don't notify for history loaded at start-up
      return;
    }
    for (const e of events.filter((x) => x.v > seen.current)) {
      const d = e.data;
      let text: string | null = null;
      if (e.kind === "alert" && d.notify)
        text = d.state === "degraded" ? `Connection degraded. ${d.reason}.` : `Connection back to normal.`;
      else if (e.kind === "app" && d.state === "started" && d.notify) text = `${d.app} started. ${capital(d.reason)}.`;
      else if (e.kind === "session" && d.notify) text = `${d.app}: ${d.reason}.`;
      else if (e.kind === "network_change" && d.notify) text = "New network detected. Measurements restarted for it.";
      else if (e.kind === "fallback")
        text = `Relay problem (${d.reason}). ${d.action === "applied" ? "Switched back to direct." : ""}`;
      else if (e.kind === "decision" && d.action === "applied")
        text = `Switched to ${d.alternate === "tunnel" ? "the relay" : "direct"}. ${d.reason}.`;
      else if (e.kind === "decision" && d.action === "recommend")
        text = `${d.alternate === "tunnel" ? "The relay" : "Direct"} looks steadier. ${d.reason}.`;
      if (text && "Notification" in window && Notification.permission !== "denied") {
        new Notification("Route Optimizer", { body: text, silent: true });
      }
    }
    seen.current = newest;
  }, [events]);
}
