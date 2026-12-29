"""
What would fix your lag? Every lag moment the lag watch recorded has a cause, so each possible fix has a
ceiling: the number of those moments it could have avoided at the very best.

  python -m engine.fixes
"""

import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

MIN_SECONDS, MIN_MOMENTS = 3600, 10
SESSIONS = 100

# key, what to do, the cause it removes, unclear causes that might also have been this one
FIXES = [
    ("traffic", "Pause downloads and updates while you play", "busy", ()),
    ("home", "Use a cable, and check what else is downloading", "local", ("unknown",)),
    ("isp", "Report it to your ISP, or use another connection", "isp", ("past", "unknown")),
    ("relay", "Go around it with a relay", "beyond", ("past", "unknown")),
]
METHOD = ("Counted from your lag watch sessions, by where each lag moment started. "
          "A ceiling, not a promise: a fix can't avoid more than "
          "this, and may avoid less. Your FPS and the game server are not measured")


def _relay_text(sure, most, total):
    if most < 0.25 * total:
        return (f"Don't pay for a relay to fix this. At best it could have avoided {most} of {total} lag moments"
                if most else
                f"Don't pay for a relay to fix this. It couldn't have avoided any of your {total} lag moments")
    if sure >= 0.5 * total:
        return (f"A relay is worth trying: {sure} of {total} lag moments started past your ISP, "
                "the part it can go around")
    if sure == most:
        return f"A relay could have avoided {sure} of {total} lag moments at best"
    return (f"A relay could have avoided {sure} to {most} of {total} lag moments at best. "
            "The rest of that range couldn't be traced")


def rank(sessions):
    """sessions: summaries from engine.watch.recent. `ready` is False until there is enough to judge by.
    `relay` is the sentence about a relay, None when the summary already is about it."""
    seconds = sum(s["seconds"] for s in sessions)
    counts = {}
    for s in sessions:
        for cause, n in s["by_cause"].items():
            counts[cause] = counts.get(cause, 0) + n
    total = sum(counts.values())
    out = {"ready": False, "sessions": len(sessions), "seconds": seconds, "moments": total,
           "fixes": [], "relay": None, "method": METHOD}
    if seconds < MIN_SECONDS:
        return {**out, "summary": f"{seconds / 60:.0f} of 60 minutes watched so far. "
                                  "Play as usual, this fills in by itself"}
    if total < MIN_MOMENTS:
        return {**out, "summary": f"Only {total} lag moment{'' if total == 1 else 's'} "
                                  f"in {seconds / 3600:.1f} hours. Your connection "
                                  "needs no fixing, so don't pay for one"}
    fixes = [{"key": key, "title": title, "sure": counts.get(cause, 0),
              "most": counts.get(cause, 0) + sum(counts.get(c, 0) for c in maybe)}
             for key, title, cause, maybe in FIXES]
    relay = fixes[-1]
    fixes.sort(key=lambda f: (-f["sure"], -f["most"]))
    top, relay_text = fixes[0], _relay_text(relay["sure"], relay["most"], total)
    if top is relay and top["sure"] >= 0.25 * total:
        cheaper = total - relay["most"] >= 0.25 * total
        return {**out, "ready": True, "fixes": fixes, "relay": None,
                "summary": relay_text + (". Try the others first, they cost less" if cheaper else "")}
    summary = (f"{top['title']}. That could have avoided {top['sure']} of your {total} lag moments"
               if top["sure"] >= 0.25 * total else
               "Most of your lag couldn't be traced. One session on a cable would show whether it's the Wi-Fi")
    return {**out, "ready": True, "fixes": fixes, "summary": summary, "relay": relay_text}


if __name__ == "__main__":
    from core import config
    from engine import watch
    res = rank(watch.recent(config.LOG_DIR / "sessions", limit=SESSIONS))
    print(res["summary"])
    for f in res["fixes"]:
        print(f"  {f['title']:52} {f['sure']} sure, {f['most']} at most, of {res['moments']}")
    if res["relay"]:
        print(res["relay"])
