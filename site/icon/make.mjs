// Makes the app icon (ui/electron/icon.png and icon.ico) and the website's favicon.
//   npm run icon        (CHROME_PATH names a Chrome other than the installed one)
// Large sizes are the 3D render. From 32 px down it is drawn flat and bolder, or it would turn to mush.
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const at = (p) => new URL(p, import.meta.url);
const server = await createServer({ root: at("..").pathname, server: { port: 4310 }, logLevel: "error" });
await server.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }),
});
const page = await browser.newPage();
await page.goto(`${server.resolvedUrls.local[0]}icon/`);
await page.waitForFunction(() => document.title === "ready", null, { timeout: 60_000 });

const png = (size) =>
  page.evaluate((n) => {
    const c = Object.assign(document.createElement("canvas"), { width: n, height: n });
    const g = c.getContext("2d");
    const m = n <= 32 ? 0 : n * 0.03;
    // a squircle, softer than a rounded square
    const plate = new Path2D();
    for (let i = 0; i <= 720; i++) {
      const a = (i / 720) * Math.PI * 2, r = n / 2 - m;
      const p = (f) => Math.sign(f) * Math.abs(f) ** 0.42 * r + n / 2;
      plate.lineTo(p(Math.cos(a)), p(Math.sin(a)));
    }
    g.save();
    g.clip(plate);
    if (n > 32) {
      g.imageSmoothingQuality = "high";
      g.drawImage(document.getElementById("c"), 0, 0, n, n);
      const edge = g.createLinearGradient(0, 0, 0, n);
      edge.addColorStop(0, "rgb(255 255 255 / .42)");
      edge.addColorStop(0.3, "rgb(255 255 255 / .08)");
      edge.addColorStop(1, "rgb(255 255 255 / .1)");
      g.strokeStyle = edge;
      g.lineWidth = Math.max(1.5, n * 0.014);
      g.stroke(plate);
    } else {
      g.fillStyle = "#15171a";
      g.fillRect(0, 0, n, n);
      g.scale(n / 32, n / 32);
      g.strokeStyle = "#35dcc7";
      g.lineWidth = 4.4;
      g.lineCap = g.lineJoin = "round";
      g.stroke(new Path2D("M8.6 26 V9 Q8.6 6 11.6 6 H17 A6.2 6.2 0 0 1 17 18.4 H16 L23.6 26"));
      g.fillStyle = "#ffa62b";
      g.beginPath();
      g.arc(15.4, 12.2, 3, 0, 7);
      g.fill();
    }
    g.restore();
    return c.toDataURL().split(",")[1];
  }, size).then((s) => Buffer.from(s, "base64"));

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const pictures = [];
for (const s of sizes) pictures.push(await png(s));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  head[e] = head[e + 1] = s % 256; // 0 means 256
  head.writeUInt16LE(1, e + 4);
  head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pictures[i].length, e + 8);
  head.writeUInt32LE(offset, e + 12);
  offset += pictures[i].length;
});
writeFileSync(at("../../ui/electron/icon.ico"), Buffer.concat([head, ...pictures]));
writeFileSync(at("../../ui/electron/icon.png"), await png(512));
writeFileSync(at("../../ui/electron/tray.png"), pictures[0]);
writeFileSync(at("../../ui/electron/tray@2x.png"), pictures[3]);
writeFileSync(at("../../ui/src/icon.png"), await png(96));
writeFileSync(at("../public/icon.png"), await png(96));
await browser.close();
await server.close();
