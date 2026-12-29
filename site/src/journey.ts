// The opening: one trip along the line from a gaming PC to the game server. Scrolling moves the camera.
import { animate as spring } from "motion";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { animate, moving } from "./gl";
import { AMBER, bundle, cabinet, gamingPC, keyboard, router, servers, TEAL, tint, type Model } from "./models";

// the film curve darkens blacks, so start lighter to land on the page's own colour
const BEHIND = new THREE.Color("#1f1f21");
const X = { pc: 0, router: 15, cabinet: 31, far: 51, server: 72 };
type P = [number, number, number];
// where the camera stands, what it looks at. The ones without a stop are on the way between two.
const SHOTS: { at: number; eye: P; look: P }[] = [
  { at: 0, eye: [5.4, 4.6, 13.2], look: [0.3, 2.35, 0.6] },
  { at: 0.15, eye: [2.6, 3.0, 8.6], look: [0.35, 1.75, 0.9] },
  { at: 0.24, eye: [8.6, 1.3, 6.2], look: [11.5, 0.9, 0] },
  { at: 0.33, eye: [18.4, 4.1, 8.6], look: [15.1, 1.45, 0] },
  { at: 0.42, eye: [24, 1.5, 6.6], look: [28.5, 1.8, 0] },
  { at: 0.52, eye: [29.2, 3.7, 10.2], look: [31.4, 2.75, 0] },
  { at: 0.62, eye: [38, 1.8, 6.4], look: [44, 1.4, 0] },
  { at: 0.71, eye: [47.2, 3.4, 7.6], look: [51.6, 1.35, 0] },
  { at: 0.82, eye: [61, 2.2, 7.2], look: [67, 2, 0] },
  { at: 0.93, eye: [67, 3.8, 16.4], look: [72, 3.35, 0] },
  { at: 1, eye: [68.4, 4, 15.4], look: [72, 3.35, 0] },
];
const STOPS = [0.15, 0.33, 0.52, 0.71, 0.93];
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

/** The floor is a pool of light that fades out, so there is no horizon. */
function pool() {
  const c = Object.assign(document.createElement("canvas"), { width: 256, height: 256 });
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (let i = 0; i <= 10; i++) r.addColorStop(i / 10, `rgb(${[0, 0, 0].map(() => Math.round(255 * (0.5 + 0.5 * Math.cos((Math.PI * i) / 10)) ** 1.5)).join(" ")})`);
  g.fillStyle = r;
  g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

/** Light running through a fibre, brighter and amber where there is lag. */
function light(speed: number, gap: number, seed = 0) {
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

export function journey() {
  const section = document.querySelector<HTMLElement>(".journey")!;
  const canvas = section.querySelector("canvas")!;
  const panels = [...section.querySelectorAll<HTMLElement>("[data-stop]")];
  const dots = [...section.querySelectorAll<HTMLElement>(".route li")];
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = BEHIND;
  scene.fog = new THREE.Fog(BEHIND, 22, 46);
  const soft = new THREE.PMREMGenerator(renderer);
  scene.environment = soft.fromScene(new RoomEnvironment(), 0.03).texture;
  scene.environmentIntensity = 0.3;

  const key = new THREE.DirectionalLight("#fff0dc", 1.7);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.radius = 7;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.03;
  Object.assign(key.shadow.camera, { left: -11, right: 11, top: 11, bottom: -11, near: 1, far: 50 });
  const rim = new THREE.DirectionalLight("#8fd8ff", 1.1);
  scene.add(key, key.target, rim, rim.target);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(64, 44).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: "#1d1e21", roughness: 1, transparent: true, alphaMap: pool() }),
  );
  floor.renderOrder = -1;
  floor.receiveShadow = true;
  scene.add(floor);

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
  const places: Model[][] = [[pc, keys], [wifi], [street], [fibres], [racks]];
  for (const m of places.flat()) scene.add(m.group);

  // the line itself: a dark jacket with a lit core
  const glow: THREE.ShaderMaterial[] = [];
  const jacket = new THREE.MeshPhysicalMaterial({ color: "#d6e6e2", roughness: 0.1, transparent: true, opacity: 0.25, clearcoat: 1, depthWrite: false });
  const line = (points: P[], speed = 5.5) => {
    const c = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
    const core = light(speed, 4.2);
    glow.push(core);
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(c, 260, 0.05, 10), core), new THREE.Mesh(new THREE.TubeGeometry(c, 260, 0.115, 14), jacket));
  };
  line([[2.2, 0.6, -0.9], [3.4, 0.2, -0.6], [5.5, 0.13, 1.3], [8.4, 0.13, 1.1], [11, 0.13, -0.7], [12.9, 0.35, -0.3]]);
  line([[17.1, 0.35, -0.2], [19, 0.13, 0.6], [22, 0.13, 1.5], [25.6, 0.13, 0.2], [28, 0.2, 0], [29.4, 0.6, 0.1]]);
  line([[32.6, 0.5, 0.1], [34.4, 0.13, 0.8], [37, 0.2, 0.3], [39.6, 0.5, 0]]);
  line([[62.4, 0.5, 0], [65, 0.13, 0.7], [67.6, 0.13, 1.4], [70, 0.15, 1], [71.4, 0.5, 0.2]]);
  fibres.strands.forEach((c, i) => {
    const core = light(4.5 + (i % 5) * 1.3, 5 + (i % 4) * 1.6, (i * 0.37) % 1);
    glow.push(core);
    fibres.group.add(new THREE.Mesh(new THREE.TubeGeometry(c, 140, 0.028, 8), core));
  });

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 90);
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.5, 1.15);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // the camera's path, through all shots
  const eyes = new THREE.CatmullRomCurve3(SHOTS.map((s) => new THREE.Vector3(...s.eye)), false, "centripetal");
  const looks = new THREE.CatmullRomCurve3(SHOTS.map((s) => new THREE.Vector3(...s.look)), false, "centripetal");
  /** Scroll to path: it lingers at each stop. */
  function along(p: number) {
    const all = [0, ...STOPS];
    for (let i = 1; i < all.length; i++) {
      if (p > all[i]) continue;
      const k = (p - all[i - 1]) / (all[i] - all[i - 1]);
      p = all[i - 1] + (all[i] - all[i - 1]) * (k * k * (3 - 2 * k));
      break;
    }
    const n = SHOTS.findIndex((s) => s.at >= p);
    if (n <= 0) return 0;
    return (n - 1 + (p - SHOTS[n - 1].at) / (SHOTS[n].at - SHOTS[n - 1].at)) / (SHOTS.length - 1);
  }

  let shown = 0, time = 0, enter = 0, burst = -1, w = 1, h = 1, quality = 1, slow = 0, frames = 0, before = 0;
  const lag = [0, 0, 0, 0, 0];
  const press = { y: 0 };
  const aim = [0, 0], sway = [0, 0];
  const progress = () => clamp(-section.getBoundingClientRect().top / (section.offsetHeight - innerHeight));
  const look = new THREE.Vector3();

  function draw() {
    const u = along(shown);
    const narrow = w < 860;
    eyes.getPoint(u, camera.position);
    looks.getPoint(u, look);
    const start = 1 - clamp(shown / 0.12);
    // narrow screens need more room at the sides
    const away = (narrow ? 1.8 + 0.45 * Math.exp(-(((shown - 0.15) / 0.06) ** 2)) : 1) * (1 + (1 - enter) * 0.35);
    camera.position.sub(look).multiplyScalar(away);
    const turn = sway[0] * 0.16 + (1 - enter) * 0.9 + Math.sin(time * 0.22) * 0.05 * start;
    camera.position.applyAxisAngle(camera.up, turn).add(look);
    camera.position.y = Math.max(0.5, camera.position.y + sway[1] * 0.7);
    camera.lookAt(look);
    // the words are on the left, or on top of a narrow screen
    const side = narrow ? 0 : -0.2, down = narrow ? -0.2 : 0.02;
    camera.setViewOffset(w, h, side * w, down * h, w, h);
    camera.updateProjectionMatrix();

    floor.position.x = look.x;
    key.target.position.set(look.x, 0, 0);
    key.position.set(look.x - 6, 15, 9);
    rim.target.position.set(look.x, 2, 0);
    rim.position.set(look.x + 9, 6, -11);

    places.forEach((models, i) => {
      const flicker = 1 - lag[i] * 0.35 * (0.5 + 0.5 * Math.sin(time * 23) * Math.sin(time * 7.3));
      for (const m of models) {
        m.lamps.forEach((l) => tint(l, lag[i], flicker));
        m.group.visible = Math.abs(m.group.position.x - look.x) < 34;
      }
    });
    (pc.group.userData.inside as THREE.PointLight).color.copy(TEAL).lerp(AMBER, lag[0]);
    street.time.value = racks.time.value = time;
    keys.key.position.y = 0.42 - press.y * 0.12;
    wifi.waves.forEach((m, i) => {
      const k = (time * 0.3 * (1 - lag[1] * 0.6) + i / 3) % 1;
      m.scale.setScalar(1 + k * 5.5);
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.opacity = (1 - k) ** 1.6 * 0.85 * Math.min(1, k * 6);
      mat.color.copy(TEAL).lerp(AMBER, lag[1]).multiplyScalar(1.6);
    });
    const worst = lag.indexOf(Math.max(...lag));
    for (const g of glow) {
      g.uniforms.uTime.value = time;
      g.uniforms.uLag.value = lag[worst];
      g.uniforms.uLagX.value = Object.values(X)[worst] + (worst === 0 ? 3.4 : worst === 4 ? -3.4 : 0);
      g.uniforms.uBurst.value = burst;
    }
    composer.render();

    const near = STOPS.findIndex((s) => Math.abs(shown - s) < 0.062);
    const on = shown < 0.055 ? 0 : near + 1;
    panels.forEach((el, i) => el.classList.toggle("on", i === on && (i > 0 || shown < 0.055)));
    const at = STOPS.filter((s) => shown > s - 0.07).length;
    dots.forEach((el, i) => el.classList.toggle("on", i < Math.max(1, at)));
    section.classList.toggle("moving", shown > 0.06 && shown < 0.985);
  }

  function step(dt: number) {
    // a computer that can't keep up gets fewer pixels, not a stuttering page
    const now = performance.now();
    if (now - before < 1500 && ++frames && now - before > 27) slow += now - before > 90 ? 4 : 1;
    before = now;
    if (frames >= 45 || slow > 40) {
      if (slow > 26 && quality > 0.5) {
        quality -= 0.25;
        size();
      } else if (slow > 26) {
        bloom.enabled = false;
        renderer.shadowMap.autoUpdate = false;
      }
      frames = slow = 0;
    }
    time += dt;
    shown += (progress() - shown) * (1 - Math.exp(-dt * 7));
    for (const i of [0, 1]) sway[i] += (aim[i] - sway[i]) * (1 - Math.exp(-dt * 3));
    // each stop runs well at first, then lags while you read about it
    STOPS.forEach((s, i) => {
      const here = Math.abs(shown - s) < 0.05;
      lag[i] += ((here ? 1 : 0) - lag[i]) * (1 - Math.exp(-dt * (here ? 1.5 : 4)));
    });
    for (const m of places.flat()) if (m.group.visible) m.spin.forEach((o) => (o.rotation.z -= dt * 7));
    if (burst >= 0) burst = burst > 80 ? -1 : burst + dt * 26;
    draw();
  }
  function still() {
    shown = progress();
    enter = 1;
    time = 3;
    STOPS.forEach((s, i) => (lag[i] = Math.abs(shown - s) < 0.05 ? 1 : 0));
    draw();
  }
  function size() {
    w = canvas.clientWidth || 1;
    h = canvas.clientHeight || 1;
    const dpr = Math.min(devicePixelRatio || 1, 2) * quality;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    camera.aspect = w / h;
  }

  /** L: the key goes down, and a flash runs along the whole line. */
  function felt() {
    if (!moving()) return;
    spring(1, 0, { type: "spring", duration: 0.6, bounce: 0.5, onUpdate: (v) => (press.y = v) });
    burst = 0;
  }
  addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() === "l" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && shown < 0.97) felt();
  });
  canvas.addEventListener("click", felt);
  section.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    aim[0] = (e.clientX / innerWidth - 0.5) * 2;
    aim[1] = (e.clientY / innerHeight - 0.5) * 2;
  });

  shown = progress();
  size();
  new ResizeObserver(() => {
    size();
    moving() ? draw() : still();
  }).observe(canvas);
  addEventListener("scroll", () => moving() || still(), { passive: true });
  animate(section, step, still);
  if (moving()) spring(0, 1, { duration: 2.4, ease: [0.16, 1, 0.3, 1], onUpdate: (v) => (enter = v) });
  else still();
  section.classList.add("ready");
}
