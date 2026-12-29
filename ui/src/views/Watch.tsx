import { Flag, PictureInPicture2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Fixes } from "../components/Fixes";
import { FaultScore } from "../components/FaultScore";
import { Button, CopyReport, Notice, PageHead, appName, count, ms, pct } from "../components/ui";
import { useGames } from "../components/Games";
import { sessionCard } from "../components/sessionCard";
import type { LiveWatch, MarkVerdict, Session, SessionSummary, Settings } from "../types";

const LIVE_S = 120;
const length = (s: number) =>
  s < 60
    ? `${Math.round(s)} s`
    : s < 3600
      ? `${Math.round(s / 60)} min`
      : `${Math.floor(Math.round(s / 60) / 60)} h ${String(Math.round(s / 60) % 60).padStart(2, "0")} min`;
const when = (iso: string) =>
  new Date(iso).toLocaleString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const clock = (iso: string, t: number) =>
  new Date(Date.parse(iso) + t * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

function Live({
  live,
  lagKey,
  act,
  verdict,
}: {
  live: LiveWatch;
  lagKey: string | null;
  act: (a: "stop" | "mark") => void;
  verdict: MarkVerdict | null;
}) {
  const now = [...live.rows].reverse().find((r) => r.n !== undefined)?.n;
  const signal = live.rows.at(-1)?.w;
  return (
    <section className="panel watch-live" aria-labelledby="live-h">
      <div className="panel-head">
        <h2 id="live-h">
          <span className="live-dot" aria-hidden="true" />
          Watching {live.app === "Manual watch" ? "your connection" : appName(live.app)}
        </h2>
        <span className="meta">{length(live.seconds)}</span>
      </div>
      <div className="live-now">
        <span className="live-ms">
          {now == null ? "—" : Math.round(now)}
          <small>ms</small>
        </span>
        <span className="live-side">
          <span>
            {live.typical_ms == null
              ? "Waiting for the first replies"
              : `Typical ${ms(live.typical_ms)}, ${count(live.moments.length, "lag moment")} so far`}
          </span>
          <span className="muted">
            {live.target}
            {signal != null && `, Wi-Fi signal ${signal}%`}
          </span>
        </span>
        <span className="live-actions">
          <Button kind="primary" onClick={() => act("mark")}>
            <Flag size={16} strokeWidth={1.5} aria-hidden="true" />I felt lag
          </Button>
          <Button onClick={() => act("stop")}>Stop</Button>
          {window.aro && (
            <Button onClick={() => window.aro?.toggleMini()}>
              <PictureInPicture2 size={16} strokeWidth={1.5} aria-hidden="true" />
              Mini window
            </Button>
          )}
        </span>
      </div>
      {verdict && (
        <p className={`mark-verdict ${verdict.network ? "yes" : ""}`} role="status">
          {verdict.text}
        </p>
      )}
      <FaultScore
        points={live.rows}
        moments={live.moments}
        marks={live.marks}
        started={live.started}
        from={Math.max(0, live.seconds - LIVE_S)}
        to={Math.max(live.seconds, 20)}
      />
      {lagKey && <p className="footnote">In a game, press {lagKey} the moment you feel lag. A beep confirms it.</p>}
    </section>
  );
}

/** The session as plain text. */
function reportText(s: Session) {
  const st = (name: string, x: Session["stats"]["router"]) =>
    `${name}: typical ${ms(x.p50)}, worst 5% ${ms(x.p95)}, jitter ${ms(x.jitter)}, no reply ${pct(x.failure_pct)}`;
  return [
    `${appName(s.app)}, ${when(s.started)}, ${length(s.seconds)}`,
    s.headline,
    ...(s.advice ? [`What to try: ${s.advice}`] : []),
    "",
    st("Router", s.stats.router),
    st("First ISP hop", s.stats.isp),
    st(`Internet (${s.target})`, s.stats.internet),
    ...(s.moments.length
      ? ["", "Lag moments:", ...s.moments.map((m) => `${clock(s.started, m.start)}  ${m.text}`)]
      : []),
    ...(s.marks.length ? ["", "Lag I felt:", ...s.marks.map((m) => `${clock(s.started, m.t)}  ${m.text}`)] : []),
    ...(s.pattern ? ["", s.pattern] : []),
    ...(s.wifi_moves ? ["", s.wifi_moves] : []),
    "",
    `How it was measured: ${s.method}.`,
  ].join("\n");
}

/** The session as a picture on the clipboard, for a chat. */
function CopyPicture({ s }: { s: Session }) {
  const [state, setState] = useState("Copy picture");
  const copy = async () => {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": await sessionCard(s, when(s.started), length(s.seconds)) }),
      ]);
      setState("Copied");
    } catch {
      setState("Copying was blocked");
    }
  };
  return <Button onClick={copy}>{state}</Button>;
}

/** "Did it help?": lag moments per hour against the last session of the same game. Short sessions say too little. */
function against(s: SessionSummary, past: SessionSummary[]) {
  const long = (x: SessionSummary) => x.seconds >= 600;
  const before = past.find((p) => p.app === s.app && p.started < s.started && long(p));
  if (!before || !long(s)) return null;
  const rate = (x: SessionSummary) => (x.moments.length / x.seconds) * 3600;
  const show = (r: number) => (r < 10 ? r.toFixed(1) : r.toFixed(0));
  return `${show(rate(s))} lag moments an hour, ${show(rate(before))} the time before (${when(before.started)})`;
}

function Detail({ id, past }: { id: string; past: SessionSummary[] }) {
  const [s, setS] = useState<Session | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    setS(null);
    setErr(null);
    setAll(false);
    api<Session>(`/api/sessions/view?id=${id}`)
      .then(setS)
      .catch((e) => setErr(e.message));
  }, [id]);
  if (err) return <Notice tone="bad">{err}</Notice>;
  if (!s) return <p className="muted">Loading the session</p>;
  const worst = [...s.moments].sort((a, b) => b.lost - a.lost || (b.extra_ms ?? 0) - (a.extra_ms ?? 0));
  const shown = all ? s.moments : worst.slice(0, 6).sort((a, b) => a.start - b.start);
  const compared = against(s, past);
  const rows = [
    ["Your router", s.stats.router],
    ["First ISP hop", s.stats.isp],
    ["Internet", s.stats.internet],
  ] as const;
  return (
    <section className="panel watch-detail" aria-labelledby="detail-h">
      <div className="panel-head">
        <h2 id="detail-h">{appName(s.app)}</h2>
        <span className="report-tools">
          <span className="meta">
            {when(s.started)}, {length(s.seconds)}
          </span>
          <CopyPicture key={`${s.id}-picture`} s={s} />
          <CopyReport key={s.id} text={reportText(s)} />
        </span>
      </div>
      <p className="watch-headline">{s.headline}</p>
      {compared && <p className="watch-advice">{compared}</p>}
      {s.advice && (
        <p className="watch-advice">
          <strong>What to try:</strong> {s.advice}
        </p>
      )}
      {s.wifi_moves && <p className="watch-advice">{s.wifi_moves}</p>}
      {s.pattern && <Notice>{s.pattern}</Notice>}
      <FaultScore
        points={s.timeline}
        moments={s.moments}
        marks={s.marks.map((m) => m.t)}
        started={s.started}
        from={s.timeline[0].t}
        to={s.timeline[0].t + s.seconds}
      />
      {s.marks.length > 0 && (
        <>
          <h3>When you felt lag</h3>
          <ul className="moments">
            {s.marks.map((m) => (
              <li key={m.t}>
                <time>{clock(s.started, m.t)}</time>
                <span>{m.text}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {s.moments.length > 0 && (
        <>
          <h3>{all || s.moments.length <= 6 ? "Every lag moment" : "The worst lag moments"}</h3>
          <ul className="moments">
            {shown.map((m) => (
              <li key={m.start}>
                <time>{clock(s.started, m.start)}</time>
                <span>{m.text}</span>
              </li>
            ))}
          </ul>
          {s.moments.length > 6 && (
            <div className="actions">
              <Button onClick={() => setAll(!all)}>
                {all ? "Show the worst six" : `Show all ${s.moments.length}`}
              </Button>
            </div>
          )}
        </>
      )}
      <table className="mini">
        <thead>
          <tr>
            <th scope="col">Measured to</th>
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
              No reply
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, st]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td className="num">{ms(st.p50)}</td>
              <td className="num">{ms(st.p95)}</td>
              <td className="num">{ms(st.jitter)}</td>
              <td className="num">{pct(st.failure_pct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="footnote">
        Internet is {s.target}. {s.wifi_min_pct != null && `Wi-Fi signal never dropped below ${s.wifi_min_pct}%. `}
        {s.method}.
      </p>
    </section>
  );
}

export function Watch({ open }: { open: string | null }) {
  const [live, setLive] = useState<LiveWatch | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [picked, setPicked] = useState<string | null>(open);
  const [verdict, setVerdict] = useState<MarkVerdict | null>(null);
  const { games } = useGames();
  const [auto, setAuto] = useState(true);
  const [lagKey, setLagKey] = useState<string | null>(null);
  const [keyTaken, setKeyTaken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api<LiveWatch>("/api/watch")
        .then(setLive)
        .catch(() => setLive(null)),
    [],
  );
  const active = !!live?.active;
  useEffect(() => {
    load();
    const t = window.setInterval(load, 1000);
    return () => window.clearInterval(t);
  }, [load]);
  useEffect(() => {
    if (!active)
      api<SessionSummary[]>("/api/sessions")
        .then(setSessions)
        .catch(() => {});
  }, [active]);
  useEffect(() => {
    api<Settings>("/api/settings")
      .then((s) => setAuto(s.lag_watch))
      .catch(() => {});
    window.aro?.lagKey().then((k) => {
      setLagKey(k);
      setKeyTaken(!k);
    });
  }, []);

  const act = async (action: "start" | "stop" | "mark") => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ verdict?: MarkVerdict | null }>("/api/watch", { method: "POST", body: { action } });
      setVerdict(r.verdict ?? null);
      if (action === "stop") setPicked(null);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const waiting = (games ?? []).filter((g) => !g.ignored).map((g) => g.name);
  const more = waiting.length > 3 ? ` or ${waiting.length - 3} more` : "";
  const waitingFor = waiting.length ? `Waiting for ${waiting.slice(0, 3).join(", ")}${more}. ` : "";
  const current = picked ?? sessions[0]?.id ?? null;
  return (
    <div className="watch">
      <PageHead title="Lag watch">
        Times your router, your ISP and the internet every second while you play, then shows where each lag spike
        started.
      </PageHead>
      {err && <Notice tone="bad">{err}</Notice>}
      {keyTaken && (
        <Notice tone="warn">
          Another app already uses Ctrl + Alt + L, so the lag key is off. The button on this page still works.
        </Notice>
      )}
      {live?.active ? (
        <Live live={live} lagKey={lagKey} act={act} verdict={verdict} />
      ) : (
        <section className="panel watch-idle">
          <div>
            <h2>{auto ? "Starts by itself when a game opens" : "Automatic watching is off"}</h2>
            <p className="muted">
              {auto
                ? `${waitingFor}Choose which games on the Apps page.`
                : "Start it by hand before you play, or turn it on in Settings."}
              {lagKey && ` Press ${lagKey} in a game the moment you feel lag.`}
            </p>
          </div>
          <Button kind="primary" onClick={() => act("start")} busy={busy}>
            Start watching now
          </Button>
        </section>
      )}
      {sessions.length > 0 && (
        <div className="watch-past">
          <ul className="session-list" aria-label="Past sessions">
            {sessions.map((s) => (
              <li key={s.id}>
                <button type="button" aria-pressed={s.id === current} onClick={() => setPicked(s.id)}>
                  <span className="session-top">
                    <strong>{appName(s.app)}</strong>
                    <span className="meta">{length(s.seconds)}</span>
                  </span>
                  <span className="muted">{when(s.started)}</span>
                  <span className={s.moments.length ? "session-count some" : "session-count"}>
                    {s.moments.length ? count(s.moments.length, "lag moment") : "No lag"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {current && <Detail id={current} past={sessions} />}
        </div>
      )}
      {sessions.length > 0 && !active && <Fixes />}
      {!sessions.length && !active && <p className="muted">Sessions of 30 seconds or longer are kept here</p>}
    </div>
  );
}
