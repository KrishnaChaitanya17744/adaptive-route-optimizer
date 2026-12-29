import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

export const ms = (v: number | null | undefined, digits = 1) => (v == null ? "—" : `${v.toFixed(digits)} ms`);
/** "1 lag moment", "3 lag moments". */
export const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? "" : "s"}`;
export const pct = (v: number | null | undefined) => (v == null ? "—" : `${v.toFixed(v < 10 ? 1 : 0)}%`);

/** VALORANT-Win64-Shipping.exe -> VALORANT */
export const appName = (exe: string) => exe.replace(/\.exe$/i, "").replace(/-Win64-Shipping$/i, "");

export function timeAgo(iso: string | number) {
  const t = typeof iso === "number" ? iso * 1000 : Date.parse(iso);
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function Button(props: {
  children: ReactNode;
  onClick?: () => void;
  kind?: "primary" | "quiet" | "danger";
  disabled?: boolean;
  busy?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={props.type ?? "button"}
      className={`btn btn-${props.kind ?? "quiet"}`}
      onClick={() => props.onClick?.()} // without the event: some handlers take an argument of their own
      disabled={props.disabled || props.busy}
      aria-busy={props.busy || undefined}
    >
      {props.busy ? "Working…" : props.children}
    </button>
  );
}

/** Copies plain text, to paste to a friend, a forum or your ISP. */
export function CopyReport({ text }: { text: string }) {
  const [state, setState] = useState("Copy report");
  return (
    <Button
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => setState("Copied"),
          () => setState("Copying was blocked"),
        )
      }
    >
      {state}
    </Button>
  );
}

export function Segmented<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === props.value}
          className={o.value === props.value ? "on" : ""}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Notice(props: { tone?: "info" | "warn" | "bad" | "good"; children: ReactNode; action?: ReactNode }) {
  const tone = props.tone ?? "info";
  const Icon = { info: Info, warn: TriangleAlert, bad: CircleAlert, good: CircleCheck }[tone];
  const ref = useRef<HTMLDivElement>(null);
  // Results of a click can land above the scrolled view; bring them into sight.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div ref={ref} className={`notice notice-${tone}`} role={tone === "bad" ? "alert" : "status"}>
      <Icon className="notice-icon" size={16} strokeWidth={1.5} aria-hidden="true" />
      <div className="notice-body">{props.children}</div>
      {props.action && <div className="notice-action">{props.action}</div>}
    </div>
  );
}

export function PageHead(props: { title: string; children?: ReactNode }) {
  return (
    <header className="page-head">
      <h1>{props.title}</h1>
      {props.children && <p className="lede">{props.children}</p>}
    </header>
  );
}

export const METHOD_WORDS: Record<string, string> = {
  tcp: "TCP handshake",
  icmp: "ICMP ping",
  udp_echo: "UDP echo",
};
