# Measurement methodology

Every number the tool shows names its method and its target. This page defines them.

## Probe methods

| Method | What is timed | "No reply" means | Notes |
|---|---|---|---|
| **TCP handshake** | `connect()` to host:port until the SYN/ACK | the connection failed or timed out (*not* packet loss) | Works without admin. Includes the server's accept latency, which is tiny for CDN edges. |
| **ICMP ping** | echo request → echo reply (icmplib, unprivileged) | no echo reply in time | Many game servers ignore ICMP; routers may deprioritise it. |
| **UDP echo** | packet to our own echo server (`ARO1`, run id, sequence number, ns timestamp) → same packet back | the packet was lost (either direction) | Only used against our relay. Gives real loss and reordering. |

Probes on the **direct** path bind their socket to the physical NIC's IPv4 address. Probes on the **tunnel** path
are real when the tunnel carries the target. Otherwise they are an **estimate**: the client→relay UDP-echo RTT
plus the relay→target RTT measured on the VPS, with samples paired one to one. Estimates are flagged
(`estimated: true`, hollow dots in the UI) and must never be presented as measured.

## Statistics (per target, per cycle; `telemetry/stats.py`)

- **Typical (p50):** median RTT of the successful samples.
- **Worst 5% (p95):** 95th percentile, linear interpolation.
- **Jitter:** mean absolute difference between consecutive successful samples. This is in the spirit of RFC 3550's
  interarrival jitter, without its 1/16 smoothing.
- **No reply %:** failed probes ÷ probes sent. For TCP this counts connection failures.

### Per path (what the engine compares; `summarize_series`)

A path is measured against several targets. Each target is summarised on its own first (its samples across the
window), then the per-target figures are averaged. Pooling raw samples would count the gap between two targets
(Cloudflare ~15 ms, Google ~19 ms) as jitter and mix their p95s; fixed 2026-12-21.

A target with **zero** replies in a cycle is left out of that cycle's comparison while another target on the same
path answers (it is a dead or blocking host, not path loss) and is listed in the cycle's `excluded_targets`.
If every target fails, all stay in: that is a real outage.

When the direct source address changes (Wi-Fi ↔ hotspot), both windows are cleared and a `network_change` event is
logged, so samples from two networks are never mixed.

### Alerts

When the path in use crosses the critical limits (jitter or failure %, same as below), one `alert` event is logged
(and a notification shown if enabled), and one more when it recovers. This works without a relay.

### Session report (`monitor/report.py`)

Per target and path, from raw samples: p50/p95/p99, failures, and spikes (a sample more than the critical jitter
limit, default 20 ms, above that target's median). The 15-minute strip marks a block "probes lost" at ≥ 1% failures
and "spiky" at ≥ 5% spike samples.

### Bufferbloat (`telemetry/bufferbloat.py`, opt-in)

20 ICMP pings to 1.1.1.1 with the line idle, then pings while 4 connections download from Cloudflare's speed-test
endpoint for ~12 s (cap 150 MB), then while 4 connections upload for ~10 s (cap 50 MB). Grade from the worse direction's rise in median: A < 5 ms, B < 30, C < 100, D above. A worst-5% rise over
50 ms is called out on A/B grades. If no ping gets through in one direction, the grade is D. Other traffic on the network skews it. Never runs on its own.

### Lag watch (`engine/watch.py`)

Once a second, at the same moment: an ICMP ping to the router, a TTL-limited probe to the first ISP hop (1 ms resolution) and
an ICMP ping to the internet target. Also this PC's bytes per second on that adapter and, every 10 s, the Wi-Fi signal
(read as dBm; -100 dBm is 0% and -50 dBm is 100%, so it can differ from Windows' own figure by a few points).
Time the PC spent asleep doesn't count as watched. After 6 hours an app that is still open gets a new session.

"What to try" is fixed advice for the session's most common cause. "Lag moments an hour, the time before" compares two
sessions of at least 10 minutes each; two evenings differ for many reasons, so it is a hint, not proof that a change helped.

A session begins when a program from an installed game's folder is running (`discovery/games.py`), or a protected app. The
"typical" ping on the Apps page is the median over that game's sessions of the round trip to the internet target, not the
ping the game shows.

A lag moment is a reply more than 20 ms above the median of the last two minutes, or no reply; bad seconds within 3 s of
each other are one moment. Its cause is the first rule that fits: this PC was moving at least 10 Mbit/s and unusually much for
this session ("busy"); the router lagged too ("Wi-Fi or router"); the ISP hop lagged too ("ISP"); otherwise past the ISP. A
hop is never blamed when it skips far more probes than the internet target does (20 points), or answers more than 5 ms later than
that target in over 10% of the seconds: then its own replies are slow, not the way through it. Without a usable router the
cause is "source unclear". "I felt lag" looks at the 20 s before the press.

It can't see the game server, FPS or other devices' traffic; another device's download shows up as "Wi-Fi or router". It
doesn't name the app using the line: Windows' per-process counters missed most of a test download (0.1 of 16 MB), so a
name would have been a guess.

The Wi-Fi channel is noted every second (no scan, no location access). When it changes during a lag moment, the moment says so.
A change means this PC moved to another access point or the router picked a new channel. A move between two access points on
the same channel goes unnoticed.

### Ready to play (`telemetry/ready.py`)

30 ICMP pings each to the router and to 1.1.1.1, four a second, plus what this PC moved in that time and the Wi-Fi signal. Not
ready means: 10 Mbit/s or more in use, a signal under 40%, two or more lost replies, or a worst 5% more than 20 ms above typical.

### What would fix your lag (`engine/fixes.py`)

Counts the lag moments of the newest 100 lag watch sessions by where each started, and gives every fix the moments it could remove.
"Up to" adds moments whose cause wasn't clear. It is a ceiling: a relay that takes another route may still avoid none of them. Nothing is
ranked before an hour of watching and 10 lag moments. A relay is "not worth paying for" when it could have avoided under a quarter of
them at best, and "worth trying" when at least half started past the ISP. Those two limits are judgement calls.

### UDP check (`telemetry/udp.py`)

40 STUN requests and 40 ICMP pings each to Cloudflare and Google, at the same moments, each request from a fresh port. UDP only counts as better or
worse than ping by the strict rule of "test a change", so on a restless line small differences stay unnoticed. The servers may skip
requests, so an unanswered one isn't proof of loss. The address in the replies is ignored and never kept. It can't tell whether
UDP port 51820 is open, or how your game's own servers are reached.

### Wi-Fi check (`telemetry/wifi.py`)

25 ICMP pings each to the router and to 1.1.1.1, then one Windows scan. Channel, width, number of devices and "channel busy" come from what
access points announce (the BSS Load element); many don't announce their load, and then the app says so. Another access point
counts as sharing your channel when its frequencies overlap yours and it is at least -82 dBm; several networks from one box
count once, recognised by their near-identical addresses. Weak is under -70 dBm, crowded is busy 50% of the time or 3 others
sharing. These limits are rules of thumb. Widths on 6 GHz aren't read and are drawn as 20 MHz. Windows treats the list as
location data; it is shown once and not saved or sent.

### Server scout (`telemetry/scout.py`), connection comparison (`telemetry/links.py`), heatmap (`monitor/heatmap.py`)

Scout: 20 TCP handshakes per region to a provider-run public address there, all regions in the same rounds, sorted by p95. It
covers only PC to relay, not relay to game server. Comparison: 20 TCP handshakes per connection in the same seconds, bound
to each connection's address; a ping with TTL 1 checks that the probes really leave through that connection's router. Heatmap:
share of direct probes per hour that failed or were more than the critical jitter limit above that target's median for the
day; hours need 60 probes, and "usually best/worst" needs the same hour on 3 days.

### Test a change (`telemetry/trial.py`)

60 ICMP pings to the router and to 1.1.1.1 at the same moments, about 20 s, cut into 5 parts. The average counts a lost reply as
1000 ms. Two tests count as different only when every part of one beats every part of the other; if nothing had changed that
would happen about once in 126 comparisons (2 of the 252 ways to split ten parts). Every test is compared with the first. It
can't tell your change apart from a change in the line at the same time, so the app suggests repeating the first test at the end.

### Every stop on the way (`telemetry/route.py`)

10 ICMP echoes per distance (TTL), 1 ms resolution. Routers may answer slowly while passing traffic on at full speed, so a stop's
delay is the lowest median from that stop to the end, and a bar shows only what a stop adds to the one before. Private addresses
count as your home until the route has left it, then as your ISP's. Loss per stop isn't shown: many echoes at once make routers
skip some on purpose.

### Fault localisation (`telemetry/fault.py`)

`tracert -d` finds the router and the first hop outside your private network block. Then 20 rounds, all three timed
at the same moment in each: an ICMP ping to the router; a TTL-limited probe to the ISP hop via Windows `IcmpSendEcho` (ISP
routers often ignore pings but send "time expired"; 1 ms resolution, like tracert); the profile's first anchor. The first segment that
is bad *and stays bad after it* is blamed, because routers may answer slowly on purpose. A bad hop that
answers later than what lies behind it can't be judged; if that hides where the trouble starts, the result is "unclear". Wi-Fi signal under 40% is
blamed on the local network. Indicative, not exact.

## Decision score (`engine/route_engine.py`)

```
score = p95 × w_latency + jitter × w_jitter + failure% × loss_scale × w_loss    (lower is better)
```

These are computed over the cycles in the last `window_s` (default 300 s). Switching needs all of these:

- at least `min_samples` cycles on both routes, each newer than `stale_after_s`;
- no switch within `cooldown_s`;
- the alternate's score at least `switch_advantage_pct` (15%) better, **or** the current route is critical
  (jitter > 20 ms or failure > 2%) while the alternate is healthier.

If both routes are degraded, nothing changes and the event is reported.

## Targets

Profiles in `config/profiles.json` give each target a role:

- **anchor:** a stable, well-connected host used to compare paths. CDN anycast edges (1.1.1.1, 8.8.8.8) answer from
  the nearest point of presence. They are good for spotting local Wi-Fi/ISP trouble, but they are **not** game servers.
- **app_endpoint:** a server the app really uses, found with discovery. If it ignores probes, it is kept with
  `measure: false` (routing only), and the last router that answers traceroute is measured in its place.
- **relay:** the VPS's tunnel IP (UDP echo).

## Known limits

- Probes measure the network path, not the game's tick or processing time. In-game ping can differ by a few ms.
- One cycle is a short burst (5 probes per target by default). Trends need many cycles.
- No accuracy claim against in-game ping is made until it has been compared over real matches
  (see [MANUAL_TESTS.md](MANUAL_TESTS.md) T7 and [RESULTS.md](RESULTS.md)).
