import type { SegmentStats, UdpResult } from "../types";
import { Button, ms, pct } from "./ui";
import { useCheck } from "./useCheck";

/** Games and WireGuard use UDP, the rest of the app measures with ping. Does UDP get through, and is it the same? */
export function UdpCheck() {
  const { res, busy, err, run } = useCheck<UdpResult>("/api/udp");
  const row = (name: string, s: SegmentStats) => (
    <tr key={name}>
      <th scope="row">{name}</th>
      <td className="num">{ms(s.p50)}</td>
      <td className="num">{ms(s.p95)}</td>
      <td className="num">{ms(s.jitter)}</td>
      <td className="num">{pct(s.failure_pct)}</td>
    </tr>
  );
  return (
    <section className="panel udp" aria-labelledby="udp-h">
      <div className="panel-head">
        <h2 id="udp-h">Does game traffic get through</h2>
        <Button onClick={run} busy={busy}>
          {res ? "Test again" : "Test UDP"}
        </Button>
      </div>
      {!res && !busy && (
        <p className="muted">
          Online games and relays both send UDP, which some campus, office and hotel networks block or slow down. This
          tests it next to ordinary pings. Takes about 10 seconds
        </p>
      )}
      {busy && (
        <p className="muted" role="status">
          Sending UDP and pings to two servers at the same moments
        </p>
      )}
      {err && <p className="err">{err}</p>}
      {res && !busy && (
        <>
          <p className="links-verdict" role="status">
            {res.summary}
          </p>
          <div className="table-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th scope="col">Sent to</th>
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
                    Unanswered
                  </th>
                </tr>
              </thead>
              <tbody>
                {res.servers.flatMap((s) => [row(`${s.name}, UDP`, s.udp), row(`${s.name}, ping`, s.ping)])}
              </tbody>
            </table>
          </div>
          <p className="footnote">{res.method}.</p>
        </>
      )}
    </section>
  );
}
