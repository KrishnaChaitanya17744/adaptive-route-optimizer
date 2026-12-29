import { CircleCheck, TriangleAlert } from "lucide-react";
import type { ReadyResult } from "../types";
import { Button } from "./ui";
import { useCheck } from "./useCheck";

/** Eight seconds before a match: one answer, and the one thing to fix first. */
export function ReadyCheck() {
  const { res, busy, err, run } = useCheck<ReadyResult>("/api/ready");
  return (
    <section className="panel" aria-labelledby="ready-h">
      <div className="panel-head">
        <h2 id="ready-h">Ready to play</h2>
        <Button kind="primary" onClick={run} busy={busy}>
          {res ? "Check again" : "Check now"}
        </Button>
      </div>
      {!res && !busy && (
        <p className="muted">
          Eight seconds before a match: is the line steady, and is this PC using it for something else? Also in the tray
          menu, so you don't have to open the app
        </p>
      )}
      {busy && (
        <p className="muted" role="status">
          Timing your router and the internet for eight seconds
        </p>
      )}
      {err && <p className="err">{err}</p>}
      {res && !busy && (
        <>
          <p className={res.ready ? "ready-verdict ready-yes" : "ready-verdict"} role="status">
            {res.summary}
          </p>
          <ul className="ready-list">
            {res.checks.map((c) => (
              <li key={c.key} className={c.ok ? "" : "ready-bad"}>
                {c.ok ? (
                  <CircleCheck size={16} strokeWidth={1.5} aria-label="Fine" />
                ) : (
                  <TriangleAlert size={16} strokeWidth={1.5} aria-label="Needs attention" />
                )}
                <span>{c.title}</span>
                <span className="ready-text">{c.text}</span>
              </li>
            ))}
          </ul>
          <p className="footnote">{res.method}.</p>
        </>
      )}
    </section>
  );
}
