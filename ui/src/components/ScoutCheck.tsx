import type { ScoutResult } from "../types";
import { Button, ms, pct } from "./ui";
import { useCheck } from "./useCheck";

/** Which rentable region is closest and steadiest from this line, before paying for a server. */
export function ScoutCheck() {
  const { res, busy, err, run } = useCheck<ScoutResult>("/api/scout");
  const reach = Math.max(1, ...(res?.places.map((p) => p.p95 ?? 0) ?? []));
  return (
    <section className="panel scout" aria-labelledby="scout-h">
      <div className="panel-head">
        <h2 id="scout-h">Where to rent the server</h2>
        <Button onClick={run} busy={busy}>
          {res ? "Time them again" : "Time the regions"}
        </Button>
      </div>
      {!res && !busy && (
        <p className="muted">
          Times the trip from this PC to AWS, Azure, Oracle Cloud and Vultr in India and Singapore, so you can pick a
          region before paying for anything. Takes about 15 seconds
        </p>
      )}
      {busy && <p className="muted">Timing ten regions side by side</p>}
      {err && <p className="err">{err}</p>}
      {res && !busy && (
        <>
          <ol className="places">
            {res.places.map((p) => (
              <li key={p.host} className={p.received ? "" : "off"}>
                <span className="place-name">
                  <strong>{p.region}</strong>
                  <span className="muted">{p.provider}</span>
                </span>
                <span className="reach" aria-hidden="true">
                  {p.p50 != null && p.p95 != null && (
                    <>
                      <span className="reach-tail" style={{ width: `${(p.p95 / reach) * 100}%` }} />
                      <span className="reach-mid" style={{ width: `${(p.p50 / reach) * 100}%` }} />
                    </>
                  )}
                </span>
                <span className="place-figs">
                  {p.received ? (
                    <>
                      {ms(p.p50)} <span className="muted">to {ms(p.p95)}</span>
                    </>
                  ) : (
                    "No reply"
                  )}
                  {p.received > 0 && p.failure_pct ? (
                    <span className="muted">, {pct(p.failure_pct)} failed</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
          <p className="footnote">
            Solid is the typical trip, faded reaches the worst 5%. {res.method}. This is only the first half of a
            relay's route. The half from the relay to the game server can't be timed until a server exists.
          </p>
        </>
      )}
    </section>
  );
}
