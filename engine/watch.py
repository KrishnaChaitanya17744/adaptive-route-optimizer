"""
Lag watch: a close look at the connection while a game (or any protected app) is open.

Once a second it times three points at the same moment: your router, the first hop inside your
ISP, and one internet target. Comparing them tells where each lag moment started. It also notes
how much data this PC was moving and the Wi-Fi signal.

What it cannot see, and says so: the game server itself, your FPS, and other devices' traffic.

Each session is one file, logs/sessions/<start>.jsonl: a header line, one line per second,
a line per "I felt lag" mark. The analysis below is computed from that file every time, so
nothing is stored that was not measured.
"""

import json
import logging
import re
import threading
import time
from bisect import bisect_left, insort
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from functools import lru_cache
from pathlib import Path

from telemetry import fault, probes, wifi
from telemetry.stats import LATE_MS, percentile, summarize

MANUAL = "Manual watch"
SPIKE_MS = 20.0       # this far above the recent typical value counts as lag
BASE_ROWS = 120       # "recent typical" = median of the last two minutes
MIN_SEGMENT_MS = 10.0 # a segment must rise at least this much to be blamed
MERGE_S = 3.0         # bad seconds closer than this are one lag moment
BUSY_MBPS = 10.0      # below this, this PC's own traffic is never blamed
MARK_BEFORE_S, MARK_AFTER_S = 20.0, 3.0
MIN_SESSION_S = 30
MAX_MANUAL_S = 3 * 3600
MAX_APP_S = 6 * 3600   # an app that never closes gets a new session file after this
BUCKETS = 240
SETTLE_ROWS = 60       # the live view re-reads the whole session only this often
SESSION_ID = re.compile(r"^\d{8}_\d{6}$")

METHOD = ("Once a second: ICMP ping to your router and to the internet target, and a TTL-limited probe to the first "
          "ISP hop (1 ms resolution). Lag is a reply more than 20 ms above the last two minutes' median, or no reply. "
          "The game server and your FPS are not measured")

CAUSES = {
    "busy": "this PC was using the line",
    "local": "your Wi-Fi or router",
    "isp": "your ISP",
    "beyond": "past your ISP",
    "past": "past your router",
    "unknown": "source unclear",
}


# --- analysis (pure functions over rows) ---------------------------------------------------

def _baseline(values):
    """Rolling median of the previous BASE_ROWS replies, per row."""
    out, recent, ordered = [], deque(), []  # `ordered` is `recent`, kept sorted: this runs on long sessions
    overall = percentile([v for v in values if v is not None], 50)
    for v in values:
        n = len(ordered)
        out.append((ordered[(n - 1) // 2] + ordered[n // 2]) / 2 if n >= 10 else overall)
        if v is not None:
            recent.append(v)
            insort(ordered, v)
            if n == BASE_ROWS:
                del ordered[bisect_left(ordered, recent.popleft())]
    return out


def watched_seconds(rows):
    """Time actually measured: a gap (the PC slept, the network was gone) doesn't count."""
    return round(sum(b["t"] - a["t"] for a, b in zip(rows, rows[1:]) if b["t"] - a["t"] < 15), 1)


def _answers(rows, key):
    """Can this hop be judged? Not when it skips far more pings than the internet does, or often answers later
    than the internet behind it:
    then its own replies are slow, not the way through it."""
    both = [r[key] > r["n"] + LATE_MS for r in rows if r.get(key) is not None and r.get("n") is not None]
    if both and sum(both) > 0.1 * len(both):
        return False
    asked = [r for r in rows if key in r]  # the ISP hop is unknown for the first seconds
    got, net = (sum(r.get(k) is not None for r in asked) for k in (key, "n"))
    return got > 0 and got >= net - 0.2 * len(asked)


def _segment_hit(rows, key, base, window, excess):
    """Did this segment lag in the window, enough to explain `excess` ms (None = lost replies)?
    None when it was not being timed then."""
    asked = [i for i in window if key in rows[i]]
    if not asked:
        return None
    if any(rows[i][key] is None for i in asked):
        return True
    return max(rows[i][key] - base[i] for i in asked) >= max(MIN_SEGMENT_MS, 0.5 * (excess or 0))


def channel_changes(rows):
    """[(row, from, to)] where the Wi-Fi channel changed: this PC moved to another access point, or the router
    picked a new channel. shortcut: moving between access points on one channel goes unnoticed (Windows wants
    location access for more)."""
    out, last = [], None
    for i, r in enumerate(rows):
        c = r.get("c")
        if c is not None:
            if last not in (None, c):
                out.append((i, last, c))
            last = c
    return out


def find_moments(rows):
    """Lag moments: [{start, end, extra_ms, lost, cause, mbps}] in seconds from the session start."""
    if not rows:
        return []
    net = [r.get("n") for r in rows]
    base = _baseline(net)
    bad = [i for i, v in enumerate(net) if v is None or (base[i] is not None and v - base[i] > SPIKE_MS)]
    groups = []
    for i in bad:
        if groups and rows[i]["t"] - rows[groups[-1][-1]]["t"] <= MERGE_S:
            groups[-1].append(i)
        else:
            groups.append([i])

    router_ok, isp_ok = _answers(rows, "r"), _answers(rows, "i")
    router_base, isp_base = _baseline([r.get("r") for r in rows]), _baseline([r.get("i") for r in rows])
    traffic = [max(r.get("d") or 0, r.get("u") or 0) for r in rows]
    peak, usual = max(traffic), percentile(traffic, 50)
    moves = channel_changes(rows)
    out = []
    for g in groups:
        window = range(max(0, g[0] - 1), min(len(rows), g[-1] + 2))  # probes can miss each other by a second
        rises = [net[i] - base[i] for i in g if net[i] is not None and base[i] is not None]
        excess = max(rises) if rises else None
        mbps = max(traffic[i] for i in window)
        router_hit = _segment_hit(rows, "r", router_base, window, excess) if router_ok else None
        isp_hit = _segment_hit(rows, "i", isp_base, window, excess) if isp_ok else None
        moved = next((m for m in moves if m[0] in window), None)
        if moved and router_hit is None:
            router_hit = True  # the radio was away, whatever the router says about pings
        if mbps >= max(BUSY_MBPS, 0.5 * peak, 5 * usual):
            cause = "busy"
        elif router_hit is None:
            cause = "unknown"
        elif router_hit:
            cause = "local"
        elif isp_hit is None:
            cause = "past"
        else:
            cause = "isp" if isp_hit else "beyond"
        out.append({"start": rows[g[0]]["t"], "end": rows[g[-1]]["t"],
                    "extra_ms": round(excess, 1) if excess is not None else None,
                    "lost": sum(net[i] is None for i in g), "cause": cause, "mbps": round(mbps, 1)})
        if moved and cause == "local":
            out[-1]["channels"] = moved[1:]
        out[-1]["text"] = describe(out[-1])
    return out


def find_new_moments(rows, settled, n):
    """All moments, given the `settled` ones found in the first n rows: only the rows after those are analysed.
    shortcut: a new moment's cause is judged against the last minutes only, until the next full pass."""
    cut, last = rows[n - 1]["t"], settled[-1] if settled else None
    if last and cut - last["end"] <= MERGE_S:
        cut = last["start"]  # may still be going on: judge it again
        settled = settled[:-1]
        first = bisect_left(rows, cut, key=lambda r: r["t"])
    else:
        first = n
    tail = rows[max(0, first - BASE_ROWS - 60):]
    return settled + [m for m in find_moments(tail) if m["start"] >= cut]


def describe(m):
    size = f"+{m['extra_ms']:.0f} ms" if m["extra_ms"] is not None else ""
    lost = f"{m['lost']} lost repl{'y' if m['lost'] == 1 else 'ies'}" if m["lost"] else ""
    text = f"{' and '.join(x for x in (size, lost) if x)}, {CAUSES[m['cause']]}"
    if m.get("channels"):
        text += " (your Wi-Fi moved from channel {} to {})".format(*m["channels"])
    return text + (f" ({m['mbps']:.0f} Mbit/s)" if m["cause"] == "busy" else "")


def judge_mark(t, moments, rows):
    """What the network was doing just before the user pressed "I felt lag"."""
    near = [m for m in moments if m["end"] >= t - MARK_BEFORE_S and m["start"] <= t + MARK_AFTER_S]
    if near:
        worst = max(near, key=lambda m: (m["lost"], m["extra_ms"] or 0))
        return {"t": t, "network": True, "cause": worst["cause"], "text": f"Your connection did lag: {describe(worst)}"}
    if not any(t - MARK_BEFORE_S <= r["t"] <= t + MARK_AFTER_S for r in rows):
        return {"t": t, "network": None, "cause": None, "text": "No measurements around that moment"}
    return {"t": t, "network": False, "cause": None,
            "text": "Your connection looked fine then. Look at your FPS or the game server, which this can't see"}


def find_pattern(moments):
    """Regularly spaced lag points at something on a timer rather than a bad line."""
    starts = [m["start"] for m in moments]
    gaps = [b - a for a, b in zip(starts, starts[1:])]
    if len(gaps) < 5:
        return None
    mid = percentile(gaps, 50)
    if mid < 10 or sum(abs(g - mid) <= 0.15 * mid for g in gaps) < 0.7 * len(gaps):
        return None
    return (f"The lag comes back about every {mid:.0f} s. Something on a timer does that: Wi-Fi scanning for networks "
            f"and background sync are common ones")


def _minutes(seconds):
    m = round(seconds / 60)
    return f"{m // 60} h {m % 60:02d} min" if m >= 60 else f"{m} min" if seconds >= 90 else f"{round(seconds)} s"


def advice(by_cause, on_wifi):
    """What to try, for the most common cause. None when there is nothing useful to say."""
    top = max(by_cause, key=by_cause.get, default=None)
    if top == "local":
        return ("Try a network cable for one session, or sit closer to the router. "
                "Another device downloading looks the "
                "same from here, so ask around too" if on_wifi else
                "Check whether another device is downloading, then try another cable or router port")
    return {"busy": "Pause downloads, game updates and cloud sync before you play",
            "isp": "Nothing on this PC fixes this. Copy the report and send it to your ISP, it lists the times",
            "beyond": "This starts past your ISP, the only part of the way a relay can go around. "
                      "The heatmap on Activity "
                      "shows whether it keeps to certain hours",
            "past": "Your ISP's equipment didn't answer, so this could be your ISP or further out. "
                    "Send them the report "
                    "first, it lists the times",
            "unknown": "Your router answers pings late or not at all, so its replies can't show "
                       "whether this was the Wi-Fi. Play one "
                       "session on a cable: if the lag stays, it isn't"}.get(top)


def wifi_moves(rows, moments):
    """One sentence about channel changes during the session, or None."""
    n, felt = len(channel_changes(rows)), sum("channels" in m for m in moments)
    if not n:
        return None
    times = lambda k: "once" if k == 1 else f"{k} times"
    lag = f"and it lagged {times(felt)} while doing so" if felt else "without any lag"
    return (f"Your Wi-Fi changed channel {times(n)}, {lag}. "
            "This PC moved to another access point, or the router picked a new channel"
            + (". Sitting where one access point is clearly the closest helps, and so does a cable" if felt else ""))


def headline(moments, seconds):
    if not moments:
        return f"No lag moments in {_minutes(seconds)}"
    counts = {}
    for m in moments:
        counts[m["cause"]] = counts.get(m["cause"], 0) + 1
    top, n = max(counts.items(), key=lambda kv: kv[1])
    share = "all" if n == len(moments) else "mostly" if n > len(moments) / 2 else "most often"
    count = f"{len(moments)} lag moment{'s' if len(moments) != 1 else ''} in {_minutes(seconds)}"
    if len(moments) == 1:
        return f"{count}: {CAUSES[top]}"
    link = {"busy": "while", "unknown": "with"}.get(top, "from")
    return f"{count}, {share} {link} {CAUSES[top]}"


def _bucketed(rows, moments):
    """At most BUCKETS points for drawing: the worst value in each slice, so no spike is hidden."""
    size = max(1, -(-len(rows) // BUCKETS))
    out = []
    for k in range(0, len(rows), size):
        part = rows[k:k + size]
        def worst(key):
            return max((r[key] for r in part if r.get(key) is not None), default=None)
        t0, t1 = part[0]["t"], part[-1]["t"]
        hit = [m for m in moments if m["end"] >= t0 and m["start"] <= t1]
        out.append({"t": t0, "n": worst("n"), "r": worst("r"), "i": worst("i"), "d": worst("d"), "u": worst("u"),
                    "lost": sum(r.get("n") is None for r in part), "cause": hit[0]["cause"] if hit else None})
    return out


def analyze(header, rows, marks):
    moments = find_moments(rows)
    seconds = watched_seconds(rows)
    by_cause = {}
    for m in moments:
        by_cause[m["cause"]] = by_cause.get(m["cause"], 0) + 1
    signal = [r["w"] for r in rows if r.get("w") is not None]
    return {"id": header["id"], "app": header["app"], "started": header["started"], "target": header["target"],
            "seconds": seconds, "headline": headline(moments, seconds), "moments": moments, "by_cause": by_cause,
            "advice": advice(by_cause, bool(signal)), "wifi_moves": wifi_moves(rows, moments),
            "pattern": find_pattern(moments), "marks": [judge_mark(t, moments, rows) for t in marks],
            "stats": {k: summarize([r[c] for r in rows if c in r])
                      for k, c in (("router", "r"), ("isp", "i"), ("internet", "n"))},
            "wifi_min_pct": min(signal) if signal else None,
            "peak_down_mbps": max((r.get("d") or 0 for r in rows), default=0),
            "timeline": _bucketed(rows, moments), "method": METHOD}


# --- files ---------------------------------------------------------------------------------

def read_session(path):
    header, rows, marks = None, [], []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        try:
            e = json.loads(line)
        except json.JSONDecodeError:
            continue  # a line cut short by a crash or power loss
        if "app" in e:
            header = e
        elif "mark" in e:
            marks.append(e["mark"])
        else:
            rows.append(e)
    return header, rows, marks


@lru_cache(maxsize=8)  # with the whole timeline, so only the ones being looked at
def _analyzed(path, _mtime):
    header, rows, marks = read_session(path)
    return analyze(header, rows, marks) if header and rows else None


def load(out_dir, session_id):
    path = Path(out_dir) / f"{session_id}.jsonl"
    if not SESSION_ID.match(session_id) or not path.is_file():
        return None
    return _analyzed(str(path), path.stat().st_mtime)


@lru_cache(maxsize=256)
def _summary(path, mtime):
    s = _analyzed(path, mtime)
    return s and {**{k: v for k, v in s.items() if k not in ("timeline", "stats", "method")},
                  "typical_ms": s["stats"]["internet"]["p50"], "worst_ms": s["stats"]["internet"]["p95"]}


def recent(out_dir, skip=None, limit=30):
    """Newest sessions first, without their timelines. `skip` is the id of the one still being written."""
    paths = [p for p in sorted(Path(out_dir).glob("*.jsonl"), reverse=True) if p.stem != skip][:limit]
    return [s for s in (_summary(str(p), p.stat().st_mtime) for p in paths if SESSION_ID.match(p.stem)) if s]


# --- sampling ------------------------------------------------------------------------------

class Sampler:
    """Probes the three points at once. Built per session and again when the network changes."""

    def __init__(self, target_ip, source_ip=None):
        from tunnel import netinfo
        self.target_ip, self.source_ip = target_ip, source_ip
        route = next((r for r in netinfo.default_routes() if r.get("prefix") == "0.0.0.0/0" and r.get("ip")
                      and source_ip in (None, r["ip"])), {})
        self.gateway, self.if_index = route.get("gateway"), route.get("index")
        self.isp = None  # (ip, ttl), filled in by the trace below
        self.last_bytes = None
        self.pool = ThreadPoolExecutor(max_workers=5, thread_name_prefix="lagwatch")
        self.pool.submit(self._trace)

    def _trace(self):
        self.isp = fault.find_isp_hop(self.target_ip, self.gateway)

    def _rates(self):
        now, counters = time.perf_counter(), fault.interface_bytes(self.if_index)
        before, self.last_bytes = self.last_bytes, (now, counters)
        if not before or not counters or not before[1]:
            return None, None
        seconds = now - before[0]
        # the counters are 32-bit and wrap around
        return tuple(round(((b - a) % 2**32) * 8 / 1e6 / seconds, 2) for a, b in zip(before[1], counters))

    def sample(self, tick):
        jobs = {"n": self.pool.submit(lambda: probes.icmp_rtt(self.target_ip, 1.0, self.source_ip)[0])}
        if self.gateway:
            jobs["r"] = self.pool.submit(lambda: probes.icmp_rtt(self.gateway, 1.0, self.source_ip)[0])
        if self.isp:
            ip, ttl = self.isp
            jobs["i"] = self.pool.submit(fault.ttl_probe, self.target_ip, ttl, ip)
        radio = self.pool.submit(wifi.now)
        row = {}
        for key, job in jobs.items():
            value = job.result()
            row[key] = round(value, 1) if value is not None else None
        row["d"], row["u"] = self._rates()
        row["w"], channel = radio.result()
        if channel:
            row["c"] = channel
        return row

    def close(self):
        self.pool.shutdown(wait=False)


class LagWatch:
    """One watched session at a time, sampled in its own thread."""

    def __init__(self, out_dir, make_sampler, on_end, interval=1.0):
        self.out_dir, self.make_sampler, self.on_end, self.interval = Path(out_dir), make_sampler, on_end, interval
        self.lock = threading.RLock()
        self.app = None
        self.header, self.rows, self.marks = None, [], []
        self._settled = None, 0, []  # (session id, rows covered, their moments)
        self._stop = threading.Event()
        self._renew = threading.Event()
        self._thread = None

    def start(self, app, target_label):
        with self.lock:
            if self.app:
                return
            now = datetime.now()
            self.app = app
            self.header = {"id": now.strftime("%Y%m%d_%H%M%S"), "app": app, "target": target_label,
                           "started": now.isoformat(timespec="seconds")}
            self.rows, self.marks = [], []
            self._stop, self._t0 = threading.Event(), time.perf_counter()
            self._thread = threading.Thread(target=self._run, args=(self._stop, self.header),
                                            daemon=True, name="lagwatch")
            self._thread.start()

    def stop(self):
        with self.lock:
            thread, self.app = self._thread, None
            self._stop.set()
        if thread and thread is not threading.current_thread():
            thread.join(timeout=10)

    def writing(self):
        """Id of the session whose file is still being written, or None."""
        return self.header["id"] if self._thread and self._thread.is_alive() else None

    def network_changed(self):
        self._renew.set()

    def _run(self, stop, header):
        self.out_dir.mkdir(parents=True, exist_ok=True)
        path = self.out_dir / f"{header['id']}.jsonl"
        rows, marks = self.rows, self.marks  # this session's own: a new one gets new lists
        sampler, tick = None, 0
        with open(path, "w", encoding="utf-8", buffering=1) as f:
            f.write(json.dumps(header) + "\n")
            written_marks = 0
            while not stop.is_set():
                started = time.perf_counter()
                if started - self._t0 > (MAX_MANUAL_S if header["app"] == MANUAL else MAX_APP_S):
                    with self.lock:
                        self.app = None
                    break
                try:
                    if sampler is None or self._renew.is_set():
                        self._renew.clear()
                        if sampler:
                            sampler.close()
                        sampler = self.make_sampler()
                        started = time.perf_counter()  # building it takes seconds; keep the 1 s rhythm
                    at = round(time.perf_counter() - self._t0, 1)
                    row = {"t": at, **sampler.sample(tick)}
                except Exception as e:  # no network right now, usually: try again next second
                    if not isinstance(e, OSError):
                        logging.getLogger("aro").warning("lag watch sample failed", exc_info=True)
                    if sampler:
                        sampler.close()
                    sampler = None
                else:
                    with self.lock:
                        rows.append(row)
                    f.write(json.dumps(row) + "\n")
                    tick += 1
                with self.lock:
                    new, written_marks = marks[written_marks:], len(marks)
                for t in new:
                    f.write(json.dumps({"mark": t}) + "\n")
                stop.wait(max(0.0, self.interval - (time.perf_counter() - started)))
            for t in marks[written_marks:]:
                f.write(json.dumps({"mark": t}) + "\n")
        if sampler:
            sampler.close()
        with self.lock:
            if self.header is header:  # it is on disk now: hours of rows need not stay in memory
                self.rows, self.marks, self._settled = [], [], (None, 0, [])
        if watched_seconds(rows) < MIN_SESSION_S:
            path.unlink()  # opened and closed again: nothing worth keeping
            return
        self.on_end(analyze(header, rows, marks))

    def mark(self):
        """The user felt lag now. Judged at once from the seconds just before."""
        with self.lock:
            if not self.app:
                return None
            t = round(time.perf_counter() - self._t0, 1)
            self.marks.append(t)
            rows = self.rows[-(BASE_ROWS + 60):]
        return judge_mark(t, find_moments(rows), rows)

    def typical(self, seconds=10):
        """Median reply over the last few seconds, or None when nothing is being watched."""
        with self.lock:
            rows = self.rows[-seconds:] if self.app else []
        return percentile([r["n"] for r in rows if r.get("n") is not None], 50)

    def live(self, seconds=120):
        with self.lock:
            if not self.app:
                return {"active": False}
            rows, header = list(self.rows), dict(self.header)
            marks = list(self.marks)
        session, n, settled = self._settled
        if session != header["id"] or len(rows) - n >= SETTLE_ROWS:
            moments = find_moments(rows)
            self._settled = header["id"], len(rows), moments
        else:
            moments = find_new_moments(rows, settled, n) if n else find_moments(rows)
        first = rows[-1]["t"] - seconds if rows else 0
        return {"active": True, **header, "seconds": rows[-1]["t"] if rows else 0, "marks": marks,
                "moments": moments, "rows": [r for r in rows if r["t"] >= first],
                "typical_ms": percentile([r["n"] for r in rows if r.get("n") is not None], 50)}
