# Changelog

What changed in each version. Downloads are on the
[releases page](https://github.com/KrishnaChaitanya17744/adaptive-route-optimizer/releases).

## 1.0 beta 2 (30 December 2026)

**New**

- The app has the website's 3D hardware behind every page heading. It stops whenever another window is in use.
- A new icon, with a simpler drawing for the taskbar and tray.

**Fixed**

- Windows sometimes reported a broken connection when the app's engine had refused a request.
- On Ubuntu 24.04 the relay server wasn't allowed to ping, so some relay measurements would have failed.

**Tested**

- The relay server's setup now runs on real Ubuntu 22.04 and 24.04 machines whenever its code changes.

## 1.0 beta 1 (29 December 2026)

The first public version.

- Lag watch, connection checks, activity heatmap and server scout.
- Relay setup and split routing, not yet proven from a Windows PC in a real game.
- Setup brings everything the app needs, and gets WireGuard only if the PC doesn't have it.
