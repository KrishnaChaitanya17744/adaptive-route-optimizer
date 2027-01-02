// End-to-end test of the real desktop app: real Electron, real Python backend, real measurements,
// on throwaway settings and data. Needs an internet connection. Four copies run side by side, about 45 s.
//
//   npm test                 (screenshots go to the folder named at the end)
//
// Run by node it starts Electron with this same file preloaded; inside Electron it drives the app.
const cp = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`gave up waiting for: ${what}`);
    await sleep(200);
  }
}

if (process.versions.electron) drive();
else run();

// --- outside: start the app, then check what it left behind --------------------------------------

async function run() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "aro-test-"));
  const root = path.join(__dirname, "..");

  // Some networks, GitHub's among them, block ping. The tests that need replies are skipped there, and say so.
  const ping = /TTL=/i.test(cp.spawnSync("ping", ["-n", "2", "1.1.1.1"], { encoding: "utf8" }).stdout ?? "");

  // Something else owns the usual port: the app has to cope.
  const squatter = net.createServer();
  await new Promise((done) => squatter.on("error", done).listen(47110, "127.0.0.1", done));

  const launch = (scenario) =>
    new Promise((resolve) => {
      const home = path.join(out, scenario);
      fs.mkdirSync(path.join(home, "config"), { recursive: true });
      fs.copyFileSync(path.join(root, "..", "config", "profiles.json"), path.join(home, "config", "profiles.json"));
      // TEST MOCK: two 15-minute lag watches of a made-up game, so the past-session screen has something to show
      const sessions = path.join(home, "logs", "sessions");
      fs.mkdirSync(sessions, { recursive: true });
      for (const [id, started, every] of [
        ["20260101_200000", "2026-01-01T20:00:00", 90],
        ["20260102_200000", "2026-01-02T20:00:00", 300],
      ]) {
        const rows = Array.from({ length: 900 }, (_, t) =>
          t && t % every === 0
            ? { t, n: 95, r: 80, i: 85, d: 0.2, u: 0.1, w: 58 }
            : { t, n: 20 + (t % 3), r: 3, i: 8, d: 0.2, u: 0.1, w: 60 },
        );
        fs.writeFileSync(
          path.join(sessions, `${id}.jsonl`),
          [{ id, app: "Test game", started, target: "test mock" }, ...rows].map((x) => JSON.stringify(x)).join("\n") +
            "\n",
        );
      }
      if (scenario === "screens") {
        // TEST MOCK: an hour with lag past the ISP, so there is enough to say what would fix it
        const rows = Array.from({ length: 3700 }, (_, t) =>
          t && t % 300 === 0
            ? { t, n: 95, r: 3, i: 8, d: 0.2, u: 0.1, w: 60 }
            : { t, n: 20 + (t % 3), r: 3, i: 8, d: 0.2, u: 0.1, w: 60 },
        );
        fs.writeFileSync(
          path.join(sessions, "20260103_200000.jsonl"),
          [{ id: "20260103_200000", app: "Test game", started: "2026-01-03T20:00:00", target: "test mock" }, ...rows]
            .map((x) => JSON.stringify(x))
            .join("\n") + "\n",
        );
      }
      const stats = (p50, p95) => ({ sent: 60, received: 60, failure_pct: 0, p50, p95, jitter: 2 });
      if (scenario === "screens") {
        const trial = (name, base, w) => ({
          name,
          at: "2026-01-02T20:00:00",
          connection: "Wi-Fi",
          wifi_signal_pct: w,
          router: stats(base / 6, base / 3),
          internet: stats(base, base * 1.5),
          parts: [base, base + 1, base + 2, base, base + 1],
        });
        fs.writeFileSync(
          path.join(home, "logs", "trials.json"),
          JSON.stringify([
            trial("Test mock: desk", 30, 52),
            trial("Test mock: by the router", 18, 96),
            trial("Test mock: sofa", 31, 60),
          ]),
        );
      }
      fs.writeFileSync(
        path.join(home, "config", "settings.json"),
        JSON.stringify({ alerts: false, probe: { cycle_interval_s: 5 } }),
      );
      const app = cp.spawn(require("electron"), ["-r", __filename, root], {
        env: { ...process.env, ARO_HOME: home, ARO_TEST: scenario, ARO_TEST_OUT: out, ARO_TEST_PING: ping ? "1" : "" },
        stdio: "inherit",
      });
      app.on("exit", resolve);
    });
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const pids = (scenario) => JSON.parse(fs.readFileSync(path.join(out, `${scenario}.pids`), "utf8"));

  let failed = 0;
  await Promise.all(
    ["screens", "actions", "checks", "crash"].map(async (scenario) => {
      const code = await launch(scenario);
      if (scenario !== "crash" && code !== 0) failed++;
      try {
        await until("the backend to stop with the app", () => !pids(scenario).some(alive), 10000);
        console.log(
          `ok    ${scenario === "crash" ? "a crashed app" : `closing the app (${scenario})`} leaves no backend behind`,
        );
      } catch (e) {
        failed++;
        console.log(`FAIL  ${scenario}: ${e.message}`);
      }
    }),
  );
  squatter.close();
  console.log(`${failed ? "FAILED" : "PASSED"}, screenshots in ${out}`);
  process.exit(failed ? 1 : 0);
}

// --- inside Electron -----------------------------------------------------------------------------

function drive() {
  const { app, BrowserWindow, nativeTheme } = require("electron");
  const out = process.env.ARO_TEST_OUT;
  const scenario = process.env.ARO_TEST;
  const home = path.join(process.env.ARO_HOME, "config");
  app.setPath("userData", path.join(out, `userdata-${scenario}`)); // never the real app's data or its single-instance lock
  app.on("browser-window-created", (_e, w) => w.webContents.setBackgroundThrottling(false));

  const backends = [];
  const spawn = cp.spawn;
  let setup = null; // the relay setup window is recorded, not opened
  cp.spawn = (...a) => {
    if (String(a[0]).includes("deploy_vps.ps1")) {
      setup = a[0];
      return { unref() {} };
    }
    const child = spawn(...a);
    backends.push(child);
    fs.writeFileSync(path.join(out, `${scenario}.pids`), JSON.stringify(backends.map((c) => c.pid)));
    return child;
  };

  let wireguard = false; // TEST MOCK: a PC without WireGuard. Its install is recorded, not run
  let wireguardScript = null;
  const existsSync = fs.existsSync;
  fs.existsSync = (p) => (/WireGuard[\\/]wireguard\.exe$/.test(String(p)) ? wireguard : existsSync(p));
  const execFile = cp.execFile;
  cp.execFile = (cmd, args, ...rest) => {
    if (!args?.some?.((a) => String(a).includes("installer_wireguard.ps1"))) return execFile(cmd, args, ...rest);
    wireguard = wireguardScript !== null; // the first try fails, the second works
    wireguardScript = args[args.length - 2];
    rest[rest.length - 1](null, wireguard ? "" : "failed: TEST MOCK no connection\r\n");
  };

  const settings = () => JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8"));
  let win;
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const text = () => js(`document.querySelector("main").innerText`);
  const shows = (what, ms) => until(`"${what}" on screen`, async () => (await text()).includes(what), ms);
  const press = (label, scope = "document") =>
    until(`a button "${label}"`, () =>
      js(`(() => {
      const b = [...${scope}.querySelectorAll("button, summary, [role=switch], [role=radio]")].find((x) =>
        !x.disabled && (x.closest("label") ?? x).innerText.trim().startsWith(${JSON.stringify(label)}));
      b?.click(); return !!b; })()`),
    );
  const shot = async (name) =>
    fs.writeFileSync(path.join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG());

  let failed = 0;
  const test = async (name, fn) => {
    try {
      await fn();
      console.log(`ok    ${name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${name}: ${e.message}`);
      await shot(`failed-${failed}`).catch(() => {});
    }
  };
  const pingTest = (name, fn) =>
    process.env.ARO_TEST_PING ? test(name, fn) : console.log(`skip  ${name} (this network blocks ping)`);
  const is = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };

  app.whenReady().then(async () => {
    win = await until("the window", () => BrowserWindow.getAllWindows()[0]);
    const problems = [];
    win.webContents.on("console-message", (e) => e.level === "error" && problems.push(e.message));
    await until("the page", () => js(`!!document.querySelector(".rail")`).catch(() => false));
    if (scenario === "crash") {
      await until(
        "the backend",
        async () => (await js(`document.querySelector(".rail-meta").innerText`)).includes("mode"),
        30000,
      );
      process.kill(process.pid, "SIGKILL"); // no goodbye, like a real crash
    }

    await test("starts on another port and shows real measurements", async () => {
      await until("the loading screen to leave", () => js(`!document.querySelector(".splash")`), 45000);
      await until(
        "a measured round trip",
        () => js(`/\\d+\\.\\d ms/.test(document.querySelector("table.targets")?.innerText ?? "")`),
        30000,
      );
    });
    await test("the first-run card shows once", async () => {
      await shows("Just play, this app watches along");
      await shot("overview-first-run");
      await press("Got it");
      await until("the card to go", async () => !(await text()).includes("Just play"));
    });

    if (scenario === "screens") {
      const views = ["Overview", "Lag watch", "Checks", "Apps", "Activity", "Relay", "Settings"];
      for (const [theme, w, h] of [
        ["dark", 1180, 820],
        ["light", 1180, 820],
        ["dark", 720, 560],
      ]) {
        nativeTheme.themeSource = theme;
        win.setContentSize(w, h);
        for (const view of views) {
          await test(`${view}, ${theme}, ${w} px`, async () => {
            await press(view, `document.querySelector(".rail")`);
            await sleep(700);
            const r = await js(`(() => {
            const m = document.querySelector("main"), t = m.innerText;
            const unnamed = [...m.querySelectorAll("button, input, select, summary")].filter((x) =>
              !(x.textContent.trim() || x.getAttribute("aria-label") || x.labels?.length || x.closest("label"))).length;
            const wide = [...m.querySelectorAll("*")].filter((x) => x.getBoundingClientRect().right > innerWidth + 1 && !x.closest(".table-wrap, svg")).map((x) => x.className || x.tagName);
            return { h1: !!m.querySelector("h1")?.innerText, junk: t.match(/undefined|NaN|\\[object/)?.[0], unnamed, wide: wide.slice(0, 3), over: document.documentElement.scrollWidth - innerWidth };
          })()`);
            await shot(`${view.toLowerCase().replace(" ", "-")}-${theme}-${w}`);
            is(r.h1, "no heading");
            is(!r.junk, `"${r.junk}" on screen`);
            is(!r.unnamed, `${r.unnamed} controls without a name`);
            is(r.over <= 0 && !r.wide.length, `runs off the side by ${r.over} px: ${r.wide}`);
          });
        }
      }
      await test("what would fix your lag, from the recorded sessions", async () => {
        nativeTheme.themeSource = "dark";
        win.setContentSize(1180, 820);
        for (const view of ["Relay", "Lag watch"]) {
          await press(view, `document.querySelector(".rail")`);
          const rows = await until(`the fixes on ${view}`, () =>
            js(`document.querySelectorAll(".fixes .places li").length`),
          );
          is(rows === 4 && /worth trying: 12 of 23[^]*cost less/.test(await text()), `wrong answer on ${view}`);
          await js(`document.querySelector(".fixes").scrollIntoView({ block: "center" })`);
          await sleep(300);
          await shot(`fixes-${view.toLowerCase().replace(" ", "-")}`);
        }
      });
    } else if (scenario === "checks") {
      await press("Checks", `document.querySelector(".rail")`);
      await test("ready to play gives one answer", async () => {
        await press("Check now");
        const n = await until("the answer", () => js(`document.querySelectorAll(".ready-list li").length`), 40000);
        is(n >= 1 && (await js(`document.querySelector(".ready-verdict").innerText.length`)) > 5, "no conclusion");
        await shot("checks-ready");
      });
      await test("the Wi-Fi check draws the air, or says why it can't", async () => {
        await press("Check my Wi-Fi");
        const seen = await until(
          "the result",
          () =>
            js(`(() => { const p = document.querySelector("[aria-labelledby=wifi-h]");
        if (!p.querySelector(".ready-verdict, .err")) return null;
        p.scrollIntoView({ block: "start" });
        return { mine: p.querySelectorAll(".air-mine").length, facts: p.querySelectorAll(".wifi-facts dd").length, text: p.innerText }; })()`),
          40000,
        );
        if (seen.mine) is(seen.facts === 6, "facts are missing");
        else
          is(/isn't on Wi-Fi|hiding|Windows gave|wasn't in the scan/.test(seen.text), `nothing useful: ${seen.text}`);
        await sleep(500);
        const over = await js(
          `[...document.querySelectorAll(".air path, .air text")].filter((x) => { const a = x.getBoundingClientRect(), b = x.closest("svg").getBoundingClientRect(); return a.right > b.right + 2 || a.left < b.left - 2; }).length`,
        );
        is(!over, `${over} shapes run out of the drawing`);
        await shot("checks-wifi");
        nativeTheme.themeSource = "light";
        win.setContentSize(720, 720);
        await sleep(700);
        is((await js("document.documentElement.scrollWidth - innerWidth")) <= 0, "too wide for a small window");
        await shot("checks-wifi-small");
        nativeTheme.themeSource = "dark";
        win.setContentSize(1180, 820);
      });
      await test("UDP next to ping", async () => {
        await press("Test UDP");
        const rows = await until("the table", () => js(`document.querySelectorAll(".udp tbody tr").length`), 30000);
        is(
          rows >= 2 && /UDP|online/.test(await js(`document.querySelector(".udp .links-verdict").innerText`)),
          "no conclusion",
        );
        await js(`document.querySelector(".udp").scrollIntoView({ block: "center" })`);
        await sleep(300);
        await shot("checks-udp");
      });
      await pingTest("every stop on the way", async () => {
        await press("Trace the route");
        const rows = await until("the stops", () => js(`document.querySelectorAll(".way-stop").length`), 30000);
        const t = await text();
        is(rows >= 2 && /are added on the way to stop \d|nothing to gain/.test(t), `${rows} stops, no conclusion`);
        await js(`document.querySelector(".way").scrollIntoView({ block: "center" })`);
        await sleep(300);
        await shot("checks-route");
      });
      await pingTest("test a change measures, compares and starts over", async () => {
        const name = (v) =>
          js(`(() => { const i = document.querySelector(".checks-page form input");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await name("Desk");
        await press("Measure for 20 seconds");
        await shows("Measuring Desk");
        await shows("Now change one thing", 40000);
        await press("Start over");
        await until("an empty list", async () => !(await text()).includes("Against Desk"));
      });
    } else {
      await test("the mini window switch opens and closes it", async () => {
        const minis = () => BrowserWindow.getAllWindows().filter((w) => w !== win && w.isVisible());
        const on = () => js(`document.querySelector(".mini-switch input").checked`);
        is(
          /^Ctrl \+ Alt \+ [A-Z]$/.test(await js(`document.querySelector(".mini-switch small")?.textContent ?? ""`)),
          "no shortcut was free",
        );
        await press("Mini window", `document.querySelector(".rail")`);
        await until("it to show", () => minis().length === 1);
        await until("it to be on top", () => minis()[0].isAlwaysOnTop());
        await until("the switch to be on", on);
        await sleep(1500);
        fs.writeFileSync(path.join(out, "mini-idle.png"), (await minis()[0].webContents.capturePage()).toPNG());
        const saved = () => JSON.parse(fs.readFileSync(path.join(app.getPath("userData"), "mini.json"), "utf8")).open;
        is(saved() === true, "it won't come back at the next start");
        await minis()[0].webContents.executeJavaScript(`document.querySelector(".mini-close").click()`);
        await until("the switch to follow", async () => !minis().length && !(await on()));
        is(saved() === false, "it would come back although it was closed");
      });
      await test("the mini window opens and closes with a game when asked to", async () => {
        const minis = () => BrowserWindow.getAllWindows().filter((w) => w !== win && w.isVisible());
        const protect = (names) =>
          js(`window.aro.connection().then((c) => fetch(c.base + "/api/settings", { method: "PUT",
        headers: { Authorization: "Bearer " + c.token, "Content-Type": "application/json" }, body: JSON.stringify({ protected_processes: ${JSON.stringify(names)} }) })).then((r) => r.ok)`);
        await press("Settings", `document.querySelector(".rail")`);
        await press("Open the mini window with a game");
        is(await protect(["explorer.exe"]), "settings not saved"); // always running, stands in for a game
        await until("it to open", () => minis().length === 1, 25000);
        await protect([]);
        await until("it to close again", () => !minis().length, 25000);
      });
      await pingTest("lag watch: start, mark, stop", async () => {
        await press("Lag watch", `document.querySelector(".rail")`);
        await press("Start watching now");
        await until("live numbers", () => js(`/\\d/.test(document.querySelector(".live-ms")?.innerText ?? "")`), 20000);
        await sleep(6000); // a few seconds to draw
        await shot("watch-live");
        await press("Mini window");
        const mini = await until("the mini window", () =>
          BrowserWindow.getAllWindows().find((w) => w !== win && w.isVisible()),
        );
        const seen = () =>
          mini.webContents.executeJavaScript(
            `({ n: document.querySelector(".mini-ms").innerText, dots: document.querySelectorAll("circle").length, over: document.documentElement.scrollWidth - innerWidth, high: document.documentElement.scrollHeight - innerHeight })`,
          );
        await until("its numbers", async () => {
          const s = await seen();
          return /\d/.test(s.n) && s.dots > 2;
        });
        fs.writeFileSync(path.join(out, "mini.png"), (await mini.webContents.capturePage()).toPNG());
        const s = await seen();
        is(s.over <= 0 && s.high <= 0, "the mini window doesn't fit its content");
        is(mini.isAlwaysOnTop() && !mini.isFocusable(), "it could get lost behind, or take the keyboard");
        await mini.webContents.executeJavaScript(`document.querySelector(".mini-close").click()`);
        await until("it to close", () => mini.isDestroyed());
        await press("Stop");
        await shows("Start watching now", 15000);
        const table = await until("the finished session", () =>
          js(`(() => { const t = document.querySelector(".watch-detail table.mini");
        return t && { display: getComputedStyle(t).display, height: t.offsetHeight }; })()`),
        );
        is(table.display === "table" && table.height < 300, `its results table is broken: ${JSON.stringify(table)}`);
        await shot("watch-session");
      });
      await test("a session can be copied as a picture", async () => {
        await press("Lag watch", `document.querySelector(".rail")`);
        await until("past sessions", () => js(`!!document.querySelector(".session-list button")`));
        // the clipboard is replaced, so running the test doesn't touch yours
        await js(`navigator.clipboard.write = async ([item]) => { const b = await item.getType("image/png");
        window.picture = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); }; true`);
        await js(`[...document.querySelectorAll(".session-list button")].at(-1).click()`); // the 15-minute mock with lag
        await until("that session", () => js(`document.querySelector("#detail-h")?.innerText === "Test game"`));
        await press("Copy picture");
        const url = await until("the picture", () => js("window.picture"));
        const png = Buffer.from(url.split(",")[1], "base64");
        fs.writeFileSync(path.join(out, "session-picture.png"), png);
        is(
          png.readUInt32BE(16) === 1200 && png.readUInt32BE(20) === 630 && png.length > 15000,
          "the picture is empty or the wrong size",
        );
        await shows("Copied");
      });
      await test("a PC without WireGuard can get it from the Relay page", async () => {
        await press("Relay", `document.querySelector(".rail")`);
        await press("Install WireGuard");
        await shows("WireGuard was not installed (TEST MOCK no connection)");
        is(existsSync(wireguardScript), "the script isn't where the app looks for it");
        await shot("relay-wireguard");
        await press("Install WireGuard");
        await until("the offer to leave", async () => !(await text()).includes("isn't on this PC"));
      });
      await test("relay setup: a bad address is refused, a good one starts the script", async () => {
        await press("Relay", `document.querySelector(".rail")`);
        const type = (v) =>
          js(`(() => { const i = document.querySelector(".relay-form input");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await until("the form", () => js(`!!document.querySelector(".relay-form")`));
        await type("1.2.3.4 & calc");
        await press("Set up the server");
        await shows("That isn't an IPv4 address");
        is(setup === null, "the script was started with a bad address");
        await type("198.51.100.7");
        await press("Set up the server");
        await shows("Follow the PowerShell window");
        is(/-VpsIp 198\.51\.100\.7 -User ubuntu$/.test(setup), `unexpected command: ${setup}`);
        is(fs.existsSync(setup.match(/-File "(.+?)"/)[1]), "the script isn't where the app looks for it");
        await js(`document.querySelector(".relay-form").scrollIntoView({ block: "center" })`);
        await sleep(400);
        await shot("relay-setup");
      });
      await test("settings are saved, and a bad value is refused", async () => {
        await press("Settings", `document.querySelector(".rail")`);
        const before = settings().tray_ping ?? true;
        await press("Show the live ping in the tray");
        await press("Save");
        await shows("Settings saved");
        is(settings().tray_ping === !before, "the switch did not reach settings.json");
        await js(`(() => { const i = document.querySelector("main input[type=number]");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "-5"); i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await press("Save");
        await shows("must be a positive number");
      });
      await test("a game can be left out of watching", async () => {
        await press("Apps", `document.querySelector(".rail")`);
        await until("the games list", () => js(`!!document.querySelector(".games, .empty")`));
        const name = await js(`document.querySelector(".game .row-title")?.innerText`);
        if (!name) return console.log("      (no games installed here, skipped)");
        await js(`document.querySelector(".game summary").click()`);
        await js(`document.querySelector(".game .switch").click()`);
        await until("the choice in settings.json", () => settings().ignored_games?.includes(name), 5000);
        await sleep(400);
        await shot("apps-open");
        await js(`document.querySelector(".game .switch").click()`);
        await until("it back in", () => !settings().ignored_games.length, 5000);
      });
      await test("the backend dies: the app says so and brings it back", async () => {
        await press("Overview", `document.querySelector(".rail")`);
        const address = () => js("window.aro.connection().then((c) => c.base)");
        const before = await address();
        backends.at(-1).kill();
        // and another program takes its port before it is back
        const thief = net.createServer();
        const take = () =>
          new Promise((done) =>
            thief
              .once("error", () => done(false))
              .listen({ port: Number(new URL(before).port), host: "127.0.0.1", exclusive: true }, () => done(true)),
          );
        await until("the old port", take, 2500);
        await shows("The measurement service stopped");
        await shot("service-stopped");
        await until("the service again", async () => !(await text()).includes("The measurement service"), 25000);
        is(backends.length === 2, `${backends.length} backends were started`);
        is((await address()) !== before, "it is still on the port that was taken");
        thief.close();
      });
      await test("a damaged settings file is kept aside, and the app starts", async () => {
        fs.writeFileSync(path.join(home, "settings.json"), '{"mode": "reco');
        backends.at(-1).kill();
        await shows("Your settings file was damaged", 25000);
        await shot("settings-damaged");
        is(
          fs.readdirSync(home).some((f) => f.includes("damaged")),
          "the damaged file is gone",
        );
      });
    }
    await test("nothing was logged as an error in the page", async () => {
      const own = problems.filter((p) => !/ERR_CONNECTION|Failed to load resource|net::/.test(p)); // the backend was killed on purpose
      is(!own.length, own.slice(0, 3).join(" | "));
    });
    if (failed) process.exitCode = 1;
    const exit = app.exit.bind(app);
    app.exit = () => exit(failed ? 1 : 0);
    app.quit();
  });
}
