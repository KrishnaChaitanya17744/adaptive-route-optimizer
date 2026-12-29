// Checks the built website in a real browser: does it work, on every size, on a slow line, for everyone?
//   npm run build && npm test
// Uses the Chrome on this computer; CHROME_PATH names another one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = await preview({ preview: { port: 4210, strictPort: false } });
const url = server.resolvedUrls.local[0];
const args = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const where = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" };
const browser = await chromium.launch({ args, ...where });
const axe = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8");

let failed = 0;
async function test(name, options, fn, expected = /$^/) {
  const page = await browser.newPage(options);
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => /could not start/.test(m.text()) && !expected.test(m.text()) && problems.push(m.text()));
  try {
    await fn(page);
    assert.deepEqual(problems, [], "errors in the page");
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}: ${e.message}`);
  } finally {
    await page.close();
  }
}
const desktop = { viewport: { width: 1280, height: 800 } };
const still = { ...desktop, reducedMotion: "reduce" };
const frame = (page) => page.frames().find((f) => f.url().endsWith("app.html"));

await test("the 3D trip moves, and the pause button stops it", desktop, async (page) => {
  await page.goto(url);
  await page.waitForSelector(".journey.ready");
  await page.waitForTimeout(3000);
  const shot = () => page.locator(".journey canvas").screenshot().then((b) => b.toString("base64"));
  assert.notEqual(await shot(), await shot(), "nothing moves");
  await page.click("#pause");
  await page.waitForTimeout(400);
  assert.equal(await shot(), await shot(), "it still moves");
});

await test("scrolling visits every stop, one at a time", still, async (page) => {
  await page.goto(url);
  await page.waitForSelector(".journey.ready");
  const way = await page.evaluate(() => document.querySelector(".journey").offsetHeight - innerHeight);
  const seen = [];
  for (const at of [0, 0.15, 0.33, 0.52, 0.71, 0.93]) {
    await page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), way * at);
    await page.waitForFunction(
      ([n]) => [...document.querySelectorAll(".panel")].map((p) => +p.classList.contains("on")).join("") === "000000".replace(/0/g, (_, i) => (i === n ? "1" : "0")),
      [seen.length],
    );
    seen.push(await page.locator(".panel.on :is(h1, h2)").textContent());
  }
  assert.equal(new Set(seen).size, 6);
});

await test("without 3D the words are all still there", still, async (page) => {
  await page.addInitScript(() => (HTMLCanvasElement.prototype.getContext = () => null));
  await page.goto(url);
  await page.waitForSelector(".journey.plain");
  for (const panel of await page.locator(".panel").all()) await panel.waitFor({ timeout: 5000 });
  assert.equal(await page.locator(".panel:visible").count(), 6);
}, /could not start/);

await test("the example adds up", still, async (page) => {
  await page.goto(url);
  const counts = await page.locator(".place .name span").allTextContents();
  const total = Number(await page.locator("#moments").textContent());
  assert.equal(counts.reduce((s, n) => s + Number(n), 0), total);
  assert.ok(total > 0);
});

await test("the app runs in the page: every screen opens, L answers", still, async (page) => {
  await page.goto(url);
  await page.locator(".window").scrollIntoViewIfNeeded();
  await page.waitForSelector(".window.ready");
  const app = frame(page);
  for (const name of ["Overview", "Checks", "Apps", "Activity", "Relay", "Settings", "Lag watch"]) {
    await app.locator(".rail button", { hasText: name }).click();
    await app.waitForFunction(() => document.querySelector("main").innerText.length > 200);
  }
  await app.locator(".live-ms").waitFor();
  await page.evaluate(() => document.activeElement.blur());
  await page.locator("#app h2").click();
  await page.evaluate(() => document.querySelector(".window").scrollIntoView({ block: "center" }));
  await page.waitForTimeout(300);
  await page.keyboard.press("l");
  await app.locator(".mark-verdict").waitFor();
});

await test("a relay only helps with lag past your provider", still, async (page) => {
  await page.goto(url);
  for (const [spot, helps] of [["home", false], ["isp", false], ["far", true]]) {
    await page.check(`input[value=${spot}]`, { force: true });
    await page.check("input[value=relay]", { force: true });
    assert.equal(/can fix/.test(await page.locator(".say").innerText()), helps, spot);
  }
});

// one after the other: several 3D pages at once are too much for a computer without a graphics card
for (const [width, height] of [[320, 640], [390, 844], [820, 1180], [1920, 1080], [844, 390]])
  await test(`fits ${width} x ${height}`, { viewport: { width, height }, reducedMotion: "reduce" }, async (page) => {
      for (const path of ["", "privacy.html"]) {
        await page.goto(url + path);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(wide <= width, `${path || "home"} is ${wide} px wide`);
      }
    });

await test("nobody is shut out (accessibility rules, WCAG A and AA)", still, async (page) => {
  for (const path of ["", "privacy.html", "404.html"]) {
    await page.goto(url + path);
    await page.evaluate(axe);
    const { violations } = await page.evaluate(() =>
      axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"], iframes: false }),
    );
    assert.deepEqual(violations.map((v) => `${path} ${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target)}`), []);
  }
});

await test("on a slow phone line the text is there within 3 seconds", still, async (page) => {
  const line = await page.context().newCDPSession(page);
  await line.send("Network.enable");
  // Chrome's own "Slow 4G" setting
  await line.send("Network.emulateNetworkConditions", { offline: false, latency: 562, downloadThroughput: 180e3, uploadThroughput: 84e3 });
  const start = Date.now();
  await page.goto(url, { waitUntil: "commit" });
  await page.locator("h1").waitFor();
  const took = Date.now() - start;
  console.log(`      headline after ${(took / 1000).toFixed(1)} s`);
  assert.ok(took < 3000, `${took} ms`);
});

await test("search engines and shared links get what they need", still, async (page) => {
  await page.goto(url);
  const data = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
  assert.equal(data["@type"], "SoftwareApplication");
  for (const path of ["robots.txt", "sitemap.xml", "og.jpg", "favicon.svg", "404.html", "privacy.html"])
    assert.equal((await page.request.get(url + path)).status(), 200, path);
  for (const href of await page.locator('a[href^="#"]').evaluateAll((all) => all.map((a) => a.getAttribute("href"))))
    assert.equal(await page.locator(href).count(), 1, `${href} leads nowhere`);
});

await browser.close();
await server.close();
console.log(failed ? "FAILED" : "PASSED");
process.exit(failed ? 1 : 0);
