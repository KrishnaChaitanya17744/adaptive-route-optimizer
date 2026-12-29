# Adaptive Route Optimizer

A Windows desktop tool that measures two network paths for latency-sensitive traffic and keeps
that traffic on the steadier one:

- **Direct**: your normal internet connection.
- **Relay**: a WireGuard tunnel to a small VPS of your own, close to the servers you play or work against.

It is application-agnostic: competitive games (Valorant, CS2, Apex), trading terminals, remote desktop
(RDP/Parsec) and video calls are all just "an app talking to some servers". There are no game-specific hacks.
The tool only chooses a route. It never reads or changes game memory or packets.

The realistic goal is **stability** (less jitter, fewer lost packets), not a big drop in ping. If the
direct path is better, which is often true, the tool says so. That counts as a correct result, not a failure.

## What it does

- **Measures.** It sends TCP-handshake, ICMP and UDP-echo probes to labelled targets on both paths every
  cycle. It records the median, 95th percentile, jitter (mean change between consecutive probes) and
  probes without a reply. Every number says what it measured and how.
- **Decides.** A weighted score over a time window, with a minimum sample count, a cooldown, a 15% advantage
  rule and critical thresholds. Modes are `off`, `recommend` (the default: tells you) and `auto`
  (switches, but only between sessions, so a live match or call never drops).
- **Routes.** In split mode the tunnel stays up and only the app's server prefixes go through it.
  Switching changes WireGuard `AllowedIPs` and the Windows routes for those prefixes. Full mode sends
  all traffic through the relay (`0.0.0.0/1` + `128.0.0.0/1`, never `/0`).
- **Discovers.** It finds which servers an app talks to: its TCP connections, plus its UDP game traffic
  through a short `pktmon` capture during a match.
- **Falls back.** If the relay stops answering, traffic goes back to direct.

## How it differs

Boosters start from "which route is faster?". This one starts from "where does your lag begin, and can a relay help you at
all?". Some boosters have a network analyzer too (ExitLag does); here the diagnosis runs while you play and names a place. A relay still crosses your Wi-Fi, your router and your ISP's access network, so it
can only route around problems that start beyond your ISP.

- **Where a problem starts:** times your router, the first hop inside your ISP and the internet, and says which one is
  at fault, plus whether a relay could fix it.
- **Lag watch:** while a game is open it times your router, your ISP and the internet every second, and shows where each
  lag spike started. Press Ctrl+Alt+L when you feel lag and it tells you what your connection was doing right then,
  including "your connection was fine, look at your FPS or the game server".
- **What would fix your lag:** ranks pausing downloads, a cable, your ISP and a relay by how many of your own recorded lag moments
  each could have avoided at best. It says so when a relay would be money wasted.
- **Does game traffic get through:** times real UDP next to ping, and shows whether your network lets UDP out at all.
- **Lag when the line is busy:** measures how much your ping rises while something downloads or uploads (bufferbloat), a
  common cause of spikes at home that no relay can fix.
- **Where to rent the server:** times the trip from your PC to ten rentable regions before you pay for one.
- **Home line or phone:** compares every connection the PC has in the same seconds, for example Wi-Fi and USB tethering.
- **When your line is bad:** an hour-by-day heatmap from your own logs, and the live ping as the tray icon.
- **Finds your games:** reads what Steam, Epic, Riot, GOG, Ubisoft Connect and Xbox have installed, and watches a game from the
  moment it opens. Every game gets its own history. There is no built-in game list to go out of date.
- **Mini window:** the live ping and the last minute above your game, or closed. Ctrl+Alt+K switches it from inside a game (the app shows another key if that one is taken), and it
  can open and close with your games. It is an ordinary window, nothing is drawn into the game.
- **Ready to play:** eight seconds before a match, one answer and the one thing to fix first. Also in the tray menu.
- **Wi-Fi, beyond the signal bars:** your band and channel, which other access points share it, how busy your access point says
  the air is, and how evenly replies come back. Lag watch also notes when the Wi-Fi changes channel, which is what moving to
  another access point usually looks like, and whether it lagged then.
- **Fair to your router:** many routers answer pings to themselves late. When the internet behind it answers sooner, the app says
  it can't tell instead of blaming your Wi-Fi.
- **Copy picture:** a lag watch session as an image for a chat, with how it was measured written on it.
- **Test a change:** measure "desk", then "next to the router", and it says which is better, or that the difference is only your
  line's normal ups and downs.
- **Every stop on the way:** a waterfall of your route that shows which stretch adds the delay.
- **Light:** the backend uses about 1% of one CPU core while it times three points every second.
- **Game-launch check:** when a game or protected app starts, it reports how the path in use is doing right then.
- **Session-safe switching:** routes change only between sessions, so a live match or call is never dropped.

## Status (honest)

| Part | State |
|---|---|
| Direct-path measurement, logging, analysis | Working, tested |
| Decision engine, session gate, fallback | Working; covered by unit tests with labelled mocks |
| Endpoint discovery (TCP) | Working |
| Endpoint discovery (UDP via pktmon) | Built and unit-tested on synthetic captures; **not yet run during a real match** |
| Tunnel control, split routing | Built and unit-tested; **not yet run against a real VPS** |
| Relay measurements, relay vs direct comparison | **Pending a VPS**. No results are claimed yet |
| Lag watch, server scout, heatmap, tray ping, lag key | Working on a real connection; **not yet used in a real match** |
| Connection comparison | Working with one connection; **not yet run with two** |
| Finding installed games | Working for Riot and Xbox on a real PC; Steam, Epic: tested on sample files; GOG, Ubisoft: **not yet tested** |
| Desktop app (Electron + React) | Working; an automated test drives the real app, including a killed backend and a damaged settings file |

Until a VPS exists, the app measures only the direct path and changes nothing. See
[docs/RESULTS.md](docs/RESULTS.md) for what has actually been measured.

## Quick start (development)

Requirements: Windows 10/11, Python 3.12+ (a python.org build is recommended), Node 20+,
[WireGuard for Windows](https://www.wireguard.com/install/) (needed only for the relay).

```powershell
python -m venv venv
venv\Scripts\python.exe -m pip install -r requirements.txt
powershell -ExecutionPolicy Bypass -File scripts\windows_check.ps1     # read-only prerequisites check
venv\Scripts\python.exe -m unittest discover -s tests -t .            # 100+ tests, no admin or network changes
cd ui; npm test                                                        # drives the real desktop app on throwaway data, ~40 s
```

Run things:

```powershell
venv\Scripts\python.exe -m engine.service --minutes 5                 # measure + decide in the terminal
venv\Scripts\python.exe -m engine.service --dashboard                 # live terminal dashboard
venv\Scripts\python.exe -m monitor.network_monitor run --minutes 60   # baseline log -> logs\
venv\Scripts\python.exe -m monitor.network_monitor analyze logs\network_monitor_YYYYMMDD.jsonl
venv\Scripts\python.exe -m discovery --process chrome.exe             # which servers does an app use?
```

Desktop app:

```powershell
cd ui
npm install
npm start          # builds the UI and opens the app; it starts the Python backend itself
```

Building the installer: `powershell -ExecutionPolicy Bypass -File scripts\build.ps1`
(requirements-dev.txt adds PyInstaller). The output goes to `ui\release\`.

The installer also sets up WireGuard if the PC doesn't have it: it downloads the MSI from wireguard.com, checks that it
is signed by WireGuard LLC, and installs it silently. If that fails (offline, for example) the app still installs and measures.
Uninstalling removes the app's tunnel and start-up entry. It keeps WireGuard itself, and your settings, logs and tunnel
key in `%APPDATA%\Adaptive Route Optimizer`.

## Setting up the relay

Read [docs/VPS_SETUP.md](docs/VPS_SETUP.md). In short: create a small Ubuntu VPS near your game region,
allow UDP 51820, then enter its address on the app's Relay page and choose **Set up the server**. From the project folder
the same script is

```powershell
powershell -ExecutionPolicy Bypass -File scripts\deploy_vps.ps1 -VpsIp <VPS_IP> -KeyFile $HOME\.ssh\<key>
```

The WireGuard private key is generated on your PC and never leaves it.

## Layout

```
core/        settings + profiles (one source of truth, validated)
telemetry/   probes (TCP, ICMP, UDP echo) and statistics
engine/      decision engine, session gate, lag watch, the measuring service, terminal dashboard
tunnel/      WireGuard config, keys, Windows service control, split routing
discovery/   installed games, per-app endpoints, pktmon capture parsing, probe anchors
relay/       UDP echo server + probe agent that run on the VPS
monitor/     baseline collector and log analysis
api/         local HTTP + SSE API for the desktop app (127.0.0.1, token)
ui/          Electron + React desktop app
scripts/     prerequisites check, VPS setup/deploy, build
docs/        architecture, methodology, setup, troubleshooting, manual tests, results
```

More: [Architecture](docs/ARCHITECTURE.md) · [Methodology](docs/METHODOLOGY.md) ·
[Troubleshooting](docs/TROUBLESHOOTING.md) · [Manual tests](docs/MANUAL_TESTS.md)

## Safety notes

- `config/settings.json` holds public keys only. The private key lives only in
  `tunnel/configs/<tunnel>.conf`, with an ACL limited to you, Administrators and SYSTEM.
- Never commit `tunnel/configs/`, `logs/` or `venv/`.
- Tunnel control, UDP capture and automatic switching need administrator rights. Measuring does not.
