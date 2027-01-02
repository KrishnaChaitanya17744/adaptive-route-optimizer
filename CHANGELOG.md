# Changelog

What changed in each version. Downloads are on the
[releases page](https://github.com/KrishnaChaitanya17744/adaptive-route-optimizer/releases).

## Not released yet

**Fixed**

- If another program took the port of the app's engine just as it was starting, the engine could never start. It now picks a free port every time.

## 1.0 beta 3 (2 January 2027)

**New**

- Settings shows which version you have.

**Safer**

- The installed app no longer runs other programs' code through Electron's developer switches, and checks its own program files when it starts.
- Other websites can't read the app's version or anything else from its engine.
- Malformed requests to the app's engine are refused cleanly, and a refused profile change no longer overwrites your profiles file.
- A malformed request from one of your own devices can't stop the relay's measuring helper any more.

**Faster**

- The heatmap and your session history open about a fifth faster the first time.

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
