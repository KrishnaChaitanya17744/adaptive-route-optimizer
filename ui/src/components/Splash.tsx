import { useEffect, useState } from "react";

const MIN_MS = 1600; // one full beam pass, so the screen never just flickers
const MAX_WAIT_MS = 25_000; // first cycle lands ~15-20 s after start; past this, let Overview say so

/** Start-up screen: you, a relay and a server, joined by the two paths the app compares. A beam
 *  runs along both while the service starts; the direct path settles once real numbers arrive.
 *  Beam idea after Magic UI's Animated Beam, drawn in plain SVG. Every caption is a real state. */
export function Splash({
  started,
  measured,
  failed,
  onDone,
}: {
  started: boolean; // status answered
  measured: boolean; // at least one measurement cycle exists
  failed: boolean;
  onDone: () => void;
}) {
  const [born] = useState(() => performance.now());
  const [leaving, setLeaving] = useState(false);
  const ready = failed || measured;

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const age = performance.now() - born;
    let t: number;
    if (ready)
      t = window.setTimeout(() => setLeaving(true), reduce ? 0 : Math.max(600, MIN_MS - age)); // 600: let the settled line show
    else if (started) t = window.setTimeout(() => setLeaving(true), Math.max(0, MAX_WAIT_MS - age));
    else return;
    return () => window.clearTimeout(t);
  }, [ready, started, born]);

  useEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(onDone, 320);
    return () => window.clearTimeout(t);
  }, [leaving, onDone]);

  const caption = failed
    ? "The measurement service isn't answering"
    : measured
      ? "Connection measured"
      : started
        ? "Measuring your connection"
        : "Starting the measurement service";

  return (
    <div
      className={`splash${leaving ? " splash-out" : ""}${measured ? " splash-settled" : ""}`}
      role="status"
      aria-live="polite"
    >
      <svg className="splash-art" viewBox="0 0 320 132" aria-hidden="true">
        <path id="sp-direct" className="sp-path" d="M28 96 H292" />
        <path id="sp-relay" className="sp-path sp-relay" d="M28 96 C 84 96, 110 28, 160 28 S 236 96, 292 96" />
        <path className="sp-beam sp-beam-direct" d="M28 96 H292" pathLength={100} />
        <path className="sp-beam sp-beam-relay" d="M28 96 C 84 96, 110 28, 160 28 S 236 96, 292 96" pathLength={100} />
        <circle className="sp-node" cx="28" cy="96" r="7" />
        <circle className="sp-node sp-node-hollow" cx="160" cy="28" r="5" />
        <circle className="sp-node" cx="292" cy="96" r="7" />
        <text className="sp-label" x="28" y="122" textAnchor="middle">
          You
        </text>
        <text className="sp-label" x="160" y="12" textAnchor="middle">
          Relay
        </text>
        <text className="sp-label" x="292" y="122" textAnchor="middle">
          Server
        </text>
      </svg>
      <div className="splash-name">Route Optimizer</div>
      <div className="splash-caption">{caption}</div>
    </div>
  );
}
