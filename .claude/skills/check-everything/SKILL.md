---
name: check-everything
description: Run this project's checks (lint, backend tests, app build, website build and tests, library audit) and report honestly what passed, failed or could not run. Use before committing, after a change, or when asked whether everything still works.
---

1. Run `python scripts/check.py` from the project folder (on Windows: `venv\Scripts\python.exe scripts\check.py`). Name checks to run only those, for example `backend ui`.
2. Exit code 0 means all passed, 1 that something failed, 2 that nothing failed but a check could not run here.
3. For a failure, find the cause in the output and fix the code. Never skip a test, loosen it or change what it expects just to make it pass.
4. "not run" is not "passed". The backend tests need Windows; GitHub runs them on every push, so read the result there for that exact commit.
5. After a change to `ui/electron` or to a screen, also run the desktop test on Windows: `cd ui; npm test`. It needs the internet and takes about a minute.
6. Report each check as passed, failed or not run, with the reason.

It commits, pushes and installs nothing. To remove it, delete this folder; `scripts/check.py` works without it.
