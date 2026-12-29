// What a relay does, as two roads: straight to the game, or around through a server you rent.
// Lag is a mountain on the way. Put it somewhere, pick a road, and see whether the packets still have to climb it.
import { animate, BG, createStage, createView, moving, type V3, type View } from "./gl";

type Spot = "home" | "isp" | "far";
type Road = "direct" | "relay";
const HILL: Record<Spot, number> = { home: -14.6, isp: -8.2, far: 5 };
const SAYS: Record<Spot, Record<Road, [string, string, boolean]>> = {
  home: {
    direct: ["Lag in your Wi-Fi", "Every packet climbs it before it has even left your home.", false],
    relay: ["The relay doesn't help", "Both roads leave through the same Wi-Fi. Use a cable, or sit closer to the router.", false],
  },
  isp: {
    direct: ["Lag at your provider", "It sits on the one road out of your home.", false],
    relay: ["The relay doesn't help", "You reach the relay through your provider, so it is still in the way. Send them the times.", false],
  },
  far: {
    direct: ["Lag past your provider", "A bad stretch between networks, on the way to the game.", false],
    relay: ["This is what a relay can fix", "The packets go around, if the way through the relay is clear.", true],
  },
};
const STOPS: { name: string; at: [number, number] }[] = [
  { name: "Your PC", at: [-18, 0] },
  { name: "Router", at: [-11.4, 0] },
  { name: "Provider", at: [-5, 0] },
  { name: "Relay", at: [5, 10] },
  { name: "Game server", at: [18, 0] },
];

/** Both roads are the same until the provider. u runs from 0 to 1. */
function along(road: Road, u: number): [number, number] {
  const x = -18 + 36 * u;
  if (road === "direct" || x < -5) return [x, 0];
  const k = (x + 5) / 23;
  return [x, 10 * Math.sin(Math.PI * k ** 0.92) ** 0.9];
}

const COMMON = `#version 300 es
precision highp float;
uniform mat4 uView; uniform vec2 uHill; uniform float uTime, uPx;
const vec3 TEAL = vec3(.235,.812,.741), AMBER = vec3(.953,.665,.216), BG = vec3(${BG.map((v) => v.toFixed(4)).join(",")});
float hill(vec2 p) {
  vec2 d = p - vec2(uHill.x, -.6);
  float base = exp(-dot(d, d) / 11.);
  float rough = 1. + .3 * sin(p.x * 2.3 + 1.) * cos(p.y * 1.9) + .16 * sin(p.x * 5.1 + p.y * 4.3);
  return base * rough * uHill.y;
}
float ground(vec2 p) { return hill(p) + .12 * sin(p.x * .7 + uTime * .5) * sin(p.y * .8 - uTime * .35); }
`;
const LAND_V = `${COMMON}
layout(location=0) in vec3 aPos; out float vH, vFade, vTop;
void main() {
  float h = ground(aPos.xz); vTop = aPos.y;
  gl_Position = uView * vec4(aPos.x, mix(-.6, h, aPos.y), aPos.z, 1.);
  vH = hill(aPos.xz); vFade = (1. - smoothstep(18., 30., abs(aPos.x))) * (1. - smoothstep(9., 19., abs(aPos.z - 3.)));
}`;
const LAND_F = `${COMMON}
in float vH, vFade, vTop; uniform float uLine; out vec4 o;
void main() {
  float hot = smoothstep(.15, 1.6, vH); vec3 tint = mix(TEAL, AMBER, hot);
  o = uLine > .5 ? vec4(tint * vFade * mix(.2, .75, hot), 0.) : vec4(mix(BG, tint, vTop * clamp(vH, 0., 5.) * .07), 1.);
}`;
const DOT_V = `${COMMON}
layout(location=0) in vec4 aDot; out vec4 vC; uniform float uBase;
void main() { // aDot: x, z, size, brightness
  float h = ground(aDot.xy); gl_Position = uView * vec4(aDot.x, h + .14, aDot.y, 1.);
  float hot = smoothstep(.25, 1.6, hill(aDot.xy));
  gl_PointSize = clamp(uPx * aDot.z * 30. / gl_Position.w, uPx, uPx * 30.);
  vC = vec4(mix(mix(TEAL, AMBER, hot), vec3(1.), uBase * .35), aDot.w);
}`;
const DOT_F = `${COMMON}
in vec4 vC; out vec4 o;
void main() { float a = (1. - smoothstep(.6, 1., length(gl_PointCoord - .5) * 2.)) * vC.a; o = vec4(vC.rgb * a, a); }`;

export function roads() {
  const box = document.querySelector<HTMLElement>(".roads")!;
  const canvas = box.querySelector("canvas")!;
  const [title, detail] = [box.querySelector(".say b")!, box.querySelector(".say span")!];
  const labels = STOPS.map(({ name }) => {
    const el = Object.assign(document.createElement("span"), { className: "stop", textContent: name });
    box.querySelector(".view")!.append(el);
    return el;
  });
  let spot: Spot = "far", road: Road = "direct";
  const say = () => {
    const [a, b, good] = SAYS[spot][road];
    title.textContent = a;
    detail.textContent = b;
    box.classList.toggle("good", good);
  };

  let stage: ReturnType<typeof createStage> = null;
  try {
    stage = createStage(canvas);
  } catch (e) {
    console.warn("The 3D roads could not start", e);
  }
  let redraw = () => {};
  box.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.name === "spot") spot = input.value as Spot;
    else road = input.value as Road;
    say();
    redraw();
  });
  say();
  if (!stage) return box.classList.add("plain");

  const { gl, program, attribute } = stage;
  const land = program(LAND_V, LAND_F), dot = program(DOT_V, DOT_F);
  const landVao = gl.createVertexArray();
  gl.bindVertexArray(landVao);
  const W = 180, D = 46;
  const pos: number[] = [], fill: number[] = [], line: number[] = [];
  for (let j = 0; j < D; j++)
    for (let i = 0; i < W; i++) {
      const [x, z] = [(i / (W - 1) - 0.5) * 60, (j / (D - 1) - 0.5) * 36 + 3];
      const a = (j * W + i) * 2;
      pos.push(x, 1, z, x, 0, z);
      if (i === W - 1) continue;
      fill.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      line.push(a, a + 2);
    }
  attribute(0, 3, new Float32Array(pos));
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array([...fill, ...line]), gl.STATIC_DRAW);

  const TRAIL = 9, PACKETS = 26, STEPS = 260;
  const data = new Float32Array((STEPS * 2 + STOPS.length + PACKETS * TRAIL) * 4);
  const dotVao = gl.createVertexArray();
  gl.bindVertexArray(dotVao);
  const buffer = attribute(0, 4, data, gl.DYNAMIC_DRAW);

  const packets = Array.from({ length: PACKETS }, (_, i) => ({ u: i / PACKETS, road: road as Road }));
  const hill = { x: HILL.far, up: 5 };
  let time = 0, share = 0, drag = 0, turn = 0, view: View;
  const climb = ([x, z]: [number, number]) => Math.exp(-((x - hill.x) ** 2 + (z + 0.6) ** 2) / 11) * hill.up;

  function draw() {
    const { w, h, dpr } = stage!;
    const narrow = w < 700;
    const yaw = turn + (moving() ? Math.sin(time * 0.2) * 0.1 : 0) + (narrow ? 0.55 : -0.16);
    const pitch = narrow ? 0.62 : 0.4;
    const away = narrow ? 66 : Math.max(38, 74 / (w / h));
    const look: V3 = [narrow ? 1.5 : 0, 0, 3];
    const eye: V3 = [Math.sin(yaw) * Math.cos(pitch) * away, Math.sin(pitch) * away, 3 + Math.cos(yaw) * Math.cos(pitch) * away];
    view = createView({ eye, look, fov: narrow ? 0.72 : 0.5, shift: [0, narrow ? 0 : -0.06] }, w, h);
    const shared = { uView: view.m, uHill: [hill.x, hill.up], uTime: time, uPx: dpr };

    let n = 0;
    const put = (x: number, z: number, size: number, bright: number) => data.set([x, z, size, bright], n++ * 4);
    for (const r of ["direct", "relay"] as const) {
      const on = r === "relay" ? share : 1 - share;
      for (let i = 0; i < STEPS; i++) {
        const p = along(r, i / (STEPS - 1));
        const both = p[0] < -5;
        const lit = both ? (r === "direct" ? 1 : 0) : on;
        put(p[0], p[1], 2.3 + lit * 2, (0.2 + 0.55 * lit) * (lit < 0.5 && i % 5 > 2 ? 0 : 1)); // the road not taken is dashed
      }
    }
    STOPS.forEach((s, i) => put(...s.at, 17, i === 3 ? 0.25 + 0.75 * share : 1));
    for (const p of packets)
      for (let k = 0; k < TRAIL; k++) {
        const u = p.u - k * 0.0045;
        put(...along(p.road, Math.max(0, u)), 13 * (1 - k / TRAIL), u > 0 ? (1 - k / TRAIL) ** 2 * Math.min(1, (1 - p.u) * 20) : 0);
      }

    stage!.begin();
    land.use({ ...shared, uLine: 0 });
    gl.bindVertexArray(landVao);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1, 1);
    gl.drawElements(gl.TRIANGLES, fill.length, gl.UNSIGNED_INT, 0);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    land.use({ uLine: 1 });
    gl.drawElements(gl.LINES, line.length, gl.UNSIGNED_INT, fill.length * 4);
    gl.bindVertexArray(dotVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    gl.depthMask(false);
    dot.use({ ...shared, uBase: 0 });
    gl.drawArrays(gl.POINTS, 0, STEPS * 2);
    dot.use({ uBase: 1 });
    gl.drawArrays(gl.POINTS, STEPS * 2, n - STEPS * 2);
    gl.depthMask(true);
    stage!.end(1);

    STOPS.forEach((s, i) => {
      const { x, y } = view.project([s.at[0], climb(s.at) * 0.6, s.at[1]]);
      const half = labels[i].offsetWidth / 2 + 8;
      labels[i].style.transform = `translate(${Math.min(w - half, Math.max(half, x)).toFixed(1)}px, ${(y + 14).toFixed(1)}px) translateX(-50%)`;
      labels[i].style.opacity = i === 3 ? String(0.55 + 0.45 * share) : "1";
    });
  }

  function frame(dt: number) {
    time += dt;
    turn += (drag - turn) * (1 - Math.exp(-dt * 6));
    share += ((road === "relay" ? 1 : 0) - share) * (1 - Math.exp(-dt * 5));
    // the mountain sinks, then rises in the new place
    const there = Math.abs(hill.x - HILL[spot]) < 0.01;
    hill.up += ((there ? 5 : 0) - hill.up) * (1 - Math.exp(-dt * (there ? 3 : 9)));
    if (!there && hill.up < 0.12) hill.x = HILL[spot];
    for (const p of packets) {
      p.u += (dt * 0.15) / (1 + climb(along(p.road, p.u)) * 1.1); // slower uphill, so they queue
      if (p.u >= 1) Object.assign(p, { u: 0, road });
      if (along(p.road, p.u)[0] < -5) p.road = road;
    }
    draw();
  }
  function still() {
    Object.assign(hill, { x: HILL[spot], up: 5 });
    share = road === "relay" ? 1 : 0;
    for (const p of packets) p.road = road;
    draw();
  }
  redraw = () => moving() || still();
  new ResizeObserver(() => {
    stage!.resize();
    moving() ? draw() : still();
  }).observe(canvas);
  animate(canvas, frame, still);

  let from: number | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    from = e.clientX - drag * 260;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (from === null) return;
    drag = Math.max(-0.9, Math.min(0.9, (e.clientX - from) / 260));
    if (!moving()) {
      turn = drag;
      draw();
    }
  });
  for (const end of ["pointerup", "pointercancel"]) canvas.addEventListener(end, () => (from = null));
}
