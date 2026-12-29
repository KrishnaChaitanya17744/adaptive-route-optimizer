import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { SessionSummary } from "../types";
import { appName, timeAgo } from "./ui";

/** One line on Overview that leads to the lag watch: the running one, else the last result. */
export function LastWatch({ watching, open }: { watching: string | null; open: () => void }) {
  const [last, setLast] = useState<SessionSummary | null>(null);
  useEffect(() => {
    if (!watching)
      api<SessionSummary[]>("/api/sessions")
        .then((s) => setLast(s[0] ?? null))
        .catch(() => {});
  }, [watching]);
  return (
    <button type="button" className="last-watch" onClick={open}>
      <span className={watching ? "live-dot" : "live-dot idle"} aria-hidden="true" />
      <span className="last-watch-text">
        <strong>
          {watching
            ? watching === "Manual watch"
              ? "Watching your connection"
              : `Watching ${appName(watching)}`
            : last
              ? last.app === "Manual watch"
                ? "Last lag watch"
                : `Last lag watch, ${appName(last.app)}`
              : "Lag watch"}
        </strong>
        <span className="muted">
          {watching
            ? "Timing your router, ISP and the internet every second"
            : last
              ? last.headline
              : "Find out where the next lag spike starts"}
        </span>
      </span>
      {!watching && last && <span className="meta">{timeAgo(Date.parse(last.started) / 1000 + last.seconds)}</span>}
      <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" />
    </button>
  );
}
