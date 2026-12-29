// The headline lags: a wave runs through it, and each letter it reaches stretches, lifts and turns amber.
import { calm } from "./lag";

const REST = 74;

export function lagLetters(heading: HTMLElement) {
  for (const line of heading.querySelectorAll<HTMLElement>("[data-letters]")) {
    const spans = [...line.dataset.letters!].map((ch) => {
      const s = document.createElement("span");
      s.className = "letter";
      s.textContent = ch;
      return s;
    });
    line.prepend(...spans);
  }
  const letters = [...heading.querySelectorAll<HTMLElement>(".letter")];
  let start = 0;
  let running = false;

  function frame(now: number) {
    const t = (now - start) / 1500;
    const at = t * (letters.length + 7) - 3.5;
    const reach = innerWidth < 860 ? 36 : 70; // narrow screens have less room to stretch into
    letters.forEach((el, i) => {
      const g = Math.exp(-(((i - at) / 1.7) ** 2));
      el.style.setProperty("--w", (REST + g * reach).toFixed(1));
      el.style.color = g > 0.35 ? "var(--amber)" : "";
      el.style.transform = g > 0.02 ? `translateY(${(-g * 0.1).toFixed(3)}em)` : "";
    });
    if (t < 1) return requestAnimationFrame(frame);
    running = false;
    letters.forEach((el) => el.removeAttribute("style"));
  }

  return () => {
    if (calm) return;
    start = performance.now();
    if (!running) {
      running = true;
      requestAnimationFrame(frame);
    }
  };
}
