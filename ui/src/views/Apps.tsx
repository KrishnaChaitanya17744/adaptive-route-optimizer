import { useEffect, useState } from "react";
import { api } from "../api";
import { Games } from "../components/Games";
import { Button, Notice, PageHead } from "../components/ui";
import type { Profiles, Status } from "../types";

interface Proc {
  process: string;
  public_tcp: number;
  udp_sockets: number;
}
interface Candidate {
  ip: string;
  port: number;
  proto: "udp" | "tcp";
  why: string;
}
interface Found {
  process: string;
  udp: { remote_ip: string; remote_port: number; packets: number; pps: number }[];
  tcp: [string, number, number][];
  udp_sockets: number[];
  capture: string | null;
  candidates: Candidate[];
}

export function Apps({ status, openSession }: { status: Status | null; openSession: (id: string) => void }) {
  const [procs, setProcs] = useState<Proc[] | null>(null);
  const [selected, setSelected] = useState<string>("");
  const [capture, setCapture] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [profiles, setProfiles] = useState<Profiles | null>(null);
  const [profile, setProfile] = useState("gaming");
  const [busy, setBusy] = useState<"" | "list" | "find" | "save">("");
  const [msg, setMsg] = useState<{ at: number; tone: "good" | "bad"; text: string } | null>(null);

  const load = async () => {
    setBusy("list");
    try {
      setProcs(await api<Proc[]>("/api/discovery/processes"));
    } catch (e) {
      setMsg({ at: Date.now(), tone: "bad", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  };
  useEffect(() => {
    load();
    api<Profiles>("/api/profiles")
      .then(setProfiles)
      .catch(() => undefined);
  }, []);

  const find = async () => {
    setBusy("find");
    setMsg(null);
    setFound(null);
    try {
      const res = await api<Found>("/api/discovery", {
        method: "POST",
        body: { process: selected, capture_s: capture ? 30 : 0 },
      });
      setFound(res);
      setPicked(new Set(res.candidates.map((c) => c.ip)));
    } catch (e) {
      setMsg({ at: Date.now(), tone: "bad", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  };

  const save = async () => {
    if (!found) return;
    setBusy("save");
    setMsg(null);
    try {
      const endpoints = found.candidates
        .filter((c) => picked.has(c.ip))
        .map(({ ip, port, proto }) => ({ ip, port, proto }));
      const r = await api<{ added: { label: string }[] }>("/api/discovery/save", {
        method: "POST",
        body: { profile, process: found.process, endpoints },
      });
      setMsg({
        at: Date.now(),
        tone: "good",
        text: r.added.length
          ? `Added ${r.added.length} ${r.added.length === 1 ? "server" : "servers"} to "${profile}". Pick that profile in Settings to measure them.`
          : `Those servers are already in "${profile}"`,
      });
    } catch (e) {
      setMsg({ at: Date.now(), tone: "bad", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  };

  return (
    <div>
      <PageHead title="Apps">
        Games are found and watched on their own. For anything else, such as a trading app, a call or remote desktop,
        look up its servers below.
      </PageHead>
      <Games running={status?.running.join() ?? ""} openSession={openSession} />
      <div className="section-head servers-head">
        <div>
          <h2>Find an app's servers</h2>
          <p className="muted">
            Pick an app to see which servers it talks to, then add them to a profile so they're measured and can be
            routed
          </p>
        </div>
      </div>
      {msg && (
        <Notice key={msg.at} tone={msg.tone}>
          {msg.text}
        </Notice>
      )}

      <section className="split">
        <div>
          <div className="row-head">
            <h3>Apps using the network</h3>
            <Button onClick={load} busy={busy === "list"}>
              Refresh
            </Button>
          </div>
          {procs && procs.length === 0 && <p className="empty">No apps have public connections right now</p>}
          <ul className="proc-list" role="listbox" aria-label="Apps using the network">
            {procs?.map((p) => (
              <li key={p.process}>
                <button
                  type="button"
                  role="option"
                  aria-selected={selected === p.process}
                  className={selected === p.process ? "on" : ""}
                  onClick={() => setSelected(p.process)}
                >
                  <span className="proc-name">{p.process}</span>
                  <span className="muted">
                    {p.public_tcp} TCP, {p.udp_sockets} UDP
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <h3>{selected || "Pick an app"}</h3>
          {selected && (
            <>
              <div className="rows capture-row">
                <label className="row">
                  <span className="row-text">
                    <span className="row-title">Also capture UDP traffic for 30 seconds</span>
                    <span className="help">
                      Games send their gameplay over UDP, and Windows only reveals those servers through a capture.
                      Needs administrator; do it during a match
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="switch"
                    checked={capture}
                    onChange={(e) => setCapture(e.target.checked)}
                  />
                </label>
              </div>
              {capture && status && !status.elevated && (
                <Notice tone="warn">
                  The app isn't running as administrator, so the capture will be refused. Restart it as administrator
                  from Settings.
                </Notice>
              )}
              <Button kind="primary" onClick={find} busy={busy === "find"}>
                {capture ? "Capture and find servers" : "Find servers"}
              </Button>
            </>
          )}

          {found && (
            <div className="found">
              {found.udp.length > 0 && (
                <>
                  <h3>UDP peers seen in {found.capture}</h3>
                  <ul className="peers">
                    {found.udp.slice(0, 6).map((f) => (
                      <li key={`${f.remote_ip}:${f.remote_port}`}>
                        <span className="addr">
                          {f.remote_ip}:{f.remote_port}
                        </span>
                        <span className="meta">{f.pps} packets/s</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {found.udp.length === 0 && found.udp_sockets.length > 0 && !found.capture && (
                <p className="muted">This app has UDP sockets open. Run a capture to see who they talk to.</p>
              )}
              <h3>Suggested servers</h3>
              {found.candidates.length === 0 && <p className="muted">Nothing public found</p>}
              {found.candidates.length > 0 && (
                <ul className="pick-list">
                  {found.candidates.map((c) => (
                    <li key={c.ip}>
                      <label className={picked.has(c.ip) ? "pick on" : "pick"}>
                        <input
                          type="checkbox"
                          checked={picked.has(c.ip)}
                          onChange={(e) => {
                            const next = new Set(picked);
                            e.target.checked ? next.add(c.ip) : next.delete(c.ip);
                            setPicked(next);
                          }}
                        />
                        <span className="pick-text">
                          <span className="addr">
                            {c.ip}:{c.port}
                          </span>
                          <span className="muted">{c.why}</span>
                        </span>
                        <span className="meta">{c.proto.toUpperCase()}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              {found.candidates.length > 0 && (
                <div className="save-row">
                  <label>
                    Add to profile{" "}
                    <input list="profile-names" value={profile} onChange={(e) => setProfile(e.target.value)} />
                    <datalist id="profile-names">
                      {profiles && Object.keys(profiles.profiles).map((p) => <option key={p} value={p} />)}
                    </datalist>
                  </label>
                  <Button kind="primary" onClick={save} busy={busy === "save"} disabled={!picked.size || !profile}>
                    Add to profile
                  </Button>
                </div>
              )}
              <p className="footnote">
                Servers that ignore probes are kept for routing only, and the nearest router that does answer is
                measured instead. Its label says so.
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
