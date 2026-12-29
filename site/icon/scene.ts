// The app icon: one cable that draws an R and goes around the lag. Rendered by make.mjs.
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

const canvas = document.getElementById("c") as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, preserveDrawingBuffer: true });
renderer.setSize(1024, 1024, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
scene.background = new THREE.Color("#101113");
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.02).texture;
scene.environmentIntensity = 0.32;

const plate = new THREE.Mesh(
  new THREE.PlaneGeometry(14, 14),
  new THREE.MeshStandardMaterial({ color: "#17191c", roughness: 0.62, metalness: 0.35 }),
);
plate.position.z = -0.75;
plate.receiveShadow = true;
scene.add(plate);

const key = new THREE.DirectionalLight("#fff1de", 1.5);
key.position.set(-5, 8, 9);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.radius = 8;
Object.assign(key.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7 });
scene.add(key);

const path = new THREE.CurvePath<THREE.Vector3>();
const v = (x: number, y: number, z = 0.35) => new THREE.Vector3(x, y, z);
const line = (a: THREE.Vector3, b: THREE.Vector3) => path.add(new THREE.LineCurve3(a, b));
const bend = (a: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, b: THREE.Vector3) => path.add(new THREE.CubicBezierCurve3(a, c, d, b));
let core: [number, number], coreR: number;

line(v(-2.15, -3), v(-2.15, 2.15));
bend(v(-2.15, 2.15), v(-2.15, 2.75), v(-1.8, 3.05), v(-1.25, 3.05));
line(v(-1.25, 3.05), v(0.35, 3.05));
bend(v(0.35, 3.05), v(1.45, 3.05), v(2.3, 2.25), v(2.3, 1.25));
bend(v(2.3, 1.25), v(2.3, 0.25), v(1.45, -0.5), v(0.4, -0.5));
bend(v(0.4, -0.5), v(-0.35, -0.5), v(-0.4, -0.95), v(0.05, -1.35, 0.4));
line(v(0.05, -1.35, 0.4), v(2.15, -3, 0.4));
[core, coreR] = [[0.06, 1.28], 0.86];
const teal = new THREE.Color("#2fd9c4"), amber = new THREE.Color("#ff9d1f");
const tube = new THREE.Mesh(
  new THREE.TubeGeometry(path as unknown as THREE.Curve<THREE.Vector3>, 600, 0.68, 48),
  new THREE.MeshPhysicalMaterial({ color: "#0d8f80", emissive: teal, emissiveIntensity: 0.3, roughness: 0.16, clearcoat: 1, clearcoatRoughness: 0.06 }),
);
tube.castShadow = true;
scene.add(tube);
for (const t of [0, 1]) {
  const end = new THREE.Mesh(new THREE.SphereGeometry(0.68, 48, 32), tube.material);
  end.position.copy(path.getPointAt(t));
  end.castShadow = true;
  scene.add(end);
}
const lag = new THREE.Mesh(
  new THREE.SphereGeometry(coreR, 64, 48),
  new THREE.MeshPhysicalMaterial({ color: "#e07a08", emissive: amber, emissiveIntensity: 0.62, roughness: 0.22, clearcoat: 1 }),
);
lag.position.set(core[0], core[1], 0.15);
lag.castShadow = true;
scene.add(lag);
const warm = new THREE.PointLight(amber, 9, 7, 1.8);
warm.position.set(core[0], core[1], 1.5);
const cool = new THREE.PointLight(teal, 9, 10, 1.8);
cool.position.set(-3, -2, 2.5);
scene.add(warm, cool);

const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 100);
camera.position.set(0, -1.6, 24);
camera.lookAt(0, 0, 0);
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1024, 1024, { type: THREE.HalfFloatType, samples: 8 }));
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(1024, 1024), 0.28, 0.6, 0.6));
composer.addPass(new OutputPass());
composer.render();
document.title = "ready";
