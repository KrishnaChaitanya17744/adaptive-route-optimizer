// Every second of the example match is one dot, and you fly over them: left to right is two minutes, height is ping,
// and the lag stands up as mountains. Scrolling tilts it into a map, then each dot flies to its place on the page.
import { example, momentAt, PLACES, SECONDS } from "./example";
import { BG, createStage, createView, type V3, type View } from "./gl";

const PER_ROW = 120;
const ROWS = SECONDS / PER_ROW;
const HALF_W = 31;
const DEPTH = 0.95;
const AHEAD = 8; // rows pass under the camera before they come back on the horizon
const FOV = 0.56;

const height = (ms: number) => Math.max(0, ms - 26) ** 0.82 * 0.055;
const wrap = (v: number, n: number) => ((v % n) + n) % n;

const COMMON = `#version 300 es
precision highp float;
uniform mat4 uView; uniform float uRise, uFold, uTop, uFlow, uShift, uTime;
uniform vec3 uRings[3]; uniform vec2 uPointer;
const vec3 TEAL = vec3(.235,.812,.741), AMBER = vec3(.953,.665,.216), BG = vec3(${BG.map((v) => v.toFixed(4)).join(",")});
float grow(float t) { return smoothstep(t, t + .35, uRise * 1.35) * (1. - uFold); }
float haze(float w) { return mix(1. - smoothstep(30., 76., w), 1., uTop); }
float zOf(float row) { return uShift - mod(${ROWS - 1}. - row - uFlow, ${ROWS}.) * ${DEPTH}; }
float ring(vec2 p) {
  float s = 0.;
  for (int i = 0; i < 3; i++) {
    float age = uRings[i].z; if (age < 0.) continue;
    float d = distance(p, uRings[i].xy) - age * 17.;
    s += exp(-d * d * .3) * exp(-age * 1.15);
  }
  return s * (1. - uTop);
}
float torch(vec2 p) { vec2 d = p - uPointer; return exp(-dot(d, d) / 26.) * (1. - uTop); }
`;

const RIDGE_V = `${COMMON}
layout(location=0) in vec3 aPos; layout(location=1) in float aLag; layout(location=2) in float aT; layout(location=3) in float aTop;
out float vLag, vTop, vHaze, vH, vT, vRow, vLit;
void main() {
  vec3 p = vec3(aPos.xy, zOf(aPos.z)); float r = ring(p.xz);
  p.y = (p.y * grow(aT) + r * 1.5) * aTop - (1. - aTop) * .6;
  gl_Position = uView * vec4(p, 1.);
  vLag = aLag; vTop = aTop; vHaze = haze(gl_Position.w); vH = p.y; vT = aT; vRow = aPos.z; vLit = r * 1.4 + torch(p.xz) * .55;
}`;
const RIDGE_F = `${COMMON}
in float vLag, vTop, vHaze, vH, vT, vRow, vLit; uniform float uLine, uFlat; out vec4 o;
void main() {
  vec3 tint = mix(TEAL, AMBER, vLag);
  float fade = vHaze * (1. - uFlat);
  if (uLine > .5) {
    // packets running along each line, brighter at the front
    float seed = fract(sin(vRow * 91.17) * 437.5);
    float behind = fract(uTime * (.05 + .06 * seed) + seed - vT);
    float packet = pow(1. - behind, 60.) * step(.35, fract(seed * 7.)) * (1. - uTop);
    vec3 c = tint * mix(.27, .8, vLag) + mix(tint, vec3(1.), .55) * packet * 1.3 + tint * vLit;
    o = vec4(c * fade, 0.); return;
  }
  float glow = min(clamp(vH, 0., 5.) * (.045 + .03 * vLag), .24) * vTop;
  o = vec4(mix(BG, tint, (glow + vLit * .05 * vTop) * fade), 1.);
}`;

const DOT_V = `${COMMON}
layout(location=0) in vec3 aPos; layout(location=1) in float aLag; layout(location=2) in float aT; layout(location=3) in vec2 aEnd;
layout(location=4) in float aSeed;
uniform float uSort, uPx, uAspect; out float vLag, vA;
void main() {
  vec3 p = vec3(aPos.xy, zOf(aPos.z)); float r = ring(p.xz);
  p.y = p.y * grow(aT) + r * 1.5;
  vec4 c = uView * vec4(p, 1.); vec3 q = c.xyz / c.w;
  float k = smoothstep(aSeed * .5, aSeed * .5 + .5, uSort), mid = sin(3.14159 * k);
  float turn = aSeed * 19. + k * 5.;
  // on the way the dots swirl, and some pass close by
  q.xy = mix(q.xy, aEnd, k) + mid * vec2(sin(turn) / uAspect, cos(turn)) * (.12 + .3 * fract(aSeed * 13.));
  float close = 1. + mid * 3.5 * pow(fract(aSeed * 29.), 3.);
  float near = uPx * (2.6 + aLag * 1.6 + r * 3.) * 24. / c.w;
  float size = mix(mix(near, uPx * mix(2.4, 4.2, aLag), uTop), uPx * mix(1.9, 3.8, aLag), k) * close;
  gl_Position = vec4(q.xy, mix(q.z - .0006, 0., k), 1.);
  gl_PointSize = clamp(size, uPx * 1.2, uPx * 14.);
  vLag = aLag;
  float calm = mix(haze(c.w) * .8, .5, max(uTop, k));
  vA = mix(calm, mix(max(haze(c.w), .0), 1., max(uTop, k)), aLag) / mix(1., close, .5);
}`;
const DOT_F = `${COMMON}
in float vLag, vA; out vec4 o;
void main() {
  float r = length(gl_PointCoord - .5) * 2.; float a = (1. - smoothstep(.72, 1., r)) * vA;
  o = vec4(mix(TEAL, AMBER, vLag) * a, a);
}`;

export interface Look {
  tilt: number; // 0 flying over it, 1 seen from above
  sort: number; // 0 in the landscape, 1 in the rows on the page
  rise: number;
  flow: number; // how many rows it has moved
  time: number;
  sway: [number, number];
}

/** `calm` leaves the lag out: the same two hours as a quiet sea. */
export function createField(canvas: HTMLCanvasElement, calm = false) {
  const stage = createStage(canvas);
  if (!stage) return null;
  const { gl } = stage;
  const ridge = stage.program(RIDGE_V, RIDGE_F);
  const dots = stage.program(DOT_V, DOT_F);

  const late = (t: number) => !calm && !!momentAt[t];
  const place = (t: number): V3 => [
    ((t % PER_ROW) / (PER_ROW - 1) - 0.5) * 2 * HALF_W,
    height(calm ? Math.min(example.n[t], 40) * 1.12 : example.n[t]),
    Math.floor(t / PER_ROW),
  ];
  const sweep = (t: number) => (t % PER_ROW) / PER_ROW;

  // ridges: for each second a point on the line and one on the ground below it
  const ridgeVao = gl.createVertexArray();
  gl.bindVertexArray(ridgeVao);
  const pos: number[] = [], lag: number[] = [], when: number[] = [], top: number[] = [], fill: number[] = [], line: number[] = [];
  for (let t = 0; t < SECONDS; t++) {
    for (const up of [1, 0]) {
      pos.push(...place(t));
      lag.push(late(t) ? 1 : 0);
      when.push(sweep(t));
      top.push(up);
    }
    if (t % PER_ROW === PER_ROW - 1) continue;
    const a = t * 2;
    fill.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    line.push(a, a + 2);
  }
  [pos, lag, when, top].forEach((data, i) => stage.attribute(i, i ? 1 : 3, new Float32Array(data)));
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array([...fill, ...line]), gl.STATIC_DRAW);

  // dots: all of them for the ping line, and the lagging ones once more for the rows
  const all = Array.from({ length: SECONDS }, (_, t) => t);
  const dotSeconds = [...all, ...all.filter(late)];
  const dotVao = gl.createVertexArray();
  gl.bindVertexArray(dotVao);
  stage.attribute(0, 3, new Float32Array(dotSeconds.flatMap(place)));
  stage.attribute(1, 1, new Float32Array(dotSeconds.map((t) => (late(t) ? 1 : 0))));
  stage.attribute(2, 1, new Float32Array(dotSeconds.map(sweep)));
  const seeds = dotSeconds.map((t) => 0.6 * (t / SECONDS) + 0.4 * Math.abs(Math.sin(t * 91.7)));
  stage.attribute(4, 1, new Float32Array(seeds));
  const ends = new Float32Array(dotSeconds.length * 2);
  const endBuffer = stage.attribute(3, 2, ends, gl.DYNAMIC_DRAW);

  let view: View = createView({ eye: [0, 9, 30], look: [0, 0, 0], fov: FOV }, 1, 1);
  let flow = 0, shift = 0, now = 0, nextRing = 0;
  const rings = [0, 1, 2].map(() => ({ x: 0, z: 0, at: -99 }));
  let pointer: [number, number] = [999, 999];

  /** Where the dots land: measured from the empty boxes on the page. */
  function layout(strip?: HTMLElement, rows: HTMLElement[] = []) {
    stage!.resize();
    if (!strip) return;
    const { w, h } = stage!;
    const origin = canvas.getBoundingClientRect();
    const boxes = [strip, ...rows].map((el) => el.getBoundingClientRect());
    const highest = Math.max(...example.n);
    dotSeconds.forEach((t, i) => {
      const box = i < SECONDS ? boxes[0] : boxes[1 + PLACES.indexOf(momentAt[t]!.cause)];
      const x = box.left - origin.left + (t / SECONDS) * box.width;
      const y = box.bottom - origin.top - 3 - (example.n[t] / highest) * (box.height - 6);
      ends[i * 2] = (x / w) * 2 - 1;
      ends[i * 2 + 1] = 1 - (y / h) * 2;
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, endBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, ends);
  }

  function camera({ tilt, sway, time }: Look) {
    const { w, h } = stage!;
    const narrow = w < 860;
    const free = 1 - tilt;
    const mix = (a: number, b: number) => a + (b - a) * tilt;
    const pitch = mix(calm ? 0.2 : 0.25, 1.55) + (sway[1] * 0.045 + Math.sin(time * 0.21) * 0.02) * free;
    // it swings around while it tilts, so the turn is felt
    const yaw = mix(narrow ? 0.1 : 0.16, 0) + (sway[0] * 0.13 + Math.sin(time * 0.16) * 0.07) * free + Math.sin(tilt * Math.PI) * 0.75;
    // from above, the whole map has to fit: beside the text on a wide screen, below it on a narrow one
    const tan = Math.tan(FOV / 2);
    const need = narrow ? HALF_W / (tan * (w / h) * 0.92) : Math.max(HALF_W / (tan * (w / h) * 0.6), 30 / (tan * 0.8));
    const away = mix(narrow ? 40 : 34, need);
    const look: V3 = [mix(narrow ? 2 : 0, 0), mix(narrow ? 3 : 2.6, 0), mix(-10, (-(ROWS - 1) * DEPTH) / 2)];
    const eye: V3 = [
      look[0] + Math.sin(yaw) * Math.cos(pitch) * away,
      look[1] + Math.sin(pitch) * away,
      look[2] + Math.cos(yaw) * Math.cos(pitch) * away,
    ];
    const roll = (sway[0] * -0.025 + Math.sin(time * 0.16 + 0.8) * 0.018) * free;
    const low = calm ? -0.1 : narrow ? -0.42 : -0.36;
    view = createView({ eye, look, fov: FOV, roll, shift: [mix(0, narrow ? 0 : 0.36), mix(low, narrow ? -0.32 : 0)] }, w, h);
  }

  function draw(look: Look) {
    const { tilt, sort, rise, time } = look;
    [flow, now] = [look.flow, time];
    shift = AHEAD * (1 - tilt);
    camera(look);
    stage!.begin();
    const fold = Math.min(1, sort * 2.5);
    const shared = {
      uView: view.m,
      uRise: rise,
      uTop: tilt,
      uFlow: flow,
      uShift: shift,
      uTime: time,
      uPointer: pointer,
      uRings: rings.flatMap((r) => [r.x, r.z, time - r.at < 5 ? time - r.at : -1]),
    };
    if (sort < 0.4) {
      ridge.use({ ...shared, uFold: fold, uFlat: Math.max(tilt * 0.6, fold), uLine: 0 });
      gl.bindVertexArray(ridgeVao);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1, 1);
      gl.drawElements(gl.TRIANGLES, fill.length, gl.UNSIGNED_INT, 0);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      ridge.use({ uLine: 1 });
      gl.drawElements(gl.LINES, line.length, gl.UNSIGNED_INT, fill.length * 4);
    }
    dots.use({ ...shared, uFold: 0, uSort: sort, uPx: stage!.dpr, uAspect: stage!.w / stage!.h });
    gl.bindVertexArray(dotVao);
    gl.depthMask(false);
    gl.drawArrays(gl.POINTS, 0, dotSeconds.length);
    gl.depthMask(true);
    stage!.end(0.95 - 0.5 * Math.max(tilt, fold));
  }

  function where(t: number, share = 1) {
    const [x, y, row] = place(t);
    return view.project([x, y * share, shift - wrap(ROWS - 1 - row - flow, ROWS) * DEPTH]);
  }

  /** The second nearest to a point on the page, while they stand in the landscape or the map. */
  function pick(px: number, py: number) {
    let best = -1, near = 30 ** 2;
    let front = Infinity; // the closest mountain whose face you are on
    for (let t = 0; t < SECONDS; t++) {
      if (!momentAt[t]) continue;
      const top = where(t);
      const step = Math.abs(where(t % PER_ROW ? t - 1 : t + 1).x - top.x);
      if (top.far < 4 || top.far > front || Math.abs(top.x - px) > step * 0.6 || py < top.y - 4) continue;
      if (py < where(t, 0).y) [front, best] = [top.far, t];
    }
    if (best >= 0) return best;
    for (let t = 0; t < SECONDS; t++) {
      const { x, y, far } = where(t);
      if (far < 4) continue;
      // prefer lag, which is what people aim for, and what stands in front
      const d = (x - px) ** 2 + (y - py) ** 2 - (momentAt[t] ? 160 : 0) + far * 5;
      if (d < near) [near, best] = [d, t];
    }
    return best;
  }

  /** Light under the pointer. */
  function point(px: number, py: number) {
    pointer = view.ground(px, py) ?? [999, 999];
  }
  /** A ring runs over the landscape from where you tap. */
  function ping(px: number, py: number) {
    const g = view.ground(px, py);
    if (!g) return;
    rings[nextRing] = { x: g[0], z: g[1], at: now };
    nextRing = (nextRing + 1) % rings.length;
  }

  return { layout, draw, pick, where, point, ping };
}
