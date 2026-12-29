# Architecture

```
┌──────────────── Electron app (ui/) ────────────────┐        ┌──────────── VPS (Ubuntu) ────────────┐
│ React renderer ── fetch + EventSource ──┐          │        │ wg0 10.8.0.1  (WireGuard, UDP 51820) │
│ preload (window.aro) ◄── IPC ── main.cjs │         │        │ aro-echo   UDP 51821 on 10.8.0.1     │
│   spawns / elevates / stops the backend  │         │        │ aro-agent  UDP 51822 on 10.8.0.1     │
└──────────────────────────────────────────┼─────────┘        └───────────────▲──────────────────────┘
                                           │ http://127.0.0.1:47110 + token                  │
┌──────────────── Python backend (python -m api) ────────────────┐                           │
│ api/server.py      HTTP JSON + SSE, Host check, token          │                           │
│ engine/service.py  measure → check health → decide → apply     │                           │
│   ├ telemetry/     probes + stats                               │── direct (bound to NIC IP)─► targets
│   ├ engine/route_engine.py  scoring, hysteresis, cooldown       │── tunnel (10.8.0.2) ───────┘
│   ├ engine/session.py       "is a protected app mid-session?"  │
│   ├ tunnel/         wg.exe / wireguard.exe / sc / netinfo       │
│   └ discovery/      installed games, sockets, pktmon, anchors   │
│ core/config.py     settings.json + profiles.json (validated)    │
│ logs/*.jsonl       every cycle and decision                     │
└─────────────────────────────────────────────────────────────────┘
```

## One cycle (`Service.step`, every `probe.cycle_interval_s`, default 30 s)

1. **Sync the route.** Read the real tunnel state (`sc query`, numeric state codes so the result does not depend on the Windows language)
   and decide whether the protected prefixes currently go direct or through the tunnel.
2. **Measure the direct path.** Every measurable target in the active profile, with sockets bound to the physical
   NIC's IPv4 address (taken from the default route that isn't the tunnel).
3. **Measure the tunnel path.**
   - If the tunnel carries the target (full mode, or the target is in a steered prefix), probe it for real through the tunnel.
   - Otherwise build an **estimate**: the client→relay leg (UDP echo through the tunnel), plus the relay→target leg
     measured on the VPS by `probe_agent.py`, with samples paired one to one. Estimates are labelled in data and UI.
   - With no VPS configured, the tunnel side is reported as `unavailable: VPS not configured`.
4. **Health check.** If the relay echo fails for 2 cycles in a row, or the WireGuard handshake is older than 180 s,
   the engine falls back to direct.
5. **Decide** (`RouteDecisionEngine.decide`): returns a code (`unsynced`, `insufficient_current`, `insufficient_alternate`,
   `cooldown`, `alternate_down`, `critical`, `both_degraded`, `better`, `acceptable`) and a sentence.
6. **Act** according to the mode.
   - `off`: nothing.
   - `recommend`: the event is shown in the UI.
   - `auto`: apply the change only if the backend is elevated, the VPS is ready, and the **session gate** passes.
     The gate fails if any protected process owns a UDP socket, or has a TCP flow into the affected prefixes.
     A failed gate means `deferred`; the change is retried on the next cycle.

## Routing modes

- **split** (default): the tunnel stays up. `AllowedIPs` = the server's tunnel IP plus the steered prefixes.
  Changing them uses `wg set <tunnel> peer <key> allowed-ips …` plus `New-NetRoute`/`Remove-NetRoute`.
  If that fails, the conf is rewritten and the service restarted.
- **full**: `AllowedIPs = 0.0.0.0/1, 128.0.0.0/1`, which avoids wireguard-windows' kill switch.
  `0.0.0.0/0` is refused in code.

## Trust boundaries

| Boundary | Protection |
|---|---|
| Web pages → local API | 127.0.0.1 only, Host header must be `127.0.0.1:<port>`/`localhost:<port>` (blocks DNS rebinding), random per-run token, constant-time compare |
| UI → settings | Whitelisted keys only, full validation, atomic writes |
| UI → discovery | Process-name regex (names reach pktmon and PowerShell commands), capture limited to 0–120 s |
| UI → log reader | File name regex, no path traversal |
| Internet → VPS echo/agent | Bound to `10.8.0.1` (tunnel only), per-source rate limit, agent only probes public (`is_global`) addresses for tunnel clients |
| Private key | Generated locally, stored only in the conf with a restricted ACL, never logged (`wg show` output is filtered) |

## When something goes wrong

| What | What happens |
|---|---|
| An error in one cycle | Logged to `logs/backend.log`, reported once, measuring goes on. The UI says so when numbers are over 2 min old |
| The backend dies | Electron says so and restarts it; after 5 stops in 2 minutes it gives up and points to the log |
| The desktop app dies | The backend waits on Electron's process (`--parent-pid`) and stops too, also when elevated |
| The app closes while the relay carries traffic | Traffic goes back to direct first: nobody would notice a dead relay any more |
| Port 47110 is taken | Electron picks a free one |
| `settings.json` or `profiles.json` is damaged | Renamed to `*.damaged-<time>.json`, replaced by defaults, and the UI says so |
| The VPS setup edits the settings while the app runs | Picked up at the next cycle, and before any save |
| Logs pile up | Service logs older than 60 days are deleted. Lag watch sessions are kept |

## Why these choices

- **Stdlib HTTP + SSE** instead of a web framework: a handful of endpoints, no extra dependency.
- **Windows' own functions through ctypes** (`tunnel/netinfo.py`) instead of PowerShell or psutil: no extra dependency, and
  cheap enough to run during a game. Reading the routes took ~2150 ms through PowerShell and takes ~14 ms now; the socket
  table ~2030 ms and ~17 ms (one PC, 2026-12-28). Only changing routes still uses PowerShell.
- **pktmon** for UDP peers: built into Windows. Socket tables don't show who a UDP socket talks to.
- **One process for measuring and routing**: the engine needs both, and only one process needs admin rights.
- **Electron main owns the backend's lifecycle**: one UAC prompt when the user asks, otherwise unelevated.
