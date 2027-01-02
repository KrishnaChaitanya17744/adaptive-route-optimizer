---
name: release-review
description: Review everything that changed since the last release, before a new one is published - security, secrets, tests, release notes - and end with a clear go or no-go. Use when asked if a version is ready to release. It never publishes.
---

Only read and test. Do not tag, publish, push or change settings: the owner presses Publish on GitHub.

1. Find the last release tag (`git tag --sort=-creatordate | head -1`) and read `git diff <tag>..HEAD`. If history was rewritten, the diff is still right; the commit list may not be.
2. Look for problems in what changed:
   - Secrets or personal data: WireGuard keys, `*.conf`, tokens, logs, `config/settings.json`, IP addresses in pictures. Give the place, never the value.
   - `api/server.py`: every route needs the token, input is checked before use, a refused change writes nothing.
   - Values that reach PowerShell, WireGuard files or the relay server are validated first (`core/config.py`, `tunnel/`, `scripts/deploy_vps.ps1`).
   - `ui/electron/main.cjs`: page input is checked, only https links open, and the `electronFuses` in `ui/package.json` stay locked.
   - Route changes still go through the "is a game running" check.
3. Run the `check-everything` skill. Then confirm that `tests` and `installer` passed on GitHub for this exact commit (and `relay`, if `relay/` or `scripts/vps_setup.sh` changed).
4. `ui/package.json` and `VERSION` in `api/server.py` must hold the new version, and the tag is `v` plus that version. `CHANGELOG.md` and `docs/release-notes.md` must describe what users will notice, and claim nothing that is untested.
5. Report: findings by severity with file and line, each check with its result, what nobody has tested, then GO or NO-GO and the one thing to do next.

To remove it, delete this folder.
