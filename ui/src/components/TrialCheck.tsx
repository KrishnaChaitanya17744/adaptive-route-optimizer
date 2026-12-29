import { useEffect, useState } from "react";
import { api } from "../api";
import type { Trials } from "../types";
import { Button, ms, pct } from "./ui";

const WORDS = { better: "Better", worse: "Worse", same: "No clear difference" };

/** Name a setup, measure it, change one thing, measure again. Says "too close to call" when it is. */
export function TrialCheck() {
  const [res, setRes] = useState<Trials | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<Trials>("/api/trials")
      .then(setRes)
      .catch((e) => setErr(e.message));
  }, []);
  const post = async (body: { name: string } | { clear: true }) => {
    setBusy("name" in body ? body.name : "");
    setErr(null);
    try {
      setRes(await api<Trials>("/api/trials", { method: "POST", body }));
      setName("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const list = res?.trials ?? [];
  return (
    <section className="panel" aria-labelledby="trial-h">
      <div className="panel-head">
        <h2 id="trial-h">Test a change</h2>
        {list.length > 0 && (
          <Button disabled={busy !== null} onClick={() => post({ clear: true })}>
            Start over
          </Button>
        )}
      </div>
      <p className="muted">
        {list.length === 0
          ? "Does the desk by the router beat the sofa? A cable, or 5 GHz? Name how things are now and measure, change one thing, then measure again"
          : "To be sure, measure the first setup once more at the end. If it changed too, your line changed and not your setup"}
      </p>
      <form
        className="relay-form"
        onSubmit={(e) => {
          e.preventDefault();
          post({ name });
        }}
      >
        <label>
          {list.length ? "What's different now" : "How it is now"}
          <input
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            placeholder={list.length ? "Next to the router" : "Desk"}
          />
        </label>
        <Button type="submit" kind="primary" busy={!!busy} disabled={!name.trim() || busy !== null}>
          Measure for 20 seconds
        </Button>
      </form>
      {busy && (
        <p className="muted trial-note" role="status">
          Measuring {busy}. Leave everything as it is until this is done
        </p>
      )}
      {err && <p className="err trial-note">{err}</p>}
      {res?.summary && !busy && (
        <p className="links-verdict trial-note" role="status">
          {res.summary}
        </p>
      )}
      {list.length > 0 && (
        <div className="table-scroll">
          <table className="mini">
            <thead>
              <tr>
                <th scope="col">Setup</th>
                <th scope="col" className="num">
                  Average
                </th>
                <th scope="col" className="num">
                  Worst 5%
                </th>
                <th scope="col" className="num">
                  To router
                </th>
                <th scope="col" className="num">
                  No reply
                </th>
                <th scope="col">Against {list[0].name}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((t, i) => (
                <tr key={`${t.at}-${i}`}>
                  <th scope="row">
                    {t.name}
                    <span className="t-method">
                      {t.connection}
                      {t.wifi_signal_pct != null && `, signal ${t.wifi_signal_pct}%`}
                    </span>
                  </th>
                  <td className="num">{ms(t.average)}</td>
                  <td className="num">{ms(t.internet.p95)}</td>
                  <td className="num">{ms(t.router?.p50)}</td>
                  <td className="num">{pct(t.internet.failure_pct)}</td>
                  <td className={t.against_first ? `trial-${t.against_first}` : "muted"}>
                    {t.against_first ? WORDS[t.against_first] : "First"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.length > 0 && <p className="footnote">{res!.method}.</p>}
    </section>
  );
}
