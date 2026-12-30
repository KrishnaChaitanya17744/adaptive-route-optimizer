# Results

Only measured numbers go here, each with its date, network, method and target. Nothing is estimated or rounded up.
Sections marked *pending* have no data yet.

## Verified so far (2026-12-20, home Wi-Fi, Mumbai region)

| What | Method | Target | Result | Notes |
|---|---|---|---|---|
| Direct RTT to the Cloudflare edge | TCP handshake :443, 5 probes | 1.1.1.1 | p50 ≈ 15–16 ms | Single short runs while developing; not a baseline |
| Direct RTT to the Google edge | TCP handshake :443, 5 probes | 8.8.8.8 | p50 ≈ 20–21 ms | Same |
| Direct RTT to the Cloudflare edge | ICMP, 5 probes | 1.1.1.1 | p50 ≈ 16 ms | Same |

Owner-reported in-game Valorant ping (Mumbai): about 28–30 ms on Wi-Fi, about 50 ms on a phone hotspot. This is not yet compared
against the tool's measurements.

## Baseline (direct path), *pending*

24–48 h on Wi-Fi and on hotspot (MANUAL_TESTS T6). Per target: p50, p95, jitter, no-reply %, worst hour.

## Measured vs in-game ping, *pending*

5+ matches (T7). Table: match, time, in-game ping, game anchor p50 and p95, difference.

## The server's side of the relay (2026-12-30, GitHub's Ubuntu 22.04 and 24.04 machines)

`scripts/vps_setup.sh` ran for real, with another Linux network as the PC. The tunnel, UDP echo, probe agent, internet access and
a big download worked, also after the services and firewall were restarted; the PC's side came back by itself in 17 s.
It found one fault, now fixed: on Ubuntu 24.04 the probe agent wasn't allowed to ping.
This says nothing about whether a relay helps a game, or about the Windows side.

## Relay vs direct, *pending a VPS*

A week in Suggest mode (T13). Per target and network: direct vs relay p50 / p95 / jitter / loss, how many switches
were recommended, and whether the relay helped. "It didn't help" is a valid result.

## Spikes

| Spike | Result |
|---|---|
| S4 icmplib without admin on Windows 11 | **Works** (`privileged=False`), including `source=` binding. Traceroute without admin returns only the final hop. |
| S1 source-IP binding with the tunnel up | *pending a VPS* (T9) |
| S2 `0/1 + 128/1` and the kill switch | *pending a VPS* (T11) |
| S3 live AllowedIPs/route changes | *pending a VPS* (T10) |
| S5 pktmon finds the game's UDP server | *pending a match* (T5) |
| S6 do game servers answer ICMP | *pending a match* (T5; the discovery step reports it) |
| S7 IPv6 on hotspot / ISP | *pending*; `windows_check.ps1` reports an IPv6 default route if one exists |
| S8 does the relay help at all | *pending a VPS* (T13) |
