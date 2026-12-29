import type { Route } from "../types";

/**
 * The product's signature: two rails, direct on top and relay below. The rail carrying traffic is solid
 * with a node on it; the other is dashed. Used wherever a path is named, nowhere else.
 */
export function PathGlyph({ active, size = 20 }: { active: Route | null; size?: number }) {
  const h = Math.round(size * 0.6);
  const rail = (y: number, on: boolean) => (
    <g className={on ? "rail on" : "rail"}>
      <line x1={1} x2={size - 1} y1={y} y2={y} />
      {on && <circle cx={size * 0.68} cy={y} r={2.25} />}
    </g>
  );
  return (
    <svg className="path-glyph" width={size} height={h} viewBox={`0 0 ${size} ${h}`} aria-hidden="true">
      {rail(2.5, active === "direct")}
      {rail(h - 2.5, active === "tunnel")}
    </svg>
  );
}
