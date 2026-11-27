// Mouse viewer: loads the OBJ model, maps its parts to buttons. Units: meters. +Y up, front = -Z, right = +X.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { MTLLoader } from "three/examples/jsm/loaders/MTLLoader.js";

export const BUTTONS = {
  left_click: "Left click",
  right_click: "Right click",
  middle_scroll: "Wheel click",
  dpi: "DPI button",
  side_forward: "Side forward",
  side_back: "Side back",
} as const;
export type ButtonRole = keyof typeof BUTTONS;

// ---- Click artwork: white X glyphs and stripes, teal accents (painted canvas textures) ----
type G = CanvasRenderingContext2D;
const BG = "#0c0d0f", INK = "#f1f1f1", TEAL = "#5fd6c9";
function bar(g: G, x0: number, y0: number, x1: number, y1: number, w: number) {
  g.lineWidth = w;
  g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
}
function boldX(g: G, x: number, y: number, s: number, w = s * 0.24) {
  bar(g, x - s / 2, y - s / 2, x + s / 2, y + s / 2, w);
  bar(g, x - s / 2, y + s / 2, x + s / 2, y - s / 2, w);
}
function outlineX(g: G, x: number, y: number, s: number, line = 6) {
  g.strokeStyle = INK; boldX(g, x, y, s);
  g.strokeStyle = BG; boldX(g, x, y, s - line * 1.4, s * 0.24 - line * 2);
  g.strokeStyle = INK;
}
function squares2(g: G, x: number, y: number, s: number) {
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) g.fillRect(x + dx * s * 1.35, y + dy * s * 1.35, s, s);
}
function star(g: G, x: number, y: number, r: number) {
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5 - Math.PI / 2, rad = i % 2 ? r * 0.42 : r;
    g.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  g.fill();
}
function corners(g: G, x: number, y: number, s: number, len = s * 0.25) {
  g.lineWidth = 6;
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const cx = x + (sx * s) / 2, cy = y + (sy * s) / 2;
    g.beginPath(); g.moveTo(cx - sx * len, cy); g.lineTo(cx, cy); g.lineTo(cx, cy - sy * len); g.stroke();
  }
}
function slashedCircle(g: G, x: number, y: number, r: number) {
  g.lineWidth = 5;
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.stroke();
  bar(g, x - r * 1.2, y, x + r * 1.2, y, 5);
}

function drawLeft(g: G) {
  outlineX(g, 190, 130, 210);
  boldX(g, 150, 380, 220);
  boldX(g, 150, 620, 220);
  for (let i = 0; i < 46; i++) g.fillRect(380, 60 + i * 11, 90, 5);
  squares2(g, 60, 760, 22);
  for (let i = 0; i < 4; i++) bar(g, 160 + i * 16, 800, 200 + i * 16, 750, 6);
  g.lineWidth = 5; g.strokeRect(410, 650, 46, 46); g.fillRect(424, 664, 18, 18);
  slashedCircle(g, 60, 870, 24);
  slashedCircle(g, 60, 950, 24);
  g.lineWidth = 6; g.beginPath(); g.arc(180, 910, 30, 0.7, Math.PI * 2 - 0.7); g.stroke();
  g.setLineDash([10, 8]);
  outlineX(g, 330, 900, 110, 4);
  outlineX(g, 450, 900, 110, 4);
  g.setLineDash([]);
}

function drawRight(g: G) {
  for (let i = 0; i < 52; i++) {
    g.fillStyle = i >= 20 && i < 30 ? TEAL : INK;
    g.fillRect(40, 40 + i * 11, 60, 5);
  }
  g.fillStyle = INK;
  g.lineWidth = 5; g.strokeRect(170, 110, 30, 30); g.fillRect(178, 118, 14, 14);
  for (const [dx, dy] of [[0, -42], [42, 0], [0, 42], [-42, 0]]) {
    g.save(); g.translate(400 + dx, 150 + dy); g.rotate(Math.PI / 4); g.fillRect(-15, -15, 30, 30); g.restore();
  }
  outlineX(g, 430, 360, 300);
  g.setLineDash([8, 7]); g.lineWidth = 5; g.strokeRect(160, 420, 90, 90); g.setLineDash([]);
  squares2(g, 175, 435, 14); squares2(g, 215, 475, 10);
  squares2(g, 170, 580, 22);
  corners(g, 430, 700, 150);
  star(g, 430, 700, 46);
  boldX(g, 300, 930, 280);
  for (let i = 0; i < 6; i++) g.fillRect(470, 830 + i * 22, 90, 8);
}

// white = inverted film for the white shell: dark glyphs on a light ground.
function buttonTexture(draw: (g: G) => void, white = false) {
  const c = document.createElement("canvas");
  c.width = 600; c.height = 1000;
  const g = c.getContext("2d")!;
  g.fillStyle = BG; g.fillRect(0, 0, 600, 1000);
  g.strokeStyle = "#1c2026";
  for (let i = -1000; i < 1600; i += 16) {
    bar(g, i, 0, i + 1000, 1000, 1.5);
    bar(g, i, 1000, i + 1000, 0, 1.5);
  }
  g.strokeStyle = g.fillStyle = INK; g.lineCap = "butt";
  draw(g);
  let src = c;
  if (white) {
    // invert + hue-rotate keeps the teal accent teal while black/white swap
    src = document.createElement("canvas");
    src.width = 600; src.height = 1000;
    const g2 = src.getContext("2d")!;
    g2.filter = "invert(0.92) hue-rotate(180deg)";
    g2.drawImage(c, 0, 0);
  }
  const tex = new THREE.CanvasTexture(src);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false; // v = 0 is the front edge, matching canvas top
  tex.anisotropy = 8;
  return tex;
}
// ---- Load the mouse ----
// OBJ from source/mouse.obj, split into named parts (body, left_click, right_click, middle_scroll, dpi, side_forward, side_back).
// Modeled with front = +X, up = +Y, length 3.52 units; scaled to the real 118.7 mm and turned so front = -Z.
const MODEL_DIR = import.meta.env.BASE_URL + "models/computer_mouse/";
const LEN = 0.1187, PRESS = 0.04;

type Btn = {
  obj: THREE.Object3D;
  mats: THREE.MeshStandardMaterial[];
  rotate?: { axis: THREE.Vector3; angle: number };
  move?: { dir: THREE.Vector3; dist: number };
  basePos: THREE.Vector3;
  baseQuat: THREE.Quaternion;
  t: number; // 0 = up, 1 = fully pressed
  pressUntil: number;
};

async function loadMouse() {
  const mtl = await new MTLLoader().setPath(MODEL_DIR).loadAsync("mouse.mtl");
  mtl.preload();
  const model = await new OBJLoader().setMaterials(mtl).setPath(MODEL_DIR).loadAsync("mouse.obj");

  const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3());
  const s = LEN / size.x;
  model.scale.setScalar(s);
  model.rotation.y = Math.PI / 2;
  const c = box.getCenter(new THREE.Vector3());
  model.position.set(-c.z * s, -box.min.y * s, c.x * s); // rotation maps (x, z) to (z, -x); this recenters it
  const root = new THREE.Group();
  root.add(model);
  root.updateMatrixWorld(true);

  // MTL gives Phong, which ignores the scene's environment light: swap to Standard (shared per source material).
  // DoubleSide because the source winds the click faces (and some body faces) inward; three flips their normals on back faces.
  // The palm panel's textured pattern is dropped: it renders solid in the body color.
  const bodyColor = (mtl.materials["Material.001"] as THREE.MeshPhongMaterial).color;
  const std = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  const toStd = (m: THREE.MeshPhongMaterial) => {
    if (!std.has(m))
      std.set(m, new THREE.MeshStandardMaterial({ name: m.name, color: m.map ? bodyColor : m.color, roughness: 1 - Math.min(m.shininess, 250) / 300, side: THREE.DoubleSide }));
    return std.get(m)!;
  };
  const buttons = new Map<ButtonRole, Btn>();
  const films: { mat: THREE.MeshStandardMaterial; dark: THREE.Texture; white: THREE.Texture }[] = [];
  const add = (role: ButtonRole, obj: THREE.Object3D, mats: THREE.MeshStandardMaterial[], b: Pick<Btn, "rotate" | "move">) =>
    buttons.set(role, { obj, mats, ...b, basePos: obj.position.clone(), baseQuat: obj.quaternion.clone(), t: 0, pressUntil: 0 });
  for (const mesh of [...model.children] as THREE.Mesh[]) {
    const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map((m) => toStd(m as THREE.MeshPhongMaterial));
    mesh.material = Array.isArray(mesh.material) ? mats : mats[0];
    // Wheel and DPI pentagon press down; the model's side-button caps (left flank, -X) press inward.
    if (mesh.name === "middle_scroll" || mesh.name === "dpi" || mesh.name === "side_forward" || mesh.name === "side_back") {
      const own = mats.map((m) => m.clone()); // own copies so the hover glow doesn't light the body
      mesh.material = Array.isArray(mesh.material) ? own : own[0];
      const side = mesh.name === "side_forward" || mesh.name === "side_back";
      add(mesh.name, mesh, own, { move: { dir: side ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, -1, 0), dist: mesh.name === "dpi" ? 0.0004 : 0.0006 } });
    }
    if (mesh.name === "left_click" || mesh.name === "right_click") {
      const left = mesh.name === "left_click";
      // Painted film: planar top-down UVs over the click's footprint (u = left to right, v = 0 at the front tip).
      const pos = mesh.geometry.attributes.position, w = new THREE.Vector3(), bb = new THREE.Box3().setFromObject(mesh);
      const uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        w.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        uv[i * 2] = (w.x - bb.min.x) / (bb.max.x - bb.min.x);
        uv[i * 2 + 1] = (w.z - bb.min.z) / (bb.max.z - bb.min.z);
      }
      mesh.geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      const draw = left ? drawLeft : drawRight;
      const mat = new THREE.MeshStandardMaterial({ map: buttonTexture(draw), roughness: 0.5, side: THREE.DoubleSide });
      films.push({ mat, dark: mat.map!, white: buttonTexture(draw, true) });
      mesh.material = mat;
      // Hinge at the click's rear edge (rear = +Z), top: pressing dips the front tip.
      const hinge = new THREE.Group();
      root.attach(hinge);
      hinge.position.set((bb.min.x + bb.max.x) / 2, bb.max.y, bb.max.z);
      hinge.attach(mesh);
      add(mesh.name, hinge, [mat], { rotate: { axis: new THREE.Vector3(1, 0, 0), angle: -PRESS } });
    }
  }

  // White shell: every shell material (incl. button clones) gets an inverted color; the click films swap texture.
  const shell: { mat: THREE.MeshStandardMaterial; dark: THREE.Color; white: THREE.Color }[] = [];
  model.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    for (const mat of (Array.isArray(m) ? m : m ? [m] : []) as THREE.MeshStandardMaterial[]) {
      if (mat.map || shell.some((s) => s.mat === mat)) continue;
      const dark = mat.color.clone();
      shell.push({ mat, dark, white: new THREE.Color(0.9 - dark.r * 0.8, 0.9 - dark.g * 0.8, 0.9 - dark.b * 0.8) });
    }
  });
  const setWhite = (on: boolean) => {
    for (const s of shell) s.mat.color.copy(on ? s.white : s.dark);
    for (const f of films) f.mat.map = on ? f.white : f.dark;
  };

  return { root, buttons, setWhite };
}

// ---- Scene, picking, animation ----
const ACCENT = new THREE.Color("#ff6a1a");

export async function mountMouse(el: HTMLElement, onPick: (role: ButtonRole) => void) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  const key = new THREE.DirectionalLight(0xffffff, 1.2);
  key.position.set(0.3, 0.5, 0.2);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xa8c8ff, 0.9);
  rim.position.set(-0.2, 0.12, -0.3);
  scene.add(rim);
  renderer.toneMappingExposure = 1.1;

  // Soft contact shadow under the mouse.
  {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(64, 64, 10, 64, 64, 64);
    grad.addColorStop(0, "rgba(0,0,0,0.6)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.1, 0.17).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }),
    );
    shadow.position.y = -0.0008;
    scene.add(shadow);
  }

  const camera = new THREE.PerspectiveCamera(30, 1, 0.005, 5);
  camera.position.set(-0.14, 0.2, 0.15); // rear-left, high: shows top + side buttons
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.018, 0);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 0.12;
  controls.maxDistance = 0.5;

  const loaded = await loadMouse();
  const { root, buttons } = loaded;
  let white = false;
  const setWhite = (on: boolean) => {
    white = on;
    loaded.setWhite(on);
    // Shell colors were just reset by loaded.setWhite; textured films keep a plain white base.
    for (const b of buttons.values()) for (const m of b.mats) m.userData.base = m.map ? new THREE.Color(1, 1, 1) : m.color.clone();
  };
  scene.add(root);
  el.replaceChildren(renderer.domElement);

  let hovered: ButtonRole | null = null;
  let selected: ButtonRole | null = null;

  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pick = (e: PointerEvent): ButtonRole | null => {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObject(root, true)[0];
    for (let o: THREE.Object3D | null = hit?.object ?? null; o; o = o.parent) {
      for (const [role, b] of buttons) if (b.obj === o) return role;
    }
    return null;
  };

  const canvas = renderer.domElement;
  let downAt: { x: number; y: number } | null = null;
  canvas.addEventListener("pointermove", (e) => {
    hovered = pick(e);
    canvas.style.cursor = hovered ? "pointer" : "grab";
  });
  canvas.addEventListener("pointerleave", () => (hovered = null));
  canvas.addEventListener("pointerdown", (e) => (downAt = { x: e.clientX, y: e.clientY }));
  canvas.addEventListener("pointerup", (e) => {
    // Only a click (not an orbit drag) picks a button.
    if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 5) {
      const role = pick(e);
      if (role) {
        press(role);
        onPick(role);
      }
    }
    downAt = null;
  });

  function press(role: ButtonRole) {
    const b = buttons.get(role);
    if (b) b.pressUntil = performance.now() + 140;
  }

  const q = new THREE.Quaternion();
  renderer.setAnimationLoop((now: number) => {
    for (const [role, b] of buttons) {
      b.t += ((now < b.pressUntil ? 1 : 0) - b.t) * 0.35;
      if (b.rotate) b.obj.quaternion.copy(b.baseQuat).multiply(q.setFromAxisAngle(b.rotate.axis, b.rotate.angle * b.t));
      if (b.move) b.obj.position.copy(b.basePos).addScaledVector(b.move.dir, b.move.dist * b.t);
      const glow = role === selected ? 0.55 : role === hovered ? 0.25 : 0;
      for (const m of b.mats) {
        // Emissive glow washes out on a white shell, so tint the base color orange instead.
        m.userData.base ??= m.color.clone();
        if (white) {
          // hover 0.8, selected 1: tone mapping washes out weaker tints on a bright shell
          m.color.copy(m.userData.base).lerp(ACCENT, glow ? Math.min(0.6 + glow * 0.8, 1) : 0);
          m.emissive.copy(ACCENT).multiplyScalar(glow * 0.5);
        } else {
          m.color.copy(m.userData.base);
          m.emissive.copy(ACCENT).multiplyScalar(glow);
        }
      }
    }
    controls.update();
    renderer.render(scene, camera);
  });

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = el;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }).observe(el);

  return {
    select(role: ButtonRole | null) {
      selected = role;
    },
    press,
    setWhite,
  };
}
