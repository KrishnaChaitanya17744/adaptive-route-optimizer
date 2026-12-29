import { useEffect, useState } from "react";
import { api } from "../api";
import { Fixes } from "../components/Fixes";
import { PathCheck } from "../components/PathCheck";
import { ScoutCheck } from "../components/ScoutCheck";
import { Button, Notice, PageHead } from "../components/ui";
import { UdpCheck } from "../components/UdpCheck";
import { InstallWireGuard, useWireGuard } from "../components/WireGuard";
import type { Status } from "../types";

interface TunnelInfo {
  health: { state: string; handshake_age_s?: number | null; healthy?: boolean; route?: string; error?: string };
  tunnel_name: string;
  vps_ready: boolean;
  server_endpoint: string;
  routing_mode: "split" | "full";
  steered_prefixes: string[];
  elevated: boolean;
}

const STATE_WORDS: Record<string, string> = {
  not_installed: "Not installed",
  running: "Connected",
  stopped: "Stopped",
  starting: "Starting",
  stopping: "Stopping",
  unknown: "Unknown",
  error: "Error",
};

export function Relay({ status, refresh }: { status: Status | null; refresh: () => void }) {
  const [info, setInfo] = useState<TunnelInfo | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [checks, setChecks] = useState<{ check: string; ok: boolean; detail: string }[] | null>(null);

  const [wireguard, setWireguard] = useWireGuard();
  const [ip, setIp] = useState("");
  const [user, setUser] = useState("ubuntu");
  const [setup, setSetup] = useState<{ at: number; ok: boolean; message?: string } | null>(null);

  const load = () =>
    api<TunnelInfo>("/api/tunnel")
      .then(setInfo)
      .catch((e) => setErr(e.message));
  useEffect(() => {
    load();
  }, [status?.vps_ready]); // the setup window finishes while this page is open

  const act = async (action: string) => {
    setBusy(action);
    setErr(null);
    try {
      const r = await api<{ state?: string; checks?: typeof checks }>(`/api/tunnel/${action}`, { method: "POST" });
      if (r.checks) setChecks(r.checks);
      await load();
      refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  if (info && !info.vps_ready) {
    return (
      <div>
        <PageHead title="Relay">
          The relay is a small server of yours (a VPS) that your traffic can take instead of the direct path. Its value
          is a different, sometimes steadier route to the game or app servers, not magic speed.
        </PageHead>
        <p className="setup-lead">
          Before you rent a server, check where your lag starts. A relay only changes the route past your ISP, so it
          can't fix weak Wi-Fi or a congested ISP link
        </p>
        <Fixes />
        <PathCheck />
        <UdpCheck />
        <ScoutCheck />
        <section className="setup">
          <h2>No relay server yet</h2>
          <p>Until there is one, only your direct path is measured and nothing is ever rerouted. To add one:</p>
          <ol className="steps">
            <li>
              <strong>Create the server</strong>
              <span>
                A small Ubuntu server close to your game region (for example Mumbai or Hyderabad), with UDP port 51820
                allowed in its firewall
              </span>
              {window.aro && <Button onClick={() => window.aro?.openPath("vpsGuide")}>Open the setup guide</Button>}
            </li>
            <li>
              <strong>Set it up from this PC</strong>
              <span>
                Opens a PowerShell window that installs WireGuard and the two measuring services on the server over SSH,
                with your key from the guide (.ssh\aro_vps). Your private WireGuard key never leaves this PC
              </span>
              {wireguard === false && <InstallWireGuard onInstalled={() => setWireguard(true)} />}
              {window.aro ? (
                <form
                  className="relay-form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setSetup({ at: Date.now(), ...(await window.aro!.setupRelay(ip.trim(), user.trim())) });
                  }}
                >
                  <label>
                    Server's public IP
                    <input
                      value={ip}
                      onChange={(e) => setIp(e.target.value)}
                      placeholder="140.238.1.2"
                      spellCheck={false}
                    />
                  </label>
                  <label>
                    User
                    <input value={user} onChange={(e) => setUser(e.target.value)} spellCheck={false} />
                  </label>
                  <Button type="submit" kind="primary" disabled={!ip.trim() || !user.trim() || wireguard === false}>
                    Set up the server
                  </Button>
                </form>
              ) : (
                <code className="cmd">
                  powershell -ExecutionPolicy Bypass -File scripts\deploy_vps.ps1 -VpsIp YOUR_VPS_IP
                </code>
              )}
              {setup && (
                <Notice key={setup.at} tone={setup.ok ? "info" : "bad"}>
                  {setup.ok
                    ? "Follow the PowerShell window. This page changes by itself when the server is ready"
                    : setup.message}
                </Notice>
              )}
            </li>
            <li>
              <strong>Install the tunnel</strong>
              <span>This page then shows the tunnel controls. Installing needs administrator rights</span>
            </li>
          </ol>
        </section>
      </div>
    );
  }

  return (
    <div>
      <PageHead title="Relay">WireGuard tunnel to your relay server.</PageHead>
      {err && <Notice tone="bad">{err}</Notice>}
      {wireguard === false && <InstallWireGuard onInstalled={() => setWireguard(true)} />}
      {info && !info.elevated && (
        <Notice tone="warn">
          Installing, starting and stopping the tunnel needs administrator rights. Restart the app as administrator from
          Settings.
        </Notice>
      )}
      {info && (
        <dl className="facts">
          <div>
            <dt>Tunnel</dt>
            <dd>{STATE_WORDS[info.health.state] ?? info.health.state}</dd>
          </div>
          <div>
            <dt>Last handshake</dt>
            <dd>
              {info.health.handshake_age_s != null
                ? `${info.health.handshake_age_s} s ago${info.health.healthy ? "" : " (stale)"}`
                : info.elevated
                  ? "—"
                  : "visible when running as administrator"}
            </dd>
          </div>
          <div>
            <dt>Relay server</dt>
            <dd>{info.server_endpoint}</dd>
          </div>
          <div>
            <dt>Routing</dt>
            <dd>
              {info.routing_mode === "split"
                ? "Only the app servers you've added go through the relay"
                : "All internet traffic goes through the relay"}
            </dd>
          </div>
          <div>
            <dt>Routed now</dt>
            <dd>
              {info.steered_prefixes.length ? info.steered_prefixes.join(", ") : "Nothing (your traffic is direct)"}
            </dd>
          </div>
          <div>
            <dt>Your traffic</dt>
            <dd>{status?.current_route === "tunnel" ? "Through the relay" : "Direct"}</dd>
          </div>
        </dl>
      )}
      <div className="actions">
        {info?.health.state === "not_installed" && (
          <Button kind="primary" busy={busy === "install"} onClick={() => act("install")}>
            Install tunnel
          </Button>
        )}
        {info?.health.state === "stopped" && (
          <Button kind="primary" busy={busy === "start"} onClick={() => act("start")}>
            Start tunnel
          </Button>
        )}
        {info?.health.state === "running" && (
          <Button busy={busy === "stop"} onClick={() => act("stop")}>
            Stop tunnel
          </Button>
        )}
        {info?.health.state === "running" && (
          <Button busy={busy === "verify"} onClick={() => act("verify")}>
            Run checks
          </Button>
        )}
        {info && info.health.state !== "not_installed" && (
          <Button kind="danger" busy={busy === "uninstall"} onClick={() => act("uninstall")}>
            Remove tunnel
          </Button>
        )}
      </div>
      {checks && (
        <ul className="checks">
          {checks.map((c) => (
            <li key={c.check} className={c.ok ? "ok" : "bad"}>
              <strong>{c.ok ? "Passed" : "Failed"}:</strong> {c.check}. <span className="muted">{c.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
