import type { WifiNetwork, WifiResult } from "../types";
import { useWidth } from "./RouteTrace";
import { Button, ms } from "./ui";
import { useCheck } from "./useCheck";

const H = 168;
const BASE = H - 24;
const FLOOR = -95;
const TOP = -25;
// what each band spans, and the channels worth naming on its axis
const BANDS: Record<WifiNetwork["band"], { from: number; to: number; ticks: number[]; mhz: (ch: number) => number }> = {
  "2.4 GHz": { from: 2400, to: 2486, ticks: [1, 6, 11], mhz: (c) => 2407 + 5 * c },
  "5 GHz": { from: 5160, to: 5900, ticks: [36, 52, 100, 116, 132, 149, 165], mhz: (c) => 5000 + 5 * c },
  "6 GHz": { from: 5940, to: 7120, ticks: [1, 49, 97, 145, 193], mhz: (c) => 5950 + 5 * c },
};

/** Every access point this PC hears on your band: as wide as the air it takes, as tall as it is loud. */
function Air({ networks, band }: { networks: WifiNetwork[]; band: WifiNetwork["band"] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const { from, to, ticks, mhz } = BANDS[band];
  const x = (f: number) => ((f - from) / (to - from)) * width;
  const y = (dbm: number) => BASE - ((Math.min(TOP, Math.max(FLOOR, dbm)) - FLOOR) / (TOP - FLOOR)) * (BASE - 24);
  const here = networks.filter((n) => n.band === band);
  const mine = here.find((n) => n.yours)!;
  const shape = (n: WifiNetwork) => {
    const a = x(n.low),
      b = x(n.high),
      slope = Math.min(6, (b - a) / 4);
    return `M${a} ${BASE}L${a + slope} ${y(n.dbm)}H${b - slope}L${b} ${BASE}`;
  };
  const middle = Math.min(width - 28, Math.max(28, x((mine.low + mine.high) / 2)));
  return (
    <div ref={ref} className="air">
      {width > 0 && (
        <svg
          width={width}
          height={H}
          role="img"
          aria-label={`${here.length} access points on ${band}. Yours uses channel ${mine.channel}`}
        >
          {here
            .filter((n) => !n.yours)
            .map((n, i) => (
              <path key={i} className={n.low < mine.high && n.high > mine.low ? "air-near" : "air-other"} d={shape(n)}>
                <title>{`${n.name || "Hidden network"}, channel ${n.channel}, ${n.dbm} dBm`}</title>
              </path>
            ))}
          <path className="air-mine" d={shape(mine)} />
          <text className="air-you" x={middle} y={y(mine.dbm) - 8}>
            Yours
          </text>
          <line className="air-floor" x1={0} x2={width} y1={BASE} y2={BASE} />
          {ticks.map((c) => (
            <text key={c} className="axis air-tick" x={Math.min(width - 12, x(mhz(c)))} y={H - 6}>
              {c}
            </text>
          ))}
        </svg>
      )}
    </div>
  );
}

export function WifiCheck() {
  const { res, busy, err, run } = useCheck<WifiResult>("/api/wifi");
  const link = res?.link;
  const onBand = link ? res.networks.filter((n) => n.band === link.band).length : 0;
  return (
    <section className="panel" aria-labelledby="wifi-h">
      <div className="panel-head">
        <h2 id="wifi-h">Wi-Fi, beyond the signal bars</h2>
        <Button onClick={run} busy={busy}>
          {res ? "Look again" : "Check my Wi-Fi"}
        </Button>
      </div>
      {!res && !busy && (
        <p className="muted">
          Full bars can still lag. Shows your band and channel, who else is on it, and how evenly your router answers.
          Takes about eight seconds and scans once, which can pause Wi-Fi for a moment, so not during a match. Windows
          counts nearby networks as location data and may ask or show its location icon. The list isn't saved or sent
        </p>
      )}
      {busy && (
        <p className="muted" role="status">
          Timing your router, then listening for networks nearby
        </p>
      )}
      {err && <p className="err">{err}</p>}
      {res && !busy && (
        <>
          <p className={res.ok === false ? "ready-verdict" : "ready-verdict ready-yes"} role="status">
            {res.summary}
          </p>
          {res.advice && <p className="watch-advice">{res.advice}</p>}
          {link && (
            <>
              <Air networks={res.networks} band={link.band} />
              <p className="air-caption">
                {onBand} access point{onBand === 1 ? "" : "s"} on {link.band}
                {res.networks.length > onBand && `, ${res.networks.length - onBand} on other bands`}.{" "}
                {res.sharing
                  ? `${res.sharing} loud enough to take turns with yours`
                  : "None loud enough to get in the way of yours"}
              </p>
              <dl className="wifi-facts">
                <div>
                  <dt>Your network</dt>
                  <dd>{link.name || "Hidden network"}</dd>
                </div>
                <div>
                  <dt>Channel</dt>
                  <dd>
                    {link.channel}, {link.width_mhz} MHz wide
                  </dd>
                </div>
                <div>
                  <dt>Signal</dt>
                  <dd>
                    {link.dbm} dBm, {link.signal_pct}%
                  </dd>
                </div>
                <div>
                  <dt>Link speed</dt>
                  <dd>
                    {link.down_mbps} down, {link.up_mbps} up Mbit/s{link.standard && `, ${link.standard}`}
                  </dd>
                </div>
                <div>
                  <dt>Channel busy</dt>
                  <dd>
                    {link.busy_pct == null
                      ? "Your access point doesn't say"
                      : `${link.busy_pct}% of the time, ${link.devices} device${link.devices === 1 ? "" : "s"}`}
                  </dd>
                </div>
                <div>
                  <dt>To your router</dt>
                  <dd>
                    {res.router?.received
                      ? `${ms(res.router.p50)} typical, worst 5% ${ms(res.router.p95)}${res.router_late ? ", but it answers pings late" : ""}`
                      : "It doesn't answer pings"}
                  </dd>
                </div>
              </dl>
            </>
          )}
          <p className="footnote">{res.method}.</p>
        </>
      )}
    </section>
  );
}
