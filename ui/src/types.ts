// Shapes returned by the Python backend (api/server.py). Only the fields the UI reads.

export type Route = "direct" | "tunnel";
export type Mode = "off" | "recommend" | "auto";

export interface ProbeResult {
  name: string;
  host?: string;
  port?: number | null;
  method: "tcp" | "icmp" | "udp_echo";
  role: "anchor" | "app_endpoint" | "relay";
  label?: string;
  method_note?: string;
  path: Route;
  status: "ok" | "failed";
  estimated?: boolean;
  samples?: (number | null)[];
  errors?: string[];
  p50: number | null;
  p95: number | null;
  jitter: number | null;
  failure_pct: number | null;
}

export interface Cycle {
  type: "cycle";
  timestamp: string;
  route: Route | null;
  tunnel_state: string;
  tunnel_status: string;
  comparison_roles: string[];
  results: ProbeResult[];
}

export interface RouteReport {
  cycles: number;
  score: number | null;
  critical: boolean;
  stale: boolean;
  summary: { p50: number | null; p95: number | null; jitter: number | null; failure_pct: number | null };
}

export interface Decision {
  type: "decision";
  timestamp: string;
  mode: Mode;
  current: Route | null;
  alternate: Route | null;
  should_switch: boolean;
  code: string;
  reason: string;
  action: "none" | "recommend" | "applied" | "deferred" | "blocked" | "failed";
  action_reason?: string;
  improvement_pct?: number;
  routes: Record<Route, RouteReport>;
}

export interface TunnelHealth {
  state: string;
  route?: Route;
  handshake_age_s?: number | null;
  healthy?: boolean;
  error?: string;
}

export interface Status {
  mode: Mode;
  profile: string;
  vps_ready: boolean;
  routing_mode: "split" | "full";
  current_route: Route | null;
  elevated: boolean;
  tunnel: TunnelHealth | null;
  last_cycle: Cycle | null;
  last_decision: Decision | null;
  watching: string | null;
  ping_ms: number | null;
  /** The connection is worse than usual right now. */
  degraded?: boolean;
  /** Games and known apps open now. */
  running: string[];
  /** Seconds since the last finished measurement. */
  measured_s_ago: number | null;
  /** What last went wrong in the measuring loop; null again after a good cycle. */
  error: string | null;
  /** What start-up had to repair. */
  notices: string[];
  switch_history: { timestamp: number; from: Route; to: Route }[];
}

export interface BackendEvent {
  v: number;
  kind:
    | "cycle"
    | "decision"
    | "fallback"
    | "manual"
    | "alert"
    | "network_change"
    | "app"
    | "session"
    | "config"
    | "problem";
  data: any;
}

export interface Target {
  name: string;
  host: string;
  port?: number;
  method: "tcp" | "icmp" | "udp_echo";
  role: "anchor" | "app_endpoint" | "relay";
  label: string;
  measure?: boolean;
}

export interface Profiles {
  profiles: Record<string, { name: string; description: string; processes?: string[]; targets: Target[] }>;
}

export interface Settings {
  mode: Mode;
  active_profile: string;
  routing_mode: "split" | "full";
  protected_processes: string[];
  vps_ready: boolean;
  tunnel_name: string;
  server_endpoint: string;
  steered_prefixes: string[];
  engine: {
    switch_advantage_pct: number;
    jitter_critical_ms: number;
    loss_critical_pct: number;
    cooldown_s: number;
    min_samples: number;
    [k: string]: unknown;
  };
  probe: { cycle_interval_s: number; [k: string]: unknown };
  alerts: boolean;
  lag_watch: boolean;
  tray_ping: boolean;
  ignored_games: string[];
}

/** An installed game, or another app with a lag watch history (GET /api/games). */
export interface Game {
  name: string;
  launcher: string | null;
  exe: string | null;
  running: boolean;
  ignored: boolean;
  typical_ms: number | null;
  sessions: {
    id: string;
    started: string;
    seconds: number;
    headline: string;
    typical_ms: number | null;
    worst_ms: number | null;
    moments: number;
  }[];
}

/** Fault localisation (POST /api/diagnose). */
export interface SegmentStats {
  sent: number;
  received: number;
  failure_pct: number | null;
  p50: number | null;
  p95: number | null;
  jitter: number | null;
}

export interface Diagnosis {
  verdict: "local" | "isp" | "internet" | "unclear" | "none";
  /** Can a relay fix it? null = nothing to fix. */
  advice: { relay_helps: boolean | null; text: string };
  summary: string;
  wifi_signal_pct: number | null;
  method: string;
  segments: { key: "local" | "isp" | "internet"; name: string; stats: SegmentStats | null }[];
}

/** Bufferbloat check (POST /api/bufferbloat). */
export interface Bufferbloat {
  grade: "A" | "B" | "C" | "D" | "?";
  summary: string;
  idle: SegmentStats;
  loaded: SegmentStats;
  upload: SegmentStats;
  extra_p50_ms: number | null;
  extra_p95_ms: number | null;
  download_mbps: number;
  downloaded_mb: number;
  upload_mbps: number;
  uploaded_mb: number;
  method: string;
}

/** Lag watch (GET /api/watch, /api/sessions, /api/sessions/view). */
export type Cause = "busy" | "local" | "isp" | "beyond" | "past" | "unknown";

export interface Moment {
  start: number;
  end: number;
  extra_ms: number | null;
  lost: number;
  cause: Cause;
  mbps: number;
  channels?: [number, number];
  text: string;
}

export interface MarkVerdict {
  t: number;
  network: boolean | null;
  cause: Cause | null;
  text: string;
}

/** One second (live) or the worst of one slice (finished): n internet, r router, i ISP hop. */
export interface WatchPoint {
  t: number;
  n?: number | null;
  r?: number | null;
  i?: number | null;
  d?: number | null;
  u?: number | null;
  w?: number | null;
  lost?: number;
  cause?: Cause | null;
}

export interface LiveWatch {
  active: boolean;
  id: string;
  app: string;
  started: string;
  target: string;
  seconds: number;
  marks: number[];
  moments: Moment[];
  rows: WatchPoint[];
  typical_ms: number | null;
}

export interface SessionSummary {
  id: string;
  app: string;
  started: string;
  target: string;
  seconds: number;
  headline: string;
  advice: string | null;
  moments: Moment[];
  by_cause: Partial<Record<Cause, number>>;
  pattern: string | null;
  wifi_moves: string | null;
  marks: MarkVerdict[];
  wifi_min_pct: number | null;
  peak_down_mbps: number;
}

export interface Session extends SessionSummary {
  stats: Record<"router" | "isp" | "internet", SegmentStats>;
  timeline: WatchPoint[];
  method: string;
}

export interface Heat {
  cells: { day: string; hour: number; samples: number; bad_pct: number }[];
  spike_ms: number;
  min_days: number;
  hours: { hour: number; days: number; bad_pct: number }[];
  best: { hour: number; bad_pct: number } | null;
  worst: { hour: number; bad_pct: number } | null;
}

export interface ScoutResult {
  places: (SegmentStats & { provider: string; region: string; host: string })[];
  method: string;
}

export interface LinksResult {
  links: (SegmentStats & { name: string; in_use: boolean; gateway: string | null; path_confirmed: boolean | null })[];
  summary: string;
  method: string;
}

/** Every stop on the way to a server (POST /api/path). */
export interface RouteView {
  target: string;
  ip: string;
  stops: {
    hop: number;
    ip: string | null;
    name: string | null;
    place: "router" | "home" | "isp" | "public" | "silent" | "target";
    median_ms: number | null;
    delay_ms: number | null;
    added_ms: number | null;
    reached: boolean;
    stats: SegmentStats;
  }[];
  summary: string;
  method: string;
}

/** How many recorded lag moments each fix could have avoided: `sure` traced to it, `most` with the unclear ones
 *  (GET /api/fixes). */
export interface FixesResult {
  ready: boolean;
  sessions: number;
  seconds: number;
  moments: number;
  summary: string;
  fixes: { key: "traffic" | "home" | "isp" | "relay"; title: string; sure: number; most: number }[];
  relay: string | null;
  method: string;
}

/** UDP next to ping (POST /api/udp). */
export interface UdpResult {
  works: boolean;
  summary: string;
  servers: {
    name: string;
    port: number;
    udp: SegmentStats;
    ping: SegmentStats;
    against_ping: "better" | "worse" | "same" | null;
  }[];
  same_port: boolean | null;
  method: string;
}

/** "Ready to play" (POST /api/ready). */
export interface ReadyResult {
  ready: boolean;
  summary: string;
  checks: { key: string; title: string; ok: boolean; text: string }[];
  method: string;
}

/** One access point this PC hears: the MHz it covers, and what it says about its load. */
export interface WifiNetwork {
  name: string;
  band: "2.4 GHz" | "5 GHz" | "6 GHz";
  channel: number;
  low: number;
  high: number;
  dbm: number;
  devices: number | null;
  busy_pct: number | null;
  yours?: boolean;
}

/** Wi-Fi check (POST /api/wifi). */
export interface WifiResult {
  state: "ok" | "no_wifi" | "hidden";
  ok: boolean | null;
  summary: string;
  advice: string | null;
  link:
    | (WifiNetwork & {
        signal_pct: number;
        standard: string | null;
        width_mhz: number;
        down_mbps: number;
        up_mbps: number;
      })
    | null;
  router: SegmentStats | null;
  router_late: boolean;
  networks: WifiNetwork[];
  sharing: number;
  method: string;
}

/** "Test a change" (GET and POST /api/trials). */
export interface Trials {
  trials: {
    name: string;
    at: string;
    connection: string | null;
    wifi_signal_pct: number | null;
    router: SegmentStats | null;
    internet: SegmentStats;
    average: number;
    against_first: "better" | "worse" | "same" | null;
  }[];
  summary: string | null;
  method: string;
}

/** Session report (GET /api/report). */
export interface Report {
  first: string | null;
  last: string | null;
  cycles: number;
  spike_ms: number;
  targets: {
    target: string;
    label: string;
    path: Route;
    estimated: boolean;
    method: string;
    samples: number;
    failed: number;
    failure_pct: number | null;
    p50: number | null;
    p95: number | null;
    p99: number | null;
    spikes: number;
  }[];
  timeline: {
    slot: string;
    cycles: number;
    samples: number;
    failed: number;
    spikes: number;
    state: "steady" | "spiky" | "loss";
  }[];
  decisions: Record<string, number>;
  switches: unknown[];
  network_changes: unknown[];
  alerts: unknown[];
}
