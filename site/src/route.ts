// The scroll journey. Text, stops and scroll position live here; route3d.ts draws the scene and is loaded on its own.
import { calm, clamp, onLag } from "./lag";
import type { Scene3D } from "./route3d";

export function route() {
  const section = document.getElementById("route")!;
  const canvas = document.getElementById("route-canvas") as HTMLCanvasElement;
  const panels = [...section.querySelectorAll("article")];
  const nav = document.getElementById("route-nav")!;
  const last = panels.length - 1;
  let scene: Scene3D | undefined;
  let current = -1;

  const buttons = panels.map((panel, i) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = panel.querySelector("h2")!.textContent;
    b.addEventListener("click", () => {
      const room = section.offsetHeight - innerHeight;
      scrollTo({ top: section.offsetTop + (room * (i + 0.3)) / panels.length, behavior: calm ? "auto" : "smooth" });
    });
    li.append(b);
    nav.append(li);
    return b;
  });

  // Each stop gets an equal share of the scroll: the camera rests for most of it, then travels to the next.
  function progress() {
    const r = section.getBoundingClientRect();
    const s = clamp(-r.top / (r.height - innerHeight)) * panels.length;
    const stop = Math.min(last, Math.floor(s));
    const k = clamp((s - stop - 0.5) / 0.5);
    return Math.min(last, stop + k * k * (3 - 2 * k));
  }

  function update() {
    const p = progress();
    const stop = Math.round(p);
    if (stop !== current) {
      current = stop;
      panels.forEach((el, i) => el.classList.toggle("on", i === stop));
      buttons.forEach((b, i) => b.setAttribute("aria-current", String(i === stop)));
      scene?.arrive(stop);
    }
    scene?.goTo(p);
  }

  addEventListener("scroll", update, { passive: true });
  addEventListener("resize", update);
  update();
  onLag("route", () => scene?.arrive(current));

  // Load the 3D part only when the visitor gets near it.
  const near = new IntersectionObserver(async ([e]) => {
    if (!e.isIntersecting) return;
    near.disconnect();
    try {
      const { createScene } = await import("./route3d");
      scene = createScene(canvas);
      scene.goTo(progress(), true);
      scene.arrive(current);
      new IntersectionObserver(([v]) => scene!.run(v.isIntersecting)).observe(section);
    } catch {
      canvas.remove(); // no WebGL: the text still tells the whole story
    }
  }, { rootMargin: "100% 0px" });
  near.observe(section);
}
