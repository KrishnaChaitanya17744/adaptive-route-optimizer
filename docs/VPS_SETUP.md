# Setting up the relay VPS (beginner guide)

The relay is a small Linux server you rent. Your PC connects to it with WireGuard, and traffic you choose
leaves the internet from there instead of from your home connection. This only helps if the VPS's route to
the game or app servers is steadier than yours. The app measures this and tells you.

**First, is it worth it?** Play for an hour or more with Lag watch running, then open **Relay**. "What would fix your lag" shows
how many of your lag moments a relay could have avoided at best. **Test UDP** on the same page shows whether your network lets
that kind of traffic out at all. A relay can't work where UDP is blocked.

**What to get** (looked up 2026-12-29, check before paying). The smallest size is enough: 1 vCPU, 0.5–1 GB of memory, a public
IPv4 address, Ubuntu 24.04, SSH access.

1. **Azure for Students:** $100 credit for 12 months and no card, with a college email. Each student account may only use about
   five regions, and they differ per person. Look yours up before anything else: Azure portal, **Policy**, **Assignments**, "Allowed resource
   deployment regions", Parameters. It is only useful here if **Central India** or **South India** is on that list.
2. **AWS Lightsail, Mumbai:** $5 a month with IPv4 (the $3.50 plan has no IPv4). Delete it after a month if it doesn't help. Needs a card.
3. **OVHcloud VPS-1, Mumbai:** listed from ₹420 a month plus GST. Check the price for Mumbai and the minimum term at checkout.
4. **Oracle Cloud "Always Free":** ₹0, but signing up needs a card, Mumbai often has no room, and idle servers can be taken back.

**Region:** as close as possible to the servers you care about. For Valorant/CS2 in India, that means Mumbai or Hyderabad.

## 1. Create the server

1. Create an account with the provider.
2. Create an instance:
   - **Ubuntu 22.04 or 24.04**, smallest size;
   - region Mumbai or Hyderabad;
   - a public IPv4 address.
3. **SSH key.** Create one on your PC first, in PowerShell:
   ```powershell
   ssh-keygen -t ed25519 -f $HOME\.ssh\aro_vps
   ```
   Press Enter twice for no passphrase, or set one. This creates `aro_vps` (private, stays on your PC) and
   `aro_vps.pub` (public). Paste the contents of `aro_vps.pub` into the provider's "SSH key" box when you create
   the instance.
4. **Cloud firewall.** Allow inbound **UDP 51820** from anywhere, and keep TCP 22 (SSH).
   - **Oracle:** open the instance's VCN, then Security List, then Add Ingress Rule: source `0.0.0.0/0`,
     protocol UDP, destination port `51820`.
   - **Azure:** open the VM's Networking page and add an inbound port rule: protocol UDP, destination port `51820`.
   - **Lightsail / DigitalOcean / Vultr:** use the instance's "Networking" or "Firewall" tab.

Check the server is reachable (the user is `ubuntu` on Oracle/Lightsail, the name you chose on Azure, `root` on some others):

```powershell
ssh -i $HOME\.ssh\aro_vps ubuntu@<VPS_IP> "uname -a"
```

You should see a line that starts with `Linux`. Answer `yes` the first time it asks about the host key.

## 2. Deploy (one command)

In the app: **Relay**, enter the server's IP address and user, then **Set up the server**. A PowerShell window opens and
shows every step. It uses the key `aro_vps` from step 1. The Relay page changes by itself when it's done.

Or from the project folder, for the copy of the app you run with `npm start`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\deploy_vps.ps1 -VpsIp <VPS_IP> -KeyFile $HOME\.ssh\aro_vps
```

What it does:

1. Generates your WireGuard keypair locally, if you don't have one yet.
2. Copies `vps_setup.sh`, `udp_echo.py` and `probe_agent.py` to the VPS.
3. Runs the setup. It installs WireGuard, enables IP forwarding and NAT, opens UDP 51820 in iptables, adds your PC
   as the only peer, and starts the `aro-echo` and `aro-agent` services, which listen on the tunnel address only.
   It is safe to run again: it keeps the existing server key and never turns on ufw.
4. Reads the server's public key back and finishes your local config (`vps_ready: true`).

Add `-DryRun` to only print what it would do. If your user is not `ubuntu`, add `-User <name>`.

## 3. Install and check the tunnel (needs administrator)

In the app, go to **Settings** and choose **Restart as administrator**, then go to **Relay** and choose **Install tunnel**, then **Run checks**.

Or from an **elevated** PowerShell in the project folder:

```powershell
venv\Scripts\python.exe -m tunnel.tunnel_manager install
venv\Scripts\python.exe -m tunnel.tunnel_manager verify
```

`verify` checks four things: the Windows service is running, the handshake is recent, the UDP echo answers through the tunnel,
and the public IP seen from inside the tunnel.

## 4. Use it

Leave the decision mode on **Suggest** for a few days. The Overview shows both paths. If the relay is
clearly steadier for your app's servers, switch to it, or try **Automatic**. If it isn't, keep direct.
That is a perfectly good answer.

## Removing everything

- On the PC: in **Relay**, choose **Remove tunnel**, or run `venv\Scripts\python.exe -m tunnel.tunnel_manager uninstall` elevated.
  Uninstalling the app also removes a tunnel that was installed from it.
- On the VPS: delete the instance in the provider's console.
