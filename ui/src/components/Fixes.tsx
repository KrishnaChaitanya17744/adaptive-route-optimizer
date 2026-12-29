import { useEffect, useState } from "react";
import { api } from "../api";
import type { FixesResult } from "../types";

/** What would fix your lag: each fix, and how many of your recorded lag moments it could have avoided at best. */
export function Fixes() {
  const [res, setRes] = useState<FixesResult | null>(null);
  useEffect(() => {
    api<FixesResult>("/api/fixes")
      .then(setRes)
      .catch(() => {});
  }, []);
  if (!res) return null;
  const share = (n: number) => ({ width: `${(n / res.moments) * 100}%` });
  return (
    <section className="panel fixes" aria-labelledby="fixes-h">
      <div className="panel-head">
        <h2 id="fixes-h">What would fix your lag</h2>
        {res.ready && (
          <span className="meta">
            {res.sessions} {res.sessions === 1 ? "session" : "sessions"}, {(res.seconds / 3600).toFixed(1)} h
          </span>
        )}
      </div>
      <p className={res.ready ? "links-verdict" : "muted"}>{res.summary}</p>
      {res.ready && (
        <>
          <ol className="places">
            {res.fixes.map((f) => (
              <li key={f.key}>
                <span>{f.title}</span>
                <span className="reach" aria-hidden="true">
                  <span className="reach-tail" style={share(f.most)} />
                  <span className="reach-mid" style={share(f.sure)} />
                </span>
                <span className="place-figs">
                  {f.sure} of {res.moments}
                  {f.most > f.sure && <span className="muted">, up to {f.most}</span>}
                </span>
              </li>
            ))}
          </ol>
          {res.relay && <p className="fixes-relay">{res.relay}</p>}
          <p className="footnote">Solid is lag traced to that cause, faded could be it too. {res.method}.</p>
        </>
      )}
    </section>
  );
}
