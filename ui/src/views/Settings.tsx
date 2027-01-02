import { version } from "../../package.json";
import { useEffect, useState } from "react";
import { api, type MiniState } from "../api";
import { Button, Notice, PageHead, Segmented } from "../components/ui";
import type { Mode, Profiles, Settings as S, Status } from "../types";

const MODE_HELP: Record<Mode, string> = {
  off: "Only measures. Never suggests or changes anything.",
  recommend: "Measures both paths and tells you when the other one is clearly steadier. You decide.",
  auto: "Switches to the steadier path on its own, but only between sessions so a live match or call never drops.",
};

export function Settings({ status, refresh }: { status: Status | null; refresh: () => void }) {
  const [s, setS] = useState<S | null>(null);
  const [profiles, setProfiles] = useState<Profiles | null>(null);
  const [protectedText, setProtectedText] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ at: number; tone: "good" | "bad"; text: string } | null>(null);
  const [login, setLogin] = useState<boolean | null>(null);
  const [mini, setMini] = useState<MiniState | null>(null);
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    api<S>("/api/settings").then((x) => {
      setS(x);
      setProtectedText(x.protected_processes.join(", "));
    });
    api<Profiles>("/api/profiles").then(setProfiles);
    window.aro?.getLoginItem().then(setLogin);
    window.aro?.miniState().then(setMini);
  }, []);

  if (!s) return <p className="muted">Loading settings</p>;
  const engine = s.engine;
  const setEngine = (k: keyof S["engine"], v: number) => setS({ ...s, engine: { ...engine, [k]: v } });

  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const next = await api<S>("/api/settings", {
        method: "PUT",
        body: {
          mode: s.mode,
          active_profile: s.active_profile,
          routing_mode: s.routing_mode,
          protected_processes: protectedText
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
          alerts: s.alerts,
          lag_watch: s.lag_watch,
          tray_ping: s.tray_ping,
          engine: {
            switch_advantage_pct: engine.switch_advantage_pct,
            jitter_critical_ms: engine.jitter_critical_ms,
            loss_critical_pct: engine.loss_critical_pct,
            cooldown_s: engine.cooldown_s,
          },
        },
      });
      setS(next);
      setMsg({ at: Date.now(), tone: "good", text: "Settings saved." });
      refresh();
    } catch (e) {
      setMsg({ at: Date.now(), tone: "bad", text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const restartElevated = async () => {
    setRestarting(true);
    const r = await window.aro?.restartElevated();
    if (r && !r.ok)
      setMsg({ at: Date.now(), tone: "bad", text: r.message ?? "Restart as administrator was cancelled." });
    setRestarting(false);
  };

  const num = (label: string, k: keyof S["engine"], unit: string, help: string, step = 1) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <span className="field-input">
        <input
          type="number"
          min={0}
          step={step}
          value={engine[k] as number}
          onChange={(e) => setEngine(k, Number(e.target.value))}
        />
        <span className="unit">{unit}</span>
      </span>
      <span className="help">{help}</span>
    </label>
  );

  return (
    <div className="settings">
      <PageHead title="Settings" />
      {msg && (
        <Notice key={msg.at} tone={msg.tone}>
          {msg.text}
        </Notice>
      )}

      <section>
        <h2>Decisions</h2>
        <Segmented<Mode>
          label="Decision mode"
          value={s.mode}
          onChange={(mode) => setS({ ...s, mode })}
          options={[
            { value: "off", label: "Off" },
            { value: "recommend", label: "Suggest" },
            { value: "auto", label: "Automatic" },
          ]}
        />
        <p className="help">{MODE_HELP[s.mode]}</p>
      </section>

      <section>
        <h2>Profile</h2>
        <label className="field">
          <span className="field-label">What you're optimising for</span>
          <select value={s.active_profile} onChange={(e) => setS({ ...s, active_profile: e.target.value })}>
            {profiles &&
              Object.entries(profiles.profiles).map(([k, p]) => (
                <option key={k} value={k}>
                  {p.name}
                </option>
              ))}
          </select>
          <span className="help">{profiles?.profiles[s.active_profile]?.description}</span>
        </label>
        <label className="field">
          <span className="field-label">Protected apps</span>
          <input
            value={protectedText}
            onChange={(e) => setProtectedText(e.target.value)}
            placeholder="VALORANT-Win64-Shipping.exe, mstsc.exe"
          />
          <span className="help">
            While any of these has a live session, automatic switching waits. The profile's own apps are always
            protected.
          </span>
        </label>
      </section>

      <section>
        <h2>Routing</h2>
        <Segmented<"split" | "full">
          label="Routing mode"
          value={s.routing_mode}
          onChange={(routing_mode) => setS({ ...s, routing_mode })}
          options={[
            { value: "split", label: "Only app servers" },
            { value: "full", label: "All traffic" },
          ]}
        />
        <p className="help">
          {s.routing_mode === "split"
            ? "Only the servers in your profile use the relay. Everything else stays direct, and both paths keep being measured."
            : "When the relay is chosen, all internet traffic goes through it. Simpler, but your public IP changes for every app."}
        </p>
      </section>

      <section>
        <h2>Thresholds</h2>
        <div className="grid2">
          {num(
            "Switch when the other path is better by",
            "switch_advantage_pct",
            "%",
            "Smaller numbers switch more eagerly",
          )}
          {num(
            "Treat jitter above this as critical",
            "jitter_critical_ms",
            "ms",
            "Critical problems skip the advantage rule",
            0.5,
          )}
          {num(
            "Treat failures above this as critical",
            "loss_critical_pct",
            "%",
            "Share of probes without an answer",
            0.5,
          )}
          {num("Wait at least this long between switches", "cooldown_s", "s", "Prevents flapping between paths")}
        </div>
        <div className="rows">
          <label className="row">
            <span className="row-text">
              <span className="row-title">Alert me when the connection degrades</span>
              <span className="help">
                A notification when the path in use crosses the jitter or failure limit above, when it recovers, and
                when you change networks
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={s.alerts}
              onChange={(e) => setS({ ...s, alerts: e.target.checked })}
            />
          </label>
          <label className="row">
            <span className="row-text">
              <span className="row-title">Watch for lag while a game is open</span>
              <span className="help">
                Times your router, your ISP and the internet once a second while an app from your profiles or the
                protected list runs
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={s.lag_watch}
              onChange={(e) => setS({ ...s, lag_watch: e.target.checked })}
            />
          </label>
          <label className="row">
            <span className="row-text">
              <span className="row-title">Show the live ping in the tray</span>
              <span className="help">
                Replaces the tray icon with the typical round trip in ms on the path in use. It turns red while the
                connection is degraded
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={s.tray_ping}
              onChange={(e) => setS({ ...s, tray_ping: e.target.checked })}
            />
          </label>
        </div>
      </section>

      <div className="actions">
        <Button kind="primary" onClick={save} busy={saving}>
          Save settings
        </Button>
      </div>

      <section>
        <h2>This app</h2>
        <div className="rows">
          <div className="row">
            <div className="row-text">
              <span className="row-title">
                {status?.elevated ? "Running as administrator" : "Running without administrator rights"}
              </span>
              <span className="help">
                {status?.elevated
                  ? "Tunnel control, UDP capture and automatic switching are available"
                  : "Measuring works. Tunnel control, UDP capture and automatic switching need administrator rights"}
              </span>
            </div>
            {window.aro && !status?.elevated && (
              <Button onClick={restartElevated} busy={restarting}>
                Restart as administrator
              </Button>
            )}
          </div>
          {window.aro && (
            <div className="row">
              <div className="row-text">
                <span className="row-title">Logs</span>
                <span className="help">Measurement and decision logs, one file per day</span>
              </div>
              <Button onClick={() => window.aro?.openPath("logs")}>Open logs folder</Button>
            </div>
          )}
          <div className="row">
            <div className="row-text">
              <span className="row-title">Version</span>
              <span className="help">{version}</span>
            </div>
          </div>
          {mini && (
            <label className="row">
              <span className="row-text">
                <span className="row-title">Open the mini window with a game</span>
                <span className="help">
                  It stays on top while you play and closes when the game does.{" "}
                  {mini.key
                    ? `${mini.key} opens or closes it at any time`
                    : "Other apps use all the shortcuts for it, so open or close it from the side bar or the tray"}
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={mini.auto}
                onChange={async (e) => setMini(await window.aro!.setMiniAuto(e.target.checked))}
              />
            </label>
          )}
          {login !== null && (
            <label className="row">
              <span className="row-text">
                <span className="row-title">Start when Windows starts</span>
                <span className="help">
                  Starts quietly in the tray when you sign in, so measuring starts with your PC
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={login}
                onChange={async (e) => setLogin(await window.aro!.setLoginItem(e.target.checked))}
              />
            </label>
          )}
        </div>
      </section>
    </div>
  );
}
