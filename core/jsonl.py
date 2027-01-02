"""Reading the app's own log files: one JSON object per line."""

import json
from pathlib import Path


def entries(path):
    """Every object in the file, oldest first. Skips a line cut short by a crash or power loss."""
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(entry, dict):
            yield entry
