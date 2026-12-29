import { Smartphone } from "lucide-react";
import type { LinksResult } from "../types";
import { Button, ms, pct } from "./ui";
import { useCheck } from "./useCheck";

/** Two internet connections side by side: the one second route you can have without a server. */
export function LinkCheck() {
  const { res, busy, err, run } = useCheck<LinksResult>("/api/links");
  return (
    <section className="panel" aria-labelledby="links-h">
      <div className="panel-head">
        <h2 id="links-h">Home line or phone, which is steadier</h2>
        <Button onClick={run} busy={busy}>
          {res ? "Compare again" : "Compare connections"}
        </Button>
      </div>
      {!res && !busy && (
        <p className="muted">
          Times every connection this PC has in the same seconds. Plug in your phone, turn on USB tethering, and see
          whether mobile data is steadier tonight. Takes about 15 seconds and a few kilobytes, and nothing is rerouted
        </p>
      )}
      {busy && <p className="muted">Timing each connection in the same seconds</p>}
      {err && <p className="err">{err}</p>}
      {res && !busy && (
        <>
          <p className="links-verdict">{res.summary}</p>
          {res.links.length < 2 && (
            <p className="hint">
              <Smartphone size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>
                Connect your phone by USB, turn on USB tethering in its hotspot settings, wait for Windows to show the
                new network, then compare again
              </span>
            </p>
          )}
          {res.links.length > 0 && (
            <table className="mini">
              <thead>
                <tr>
                  <th scope="col">Connection</th>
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
                    Failed
                  </th>
                </tr>
              </thead>
              <tbody>
                {res.links.map((l) => (
                  <tr key={l.name}>
                    <th scope="row">
                      {l.name}
                      {l.in_use ? ", in use" : ""}
                      {l.path_confirmed === false && (
                        <span className="err"> Probes left through another connection, ignore this row</span>
                      )}
                    </th>
                    <td className="num">{ms(l.p50)}</td>
                    <td className="num">{ms(l.p95)}</td>
                    <td className="num">{ms(l.jitter)}</td>
                    <td className="num">{pct(l.failure_pct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="footnote">{res.method}.</p>
        </>
      )}
    </section>
  );
}
