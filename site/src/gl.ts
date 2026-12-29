// What the 3D scenes share: a camera, shader helpers, and a glow around bright things.
export type V3 = [number, number, number];
export const BG = [15 / 255, 15 / 255, 16 / 255];
export const calmMotion = matchMedia("(prefers-reduced-motion: reduce)");

export interface Camera {
  eye: V3;
  look: V3;
  fov: number;
  roll?: number;
  shift?: [number, number]; // moves the picture on screen, in half screens
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};

export function createView({ eye, look, fov, roll = 0, shift = [0, 0] }: Camera, w: number, h: number) {
  const aspect = w / h;
  const z = unit(sub(eye, look));
  const side = unit(cross([0, 1, 0], z));
  const up = cross(z, side);
  const [c, s] = [Math.cos(roll), Math.sin(roll)];
  const x = side.map((v, i) => v * c + up[i] * s) as V3;
  const y = up.map((v, i) => v * c - side[i] * s) as V3;
  const f = 1 / Math.tan(fov / 2);
  const [near, far] = [1, 500];
  const row = (v: V3, k: number) => [...v, -dot(v, eye)].map((n) => n * k);
  const [rx, ry, rz] = [row(x, f / aspect), row(y, f), row(z, 1)];
  const m = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    m[i * 4] = rx[i] - shift[0] * rz[i];
    m[i * 4 + 1] = ry[i] - shift[1] * rz[i];
    m[i * 4 + 2] = ((far + near) / (near - far)) * rz[i] + (i === 3 ? (2 * far * near) / (near - far) : 0);
    m[i * 4 + 3] = -rz[i];
  }
  return {
    m,
    /** Where a point lands on the canvas, in CSS pixels, and how far away it is. */
    project([px, py, pz]: V3) {
      const at = (r: number) => m[r] * px + m[r + 4] * py + m[r + 8] * pz + m[r + 12];
      const far = at(3);
      return { x: ((at(0) / far) * 0.5 + 0.5) * w, y: (0.5 - (at(1) / far) * 0.5) * h, far };
    },
    /** The spot on the ground under a point of the canvas, or null above the horizon. */
    ground(px: number, py: number): [number, number] | null {
      const a = (((px / w) * 2 - 1 - shift[0]) * aspect) / f;
      const b = (1 - (py / h) * 2 - shift[1]) / f;
      const d = x.map((v, i) => v * a + y[i] * b - z[i]);
      return d[1] < -0.01 ? [eye[0] - (d[0] * eye[1]) / d[1], eye[2] - (d[2] * eye[1]) / d[1]] : null;
    },
  };
}
export type View = ReturnType<typeof createView>;

const SCREEN = `#version 300 es
out vec2 vUv;
void main() { vUv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(vUv * 2. - 1., 0., 1.); }`;
const BLUR = `#version 300 es
precision highp float;
in vec2 vUv; uniform sampler2D uTex; uniform vec2 uStep; uniform float uCut; out vec4 o;
void main() {
  vec3 c = vec3(0.); float total = 0.;
  for (int i = -5; i <= 5; i++) {
    float k = exp(-float(i * i) / 9.);
    c += max(texture(uTex, vUv + uStep * float(i)).rgb - uCut, 0.) * k; total += k;
  }
  o = vec4(c / total * (1. + uCut * 1.6), 1.);
}`;
const FINISH = `#version 300 es
precision highp float;
in vec2 vUv; uniform sampler2D uTex, uGlow, uWide; uniform float uBloom; out vec4 o;
float grain(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec3 c = texture(uTex, vUv).rgb + (texture(uGlow, vUv).rgb + texture(uWide, vUv).rgb * 1.3) * uBloom;
  o = vec4(c + (grain(gl_FragCoord.xy) - .5) / 200., 1.); // the grain hides colour steps in the dark
}`;

export function createStage(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!context) return null;
  const gl = context;

  function program(vertex: string, fragment: string) {
    const p = gl.createProgram()!;
    for (const [type, text] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    const known = new Map<string, WebGLUniformLocation | null>();
    const at = (n: string) => {
      if (!known.has(n)) known.set(n, gl.getUniformLocation(p, n));
      return known.get(n)!;
    };
    return {
      use(values: Record<string, number | number[] | Float32Array>) {
        gl.useProgram(p);
        for (const [n, v] of Object.entries(values)) {
          if (typeof v === "number") gl.uniform1f(at(n), v);
          else if (v.length === 16) gl.uniformMatrix4fv(at(n), false, v);
          else if (v.length === 2) gl.uniform2fv(at(n), v);
          else gl.uniform3fv(at(n), v); // one vec3, or a list of them
        }
      },
      texture(n: string, unit: number, tex: WebGLTexture) {
        gl.uniform1i(at(n), unit);
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
      },
    };
  }

  function attribute(index: number, size: number, data: Float32Array, usage: number = gl.STATIC_DRAW) {
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, 0, 0);
    return b;
  }

  const blur = program(SCREEN, BLUR);
  const finish = program(SCREEN, FINISH);
  const empty = gl.createVertexArray();
  const target = () => ({ tex: gl.createTexture()!, fbo: gl.createFramebuffer()!, w: 1, h: 1 });
  const [scene, a, b, wide, wide2] = [target(), target(), target(), target(), target()];
  const smooth = gl.createFramebuffer(); // drawn with soft edges first, then copied into `scene`
  const color = gl.createRenderbuffer();
  const depth = gl.createRenderbuffer();

  const stage = { gl, program, attribute, w: 1, h: 1, dpr: 1, resize, begin, end };
  let quality = 1, slow = 0, frames = 0, before = 0;

  function size(t: ReturnType<typeof target>, w: number, h: number) {
    [t.w, t.h] = [Math.max(1, Math.round(w)), Math.max(1, Math.round(h))];
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, t.w, t.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
  }

  function resize() {
    stage.dpr = Math.min(devicePixelRatio || 1, 2) * quality;
    stage.w = canvas.clientWidth || 1;
    stage.h = canvas.clientHeight || 1;
    const w = (canvas.width = Math.round(stage.w * stage.dpr));
    const h = (canvas.height = Math.round(stage.h * stage.dpr));
    size(scene, w, h);
    for (const t of [a, b]) size(t, w / 4, h / 4);
    for (const t of [wide, wide2]) size(t, w / 12, h / 12);
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
    gl.bindFramebuffer(gl.FRAMEBUFFER, smooth);
    gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  }

  /** A computer that can't keep up gets fewer pixels, not a stuttering page. */
  function adapt() {
    const now = performance.now();
    const took = now - before;
    before = now;
    if (took > 200) return; // it was paused
    frames++;
    if (took > 26) slow++;
    if (frames < 50) return;
    if (slow > 30 && quality > 0.5) {
      quality -= 0.25;
      resize();
    }
    frames = slow = 0;
  }

  function begin() {
    adapt();
    gl.bindFramebuffer(gl.FRAMEBUFFER, smooth);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(BG[0], BG[1], BG[2], 1);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  function end(bloom: number) {
    const [w, h] = [canvas.width, canvas.height];
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, smooth);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, scene.fbo);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(empty);
    const pass = (from: typeof a, to: typeof a, dx: number, dy: number, cut = 0) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
      gl.viewport(0, 0, to.w, to.h);
      blur.use({ uStep: [dx / to.w, dy / to.h], uCut: cut });
      blur.texture("uTex", 0, from.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    pass(scene, a, 0.8, 0, 0.24);
    pass(a, b, 0, 0.8);
    pass(b, wide, 1, 0);
    pass(wide, wide2, 0, 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    finish.use({ uBloom: bloom });
    finish.texture("uTex", 0, scene.tex);
    finish.texture("uGlow", 1, b.tex);
    finish.texture("uWide", 2, wide2.tex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  return stage;
}

// ---- motion, with one pause button for the whole page --------------------------------------------

const scenes = new Set<{ frame: (dt: number) => void; still: () => void; visible: boolean }>();
let paused = false, running = 0, last = 0;

function tick(now: number) {
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
  last = now;
  for (const s of scenes) if (s.visible) s.frame(dt);
  running = [...scenes].some((s) => s.visible) && moving() ? requestAnimationFrame(tick) : 0;
}
function wake() {
  if (running || !moving()) return;
  last = performance.now();
  running = requestAnimationFrame(tick);
}
export const moving = () => !paused && !calmMotion.matches;
export function setPaused(on: boolean) {
  paused = on;
  wake();
}

/** Draws a scene while it is on screen. `still` draws one frame, for when motion is off. */
export function animate(element: Element, frame: (dt: number) => void, still: () => void) {
  const s = { frame, still, visible: false };
  scenes.add(s);
  new IntersectionObserver(([e]) => {
    s.visible = e.isIntersecting;
    if (s.visible) moving() ? wake() : still();
  }).observe(element);
}
