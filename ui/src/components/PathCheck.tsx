import { useState } from "react";
import { Check, Globe, Router, Building2, TriangleAlert, type LucideIcon } from "lucide-react";
import { api } from "../api";
import type { Diagnosis } from "../types";
import { Button, ms, pct } from "./ui";

const ICONS: Record<string, LucideIcon> = { local: Router, isp: Building2, internet: Globe };

/** On-demand fault localisation: router, first ISP hop, internet. Structure after 21st's
 *  Geo Traceroute and Health Checks rows; numbers are the backend's, never filled in. */
export function PathCheck() {
  const [res, setRes] = useState<Diagnosis | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      setRes(await api<Diagnosis>("/api/diagnose", { method: "POST", body: {} }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const helps = res?.advice.relay_helps ?? null; // null: nothing to fix, or not known
  const relay = helps === null ? "na" : helps ? "yes" : "no";
  return (
    <section className="panel pathcheck" aria-labelledby="pathcheck-h">
      <div className="panel-head">
        <h2 id="pathcheck-h">Where a problem starts</h2>
        <Button onClick={run} busy={busy}>
          {res ? "Check again" : "Check the path"}
        </Button>
      </div>
      {!res && !busy && (
        <p className="muted">
          Times your router, the first hop inside your ISP, and the internet, to tell whether lag comes from your Wi-Fi,
          your provider or further out. Takes about 15 seconds
        </p>
      )}
      {busy && !res && <p className="muted">Tracing the path and timing each hop</p>}
      {err && <p className="err">{err}</p>}
      {res && (
        <>
          <p className={`verdict verdict-${res.verdict}`}>
            {res.verdict === "none" ? (
              <Check size={16} strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <TriangleAlert size={16} strokeWidth={1.5} aria-hidden="true" />
            )}
            {res.summary}
            {res.wifi_signal_pct != null && <span className="meta">Wi-Fi signal {res.wifi_signal_pct}%</span>}
          </p>
          <p className={`advice advice-${relay}`}>
            <span className="advice-label">Can a relay fix it</span>
            {res.advice.text}
          </p>
          <ol className="hops">
            {res.segments.map((seg) => {
              const Icon = ICONS[seg.key];
              const s = seg.stats;
              const blamed = res.verdict === seg.key;
              return (
                <li key={seg.key} className={blamed ? "hop hop-bad" : "hop"}>
                  <span className="hop-icon" aria-hidden="true">
                    <Icon size={16} strokeWidth={1.5} />
                  </span>
                  <span className="hop-name">{seg.name}</span>
                  {s && s.received ? (
                    <dl className="hop-figs">
                      <div>
                        <dt>Typical</dt>
                        <dd>{ms(s.p50)}</dd>
                      </div>
                      <div>
                        <dt>Jitter</dt>
                        <dd>{ms(s.jitter)}</dd>
                      </div>
                      <div>
                        <dt>No reply</dt>
                        <dd>{pct(s.failure_pct)}</dd>
                      </div>
                    </dl>
                  ) : (
                    <span className="hop-figs muted">{s ? "No replies" : "Not found on this path"}</span>
                  )}
                </li>
              );
            })}
          </ol>
          <p className="footnote">{res.method}.</p>
        </>
      )}
    </section>
  );
}
