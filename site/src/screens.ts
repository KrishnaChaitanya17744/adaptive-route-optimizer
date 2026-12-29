// Real screenshots. Changing screen slips the new one in as slices, the way everything here lags.
import { calm, onLag } from "./lag";

const SLICES = 14;

export function screens() {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>("[data-shot]")];
  const screen = document.getElementById("screen")!;
  let current = -1;

  function image(tab: HTMLElement) {
    const img = new Image();
    img.src = `./shots/${tab.dataset.shot}.webp`;
    img.alt = tab.dataset.alt!;
    img.decoding = "async";
    return img;
  }

  async function slipIn(img: HTMLImageElement) {
    const old = [...screen.children];
    await img.decode().catch(() => {});
    if (calm) return screen.replaceChildren(img);
    const slices = Array.from({ length: SLICES }, (_, i) => {
      const s = img.cloneNode() as HTMLImageElement;
      s.alt = "";
      s.style.clipPath = `inset(${(i / SLICES) * 100}% -2px ${100 - ((i + 1) / SLICES) * 100 - 0.1}% -2px)`;
      return s;
    });
    screen.replaceChildren(...old, ...slices);
    old.forEach((el) => el.animate({ opacity: [1, 0] }, { duration: 260, fill: "forwards" }));
    await Promise.all(slices.map((s, i) => {
      const side = i % 2 ? 1 : -1;
      const far = 5 + ((i * 7) % 5) * 4;
      return s.animate(
        [{ transform: `translateX(${side * far}%)`, opacity: 0 }, { transform: `translateX(${-side * far * 0.12}%)`, opacity: 1, offset: 0.6 }, { transform: "none", opacity: 1 }],
        { duration: 520, delay: ((i * 5) % SLICES) * 14, easing: "cubic-bezier(.2,.8,.2,1)", fill: "both" },
      ).finished;
    })).catch(() => {});
    if (slices[0].isConnected) screen.replaceChildren(img);
  }

  function select(i: number) {
    if (i === current) return;
    current = i;
    tabs.forEach((t, k) => {
      t.setAttribute("aria-selected", String(k === i));
      t.tabIndex = k === i ? 0 : -1;
    });
    screen.setAttribute("aria-labelledby", tabs[i].id);
    void slipIn(image(tabs[i]));
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(i));
    tab.addEventListener("keydown", (e) => {
      const to = { ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      const next = (to + tabs.length) % tabs.length;
      select(next);
      tabs[next].focus();
    });
  });
  onLag("app", () => void slipIn(image(tabs[current])));
  select(0);
}
