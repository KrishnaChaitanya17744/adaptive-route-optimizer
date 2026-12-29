// Runs the real app in the page. It normally asks the Python backend on the same PC; here the example match answers.
import { createRoot } from "react-dom/client";
import { App } from "../../ui/src/App";
import { Mini } from "../../ui/src/views/Mini";
import type { Cycle, Heat, LiveWatch, MarkVerdict, Report, Session, Settings, Status } from "../../ui/src/types";
import "../../ui/src/styles.css";
import profiles from "../../config/profiles.json";
import { example, momentAt, SECONDS } from "./example";

const { n, r, d, session, past, fixes } = example;
const NAME = session.app;

// Open 12 seconds before a good spike, so something happens while you look.
const spike = session.moments.find((m) => m.start > 2400 && (m.extra_ms ?? 0) > 200) ?? session.moments[0];
const born = Date.now() - (spike.start - 12) * 1000;
const seconds = () => Math.floor((Date.now() - born) / 1000) % SECONDS;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const started = new Date(born).toISOString();

let watching = true;
let marks: MarkVerdict[] = [];
let settings: Settings = {
  mode: "recommend",
  active_profile: "baseline",
  routing_mode: "split",
  protected_processes: [],
  vps_ready: false,
  tunnel_name: "gaming-route",
  server_endpoint: "",
  steered_prefixes: [],
  engine: { switch_advantage_pct: 15, jitter_critical_ms: 30, loss_critical_pct: 5, cooldown_s: 300, min_samples: 3 },
  probe: { cycle_interval_s: 15 },
  alerts: true,
  lag_watch: true,
  tray_ping: true,
  ignored_games: [],
};

const sorted = (v: number[]) => [...v].sort((a, b) => a - b);
const at = (v: number[], p: number) => sorted(v)[Math.min(v.length - 1, Math.floor(v.length * p))];

/** Same rule as judge_mark in engine/watch.py; the words come from the engine's own verdict on each moment. */
function mark(): MarkVerdict {
  const t = seconds();
  const near = session.moments.filter((m) => m.end >= t - 20 && m.start <= t);
  const worst = near.sort((a, b) => (b.extra_ms ?? 0) - (a.extra_ms ?? 0))[0];
  const v: MarkVerdict = worst
    ? { t, network: true, cause: worst.cause, text: `Your connection did lag: ${worst.text}` }
    : {
        t,
        network: false,
        cause: null,
        text: "Your connection looked fine then. Look at your FPS or the game server, which this can't see",
      };
  marks = [...marks, v];
  return v;
}

function live(): LiveWatch | { active: false } {
  if (!watching) return { active: false };
  const t = seconds();
  const from = Math.max(0, t - 120);
  return {
    active: true,
    id: session.id,
    app: NAME,
    started,
    target: session.target,
    seconds: t,
    marks: marks.map((m) => m.t),
    moments: session.moments.filter((m) => m.start <= t).map((m) => ({ ...m, end: Math.min(m.end, t) })),
    rows: Array.from({ length: t - from + 1 }, (_, i) => ({ t: from + i, n: n[from + i], r: r[from + i], d: d[from + i], w: 86 })),
    typical_ms: session.stats.internet.p50,
  };
}

const finished = (): Session[] => [
  { ...session, started: ago(SECONDS * 1000), marks },
  { ...past[0], started: ago(26 * 3600e3) },
  { ...past[1], started: ago(74 * 3600e3) },
];

function cycle(end: number, stamp: number): Cycle {
  const part = n.slice(Math.max(0, end - 15), Math.max(15, end));
  const result = (name: string, label: string, method: "tcp" | "icmp", extra: number) => {
    const samples = part.filter((_, i) => i % 2 === 0).map((v) => v + extra);
    return {
      name,
      label,
      method,
      role: "anchor" as const,
      path: "direct" as const,
      status: "ok" as const,
      samples,
      p50: at(samples, 0.5),
      p95: at(samples, 0.95),
      jitter: samples.slice(1).reduce((s, v, i) => s + Math.abs(v - samples[i]), 0) / (samples.length - 1),
      failure_pct: 0,
    };
  };
  return {
    type: "cycle",
    timestamp: new Date(stamp).toISOString(),
    route: "direct",
    tunnel_state: "not_installed",
    tunnel_status: "",
    comparison_roles: ["anchor"],
    results: [
      result("cloudflare_tcp", "Cloudflare anycast edge nearest to you (TCP 443)", "tcp", 3),
      result("cloudflare_icmp", "Cloudflare anycast edge nearest to you (ICMP)", "icmp", 0),
    ],
  };
}
const cycles = Array.from({ length: 20 }, (_, i) => cycle(seconds() - (19 - i) * 15, Date.now() - (19 - i) * 15e3));

const status = (): Status => ({
  mode: settings.mode,
  profile: settings.active_profile,
  vps_ready: false,
  routing_mode: "split",
  current_route: "direct",
  elevated: false,
  tunnel: null,
  last_cycle: cycles[cycles.length - 1],
  last_decision: null,
  watching: watching ? NAME : null,
  ping_ms: n[seconds()],
  running: [NAME],
  measured_s_ago: 4,
  error: null,
  notices: [],
  switch_history: [],
});

const day = (back: number) => {
  const x = new Date(Date.now() - back * 864e5);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
};
const wobble = (a: number, b: number) => Math.abs(Math.sin(a * 12.9898 + b * 78.233) * 43758.5453) % 1;

function heatmap(): Heat {
  // evenings are busier, as on most shared lines
  const cells = Array.from({ length: 9 }, (_, b) =>
    Array.from({ length: 15 }, (_, i) => {
      const hour = 9 + i;
      const bad = (hour >= 19 ? 7 : hour >= 17 ? 2.5 : 0.4) * (0.4 + 1.3 * wobble(b, hour));
      return { day: day(b), hour, samples: 900, bad_pct: Math.round(bad * 10) / 10 };
    }).filter((c) => b > 0 || c.hour <= new Date().getHours()),
  ).flat();
  const hours = Array.from({ length: 15 }, (_, i) => {
    const own = cells.filter((c) => c.hour === 9 + i);
    return { hour: 9 + i, days: own.length, bad_pct: own.reduce((s, c) => s + c.bad_pct, 0) / own.length };
  });
  const order = [...hours].sort((a, b) => a.bad_pct - b.bad_pct);
  return { cells, spike_ms: 20, min_days: 3, hours, best: order[0], worst: order[order.length - 1] };
}

function report(): Report {
  const now = new Date();
  const slots = Math.floor((now.getHours() * 60 + now.getMinutes()) / 15) + 1;
  const timeline = Array.from({ length: slots }, (_, i) => {
    const spikes = Math.round((i > 72 ? 14 : 4) * wobble(i, 3));
    const time = `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`;
    return { slot: `${day(0)}T${time}`, cycles: 60, samples: 120, failed: 0, spikes, state: (spikes > 6 ? "spiky" : "steady") as "spiky" | "steady" };
  });
  const target = (label: string, method: string, extra: number) => ({
    target: label, label, path: "direct" as const, estimated: false, method, samples: SECONDS, failed: 0, failure_pct: 0,
    p50: at(n, 0.5) + extra, p95: at(n, 0.95) + extra, p99: at(n, 0.99) + extra, spikes: n.filter((_, t) => momentAt[t]).length,
  });
  return {
    first: null, last: null, cycles: slots * 60, spike_ms: 20, timeline,
    targets: [target("Cloudflare anycast edge nearest to you (TCP 443)", "tcp", 3), target("Cloudflare anycast edge nearest to you (ICMP)", "icmp", 0)],
    decisions: {}, switches: [], network_changes: [], alerts: [],
  };
}

const games = () => [
  {
    name: NAME, launcher: null, exe: null, running: true, ignored: false, typical_ms: session.stats.internet.p50,
    sessions: finished().map((s) => ({
      id: s.id, started: s.started, seconds: s.seconds, headline: s.headline, typical_ms: s.stats.internet.p50,
      worst_ms: s.stats.internet.p95, moments: s.moments.length,
    })),
  },
];

class NeedsYourPC extends Error {}

function answer(method: string, url: URL, body: any): unknown {
  const path = url.pathname;
  if (path === "/api/watch" && method === "POST") {
    if (body.action === "mark") return { verdict: mark() };
    watching = body.action === "start";
    return {};
  }
  if (path === "/api/settings" && method === "PUT")
    return (settings = { ...settings, ...body, engine: { ...settings.engine, ...body.engine } });
  if (method === "GET") {
    switch (path) {
      case "/api/watch": return live();
      case "/api/status": return status();
      case "/api/history": return cycles.map((c, i) => ({ v: i + 1, kind: "cycle", data: c }));
      case "/api/settings": return settings;
      case "/api/profiles": return profiles;
      case "/api/sessions": return finished();
      case "/api/sessions/view": return finished().find((s) => s.id === url.searchParams.get("id"));
      case "/api/fixes": return fixes;
      case "/api/games": return games();
      case "/api/heatmap": return heatmap();
      case "/api/report": return report();
      case "/api/logs": return [];
      case "/api/discovery/processes": return [];
      case "/api/trials": return { trials: [], summary: null, method: "" };
      case "/api/tunnel":
        return { health: { state: "not_installed" }, tunnel_name: "gaming-route", vps_ready: false, server_endpoint: "", routing_mode: "split", steered_prefixes: [], elevated: false };
    }
  }
  throw new NeedsYourPC("This one tests your own connection, so it only runs in the installed app");
}

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  if (!url.pathname.startsWith("/api/")) return realFetch(input, init);
  const send = (code: number, x: unknown) => new Response(JSON.stringify(x), { status: code });
  try {
    return send(200, answer(init?.method ?? "GET", url, init?.body ? JSON.parse(String(init.body)) : {}));
  } catch (e) {
    return send(e instanceof NeedsYourPC ? 503 : 500, { error: (e as Error).message });
  }
};
// The live event stream: nothing new arrives in the example.
window.EventSource = class extends EventTarget { close() {} } as unknown as typeof EventSource;
try {
  localStorage.setItem("started", "1"); // past the first-run card
} catch {
  // storage is blocked in some embedded frames, and the app reads it
  Object.defineProperty(window, "localStorage", { value: { getItem: () => "1", setItem() {} } });
}

const mini = location.hash === "#mini";
createRoot(document.getElementById("root")!).render(mini ? <Mini /> : <App />);

if (!mini) {
  const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  // Start on Lag watch, the page this website is about.
  const open = setInterval(() => {
    const b = button("Lag watch");
    if (!b) return;
    clearInterval(open);
    b.click();
  }, 50);
  const feltLag = () => button("I felt lag")?.click();
  addEventListener("keydown", (e) => {
    const typing = (e.target as Element).closest?.("input, select, textarea");
    if (e.key.toLowerCase() === "l" && !e.repeat && !typing) feltLag();
  });
  addEventListener("message", (e) => {
    if (e.source === parent && e.data === "felt lag") feltLag();
  });
}
