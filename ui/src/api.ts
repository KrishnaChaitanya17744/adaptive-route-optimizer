// Talks to the local Python backend. Connection details come from the Electron preload
// (window.aro) or, when the renderer is opened in a plain browser for development,
// from ?base=...&token=... in the URL.

export interface Connection {
  base: string;
  token: string;
}

export interface BackendState {
  state: "starting" | "running" | "stopped" | "error";
  elevated?: boolean;
  message?: string;
}

/** The mini window: open now, opens with games, and its shortcut (null when another app has the keys). */
export interface MiniState {
  open: boolean;
  auto: boolean;
  key: string | null;
}

declare global {
  interface Window {
    aro?: {
      connection(): Promise<Connection>;
      lagKey(): Promise<string | null>;
      restartElevated(): Promise<{ ok: boolean; message?: string }>;
      restartNormal(): Promise<{ ok: boolean }>;
      onBackendState(cb: (s: BackendState) => void): () => void;
      toggleMini(): Promise<void>;
      miniState(): Promise<MiniState>;
      setMiniAuto(on: boolean): Promise<MiniState>;
      onMiniState(cb: (s: MiniState) => void): () => void;
      hasWireGuard(): Promise<boolean>;
      installWireGuard(): Promise<{ ok: boolean; message?: string }>;
      setupRelay(ip: string, user: string): Promise<{ ok: boolean; message?: string }>;
      appIcon(exe: string): Promise<string | null>;
      openPath(which: "logs" | "docs" | "vpsGuide"): Promise<void>;
      getLoginItem(): Promise<boolean>;
      setLoginItem(enabled: boolean): Promise<boolean>;
    };
  }
}

let conn: Connection | null = null;

export async function connection(): Promise<Connection> {
  if (conn) return conn;
  if (window.aro) {
    conn = await window.aro.connection();
  } else {
    const q = new URLSearchParams(location.search);
    conn = { base: q.get("base") ?? "http://127.0.0.1:47110", token: q.get("token") ?? "" };
  }
  return conn;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const c = await connection();
  const res = await fetch(c.base + path, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export async function eventSource(): Promise<EventSource> {
  const c = await connection();
  return new EventSource(`${c.base}/api/events?token=${encodeURIComponent(c.token)}`);
}
