// The picture behind the first three screens: every second of the example match is one dot.
// It starts as a landscape (left to right two minutes, front to back two hours, height is ping), tilts up into a
// map, then each dot flies to its place on the page: the ping line on top, and the row where its lag started.
import { example, momentAt, PLACES, SECONDS } from "./example";

const PER_ROW = 120;
const ROWS = SECONDS / PER_ROW;
const HALF_W = 31;
const DEPTH = 0.95;
const BG = [15 / 255, 15 / 255, 16 / 255];

const height = (ms: number) => Math.max(0, ms - 26) ** 0.82 * 0.055;
const place = (t: number): [number, number, number] => [
  ((t % PER_ROW) / (PER_ROW - 1) - 0.5) * 2 * HALF_W,
  height(example.n[t]),
  -(ROWS - 1 - Math.floor(t / PER_ROW)) * DEPTH, // the newest two minutes are in front
];

const COMMON = `#version 300 es
precision highp float;
uniform mat4 uView; uniform float uRise, uFold, uTop;
const vec3 TEAL = vec3(.235,.812,.741), AMBER = vec3(.953,.665,.216), BG = vec3(${BG.map((v) => v.toFixed(4)).join(",")});
float grow(float t) { return smoothstep(t, t + .35, uRise * 1.35) * (1. - uFold); }
float haze(float w) { return mix(1. - smoothstep(26., 84., w), 1., uTop); }
`;

const RIDGE_V = `${COMMON}
layout(location=0) in vec3 aPos; layout(location=1) in float aLag; layout(location=2) in float aT; layout(location=3) in float aTop;
out float vLag, vTop, vHaze, vH;
void main() {
  vec3 p = aPos; p.y = p.y * grow(aT) * aTop - (1. - aTop) * .6;
  gl_Position = uView * vec4(p, 1.);
  vLag = aLag; vTop = aTop; vHaze = haze(gl_Position.w); vH = p.y;
}`;
const RIDGE_F = `${COMMON}
in float vLag, vTop, vHaze, vH; uniform float uLine, uFlat; out vec4 o;
void main() {
  vec3 tint = mix(TEAL, AMBER, vLag);
  float fade = vHaze * (1. - uFlat);
  if (uLine > .5) { o = vec4(tint * fade * mix(.26, .75, vLag), 0.); return; }
  o = vec4(mix(BG, tint, clamp(vH, 0., 4.) * .075 * vTop * fade), 1.);
}`;

const DOT_V = `${COMMON}
layout(location=0) in vec3 aPos; layout(location=1) in float aLag; layout(location=2) in float aT; layout(location=3) in vec2 aEnd;
layout(location=4) in float aSeed;
uniform float uSort, uPx; out float vLag, vA;
void main() {
  vec3 p = aPos; p.y *= grow(aT);
  vec4 c = uView * vec4(p, 1.); vec3 q = c.xyz / c.w;
  float k = smoothstep(aSeed * .5, aSeed * .5 + .5, uSort);
  q.xy = mix(q.xy, aEnd, k) + vec2(0., sin(3.14159 * k) * .09 * (aSeed - .3));
  float near = uPx * (2.6 + aLag * 1.5) * 24. / c.w;
  float size = mix(mix(near, uPx * mix(2.4, 4.2, aLag), uTop), uPx * mix(1.9, 3.8, aLag), k);
  gl_Position = vec4(q.xy, mix(q.z - .0006, 0., k), 1.);
  gl_PointSize = clamp(size, uPx * 1.2, uPx * 8.);
  vLag = aLag;
  float calm = mix(haze(c.w) * .8, .5, max(uTop, k));
  vA = mix(calm, mix(max(haze(c.w), .25), 1., max(uTop, k)), aLag);
}`;
const DOT_F = `${COMMON}
in float vLag, vA; out vec4 o;
void main() {
  float r = length(gl_PointCoord - .5) * 2.; float a = (1. - smoothstep(.72, 1., r)) * vA;
  o = vec4(mix(TEAL, AMBER, vLag) * a, a);
}`;

type Mat = Float32Array;
type V3 = [number, number, number];

function viewMatrix(eye: V3, look: V3, fov: number, aspect: number, shift: [number, number]): Mat {
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = (a: V3): V3 => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
  const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = unit(sub(eye, look)), x = unit(cross([0, 1, 0], z)), y = cross(z, x);
  const f = 1 / Math.tan(fov / 2), near = 1, far = 500; // a narrow screen looks at the map from about 270 away
  const rows = [
    [...x, -dot(x, eye)].map((v) => (v * f) / aspect),
    [...y, -dot(y, eye)].map((v) => v * f),
    [...z, -dot(z, eye)],
  ];
  const w = rows[2].map((v) => -v);
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    m[c * 4] = rows[0][c] + shift[0] * w[c];
    m[c * 4 + 1] = rows[1][c] + shift[1] * w[c];
    m[c * 4 + 2] = ((far + near) / (near - far)) * rows[2][c] + (c === 3 ? (2 * far * near) / (near - far) : 0);
    m[c * 4 + 3] = w[c];
  }
  return m;
}

export interface Look {
  tilt: number; // 0 landscape, 1 seen from above
  sort: number; // 0 in the landscape, 1 in the rows on the page
  rise: number;
  sway: [number, number];
}

export function createField(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
  if (!gl) return null;

  const program = (v: string, f: string) => {
    const p = gl.createProgram()!;
    for (const [type, text] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    return { p, at: (n: string) => gl.getUniformLocation(p, n) };
  };
  const ridge = program(RIDGE_V, RIDGE_F);
  const dots = program(DOT_V, DOT_F);

  const attribute = (index: number, size: number, data: Float32Array, usage: number = gl.STATIC_DRAW) => {
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, 0, 0);
    return b;
  };
  const sweep = (t: number) => (t % PER_ROW) / PER_ROW;

  // ridges: for each second a point on the line and one on the ground below it
  const ridgeVao = gl.createVertexArray();
  gl.bindVertexArray(ridgeVao);
  const pos: number[] = [], lag: number[] = [], when: number[] = [], top: number[] = [], fill: number[] = [], line: number[] = [];
  for (let t = 0; t < SECONDS; t++) {
    const p = place(t);
    for (const up of [1, 0]) {
      pos.push(...p);
      lag.push(momentAt[t] ? 1 : 0);
      when.push(sweep(t));
      top.push(up);
    }
    if (t % PER_ROW === PER_ROW - 1) continue;
    const a = t * 2;
    fill.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    line.push(a, a + 2);
  }
  attribute(0, 3, new Float32Array(pos));
  attribute(1, 1, new Float32Array(lag));
  attribute(2, 1, new Float32Array(when));
  attribute(3, 1, new Float32Array(top));
  const index = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array([...fill, ...line]), gl.STATIC_DRAW);

  // dots: all of them for the ping line, and the lagging ones once more for the rows
  const all = Array.from({ length: SECONDS }, (_, t) => t);
  const late = all.filter((t) => momentAt[t]);
  const dotSeconds = [...all, ...late];
  const dotVao = gl.createVertexArray();
  gl.bindVertexArray(dotVao);
  attribute(0, 3, new Float32Array(dotSeconds.flatMap(place)));
  attribute(1, 1, new Float32Array(dotSeconds.map((t) => (momentAt[t] ? 1 : 0))));
  attribute(2, 1, new Float32Array(dotSeconds.map(sweep)));
  attribute(4, 1, new Float32Array(dotSeconds.map((t) => 0.6 * (t / SECONDS) + 0.4 * Math.abs(Math.sin(t * 91.7)))));
  const ends = new Float32Array(dotSeconds.length * 2);
  const endBuffer = attribute(3, 2, ends, gl.DYNAMIC_DRAW);

  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(BG[0], BG[1], BG[2], 1);

  let w = 1, h = 1, dpr = 1, matrix: Mat = new Float32Array(16);

  /** Where the dots land: measured from the empty boxes on the page. */
  function layout(strip: HTMLElement, rows: HTMLElement[]) {
    dpr = Math.min(devicePixelRatio || 1, 2);
    w = canvas.clientWidth || 1;
    h = canvas.clientHeight || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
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
    gl!.bindBuffer(gl!.ARRAY_BUFFER, endBuffer);
    gl!.bufferSubData(gl!.ARRAY_BUFFER, 0, ends);
  }

  function draw({ tilt, sort, rise, sway }: Look) {
    const g = gl!;
    const narrow = w < 860;
    const mix = (a: number, b: number) => a + (b - a) * tilt;
    const mid = -((ROWS - 1) * DEPTH) / 2;
    const pitch = mix(0.27, 1.55) + sway[1] * 0.02 * (1 - tilt);
    const yaw = (mix(narrow ? 0.12 : 0.2, 0) + sway[0] * 0.05) * (1 - tilt);
    const fov = 0.56;
    // from above, the whole map has to fit: beside the text on a wide screen, below it on a narrow one
    const need = narrow ? HALF_W / (Math.tan(fov / 2) * (w / h) * 0.92) : Math.max(HALF_W / (Math.tan(fov / 2) * (w / h) * 0.6), 30 / (Math.tan(fov / 2) * 0.8));
    const far = mix(narrow ? 40 : 34, need);
    const look: V3 = [mix(narrow ? 2 : 0, 0), mix(narrow ? 3 : 2.6, 0), mix(-10, mid)];
    const eye: V3 = [
      look[0] + Math.sin(yaw) * Math.cos(pitch) * far,
      look[1] + Math.sin(pitch) * far,
      look[2] + Math.cos(yaw) * Math.cos(pitch) * far,
    ];
    matrix = viewMatrix(eye, look, fov, w / h, [mix(0, narrow ? 0 : 0.36), mix(narrow ? -0.42 : -0.36, narrow ? -0.32 : 0)]);

    g.viewport(0, 0, canvas.width, canvas.height);
    g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
    const fold = Math.min(1, sort * 2.5);
    if (sort < 0.4) {
      g.useProgram(ridge.p);
      g.uniformMatrix4fv(ridge.at("uView"), false, matrix);
      g.uniform1f(ridge.at("uRise"), rise);
      g.uniform1f(ridge.at("uFold"), fold);
      g.uniform1f(ridge.at("uTop"), tilt);
      g.uniform1f(ridge.at("uFlat"), Math.max(tilt * 0.6, fold));
      g.bindVertexArray(ridgeVao);
      g.enable(g.POLYGON_OFFSET_FILL);
      g.polygonOffset(1, 1);
      g.uniform1f(ridge.at("uLine"), 0);
      g.drawElements(g.TRIANGLES, fill.length, g.UNSIGNED_INT, 0);
      g.disable(g.POLYGON_OFFSET_FILL);
      g.uniform1f(ridge.at("uLine"), 1);
      g.drawElements(g.LINES, line.length, g.UNSIGNED_INT, fill.length * 4);
    }
    g.useProgram(dots.p);
    g.uniformMatrix4fv(dots.at("uView"), false, matrix);
    g.uniform1f(dots.at("uRise"), rise);
    g.uniform1f(dots.at("uFold"), 0);
    g.uniform1f(dots.at("uSort"), sort);
    g.uniform1f(dots.at("uTop"), tilt);
    g.uniform1f(dots.at("uPx"), dpr);
    g.bindVertexArray(dotVao);
    g.depthMask(false);
    g.drawArrays(g.POINTS, 0, dotSeconds.length);
    g.depthMask(true);
  }

  /** The dot nearest to a point on the page, while they stand in the landscape or the map. */
  function pick(px: number, py: number) {
    let best = -1, near = 30 ** 2, sx = 0, sy = 0;
    for (let t = 0; t < SECONDS; t++) {
      const [x, y, z] = place(t);
      const m = matrix;
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      const qx = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw * 0.5 + 0.5) * w;
      const qy = (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw * 0.5) * h;
      // prefer lag, which is what people aim for, and what stands in front
      const far = (qx - px) ** 2 + (qy - py) ** 2 - (momentAt[t] ? 160 : 0) + cw * 5;
      if (far < near) [near, best, sx, sy] = [far, t, qx, qy];
    }
    return best < 0 ? null : { t: best, x: sx, y: sy };
  }

  return { layout, draw, pick };
}
