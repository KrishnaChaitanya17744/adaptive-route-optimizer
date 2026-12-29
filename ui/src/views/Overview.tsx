import { useState } from "react";
import { api } from "../api";
import { StartHere } from "../components/Games";
import { LastWatch } from "../components/LastWatch";
import { PathGlyph } from "../components/PathGlyph";
import { RouteTrace } from "../components/RouteTrace";
import { Button, METHOD_WORDS, Notice, ms, pct, timeAgo } from "../components/ui";
import type { BackendData } from "../useBackend";
import type { Decision, Route, Status } from "../types";

const ROUTE_NAME: Record<Route, string> = { direct: "direct", tunnel: "through the relay" };

function headline(s: Status) {
  const route = s.current_route ? ROUTE_NAME[s.current_route] : null;
  const title = route ? `Your traffic is going ${route}` : "Checking which path your traffic takes";
  let detail: string;
  if (!s.vps_ready)
    detail = "No relay server is set up yet, so only the direct path is measured. Nothing is being changed.";
  else if (s.mode === "off") detail = "Measuring both paths. Decisions are switched off.";
  else if (s.mode === "recommend")
    detail = "Measuring both paths. You'll be told when the other one is clearly steadier.";
  else detail = "Measuring both paths. The steadier one is picked automatically, but never in the middle of a session.";
  return { title, detail };
}

function DecisionNotice({ d, status, onSwitched }: { d: Decision; status: Status; onSwitched: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!d.should_switch) return null;
  const target = d.alternate as Route;
  const doSwitch = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ action: string; action_reason?: string }>("/api/route", {
        method: "POST",
        body: { route: target },
      });
      if (r.action !== "applied") setErr(r.action_reason ?? r.action);
      onSwitched();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const canSwitch = status.vps_ready && status.elevated;
  return (
    <Notice
      tone={d.code === "critical" ? "bad" : "warn"}
      action={
        d.action === "recommend" && canSwitch ? (
          <Button kind="primary" busy={busy} onClick={doSwitch}>
            {target === "tunnel" ? "Switch to relay" : "Switch to direct"}
          </Button>
        ) : undefined
      }
    >
      <strong>
        {target === "tunnel" ? "The relay looks steadier right now." : "The direct path looks steadier right now."}
      </strong>{" "}
      {d.reason}.{d.action === "deferred" && <> Waiting for your session to end: {d.action_reason}.</>}
      {d.action === "blocked" && <> Can't switch automatically: {d.action_reason}.</>}
      {d.action === "recommend" && !canSwitch && (
        <> Switching needs the relay set up and the app running as administrator.</>
      )}
      {err && <div className="err">{err}</div>}
    </Notice>
  );
}

export function Overview({ data, openWatch }: { data: BackendData; openWatch: () => void }) {
  const s = data.status;
  const [fresh, setFresh] = useState(() => !localStorage.getItem("started"));
  if (!s) return <p className="muted">Connecting to the measurement service</p>;
  const { title, detail } = headline(s);
  const cycle = s.last_cycle;
  const d = s.last_decision;

  return (
    <div className="overview">
      <header className="page-head">
        <h1>{title}</h1>
        <p className="lede">{detail}</p>
      </header>

      {d && <DecisionNotice d={d} status={s} onSwitched={data.refresh} />}

      {fresh && !s.watching && (
        <StartHere
          onDone={() => {
            localStorage.setItem("started", "1");
            setFresh(false);
          }}
        />
      )}
      {(!fresh || s.watching) && <LastWatch watching={s.watching} open={openWatch} />}

      <section className="panel" aria-labelledby="trace-h">
        <div className="panel-head">
          <h2 id="trace-h">Both paths, every probe</h2>
          <span className="meta">
            {data.cycles.length > 1 ? `Last ${Math.min(data.cycles.length, 20)} cycles` : "First cycle"}
          </span>
        </div>
        <RouteTrace cycles={data.cycles} active={s.current_route} />
        <div className="decision-line">
          <span className="decision-label">Latest decision</span>
          <span>
            {!s.vps_ready
              ? "Nothing to decide yet. With one path measured there is nothing to compare it with"
              : d
                ? d.reason
                : "The first decision comes after three measurements on each path"}
          </span>
          {s.vps_ready && d && <span className="meta">{timeAgo(d.timestamp)}</span>}
        </div>
      </section>

      <section aria-labelledby="targets-h">
        <div className="section-head">
          <h2 id="targets-h">What's being measured</h2>
          {cycle && <span className="meta">{timeAgo(cycle.timestamp)}</span>}
        </div>
        {cycle ? (
          <div className="table-wrap">
            <table className="targets">
              <thead>
                <tr>
                  <th scope="col">Target</th>
                  <th scope="col">Path</th>
                  <th scope="col" className="num">
                    Typical
                  </th>
                  <th scope="col" className="num">
                    Worst 5%
                  </th>
                  <th scope="col" className="num">
                    Jitter
                  </th>
                  <th scope="col" className="num">
                    No reply
                  </th>
                </tr>
              </thead>
              <tbody>
                {cycle.results.map((r, i) => (
                  <tr key={`${r.path}-${r.name}-${i}`} className={r.status === "failed" ? "failed" : ""}>
                    <td>
                      <div className="t-name">{r.label || r.name}</div>
                      <div className="t-method" title={r.method_note}>
                        {METHOD_WORDS[r.method]}
                        {r.estimated ? ", estimated" : ""}
                        {r.status === "failed" && r.errors?.length ? `, ${r.errors[0]}` : ""}
                      </div>
                    </td>
                    <td>
                      <span className="path-cell">
                        <PathGlyph active={r.path} size={16} />
                        {r.path === "tunnel" ? "Relay" : "Direct"}
                      </span>
                    </td>
                    <td className="num">{ms(r.p50)}</td>
                    <td className="num">{ms(r.p95)}</td>
                    <td className="num">{ms(r.jitter)}</td>
                    <td className="num">{pct(r.failure_pct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">The first measurement takes a few seconds</p>
        )}
        <p className="footnote">
          Typical is the median round trip, worst 5% the 95th percentile, and jitter the average change between
          consecutive probes. For a TCP handshake, no reply counts failed connections, not lost packets. Anycast
          addresses such as 1.1.1.1 answer from the nearest edge, not from a game server.
        </p>
      </section>
    </div>
  );
}
