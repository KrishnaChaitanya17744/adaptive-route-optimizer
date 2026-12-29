import { calm, onLag } from "./lag";
import { lagLetters } from "./letters";

// stop index (-1 = none was slow), what the app says, what to do
const VERDICTS: [number, string, string][] = [
  [1, "That one started in your Wi-Fi.", "Try a cable or move closer. A relay can't fix it."],
  [3, "That one started past your provider.", "A relay might get around it. Test one before you pay."],
  [-1, "Your connection was fine.", "Look at your FPS or the game's own server."],
  [0, "A download on your PC filled the line.", "Pause it while you play. Nothing to buy."],
  [2, "That one started at your provider.", "Send them the times. A relay still has to cross this part."],
];

export function hero() {
  const wave = lagLetters(document.querySelector(".hero h1")!);
  const verdict = document.getElementById("hero-verdict")!;
  const fix = document.getElementById("hero-fix")!;
  const stops = [...document.querySelectorAll("#hero-stops li")];
  let n = 0;
  let timer = 0;
  onLag("hero", () => {
    const [stop, title, text] = VERDICTS[n++ % VERDICTS.length];
    stops.forEach((s) => s.classList.remove("bad"));
    wave();
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      stops.forEach((s, i) => s.classList.toggle("bad", i === stop));
      verdict.textContent = title;
      fix.textContent = text;
    }, calm ? 0 : 650);
  });
  document.fonts.ready.then(() => setTimeout(wave, 500)); // the headline lags once on its own, as an invitation
  onLag("end", lagLetters(document.querySelector(".end h2")!));
}
