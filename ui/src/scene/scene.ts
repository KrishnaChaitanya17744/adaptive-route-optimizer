// The hardware behind the page headings. Every page has its own place, and the camera flies between them.
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import type { View } from "../App";
import {
  AMBER, BEHIND, bundle, cabinet, gamingPC, keyboard, light, pool, router, servers, TEAL, tint, type Model,
} from "./models";

type P = [number, number, number];
const X = { pc: 0, router: 15, cabinet: 31, far: 51, server: 72 };
const SHOTS: Record<View | "opening", { eye: P; look: P; side?: number }> = {
  opening: { eye: [6, 4.6, 17.5], look: [0.3, 0.2, 0.6] },
  overview: { eye: [3.6, 3.7, 9.4], look: [0.1, 2.75, 0] },
  watch: { eye: [47.4, 3.2, 7.4], look: [51.4, 1.45, 0] },
  checks: { eye: [18.2, 3.7, 7.6], look: [15, 1.55, 0] },
  apps: { eye: [2.3, 3.3, 7.6], look: [0.8, 0.45, 3] },
  activity: { eye: [28.6, 4.4, 7.4], look: [31.2, 3.5, 0] },
  relay: { eye: [67.6, 4.6, 11], look: [72, 4.1, 0], side: -0.3 },
  settings: { eye: [-2.4, 3.5, 5.6], look: [-0.5, 2.75, 0] },
};

export interface World {
  show(view: View, opening: boolean): void;
  lag(on: boolean): void;
  dispose(): void;
}

export function createWorld(box: HTMLElement): World | null {
  const canvas = document.createElement("canvas");
  if (!canvas.getContext("webgl2", { antialias: false, powerPreference: "low-power" })) return null; // the plain backdrop stays
  const renderer = new THREE.WebGLRenderer({ canvas, context: canvas.getContext("webgl2")! });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = BEHIND;
  scene.fog = new THREE.Fog(BEHIND, 20, 42);
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.03).texture;
  scene.environmentIntensity = 0.3;
  const key = new THREE.DirectionalLight("#fff0dc", 1.7);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.radius = 5;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.03;
  Object.assign(key.shadow.camera, { left: -11, right: 11, top: 11, bottom: -11, near: 1, far: 50 });
  const rim = new THREE.DirectionalLight("#8fd8ff", 1.1);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(64, 44).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: "#1d1e21", roughness: 1, transparent: true, alphaMap: pool() }),
  );
  floor.renderOrder = -1;
  floor.receiveShadow = true;
  scene.add(key, key.target, rim, rim.target, floor);

  const pc = gamingPC(), keys = keyboard(), wifi = router(), street = cabinet(), fibres = bundle(24), racks = servers();
  pc.group.position.set(X.pc, 0, -0.6);
  pc.group.rotation.y = 0.16;
  keys.group.position.set(0.7, 0, 3.1);
  keys.group.rotation.y = 0.1;
  wifi.group.position.x = X.router;
  wifi.group.rotation.y = 0.12;
  street.group.position.set(X.cabinet, 0, -0.6);
  fibres.group.position.x = X.far;
  racks.group.position.set(X.server, 0, -1.2);
  const models: Model[] = [pc, keys, wifi, street, fibres, racks];
  for (const m of models) scene.add(m.group);

  const glow = fibres.strands.map((c, i) => {
    const core = light(4.5 + (i % 5) * 1.3, 5 + (i % 4) * 1.6, (i * 0.37) % 1);
    fibres.group.add(new THREE.Mesh(new THREE.TubeGeometry(c, 140, 0.028, 8), core));
    return core;
  });
  for (const points of [
    [[2.2, 0.6, -0.9], [3.4, 0.2, -0.6], [5.5, 0.13, 1.3], [8.4, 0.13, 1.1], [11, 0.13, -0.7], [12.9, 0.35, -0.3]],
    [[17.1, 0.35, -0.2], [19, 0.13, 0.6], [22, 0.13, 1.5], [25.6, 0.13, 0.2], [28, 0.2, 0], [29.4, 0.6, 0.1]],
    [[62.4, 0.5, 0], [65, 0.13, 0.7], [67.6, 0.13, 1.4], [70, 0.15, 1], [71.4, 0.5, 0.2]],
  ] as P[][]) {
    const core = light(5.5, 4.2);
    glow.push(core);
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 200, 0.06, 10), core));
  }

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 90);
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.5, 1.15));
  composer.addPass(new OutputPass());

  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const eye = new THREE.Vector3(...SHOTS.opening.eye), look = new THREE.Vector3(...SHOTS.opening.look);
  const from = { eye: eye.clone(), look: look.clone(), side: 0 };
  let to = SHOTS.opening, sideTo = 0, side = 0, flight = 1, length = 1;
  let time = 3, amber = 0, amberTo = 0, sway = 0, swayTo = 0;
  let w = 1, h = 1, frame = 0, before = 0, seen = true, slow = 0, tooSlow = false;

  function draw() {
    camera.position.copy(eye).sub(look);
    camera.position.applyAxisAngle(camera.up, Math.sin(time * 0.25) * 0.06 + sway * 0.12).add(look);
    camera.lookAt(look);
    camera.setViewOffset(w, h, (w / h < 3.2 ? side * 1.12 : side) * w, 0, w, h); // the words are on the left
    floor.position.x = key.target.position.x = rim.target.position.x = look.x;
    key.position.set(look.x - 6, 15, 9);
    rim.position.set(look.x + 9, 6, -11);
    for (const m of models) {
      m.group.visible = Math.abs(m.group.position.x - look.x) < 30;
      for (const l of m.lamps) tint(l, amber);
    }
    (pc.group.userData.inside as THREE.PointLight).color.copy(TEAL).lerp(AMBER, amber);
    street.time.value = racks.time.value = time;
    wifi.waves.forEach((m, i) => {
      const k = (time * 0.3 + i / 3) % 1;
      m.scale.setScalar(1 + k * 5.5);
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.opacity = (1 - k) ** 1.6 * 0.85 * Math.min(1, k * 6);
      mat.color.copy(TEAL).lerp(AMBER, amber).multiplyScalar(1.6);
    });
    for (const g of glow) {
      g.uniforms.uTime.value = time;
      g.uniforms.uLag.value = amber;
      g.uniforms.uLagX.value = look.x;
    }
    composer.render();
  }

  // It must never cost a game anything: it only moves while this window is the one in use.
  const running = () => seen && !calm.matches && !tooSlow && !document.hidden && document.hasFocus();
  function tick(now: number) {
    frame = 0;
    if (!running()) return arrive();
    frame = requestAnimationFrame(tick);
    const gap = now - before;
    if (flight >= 1 && gap < 30) return; // 30 pictures a second are plenty once it has arrived
    before = now;
    const dt = Math.min(gap / 1000, 0.05);
    slow = gap > 120 && gap < 2000 ? slow + 1 : Math.max(0, slow - 0.25);
    if (slow > 12) tooSlow = true; // no graphics card to speak of: a still picture per page
    time += dt;
    if (flight < 1) {
      flight = Math.min(1, flight + dt / length);
      place();
    }
    amber += (amberTo - amber) * (1 - Math.exp(-dt * 3));
    sway += (swayTo - sway) * (1 - Math.exp(-dt * 3));
    for (const m of models) if (m.group.visible) for (const o of m.spin) o.rotation.z -= dt * 7;
    draw();
  }
  function place() {
    const k = flight < 0.5 ? 4 * flight ** 3 : 1 - (-2 * flight + 2) ** 3 / 2;
    eye.fromArray(to.eye).sub(from.eye).multiplyScalar(k).add(from.eye);
    look.fromArray(to.look).sub(from.look).multiplyScalar(k).add(from.look);
    eye.y += Math.sin(Math.PI * k) * Math.min(3, Math.abs(to.eye[0] - from.eye.x) * 0.08);
    side = from.side + (sideTo - from.side) * k;
  }
  function arrive() {
    flight = 1;
    amber = amberTo;
    place();
    draw();
  }
  function wake() {
    if (frame) return;
    before = performance.now();
    if (running()) frame = requestAnimationFrame(tick);
    else arrive();
  }
  const rest = () => void (cancelAnimationFrame(frame), (frame = 0));
  const leave = () => void (rest(), arrive()); // finish a flight, then hold still

  function size() {
    w = box.clientWidth || 1;
    h = box.clientHeight || 1;
    const dpr = Math.min(devicePixelRatio || 1, 1.5);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    draw();
  }
  const sized = new ResizeObserver(size);
  const onScreen = new IntersectionObserver(([e]) => {
    seen = e.isIntersecting;
    if (seen) wake();
  });
  const point = (e: PointerEvent) => (swayTo = (e.clientX / innerWidth - 0.5) * 2);
  box.append(canvas);
  size();
  sized.observe(box);
  onScreen.observe(box);
  addEventListener("focus", wake);
  addEventListener("blur", leave);
  document.addEventListener("visibilitychange", wake);
  addEventListener("pointermove", point);
  wake();

  return {
    show(view, opening) {
      const next = opening ? SHOTS.opening : SHOTS[view];
      if (next === to) return;
      from.eye.copy(eye);
      from.look.copy(look);
      from.side = side;
      to = next;
      sideTo = opening ? 0 : (next.side ?? -0.24);
      flight = 0;
      length = Math.min(1.7, 0.9 + from.eye.distanceTo(new THREE.Vector3(...next.eye)) / 60);
      wake();
    },
    lag(on) {
      amberTo = on ? 1 : 0;
      wake();
    },
    dispose() {
      rest();
      sized.disconnect();
      onScreen.disconnect();
      removeEventListener("focus", wake);
      removeEventListener("blur", leave);
      document.removeEventListener("visibilitychange", wake);
      removeEventListener("pointermove", point);
      renderer.dispose();
      canvas.remove();
    },
  };
}
