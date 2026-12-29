import { useEffect, useState } from "react";
import { api } from "../api";
import type { Heat } from "../types";

const hh = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;
const level = (bad: number) => (bad < 1 ? 0 : bad < 3 ? 1 : bad < 6 ? 2 : bad < 12 ? 3 : 4);

/** Hour by day: when this line is bad. Every cell is a share of real probes from the logs. */
export function Heatmap() {
  const [heat, setHeat] = useState<Heat | null>(null);
  useEffect(() => {
    api<Heat>("/api/heatmap")
      .then(setHeat)
      .catch(() => setHeat(null));
  }, []);
  if (!heat?.cells.length) return null;
  const days = [...new Set(heat.cells.map((c) => c.day))].reverse();
  const at = new Map(heat.cells.map((c) => [`${c.day} ${c.hour}`, c]));
  const { best, worst } = heat;
  return (
    <section className="panel report" aria-labelledby="heat-h">
      <div className="panel-head">
        <h2 id="heat-h">When your line is bad</h2>
      </div>
      <p className="heat-lead">
        {best && worst && worst.bad_pct - best.bad_pct >= 1
          ? `Usually steadiest around ${hh(best.hour)} and worst around ${hh(worst.hour)}`
          : best
            ? "No hour stands out so far, your line behaves much the same all day"
            : `The best and worst hours show up here once the same hours have been measured on ${heat.min_days} days`}
      </p>
      <div className="heat" role="table" aria-label="Share of bad probes by hour and day">
        {days.map((day) => (
          <div className="heat-row" role="row" key={day}>
            <span className="heat-day" role="rowheader">
              {new Date(`${day}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}
            </span>
            {Array.from({ length: 24 }, (_, h) => {
              const c = at.get(`${day} ${h}`);
              const text = c ? `${hh(h)}, ${c.bad_pct}% of ${c.samples} probes were bad` : `${hh(h)}, not measured`;
              return (
                <span
                  key={h}
                  role="cell"
                  aria-label={text}
                  title={text}
                  className={c ? `heat-cell heat-${level(c.bad_pct)}` : "heat-cell"}
                />
              );
            })}
          </div>
        ))}
        <div className="heat-row heat-axis" aria-hidden="true">
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h}>{h % 6 === 0 ? String(h).padStart(2, "0") : ""}</span>
          ))}
        </div>
      </div>
      <p className="heat-key">
        Bad probes: under 1%
        {[0, 1, 2, 3, 4].map((l) => (
          <span key={l} className={`heat-cell heat-${l}`} aria-hidden="true" />
        ))}
        12% or more
      </p>
      <p className="footnote">
        A bad probe on the direct path got no reply or took more than {heat.spike_ms} ms longer than that target's
        median for the day. Empty hours weren't measured.
      </p>
    </section>
  );
}
