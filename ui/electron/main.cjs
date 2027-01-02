// Electron main process: owns the window, the tray and the Python backend's lifecycle.
//
// The backend (python -m api, or the packaged aro-backend.exe) is started with a random token
// written to a file only this user can read. The renderer gets base URL + token over IPC.
// "Restart as administrator" relaunches the backend through UAC (PowerShell Start-Process -Verb RunAs);
// an elevated process can't be killed from here, so it is stopped with POST /api/shutdown.
// The backend also stops by itself when this process ends (--parent-pid), even after a crash.

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  screen,
  Notification,
  globalShortcut,
  ipcMain,
  shell,
  nativeImage,
  nativeTheme,
  session,
} = require("electron");
const { spawn, execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { trayNumber } = require("./trayNumber.cjs");

let port = 47110; // another free one is picked at start when this is taken
let base = `http://127.0.0.1:${port}`;
const DEV_URL = process.env.ARO_DEV_URL; // e.g. http://localhost:5173 while running `npm run dev`
const LOGIN_ARGS = ["--hidden"]; // started by Windows at sign-in: go straight to the tray
const START_HIDDEN = process.argv.includes("--hidden");
const LAG_KEY = "Control+Alt+L";
const MINI_KEYS = ["K", "J", "O", "P", "H"]; // Ctrl+Alt+ the first one no other app owns: opens or closes the mini window
const REPO = path.resolve(__dirname, "..", "..");

let win = null;
let tray = null;
let mini = null;
let child = null;
let quitting = false;
let elevated = false;
let failures = []; // when the backend stopped on its own, to give up instead of restarting forever
const token = crypto.randomBytes(24).toString("base64url");
let tokenFile = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
}

function backendCommand() {
  if (app.isPackaged) {
    const exe = path.join(process.resourcesPath, "backend", "aro-backend.exe");
    return { file: exe, args: [], cwd: path.dirname(exe) };
  }
  return { file: path.join(REPO, "venv", "Scripts", "python.exe"), args: ["-m", "api"], cwd: REPO };
}

function dataHome() {
  // Packaged builds keep config and logs in %APPDATA%; dev uses the repo folders.
  if (!app.isPackaged) return null;
  const home = path.join(app.getPath("userData"), "data");
  fs.mkdirSync(path.join(home, "config"), { recursive: true });
  const profiles = path.join(home, "config", "profiles.json");
  if (!fs.existsSync(profiles)) {
    fs.copyFileSync(path.join(process.resourcesPath, "default-config", "profiles.json"), profiles);
  }
  return home;
}

function writeTokenFile() {
  // A fresh per-user temp folder, not %APPDATA%: Microsoft Store Python can't see files Electron writes there
  // (its AppData is virtualised), and the dev backend runs on that Python.
  if (!tokenFile)
    tokenFile = path.join(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "aro-")), "backend.token");
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  return tokenFile;
}

function backendArgs() {
  const args = ["--port", String(port), "--token-file", writeTokenFile(), "--parent-pid", String(process.pid)];
  if (app.isPackaged)
    args.push("--default-profiles", path.join(process.resourcesPath, "default-config", "profiles.json"));
  return args;
}

/** Keep the usual port when it's free, else take any free one: something else may own it. */
async function pickPort() {
  const tryPort = (p) =>
    new Promise((resolve) => {
      const s = net.createServer().once("error", () => resolve(0));
      s.listen({ port: p, host: "127.0.0.1", exclusive: true }, () => {
        const got = s.address().port;
        s.close(() => resolve(got));
      });
    });
  port = (await tryPort(port)) || (await tryPort(0));
  base = `http://127.0.0.1:${port}`;
}

let lastState = null;
function sendState(state, message) {
  lastState = { state, elevated, message };
  win?.webContents.send("backend-state", lastState);
}

async function health() {
  try {
    const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function waitForHealth(ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const h = await health();
    if (h) return h;
    await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}

async function shutdownBackend() {
  const running = child;
  child = null; // tells its exit handler that this is on purpose
  try {
    await fetch(`${base}/api/shutdown`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    /* already gone */
  }
  // it saves the running lag watch before it ends, so give it a moment
  for (let i = 0; i < 24 && (running ? running.exitCode === null : await health()); i++)
    await new Promise((r) => setTimeout(r, 250));
  if (running?.exitCode === null) running.kill();
}

async function startBackend() {
  await pickPort(); // again on every start: another program may have taken the port meanwhile
  if (quitting) return;
  const { file, args, cwd } = backendCommand();
  const env = { ...process.env, PYTHONUNBUFFERED: "1" };
  const home = dataHome();
  if (home) env.ARO_HOME = home;
  sendState("starting");
  const started = spawn(file, [...args, ...backendArgs()], { cwd, env, windowsHide: true });
  child = started;
  started.stdout.resume(); // nobody reads it; a full pipe would block the backend
  started.stderr.on("data", (d) => console.error(`[backend] ${d}`));
  started.on("error", (e) => {
    // the file is missing or blocked: security software sometimes removes it
    child = null;
    sendState(
      "error",
      `The measurement service couldn't be started (${e.code ?? e.message}). Your security software may have blocked it. Reinstalling the app puts it back.`,
    );
  });
  started.on("exit", (code) => {
    if (child !== started) return; // stopped on purpose
    child = null;
    if (quitting) return;
    const now = Date.now();
    failures = [...failures.filter((t) => now - t < 120_000), now];
    if (failures.length >= 5) {
      sendState(
        "error",
        "The measurement service keeps stopping. The reason is in backend.log, in the logs folder (Settings, Open logs folder).",
      );
      return;
    }
    sendState(
      "error",
      `The measurement service stopped${code == null ? "" : ` (exit code ${code})`}. It restarts by itself.`,
    );
    setTimeout(startBackend, 3000);
  });
  const h = await waitForHealth();
  if (child !== started) return; // it failed meanwhile, which has been reported
  elevated = !!h?.elevated;
  sendState(h ? "running" : "error", h ? undefined : "The measurement service didn't start.");
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

async function restartElevated() {
  const { file, args, cwd } = backendCommand();
  const home = dataHome();
  const fullArgs = [...args, ...backendArgs()];
  const envPrefix = home ? `$env:ARO_HOME=${psQuote(home)}; ` : "";
  // The elevated process gets its own console-less PowerShell, which sets ARO_HOME and starts the backend.
  const inner = `${envPrefix}Set-Location ${psQuote(cwd)}; & ${psQuote(file)} ${fullArgs.map(psQuote).join(" ")}`;
  const outer = `Start-Process powershell -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile','-Command',${psQuote(inner)}`;
  await shutdownBackend();
  elevated = true;
  sendState("starting");
  return new Promise((resolve) => {
    execFile("powershell", ["-NoProfile", "-Command", outer], async (err) => {
      if (err) {
        elevated = false;
        await startBackend();
        resolve({
          ok: false,
          message: "Restart as administrator was cancelled. Running without administrator rights.",
        });
        return;
      }
      const h = await waitForHealth(30000);
      elevated = !!h?.elevated;
      if (!h) {
        elevated = false;
        await startBackend();
        resolve({
          ok: false,
          message: "The administrator backend didn't start. Running without administrator rights.",
        });
        return;
      }
      sendState("running");
      resolve({ ok: true });
    });
  });
}

function trayIcon() {
  return nativeImage.createFromPath(path.join(__dirname, "tray.png")); // tray@2x.png is found by itself
}

async function call(route, body, timeout = 4000) {
  const r = await fetch(base + route, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** The live ping as the tray icon and tooltip. Falls back to the app icon when there is no number. */
let trayShows = null;
async function updateTray() {
  let s = null;
  let numberOn = false;
  try {
    [s, { tray_ping: numberOn }] = await Promise.all([call("/api/status"), call("/api/settings")]);
  } catch {
    /* backend is starting or restarting */
  }
  if (s) miniFollowsGame(!!s.watching && s.watching !== "Manual watch");
  const ms = s?.ping_ms ?? null;
  const via = s?.current_route === "tunnel" ? "through the relay" : "direct";
  tray.setToolTip(
    ms == null ? "Adaptive Route Optimizer" : `${ms} ms typical, ${via}${s.watching ? `\nWatching ${s.watching}` : ""}`,
  );
  const dark = nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ?? nativeTheme.shouldUseDarkColors;
  const shows = ms == null || !numberOn ? "icon" : `${Math.round(ms)} ${s.degraded} ${dark}`;
  if (shows === trayShows) return;
  trayShows = shows;
  if (shows === "icon") return tray.setImage(trayIcon());
  const colour = s.degraded ? (dark ? [255, 120, 110] : [196, 43, 28]) : dark ? [255, 255, 255] : [23, 23, 23];
  const { bitmap, size } = trayNumber(ms, colour);
  tray.setImage(nativeImage.createFromBitmap(bitmap, { width: size, height: size, scaleFactor: 2 }));
}

/** "I felt lag": works while a game has the keyboard. The beep confirms the press without leaving the game. */
async function markLag() {
  shell.beep();
  let body;
  try {
    const { verdict } = await call("/api/watch", { action: "mark" });
    body = verdict?.text ?? "Watching your connection from now on. Press it again when you feel lag.";
  } catch {
    body = "The measurement service isn't running yet.";
  }
  new Notification({ title: "I felt lag", body, silent: true }).show();
}

/** The "Ready to play" check from the tray: no window, just the answer. */
let checkingReady = false;
async function checkReady() {
  if (checkingReady) return;
  checkingReady = true;
  let note;
  try {
    const r = await call("/api/ready", {}, 60000); // it waits its turn behind another check
    const facts = r.checks
      .filter((c) => (r.ready ? ["router", "internet"].includes(c.key) : !c.ok))
      .map((c) => `${c.title}: ${c.text}`);
    note = {
      title: r.ready ? "Good to go" : "Not ready yet",
      body: [...(r.ready ? [] : [r.summary]), ...facts].join("\n"),
    };
  } catch {
    note = { title: "Ready to play", body: "The measurement service isn't answering. Open the app to see why." };
  }
  checkingReady = false;
  new Notification({ ...note, silent: true }).show();
}

function showWindow() {
  if (!win) createWindow();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 720,
    minHeight: 560,
    title: "Adaptive Route Optimizer",
    show: !START_HIDDEN,
    backgroundColor: "#0f0f10", // the splash is dark in both themes; no flash before it paints
    autoHideMenuBar: true,
    icon: path.join(__dirname, "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  if (DEV_URL) win.loadURL(DEV_URL);
  else win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  win.on("close", (e) => {
    if (!quitting) {
      e.preventDefault(); // keep measuring in the tray
      win.hide();
    }
  });
}

/** A small window that stays above other windows, for the live ping while you play. It is an ordinary window:
 *  nothing is drawn into the game, so a game in exclusive full screen covers it. */
const miniFile = () => path.join(app.getPath("userData"), "mini.json");

function miniSaved() {
  try {
    return JSON.parse(fs.readFileSync(miniFile(), "utf8")) ?? {};
  } catch {
    return {}; // never opened
  }
}

function saveMini(change) {
  try {
    fs.writeFileSync(miniFile(), JSON.stringify({ ...miniSaved(), ...change }));
  } catch {
    /* only the place and the open state are lost */
  }
}

let miniKey = null; // null when other apps own them all
const miniState = () => ({ open: !!mini, auto: !!miniSaved().auto, key: miniKey });

function miniChanged() {
  setTrayMenu();
  if (win && !win.isDestroyed()) win.webContents.send("mini-state", miniState());
}

function miniPlace() {
  const size = { width: 304, height: 80 };
  const { x, y } = miniSaved();
  if (Number.isInteger(x) && Number.isInteger(y)) {
    const a = screen.getDisplayMatching({ x, y, ...size }).workArea; // that screen may be unplugged now
    if (x >= a.x && y >= a.y && x + size.width <= a.x + a.width && y + size.height <= a.y + a.height)
      return { x, y, ...size };
  }
  const a = screen.getPrimaryDisplay().workArea;
  return { x: a.x + a.width - size.width - 16, y: a.y + 16, ...size };
}

/** Open above everything, or closed. It comes back at the next start if it was open. */
function toggleMini() {
  miniByGame = false; // from here on it is the person's choice
  saveMini({ open: !mini });
  if (mini) mini.close();
  else openMini();
}

/** Optional: opens it with a game and closes it afterwards, unless it was already open or has been closed by hand. */
let miniByGame = false;
let inGame = false;
function miniFollowsGame(playing) {
  if (playing === inGame) return;
  inGame = playing;
  if (playing && !mini && miniSaved().auto) {
    openMini();
    miniByGame = true;
  } else if (!playing && mini && miniByGame) {
    miniByGame = false;
    mini.close();
  }
}

function openMini() {
  mini = new BrowserWindow({
    ...miniPlace(),
    title: "Live ping",
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false, // a click on it must not take the keyboard from the game
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#19191b" : "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  mini.setAlwaysOnTop(true, "screen-saver");
  mini.webContents.on("will-navigate", (e) => e.preventDefault());
  mini.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  // the first paint can come very late on a busy PC (a game is running), so a loaded page is enough to show it
  const show = () => {
    if (!mini || mini.isVisible()) return;
    mini.showInactive();
    mini.setAlwaysOnTop(true, "screen-saver");
  };
  mini.once("ready-to-show", show);
  mini.webContents.once("did-finish-load", show);
  mini.on("moved", () => {
    const { x, y } = mini.getBounds();
    saveMini({ x, y });
  });
  mini.on("closed", () => {
    mini = null;
    miniChanged();
  });
  if (DEV_URL) mini.loadURL(`${DEV_URL}#mini`);
  else mini.loadFile(path.join(__dirname, "..", "dist", "index.html"), { hash: "mini" });
  miniChanged();
}

function setTrayMenu() {
  if (quitting) return;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open", click: showWindow },
      { label: "Ready to play?", sublabel: "Takes eight seconds", click: checkReady },
      { label: "Mini window on top", sublabel: miniKey ?? "", type: "checkbox", checked: !!mini, click: toggleMini },
      { label: "I felt lag", sublabel: "Ctrl + Alt + L", click: markLag },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]),
  );
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("Adaptive Route Optimizer");
  setTrayMenu();
  tray.on("click", showWindow);
}

ipcMain.handle("connection", () => ({ base, token }));
ipcMain.handle("backend-state", () => lastState);
ipcMain.handle("lag-key", () => (globalShortcut.isRegistered(LAG_KEY) ? "Ctrl + Alt + L" : null));
ipcMain.handle("restart-elevated", () => restartElevated());
ipcMain.handle("restart-normal", async () => {
  await shutdownBackend();
  elevated = false;
  await startBackend();
  return { ok: true };
});
const hasWireGuard = () =>
  fs.existsSync(path.join(process.env.ProgramW6432 ?? "C:\\Program Files", "WireGuard", "wireguard.exe"));
ipcMain.handle("has-wireguard", hasWireGuard);
// The same script Setup runs: it skips an installed WireGuard, and checks the signature of a downloaded one.
ipcMain.handle("install-wireguard", async () => {
  const dir = app.isPackaged ? process.resourcesPath : path.join(REPO, "scripts");
  const script = path.join(dir, "installer_wireguard.ps1");
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "install"];
  const said = await new Promise((resolve) =>
    execFile("powershell", args, { windowsHide: true }, (_err, stdout) => resolve(String(stdout))),
  );
  if (hasWireGuard()) return { ok: true };
  const why = said.match(/failed: (.+)/)?.[1].trim();
  return {
    ok: false,
    message: `WireGuard was not installed${why ? ` (${why})` : ""}. Check your connection and allow the Windows prompt, or get it from wireguard.com/install`,
  };
});
// Opens a PowerShell window with the setup script, so every step and any SSH question is visible.
ipcMain.handle("setup-relay", (_e, ip, user) => {
  if (net.isIP(ip) !== 4) return { ok: false, message: "That isn't an IPv4 address, such as 140.238.1.2" };
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(user))
    return { ok: false, message: "The user is a Linux user name, usually ubuntu or root" };
  const root = app.isPackaged ? path.join(process.resourcesPath, "relay-setup") : REPO;
  const script = path.join(root, "scripts", "deploy_vps.ps1");
  // `start` gives it a window of its own; both values passed the checks above, so nothing in them needs escaping
  const command = `start "Relay setup" powershell -NoExit -ExecutionPolicy Bypass -File "${script}" -VpsIp ${ip} -User ${user}`;
  spawn(command, { shell: true, detached: true, stdio: "ignore", cwd: root }).unref();
  return { ok: true };
});
ipcMain.handle("toggle-mini", toggleMini);
ipcMain.handle("mini-state", miniState);
ipcMain.handle("set-mini-auto", (_e, on) => {
  saveMini({ auto: !!on });
  return miniState();
});
ipcMain.handle("app-icon", async (_e, exe) => {
  if (typeof exe !== "string" || !/^[a-z]:\\.+\.exe$/i.test(exe)) return null;
  const icon = await app.getFileIcon(exe, { size: "large" }).catch(() => null);
  return icon && !icon.isEmpty() ? icon.toDataURL() : null;
});
ipcMain.handle("open-path", (_e, which) => {
  const home = dataHome() ?? REPO;
  const docs = app.isPackaged ? path.join(process.resourcesPath, "docs") : path.join(REPO, "docs");
  const target = { logs: path.join(home, "logs"), docs, vpsGuide: path.join(docs, "VPS_SETUP.md") }[which];
  if (which === "logs") fs.mkdirSync(target, { recursive: true }); // a fresh install has no logs yet
  if (target) return shell.openPath(target);
});
ipcMain.handle("get-login-item", () => app.getLoginItemSettings({ args: LOGIN_ARGS }).openAtLogin);
ipcMain.handle("set-login-item", (_e, enabled) => {
  app.setLoginItemSettings({ openAtLogin: !!enabled, args: LOGIN_ARGS });
  return app.getLoginItemSettings({ args: LOGIN_ARGS }).openAtLogin;
});

app.whenReady().then(async () => {
  app.setAppUserModelId("dev.adaptiveroute.optimizer");
  // the pages copy reports and pictures, and nothing else: no camera, microphone, location and so on
  const allowed = ["clipboard-sanitized-write", "notifications"];
  session.defaultSession.setPermissionRequestHandler((_contents, what, answer) => answer(allowed.includes(what)));
  globalShortcut.register(LAG_KEY, markLag); // false when another app already owns the keys; Lag watch says so
  const letter = MINI_KEYS.find((k) => globalShortcut.register(`Control+Alt+${k}`, toggleMini));
  if (letter) miniKey = `Ctrl + Alt + ${letter}`;
  await pickPort(); // before the window, which asks for the address once
  createWindow();
  createTray();
  setInterval(updateTray, 3000);
  if (miniSaved().open) toggleMini();
  await startBackend();
});

app.on("before-quit", async (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  await shutdownBackend();
  if (tokenFile) fs.rmSync(path.dirname(tokenFile), { recursive: true, force: true });
  app.exit(0);
});

app.on("render-process-gone", (_e, contents, { reason }) => {
  if (!quitting && reason !== "clean-exit") setTimeout(() => !contents.isDestroyed() && contents.reload(), 1000);
});

app.on("window-all-closed", () => {
  /* stay in the tray */
});
