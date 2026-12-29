import { useCallback, useEffect, useRef, useState } from "react";
import { api, eventSource, type BackendState } from "./api";
import type { BackendEvent, Cycle, Decision, Status } from "./types";

const KEEP_CYCLES = 120;

export interface BackendData {
  status: Status | null;
  cycles: Cycle[];
  events: BackendEvent[];
  backend: BackendState;
  refresh: () => Promise<void>;
}

/** Live backend state: status polling + the event stream, with history seeded on start. */
export function useBackend(): BackendData {
  const [status, setStatus] = useState<Status | null>(null);
  const [cycles, setCycles] = useState<Cycle[]>([]);
  const [events, setEvents] = useState<BackendEvent[]>([]);
  const [backend, setBackend] = useState<BackendState>({ state: "starting" });
  const lastV = useRef(0);

  const ingest = useCallback((evs: BackendEvent[]) => {
    const fresh = evs.filter((e) => e.v > lastV.current);
    if (!fresh.length) return;
    lastV.current = fresh[fresh.length - 1].v;
    setEvents((prev) => [...prev, ...fresh].slice(-300));
    const newCycles = fresh.filter((e) => e.kind === "cycle").map((e) => e.data as Cycle);
    if (newCycles.length) setCycles((prev) => [...prev, ...newCycles].slice(-KEEP_CYCLES));
  }, []);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api<Status>("/api/status"));
      setBackend((b) => (b.state === "running" ? b : { state: "running" }));
    } catch {
      // Electron says why it isn't running, and when it's only starting; a plain browser has just this
      setBackend((b) => (window.aro && b.state !== "running" ? b : { ...b, state: "error" }));
    }
  }, []);

  useEffect(() => window.aro?.onBackendState((s) => setBackend(s)), []);

  useEffect(() => {
    let es: EventSource | null = null;
    let timer: number | undefined;
    let cancelled = false;

    const connect = async () => {
      try {
        ingest(await api<BackendEvent[]>("/api/history?limit=300"));
        await refresh();
        es = await eventSource();
        const onEvent = (msg: MessageEvent) => {
          if (typeof msg.data !== "string") return; // a dropped connection fires "error" with no data
          const ev = JSON.parse(msg.data) as BackendEvent;
          ingest([ev]);
          if (ev.kind !== "cycle") refresh();
        };
        for (const kind of [
          "cycle",
          "decision",
          "fallback",
          "manual",
          "alert",
          "network_change",
          "app",
          "session",
          "config",
          "problem",
        ])
          es.addEventListener(kind, onEvent);
        es.onerror = () => {
          es?.close();
          if (!cancelled) timer = window.setTimeout(connect, 3000);
        };
      } catch {
        if (!cancelled) timer = window.setTimeout(connect, 2000);
      }
    };
    connect();
    const poll = window.setInterval(refresh, 4000);
    return () => {
      cancelled = true;
      es?.close();
      window.clearTimeout(timer);
      window.clearInterval(poll);
    };
  }, [ingest, refresh]);

  return { status, cycles, events, backend, refresh };
}

export function decisionsFrom(events: BackendEvent[]): Decision[] {
  return events.filter((e) => e.kind === "decision").map((e) => e.data as Decision);
}
