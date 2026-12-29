// Scrolling through the example match: landscape, map, rows.
import { example, momentAt } from "./example";
import { createField } from "./field";
import { animate, moving } from "./gl";

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const ease = (a: number, b: number, v: number) => {
  const k = clamp((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};
const NAMES: Record<string, string> = {
  busy: "This PC was using the line",
  local: "Wi-Fi or router",
  isp: "Your provider",
  beyond: "Past your provider",
};

export function story() {
  const section = document.querySelector<HTMLElement>(".story")!;
  const canvas = section.querySelector("canvas")!;
  const strip = section.querySelector<HTMLElement>(".strip")!;
  const rows = [...section.querySelectorAll<HTMLElement>(".place:not(.whole) .plot")];
  const steps = [...section.querySelectorAll<HTMLElement>("[data-step]")];
  const tip = section.querySelector<HTMLElement>(".tip")!;
  let made: ReturnType<typeof createField> = null;
  try {
    made = createField(canvas);
  } catch (e) {
    console.warn("The 3D picture could not start", e);
  }
  if (!made) {
    section.classList.add("plain"); // the text and rows read fine without it
    return;
  }
  const field = made;

  let shown = 0, rise = 0, flow = 0, speed = 1, time = 0, reading = -1;
  const aim: [number, number] = [0, 0], sway: [number, number] = [0, 0];
  const progress = () => clamp(-section.getBoundingClientRect().top / (section.offsetHeight - innerHeight));

  function draw() {
    const tilt = ease(0.05, 0.34, shown), sort = clamp((shown - 0.5) / 0.32);
    field.draw({ tilt, sort, rise, flow, time, sway });
    const step = shown < 0.1 ? 0 : shown > 0.24 && shown < 0.52 ? 1 : shown > 0.7 ? 2 : -1;
    steps.forEach((el, i) => el.classList.toggle("on", i === step));
    if (reading >= 0) follow();
  }
  function still() {
    shown = progress();
    rise = 1;
    draw();
  }
  function frame(dt: number) {
    shown += (progress() - shown) * (1 - Math.exp(-dt * 9));
    rise = Math.min(1, rise + dt / 2.4);
    time += dt;
    // slows down while you read a second, and stops for the map
    speed += ((reading >= 0 ? 0.08 : 1) - speed) * (1 - Math.exp(-dt * 5));
    flow = (flow + dt * 0.9 * speed * (1 - ease(0.02, 0.16, shown))) % 60;
    for (const i of [0, 1]) sway[i] += (aim[i] - sway[i]) * (1 - Math.exp(-dt * 3));
    draw();
  }
  animate(section, frame, still);
  addEventListener("scroll", () => {
    read(-1);
    if (!moving()) still();
  }, { passive: true });

  const measure = () => {
    field.layout(strip, rows);
    if (!moving()) still();
    else draw();
  };
  new ResizeObserver(measure).observe(canvas);
  document.fonts.ready.then(measure);
  shown = progress();

  function read(t: number) {
    if (t === reading) return;
    reading = t;
    tip.hidden = t < 0;
    if (t < 0) return;
    const m = momentAt[t];
    const clock = [3600, 60, 1].map((d) => String(Math.floor(t / d) % 60).padStart(2, "0")).join(":").replace(/^0/, "");
    tip.classList.toggle("late", !!m);
    tip.replaceChildren(
      Object.assign(document.createElement("b"), { textContent: `${example.n[t]} ms` }),
      Object.assign(document.createElement("span"), { textContent: `${clock} into the match` }),
      Object.assign(document.createElement("span"), { textContent: m ? NAMES[m.cause] : "Steady" }),
    );
  }
  /** The label stays with its dot while the landscape moves. */
  function follow() {
    const { x, y, far } = field.where(reading);
    if (far < 4 || y > innerHeight || shown > 0.5) return read(-1);
    const left = Math.min(innerWidth - 204, Math.max(8, x + 220 > innerWidth ? x - 210 : x + 14));
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(Math.max(8, y - 84))}px)`;
  }

  const over = (e: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top] as const;
  };
  const onText = (e: Event) => !!(e.target as Element).closest("a, button, h1, h2, p");
  section.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    aim[0] = (e.clientX / innerWidth - 0.5) * 2;
    aim[1] = (e.clientY / innerHeight - 0.5) * 2;
    field.point(...over(e));
    read(shown < 0.5 && rise >= 1 && !onText(e) ? field.pick(...over(e)) : -1);
    if (!moving()) draw();
  });
  section.addEventListener("pointerleave", () => read(-1));
  section.addEventListener("click", (e) => {
    if (onText(e) || shown > 0.5) return;
    if (moving()) field.ping(...over(e));
    read(field.pick(...over(e)));
    if (!moving()) draw();
  });
}

/** Behind the download: the same two hours without the lag. */
export function quietSea(canvas: HTMLCanvasElement) {
  try {
    const field = createField(canvas, true);
    if (!field) return;
    let time = 0;
    const draw = () => field.draw({ tilt: 0, sort: 0, rise: 1, flow: (time * 0.6) % 60, time, sway: [0, 0] });
    new ResizeObserver(() => {
      field.layout();
      draw();
    }).observe(canvas);
    animate(canvas, (dt) => { time += dt; draw(); }, draw);
  } catch (e) {
    console.warn("The background could not start", e);
  }
}
