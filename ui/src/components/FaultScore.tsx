import type { Cause, Moment, WatchPoint } from "../types";
import { niceTicks, useWidth } from "./RouteTrace";

// Read like a score: the ping on top, and below it one rail per place lag can start.
// A block on a rail is a lag moment that started there. A flag is where you pressed "I felt lag".

const RAILS: { causes: Cause[]; label: string }[] = [
  { causes: ["busy"], label: "This PC's traffic" },
  { causes: ["local"], label: "Wi-Fi and router" },
  { causes: ["isp"], label: "Your ISP" },
  { causes: ["beyond", "past"], label: "Further out" },
];
const PLOT_H = 148;
const PAD = 12;
const AXIS_W = 44;

export function FaultScore(props: {
  points: WatchPoint[];
  moments: Moment[];
  marks: number[];
  started: string;
  from: number;
  to: number;
}) {
  const { points, moments, marks, from, to } = props;
  const [ref, width] = useWidth<HTMLDivElement>();
  const w = Math.max(0, width - AXIS_W);
  const x = (t: number) => ((t - from) / (to - from || 1)) * w;
  const values = points.flatMap((p) => [p.n, p.r]).filter((v): v is number => v != null);
  const ticks = values.length ? niceTicks(0, Math.max(...values, 10)) : [0, 10];
  const hi = ticks[ticks.length - 1];
  const y = (v: number) => PAD + (1 - v / hi) * (PLOT_H - PAD * 2);
  const line = (key: "n" | "r") => {
    let pen = "M";
    return points
      .map((p) => {
        const v = p[key];
        if (v == null) {
          pen = "M";
          return "";
        }
        const s = `${pen}${x(p.t).toFixed(1)} ${y(v).toFixed(1)}`;
        pen = "L";
        return s;
      })
      .join("");
  };
  const clock = (t: number) =>
    new Date(Date.parse(props.started) + t * 1000).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      ...(to - from < 600 && { second: "2-digit" }),
    });
  const seen = moments.filter((m) => m.end >= from && m.start <= to);
  const rails = seen.some((m) => m.cause === "unknown")
    ? [...RAILS, { causes: ["unknown"] as Cause[], label: "Unclear" }]
    : RAILS;
  const flags = marks.filter((t) => t >= from && t <= to);

  return (
    <figure className="score" aria-label="Ping over time, and where each lag moment started">
      <div className="score-grid">
        <div className="score-label score-key">
          <span>
            <i className="key-net" />
            Internet
          </span>
          <span>
            <i className="key-router" />
            Your router
          </span>
        </div>
        <div ref={ref} className="score-plot">
          {width > 0 && (
            <svg width={width} height={PLOT_H} aria-hidden="true">
              {ticks.map((t) => (
                <g key={t}>
                  <line className="grid" x1={0} x2={w} y1={y(t)} y2={y(t)} />
                  <text className="axis" x={w + 12} y={y(t) + 4}>
                    {t}
                  </text>
                </g>
              ))}
              <path className="score-router" d={line("r")} />
              <path className="score-net" d={line("n")} />
              {points
                .filter((p) => p.lost || (p.lost === undefined && p.n === null))
                .map((p) => (
                  <line key={p.t} className="fail-tick" x1={x(p.t)} x2={x(p.t)} y1={PLOT_H - 14} y2={PLOT_H - 4} />
                ))}
              {flags.map((t) => (
                <line key={t} className="flag" x1={x(t)} x2={x(t)} y1={0} y2={PLOT_H} />
              ))}
            </svg>
          )}
        </div>
        {rails.map((rail) => {
          const hits = seen.filter((m) => rail.causes.includes(m.cause));
          return (
            <div key={rail.label} className={hits.length ? "score-rail hit" : "score-rail"}>
              <span className="score-label">{rail.label}</span>
              <span className="rail-line" style={{ width: w }}>
                {hits.map((m) => (
                  <span
                    key={m.start}
                    className="rail-block"
                    title={`${clock(m.start)}, ${m.text}`}
                    style={{
                      left: Math.max(0, Math.min(x(m.start) - 2, w - 4)),
                      width: Math.max(4, x(m.end) - x(m.start) + 4),
                    }}
                  />
                ))}
                {flags.map((t) => (
                  <span key={t} className="rail-flag" style={{ left: x(t) }} />
                ))}
              </span>
              <span className="rail-count">{hits.length || ""}</span>
            </div>
          );
        })}
        <div className="score-time" style={{ width: w }}>
          <span>{clock(from)}</span>
          <span>{clock(to)}</span>
        </div>
      </div>
    </figure>
  );
}
