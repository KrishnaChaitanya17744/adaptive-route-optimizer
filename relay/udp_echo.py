#!/usr/bin/env python3
"""
UDP echo listener for path measurement (stdlib only, runs on the VPS and locally in tests).

Only packets that start with the ARO magic and are at most MAX_PACKET bytes are echoed,
byte-for-byte, so the reply is never larger than the request (no amplification).
A per-source token bucket caps the reply rate.

Usage:  python3 udp_echo.py --host 0.0.0.0 --port 51821
"""

import argparse
import socket
import time

MAGIC = b"ARO1"
MAX_PACKET = 1200
DEFAULT_PORT = 51821


class RateLimiter:
    """Token bucket per source IP."""

    def __init__(self, rate_pps, burst):
        self.rate, self.burst = rate_pps, burst
        self.buckets = {}  # ip -> (tokens, last_time)

    def allow(self, ip, now=None):
        now = time.monotonic() if now is None else now
        tokens, last = self.buckets.get(ip, (self.burst, now))
        tokens = min(self.burst, tokens + (now - last) * self.rate)
        allowed = tokens >= 1
        self.buckets[ip] = (tokens - 1 if allowed else tokens, now)
        if len(self.buckets) > 10000:  # bound memory under spoofed-source floods
            self.buckets.clear()
        return allowed


def handle(data, addr, limiter):
    """Return the reply for one datagram, or None to drop it."""
    if len(data) > MAX_PACKET or not data.startswith(MAGIC):
        return None
    if not limiter.allow(addr[0]):
        return None
    return data


def serve(host="0.0.0.0", port=DEFAULT_PORT, rate_pps=200, burst=400, stop_event=None, ready_event=None):
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind((host, port))
    sock.settimeout(0.5)
    limiter = RateLimiter(rate_pps, burst)
    if ready_event is not None:
        ready_event.port = sock.getsockname()[1]
        ready_event.set()
    try:
        while stop_event is None or not stop_event.is_set():
            try:
                data, addr = sock.recvfrom(2048)
            except socket.timeout:
                continue
            except ConnectionResetError:  # Windows reports ICMP port-unreachable this way
                continue
            reply = handle(data, addr, limiter)
            if reply is not None:
                sock.sendto(reply, addr)
    finally:
        sock.close()


def main():
    parser = argparse.ArgumentParser(description="ARO UDP echo listener")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--rate", type=int, default=200, help="max replies per second per source IP")
    args = parser.parse_args()
    print(f"UDP echo listening on {args.host}:{args.port} (max {args.rate} pps/source)", flush=True)
    try:
        serve(args.host, args.port, rate_pps=args.rate, burst=args.rate * 2)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
