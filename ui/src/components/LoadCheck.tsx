import { useState } from "react";
import { api } from "../api";
import type { Bufferbloat } from "../types";
import { Button, ms } from "./ui";

/** Opt-in bufferbloat test: latency idle vs while the line is busy. It downloads real data,
 *  so it never runs on its own. */
export function LoadCheck() {
  const [res, setRes] = useState<Bufferbloat | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      setRes(await api<Bufferbloat>("/api/bufferbloat", { method: "POST", body: {} }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const rows: [string, string, string][] = res
    ? [
        ["Line idle", ms(res.idle.p50), ms(res.idle.p95)],
        ["While downloading", ms(res.loaded.p50), ms(res.loaded.p95)],
        ["While uploading", ms(res.upload.p50), ms(res.upload.p95)],
      ]
    : [];

  return (
    <section className="panel loadcheck" aria-labelledby="loadcheck-h">
      <div className="panel-head">
        <h2 id="loadcheck-h">Lag when the line is busy</h2>
        <Button onClick={run} busy={busy}>
          {res ? "Test again" : "Run the test"}
        </Button>
      </div>
      {!res && !busy && (
        <p className="muted">
          Measures how much your ping rises while something downloads or uploads (bufferbloat), a common cause of lag
          spikes at home. Takes about 30 seconds and uses up to 200 MB, so avoid it on a metered hotspot
        </p>
      )}
      {busy && <p className="muted">Pinging with the line idle, then while the line is busy</p>}
      {err && <p className="err">{err}</p>}
      {res && !busy && (
        <>
          <div className="grade-line">
            <span className={`grade grade-${res.grade}`} aria-label={`Grade ${res.grade}`}>
              {res.grade}
            </span>
            <p>{res.summary}</p>
          </div>
          <table className="mini">
            <thead>
              <tr>
                <th scope="col"></th>
                <th scope="col" className="num">
                  Typical
                </th>
                <th scope="col" className="num">
                  Worst 5%
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, a, b]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td className="num">{a}</td>
                  <td className="num">{b}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="footnote">
            Reached {res.download_mbps} Mbit/s down and {res.upload_mbps} Mbit/s up, and used{" "}
            {res.downloaded_mb + res.uploaded_mb} MB. {res.method}.
          </p>
        </>
      )}
    </section>
  );
}
