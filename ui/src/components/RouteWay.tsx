import { useState } from "react";
import type { RouteView, Status } from "../types";
import { Button, ms } from "./ui";
import { useCheck } from "./useCheck";

const PLACE = {
  router: "Your router",
  home: "Second router at home",
  isp: "Inside your ISP",
  public: "On the internet",
  silent: "Doesn't answer",
  target: "The server",
};

/** Without the "(TCP 443)" of the regular measurement: this check always uses ICMP. */
const plain = (label: string) => label.replace(/ \((TCP|ICMP)[^)]*\)$/, "");

/** Every stop on the way. The bars are a waterfall: each starts where the one before ended, so the longest
 *  bar is where most of the delay is added. */
export function RouteWay({ status }: { status: Status | null }) {
  const { res, busy, err, run } = useCheck<RouteView>("/api/path");
  const [target, setTarget] = useState("");
  const direct = (status?.last_cycle?.results ?? []).filter((r) => r.path === "direct" && r.role !== "relay");
  const targets = direct.filter((r, i) => direct.findIndex((x) => x.host === r.host) === i); // one per server, whatever the method
  const total = Math.max(1, ...(res?.stops.map((s) => s.delay_ms ?? 0) ?? []));
  const top = Math.max(...(res?.stops.map((s) => s.added_ms ?? 0) ?? [0]));
  return (
    <section className="panel" aria-labelledby="way-h">
      <div className="panel-head">
        <h2 id="way-h">Every stop on the way</h2>
        <span className="report-tools">
          {targets.length > 1 && (
            <select className="day-pick" aria-label="Server" value={target} onChange={(e) => setTarget(e.target.value)}>
              {targets.map((t, i) => (
                <option key={t.name} value={i ? t.name : ""}>
                  {plain(t.label || t.name)}
                </option>
              ))}
            </select>
          )}
          <Button onClick={() => run({ target })} busy={busy}>
            {res ? "Trace again" : "Trace the route"}
          </Button>
        </span>
      </div>
      {!res && !busy && (
        <p className="muted">
          Follows your traffic from router to router and shows which stretch adds the delay. Takes about 10 seconds
        </p>
      )}
      {busy && <p className="muted">Timing every stop at once</p>}
      {err && <p className="err">{err}</p>}
      {res && !busy && (
        <>
          <p className="links-verdict">{res.summary}</p>
          <ol className="way">
            {res.stops.map((s) => (
              <li
                key={s.hop}
                className={
                  s.added_ms != null && s.added_ms === top && top > 0
                    ? "way-stop way-top"
                    : s.ip
                      ? "way-stop"
                      : "way-stop way-silent"
                }
              >
                <span className="way-n">{s.hop}</span>
                <span className="way-name">
                  <span>{s.place === "target" ? plain(res.target) : PLACE[s.place]}</span>
                  {s.ip && <span className="t-method">{s.name ? `${s.name}, ${s.ip}` : s.ip}</span>}
                </span>
                <span className="way-bar" aria-hidden="true">
                  {s.delay_ms != null && (
                    <span
                      style={{
                        left: `${((s.delay_ms - s.added_ms!) / total) * 100}%`,
                        width: `${(s.added_ms! / total) * 100}%`,
                      }}
                    />
                  )}
                </span>
                <span className="way-ms">{s.added_ms == null ? "" : `+${ms(s.added_ms, 0)}`}</span>
              </li>
            ))}
          </ol>
          <p className="footnote">
            {res.stops.at(-1)?.reached && `The server answered in ${ms(res.stops.at(-1)!.median_ms, 0)}. `}
            {res.method}. Names are what each owner published.
          </p>
        </>
      )}
    </section>
  );
}
