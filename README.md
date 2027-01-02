# Adaptive Route Optimizer

[![tests](https://github.com/KrishnaChaitanya17744/adaptive-route-optimizer/actions/workflows/tests.yml/badge.svg)](https://github.com/KrishnaChaitanya17744/adaptive-route-optimizer/actions/workflows/tests.yml)

**Find out why you lag before you pay to fix it.**

A Windows desktop app that times your router, your internet provider and the internet while you play, shows where each
lag spike started, and tells you whether a relay server could fix it. It can also steer just that app's traffic through
your own WireGuard relay; that part is built, but [not yet proven from a Windows PC in a real game](#status).

It works for anything that needs a steady connection: competitive games, video calls, remote desktop, trading terminals.
There are no game-specific hacks, and it never reads or changes game memory or packets.

_The pictures below are from a real PC, taken before the app got its new look._

![Overview: both network paths, every probe drawn, and the latest decision](docs/images/overview.png)

<sub>Every screenshot is the real app on a real, unsteady Wi-Fi connection. No numbers are staged.</sub>


**[Website](https://krishnachaitanya17744.github.io/adaptive-route-optimizer/)** · **[Download the beta](https://github.com/KrishnaChaitanya17744/adaptive-route-optimizer/releases/latest)** (Windows 10 and 11) · [What changed](CHANGELOG.md)

## Why another one

Most ping boosters start from "which route is faster?". This one starts from **"where does your lag begin, and can a relay
help at all?"** A relay still crosses your Wi-Fi, your router and your provider's access network, so it can only go around
problems that start past those. When a cable or a paused download would help more, the app says that instead.

Some boosters have a network analyzer too (ExitLag does). Here the diagnosis runs while you play, and it names a place.

## What it does

### Lag watch

Times your router, your ISP and the internet every second while a game is open. Press **Ctrl+Alt+L** when you feel lag,
and it tells you what your connection was doing right then, including "your connection was fine, look at your FPS or the
game server".

![Lag watch: a live session, with each lag moment placed in the row for where it started](docs/images/lag-watch.png)

Each lag moment lands in the row for where it started. In this session the router answered pings too late to be judged, so
the app says "unclear" instead of guessing.

### When your line is bad

A strip for each day in 15-minute blocks, and an hour-by-hour heatmap built from your own logs. Every number says what was
measured and how.

![Activity: a day of the direct path in 15-minute blocks](docs/images/activity.png)

### Where to rent the server

Times the trip from your PC to rentable regions, so you know which one is steadiest before you pay for it.

![Server scout: rentable regions sorted by their worst 5%](docs/images/scout.png)

### And also

- **What would fix your lag:** ranks pausing downloads, a cable, your ISP and a relay by how many of your own recorded lag
  moments each could have avoided at best.
- **Checks you run when you need them:** ready to play, where a problem starts, every stop on the way, lag when the line
  is busy (bufferbloat), Wi-Fi channels and neighbours, UDP next to ping, and Wi-Fi against USB tethering.
- **Test a change:** measure "desk", then "next to the router". It says which is better, or that the difference is only
  your line's normal ups and downs.
- **Mini window:** the live ping above your game. An ordinary window, so nothing is drawn into the game.

  ![Mini window with the live ping and the last minute](docs/images/mini.png)

- **Finds your games:** reads what Steam, Epic, Riot, GOG, Ubisoft Connect and Xbox have installed.
- **Light:** the backend uses about 1% of one CPU core while it times three points every second.

## How the routing works

```mermaid
flowchart LR
    App["Game, call or<br/>remote desktop"] --> Engine{"Route engine<br/>which path is steadier?"}
    Engine -->|direct| ISP["Router and ISP"] --> Server["App's server"]
    Engine -->|"WireGuard tunnel"| Relay["Your own VPS"] --> Server
    Probes["Probes on both paths<br/>TCP, ICMP, UDP echo"] -.-> Engine
```

- **Measures** the median, 95th percentile, jitter and missing replies on both paths, every cycle.
- **Decides** with a weighted score over a time window, a minimum sample count, a cooldown and a 15% advantage rule, so it
  doesn't flap between routes.
- **Switches only between sessions,** so a live match or call isn't dropped. The default mode only suggests.
- **Routes only the servers you choose** through the tunnel. Everything else stays direct.
- **Falls back** to direct when the relay stops answering.

The goal is **stability**: less jitter and fewer lost packets, not a big drop in ping. If the direct path is better, which
is often true, the app says so. That is a correct result, not a failure.

## Status

| Part | State |
|---|---|
| Direct-path measurement, logging, analysis | Working, tested |
| Lag watch, checks, heatmap, tray ping | Working on a real connection; **not yet used in a real match** |
| Decision engine, session gate, fallback | Working; covered by unit tests with labelled mocks |
| The relay server's setup | Working: [tested](.github/workflows/relay.yml) on real Ubuntu 22.04 and 24.04 machines, with traffic through the relay and after a restart |
| Tunnel control, split routing on Windows | Built and unit-tested; **not yet run against a real server** |
| Relay against direct comparison | **Waiting for a server**. No results are claimed yet |
| Finding an app's servers | TCP works; UDP through `pktmon` is built, **not yet run during a real match** |
| Finding installed games | Riot and Xbox checked on a real PC; Steam and Epic on sample files; GOG and Ubisoft **not yet tested** |
| Connection comparison | Working with one connection; **not yet run with two** |
| Desktop app | Working; an automated test drives the real app, including a killed backend and a damaged settings file |

Until a relay exists, the app only measures and changes nothing. What has actually been measured is in
[docs/RESULTS.md](docs/RESULTS.md).

## Built with

Python (standard library, `icmplib` and `rich`) for measuring, deciding and tunnel control. Electron, React and TypeScript
for the app, with plain CSS. WireGuard for the tunnel. The two halves talk over a local HTTP and event-stream API that only
listens on `127.0.0.1` and needs a token.

## Run it from source

You need Windows 10 or 11, Python 3.12+ and Node 20+.
[WireGuard for Windows](https://www.wireguard.com/install/) is needed only for the relay.

```powershell
python -m venv venv
venv\Scripts\python.exe -m pip install -r requirements.txt
cd ui
npm install
npm start          # builds the UI and opens the app; it starts the Python backend itself
```

Tests, from the project folder:

```powershell
venv\Scripts\python.exe -m unittest discover -s tests -t .   # backend; no admin rights, changes nothing on the network
cd ui; npm test                                              # drives the real desktop app on throwaway data, about a minute
```

`venv\Scripts\python.exe scripts\check.py` runs the backend tests together with the lint, build, website and library checks, and says which ones this PC couldn't run. Claude Code can do the same with `/check-everything`, and review a version before it is published with `/release-review`.

<details>
<summary>Command-line tools and the installer</summary>

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows_check.ps1    # read-only prerequisites check
venv\Scripts\python.exe -m engine.service --minutes 5                 # measure and decide in the terminal
venv\Scripts\python.exe -m engine.service --dashboard                 # live terminal dashboard
venv\Scripts\python.exe -m monitor.network_monitor run --minutes 60   # baseline log -> logs\
venv\Scripts\python.exe -m monitor.network_monitor analyze logs\network_monitor_YYYYMMDD.jsonl
venv\Scripts\python.exe -m discovery --process chrome.exe             # which servers does an app use?
```

Build the installer with `powershell -ExecutionPolicy Bypass -File scripts\build.ps1` (install `requirements-dev.txt`
first). The output goes to `ui\release\`.

The installer also sets up WireGuard if the PC doesn't have it: it downloads the MSI from wireguard.com, checks that it is
signed by WireGuard LLC, and installs it silently. If that fails, the app still installs and measures. Uninstalling removes
the app's tunnel and start-up entry. It keeps WireGuard itself, and your settings, logs and tunnel key in
`%APPDATA%\Adaptive Route Optimizer`.

</details>

## Set up a relay

Create a small Ubuntu server near your game's region, allow UDP 51820, then enter its address on the app's Relay page and
choose **Set up the server**. [docs/VPS_SETUP.md](docs/VPS_SETUP.md) has every step.

The WireGuard private key is generated on your PC and never leaves it. It is stored only in
`tunnel/configs/<tunnel>.conf`, readable by you, Administrators and SYSTEM. Tunnel control, UDP capture and automatic
switching need administrator rights. Measuring doesn't.

## Project layout

```
core/        settings and profiles, validated
telemetry/   probes (TCP, ICMP, UDP), statistics and the on-demand checks
engine/      decision engine, session gate, lag watch, the measuring service
tunnel/      WireGuard config, keys, Windows service control, split routing
discovery/   installed games, an app's servers, pktmon capture parsing
relay/       UDP echo server and probe agent that run on the VPS
monitor/     baseline collector, log analysis, reports
api/         local HTTP and event-stream API for the desktop app
ui/          Electron and React desktop app
site/        the website: a 3D trip along the line and an example match (Vite, TypeScript, three.js).
             npm run build && npm test checks it in a real browser
scripts/     prerequisites check, VPS setup, installer build
docs/        architecture, methodology, setup, troubleshooting, manual tests, results
```

More: [Architecture](docs/ARCHITECTURE.md) · [How everything is measured](docs/METHODOLOGY.md) ·
[Troubleshooting](docs/TROUBLESHOOTING.md) · [Manual tests](docs/MANUAL_TESTS.md)

## License

[MIT](LICENSE)
