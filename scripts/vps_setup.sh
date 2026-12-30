#!/usr/bin/env bash
#
# Adaptive Route Optimizer - VPS relay setup (Ubuntu 22.04 / 24.04, run as root).
# Safe to re-run: keeps server keys and existing peers, never duplicates rules.
#
#   sudo bash vps_setup.sh [CLIENT_PUBLIC_KEY]
#
# Installs WireGuard (wg0, 10.8.0.1/24, UDP 51820) with NAT for the client, plus two small
# services reachable only through the tunnel:
#   aro-echo   UDP echo listener (10.8.0.1:51821) - measures the relay leg (RTT/jitter/loss)
#   aro-agent  probe agent      (10.8.0.1:51822) - measures VPS -> target for estimates
# Expects udp_echo.py and probe_agent.py next to this script (deploy_vps.ps1 uploads them).
# Prints machine-readable SERVER_PUBLIC_KEY= / SERVER_ENDPOINT= lines at the end.
#
# Cloud firewall: you must ALSO allow UDP 51820 inbound in the provider's console
# (Oracle: VCN -> Security List -> Ingress rule). This script cannot do that.

set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

WG_PORT="${WG_PORT:-51820}"
ECHO_PORT="${ECHO_PORT:-51821}"
AGENT_PORT="${AGENT_PORT:-51822}"
SERVER_TUN_IP="10.8.0.1"
TUN_SUBNET="10.8.0.0/24"
CLIENT_TUN_IP="${CLIENT_TUN_IP:-10.8.0.2}"
CLIENT_KEY="${1:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WG_DIR=/etc/wireguard
CONF="$WG_DIR/wg0.conf"

die() { echo "[!] $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

[ "$(id -u)" -eq 0 ] || die "run as root: sudo bash $0 [CLIENT_PUBLIC_KEY]"
if [ -n "$CLIENT_KEY" ] && ! [[ "$CLIENT_KEY" =~ ^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$ ]]; then
    die "CLIENT_PUBLIC_KEY does not look like a WireGuard key"
fi

step "Installing packages"
echo "iptables-persistent iptables-persistent/autosave_v4 boolean false" | debconf-set-selections
echo "iptables-persistent iptables-persistent/autosave_v6 boolean false" | debconf-set-selections
apt-get update -qq
apt-get install -y -qq wireguard wireguard-tools iptables iptables-persistent python3 curl iputils-ping >/dev/null

step "Server keys"
install -d -m 700 "$WG_DIR"
if [ ! -s "$WG_DIR/server_private.key" ]; then
    (umask 077; wg genkey > "$WG_DIR/server_private.key")
    echo "    generated new server keypair"
else
    echo "    keeping existing server keypair"
fi
wg pubkey < "$WG_DIR/server_private.key" > "$WG_DIR/server_public.key"
SERVER_PRIVATE="$(cat "$WG_DIR/server_private.key")"
SERVER_PUBLIC="$(cat "$WG_DIR/server_public.key")"

step "Network facts"
IFACE="$(ip -4 route show default | awk '{print $5; exit}')"
[ -n "$IFACE" ] || die "could not detect the default network interface (ip -4 route show default)"
PUBLIC_IP="$(curl -4fsS --max-time 5 https://api.ipify.org || curl -4fsS --max-time 5 https://ifconfig.me || true)"
if ! [[ "$PUBLIC_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    PUBLIC_IP="$(ip -4 -o addr show "$IFACE" | awk '{print $4}' | cut -d/ -f1 | head -n1)"
    echo "    public-IP lookup failed; using interface address $PUBLIC_IP (behind NAT? use the console's public IP)"
fi
echo "    interface $IFACE, public IP $PUBLIC_IP"

step "IP forwarding (persistent, idempotent)"
cat > /etc/sysctl.d/99-aro-wireguard.conf <<EOF
net.ipv4.ip_forward=1
# lets the probe agent ping without root; Ubuntu 24.04 servers don't allow it by themselves
net.ipv4.ping_group_range=0 2147483647
EOF
sysctl -q --system

step "WireGuard config"
PEERS=""
if [ -f "$CONF" ]; then
    PEERS="$(awk '/^\[Peer\]/{p=1} p' "$CONF")"   # keep existing peers on re-run
fi
umask 077
cat > "$CONF.new" <<EOF
[Interface]
Address = ${SERVER_TUN_IP}/24
ListenPort = ${WG_PORT}
PrivateKey = ${SERVER_PRIVATE}
# -I inserts before the provider's REJECT rules (Oracle images ship them); -D removes on down.
PostUp = iptables -I FORWARD 1 -i wg0 -j ACCEPT
PostUp = iptables -I FORWARD 1 -o wg0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
PostUp = iptables -t nat -I POSTROUTING 1 -s ${TUN_SUBNET} -o ${IFACE} -j MASQUERADE
PostUp = iptables -t mangle -I FORWARD 1 -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
PostDown = iptables -D FORWARD -i wg0 -j ACCEPT
PostDown = iptables -D FORWARD -o wg0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
PostDown = iptables -t nat -D POSTROUTING -s ${TUN_SUBNET} -o ${IFACE} -j MASQUERADE
PostDown = iptables -t mangle -D FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
EOF
if [ -n "$PEERS" ]; then printf '\n%s\n' "$PEERS" >> "$CONF.new"; fi
if [ -n "$CLIENT_KEY" ] && ! grep -q "PublicKey = ${CLIENT_KEY}" "$CONF.new"; then
    printf '\n[Peer]\n# Windows client (Adaptive Route Optimizer)\nPublicKey = %s\nAllowedIPs = %s/32\n' \
        "$CLIENT_KEY" "$CLIENT_TUN_IP" >> "$CONF.new"
    echo "    added client peer"
fi
mv "$CONF.new" "$CONF"
chmod 600 "$CONF"

step "Host firewall (iptables INPUT, persistent)"
ensure_rule() { iptables -C "$@" 2>/dev/null || iptables -I "$@"; }
ensure_rule INPUT -p udp --dport "$WG_PORT" -j ACCEPT
ensure_rule INPUT -i wg0 -p udp -m multiport --dports "${ECHO_PORT},${AGENT_PORT}" -j ACCEPT
netfilter-persistent save >/dev/null
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
    ufw allow "${WG_PORT}/udp" >/dev/null   # ufw is already active (SSH rules exist); we never enable it
    echo "    ufw is active - allowed ${WG_PORT}/udp"
fi

step "Starting WireGuard"
systemctl enable wg-quick@wg0 >/dev/null 2>&1
if ip link show wg0 >/dev/null 2>&1; then
    wg syncconf wg0 <(wg-quick strip wg0)   # apply peer changes without dropping the tunnel
else
    systemctl start wg-quick@wg0
fi

step "Measurement services"
install -d /opt/aro
for f in udp_echo.py probe_agent.py; do
    [ -f "$SCRIPT_DIR/$f" ] || die "$f not found next to this script"
    install -m 644 "$SCRIPT_DIR/$f" "/opt/aro/$f"
done
cat > /etc/systemd/system/aro-echo.service <<EOF
[Unit]
Description=ARO UDP echo listener (tunnel only)
After=wg-quick@wg0.service
Requires=wg-quick@wg0.service

[Service]
ExecStart=/usr/bin/python3 /opt/aro/udp_echo.py --host ${SERVER_TUN_IP} --port ${ECHO_PORT}
DynamicUser=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/aro-agent.service <<EOF
[Unit]
Description=ARO probe agent (tunnel only)
After=wg-quick@wg0.service
Requires=wg-quick@wg0.service

[Service]
ExecStart=/usr/bin/python3 /opt/aro/probe_agent.py --host ${SERVER_TUN_IP} --port ${AGENT_PORT} --subnet ${TUN_SUBNET}
DynamicUser=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable aro-echo aro-agent >/dev/null 2>&1
systemctl restart aro-echo aro-agent

step "Status"
wg show wg0 | sed 's/^/    /'
systemctl is-active --quiet aro-echo && echo "    aro-echo: active" || echo "    aro-echo: NOT active (journalctl -u aro-echo)"
systemctl is-active --quiet aro-agent && echo "    aro-agent: active" || echo "    aro-agent: NOT active (journalctl -u aro-agent)"

echo
echo "SERVER_PUBLIC_KEY=${SERVER_PUBLIC}"
echo "SERVER_ENDPOINT=${PUBLIC_IP}:${WG_PORT}"
echo
echo "Reminder: allow UDP ${WG_PORT} inbound in your cloud provider's firewall (Oracle: VCN Security List)."
