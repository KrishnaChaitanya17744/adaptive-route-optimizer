import "./style.css";
import { example, momentAt, PLACES } from "./example";
import { setPaused } from "./gl";
import { roads } from "./roads";
import { quietSea, story } from "./story";

const text = (id: string, value: string | number) => (document.getElementById(id)!.textContent = String(value));

// Every number on the page is counted from the example, not typed in.
const late = momentAt.filter(Boolean).length;
text("late", late.toLocaleString("en"));
text("late-share", `${((late / example.n.length) * 100).toFixed(0)}%`);
text("moments", example.session.moments.length);
for (const cause of PLACES) text(`count-${cause}`, example.session.by_cause[cause] ?? 0);

text("fix-summary", `${example.fixes.summary}.`);
text("fix-relay", `${example.fixes.relay}.`);
document.getElementById("fixes")!.replaceChildren(
  ...example.fixes.fixes.map((f) => {
    const li = document.createElement("li");
    const name = Object.assign(document.createElement("span"), { textContent: f.title });
    const bar = document.createElement("i");
    bar.style.width = `${(f.sure / example.fixes.moments) * 100}%`;
    const track = Object.assign(document.createElement("div"), { className: "track" });
    track.append(bar);
    const n = Object.assign(document.createElement("b"), { textContent: `${f.sure} of ${example.fixes.moments}` });
    if (f.key === "relay") li.className = "relay";
    li.append(name, track, n);
    return li;
  }),
);

// The hardware is the heaviest part, so the words and the rest of the page don't wait for it.
import("./journey")
  .then((m) => m.journey())
  .catch((e) => {
    console.warn("The 3D trip could not start", e);
    document.querySelector(".journey")!.classList.add("plain");
  });
story();
roads();
quietSea(document.querySelector<HTMLCanvasElement>(".download canvas")!);

const pause = document.getElementById("pause")!;
pause.addEventListener("click", () => {
  const off = pause.getAttribute("aria-pressed") !== "true";
  pause.setAttribute("aria-pressed", String(off));
  setPaused(off);
});

// L works from the page too, while the app is on screen.
const app = document.querySelector<HTMLIFrameElement>("#app iframe")!;
app.addEventListener("load", () => app.parentElement!.classList.add("ready"));
let visible = false;
new IntersectionObserver(([e]) => (visible = e.isIntersecting), { threshold: 0.4 }).observe(app);
addEventListener("keydown", (e) => {
  if (visible && e.key.toLowerCase() === "l" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey)
    app.contentWindow?.postMessage("felt lag", "*");
});

// It's a Windows app: on a phone, offer to pass the page on instead of a file that can't run there.
if (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) {
  const get = document.getElementById("get")!;
  const send = document.getElementById("send") as HTMLButtonElement;
  get.hidden = true;
  send.hidden = false;
  send.addEventListener("click", async () => {
    const url = location.href.split("#")[0];
    try {
      if (navigator.share) return await navigator.share({ title: document.title, url });
      await navigator.clipboard.writeText(url);
      text("get-note", "Link copied. Open it on your Windows PC.");
    } catch (e) {
      if ((e as Error).name !== "AbortError") text("get-note", `Open this address on your PC: ${url}`);
    }
  });
}
