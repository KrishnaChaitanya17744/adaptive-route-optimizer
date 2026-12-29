// The hardware on the way to a game server, modelled in code. One unit is about 10 cm.
// Used by the app (scene.ts) and by the website (site/src/journey.ts).
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

export const TEAL = new THREE.Color("#3ccfbd");
export const AMBER = new THREE.Color("#ff9d1f");
// the film curve darkens blacks, so start lighter to land on the background's own colour
export const BEHIND = new THREE.Color("#1f1f21");

const shell = new THREE.MeshPhysicalMaterial({ color: "#a3a19b", roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.5 });
const dark = new THREE.MeshStandardMaterial({ color: "#232427", roughness: 0.5, metalness: 0.55 });
const black = new THREE.MeshStandardMaterial({ color: "#101113", roughness: 0.62, metalness: 0.2 });
const steel = new THREE.MeshStandardMaterial({ color: "#a9abb0", roughness: 0.28, metalness: 1 });
const glass = new THREE.MeshPhysicalMaterial({
  color: "#9fb4b2", transparent: true, opacity: 0.13, roughness: 0.04, metalness: 0, clearcoat: 1, envMapIntensity: 2.2, depthWrite: false,
});

/** A light whose colour turns amber when there is lag. */
export const lamp = (strength = 2.4) => {
  const m = new THREE.MeshBasicMaterial({ color: TEAL.clone().multiplyScalar(strength * 1.7) });
  m.userData.strength = strength * 1.7;
  return m;
};
export function tint(m: THREE.MeshBasicMaterial, lag: number, flicker = 1) {
  m.color.copy(TEAL).lerp(AMBER, lag).multiplyScalar(m.userData.strength * flicker);
}

function box(w: number, h: number, d: number, material: THREE.Material, x = 0, y = 0, z = 0, r = 0.06) {
  const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2.01, h / 2.01, d / 2.01)), material);
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = true;
  return m;
}
function rod(r: number, h: number, material: THREE.Material, x = 0, y = 0, z = 0, r2 = r) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r2, r, h, 28), material);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}
function many(geometry: THREE.BufferGeometry, material: THREE.Material, places: [number, number, number][], shadow = false) {
  const mesh = new THREE.InstancedMesh(geometry, material, places.length);
  const o = new THREE.Object3D();
  places.forEach((p, i) => {
    o.position.set(...p);
    o.updateMatrix();
    mesh.setMatrixAt(i, o.matrix);
  });
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  return mesh;
}
export function wire(points: [number, number, number][], r: number, material: THREE.Material, steps = 40) {
  const path = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  const m = new THREE.Mesh(new THREE.TubeGeometry(path, steps, r, 10), material);
  m.castShadow = true;
  return m;
}

const blade = (() => {
  const s = new THREE.Shape();
  s.moveTo(0.16, -0.05);
  s.bezierCurveTo(0.42, -0.2, 0.72, -0.16, 0.95, 0.06);
  s.quadraticCurveTo(0.95, 0.22, 0.86, 0.34);
  s.bezierCurveTo(0.62, 0.14, 0.4, 0.1, 0.13, 0.12);
  return new THREE.ExtrudeGeometry(s, { depth: 0.03, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 1, curveSegments: 8 });
})();
const blades = new THREE.MeshPhysicalMaterial({ color: "#c9d6d4", roughness: 0.35, transparent: true, opacity: 0.82, side: THREE.DoubleSide });

/** A cooling fan facing +z. The rotor is returned so it can spin. */
function fan(radius: number, light: THREE.Material, frame = true) {
  const g = new THREE.Group();
  const rotor = new THREE.Group();
  for (let i = 0; i < 9; i++) {
    const b = new THREE.Mesh(blade, blades);
    b.rotation.set(0.38, 0, (i / 9) * Math.PI * 2, "ZXY");
    rotor.add(b);
  }
  const hub = rod(0.2, 0.16, black);
  hub.rotation.x = Math.PI / 2;
  rotor.add(hub);
  rotor.scale.setScalar(radius);
  g.add(rotor);
  if (frame) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(radius * 1.06, radius * 0.045, 12, 64), light);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(radius * 1.17, radius * 0.08, 10, 64), black);
    g.add(ring, rim);
  }
  return { g, rotor };
}

export interface Model {
  group: THREE.Group;
  lamps: THREE.MeshBasicMaterial[];
  spin: THREE.Object3D[];
}

export function gamingPC(): Model {
  const group = new THREE.Group();
  const light = lamp(1.9), line = lamp(2.6);
  const spin: THREE.Object3D[] = [];
  const [W, H, D] = [4.7, 4.9, 2.3];
  group.add(
    box(W, 0.2, D, shell, 0, H - 0.1, 0, 0.09),
    box(W, 0.2, D, shell, 0, 0.28, 0, 0.09),
    box(0.18, H - 0.3, D, shell, -W / 2 + 0.09, H / 2 + 0.08, 0, 0.08),
    box(0.1, H - 0.4, D - 0.16, black, W / 2 - 0.12, H / 2 + 0.1, 0),
    box(W - 0.2, H - 0.4, 0.1, dark, 0, H / 2 + 0.1, -D / 2 + 0.08),
  );
  for (const x of [-1.9, 1.9]) group.add(box(0.7, 0.18, D * 0.9, black, x, 0.1, 0, 0.07));
  // the front is slats, with intake fans glowing behind them
  group.add(many(new RoundedBoxGeometry(0.16, H - 0.5, 0.07, 2, 0.03), shell, Array.from({ length: 15 }, (_, i) => [W / 2 - 0.02, H / 2 + 0.09, -D / 2 + 0.17 + i * 0.14]), true));
  for (const y of [1.35, 2.6, 3.85]) {
    const f = fan(0.52, light);
    f.g.rotation.y = -Math.PI / 2;
    f.g.position.set(W / 2 - 0.42, y, 0.1);
    group.add(f.g);
    spin.push(f.rotor);
  }
  // power supply shroud
  group.add(box(W - 0.4, 0.82, D - 0.35, dark, -0.05, 0.8, -0.05, 0.05));
  group.add(many(new THREE.BoxGeometry(0.5, 0.035, 0.02), black, Array.from({ length: 24 }, (_, i) => [-1.5 + (i % 3) * 0.62, 0.56 + Math.floor(i / 3) * 0.065, D / 2 - 0.22])));
  // motherboard with its slots, heatsinks and memory
  const back = -D / 2 + 0.17;
  group.add(box(3.05, 3.1, 0.08, black, -0.65, 2.98, back, 0.03));
  group.add(box(0.32, 1.25, 0.34, steel, -1.75, 3.7, back + 0.2, 0.05), box(1.1, 0.28, 0.34, steel, -0.98, 4.35, back + 0.2, 0.05));
  group.add(many(new RoundedBoxGeometry(2.2, 0.07, 0.09, 1, 0.02), dark, [[-0.7, 2.38, back + 0.08], [-0.7, 2.12, back + 0.08], [-0.7, 1.55, back + 0.08]]));
  for (let i = 0; i < 4; i++) {
    const x = 0.12 + i * 0.17;
    group.add(box(0.09, 1.3, 0.42, dark, x, 3.55, back + 0.26, 0.03), box(0.095, 1.3, 0.05, i % 2 ? line : light, x, 3.55, back + 0.49, 0.02));
  }
  // liquid cooler: pump, tubes, radiator with fans under the roof
  const pump = rod(0.44, 0.36, black, -0.98, 3.6, back + 0.28);
  pump.rotation.x = Math.PI / 2;
  const face = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.03, 12, 60), line);
  face.position.set(-0.98, 3.6, back + 0.47);
  group.add(pump, face, box(3.2, 0.24, 1.3, black, -0.2, 4.6, 0.05, 0.04));
  const rubber = new THREE.MeshStandardMaterial({ color: "#17181a", roughness: 0.8 });
  for (const s of [0, 0.2])
    group.add(wire([[-0.72, 3.62 - s, back + 0.32], [-0.2, 3.3 - s * 1.4, 0.2 + s], [0.9, 3.5 - s, 0.5 + s * 0.5], [1.15, 4.5, 0.2 + s]], 0.075, rubber));
  // graphics card, standing up so its three fans face the glass
  const gpu = new THREE.Group();
  gpu.add(box(3.15, 1.28, 0.42, shell, 0, 0, 0, 0.12), box(3.2, 0.05, 0.44, line, 0, 0.68, 0, 0.02), box(3.0, 1.12, 0.06, dark, 0, 0, 0.21, 0.1));
  for (const x of [-1, 0, 1]) {
    const f = fan(0.44, light);
    f.g.position.set(x, 0, 0.26);
    gpu.add(f.g);
    spin.push(f.rotor);
  }
  gpu.position.set(-0.42, 1.95, 0.42);
  group.add(gpu);
  // glass side, held by four screws
  const pane = new THREE.Mesh(new RoundedBoxGeometry(W - 0.12, H - 0.42, 0.06, 2, 0.03), glass);
  pane.position.set(0, H / 2 + 0.09, D / 2 + 0.01);
  group.add(pane);
  for (const [x, y] of [[-2.15, 0.56], [2.15, 0.56], [-2.15, 4.52], [2.15, 4.52]]) {
    const s = rod(0.07, 0.08, steel, x, y, D / 2 + 0.06);
    s.rotation.x = Math.PI / 2;
    group.add(s);
  }
  const inside = new THREE.PointLight(TEAL, 7, 5, 1.6);
  inside.position.set(0.2, 3, 0.7);
  group.add(inside);
  group.userData.inside = inside;
  return { group, lamps: [light, line], spin };
}

/** A small keyboard. The L key is on its own, so it can be pressed. */
export function keyboard() {
  const group = new THREE.Group();
  const light = lamp(1.7);
  group.add(box(4.9, 0.26, 1.78, shell, 0, 0.17, 0, 0.1), box(4.7, 0.05, 1.58, light, 0, 0.29, 0, 0.02));
  const step = 0.315;
  const rows: number[][] = [
    [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2],
    [1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.5],
    [1.75, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.25],
    [2.25, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.75],
    [1.25, 1.25, 1.25, 6.25, 1.25, 1.25, 1.25, 1.25],
  ];
  const cap = new THREE.MeshPhysicalMaterial({ color: "#a9a7a1", roughness: 0.55, clearcoat: 0.1 });
  const grey = new THREE.MeshPhysicalMaterial({ color: "#3a3c40", roughness: 0.55, clearcoat: 0.2 });
  let key!: THREE.Group;
  rows.forEach((row, j) => {
    let x = -7.5 * step;
    row.forEach((w, i) => {
      const at: [number, number, number] = [x + (w * step) / 2, 0.42, (j - 2) * step];
      x += w * step;
      if (j === 2 && i === 9) {
        key = new THREE.Group();
        key.add(box(step - 0.035, 0.24, step - 0.035, light, 0, 0, 0, 0.05));
        const c = Object.assign(document.createElement("canvas"), { width: 128, height: 128 });
        const g = c.getContext("2d")!;
        g.fillStyle = "#06211d";
        g.font = "700 84px sans-serif";
        g.textAlign = "center";
        g.fillText("L", 64, 94);
        const top = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.26), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true }));
        top.rotation.x = -Math.PI / 2;
        top.position.y = 0.123;
        key.add(top);
        key.position.set(...at);
        group.add(key);
      } else group.add(box(w * step - 0.035, 0.24, step - 0.035, w > 1 && w < 6 ? grey : cap, ...at, 0.05));
    });
  });
  return { group, key, lamps: [light], spin: [] as THREE.Object3D[] };
}

export function router(): Model & { waves: THREE.Mesh[] } {
  const group = new THREE.Group();
  const light = lamp(2.6);
  group.add(box(4.4, 0.62, 2.7, shell, 0, 0.55, 0, 0.26), box(4.0, 0.16, 2.3, dark, 0, 0.2, 0, 0.07));
  // a dark centre with cooling slots, and a line of light around it
  group.add(box(2.5, 0.06, 1.7, black, 0, 0.87, 0, 0.03));
  group.add(many(new RoundedBoxGeometry(0.055, 0.05, 1.3, 1, 0.02), steel, Array.from({ length: 21 }, (_, i) => [-1.05 + i * 0.105, 0.91, 0])));
  const edge = new THREE.Shape();
  edge.absarc(-1.12, -0.72, 0.16, Math.PI, 1.5 * Math.PI);
  edge.absarc(1.12, -0.72, 0.16, 1.5 * Math.PI, 0);
  edge.absarc(1.12, 0.72, 0.16, 0, 0.5 * Math.PI);
  edge.absarc(-1.12, 0.72, 0.16, 0.5 * Math.PI, Math.PI);
  const loop = new THREE.CatmullRomCurve3(edge.getSpacedPoints(80).map((p) => new THREE.Vector3(p.x * 1.03, 0.9, p.y * 1.13)), true);
  group.add(new THREE.Mesh(new THREE.TubeGeometry(loop, 160, 0.022, 8, true), light));
  group.add(many(new THREE.SphereGeometry(0.035, 12, 8), light, Array.from({ length: 6 }, (_, i) => [-0.5 + i * 0.2, 0.55, 1.35])));
  // antennas on hinges
  const antenna = (x: number, z: number, lean: number, back: number) => {
    const a = new THREE.Group();
    a.add(rod(0.11, 0.24, dark, 0, 0.06, 0), rod(0.105, 2.7, shell, 0, 1.5, 0, 0.075));
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.075, 20, 12), shell);
    tip.position.y = 2.85;
    a.add(tip);
    a.position.set(x, 0.6, z);
    a.rotation.set(back, 0, lean);
    group.add(a);
  };
  for (const [x, lean] of [[-1.9, 0.22], [-0.66, 0.07], [0.66, -0.07], [1.9, -0.22]]) antenna(x, -1.42, lean, -0.08);
  // Wi-Fi spreading out
  const waves = [0, 1, 2].map(() => {
    const m = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.006, 8, 120),
      new THREE.MeshBasicMaterial({ color: TEAL, transparent: true, depthWrite: false }),
    );
    m.rotation.x = Math.PI / 2;
    m.position.y = 2.3;
    group.add(m);
    return m;
  });
  return { group, lamps: [light], spin: [], waves };
}

/** Lights on the front of a unit, each blinking on its own. */
function blinkers(places: [number, number, number][], strength: number) {
  const m = lamp(strength);
  const mesh = many(new THREE.BoxGeometry(0.055, 0.04, 0.03), m, places);
  const seeds = new THREE.InstancedBufferAttribute(new Float32Array(places.map(() => Math.random())), 1);
  mesh.geometry.setAttribute("aSeed", seeds);
  const time = { value: 0 };
  m.onBeforeCompile = (s) => {
    s.uniforms.uTime = time;
    s.vertexShader = s.vertexShader.replace("void main() {", "attribute float aSeed; varying float vSeed; void main() { vSeed = aSeed;");
    s.fragmentShader = s.fragmentShader
      .replace("void main() {", "varying float vSeed; uniform float uTime; void main() {")
      .replace("#include <opaque_fragment>", "outgoingLight *= .12 + step(.45, fract(sin(floor(uTime * (2. + 7. * vSeed) + vSeed * 90.) * 12.9 + vSeed * 40.) * 4375.5));\n#include <opaque_fragment>");
  };
  mesh.userData.time = time;
  return { mesh, m, time };
}

/** The provider's street cabinet: door open, patch panels, and customers' fibres hanging between them. */
export function cabinet(): Model & { time: { value: number } } {
  const group = new THREE.Group();
  const [W, H, D] = [4.2, 5.8, 1.9];
  group.add(
    box(W, 0.24, D + 0.2, shell, 0, H, 0.05, 0.1),
    box(W, 0.4, D, dark, 0, 0.2, 0, 0.05),
    box(0.14, H - 0.2, D, shell, -W / 2 + 0.07, H / 2, 0),
    box(0.14, H - 0.2, D, shell, W / 2 - 0.07, H / 2, 0),
    box(W - 0.1, H - 0.2, 0.1, black, 0, H / 2, -D / 2 + 0.05),
  );
  const door = new THREE.Group();
  door.add(box(W * 0.96, H - 0.45, 0.12, shell, (W * 0.96) / 2, 0, 0, 0.05));
  door.add(many(new RoundedBoxGeometry(W * 0.6, 0.05, 0.05, 1, 0.02), dark, Array.from({ length: 9 }, (_, i) => [(W * 0.96) / 2, 1.3 + i * 0.12, 0.07])));
  door.add(box(0.1, 0.7, 0.14, steel, W * 0.86, 0, 0.1, 0.04));
  door.position.set(W / 2, H / 2 + 0.02, D / 2);
  door.rotation.y = -0.62;
  group.add(door);
  const ports: [number, number, number][] = [], leds: [number, number, number][] = [];
  const rows = [0.95, 1.65, 2.35, 3.05, 3.75, 4.45, 5.15];
  for (const y of rows) {
    group.add(box(W - 0.42, 0.44, 0.7, dark, 0, y, 0.1, 0.03));
    for (let i = 0; i < 14; i++) {
      ports.push([-1.62 + i * 0.25, y - 0.05, 0.46]);
      leds.push([-1.62 + i * 0.25, y + 0.13, 0.46]);
    }
  }
  group.add(many(new RoundedBoxGeometry(0.15, 0.15, 0.06, 1, 0.02), black, ports));
  const blink = blinkers(leds, 2.4);
  group.add(blink.mesh);
  const light = lamp(1.5);
  const coats = [
    new THREE.MeshPhysicalMaterial({ color: "#a88a1c", roughness: 0.4, clearcoat: 0.5 }),
    new THREE.MeshPhysicalMaterial({ color: "#4a7d8c", roughness: 0.4, clearcoat: 0.5 }),
    new THREE.MeshPhysicalMaterial({ color: "#a5a39d", roughness: 0.4, clearcoat: 0.5 }),
    light,
  ];
  for (let i = 0; i < 46; i++) {
    const r = (n: number) => Math.abs(Math.sin(i * 78.233 + n * 37.7) * 43758.5) % 1;
    const a = ports[Math.floor(r(1) * ports.length)], b = ports[Math.floor(r(2) * ports.length)];
    const sag = 0.35 + r(3) * 0.55, out = 0.75 + r(4) * 0.35;
    const low = Math.max(0.5, Math.min(a[1], b[1]) - sag);
    group.add(wire([[...a], [a[0], a[1] - 0.12, out], [(a[0] + b[0]) / 2, low, out + 0.12], [b[0], b[1] - 0.12, out], [...b]], 0.024, coats[i % 9 === 0 ? 3 : i % 3], 34));
  }
  const inside = new THREE.PointLight("#cfeee8", 4.5, 6, 1.6);
  inside.position.set(0, 4.9, 1.6);
  group.add(inside);
  return { group, lamps: [light, blink.m], spin: [], time: blink.time };
}

/** Game servers: three racks, the middle one pulled forward. */
export function servers(): Model & { time: { value: number } } {
  const group = new THREE.Group();
  const leds: [number, number, number][] = [], handles: [number, number, number][] = [], slots: [number, number, number][] = [];
  const light = lamp(2.2);
  for (const [cx, cz] of [[-3.5, -0.5], [0, 0], [3.5, -0.5]]) {
    const [W, H, D] = [3, 7.2, 2.6];
    for (const x of [-W / 2, W / 2]) group.add(box(0.16, H, D, dark, cx + x, H / 2, cz, 0.05));
    group.add(box(W + 0.16, 0.18, D, dark, cx, H, cz), box(W, H - 0.1, 0.1, black, cx, H / 2, cz - D / 2 + 0.05), box(W + 0.16, 0.2, D, black, cx, 0.1, cz));
    group.add(box(W - 0.3, 0.045, 0.05, light, cx, H - 0.24, cz + D / 2 - 0.02, 0.02));
    for (let u = 0; u < 13; u++) {
      const y = 0.5 + u * 0.49;
      const out = u === 7 && cx === 0 ? 0.65 : 0;
      group.add(box(W - 0.22, 0.42, D - 0.3, u % 4 === 1 ? shell : dark, cx, y, cz + 0.08 + out, 0.04));
      const f = cz + 0.08 + out + (D - 0.3) / 2 + 0.01;
      for (const x of [-1.22, 1.22]) handles.push([cx + x, y, f + 0.05]);
      for (let i = 0; i < 9; i++) slots.push([cx - 0.95 + i * 0.17, y, f]);
      for (let i = 0; i < 6; i++) leds.push([cx + 0.66 + (i % 3) * 0.13, y + (i < 3 ? 0.07 : -0.07), f + 0.01]);
    }
  }
  group.add(many(new RoundedBoxGeometry(0.06, 0.28, 0.1, 1, 0.02), steel, handles));
  group.add(many(new RoundedBoxGeometry(0.11, 0.26, 0.03, 1, 0.01), black, slots));
  const blink = blinkers(leds, 2.8);
  group.add(blink.mesh);
  return { group, lamps: [light, blink.m], spin: [], time: blink.time };
}

/** The long way between networks: a bundle of glass fibres. */
export function bundle(length: number): Model & { strands: THREE.CatmullRomCurve3[] } {
  const group = new THREE.Group();
  const strands: THREE.CatmullRomCurve3[] = [];
  const coat = new THREE.MeshPhysicalMaterial({ color: "#9fb8b3", roughness: 0.12, transparent: true, opacity: 0.2, clearcoat: 1, envMapIntensity: 1.6, depthWrite: false });
  for (let i = 0; i < 17; i++) {
    const [ring, k] = i === 0 ? [0, 0] : i < 7 ? [0.55, (i - 1) / 6] : [1.08, (i - 7) / 10];
    const points = Array.from({ length: 22 }, (_, j) => {
      const u = j / 21;
      const open = Math.sin(Math.PI * u) ** 0.7; // closed at both ends, spread out in the middle
      const a = k * Math.PI * 2 + u * 3.4 + ring;
      return new THREE.Vector3((u - 0.5) * length, 1.35 * open + 0.16 + Math.cos(a) * ring * open, Math.sin(a) * ring * open * 1.25);
    });
    const c = new THREE.CatmullRomCurve3(points);
    strands.push(c);
    group.add(new THREE.Mesh(new THREE.TubeGeometry(c, 140, 0.085, 10), coat));
  }
  // steel collars where the bundle opens and closes
  for (const x of [-length / 2 + 0.7, length / 2 - 0.7]) {
    const c = rod(0.62, 0.9, dark, x, 0.62, 0);
    c.rotation.z = Math.PI / 2;
    const r = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.05, 12, 48), steel);
    r.rotation.y = Math.PI / 2;
    r.position.set(x + (x < 0 ? 0.45 : -0.45), 0.62, 0);
    group.add(c, r, box(1.1, 0.2, 1.5, black, x, 0.1, 0));
  }
  return { group, lamps: [], spin: [], strands };
}

/** The floor is a pool of light that fades out, so there is no horizon. */
export function pool() {
  const c = Object.assign(document.createElement("canvas"), { width: 256, height: 256 });
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (let i = 0; i <= 10; i++) r.addColorStop(i / 10, `rgb(${[0, 0, 0].map(() => Math.round(255 * (0.5 + 0.5 * Math.cos((Math.PI * i) / 10)) ** 1.5)).join(" ")})`);
  g.fillStyle = r;
  g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

/** Light running through a fibre, brighter and amber where there is lag. */
export function light(speed: number, gap: number, seed = 0) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uLagX: { value: -99 }, uLag: { value: 0 }, uBurst: { value: -1 },
      uSpeed: { value: speed }, uGap: { value: gap }, uSeed: { value: seed },
      uTeal: { value: TEAL }, uAmber: { value: AMBER }, uBack: { value: BEHIND },
    },
    vertexShader: `varying float vX, vFar; void main() {
      vec4 w = modelMatrix * vec4(position, 1.); vX = w.x; vec4 v = viewMatrix * w; vFar = -v.z; gl_Position = projectionMatrix * v; }`,
    fragmentShader: `varying float vX, vFar; uniform float uTime, uLagX, uLag, uBurst, uSpeed, uGap, uSeed; uniform vec3 uTeal, uAmber, uBack;
      void main() {
        float near = uLag * exp(-pow((vX - uLagX) / 3.4, 2.));
        // in the lag the packets bunch up behind each other
        float x = vX + near * 1.1 * sin((vX - uLagX) * .9);
        float behind = fract((uTime * uSpeed - x) / uGap + uSeed);
        float packet = pow(1. - behind, 9.) + near * .35 * step(.5, fract(behind * 5.));
        float burst = uBurst < 0. ? 0. : exp(-pow((vX - uBurst) / .9, 2.)) * 3.5;
        vec3 c = mix(uTeal, uAmber, near);
        gl_FragColor = vec4(mix(c * (.16 + packet * 3.2 + burst), uBack, smoothstep(24., 46., vFar)), 1.);
      }`,
  });
}
