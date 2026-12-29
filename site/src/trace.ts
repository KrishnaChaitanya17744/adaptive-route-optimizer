// The example match: a ping graph you can read moment by moment, with a row for each place lag can start.
import { calm, clamp, onLag } from "./lag";

const N = 240;
const ROWS = ["Your PC", "Wi-Fi and router", "Your provider", "Further out", "Unclear"];
const SAYS = [
  ["A download filled your line", "Pause it while you play."],
  ["It started in your Wi-Fi", "Try a cable. A relay can't fix this one."],
  ["It started at your provider", "A relay still has to cross this part."],
  ["It started past your provider", "A relay might get around it."],
  ["Unclear", "The router answered too late to judge, so the app doesn't guess."],
];
// first and last second, row, height in ms
const SPIKES: [number, number, number, number][] = [
  [27, 34, 0, 170], [58, 61, 1, 120], [92, 103, 1, 310], [126, 129, 4, 105],
  [146, 149, 2, 140], [168, 181, 3, 235], [212, 217, 1, 150],
];
const INK = "#0c2b29", MUTED = "#46625f", PALE = "#dfe8e6", LINE = "#b7c8c5", TEAL = "#0b7268", AMBER = "#f0a21a";

let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const ping = Array.from({ length: N }, (_, i) => {
  let ms = 29 + random() * 9;
  for (const [a, b, , peak] of SPIKES) {
    if (i < a || i > b) continue;
    const k = 0.15 + ((i - a) / (b - a)) * 0.85;
    ms += peak * Math.sin(Math.PI * k) * (0.62 + random() * 0.38);
  }
  return Math.round(ms);
});

export function trace() {
  const box = document.querySelector<HTMLElement>(".rec")!;
  const canvas = box.querySelector("canvas")!;
  const ctx = canvas.getContext("2d")!;
  const copy = document.createElement("canvas"); // the untouched graph, while its slices slip
  const range = document.getElementById("trace-range") as HTMLInputElement;
  const card = box.querySelector<HTMLElement>(".reading")!;
  const [ms, title, fix] = ["trace-ms", "trace-title", "trace-fix"].map((id) => document.getElementById(id)!);
  const flags = new Set<number>();
  let w = 0, h = 0, at = 98, shown = calm ? 1 : 0, slip = 0;

  const x = (i: number) => (i / (N - 1)) * w;
  const spikeAt = (i: number) => SPIKES.find(([a, b]) => i >= a && i <= b);

  function draw() {
    const small = w < 700;
    const pad = small ? 20 : clamp(innerWidth * 0.039, 20, 72);
    const row = small ? 36 : 46;
    const base = h - row * ROWS.length;
    const y = (v: number) => base - ((v - 20) / 330) * (base - (small ? 136 : 24));
    const top = small ? 122 : 0; // on a phone the reading has the strip above the graph
    const last = Math.floor(shown * (N - 1));
    const now = spikeAt(at);
    ctx.clearRect(0, 0, w, h);
    if (now) {
      ctx.fillStyle = "rgba(240,162,26,.16)";
      ctx.fillRect(x(now[0] - 1), top, x(now[1] + 1) - x(now[0] - 1), h - top);
    }
    const area = (from: number, to: number, fill: string) => {
      ctx.beginPath();
      ctx.moveTo(x(from), base);
      for (let i = from; i <= to; i++) ctx.lineTo(x(i), y(ping[i]));
      ctx.lineTo(x(to), base);
      ctx.fillStyle = fill;
      ctx.fill();
    };
    area(0, last, TEAL);
    for (const [a, b] of SPIKES) if (a <= last) area(a - 1, Math.min(b + 1, last), AMBER);

    // "Press L" slips the graph sideways in slices
    if (slip > 0) {
      const dpr = canvas.width / w;
      const strip = base / 14;
      copy.width = canvas.width;
      copy.height = canvas.height;
      copy.getContext("2d")!.drawImage(canvas, 0, 0);
      for (let s = 0; s < 14; s++) {
        const off = Math.sin(s * 12.9 + slip * 31) * 46 * slip;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, s * strip, w, strip);
        ctx.clip();
        ctx.fillStyle = PALE;
        ctx.fillRect(0, s * strip, w, strip);
        ctx.drawImage(copy, 0, s * strip * dpr, canvas.width, strip * dpr, off, s * strip, w, strip);
        ctx.restore();
      }
    }

    ctx.font = `500 ${small ? 13 : 16}px "Instrument Sans Variable", sans-serif`;
    ctx.textBaseline = "middle";
    ROWS.forEach((name, r) => {
      const y0 = base + r * row;
      ctx.fillStyle = LINE;
      ctx.fillRect(0, y0 + row - 1, w, 1);
      ctx.fillStyle = AMBER;
      for (const [a, b, where] of SPIKES) {
        if (where === r && a <= last) ctx.fillRect(x(a), y0 + 9, Math.max(7, x(b) - x(a)), row - 19);
      }
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = PALE;
      ctx.fillRect(pad - 6, y0 + 9, ctx.measureText(name).width + 12, row - 19);
      ctx.globalAlpha = 1;
      ctx.fillStyle = now?.[2] === r ? INK : MUTED;
      ctx.fillText(name, pad, y0 + row / 2);
    });

    ctx.fillStyle = INK;
    for (const i of flags) {
      ctx.fillRect(x(i) - 1, base - 34, 2, 34);
      ctx.beginPath();
      ctx.moveTo(x(i), base - 34);
      ctx.lineTo(x(i) + 17, base - 27);
      ctx.lineTo(x(i), base - 20);
      ctx.fill();
    }
    ctx.fillRect(x(at) - 1, top, 2, h - top);
    ctx.beginPath();
    ctx.arc(x(at), y(ping[at]), 7, 0, 7);
    ctx.fill();
  }

  function read(i: number) {
    at = clamp(i, 0, N - 1);
    range.value = String(at);
    ms.textContent = String(ping[at]);
    const spike = spikeAt(at);
    title.textContent = spike ? SAYS[spike[2]][0] : flags.has(at) ? "You marked this moment" : "Steady";
    fix.textContent = spike ? SAYS[spike[2]][1] : flags.has(at) ? "Your connection was fine. Look at your FPS or the game's server." : "Nothing slowed down here.";
    range.setAttribute("aria-valuetext", `${ping[at]} milliseconds. ${title.textContent}`);
    // beside the spike, never on top of it
    const px = spike ? x(spike[1] + 1) : x(at), start = spike ? x(spike[0] - 1) : px, cw = card.offsetWidth;
    const left = w < 700 ? 8 : px + cw + 24 < w ? px + 12 : start - cw - 12 > 0 ? start - cw - 12 : clamp(px - cw / 2, 12, w - cw - 12);
    card.style.transform = `translateX(${Math.round(left)}px)`;
    draw();
  }

  function resize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    w = box.clientWidth;
    h = box.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    read(at);
  }

  function animate(length: number, step: (k: number) => void) {
    const from = performance.now();
    const go = (now: number) => {
      const k = clamp((now - from) / length);
      step(k);
      draw();
      if (k < 1) requestAnimationFrame(go);
    };
    requestAnimationFrame(go);
  }

  range.addEventListener("input", () => read(+range.value));
  box.addEventListener("pointermove", (e) => read(Math.round(((e.clientX - box.getBoundingClientRect().left) / w) * (N - 1))));
  new ResizeObserver(resize).observe(box);
  document.fonts.ready.then(draw);
  onLag("trace", () => {
    flags.add(at);
    read(at);
    if (!calm) animate(420, (k) => (slip = k < 1 ? 1 - k : 0));
  });
  if (!calm) {
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      seen.disconnect();
      animate(1600, (k) => (shown = 1 - (1 - k) ** 3));
    }, { threshold: 0.35 });
    seen.observe(box);
  }
}
