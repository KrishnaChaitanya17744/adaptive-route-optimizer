#!/usr/bin/env bash
#
# Tries vps_setup.sh for real, on a throwaway Ubuntu server (GitHub's machines, see .github/workflows/relay.yml).
# DON'T run it on a server you want to keep: it changes the firewall.
#
# A network namespace plays the Windows PC. It has no internet of its own, so whatever it reaches, it reaches
# through the relay. The firewall first gets the REJECT rules that Oracle's images come with.
#
#   sudo bash scripts/test_vps_setup.sh PYTHON      (a Python that has requirements.txt installed)

set -euo pipefail
PY="${1:?which Python?}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
T="$(mktemp -d)"
ok() { echo "ok    $*"; }
bad() { echo "FAIL  $*"; wg show || true; iptables -S || true; journalctl -u aro-echo -u aro-agent -n 20 --no-pager || true; exit 1; }
pc() { ip netns exec pc "$@"; }

for chain in INPUT FORWARD; do iptables -A $chain -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT; done
iptables -A INPUT -i lo -j ACCEPT
iptables -A INPUT -p tcp --dport 22 -j ACCEPT
for chain in INPUT FORWARD; do iptables -A $chain -j REJECT --reject-with icmp-host-prohibited; done

ip netns add pc
ip link add to-pc type veth peer name eth0 netns pc
ip addr add 192.168.77.1/30 dev to-pc
ip link set to-pc up
pc ip addr add 192.168.77.2/30 dev eth0
pc ip link set eth0 up
pc ip link set lo up
mkdir -p /etc/netns/pc
echo "nameserver 1.1.1.1" > /etc/netns/pc/resolv.conf

# the same upload as deploy_vps.ps1
mkdir "$T/aro"
cp scripts/vps_setup.sh relay/udp_echo.py relay/probe_agent.py "$T/aro/"
bash "$T/aro/vps_setup.sh" > "$T/first.log" 2>&1 || { cat "$T/first.log"; bad "setup without a key"; }
umask 077
wg genkey > "$T/private"
bash "$T/aro/vps_setup.sh" "$(wg pubkey < "$T/private")" > "$T/out.log" 2>&1 || { cat "$T/out.log"; bad "setup"; }
SERVER_KEY="$(sed -n 's/^SERVER_PUBLIC_KEY=//p' "$T/out.log")"
PUBLIC_IP="$(sed -n 's/^SERVER_ENDPOINT=\(.*\):51820$/\1/p' "$T/out.log")"
[ "${#SERVER_KEY}" = 44 ] && [ -n "$PUBLIC_IP" ] || bad "no key or address at the end of the setup"
[ "$(sed -n 's/^SERVER_PUBLIC_KEY=//p' "$T/first.log")" = "$SERVER_KEY" ] || bad "a second run changed the server's key"
ok "setup runs, and a second run keeps the key"

# the PC's side, from the config the app itself writes
"$PY" - "$T/private" "$SERVER_KEY" > "$T/wgpc.conf" <<'P'
import sys
from core import config
from tunnel import wgconf
s = {**config.DEFAULT_SETTINGS, "routing_mode": "full", "server_endpoint": "192.168.77.1:51820", "server_public_key": sys.argv[2]}
print(wgconf.client_conf(s, open(sys.argv[1]).read().strip()))
P
ip link add wgpc type wireguard
ip link set wgpc netns pc
wg-quick strip "$T/wgpc.conf" > "$T/stripped.conf"
pc wg setconf wgpc "$T/stripped.conf"
pc ip addr add 10.8.0.2/32 dev wgpc
pc ip link set wgpc mtu "$(sed -n 's/^MTU = //p' "$T/wgpc.conf")" up
for net in 0.0.0.0/1 128.0.0.0/1; do pc ip route add $net dev wgpc; done

try_everything() {
    pc "$PY" - <<'P' || bad "$1: the measuring services don't answer"
from telemetry import probes
got, _ = probes.udp_echo_series("10.8.0.1", 51821, count=50)
assert sum(x is not None for x in got) >= 49, got
r = probes.agent_query("10.8.0.1", 51822, "1.1.1.1", "tcp", 443, count=3)
print("      from the server to 1.1.1.1:", r, "ms")
assert any(isinstance(x, float) for x in r), r
P
    local seen
    seen="$(pc curl -4fsS --max-time 15 --retry 3 https://api.ipify.org)" || bad "$1: no internet through the relay"
    [ "$seen" = "$PUBLIC_IP" ] || bad "$1: the internet sees $seen, not the server"
    pc curl -fsSL --max-time 60 -o "$T/big" https://codeload.github.com/git/git/tar.gz/refs/tags/v2.47.0 || bad "$1: a big download stalls"
    [ "$(stat -c %s "$T/big")" -gt 5000000 ] || bad "$1: the big download is cut short"
    ok "$1: UDP echo, probe agent, internet and a big download all work through the relay"
}
try_everything "first use"

# only WireGuard may be reachable from outside
"$PY" - <<'P' && ok "the measuring services are closed to the outside" || bad "a measuring service answers outside the tunnel"
import subprocess
out = subprocess.run(["ss", "-Hlun"], capture_output=True, text=True, check=True).stdout
seen = [line.split()[3] for line in out.splitlines() if line.split()[3].endswith((":51821", ":51822"))]
assert sorted(seen) == ["10.8.0.1:51821", "10.8.0.1:51822"], seen
P

# the agent has to be able to ping with the few rights it has
systemd-run --quiet --wait --pipe -p DynamicUser=yes -p NoNewPrivileges=yes ping -c1 -W2 127.0.0.1 > /dev/null || bad "the probe agent can't ping"
ok "the probe agent may ping"

# what a restart of the server does: rules gone, then everything that is enabled comes back
for unit in wg-quick@wg0 aro-echo aro-agent netfilter-persistent; do
    systemctl is-enabled --quiet $unit || bad "$unit doesn't start with the server"
done
systemctl stop aro-echo aro-agent wg-quick@wg0
iptables -F; iptables -t nat -F; iptables -t mangle -F
sysctl -qw net.ipv4.ip_forward=0
sysctl -q --system
netfilter-persistent start > /dev/null 2>&1
systemctl start wg-quick@wg0 aro-echo aro-agent
# WireGuard on the PC takes about 15 seconds to notice that the server has forgotten it
pc "$PY" - <<'P' || bad "the tunnel doesn't come back by itself"
import time
from telemetry import probes
start = time.monotonic()
while not any(x is not None for x in probes.udp_echo_series("10.8.0.1", 51821, count=5)[0]):
    assert time.monotonic() - start < 60, "no answer for a minute"
print(f"      the tunnel is back after {time.monotonic() - start:.0f} s")
P
try_everything "after a restart"
echo PASSED
