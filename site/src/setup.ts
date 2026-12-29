import { calm, onLag } from "./lag";

export function setup() {
  const pack = document.getElementById("pack")!;
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="wg"]')) {
    radio.addEventListener("change", () => (pack.dataset.wg = radio.value));
  }

  onLag("setup", () => {
    if (calm) return;
    pack.querySelectorAll<HTMLElement>(".iso i").forEach((slab, i) => {
      const side = i % 2 ? 1 : -1;
      slab.animate({ translate: ["0 0", `${side * 46}px ${-side * 46}px`, `${-side * 16}px ${side * 16}px`, "0 0"] }, { duration: 560, delay: i * 40, easing: "ease-out" });
    });
  });

  onLag("proof", () => {
    if (calm) return;
    document.querySelectorAll<HTMLElement>(".proof li").forEach((li, i) => {
      const far = (i % 2 ? 1 : -1) * (14 + ((i * 7) % 5) * 9);
      li.animate({ translate: ["0", `${far}px`, `${-far * 0.3}px`, "0"], color: ["", "var(--amber)", "var(--amber)", ""] }, { duration: 520, delay: ((i * 3) % 7) * 25 });
    });
  });

  // It's a Windows app: on a phone, offer to pass the page on instead of a file that can't run there.
  if (!/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) return;
  const get = document.getElementById("get")!;
  const send = document.getElementById("send") as HTMLButtonElement;
  const note = document.getElementById("get-note")!;
  get.hidden = true;
  send.hidden = false;
  note.textContent = "The app runs on Windows 10 or 11.";
  send.addEventListener("click", async () => {
    const url = location.href.split("#")[0];
    try {
      if (navigator.share) await navigator.share({ title: document.title, url });
      else {
        await navigator.clipboard.writeText(url);
        note.textContent = "Link copied. Open it on your Windows PC.";
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") note.textContent = `Open this address on your PC: ${url}`;
    }
  });
}
