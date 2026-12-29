import { useEffect, useState } from "react";
import {
  Activity as Pulse,
  ArrowLeftRight,
  Ban,
  CircleCheck,
  CircleX,
  Clock,
  Gamepad2,
  Hand,
  Lightbulb,
  Minus,
  TriangleAlert,
  Undo2,
  Wifi,
  type LucideIcon,
} from "lucide-react";
import { api } from "../api";
import { Heatmap } from "../components/Heatmap";
import { CopyReport, METHOD_WORDS, PageHead, count, ms, pct, timeAgo } from "../components/ui";
import type { BackendEvent, Report } from "../types";

const ACTION_WORDS: Record<string, string> = {
  none: "No change",
  recommend: "Suggested",
  applied: "Switched",
  deferred: "Waiting for session to end",
  blocked: "Couldn't switch",
  failed: "Switch failed",
  alert: "Alert",
};

const ACTION_ICONS: Record<string, LucideIcon> = {
  none: Minus,
  recommend: Lightbulb,
  applied: ArrowLeftRight,
  deferred: Clock,
  blocked: Ban,
  failed: CircleX,
  alert: TriangleAlert,
  recovered: CircleCheck,
  network: Wifi,
  fallback: Undo2,
  manual: Hand,
  app: Gamepad2,
  session: Pulse,
};

const STATE_WORDS = { steady: "Steady", spiky: "Spiky", loss: "Probes lost" } as const;

function dayLabel(ts: string | number) {
  const d = new Date(typeof ts === "number" ? ts * 1000 : Date.parse(ts));
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { day: "numeric", month: "long" });
}

function eventView(e: BackendEvent): { kind: string; title: string; lines: string[] } {
  const d = e.data;
  if (e.kind === "fallback")
    return { kind: "fallback", title: `Fell back to direct (${d.reason})`, lines: [d.action_reason].filter(Boolean) };
  if (e.kind === "alert")
    return d.state === "degraded"
      ? { kind: "alert", title: "Connection degraded", lines: [d.reason] }
      : { kind: "recovered", title: "Connection back to normal", lines: [] };
  if (e.kind === "app")
    return d.state === "started"
      ? {
          kind: d.healthy ? "app" : "alert",
          title: `${d.app} started`,
          lines: [d.reason.charAt(0).toUpperCase() + d.reason.slice(1)],
        }
      : { kind: "none", title: `${d.app} closed`, lines: [] };
  if (e.kind === "session")
    return {
      kind: "session",
      title: d.app === "Manual watch" ? "Lag watch finished" : `Lag watch finished, ${d.app}`,
      lines: [d.reason],
    };
  if (e.kind === "network_change")
    return {
      kind: "network",
      title: "New network",
      lines: [`Address changed from ${d.from_ip} to ${d.to_ip}. Measurements restarted`],
    };
  if (d.target)
    return {
      kind: "manual",
      title: `You chose ${d.target === "tunnel" ? "the relay" : "direct"}`,
      lines: [d.action_reason].filter(Boolean),
    };
  const action = d.action ?? "none";
  return { kind: action, title: ACTION_WORDS[action] ?? action, lines: [d.reason, d.action_reason].filter(Boolean) };
}

function todayFile() {
  const d = new Date();
  return `service_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}.jsonl`;
}

function fileDay(name: string) {
  const m = /^service_(\d{4})(\d{2})(\d{2})\.jsonl$/.exec(name);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** One day of the direct path, one tick per 15 minutes (structure after 21st's Status Bar). */
function SessionReport() {
  const [rep, setRep] = useState<Report | null>(null);
  const [missing, setMissing] = useState(false);
  const [days, setDays] = useState<string[]>([]);
  const [file, setFile] = useState(""); // "" = today
  useEffect(() => {
    api<{ name: string }[]>("/api/logs")
      .then((ls) =>
        setDays(
          ls
            .map((l) => l.name)
            .filter((n) => fileDay(n))
            .sort()
            .reverse(),
        ),
      )
      .catch(() => setDays([]));
  }, []);
  useEffect(() => {
    const load = () =>
      api<Report>(`/api/report${file ? `?file=${encodeURIComponent(file)}` : ""}`)
        .then((r) => {
          setRep(r);
          setMissing(false);
        })
        .catch(() => setMissing(true));
    load();
    if (file) return;
    const t = window.setInterval(load, 60_000); // only today's report changes
    return () => window.clearInterval(t);
  }, [file]);
  const picker = days.length > 0 && (days.length > 1 || days[0] !== todayFile()) && (
    <select className="day-pick" aria-label="Day" value={file} onChange={(e) => setFile(e.target.value)}>
      {!days.includes(todayFile()) && <option value="">Today</option>}
      {days.map((n) => (
        <option key={n} value={n === todayFile() ? "" : n}>
          {dayLabel(fileDay(n)! + "T12:00:00")}
        </option>
      ))}
    </select>
  );

  if (missing && !file) return null;
  if (!rep) return <p className="muted">Loading today's report</p>;
  const slots = new Map(rep.timeline.map((b) => [b.slot.slice(11), b]));
  const day = rep.timeline[0]?.slot.slice(0, 11) ?? "";
  const ticks = Array.from(
    { length: 96 },
    (_, i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`,
  );
  const direct = rep.targets.filter((t) => t.path === "direct");
  const counts = { steady: 0, spiky: 0, loss: 0 };
  rep.timeline.forEach((b) => counts[b.state]++);

  // plain text with the bad quarter hours, the part an ISP can check
  const bad = rep.timeline.filter((b) => b.state !== "steady");
  const text = [
    `Connection report for ${day.slice(0, 10)}, ${rep.cycles} measurements`,
    `15-minute blocks: ${counts.steady} steady, ${counts.spiky} spiky, ${counts.loss} with probes lost`,
    "",
    ...direct.map(
      (t) =>
        `${t.label}, ${METHOD_WORDS[t.method] ?? t.method}, ${t.samples} probes: typical ${ms(t.p50)}, worst 5% ${ms(t.p95)}, worst 1% ${ms(t.p99)}, no reply ${pct(t.failure_pct)}`,
    ),
    ...(bad.length
      ? [
          "",
          "Blocks that weren't steady:",
          ...bad.map(
            (b) => `${b.slot.slice(11)}  ${b.spikes} spikes, ${b.failed} without a reply, of ${b.samples} probes`,
          ),
        ]
      : []),
    "",
    `Spiky: at least 5% of samples were more than ${rep.spike_ms} ms above that target's median. Probes lost: at least 1% got no reply.`,
    "Measured from this PC, so Wi-Fi and other devices on the same connection are included.",
  ].join("\n");

  return (
    <section className="panel report" aria-labelledby="report-h">
      <div className="panel-head">
        <h2 id="report-h">
          {file ? `${dayLabel(fileDay(file)! + "T12:00:00")} on the direct path` : "Today on the direct path"}
        </h2>
        <span className="report-tools">
          <span className="meta">{count(rep.cycles, "cycle")}</span>
          {picker}
          <CopyReport key={file + rep.cycles} text={text} />
        </span>
      </div>
      <div
        className="strip"
        role="img"
        aria-label={`${counts.steady} steady, ${counts.spiky} spiky and ${counts.loss} lossy 15-minute blocks`}
      >
        {ticks.map((hhmm) => {
          const b = slots.get(hhmm);
          return (
            <span
              key={hhmm}
              className={`tick ${b ? `tick-${b.state}` : "tick-none"}`}
              title={
                b
                  ? `${hhmm}  ${STATE_WORDS[b.state]}: ${b.spikes} spikes, ${b.failed} failed of ${b.samples} probes`
                  : `${hhmm}  not measured`
              }
            />
          );
        })}
      </div>
      <div className="strip-axis meta">
        <span>00:00</span>
        <span>12:00</span>
        <span>24:00</span>
      </div>
      <ul className="legend">
        <li>
          <span className="tick tick-steady" />
          Steady {counts.steady}
        </li>
        <li>
          <span className="tick tick-spiky" />
          Spiky {counts.spiky}
        </li>
        <li>
          <span className="tick tick-loss" />
          Probes lost {counts.loss}
        </li>
      </ul>
      {direct.length > 0 && (
        <div className="table-wrap">
          <table className="targets">
            <thead>
              <tr>
                <th scope="col">Target</th>
                <th scope="col" className="num">
                  Typical
                </th>
                <th scope="col" className="num">
                  Worst 5%
                </th>
                <th scope="col" className="num">
                  Worst 1%
                </th>
                <th scope="col" className="num">
                  Spikes
                </th>
                <th scope="col" className="num">
                  No reply
                </th>
              </tr>
            </thead>
            <tbody>
              {direct.map((t) => (
                <tr key={t.target}>
                  <td>
                    <div className="t-name">{t.label}</div>
                    <div className="t-method">
                      {METHOD_WORDS[t.method] ?? t.method}, {t.samples} probes
                    </div>
                  </td>
                  <td className="num">{ms(t.p50)}</td>
                  <td className="num">{ms(t.p95)}</td>
                  <td className="num">{ms(t.p99)}</td>
                  <td className="num">{t.spikes}</td>
                  <td className="num">{pct(t.failure_pct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="footnote">
        Each tick is 15 minutes{day ? ` of ${day.slice(0, 10)}` : ""}. Spiky means at least 5% of samples were more than{" "}
        {rep.spike_ms} ms above that target's median; probes lost means at least 1% got no reply
      </p>
    </section>
  );
}

export function Activity({ events }: { events: BackendEvent[] }) {
  const items = events
    .filter((e) => ["decision", "fallback", "manual", "alert", "network_change", "app", "session"].includes(e.kind))
    .slice()
    .reverse();
  const meaningful = items.filter((e) => e.kind !== "decision" || e.data.should_switch || e.data.action !== "none");
  const shown = meaningful.length ? meaningful : items.slice(0, 20);

  // Events arrive newest first, so consecutive grouping keeps days in order.
  const days: { label: string; events: BackendEvent[] }[] = [];
  for (const e of shown) {
    const label = dayLabel(e.data.timestamp);
    if (days.at(-1)?.label !== label) days.push({ label, events: [] });
    days.at(-1)!.events.push(e);
  }

  return (
    <div>
      <PageHead title="Activity">
        How steady today has been, and every suggestion, switch, alert and network change with the reason. Routine "no
        change" checks are hidden unless nothing else has happened.
      </PageHead>
      <SessionReport />
      <Heatmap />
      {items.length === 0 && (
        <p className="timeline-empty">Nothing yet. The first decision comes after a few measurements</p>
      )}
      {days.map((day) => (
        <section key={day.label} className="day">
          <h2 className="day-head">
            {day.label} <span className="meta">{day.events.length}</span>
          </h2>
          <ol className="timeline">
            {day.events.map((e) => {
              const { kind, title, lines } = eventView(e);
              const Icon = ACTION_ICONS[kind] ?? Minus;
              return (
                <li key={e.v} className={`tl tl-${kind}`}>
                  <span className="tl-icon" aria-hidden="true">
                    <Icon size={16} strokeWidth={1.5} />
                  </span>
                  <div className="tl-what">
                    <strong>{title}</strong>
                    {lines.map((l) => (
                      <span key={l} className="muted">
                        {l}
                      </span>
                    ))}
                  </div>
                  <time className="tl-when">{timeAgo(e.data.timestamp)}</time>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
