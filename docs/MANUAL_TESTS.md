# Manual tests

These need things the unit tests can't provide: administrator rights, a real VPS, a real match.
Record each run's outcome in [RESULTS.md](RESULTS.md), including failures.

| # | Needs | Steps | Pass when |
|---|---|---|---|
| T1 | — | `powershell -ExecutionPolicy Bypass -File scripts\windows_check.ps1` | All required checks pass |
| T2 | — | `venv\Scripts\python.exe -m unittest discover -s tests -t .` | All tests OK |
| T3 | — | `cd ui; npm start`, open every screen | Overview fills within ~30 s; no error banners; closing the window keeps it in the tray; Quit stops the backend. Automated by `cd ui; npm test` |
| T4 | admin | Settings, then Restart as administrator, then accept UAC | Rail footer and Settings say administrator; Relay page offers tunnel actions |
| T5 | admin, in a match | Apps, pick the game, tick capture, Capture and find servers | UDP peers with tens of packets/s are listed; saving adds targets to the profile |
| T6 | — | `venv\Scripts\python.exe -m monitor.network_monitor run --minutes 1440` on Wi-Fi, then again on hotspot | Logs written; `analyze` prints per-target p50/p95/jitter |
| T7 | in a match | During 5+ matches note in-game ping every ~2 min while the service runs on the game profile | Table in RESULTS.md: in-game ping vs measured p50 of the game anchor |
| T8 | VPS | Deploy (VPS_SETUP §2), then install the tunnel and run checks | All four checks pass |
| T9 | VPS, admin | With the tunnel up: `Test-NetConnection 1.1.1.1 -Port 443` vs the app's direct probes | Direct probes keep the NIC route (spike S1) |
| T10 | VPS, admin | `venv\Scripts\python.exe -m tunnel.tunnel_manager steer 1.1.1.0/24`, then `Find-NetRoute -RemoteIPAddress 1.1.1.1`, then `steer` with no prefixes | The route moves to the tunnel and back without a service restart (spike S3) |
| T11 | VPS, admin | Set routing to "All traffic" and pick the relay | Public IP is the VPS's; local LAN still reachable; no kill switch (spike S2) |
| T12 | VPS, admin | Auto mode; start a match; block the VPS's UDP 51820 in the cloud firewall | No switch mid-match ("deferred"); after 2 cycles the event log shows a fallback to direct |
| T13 | VPS | A week in Suggest mode on the game profile | RESULTS.md gets the direct vs relay p95/jitter/loss comparison, whatever it shows |
| T14 | — | `scripts\build.ps1`, install from `ui\release\`, run | App starts, backend answers, data folder is `%APPDATA%\Adaptive Route Optimizer\data` |
| T15 | a PC or VM without WireGuard | Run the installer online, then again on a second clean VM offline | Online: `C:\Program Files\WireGuard\wireguard.exe` exists and its window didn't open. Offline: a message says WireGuard is missing, and the app still installs |
| T16 | VPS, admin | With the tunnel installed from the installed app: run the installer again (upgrade), then uninstall | After the upgrade `Get-Service 'WireGuardTunnel*'` still lists the tunnel; after the uninstall it doesn't, and other WireGuard tunnels are untouched |
| T17 | in a match | Open an installed game, press Ctrl+Alt+L when you feel lag, close the game | Lag watch started by itself within ~10 s, under the game's name; the shortcut shown in the side bar (Ctrl+Alt+K) opens and closes the mini window, which stays above the game in borderless mode; a beep on each press; a summary notification after closing; the session shows your flags |
| T18 | phone + USB cable | Turn on USB tethering, then Checks, Compare connections | Both connections listed, neither marked "Probes left through another connection" |
| T19 | Wi-Fi with more than one access point | Watch the connection in Lag watch, walk from one access point to another, stop | The session says the Wi-Fi changed channel, and whether it lagged then (nothing if both use one channel) |
| T20 | Windows location switched off for desktop apps | Checks, Check my Wi-Fi | It says Windows is hiding the details and where to allow it. Everything else keeps working |
