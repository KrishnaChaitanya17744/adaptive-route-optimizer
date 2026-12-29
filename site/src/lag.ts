// "Press L" works everywhere: the key press goes to whichever section fills most of the screen.

export const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
export const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

type Handler = () => void;
const handlers = new Map<string, Handler>();

export function onLag(section: string, run: Handler) {
  handlers.set(section, run);
}

function sectionInView(): string | undefined {
  let best: string | undefined;
  let most = 0;
  for (const el of document.querySelectorAll<HTMLElement>("[data-lag]")) {
    const r = el.getBoundingClientRect();
    const seen = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    if (seen > most) {
      most = seen;
      best = el.dataset.lag;
    }
  }
  return best;
}

function press(section = sectionInView()) {
  for (const key of document.querySelectorAll(".key")) {
    key.classList.add("down");
    setTimeout(() => key.classList.remove("down"), 140);
  }
  if (section) handlers.get(section)?.();
}

export function listenForL() {
  addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() === "l" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) press();
  });
  for (const key of document.querySelectorAll<HTMLElement>("[data-press]")) {
    key.addEventListener("click", () => press(key.closest<HTMLElement>("[data-lag]")?.dataset.lag));
  }
  // The floating key takes over whenever no big key is on screen.
  const float = document.querySelector<HTMLElement>(".key.float")!;
  float.hidden = false;
  const seen = new Set<Element>();
  const watch = new IntersectionObserver((entries) => {
    for (const e of entries) e.isIntersecting ? seen.add(e.target) : seen.delete(e.target);
    float.classList.toggle("on", seen.size === 0);
  });
  // On a phone it would sit on top of the text, so it also stays out of the reading sections.
  const quiet = innerWidth <= 860 ? ", .app-body, .setup, .proof" : "";
  document.querySelectorAll(`.key:not(.float)${quiet}`).forEach((k) => watch.observe(k));
}
