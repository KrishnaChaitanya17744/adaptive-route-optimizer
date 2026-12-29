// Scrolling through the example match: landscape, map, rows.
import { example, momentAt } from "./example";
import { createField } from "./field";

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const ease = (a: number, b: number, v: number) => { const k = clamp((v - a) / (b - a)); return k * k * (3 - 2 * k); };
const NAMES: Record<string, string> = { busy: "This PC was using the line", local: "Wi-Fi or router", isp: "Your provider", beyond: "Past your provider" };

export function story() {
  const section = document.querySelector<HTMLElement>(".story")!;
  const canvas = section.querySelector("canvas")!;
  const strip = section.querySelector<HTMLElement>(".strip")!;
  const rows = [...section.querySelectorAll<HTMLElement>(".place:not(.whole) .plot")];
  const steps = [...section.querySelectorAll<HTMLElement>("[data-step]")];
  const tip = section.querySelector<HTMLElement>(".tip")!;
  let field: ReturnType<typeof createField> = null;
  try {
    field = createField(canvas);
  } catch (e) {
    console.warn("The 3D picture could not start", e);
  }
  if (!field) return section.classList.add("plain"); // the text and rows read fine without it

  let s = 0, shown = 0, rise = calm ? 1 : 0, on = false, frame = 0, last = 0;
  const aim: [number, number] = [0, 0], sway: [number, number] = [0, 0];
  const progress = () => clamp(-section.getBoundingClientRect().top / (section.offsetHeight - innerHeight));

  function draw() {
    const tilt = ease(0.06, 0.34, shown), sort = clamp((shown - 0.5) / 0.32);
    field!.draw({ tilt, sort, rise, sway });
    const step = shown < 0.1 ? 0 : shown > 0.24 && shown < 0.52 ? 1 : shown > 0.7 ? 2 : -1;
    steps.forEach((el, i) => el.classList.toggle("on", i === step));
  }
  function loop(now: number) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    shown += (s - shown) * (1 - Math.exp(-dt * 9));
    rise = Math.min(1, rise + dt / 2.4);
    for (const i of [0, 1]) sway[i] += (aim[i] - sway[i]) * (1 - Math.exp(-dt * 3));
    draw();
    if (on) frame = requestAnimationFrame(loop);
  }
  const measure = () => { field!.layout(strip, rows); s = progress(); if (calm) shown = s; draw(); };

  addEventListener("scroll", () => {
    s = progress();
    tip.hidden = true;
    if (calm) { shown = s; draw(); }
  }, { passive: true });
  new ResizeObserver(measure).observe(canvas);
  document.fonts.ready.then(measure);
  s = shown = progress();
  new IntersectionObserver(([e]) => {
    on = e.isIntersecting && !calm;
    cancelAnimationFrame(frame);
    if (on) { last = performance.now(); frame = requestAnimationFrame(loop); }
  }).observe(section);

  section.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    aim[0] = (e.clientX / innerWidth - 0.5) * 2;
    aim[1] = (e.clientY / innerHeight - 0.5) * 2;
    const free = shown < 0.5 && rise >= 1 && !(e.target as Element).closest("a, button, h1, h2, p");
    const box = canvas.getBoundingClientRect();
    const hit = free ? field!.pick(e.clientX - box.left, e.clientY - box.top) : null;
    tip.hidden = !hit;
    if (!hit) return;
    const m = momentAt[hit.t];
    const time = [3600, 60, 1].map((d) => String(Math.floor(hit.t / d) % 60).padStart(2, "0")).join(":").replace(/^0/, "");
    tip.classList.toggle("late", !!m);
    tip.replaceChildren(
      Object.assign(document.createElement("b"), { textContent: `${example.n[hit.t]} ms` }),
      Object.assign(document.createElement("span"), { textContent: `${time} into the match` }),
      Object.assign(document.createElement("span"), { textContent: m ? NAMES[m.cause] : "Steady" }),
    );
    const left = hit.x + 220 > innerWidth ? hit.x - 210 : hit.x + 14;
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(hit.y - 84)}px)`;
  });
  section.addEventListener("pointerleave", () => (tip.hidden = true));
}
