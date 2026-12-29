# Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Setup says WireGuard could not be installed | No internet, a blocked download, or a declined administrator prompt | Run the setup again when online, or install it from https://www.wireguard.com/install/. Measuring works without it. |
| Uninstall says the relay tunnel could not be removed | The administrator prompt was declined | In an administrator PowerShell: `& "C:\Program Files\WireGuard\wireguard.exe" /uninstalltunnelservice gaming-route` |
| App says "The measurement service isn't responding" | The backend crashed, or security software blocks it | It restarts by itself. If it keeps stopping, the reason is in `logs\backend.log`. Reinstall the app if its backend file was removed. |
| "Your settings file was damaged" | A power cut or a bad edit | The app runs with default settings. Your old file is next to it as `settings.damaged-<time>.json`. |
| A game isn't on the Apps page | It wasn't installed by Steam, Epic, Riot, GOG, Ubisoft or Xbox | Add its file name (for example `game.exe`) under Settings, Protected apps. |
| The Wi-Fi check says Windows is hiding the details | Windows treats nearby networks as location data, and location is off for desktop apps | Windows Settings, Privacy & security, Location, "Let desktop apps access your location". Only this check needs it. |
| The mini window disappears in a game | The game runs in exclusive full screen | Use borderless or windowed mode, or the tray number. |
| Restart as administrator does nothing | The UAC prompt was declined, or is behind other windows | Try again, and look for the UAC prompt on the taskbar. |
| Tunnel buttons say "needs admin" | The backend isn't elevated | Settings, then Restart as administrator. |
| Relay lane says "VPS not configured" | `vps_ready` is false | Follow [VPS_SETUP.md](VPS_SETUP.md). |
| Relay lane says "relay isn't answering echo probes" | VPS down, cloud firewall missing UDP 51820, or `aro-echo` stopped | On the VPS run `sudo systemctl status aro-echo wg-quick@wg0` and `sudo wg show`. Check the provider's firewall rule. |
| Handshake is "stale" | No UDP reaches the VPS (firewall, NAT, wrong endpoint) | Check `server_endpoint` in Settings; check the cloud firewall; restart the tunnel. |
| ICMP targets always fail | ICMP blocked by a firewall or network | Use the TCP targets. Some hotspots and campus networks drop ICMP. |
| UDP capture says it needs administrator | pktmon needs elevation | Restart as administrator, then capture during a match. |
| UDP capture finds nothing | Captured outside a match, or the game is idle | Start the capture during live gameplay. 30 s is enough. |
| Every measurement fails right after a network change | The direct source IP changed (Wi-Fi to hotspot) | The service picks up the new IP on the next cycle. Wait 30 s. |
| Traffic leaks around the tunnel over IPv6 | Your network has an IPv6 default route; the tunnel only carries IPv4 | `scripts\windows_check.ps1` warns about this. Either accept it (the game may use IPv4 anyway) or turn off IPv6 on the adapter while testing. |
| `python` runs the wrong version | `python` on PATH is not the venv | Always call `venv\Scripts\python.exe`. |
| Dev backend can't read files under `%APPDATA%` | Microsoft Store Python virtualises AppData | The app writes the token to `%TEMP%` for this reason. A python.org Python avoids the issue entirely. |
| `npm start` opens a blank window | The UI wasn't built | `cd ui; npm run build`, then `npm run electron`. |

Logs:

- `logs\service_YYYYMMDD.jsonl`: every cycle and decision from the app or service.
- `logs\network_monitor_YYYYMMDD.jsonl`: baseline runs.
- `logs\backend.log`: errors of the measuring service.
- `logs\sessions\`: one file per lag watch.
- In the app: Settings, then Open logs folder.
