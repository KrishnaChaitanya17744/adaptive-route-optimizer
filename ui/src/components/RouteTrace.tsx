import { useEffect, useRef, useState } from "react";
import type { Cycle, ProbeResult, Route } from "../types";
import { PathGlyph } from "./PathGlyph";
import { ms } from "./ui";

// The screen's one rich element: every probe is a dot, every probe without a reply a red tick.
// Jitter shows as vertical scatter, so steadiness is visible before any number is read.
// Colour means "this path carries your traffic"; the standby path is drawn in neutral grey.

const SLOTS = 20; // cycles shown, newest at the right
const LANE_H = 104;
const AXIS_W = 52;
const PAD_Y = 12;

interface Pt {
  x: number;
  rtt: number | null;
  est: boolean;
}

function laneResults(c: Cycle, path: Route): ProbeResult[] {
  const roles = c.comparison_roles?.length ? c.comparison_roles : ["anchor"];
  return c.results.filter((r) => r.path === path && roles.includes(r.role) && r.samples);
}

function lanePoints(cycles: Cycle[], path: Route, width: number): Pt[] {
  const slot = width / SLOTS;
  const offset = SLOTS - cycles.length;
  return cycles.flatMap((c, i) => {
    const samples = laneResults(c, path).flatMap((r) => (r.samples ?? []).map((s) => ({ s, est: !!r.estimated })));
    return samples.map(({ s, est }, j) => ({
      x: (offset + i) * slot + slot * 0.12 + ((j + 0.5) / samples.length) * slot * 0.76,
      rtt: s,
      est,
    }));
  });
}

function summary(cycles: Cycle[], path: Route) {
  const rs = cycles.flatMap((c) => laneResults(c, path)).filter((r) => r.status === "ok");
  const samples = rs
    .flatMap((r) => r.samples ?? [])
    .filter((s): s is number => s != null)
    .sort((a, b) => a - b);
  if (!samples.length) return null;
  const k = (samples.length - 1) * 0.95;
  const p95 = samples[Math.floor(k)] + (samples[Math.ceil(k)] - samples[Math.floor(k)]) * (k - Math.floor(k));
  const jitter = rs.reduce((a, r) => a + (r.jitter ?? 0), 0) / rs.length;
  return { p95, jitter };
}

export function niceTicks(lo: number, hi: number) {
  const step = [1, 2, 5, 10, 20, 25, 50, 100].find((s) => (hi - lo) / s <= 3) ?? 200;
  const ticks: number[] = [];
  for (let v = Math.floor(lo / step) * step; v < hi; v += step) ticks.push(v);
  ticks.push(ticks.length ? ticks[ticks.length - 1] + step : Math.ceil(hi));
  return ticks;
}

function relayEmptyText(status: string) {
  if (status.includes("VPS not configured")) return "Not measured, no relay server is set up yet";
  if (status.startsWith("unavailable")) return `Not measured, ${status.replace("unavailable: ", "")}`;
  if (status.startsWith("degraded")) return "The relay isn't answering echo probes";
  return "Waiting for the first relay measurement";
}

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

export function RouteTrace(props: { cycles: Cycle[]; active: Route | null }) {
  const cycles = props.cycles.slice(-SLOTS);
  const [ref, width] = useWidth<HTMLDivElement>();
  const plotW = Math.max(0, width - AXIS_W);
  const lanes: { path: Route; name: string; pts: Pt[] }[] = [
    { path: "direct", name: "Direct", pts: lanePoints(cycles, "direct", plotW) },
    { path: "tunnel", name: "Relay", pts: lanePoints(cycles, "tunnel", plotW) },
  ];
  const values = lanes.flatMap((l) => l.pts.map((p) => p.rtt).filter((v): v is number => v != null));
  const ticks = values.length ? niceTicks(Math.min(...values), Math.max(...values)) : [];
  const lo = ticks[0] ?? 0;
  const hi = ticks[ticks.length - 1] ?? 1;
  const y = (v: number) => PAD_Y + (1 - (v - lo) / (hi - lo || 1)) * (LANE_H - PAD_Y * 2);
  const tunnelStatus = cycles[cycles.length - 1]?.tunnel_status ?? "";
  const first = cycles[0];
  const firstX = ((SLOTS - cycles.length) * plotW) / SLOTS;

  return (
    <figure className="trace" aria-label="Round-trip time of every probe on the direct and relay paths">
      {lanes.map((lane) => {
        const on = props.active === lane.path;
        const sum = summary(cycles, lane.path);
        return (
          <div key={lane.path} className={`lane ${on ? "is-active" : ""}`}>
            <div className="lane-label">
              <div className="lane-name">
                <PathGlyph active={on ? lane.path : null} />
                {lane.name}
              </div>
              <div className="lane-state">
                {on ? "Carrying your traffic" : lane.pts.length ? "Standby" : "Not measured"}
              </div>
              {sum && (
                <dl className="lane-figures">
                  <div>
                    <dt>p95</dt>
                    <dd>{ms(sum.p95)}</dd>
                  </div>
                  <div>
                    <dt>Jitter</dt>
                    <dd>{ms(sum.jitter)}</dd>
                  </div>
                </dl>
              )}
            </div>
            <div className="lane-plot" ref={lane.path === "direct" ? ref : undefined}>
              {width > 0 && (
                <svg width={width} height={LANE_H} role="img" aria-label={`${lane.name} path probes`}>
                  {lane.pts.length > 0 &&
                    ticks.map((t) => (
                      <g key={t}>
                        <line className="grid" x1={0} x2={plotW} y1={y(t)} y2={y(t)} />
                        <text className="axis" x={plotW + 12} y={y(t) + 4}>
                          {t}
                        </text>
                      </g>
                    ))}
                  {lane.pts.map((p, i) =>
                    p.rtt == null ? (
                      <line key={i} className="fail-tick" x1={p.x} x2={p.x} y1={LANE_H - 14} y2={LANE_H - 4} />
                    ) : (
                      <circle key={i} className={p.est ? "dot est" : "dot"} cx={p.x} cy={y(p.rtt)} r={2.5} />
                    ),
                  )}
                </svg>
              )}
              {lane.pts.length === 0 && (
                <p className="lane-empty">
                  {lane.path === "tunnel" ? relayEmptyText(tunnelStatus) : "Waiting for the first measurement"}
                </p>
              )}
            </div>
          </div>
        );
      })}
      <div className="trace-time">
        <div className="trace-time-axis" style={{ width: plotW }}>
          {first &&
            firstX < plotW - 96 && ( // else it runs into "now"
              <span style={{ left: firstX }}>
                {new Date(first.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </span>
            )}
          <span className="now">now</span>
        </div>
      </div>
      <figcaption>
        Each dot is one probe's round trip in ms. Red ticks are probes without a reply, hollow dots are relay estimates
        (relay leg plus relay-to-target leg). Figures cover the cycles shown.
      </figcaption>
    </figure>
  );
}
