import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import { appName, count, ms } from "../components/ui";
import type { LiveWatch, Status } from "../types";

const SHOWN_S = 60;
const H = 40;

/** The always-on-top window: the live round trip and the last minute, one dot per second. */
export function Mini() {
  const [status, setStatus] = useState<Status | null>(null);
  const [live, setLive] = useState<LiveWatch | null>(null);
  useEffect(() => {
    const load = () =>
      Promise.all([api<Status>("/api/status"), api<LiveWatch>("/api/watch")])
        .then(([s, w]) => {
          setStatus(s);
          setLive(w.active ? w : null);
        })
        .catch(() => {
          setStatus(null);
          setLive(null);
        });
    load();
    const t = window.setInterval(load, 1000);
    return () => window.clearInterval(t);
  }, []);

  const rows = live?.rows.filter((r) => r.n !== undefined && r.t > live.seconds - SHOWN_S) ?? [];
  const last = rows.at(-1);
  const now = live ? last?.n : status?.ping_ms;
  const lagging = (t: number) => live!.moments.some((m) => t >= m.start && t <= m.end);
  const top = Math.max(40, ...rows.map((r) => r.n ?? 0));
  const n = live?.moments.length ?? 0;
  const path = status?.current_route === "tunnel" ? "Through the relay" : "Direct";
  const watched = !live || live.app === "Manual watch" ? path : appName(live.app);
  const note = live ? `${watched}, ${n ? count(n, "lag moment") : "no lag"}` : `${path}, typical of the last check`;
  return (
    <div className="mini-window">
      <div className={last && live && lagging(last.t) ? "mini-ms bad" : "mini-ms"}>
        {now == null ? "—" : Math.round(now)}
        <small>ms</small>
      </div>
      <div className="mini-side">
        {status && !live ? (
          <button
            type="button"
            className="btn btn-quiet mini-start"
            onClick={() => api("/api/watch", { method: "POST", body: { action: "start" } }).catch(() => {})}
          >
            Start live ping
          </button>
        ) : (
          <svg
            viewBox={`0 0 ${SHOWN_S * 3} ${H}`}
            role="img"
            aria-label={live?.typical_ms != null ? `Last minute, typical ${ms(live.typical_ms)}` : "Not watching"}
          >
            {rows.map((r) => {
              const x = SHOWN_S * 3 - (live!.seconds - r.t) * 3 - 2;
              return r.n == null ? (
                <line key={r.t} className="bad" x1={x} x2={x} y1={0} y2={H} />
              ) : (
                <circle
                  key={r.t}
                  className={lagging(r.t) ? "bad" : ""}
                  cx={x}
                  cy={H - 3 - (r.n / top) * (H - 6)}
                  r={1.5}
                />
              );
            })}
          </svg>
        )}
        <div className="mini-note">{status ? note : "Service not responding"}</div>
      </div>
      <button
        type="button"
        className="mini-close"
        aria-label="Close the mini window"
        onClick={() => window.aro?.toggleMini()}
      >
        <X size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </div>
  );
}
