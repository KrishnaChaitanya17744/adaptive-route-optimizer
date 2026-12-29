import type { Session } from "../types";
import { appName, ms, pct } from "./ui";

const W = 1200;
const H = 630;
const X = 64;
const COLOR = {
  bg: "#141415",
  line: "#2b2b2d",
  text: "#ededed",
  soft: "#a1a1a6",
  faint: "#85858b",
  accent: "#3ccfbd",
  bad: "#e5484d",
};

/** One session as a picture, to paste into a chat. Everything on it is in the session, and it says how it was
 *  measured. */
export async function sessionCard(s: Session, when: string, length: string): Promise<Blob> {
  const sans = '"Geist Variable", "Segoe UI", sans-serif',
    mono = '"Geist Mono Variable", Consolas, monospace';
  await Promise.all([document.fonts.load(`500 40px ${sans}`), document.fonts.load(`400 40px ${mono}`)]);
  const canvas = Object.assign(document.createElement("canvas"), { width: W, height: H });
  const c = canvas.getContext("2d")!;
  const write = (
    text: string,
    x: number,
    y: number,
    font: string,
    color: string,
    align: CanvasTextAlign = "left",
    max = W - 2 * X,
  ) => {
    c.font = font;
    c.fillStyle = color;
    c.textAlign = align;
    while (c.measureText(text).width > max && text.length > 2) text = text.replace(/.…?$/, "…");
    c.fillText(text, x, y);
  };
  c.fillStyle = COLOR.bg;
  c.fillRect(0, 0, W, H);
  write(appName(s.app), X, 100, `500 40px ${sans}`, COLOR.text, "left", 620);
  write(`${when}, ${length}`, W - X, 98, `400 22px ${sans}`, COLOR.soft, "right", 420);
  write(s.headline, X, 148, `400 26px ${sans}`, COLOR.soft);

  const top = 200,
    bottom = 420;
  const hi = Math.max(50, ...s.timeline.map((p) => p.n ?? 0));
  const from = s.timeline[0].t,
    span = s.seconds || 1;
  const px = (t: number) => X + Math.min(1, (t - from) / span) * (W - 2 * X);
  const py = (v: number) => bottom - (v / hi) * (bottom - top);
  c.fillStyle = COLOR.bad;
  c.globalAlpha = 0.28;
  for (const p of s.timeline) if (p.cause) c.fillRect(px(p.t) - 4, top, 8, bottom - top);
  c.globalAlpha = 1;
  c.strokeStyle = COLOR.line;
  c.lineWidth = 1;
  for (const v of [0, hi]) {
    c.beginPath();
    c.moveTo(X, py(v) + 0.5);
    c.lineTo(W - X, py(v) + 0.5);
    c.stroke();
  }
  write(`${Math.round(hi)} ms`, X, top - 10, `400 18px ${mono}`, COLOR.faint);
  c.strokeStyle = COLOR.accent;
  c.lineWidth = 3;
  c.lineJoin = "round";
  c.beginPath();
  let pen = false;
  for (const p of s.timeline) {
    if (p.n == null) {
      pen = false;
      continue;
    }
    if (pen) c.lineTo(px(p.t), py(p.n));
    else c.moveTo(px(p.t), py(p.n));
    pen = true;
  }
  c.stroke();

  const net = s.stats.internet;
  const figures: [string, string][] = [
    ["Typical ping", ms(net.p50)],
    ["Worst 5%", ms(net.p95)],
    ["No reply", pct(net.failure_pct)],
    ["Lag moments", String(s.moments.length)],
  ];
  figures.forEach(([label, value], i) => {
    const x = X + i * ((W - 2 * X) / 4);
    write(value, x, 496, `400 40px ${mono}`, COLOR.text, "left", 250);
    write(label, x, 526, `400 20px ${sans}`, COLOR.soft);
  });
  write(
    `Ping once a second to ${s.target}, not to the game server. Red is lag`,
    X,
    584,
    `400 18px ${sans}`,
    COLOR.faint,
    "left",
    800,
  );
  write("Adaptive Route Optimizer", W - X, 584, `500 18px ${sans}`, COLOR.soft, "right");
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("no picture"))), "image/png"));
}
