// Everything on the route is a pile of thin slices, so that lag can slip them sideways.
import {
  BoxGeometry, CapsuleGeometry, CatmullRomCurve3, Color, CylinderGeometry, DirectionalLight, Fog, HemisphereLight, InstancedMesh,
  LineBasicMaterial, LineSegments, BufferGeometry, Mesh, MeshBasicMaterial, MeshLambertMaterial, Object3D, PCFShadowMap,
  PerspectiveCamera, PlaneGeometry, Scene, ShadowMaterial, TubeGeometry, Vector3, WebGLRenderer,
} from "three";
import { calm, clamp } from "./lag";
import { LAND } from "./land";

export interface Scene3D {
  goTo(progress: number, now?: boolean): void;
  arrive(stop: number): void;
  run(on: boolean): void;
}

const GREEN = new Color("#07443f");
const AMBER = new Color("#ffb42e");
const LOW = new Color("#1f7067");
const HIGH = new Color("#d3f1e9");
const SLICE = 0.13;
const GAP = 0.2;

// where each stop stands, and where the camera looks from: height it looks at, then offset
const STOPS = [
  { at: new Vector3(0, 0, 0), look: 1.5, from: new Vector3(-5, 4.6, 12) },
  { at: new Vector3(15, 0, -5), look: 1.3, from: new Vector3(-4, 5, 10) },
  { at: new Vector3(31, 0, 3), look: 3, from: new Vector3(-8, 5.5, 15) },
  { at: new Vector3(51, 0, -5), look: 4, from: new Vector3(-7, 9, 20) },
  { at: new Vector3(72, 0, 3), look: 3, from: new Vector3(-9, 5.5, 15) },
];
const RELAY = new Vector3(61.5, 0, -13);

type Shape = "box" | "disc" | "land";
interface Slice { stop: number; shape: Shape; x: number; y: number; z: number; w: number; d: number; tint: number; lon?: number; r?: number }

const noise = (n: number) => Math.abs(Math.sin(n * 127.1) * 43758.5453) % 1;

function build(): Slice[] {
  const out: Slice[] = [];
  const box = (stop: number, x: number, z: number, w: number, d: number, from: number, to: number, top = 6) => {
    for (let y = from + SLICE / 2; y < to; y += GAP) out.push({ stop, shape: "box", x, y, z, w, d, tint: clamp(y / top) });
  };
  // your PC: tower, screen on its foot, keyboard
  box(0, -2.3, -0.4, 1.2, 2.6, 0, 3.1, 3.2);
  box(0, 0.9, -0.5, 1.3, 0.9, 0, 0.2, 3.2);
  box(0, 0.9, -0.5, 0.35, 0.3, 0.2, 0.9, 3.2);
  box(0, 0.9, -0.4, 3.9, 0.24, 0.9, 3.3, 3.2);
  box(0, 0.8, 1.7, 2.7, 0.9, 0, 0.2, 1);
  // router with three aerials
  box(1, 0, 0, 4, 2.6, 0.1, 0.95, 1.6);
  for (const x of [-1.6, 0, 1.6]) box(1, x, -1.1, 0.2, 0.2, 0.95, 3.5, 3.4);
  // provider: street cabinets and a mast that narrows as it rises
  box(2, -1.9, 1.3, 1.8, 1.5, 0, 2.6, 4);
  box(2, 0.3, 1.5, 1.5, 1.5, 0, 1.9, 4);
  for (let y = 0.07; y < 7.4; y += GAP) out.push({ stop: 2, shape: "box", x: 1.1, y, z: -1.4, w: 1.9 - y * 0.22, d: 1.9 - y * 0.22, tint: clamp(y / 7) });
  for (const [y, r] of [[5, 0.95], [6.2, 0.75]]) for (let k = 0; k < 3; k++) out.push({ stop: 2, shape: "disc", x: 1.1, y: y + k * GAP, z: -1.4, w: r, d: r, tint: 1 });
  // further out: the world, in slices
  const R = 4;
  LAND.forEach((cells, row) => {
    const y = 0.12 + row * GAP;
    const r = Math.sqrt(Math.max(0.02, R * R - (y - R) ** 2));
    const tint = clamp(y / (R * 2));
    out.push({ stop: 3, shape: "disc", x: 0, y: y + 0.35, z: 0, w: r * 0.97, d: r * 0.97, tint });
    [...cells].forEach((cell, i) => {
      const lon = (((i + 0.5) / cells.length) * 2 - 1) * Math.PI;
      if (cell === "#") out.push({ stop: 3, shape: "land", x: 0, y: y + 0.35, z: 0, w: ((Math.PI * 2 * r) / cells.length) * 1.1, d: 0.3, tint, lon, r });
    });
  });
  // game server: racks
  for (const [x, z, h] of [[-2.2, 0, 4.6], [0, 0, 6.2], [2.2, 0, 5.4], [-1.1, -2.6, 7.2], [1.1, -2.6, 6.6]]) box(4, x, z, 1.8, 2, 0, h, 7);
  return out;
}

export function createScene(canvas: HTMLCanvasElement): Scene3D {
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setClearColor(GREEN);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const scene = new Scene();
  scene.fog = new Fog(GREEN, 24, 58);
  const camera = new PerspectiveCamera(34, 1, 0.5, 120);

  scene.add(new HemisphereLight("#eafff9", "#0c5a52", 2));
  const sun = new DirectionalLight("#fff6e2", 2.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 1, far: 60 });
  sun.shadow.bias = -0.0008;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);

  const floor = new Mesh(new PlaneGeometry(220, 120), new ShadowMaterial({ opacity: 0.3 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.x = 36;
  floor.receiveShadow = true;
  scene.add(floor);

  // ---- slices
  const slices = build();
  const parts = (["box", "disc", "land"] as Shape[]).map((kind) => {
    const own = slices.filter((s) => s.shape === kind);
    const shape = kind === "disc" ? new CylinderGeometry(1, 1, SLICE, 72) : new BoxGeometry(1, SLICE, 1);
    const mesh = new InstancedMesh(shape, new MeshLambertMaterial(), own.length);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return { own, mesh };
  });

  // ---- the road, ticks along it, and the way round by relay
  const road = new CatmullRomCurve3([new Vector3(-26, 0, 9), new Vector3(-12, 0, 4), ...STOPS.map((s) => s.at.clone().setZ(s.at.z + 0.2)), new Vector3(90, 0, 0)]);
  const roadMesh = new Mesh(new TubeGeometry(road, 400, 0.09, 6), new MeshBasicMaterial({ color: "#3f9d90" }));
  roadMesh.position.y = 0.09;
  scene.add(roadMesh);
  const ticks: Vector3[] = [];
  for (let i = 0; i <= 260; i++) {
    const u = i / 260, p = road.getPointAt(u), t = road.getTangentAt(u);
    const n = new Vector3(-t.z, 0, t.x), long = i % 10 === 0 ? 1.5 : 0.75;
    ticks.push(p.clone().addScaledVector(n, 0.45), p.clone().addScaledVector(n, 0.45 + long * 0.6), p.clone().addScaledVector(n, -0.45), p.clone().addScaledVector(n, -0.45 - long * 0.6));
  }
  const tickLines = new LineSegments(new BufferGeometry().setFromPoints(ticks), new LineBasicMaterial({ color: "#1c665e" }));
  tickLines.position.y = 0.02;
  scene.add(tickLines);

  const detour = new CatmullRomCurve3([STOPS[2].at, new Vector3(37, 0, -9), new Vector3(48, 0, -14), RELAY, new Vector3(69, 0, -6), STOPS[4].at]);
  const detourDots = new InstancedMesh(new CapsuleGeometry(0.13, 0.5, 3, 8), new MeshBasicMaterial({ color: HIGH, fog: false }), 40);
  detourDots.frustumCulled = false;
  scene.add(detourDots);
  const relay = new InstancedMesh(new BoxGeometry(2.4, SLICE, 2.4), new MeshLambertMaterial({ color: HIGH, fog: false }), 22);
  relay.castShadow = true;
  relay.frustumCulled = false;
  scene.add(relay);

  // ---- packets
  const COUNT = 90;
  const packets = new InstancedMesh(new CapsuleGeometry(0.13, 0.32, 4, 10), new MeshBasicMaterial(), COUNT);
  packets.frustumCulled = false;
  scene.add(packets);
  const stopU = STOPS.map(({ at }) => {
    let best = 0, near = Infinity;
    for (let i = 0; i <= 1000; i++) {
      const d = road.getPointAt(i / 1000).distanceToSquared(at);
      if (d < near) [near, best] = [d, i / 1000];
    }
    return best;
  });

  const heat = STOPS.map(() => 0); // 0 calm, 1 lagging
  let target = 0, at = 0, fault = 0, relayUp = 0, arrivedAt = 0, tall = false, on = false, raf = 0, before = 0, drawn = false, slow = 0;
  let maxPixels = 1.75;
  const helper = new Object3D();
  const colour = new Color();
  const up = new Vector3(0, 1, 0);

  function place(mesh: InstancedMesh, i: number, p: Vector3, dir: Vector3, size = 1) {
    helper.position.copy(p);
    helper.quaternion.setFromUnitVectors(up, dir);
    helper.scale.setScalar(size);
    helper.updateMatrix();
    mesh.setMatrixAt(i, helper.matrix);
  }

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, maxPixels));
    renderer.setSize(w, h, false);
    tall = w <= 860;
    camera.aspect = w / h;
    camera.fov = tall ? 50 : 34;
    // keep the stop clear of the text: right of it on a desktop, above it on a phone
    if (tall) camera.setViewOffset(w, h, 0, h * 0.2, w, h);
    else camera.setViewOffset(w, h, -w * 0.17, h * 0.02, w, h);
    draw(performance.now());
  }

  function draw(now: number) {
    const t = now / 1000;
    const dt = clamp((now - before) / 1000 || 0, 0, 0.05);
    before = now;
    at = calm ? target : at + (target - at) * (1 - Math.exp(-dt * 7));

    // camera: between two stops it backs off, so you see the stretch it is crossing
    const i = Math.min(STOPS.length - 2, Math.floor(at)), k = at - i;
    const a = STOPS[i], b = STOPS[i + 1], away = Math.sin(Math.PI * k);
    const look = a.at.clone().lerp(b.at, k);
    look.y = a.look + (b.look - a.look) * k;
    const far = tall ? 1.22 : 1;
    const drift = calm ? 0 : Math.sin(t * 0.35) * 0.5;
    camera.position.copy(look).add(a.from.clone().lerp(b.from, k).multiplyScalar(far * (1 + away * 0.3)));
    camera.position.x += drift;
    camera.lookAt(look);
    sun.position.set(look.x - 9, 17, look.z + 10);
    sun.target.position.set(look.x, 0, look.z);

    // lag: a hard burst through the whole pile on arrival, then a band that keeps climbing it
    const since = (now - arrivedAt) / 1000;
    STOPS.forEach((_, s) => {
      const hot = s === fault && s < 4;
      heat[s] = calm ? +hot : heat[s] + (+hot - heat[s]) * (1 - Math.exp(-dt * (hot ? 9 : 5)));
    });
    relayUp = calm ? +(fault === 3) : relayUp + (+(fault === 3) - relayUp) * (1 - Math.exp(-dt * 3));

    const burst = calm ? 0 : Math.exp(-since * 1.7);
    const band = ((since * 0.3) % 1.35) - 0.15;
    const step = Math.floor(t * 17); // jumps, not a smooth sway: that is what lag looks like
    const spin = -1.7 + (calm ? 0 : t * 0.06);
    for (const { own, mesh } of parts) {
      own.forEach((s, n) => {
        if (Math.abs(s.stop - at) > 1.7 && drawn) return; // out of sight
        const base = STOPS[s.stop].at;
        const row = Math.round(s.y / GAP);
        const lit = Math.max(burst, calm ? 0 : Math.exp(-(((s.tint - band) / 0.11) ** 2)), noise(row + s.stop * 31) < 0.26 ? 1 : 0) * heat[s.stop];
        const throwX = calm ? 0 : lit * (0.1 + burst) * Math.sin(row * 12.99 + step * 4.1) * 0.95;
        helper.position.set(base.x + s.x + throwX, s.y, base.z + s.z);
        helper.quaternion.identity();
        if (s.lon !== undefined) {
          const a = s.lon + spin;
          helper.position.x += Math.sin(a) * s.r!;
          helper.position.z += Math.cos(a) * s.r!;
          helper.quaternion.setFromAxisAngle(up, a);
        }
        helper.scale.set(s.w, 1, s.d);
        helper.updateMatrix();
        mesh.setMatrixAt(n, helper.matrix);
        mesh.setColorAt(n, (s.shape === "land" ? colour.copy(HIGH) : colour.copy(LOW).lerp(HIGH, s.stop === 3 ? s.tint * 0.3 : s.tint)).lerp(AMBER, lit));
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }

    drawn = true;

    const jam = 0.1; // the stretch before a slow stop where packets bunch up
    for (let n = 0; n < COUNT; n++) {
      let u = (n / COUNT + t * 0.018) % 1;
      const end = stopU[fault], h = heat[fault];
      const late = u > end - jam && u < end;
      if (late) {
        const q = (u - end + jam) / jam;
        u += (end - jam + jam * 0.93 * q ** 0.55 - u) * h;
      }
      const p = road.getPointAt(clamp(u));
      p.y = 0.24;
      place(packets, n, p, road.getTangentAt(clamp(u)));
      packets.setColorAt(n, colour.copy(HIGH).lerp(AMBER, late ? h : 0));
    }
    packets.instanceMatrix.needsUpdate = true;
    packets.instanceColor!.needsUpdate = true;

    for (let n = 0; n < detourDots.count; n++) {
      const u = (n / detourDots.count + t * 0.03) % 1;
      const p = detour.getPointAt(u);
      p.y = 0.2;
      place(detourDots, n, p, detour.getTangentAt(u), clamp(relayUp * 2.2 - u * 1.1) * clamp((u - 0.3) * 9) || 0.0001);
    }
    detourDots.instanceMatrix.needsUpdate = true;
    for (let n = 0; n < relay.count; n++) {
      const q = clamp(relayUp * 2 - n / relay.count);
      helper.position.set(RELAY.x, SLICE / 2 + n * GAP + (1 - q) * 2, RELAY.z);
      helper.quaternion.identity();
      helper.scale.setScalar(q || 0.0001);
      helper.updateMatrix();
      relay.setMatrixAt(n, helper.matrix);
    }
    relay.instanceMatrix.needsUpdate = true;

    renderer.render(scene, camera);
  }

  function loop(now: number) {
    // a slow graphics chip gets fewer pixels and no shadows instead of a stutter of its own
    slow = now - before > 30 ? slow + 1 : Math.max(0, slow - 2);
    if (slow > 45 && renderer.shadowMap.enabled) {
      renderer.shadowMap.enabled = sun.castShadow = false;
      floor.visible = false;
      maxPixels = 1;
      resize();
    }
    draw(now);
    if (on) raf = requestAnimationFrame(loop);
  }

  new ResizeObserver(resize).observe(canvas);
  resize();

  return {
    goTo(p, now = false) {
      target = p;
      if (now) at = p;
      if (calm) draw(performance.now());
    },
    arrive(stop) {
      fault = stop;
      arrivedAt = performance.now();
      if (calm) draw(arrivedAt);
    },
    run(want) {
      if (calm || want === on) return;
      on = want;
      cancelAnimationFrame(raf);
      if (on) {
        before = performance.now();
        raf = requestAnimationFrame(loop);
      }
    },
  };
}
