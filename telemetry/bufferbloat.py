"""
Bufferbloat check: how much does latency rise while your connection is busy?

  python -m telemetry.bufferbloat           # about 30 s, moves up to ~200 MB

Opt-in only: it moves real data (costly on a metered hotspot). Steps:
  1. 20 ICMP pings to 1.1.1.1 with the line idle.
  2. Downloads from Cloudflare's public speed-test endpoint on 4 connections for ~12 s,
     pinging the same way meanwhile.
  3. The same while uploading for ~10 s (what a cloud backup or a stream does to your line).
  4. Reports the rise in median and worst-5% latency, and the rates reached. The grade follows the
     worse direction's median rise; a worst-5% rise over 50 ms is called out separately (spikes).
Anything else using the network during the test skews it.
"""

import sys
import threading
import time
import urllib.request
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from telemetry.probes import icmp_rtt
from telemetry.stats import summarize

PING_HOST = "1.1.1.1"
LOAD_URL = "https://speed.cloudflare.com/__down?bytes=50000000"
STREAMS = 4
LOAD_S = 12.0
BYTE_CAP = 150_000_000
UPLOAD_URL = "https://speed.cloudflare.com/__up"
UPLOAD_CHUNK = 1_000_000
UPLOAD_S = 10.0
UPLOAD_CAP = 50_000_000
HEADERS = {"User-Agent": "speed-check", "Content-Type": "application/octet-stream"}
SPIKE_RISE_MS = 50  # a worst-5% rise above this is called out even when the median barely moves
METHOD = (f"ICMP pings to {PING_HOST} idle, then while downloading ({LOAD_S:g} s) and uploading ({UPLOAD_S:g} s) on "
          f"{STREAMS} connections with Cloudflare's speed-test endpoint. Other traffic on your network skews it")


def grade(extra_ms):
    """Rise in median latency under load -> (letter, sentence)."""
    if extra_ms is None:
        return "?", "Couldn't measure: no ping replies"
    for limit, letter, text in ((5, "A", "No bufferbloat: latency barely moves when the line is busy"),
                                (30, "B", "Mild bufferbloat: noticeable only when the line is busy while you play"),
                                (100, "C", "Bufferbloat: a busy line will cause lag spikes"),
                                (float("inf"), "D", "Severe bufferbloat: a busy line makes games and calls lag badly")):
        if extra_ms < limit:
            return letter, text


def _pings(n, stop=None):
    out = []
    for _ in range(n):
        if stop is not None and stop.is_set():
            break
        out.append(icmp_rtt(PING_HOST, 1.0)[0])
        time.sleep(0.2)
    return out


def _download(count, stop):
    req = urllib.request.Request(LOAD_URL, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=10) as r:
        while not stop.is_set():
            chunk = r.read(65536)
            if not chunk:
                break
            count(len(chunk))


def _upload(count, stop):
    req = urllib.request.Request(UPLOAD_URL, data=bytes(UPLOAD_CHUNK), headers=HEADERS)
    urllib.request.urlopen(req, timeout=10).close()
    count(UPLOAD_CHUNK)


def _under_load(transfer, seconds, cap):
    """Ping while `transfer` keeps the line busy on STREAMS connections -> (summary, Mbit/s, MB)."""
    got, lock, stop = [0], threading.Lock(), threading.Event()

    def count(n):
        with lock:
            got[0] += n
            if got[0] >= cap:
                stop.set()

    def work():
        while not stop.is_set():
            try:
                transfer(count, stop)
            except OSError:
                time.sleep(0.5)

    workers = [threading.Thread(target=work, daemon=True) for _ in range(STREAMS)]
    start = time.perf_counter()
    for w in workers:
        w.start()
    time.sleep(2.0)  # let the transfers ramp up before measuring
    samples = []
    while time.perf_counter() - start < seconds and not stop.is_set():
        samples.append(icmp_rtt(PING_HOST, 1.0)[0])
        time.sleep(0.2)
    stop.set()
    elapsed = time.perf_counter() - start
    for w in workers:
        w.join(timeout=3)
    return summarize(samples), round(got[0] * 8 / elapsed / 1e6, 1), round(got[0] / 1e6)


def verdict(idle, loads):
    """Grade the worse of the two directions. loads: [("downloading", summary), ("uploading", summary)]."""
    def rise(s, key):
        return round(s[key] - idle[key], 1) if s[key] is not None and idle[key] is not None else None

    if idle["p50"] is not None:
        for name, s in loads:
            if s["sent"] and s["p50"] is None:
                return "D", f"No ping got through while {name}, so any game or call would drop", None, None
    rises = [(rise(s, "p50"), rise(s, "p95"), name) for name, s in loads]
    known = [r for r in rises if r[0] is not None]
    if not known:
        return (*grade(None), None, None)
    extra, extra95, name = max(known)
    letter, sentence = grade(extra)
    if letter not in ("A", "B"):
        sentence += f". It is worst while {name}"
    else:
        p95, spiky = max((r[1], r[2]) for r in known)
        if p95 > SPIKE_RISE_MS:
            sentence += f". But the worst 5% rose by {p95:g} ms, so expect lag spikes while {spiky}"
    return letter, sentence, extra, extra95


def run():
    idle = summarize(_pings(20))
    down, down_mbps, down_mb = _under_load(_download, LOAD_S, BYTE_CAP)
    time.sleep(1.5)  # let the router's queue drain
    up, up_mbps, up_mb = _under_load(_upload, UPLOAD_S, UPLOAD_CAP)
    letter, sentence, extra, extra95 = verdict(idle, [("downloading", down), ("uploading", up)])
    return {"grade": letter, "summary": sentence, "idle": idle, "loaded": down, "upload": up, "extra_p50_ms": extra,
            "extra_p95_ms": extra95, "download_mbps": down_mbps, "downloaded_mb": down_mb,
            "upload_mbps": up_mbps, "uploaded_mb": up_mb, "method": METHOD}


if __name__ == "__main__":
    print("Moves up to ~200 MB to load your connection. Ctrl+C to cancel.")
    r = run()
    print(f"Grade {r['grade']}: {r['summary']}")
    print(f"  idle   p50 {r['idle']['p50']} ms  p95 {r['idle']['p95']} ms")
    print(f"  down   p50 {r['loaded']['p50']} ms  p95 {r['loaded']['p95']} ms  "
          f"{r['download_mbps']} Mbit/s, {r['downloaded_mb']} MB")
    print(f"  up     p50 {r['upload']['p50']} ms  p95 {r['upload']['p95']} ms  "
          f"{r['upload_mbps']} Mbit/s, {r['uploaded_mb']} MB")
    print(f"  method: {r['method']}")
