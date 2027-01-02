"""
Runs the project's checks side by side and says what passed. Changes nothing and sends nothing anywhere,
except that `audit` asks npm and PyPI about known problems in the libraries.

  python scripts/check.py                    everything this computer can run
  python scripts/check.py backend ui         only these: lint, backend, ui, site, audit

Exit code 0: all passed. 1: something failed. 2: nothing failed, but a check could not run here, so it is not proven.
The desktop test (cd ui; npm test) is not part of this: it needs Windows, a screen and the internet.
"""

import importlib.util
import os
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WINDOWS = os.name == "nt"
NPM = shutil.which("npm")
NPX = shutil.which("npx")


def has(module):
    return None if importlib.util.find_spec(module) else f"needs: {Path(sys.executable).name} -m pip install {module}"


def node(folder):
    if not NPM:
        return "needs Node.js"
    return None if (ROOT / folder / "node_modules").is_dir() else f"needs: cd {folder}; npm ci"


# name -> (why it can't run here or None, folder, commands)
CHECKS = {
    "lint": (lambda: has("ruff"), ".", [[sys.executable, "-m", "ruff", "check", "."]]),
    "backend": (lambda: None if WINDOWS else "needs Windows; GitHub runs it on every push", ".",
                [[sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-t", "."]]),
    "ui": (lambda: node("ui"), "ui", [[NPX, "tsc", "--noEmit", "-p", "."], [NPX, "vite", "build"]]),
    "site": (lambda: node("site"), "site", [[NPM, "run", "build"], [NPM, "test"]]),
    "audit": (lambda: node("ui") or node("site") or has("pip_audit"), ".",
              [[NPM, "audit", "--prefix", "ui"], [NPM, "audit", "--prefix", "site"],
               [sys.executable, "-m", "pip_audit", "-r", "requirements.txt"]]),
}


def run(name):
    """(name, "passed" | "FAILED" | "not run", seconds, text)"""
    why_not, folder, commands = CHECKS[name]
    reason = why_not()
    if reason:
        return name, "not run", 0, reason
    started = time.monotonic()
    for command in commands:
        try:
            p = subprocess.run(command, cwd=ROOT / folder, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                               text=True, encoding="utf-8", errors="replace", timeout=600)
        except subprocess.TimeoutExpired:
            return name, "FAILED", time.monotonic() - started, "gave up after 10 minutes"
        if p.returncode:
            return name, "FAILED", time.monotonic() - started, "\n".join(p.stdout.splitlines()[-40:])
    return name, "passed", time.monotonic() - started, ""


def main(names):
    unknown = [n for n in names if n not in CHECKS]
    if unknown:
        print(f"unknown check: {', '.join(unknown)}. There are: {', '.join(CHECKS)}")
        return 1
    with ThreadPoolExecutor() as pool:
        results = list(pool.map(run, names or CHECKS))
    for name, state, seconds, text in results:
        print(f"{state:8} {name:8} {f'{seconds:.0f} s' if seconds else text}")
    for name, state, _, text in results:
        if state == "FAILED":
            print(f"\n--- {name} ---\n{text}")
    states = {r[1] for r in results}
    return 1 if "FAILED" in states else 2 if "not run" in states else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
