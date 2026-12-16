/**
 * Plain three.js scene for the AACT campus preview. Loaded lazily, only when
 * /campus opens, so the 3D bundle and its assets never touch the homepage
 * or the dashboards.
 *
 * The building is architectural geometry dressed in scanned CC0 PBR
 * materials; the people are rigged CC0 MakeHuman characters (Ara 3D Gen,
 * the Virtual Office cast) and the hero furniture is CC0 Poly Haven, every
 * file optimised for a phone before it was committed. Sources, licences,
 * sizes and the optimisation recipe: public/campus/ASSETS.md. If a model
 * file fails to load, that person falls back to a clothed procedural figure
 * and the tour keeps working — a missing asset never breaks the page.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import {
  CAMPUS_ROOMS,
  CAMPUS_STAFF,
  DOOR_CENTRES,
  PLAYER_SPAWN,
  WALL_COLLIDERS,
  nearestStaff,
  roomAt,
  stepPosition,
  type CampusRoomId,
  type Vec2,
} from "./campus-data";

export interface CampusSceneApi {
  setJoystick(x: number, y: number): void;
  setPaused(paused: boolean): void;
  setOverview(overview: boolean): void;
  setNight(night: boolean): void;
  teleport(room: CampusRoomId): void;
  /** Resolves when every model has loaded or fallen back. */
  whenReady: Promise<void>;
  dispose(): void;
}

interface Callbacks {
  onNear(staffId: string | null): void;
  onRoom(room: CampusRoomId | "corridor"): void;
}

export interface CampusSceneOptions {
  /** Asset root; the page uses the committed /campus folder. */
  assetBase?: string;
  startAt?: Vec2;
  startYaw?: number;
  startPitch?: number;
  startDistance?: number;
}

const NAVY = "#1c2a4a";
const BRASS = "#b08d4f";
const IVORY = "#ece4d4";
const WALL_H = 3.9;

/* ------------------------------------------------------------------ */
/* Canvas textures: signage, screens, plaster and slats only.         */
/* Every surface a visitor touches with their eyes — stone, parquet,  */
/* walnut, leather, carpet — is a scanned texture from /campus/tex.   */
/* ------------------------------------------------------------------ */

function canvasTexture(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  draw(ctx, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Warm lime plaster: near-flat ivory with fine trowel noise. */
function plasterTexture(base = "#e9e1d0"): THREE.CanvasTexture {
  const t = canvasTexture(256, 256, (ctx, w, h) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);
    let seed = 17;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 5200; i++) {
      ctx.fillStyle = rnd() > 0.5 ? "rgba(255,252,244,.10)" : "rgba(150,134,106,.08)";
      ctx.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
    }
    for (let i = 0; i < 46; i++) {
      ctx.fillStyle = "rgba(170,154,124,.05)";
      ctx.beginPath();
      ctx.ellipse(rnd() * w, rnd() * h, 18 + rnd() * 42, 8 + rnd() * 18, rnd() * 3, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Vertical walnut slats with shadow gaps, for feature walls and counters. */
function slatTexture(): THREE.CanvasTexture {
  const t = canvasTexture(512, 512, (ctx, w, h) => {
    ctx.fillStyle = "#241610";
    ctx.fillRect(0, 0, w, h);
    let seed = 41;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const slat = w / 16;
    for (let i = 0; i < 16; i++) {
      const x = i * slat + 3;
      const g = ctx.createLinearGradient(x, 0, x + slat - 6, 0);
      const tone = 0.88 + rnd() * 0.24;
      g.addColorStop(0, `rgb(${64 * tone},${42 * tone},${26 * tone})`);
      g.addColorStop(0.45, `rgb(${128 * tone},${90 * tone},${58 * tone})`);
      g.addColorStop(1, `rgb(${52 * tone},${34 * tone},${20 * tone})`);
      ctx.fillStyle = g;
      ctx.fillRect(x, 0, slat - 6, h);
      for (let j = 0; j < 26; j++) {
        ctx.strokeStyle = `rgba(46,28,14,${0.10 + rnd() * 0.18})`;
        ctx.lineWidth = 1;
        const gx = x + 2 + rnd() * (slat - 10);
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        for (let y = 0; y <= h; y += 32) ctx.lineTo(gx + Math.sin(y / 70 + j) * 1.6, y);
        ctx.stroke();
      }
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Small engraved brass-on-navy plaque, the size a real office would hang. */
function plaqueTexture(text: string): THREE.CanvasTexture {
  return canvasTexture(640, 128, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, "#243354");
    g.addColorStop(0.5, "#18243f");
    g.addColorStop(1, "#111a2e");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#c3a061";
    ctx.lineWidth = 3;
    ctx.strokeRect(7, 7, w - 14, h - 14);
    ctx.strokeStyle = "rgba(195,160,97,.45)";
    ctx.lineWidth = 1;
    ctx.strokeRect(14, 14, w - 28, h - 28);
    ctx.fillStyle = "#e3c98f";
    ctx.font = "700 52px Cairo, Tajawal, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, w / 2, h / 2 + 3);
  });
}

/** A believable desk screen: window chrome, sidebar, rows and a chart. */
function screenTexture(title: string, accent = "#2e7fa8"): THREE.CanvasTexture {
  return canvasTexture(640, 400, (ctx, w, h) => {
    ctx.fillStyle = "#0e1728";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#16233c";
    ctx.fillRect(0, 0, w, 44);
    for (const [i, c] of ["#e0655a", "#e0b45a", "#5ab87a"].entries()) {
      ctx.fillStyle = c;
      ctx.beginPath(); ctx.arc(24 + i * 22, 22, 6, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = "#101c30";
    ctx.fillRect(w - 132, 44, 132, h - 44);
    let seed = title.length * 131 + 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 7; i++) {
      ctx.fillStyle = i === 1 ? accent : "rgba(180,205,235,.28)";
      ctx.beginPath();
      ctx.roundRect(w - 112, 76 + i * 42, 78 - rnd() * 22, 12, 6);
      ctx.fill();
      ctx.fillStyle = i === 1 ? "#cfe8f5" : "rgba(180,205,235,.4)";
      ctx.beginPath(); ctx.arc(w - 22, 82 + i * 42, 6, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = "#eef4fb";
    ctx.font = "800 34px Cairo, Tajawal, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(title, w - 156, 92);
    for (let i = 0; i < 3; i++) {
      const x = 28 + i * 158;
      ctx.fillStyle = "#182842";
      ctx.beginPath(); ctx.roundRect(x, 116, 142, 84, 10); ctx.fill();
      ctx.fillStyle = accent;
      ctx.beginPath(); ctx.roundRect(x + 88, 132, 38, 10, 5); ctx.fill();
      ctx.fillStyle = "rgba(210,230,250,.85)";
      ctx.beginPath(); ctx.roundRect(x + 62, 156, 64, 18, 6); ctx.fill();
      ctx.fillStyle = "rgba(160,190,225,.35)";
      ctx.beginPath(); ctx.roundRect(x + 18, 182, 108, 8, 4); ctx.fill();
    }
    ctx.fillStyle = "#142238";
    ctx.beginPath(); ctx.roundRect(28, 220, 458, 150, 10); ctx.fill();
    ctx.strokeStyle = "rgba(140,175,220,.16)";
    for (let i = 1; i < 4; i++) {
      ctx.beginPath(); ctx.moveTo(44, 220 + i * 37); ctx.lineTo(470, 220 + i * 37); ctx.stroke();
    }
    const grad = ctx.createLinearGradient(0, 240, 0, 370);
    grad.addColorStop(0, "rgba(64,160,205,.55)");
    grad.addColorStop(1, "rgba(64,160,205,.02)");
    ctx.beginPath();
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= 10; i++) pts.push([48 + i * 42, 348 - rnd() * 74 - i * 4]);
    ctx.moveTo(pts[0][0], 368);
    pts.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.lineTo(468, 368);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = "#5fc3e8";
    ctx.lineWidth = 3;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
  });
}

function logoTexture(): THREE.CanvasTexture {
  return canvasTexture(512, 512, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const g = ctx.createRadialGradient(200, 180, 40, 256, 256, 250);
    g.addColorStop(0, "#f4ead2");
    g.addColorStop(1, "#cbb27e");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(256, 256, 242, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#8f723f";
    ctx.lineWidth = 6;
    ctx.beginPath(); ctx.arc(256, 256, 226, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(256, 256, 208, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = "#1c2a4a";
    ctx.beginPath();
    ctx.moveTo(256, 318);
    ctx.bezierCurveTo(196, 282, 132, 276, 96, 290);
    ctx.lineTo(96, 168);
    ctx.bezierCurveTo(140, 152, 202, 160, 256, 196);
    ctx.bezierCurveTo(310, 160, 372, 152, 416, 168);
    ctx.lineTo(416, 290);
    ctx.bezierCurveTo(380, 276, 316, 282, 256, 318);
    ctx.fill();
    ctx.strokeStyle = "#e8d9b4";
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(256, 196); ctx.lineTo(256, 318); ctx.stroke();
    ctx.lineWidth = 3;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(126, 196 + i * 24);
      ctx.bezierCurveTo(170, 184 + i * 24, 210, 190 + i * 24, 238, 206 + i * 24);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(386, 196 + i * 24);
      ctx.bezierCurveTo(342, 184 + i * 24, 302, 190 + i * 24, 274, 206 + i * 24);
      ctx.stroke();
    }
    ctx.fillStyle = "#1c2a4a";
    ctx.font = "900 58px Cairo, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("AACT", w / 2, 410);
    ctx.font = "700 25px Cairo, Tajawal, sans-serif";
    ctx.fillText("الأكاديمية الأمريكية", w / 2, 450);
    void h;
  });
}

/** Framed wall art: architectural line work, never a coloured rectangle. */
function artTexture(variant: number): THREE.CanvasTexture {
  return canvasTexture(384, 480, (ctx, w, h) => {
    ctx.fillStyle = ["#e6ddcb", "#dfe3e2", "#e9e0d2"][variant % 3];
    ctx.fillRect(0, 0, w, h);
    let seed = 97 + variant * 733;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const sky = ctx.createLinearGradient(0, 30, 0, h - 30);
    sky.addColorStop(0, ["#b9c9d4", "#c8c2ae", "#aebfca"][variant % 3]);
    sky.addColorStop(1, ["#e3d7bd", "#d8cdb2", "#e0d4ba"][variant % 3]);
    ctx.fillStyle = sky;
    ctx.fillRect(28, 28, w - 56, h - 56);
    ctx.fillStyle = "rgba(240,226,192,.9)";
    ctx.beginPath(); ctx.arc(90 + rnd() * 190, 96 + rnd() * 50, 30, 0, Math.PI * 2); ctx.fill();
    // Arcade of arches in perspective tones
    for (let row = 0; row < 3; row++) {
      const base = h - 70 - row * 26;
      const ah = 240 - row * 62;
      ctx.fillStyle = ["rgba(70,84,108,.55)", "rgba(96,102,116,.5)", "rgba(128,122,108,.45)"][row];
      for (let i = 0; i < 5 - row; i++) {
        const x = 52 + row * 34 + i * (66 - row * 6);
        const aw = 40 - row * 5;
        ctx.beginPath();
        ctx.moveTo(x, base);
        ctx.lineTo(x, base - ah + aw / 2);
        ctx.arc(x + aw / 2, base - ah + aw / 2, aw / 2, Math.PI, 0);
        ctx.lineTo(x + aw, base);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.fillStyle = "rgba(60,52,40,.55)";
    ctx.fillRect(28, h - 66, w - 56, 4);
    for (let i = 0; i < 900; i++) {
      ctx.fillStyle = `rgba(90,78,58,${rnd() * 0.08})`;
      ctx.fillRect(28 + rnd() * (w - 56), 28 + rnd() * (h - 56), 1.6, 1.6);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Small geometry helpers                                              */
/* ------------------------------------------------------------------ */

const materialCache = new Map<string, THREE.MeshStandardMaterial>();
function mat(colour: string, roughness = 0.82, metalness = 0.04): THREE.MeshStandardMaterial {
  const key = `${colour}|${roughness}|${metalness}`;
  let m = materialCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color: colour, roughness, metalness });
    materialCache.set(key, m);
  }
  return m;
}
const brass = () => mat(BRASS, 0.28, 0.85);
const blackMetal = () => mat("#1a1e26", 0.38, 0.65);

function box(
  parent: THREE.Object3D,
  x: number, y: number, z: number,
  w: number, h: number, d: number,
  material: THREE.Material,
  ry = 0,
  shadow = true,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  mesh.rotation.y = ry;
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function cyl(
  parent: THREE.Object3D,
  x: number, y: number, z: number,
  rTop: number, rBottom: number, h: number,
  material: THREE.Material,
  segments = 24,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, segments), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function plane(
  parent: THREE.Object3D,
  x: number, y: number, z: number,
  w: number, h: number,
  material: THREE.Material,
  ry = 0,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), material);
  mesh.position.set(x, y, z);
  mesh.rotation.y = ry;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function texMat(texture: THREE.Texture, roughness = 0.75): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ map: texture, roughness });
}

/** Clothed procedural figure — only ever a fallback if a GLB fails. */
function fallbackPerson(female: boolean, suit: string, skin: string): THREE.Group {
  const g = new THREE.Group();
  const limb = (x: number, y: number, len: number, r: number, c: string, rz = 0) => {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len - r * 2, 6, 12), mat(c, 0.92));
    m.position.set(x, y - len / 2, 0);
    m.rotation.z = rz;
    m.castShadow = true;
    g.add(m);
  };
  limb(-0.13, 0.94, 0.88, 0.085, female ? "#232c3e" : suit);
  limb(0.13, 0.94, 0.88, 0.085, female ? "#232c3e" : suit);
  const torso = cyl(g, 0, 1.22, 0, 0.2, female ? 0.27 : 0.165, female ? 0.92 : 0.68, mat(suit, 0.92));
  torso.scale.z = 0.7;
  limb(-0.29, 1.52, 0.62, 0.068, suit, 0.1);
  limb(0.29, 1.52, 0.62, 0.068, suit, -0.1);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.145, 20, 16), mat(skin, 0.72));
  head.position.y = 1.8;
  head.scale.set(0.9, 1.08, 0.96);
  head.castShadow = true;
  g.add(head);
  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.16, 20, 14, 0, Math.PI * 2, 0, Math.PI * (female ? 0.86 : 0.56)),
    mat(female ? "#31465e" : "#241a12", 0.95),
  );
  hair.position.set(0, 1.83, -0.02);
  hair.rotation.x = -0.14;
  g.add(hair);
  return g;
}

interface Figure {
  group: THREE.Group;
  mixer: THREE.AnimationMixer | null;
  actions: Map<string, THREE.AnimationAction>;
  current: string;
}

function playClip(figure: Figure, name: string, fade = 0.28) {
  if (figure.current === name) return;
  const next = figure.actions.get(name);
  if (!next) return;
  const prev = figure.actions.get(figure.current);
  next.enabled = true;
  next.setEffectiveWeight(1);
  next.play();
  if (prev && prev !== next) next.crossFadeFrom(prev, fade, false);
  figure.current = name;
}

export function createCampusScene(
  canvas: HTMLCanvasElement,
  callbacks: Callbacks,
  options: CampusSceneOptions = {},
): CampusSceneApi {
  const base = options.assetBase ?? "/campus";
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  const small = Math.min(window.innerWidth, window.innerHeight) < 640;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.75 : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#aebfd0");
  const camera = new THREE.PerspectiveCamera(58, 1, 0.08, 160);
  // Image-based light is what makes polished stone and brass read as real.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.38;

  const hemi = new THREE.HemisphereLight("#fff4e0", "#4d5866", 0.38);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight("#ffedd0", 2.15);
  sun.position.set(14, 17, 24);
  sun.castShadow = true;
  sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
  sun.shadow.camera.left = -26; sun.shadow.camera.right = 26;
  sun.shadow.camera.top = 20; sun.shadow.camera.bottom = -20;
  sun.shadow.camera.far = 75;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.02;
  scene.add(sun);
  const warmLights: THREE.PointLight[] = [];
  for (const [x, z, i] of [[0, 6.5, 34], [15, -7.5, 20], [5, -7.5, 20], [-5, -7.5, 20], [-15, -7.5, 16]] as const) {
    const p = new THREE.PointLight("#ffdfae", i, 13, 1.9);
    p.position.set(x, 3.1, z);
    scene.add(p);
    warmLights.push(p);
  }

  /* Scanned CC0 materials (public/campus/ASSETS.md) */
  const texLoader = new THREE.TextureLoader();
  const rawTex = (name: string, srgb = true) => {
    const t = texLoader.load(`${base}/tex/${name}.webp`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.userData.url = `${base}/tex/${name}.webp`;
    t.userData.srgb = srgb;
    return t;
  };
  const sources = {
    marble: rawTex("marble"), marbleNor: rawTex("marble-nor", false),
    parquet: rawTex("parquet"), parquetNor: rawTex("parquet-nor", false),
    walnut: rawTex("walnut"), walnutNor: rawTex("walnut-nor", false),
    leather: rawTex("leather"), leatherNor: rawTex("leather-nor", false),
    velvet: rawTex("velvet-navy"), carpet: rawTex("carpet-navy"),
  };
  const scaled = (t: THREE.Texture, rx: number, ry: number) => {
    // A clone made before the image arrives never uploads, so scanned
    // textures are loaded again per repeat (the browser cache serves it);
    // canvas textures already have their image and clone safely.
    const c = t.userData.url
      ? texLoader.load(t.userData.url as string)
      : t.clone();
    c.wrapS = c.wrapT = THREE.RepeatWrapping;
    c.anisotropy = 8;
    if (t.userData.srgb || !t.userData.url) c.colorSpace = THREE.SRGBColorSpace;
    c.repeat.set(rx, ry);
    return c;
  };
  const pbr = (
    map: THREE.Texture, nor: THREE.Texture | null, rx: number, ry: number,
    roughness: number, extra: Partial<THREE.MeshStandardMaterialParameters> = {},
  ) => new THREE.MeshStandardMaterial({
    map: scaled(map, rx, ry),
    ...(nor ? { normalMap: scaled(nor, rx, ry) } : {}),
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughness,
    ...extra,
  });

  const M = {
    marbleFloor: pbr(sources.marble, sources.marbleNor, 9, 5.85, 0.14, { envMapIntensity: 1.15 }),
    marble: pbr(sources.marble, sources.marbleNor, 1.6, 1.6, 0.16, { envMapIntensity: 1.1 }),
    stone: pbr(sources.marble, sources.marbleNor, 2.4, 1.2, 0.34, { color: "#cfc4ae" }),
    parquet: pbr(sources.parquet, sources.parquetNor, 3.4, 3.7, 0.38, { envMapIntensity: 0.7 }),
    walnut: pbr(sources.walnut, sources.walnutNor, 1, 1, 0.42, { envMapIntensity: 0.65 }),
    walnutDark: pbr(sources.walnut, sources.walnutNor, 1, 1, 0.46, { color: "#8d7460", envMapIntensity: 0.55 }),
    leather: pbr(sources.leather, sources.leatherNor, 2, 2, 0.58),
    velvet: pbr(sources.velvet, null, 3, 3, 0.96),
    carpet: pbr(sources.carpet, null, 8, 2, 0.98),
    plaster: new THREE.MeshStandardMaterial({ map: scaled(plasterTexture(), 6, 1.4), roughness: 0.94 }),
    plasterWarm: new THREE.MeshStandardMaterial({ map: scaled(plasterTexture("#ded0b8"), 6, 1.4), roughness: 0.94 }),
    navyWall: new THREE.MeshStandardMaterial({ map: scaled(plasterTexture("#22304f"), 5, 1.4), roughness: 0.92 }),
    slats: new THREE.MeshStandardMaterial({ map: scaled(slatTexture(), 3, 1), color: "#9c8a7a", roughness: 0.55 }),
    ceiling: new THREE.MeshStandardMaterial({ map: scaled(plasterTexture("#f0e9da"), 8, 8), roughness: 0.96 }),
    trim: mat("#ddd2ba", 0.6),
    navy: mat(NAVY, 0.85),
    ivory: mat(IVORY, 0.8),
  };
  const rugMat = (name: string) =>
    new THREE.MeshStandardMaterial({ map: rawTex(name), roughness: 0.98 });
  const gardenDay = rawTex("garden");
  const gardenNight = rawTex("garden-night");
  const gardenMats: THREE.MeshBasicMaterial[] = [];
  const gardenMat = () => {
    const m = new THREE.MeshBasicMaterial({ map: gardenDay, toneMapped: false });
    gardenMats.push(m);
    return m;
  };

  const root = new THREE.Group();
  scene.add(root);
  const partitionGroup = new THREE.Group();
  const facadeGroup = new THREE.Group();
  const ceilingGroup = new THREE.Group();
  root.add(partitionGroup, facadeGroup, ceilingGroup);

  const floor = (x: number, z: number, w: number, d: number, material: THREE.Material, y = 0.012) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), material);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z);
    m.receiveShadow = true;
    root.add(m);
    return m;
  };

  /* Floors: polished ivory stone, herringbone rooms, woven rugs */
  box(root, 0, -0.1, 0, 41.6, 0.2, 27.6, M.stone, 0, false);
  floor(0, 0, 40, 26, M.marbleFloor, 0.01);
  // Dark stone inlay border around the lobby field
  const inlay = mat("#2a3040", 0.18, 0.1);
  for (const [x, z, w, d] of [[0, 1.7, 37.6, 0.22], [0, 12.3, 37.6, 0.22], [-18.8, 7, 0.22, 10.8], [18.8, 7, 0.22, 10.8], [0, 2.05, 37.6, 0.06], [0, 11.95, 37.6, 0.06]] as const) {
    floor(x, z, w, d, inlay, 0.016);
  }
  floor(15, -7.5, 10, 11, M.parquet, 0.02);
  floor(5, -7.5, 10, 11, M.parquet, 0.02);
  floor(-5, -7.5, 10, 11, pbr(sources.parquet, sources.parquetNor, 3.4, 3.7, 0.36, { color: "#b99f86" }), 0.02);
  floor(-15, -7.5, 10, 11, pbr(sources.carpet, null, 5, 5.5, 0.98), 0.02);
  floor(0, -0.5, 38.5, 1.9, M.carpet, 0.022);
  for (const z of [-1.48, 0.48]) floor(0, z, 38.5, 0.07, brass(), 0.026);
  floor(0, 7.7, 5.4, 3.4, rugMat("rug-navy"), 0.024);
  floor(12.6, 7.4, 7.4, 5.4, rugMat("rug-burgundy"), 0.024);
  floor(-11.4, 7.4, 6.6, 5.4, rugMat("rug-teal"), 0.024);
  floor(15, -6.6, 5.2, 3.2, rugMat("rug-navy"), 0.03);
  floor(5, -8.2, 7.0, 4.4, rugMat("rug-teal"), 0.03);
  floor(-5, -8.6, 6.2, 4.2, rugMat("rug-burgundy"), 0.03);

  /* Wall dressing: skirting, chair rail, panel moulding, cornice */
  const dressWall = (
    parent: THREE.Object3D, cx: number, cz: number, length: number,
    ry: number, face: number, panels = true,
  ) => {
    const g = new THREE.Group();
    g.position.set(cx, 0, cz);
    g.rotation.y = ry;
    parent.add(g);
    const z = face;
    box(g, 0, 0.09, z, length, 0.18, 0.045, M.walnutDark, 0, false);
    box(g, 0, 1.12, z, length, 0.07, 0.05, M.trim, 0, false);
    box(g, 0, 1.18, z, length, 0.025, 0.055, brass(), 0, false);
    box(g, 0, WALL_H - 0.16, z, length, 0.2, 0.09, M.trim, 0, false);
    box(g, 0, WALL_H - 0.3, z, length, 0.07, 0.06, M.trim, 0, false);
    box(g, 0, WALL_H - 0.37, z, length, 0.022, 0.045, brass(), 0, false);
    if (!panels) return g;
    const n = Math.max(1, Math.round(length / 2.1));
    const pw = length / n - 0.42;
    for (let i = 0; i < n; i++) {
      const x = -length / 2 + (i + 0.5) * (length / n);
      for (const [py, ph] of [[0.62, 0.82], [2.28, 1.9]] as const) {
        box(g, x, py + ph / 2, z, pw, 0.045, 0.035, M.trim, 0, false);
        box(g, x, py - ph / 2, z, pw, 0.045, 0.035, M.trim, 0, false);
        box(g, x - pw / 2, py, z, 0.045, ph, 0.035, M.trim, 0, false);
        box(g, x + pw / 2, py, z, 0.045, ph, 0.035, M.trim, 0, false);
      }
    }
    return g;
  };

  /* Outer walls */
  box(root, 0, WALL_H / 2, -13.18, 40.7, WALL_H, 0.36, M.plaster, 0, false);
  box(root, -20.18, WALL_H / 2, 0, 0.36, WALL_H, 26.7, M.plaster, 0, false);
  box(root, 20.18, WALL_H / 2, 0, 0.36, WALL_H, 26.7, M.plaster, 0, false);
  dressWall(root, 19.97, 0, 26, -Math.PI / 2, 0.03, false);
  dressWall(root, -19.97, 0, 26, Math.PI / 2, 0.03, false);

  /* Interior partitions, from the same colliders the player hits */
  for (const c of WALL_COLLIDERS) {
    const vertical = c.w < c.d;
    box(partitionGroup, c.x, WALL_H / 2, c.z, c.w, WALL_H, c.d, M.plaster, 0, false);
    if (vertical) {
      dressWall(partitionGroup, c.x - 0.16, c.z, c.d, -Math.PI / 2, 0.02);
      dressWall(partitionGroup, c.x + 0.16, c.z, c.d, Math.PI / 2, 0.02);
    } else {
      dressWall(partitionGroup, c.x, c.z + 0.16, c.w, 0, 0.02);
      dressWall(partitionGroup, c.x, c.z - 0.16, c.w, Math.PI, 0.02);
    }
  }

  /* Doorways: stone architrave, open walnut leaves, plaque, sconces */
  const sconce = (parent: THREE.Object3D, x: number, y: number, z: number, ry = 0) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = ry;
    parent.add(g);
    box(g, 0, 0, 0, 0.09, 0.34, 0.035, brass(), 0, false);
    const arm = cyl(g, 0, 0.02, 0.11, 0.014, 0.014, 0.22, brass(), 8);
    arm.rotation.x = Math.PI / 2;
    cyl(g, 0, 0.1, 0.21, 0.055, 0.028, 0.07, brass(), 14);
    const shade = new THREE.Mesh(
      new THREE.CylinderGeometry(0.085, 0.125, 0.17, 20, 1, true),
      new THREE.MeshStandardMaterial({ color: "#f3e3c2", emissive: "#ffca7a", emissiveIntensity: 0.85, side: THREE.DoubleSide, roughness: 0.9 }),
    );
    shade.position.set(0, 0.2, 0.21);
    g.add(shade);
  };
  const doorLeaf = (parent: THREE.Object3D, x: number, z: number, ry: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = ry;
    parent.add(g);
    box(g, 0, 1.24, 0, 1.04, 2.48, 0.055, M.walnutDark);
    for (const side of [0.038, -0.038]) {
      for (const [py, ph] of [[1.86, 0.96], [0.98, 0.62], [0.36, 0.44]] as const) {
        box(g, 0, py, side, 0.76, ph, 0.018, M.walnut, 0, false);
        box(g, 0, py + ph / 2 + 0.035, side, 0.86, 0.04, 0.02, M.trim, 0, false);
        box(g, 0, py - ph / 2 - 0.035, side, 0.86, 0.04, 0.02, M.trim, 0, false);
      }
    }
    const handle = cyl(g, 0.42, 1.08, 0.09, 0.013, 0.013, 0.34, brass(), 10);
    handle.castShadow = false;
    return g;
  };
  const doorNames = ["الدعم الفني", "الإدارة", "المشرفون والدكاترة", "القبول والتسجيل"];
  DOOR_CENTRES.forEach((x, i) => {
    for (const sx of [-1.24, 1.24]) {
      box(partitionGroup, x + sx, 1.42, -2, 0.24, 2.84, 0.52, M.stone, 0, false);
      box(partitionGroup, x + sx, 0.14, -2, 0.32, 0.28, 0.6, M.stone, 0, false);
      box(partitionGroup, x + sx, 2.72, -2, 0.32, 0.14, 0.6, M.stone, 0, false);
      box(partitionGroup, x + sx * 0.93, 1.42, -1.72, 0.035, 2.7, 0.03, brass(), 0, false);
    }
    box(partitionGroup, x, 2.92, -2, 2.86, 0.26, 0.56, M.stone, 0, false);
    box(partitionGroup, x, 3.1, -2, 3.02, 0.1, 0.66, M.trim, 0, false);
    // Walnut transom panel above the opening, plaque centred on it
    box(partitionGroup, x, 2.7, -2, 2.24, 0.22, 0.1, M.walnutDark, 0, false);
    const plaque = box(partitionGroup, x, 2.7, -1.92, 1.14, 0.21, 0.025, brass(), 0, false);
    plaque.castShadow = false;
    plane(partitionGroup, x, 2.7, -1.9, 1.09, 0.19, texMat(plaqueTexture(doorNames[i]), 0.4));
    doorLeaf(partitionGroup, x - 1.68, -2.42, 0.06);
    doorLeaf(partitionGroup, x + 1.68, -2.42, -0.06);
    sconce(partitionGroup, x - 1.72, 2.15, -1.8);
    sconce(partitionGroup, x + 1.72, 2.15, -1.8);
  });

  /* Tall windows with curtains, looking onto a sunlit garden */
  const curtain = (parent: THREE.Object3D, x: number, y: number, z: number, ry: number, w = 0.62, h = 3.0) => {
    const geo = new THREE.PlaneGeometry(w, h, 36, 10);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const gather = 0.55 + 0.45 * ((py + h / 2) / h);
      pos.setZ(i, Math.sin((px / w) * Math.PI * 9) * 0.075 * gather + Math.sin((px / w) * Math.PI * 23) * 0.018);
      pos.setX(i, px * (0.82 + 0.18 * ((h / 2 - py) / h)));
    }
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      map: scaled(sources.velvet, 2, 2), roughness: 0.97, side: THREE.DoubleSide,
    }));
    m.position.set(x, y, z);
    m.rotation.y = ry;
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
  };
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: "#cfe4ee", transparent: true, opacity: 0.14, roughness: 0.06,
    metalness: 0, envMapIntensity: 1.4, side: THREE.DoubleSide,
  });
  const windowUnit = (x: number, z: number, ry: number, w = 1.9, h = 2.9) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = ry;
    root.add(g);
    const cy = 0.42 + h / 2;
    box(g, 0, cy, -0.1, w + 0.24, h + 0.24, 0.1, M.stone, 0, false);
    plane(g, 0, cy, -0.035, w, h, gardenMat());
    plane(g, 0, cy, 0.02, w, h, glassMat);
    for (const sx of [-w / 2, -w / 6, w / 6, w / 2]) box(g, sx, cy, 0.03, 0.055, h, 0.07, M.walnutDark, 0, false);
    for (const fy of [0.42, 0.42 + h * 0.38, 0.42 + h * 0.72, 0.42 + h]) box(g, 0, fy, 0.03, w + 0.06, 0.055, 0.07, M.walnutDark, 0, false);
    box(g, 0, 0.36, 0.09, w + 0.34, 0.07, 0.24, M.marble, 0, false);
    const arch = new THREE.Mesh(new THREE.TorusGeometry(w / 2 + 0.1, 0.055, 8, 28, Math.PI), M.trim);
    arch.position.set(0, 0.42 + h, 0.02);
    arch.scale.y = 0.34;
    g.add(arch);
    const rod = cyl(g, 0, 0.42 + h + 0.22, 0.24, 0.018, 0.018, w + 1.1, brass(), 10);
    rod.rotation.z = Math.PI / 2;
    for (const sx of [-w / 2 - 0.18, w / 2 + 0.18]) {
      curtain(g, sx, (0.42 + h + 0.18) / 2 + 0.06, 0.24, 0, 0.6, h + 0.34);
      const finial = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 10), brass());
      finial.position.set(sx * 1.24, 0.42 + h + 0.22, 0.24);
      g.add(finial);
    }
  };
  for (const z of [4.4, 8.6, 11.6]) windowUnit(19.94, z, -Math.PI / 2);
  windowUnit(19.94, -5.4, -Math.PI / 2);
  windowUnit(19.94, -9.6, -Math.PI / 2);
  windowUnit(-19.94, -5.4, Math.PI / 2);
  windowUnit(-19.94, -9.6, Math.PI / 2);
  windowUnit(-19.94, 11.8, Math.PI / 2);

  /* Entrance facade: stone piers, brass glazing, garden beyond */
  {
    const backdrop = plane(facadeGroup, 0, 3.1, 23, 34, 10, gardenMat(), Math.PI);
    backdrop.receiveShadow = false;
    const lawn = new THREE.Mesh(new THREE.PlaneGeometry(64, 9), mat("#5d7550", 1));
    lawn.rotation.x = -Math.PI / 2;
    lawn.position.set(0, -0.02, 17.4);
    facadeGroup.add(lawn);
    box(facadeGroup, 0, 0.03, 14.1, 9, 0.07, 2.2, M.stone, 0, false);
    box(facadeGroup, 0, WALL_H - 0.22, 13.1, 40.7, 0.44, 0.4, M.stone, 0, false);
    box(facadeGroup, 0, WALL_H - 0.5, 13.1, 40.7, 0.07, 0.3, brass(), 0, false);
    box(facadeGroup, 0, 0.16, 13.1, 40.7, 0.32, 0.36, M.stone, 0, false);
    for (let x = -20; x <= 20.01; x += 4) {
      if (x === 0) continue; // the entrance itself
      box(facadeGroup, x, WALL_H / 2, 13.1, 0.62, WALL_H, 0.44, M.stone, 0, false);
      box(facadeGroup, x, 0.3, 13.1, 0.78, 0.6, 0.56, M.stone, 0, false);
      box(facadeGroup, x, WALL_H - 0.62, 13.1, 0.78, 0.2, 0.56, M.trim, 0, false);
    }
    for (let x = -18; x <= 18.01; x += 4) {
      if (Math.abs(x) < 2.1) continue;
      plane(facadeGroup, x, 1.92, 13.12, 3.38, 3.1, glassMat);
      for (const dx of [-1.13, 0, 1.13]) box(facadeGroup, x + dx, 1.92, 13.12, 0.05, 3.1, 0.07, blackMetal(), 0, false);
      box(facadeGroup, x, 2.95, 13.12, 3.38, 0.05, 0.07, blackMetal(), 0, false);
      if (Math.abs(x) > 5) {
        curtain(facadeGroup, x - 1.55, 1.86, 12.82, Math.PI, 0.66, 3.3);
        curtain(facadeGroup, x + 1.55, 1.86, 12.82, Math.PI, 0.66, 3.3);
      }
    }
    // Centre entrance: brass-framed glass doors under a transom plaque
    for (const sx of [-1.72, 1.72]) box(facadeGroup, sx, 1.72, 13.1, 0.2, 3.44, 0.5, M.walnutDark, 0, false);
    box(facadeGroup, 0, 3.28, 13.1, 3.7, 0.34, 0.3, M.walnutDark, 0, false);
    plane(facadeGroup, 0, 3.28, 12.93, 2.5, 0.27, texMat(plaqueTexture("مقر الأكاديمية الأمريكية"), 0.4), Math.PI);
    for (const sx of [-0.8, 0.8]) {
      const g = new THREE.Group();
      g.position.set(sx, 0, 13.1);
      facadeGroup.add(g);
      plane(g, 0, 1.62, 0, 1.42, 3.0, glassMat);
      for (const dx of [-0.74, 0.74]) box(g, dx, 1.62, 0, 0.07, 3.1, 0.09, brass(), 0, false);
      box(g, 0, 3.14, 0, 1.55, 0.08, 0.09, brass(), 0, false);
      box(g, 0, 0.14, 0, 1.55, 0.28, 0.09, brass(), 0, false);
      box(g, 0, 1.05, 0, 1.5, 0.045, 0.07, brass(), 0, false);
      cyl(g, sx > 0 ? -0.58 : 0.58, 1.35, -0.1, 0.018, 0.018, 0.85, brass(), 10);
    }
  }

  /* Ceilings: coffered lobby, tray ceilings with cove light in rooms */
  const downlight = (x: number, z: number, y = WALL_H - 0.02) => {
    const rim = cyl(ceilingGroup, x, y, z, 0.085, 0.085, 0.025, brass(), 18);
    rim.castShadow = false;
    const bulb = new THREE.Mesh(
      new THREE.CircleGeometry(0.068, 18),
      new THREE.MeshBasicMaterial({ color: "#ffe2b0", toneMapped: false }),
    );
    bulb.rotation.x = Math.PI / 2;
    bulb.position.set(x, y - 0.014, z);
    ceilingGroup.add(bulb);
  };
  {
    const slab = new THREE.Mesh(new THREE.PlaneGeometry(40.7, 26.7), M.ceiling);
    slab.rotation.x = Math.PI / 2;
    slab.position.y = WALL_H;
    ceilingGroup.add(slab);
    // Lobby coffers between walnut beams
    for (const z of [1.2, 4.2, 7.2, 10.2, 12.9]) {
      box(ceilingGroup, 0, WALL_H - 0.13, z, 40, 0.26, 0.34, M.walnutDark, 0, false);
      box(ceilingGroup, 0, WALL_H - 0.28, z, 40, 0.035, 0.4, brass(), 0, false);
    }
    for (const x of [-16, -10.5, -5, 0, 5, 10.5, 16]) {
      box(ceilingGroup, x, WALL_H - 0.13, 7, 0.34, 0.26, 12.2, M.walnutDark, 0, false);
    }
    for (const cx of [-13.2, -7.75, -2.5, 2.5, 7.75, 13.2, 18]) {
      for (const cz of [2.7, 5.7, 8.7, 11.55]) {
        const panel = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 2.3), mat("#e2d6bd", 0.95));
        panel.rotation.x = Math.PI / 2;
        panel.position.set(cx, WALL_H - 0.015, cz);
        ceilingGroup.add(panel);
        downlight(cx, cz, WALL_H - 0.03);
      }
    }
    // Corridor and room trays
    const tray = (cx: number, cz: number, w: number, d: number) => {
      box(ceilingGroup, cx, WALL_H - 0.09, cz - d / 2, w, 0.18, 0.28, M.trim, 0, false);
      box(ceilingGroup, cx, WALL_H - 0.09, cz + d / 2, w, 0.18, 0.28, M.trim, 0, false);
      box(ceilingGroup, cx - w / 2, WALL_H - 0.09, cz, 0.28, 0.18, d, M.trim, 0, false);
      box(ceilingGroup, cx + w / 2, WALL_H - 0.09, cz, 0.28, 0.18, d, M.trim, 0, false);
      const cove = new THREE.MeshBasicMaterial({ color: "#ffd9a0", toneMapped: false });
      box(ceilingGroup, cx, WALL_H - 0.05, cz - d / 2 + 0.2, w - 0.3, 0.03, 0.05, cove, 0, false);
      box(ceilingGroup, cx, WALL_H - 0.05, cz + d / 2 - 0.2, w - 0.3, 0.03, 0.05, cove, 0, false);
      box(ceilingGroup, cx - w / 2 + 0.2, WALL_H - 0.05, cz, 0.05, 0.03, d - 0.3, cove, 0, false);
      box(ceilingGroup, cx + w / 2 - 0.2, WALL_H - 0.05, cz, 0.05, 0.03, d - 0.3, cove, 0, false);
    };
    tray(0, -0.5, 38, 2.2);
    for (const cx of [-15, -5, 5, 15]) {
      tray(cx, -7.5, 8.6, 9.4);
      for (const dx of [-3, 0, 3]) for (const dz of [-11, -7.5, -4]) {
        if (dx === 0 && dz === -7.5) continue;
        downlight(cx + dx, dz);
      }
    }
    for (let x = -17.5; x <= 17.5; x += 3.5) downlight(x, -0.5);
    for (const cx of [-15, -5, 5, 15]) {
      for (const cz of [-4.2, -7.5, -10.8]) {
        box(ceilingGroup, cx, WALL_H - 0.11, cz, 9.6, 0.22, 0.3, M.walnutDark, 0, false);
        box(ceilingGroup, cx, WALL_H - 0.24, cz, 9.6, 0.03, 0.36, brass(), 0, false);
      }
      for (const dx of [-2.6, 2.6]) {
        box(ceilingGroup, cx + dx, WALL_H - 0.11, -7.5, 0.3, 0.22, 10.6, M.walnutDark, 0, false);
      }
      for (const dx of [-3.9, 0, 3.9]) for (const cz of [-5.85, -9.15, -12.1]) {
        const panel = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.6), mat("#e4d8bf", 0.95));
        panel.rotation.x = Math.PI / 2;
        panel.position.set(cx + dx, WALL_H - 0.015, cz);
        ceilingGroup.add(panel);
      }
    }
  }

  /* Marble columns and pilasters */
  const column = (x: number, z: number) => {
    box(root, x, 0.11, z, 0.92, 0.22, 0.92, M.stone);
    cyl(root, x, 0.3, z, 0.4, 0.46, 0.18, M.stone);
    cyl(root, x, 0.43, z, 0.35, 0.38, 0.09, brass());
    cyl(root, x, (WALL_H + 0.45) / 2, z, 0.29, 0.33, WALL_H - 0.95, pbr(sources.marble, sources.marbleNor, 2.5, 1.6, 0.18), 36);
    cyl(root, x, WALL_H - 0.52, z, 0.37, 0.3, 0.1, brass());
    cyl(root, x, WALL_H - 0.38, z, 0.44, 0.36, 0.2, M.stone);
    box(root, x, WALL_H - 0.2, z, 0.94, 0.16, 0.94, M.trim, 0, false);
  };
  column(-6, 7.6);
  column(6, 7.6);

  /* ---------------------------------------------------------------- */
  /* Joinery built for this building: counters, library, desks        */
  /* ---------------------------------------------------------------- */

  /** Curved counter: slatted walnut front, polished stone top, brass kick. */
  const curvedCounter = (cx: number, cz: number, radius: number, span: number, ry = 0) => {
    const g = new THREE.Group();
    g.position.set(cx, 0, cz);
    g.rotation.y = ry;
    root.add(g);
    const front = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, 1.04, 48, 1, true, -span / 2, span),
      new THREE.MeshStandardMaterial({ map: scaled(slatTexture(), 6, 1), color: "#8d7a6a", roughness: 0.48, side: THREE.DoubleSide }),
    );
    front.position.y = 0.56;
    front.castShadow = true;
    front.receiveShadow = true;
    g.add(front);
    const inner = new THREE.Mesh(
      new THREE.CylinderGeometry(radius - 0.78, radius - 0.78, 1.04, 48, 1, true, -span / 2, span),
      new THREE.MeshStandardMaterial({ map: scaled(sources.walnut, 3, 1), roughness: 0.55, side: THREE.DoubleSide }),
    );
    inner.position.y = 0.56;
    g.add(inner);
    const top = new THREE.Mesh(
      new THREE.RingGeometry(radius - 0.86, radius + 0.09, 48, 1, -Math.PI / 2 - span / 2 - 0.02, span + 0.04),
      new THREE.MeshStandardMaterial({ map: scaled(sources.marble, 3, 3), roughness: 0.13, envMapIntensity: 1.2, side: THREE.DoubleSide }),
    );
    top.rotation.x = -Math.PI / 2;
    top.position.y = 1.1;
    top.castShadow = true;
    top.receiveShadow = true;
    g.add(top);
    const edge = new THREE.Mesh(
      new THREE.CylinderGeometry(radius + 0.09, radius + 0.09, 0.055, 48, 1, true, -span / 2 - 0.02, span + 0.04),
      M.marble,
    );
    edge.position.y = 1.075;
    g.add(edge);
    for (const [y, h, m] of [[1.02, 0.035, brass()], [0.07, 0.14, blackMetal()]] as const) {
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(radius + 0.012, radius + 0.012, h, 48, 1, true, -span / 2, span), m,
      );
      band.position.y = y;
      g.add(band);
    }
    for (const a of [-span / 2, span / 2]) {
      const r = radius - 0.39;
      box(g, Math.sin(a) * r, 0.56, Math.cos(a) * r, 0.05, 1.04, 0.8, M.walnutDark, a);
    }
    // Brass medallion on the front
    const med = cyl(g, 0, 0.62, radius + 0.02, 0.21, 0.21, 0.03, brass(), 32);
    med.rotation.x = Math.PI / 2;
    plane(g, 0, 0.62, radius + 0.045, 0.38, 0.38,
      new THREE.MeshStandardMaterial({ map: logoTexture(), transparent: true, roughness: 0.35 }));
    return g;
  };

  const monitor = (x: number, y: number, z: number, ry: number, title: string, accent = "#2e7fa8") => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = ry;
    root.add(g);
    box(g, 0, 0.012, 0, 0.24, 0.024, 0.19, blackMetal());
    const neck = box(g, 0, 0.17, -0.045, 0.055, 0.32, 0.035, blackMetal());
    neck.rotation.x = 0.08;
    box(g, 0, 0.36, 0, 0.58, 0.35, 0.028, mat("#101319", 0.35, 0.4));
    const screen = plane(g, 0, 0.36, 0.017, 0.545, 0.32,
      new THREE.MeshBasicMaterial({ map: screenTexture(title, accent), toneMapped: false }));
    screen.receiveShadow = false;
    box(g, 0, 0.012, 0.27, 0.46, 0.018, 0.15, mat("#232833", 0.55));
    for (let r = 0; r < 4; r++) {
      box(g, 0, 0.024, 0.225 + r * 0.032, 0.42, 0.006, 0.02, mat("#39414f", 0.6), 0, false);
    }
    const mouse = new THREE.Mesh(new THREE.SphereGeometry(0.035, 14, 10), mat("#232833", 0.45));
    mouse.scale.set(0.85, 0.45, 1.35);
    mouse.position.set(0.34, 0.018, 0.27);
    g.add(mouse);
  };

  const wallScreen = (x: number, y: number, z: number, w: number, h: number, ry: number, title: string, accent = "#2e7fa8") => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = ry;
    root.add(g);
    box(g, 0, 0, -0.03, w + 0.09, h + 0.09, 0.06, mat("#101319", 0.35, 0.4), 0, false);
    const s = plane(g, 0, 0, 0.005, w, h,
      new THREE.MeshBasicMaterial({ map: screenTexture(title, accent), toneMapped: false }));
    s.receiveShadow = false;
    box(g, 0, -h / 2 - 0.07, 0.02, w * 0.4, 0.035, 0.05, blackMetal(), 0, false);
  };

  const framedArt = (x: number, y: number, z: number, ry: number, variant: number, w = 0.95, h = 1.2) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = ry;
    root.add(g);
    box(g, 0, 0, -0.025, w + 0.12, h + 0.12, 0.05, M.walnutDark, 0, false);
    box(g, 0, 0, -0.005, w + 0.05, h + 0.05, 0.02, brass(), 0, false);
    plane(g, 0, 0, 0.008, w, h, texMat(artTexture(variant), 0.92));
  };

  // Books are one InstancedMesh for the whole building.
  const bookTransforms: Array<{ m: THREE.Matrix4; c: THREE.Color }> = [];
  const bookColours = ["#5e2f2c", "#22344e", "#7a5c33", "#2c4438", "#3d334e", "#6b4a2a", "#26364a", "#54402e", "#71393a", "#1f4d5a", "#8a6d42", "#402e3e"];
  let bookSeed = 1237;
  const bookRnd = () => ((bookSeed = (bookSeed * 16807) % 2147483647) / 2147483647);
  const bookshelf = (cx: number, cz: number, w: number, ry = 0, h = 3.1) => {
    const g = new THREE.Group();
    g.position.set(cx, 0, cz);
    g.rotation.y = ry;
    root.add(g);
    box(g, 0, h / 2, -0.17, w, h, 0.06, M.walnutDark, 0, false);
    box(g, 0, h + 0.07, 0, w + 0.18, 0.14, 0.52, M.walnutDark);
    box(g, 0, h - 0.02, 0.02, w + 0.1, 0.05, 0.46, brass(), 0, false);
    box(g, 0, 0.09, 0, w + 0.1, 0.18, 0.48, M.walnutDark);
    const bays = Math.max(2, Math.round(w / 1.45));
    for (let i = 0; i <= bays; i++) {
      box(g, -w / 2 + (i * w) / bays, h / 2, 0, 0.055, h, 0.4, M.walnut);
    }
    const shelves = 6;
    const local = new THREE.Matrix4();
    const world = new THREE.Matrix4().makeRotationY(ry).setPosition(cx, 0, cz);
    for (let s = 0; s < shelves; s++) {
      const y = 0.22 + s * ((h - 0.34) / shelves);
      box(g, 0, y, 0, w, 0.045, 0.4, M.walnut);
      if (s === shelves - 1) continue;
      for (let b = 0; b < bays; b++) {
        let x = -w / 2 + (b * w) / bays + 0.07;
        const end = -w / 2 + ((b + 1) * w) / bays - 0.07;
        while (x < end - 0.04) {
          if (bookRnd() < 0.07) { x += 0.1 + bookRnd() * 0.16; continue; }
          const bw = 0.024 + bookRnd() * 0.03;
          const bh = 0.3 + bookRnd() * 0.1;
          const lean = bookRnd() < 0.05 ? 0.13 : 0;
          local.compose(
            new THREE.Vector3(x + bw / 2, y + 0.023 + bh / 2, 0.01 + (bookRnd() - 0.5) * 0.03),
            new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, lean)),
            new THREE.Vector3(bw, bh, 0.24 + bookRnd() * 0.05),
          );
          bookTransforms.push({
            m: new THREE.Matrix4().multiplyMatrices(world, local),
            c: new THREE.Color(bookColours[Math.floor(bookRnd() * bookColours.length)]),
          });
          x += bw + 0.003;
        }
      }
    }
    return g;
  };

  /** Executive desk: walnut, leather inset, brass inlay, drawers. */
  const executiveDesk = (cx: number, cz: number, w: number, d: number, ry = 0) => {
    const g = new THREE.Group();
    g.position.set(cx, 0, cz);
    g.rotation.y = ry;
    root.add(g);
    box(g, 0, 0.76, 0, w, 0.07, d, M.walnut);
    box(g, 0, 0.715, 0, w - 0.1, 0.03, d - 0.1, brass(), 0, false);
    const inset = box(g, 0, 0.8, 0, w * 0.62, 0.012, d * 0.66,
      pbr(sources.leather, sources.leatherNor, 2, 1, 0.6, { color: "#5a6a5e" }), 0, false);
    inset.receiveShadow = true;
    for (const sx of [-w / 2 + 0.42, w / 2 - 0.42]) {
      box(g, sx, 0.36, 0, 0.76, 0.7, d - 0.14, M.walnutDark);
      for (let i = 0; i < 3; i++) {
        box(g, sx, 0.6 - i * 0.21, d / 2 - 0.055, 0.62, 0.16, 0.025, M.walnut, 0, false);
        const pull = cyl(g, sx, 0.6 - i * 0.21, d / 2 - 0.02, 0.011, 0.011, 0.2, brass(), 8);
        pull.rotation.z = Math.PI / 2;
      }
      box(g, sx, 0.035, 0, 0.8, 0.07, d - 0.08, blackMetal(), 0, false);
    }
    box(g, 0, 0.42, -d / 2 + 0.12, w - 1.5, 0.56, 0.05, M.walnutDark, 0, false);
    return g;
  };

  const workTable = (cx: number, cz: number, w: number, d: number, ry = 0, dark = false) => {
    const g = new THREE.Group();
    g.position.set(cx, 0, cz);
    g.rotation.y = ry;
    root.add(g);
    box(g, 0, 0.75, 0, w, 0.06, d, dark ? mat("#222936", 0.4, 0.25) : M.walnut);
    box(g, 0, 0.705, 0, w - 0.16, 0.035, d - 0.16, dark ? blackMetal() : M.walnutDark, 0, false);
    for (const sx of [-w / 2 + 0.24, w / 2 - 0.24]) {
      for (const sz of [-d / 2 + 0.18, d / 2 - 0.18]) {
        if (dark) box(g, sx, 0.36, sz, 0.07, 0.72, 0.07, blackMetal());
        else {
          cyl(g, sx, 0.36, sz, 0.055, 0.075, 0.72, M.walnutDark, 14);
          cyl(g, sx, 0.68, sz, 0.085, 0.06, 0.09, M.walnutDark, 14);
          cyl(g, sx, 0.05, sz, 0.09, 0.1, 0.08, brass(), 14);
        }
      }
    }
    if (dark) box(g, 0, 0.68, 0, w - 0.5, 0.05, 0.3, blackMetal(), 0, false);
    return g;
  };

  const deskLamp = (x: number, y: number, z: number) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    root.add(g);
    cyl(g, 0, 0.015, 0, 0.11, 0.13, 0.03, brass(), 20);
    cyl(g, 0, 0.22, 0, 0.013, 0.013, 0.42, brass(), 10);
    const shade = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.16, 0.18, 22, 1, true),
      new THREE.MeshStandardMaterial({ color: "#24382e", emissive: "#ffca7a", emissiveIntensity: 0.35, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.3 }),
    );
    shade.position.y = 0.48;
    shade.castShadow = true;
    g.add(shade);
  };

  const paperStack = (x: number, y: number, z: number, ry = 0) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = ry;
    root.add(g);
    box(g, 0, 0.012, 0, 0.32, 0.024, 0.23, mat("#2c3e5e", 0.8), 0.04);
    box(g, 0.01, 0.032, 0, 0.3, 0.016, 0.215, mat("#f2eee4", 0.95), -0.07);
    box(g, -0.01, 0.046, 0.01, 0.29, 0.012, 0.21, mat("#faf7ee", 0.95), 0.12);
    const pen = cyl(g, 0.22, 0.02, 0.06, 0.007, 0.007, 0.17, brass(), 8);
    pen.rotation.z = Math.PI / 2;
    pen.rotation.y = 0.5;
  };

  /* ---------------------------------------------------------------- */
  /* The rooms                                                         */
  /* ---------------------------------------------------------------- */
  interface Placement { model: string; x: number; z: number; ry?: number; s?: number; y?: number }
  const placements: Placement[] = [];
  const place = (model: string, x: number, z: number, ry = 0, s = 1, y = 0) =>
    placements.push({ model, x, z, ry, s, y });

  // Reception feature wall: slatted walnut, navy field, brass medallion
  {
    box(root, 0, WALL_H / 2, 1.0, 8.2, WALL_H, 0.24, M.walnutDark, 0, false);
    const slats = plane(root, 0, WALL_H / 2, 1.13, 8.2, WALL_H,
      new THREE.MeshStandardMaterial({ map: scaled(slatTexture(), 5, 1.2), color: "#9c8a7a", roughness: 0.52 }));
    slats.receiveShadow = true;
    box(root, 0, 1.98, 1.16, 2.9, 3.3, 0.07, M.navyWall, 0, false);
    box(root, 0, 1.98, 1.2, 3.02, 0.045, 0.03, brass(), 0, false);
    box(root, 0, 3.66, 1.2, 3.02, 0.045, 0.03, brass(), 0, false);
    for (const sx of [-1.49, 1.49]) box(root, sx, 1.98, 1.2, 0.045, 3.36, 0.03, brass(), 0, false);
    const halo = new THREE.Mesh(
      new THREE.CircleGeometry(0.86, 40),
      new THREE.MeshBasicMaterial({ color: "#ffdfae", transparent: true, opacity: 0.16, toneMapped: false }),
    );
    halo.position.set(0, 2.52, 1.205);
    root.add(halo);
    const med = cyl(root, 0, 2.52, 1.22, 0.72, 0.72, 0.05, brass(), 48);
    med.rotation.x = Math.PI / 2;
    plane(root, 0, 2.52, 1.255, 1.38, 1.38,
      new THREE.MeshStandardMaterial({ map: logoTexture(), transparent: true, roughness: 0.32, metalness: 0.25 }));
    plane(root, 0, 1.42, 1.21, 2.3, 0.34,
      texMat(plaqueTexture("أهلًا بكم في مقر الأكاديمية"), 0.4));
    for (const sx of [-4.28, 4.28]) {
      box(root, sx, WALL_H / 2, 1.08, 0.34, WALL_H, 0.4, M.stone, 0, false);
      sconce(root, sx * 0.86, 2.3, 1.16);
    }
    // Beam and arches of the colonnade the visitor walks through
    box(root, 0, 3.42, 1.2, 40, 0.34, 0.42, M.stone, 0, false);
    box(root, 0, 3.22, 1.2, 40, 0.07, 0.5, M.trim, 0, false);
    box(root, 0, 3.64, 1.2, 40, 0.1, 0.52, M.trim, 0, false);
    for (const [cx, r] of [[-12, 3.6], [-6.1, 1.55], [6.1, 1.55], [12, 3.6], [-18, 1.7], [18, 1.7]] as const) {
      const arch = new THREE.Mesh(new THREE.TorusGeometry(r, 0.09, 8, 36, Math.PI), M.trim);
      arch.position.set(cx, 3.24 - r * 0.32, 1.2);
      arch.scale.y = 0.32;
      root.add(arch);
    }
  }
  column(-8, 1.2); column(8, 1.2); column(-16, 1.2); column(16, 1.2);

  curvedCounter(0, 1.9, 3.4, 1.78);
  monitor(-1.15, 1.11, 4.55, Math.PI + 0.22, "الاستقبال");
  monitor(1.25, 1.11, 4.5, Math.PI - 0.18, "المواعيد");
  deskLamp(-2.35, 1.11, 3.95);
  paperStack(0.2, 1.11, 4.75, 0.2);
  place("plant", -4.9, 2.6, 0.4, 1.25);
  place("plant", 4.9, 2.6, 2.2, 1.25);
  place("chandelier", 0, 7.4, 0, 1.28, WALL_H - 0.05);
  place("chandelier", -12.5, 7.0, 0.6, 1.0, WALL_H - 0.05);
  place("chandelier", 12.5, 7.0, 1.2, 1.0, WALL_H - 0.05);

  // Lobby salons: real sofas and armchairs around stone-topped tables
  const salon = (cx: number, flip: number) => {
    place("sofa", cx, 9.35, Math.PI, 1.12);
    place("coffee-table", cx, 7.5, 0, 1.25);
    place("lounge", cx - 2.5 * flip, 6.2, 2.5 * flip, 0.96);
    place("lounge", cx + 2.5 * flip, 6.2, -2.5 * flip, 0.96);
    place("plant", cx + 3.6 * flip, 10.4, flip, 1.15);
    deskLamp(cx - 2.3, 0.62, 9.5);
    cyl(root, cx - 2.3, 0.3, 9.5, 0.3, 0.34, 0.06, M.marble, 28);
    cyl(root, cx - 2.3, 0.28, 9.5, 0.035, 0.05, 0.56, brass(), 12);
    paperStack(cx + 0.3, 0.5, 7.5, 0.4);
  };
  salon(12.5, 1);
  salon(-11.6, -1);
  framedArt(19.9, 2.05, 6.5, -Math.PI / 2, 0);
  framedArt(-19.9, 2.05, 13 - 3.4, Math.PI / 2, 1);
  framedArt(19.9, 2.05, 13 - 2.2, -Math.PI / 2, 2, 0.8, 1.02);

  // Grand staircase along the west wall: stone treads, walnut handrail
  {
    const steps = 16;
    for (let i = 0; i < steps; i++) {
      const z = 10.9 - i * 0.5;
      const h = 0.19 * (i + 1);
      box(root, -18.15, h / 2, z, 3.3, h, 0.54, M.marble);
      box(root, -18.15, h + 0.012, z, 1.7, 0.024, 0.5,
        pbr(sources.carpet, null, 1.5, 0.4, 0.98), 0, false);
      box(root, -18.15, h - 0.02, z + 0.27, 3.3, 0.035, 0.03, brass(), 0, false);
      cyl(root, -16.62, h + 0.44, z, 0.016, 0.022, 0.88, brass(), 8);
      cyl(root, -16.62, h + 0.44, z - 0.25, 0.016, 0.022, 0.88, brass(), 8);
    }
    const rail = cyl(root, -16.62, 2.62, 7.15, 0.05, 0.05, 8.9, M.walnutDark, 14);
    rail.rotation.x = Math.PI / 2 - Math.atan2(0.19 * 15, 7.5);
    box(root, -18.15, 1.52, 2.35, 3.3, 3.04, 1.5, M.stone);
    box(root, -18.15, 3.08, 2.35, 3.44, 0.09, 1.64, M.marble);
    for (let i = 0; i < 7; i++) cyl(root, -16.62, 3.55, 1.75 + i * 0.2, 0.016, 0.022, 0.85, brass(), 8);
    const landingRail = cyl(root, -16.62, 3.98, 2.35, 0.05, 0.05, 1.5, M.walnutDark, 12);
    landingRail.rotation.x = Math.PI / 2;
    for (const [x, z, h] of [[-16.6, 11.25, 1.12], [-16.6, 3.05, 4.0]] as const) {
      box(root, x, h / 2, z, 0.17, h, 0.17, M.walnutDark);
      const finial = new THREE.Mesh(new THREE.SphereGeometry(0.11, 18, 14), brass());
      finial.position.set(x, h + 0.1, z);
      finial.castShadow = true;
      root.add(finial);
    }
    framedArt(-19.92, 2.6, 6.4, Math.PI / 2, 2, 1.25, 1.55);
    sconce(root, -19.9, 2.5, 3.6, Math.PI / 2);
    sconce(root, -19.9, 2.5, 9.4, Math.PI / 2);
  }

  /* Admissions */
  {
    box(root, 15, WALL_H / 2, -12.94, 9.8, WALL_H, 0.1, M.navyWall, 0, false);
    plane(root, 15, WALL_H / 2, -12.88, 9.8, WALL_H,
      new THREE.MeshStandardMaterial({ map: scaled(slatTexture(), 6, 1.2), roughness: 0.55, transparent: true, opacity: 0.55 }));
    box(root, 15, 2.1, -12.84, 3.4, 3.2, 0.06, M.navyWall, 0, false);
    for (const sx of [-1.74, 1.74]) box(root, 15 + sx, 2.1, -12.8, 0.04, 3.24, 0.03, brass(), 0, false);
    const med = cyl(root, 15, 2.62, -12.79, 0.58, 0.58, 0.045, brass(), 44);
    med.rotation.x = Math.PI / 2;
    plane(root, 15, 2.62, -12.76, 1.11, 1.11,
      new THREE.MeshStandardMaterial({ map: logoTexture(), transparent: true, roughness: 0.32, metalness: 0.25 }));
    plane(root, 15, 1.66, -12.8, 1.9, 0.3, texMat(plaqueTexture("القبول والتسجيل"), 0.4));
    curvedCounter(15, -12.75, 3.15, 1.72);
    monitor(14.25, 1.11, -10.1, Math.PI + 0.28, "القبول");
    monitor(15.75, 1.11, -10.1, Math.PI - 0.28, "الدفع والمنح", "#b08d4f");
    paperStack(15, 1.11, -9.85, -0.15);
    place("armchair", 11.9, -8.7, 2.6);
    place("armchair", 18.1, -8.7, -2.6);
    place("sofa", 18.55, -4.7, -Math.PI / 2, 1.02);
    place("coffee-table", 17.2, -4.7, Math.PI / 2, 1.1);
    place("lounge", 11.6, -4.4, 1.15, 0.96);
    place("plant", 10.9, -12.2, 1.1, 1.2);
    place("plant", 19.1, -12.2, 2.6, 1.2);
    place("pendant", 13.2, -9.4, 0, 1.15, WALL_H - 1.35);
    place("pendant", 16.8, -9.4, 0, 1.15, WALL_H - 1.35);
    wallScreen(10.28, 2.1, -7.6, 3.3, 1.85, Math.PI / 2, "البرامج المتاحة");
    framedArt(10.24, 2.0, -3.4, Math.PI / 2, 1, 0.85, 1.08);
  }

  /* Supervisors: the library */
  {
    bookshelf(5, -12.62, 9.2);
    bookshelf(0.42, -9.6, 5.4, Math.PI / 2);
    workTable(5, -8.2, 5.3, 2.0);
    const runner = box(root, 5, 0.79, -8.2, 4.6, 0.012, 0.62, M.velvet, 0, false);
    runner.receiveShadow = true;
    for (let i = 0; i < 4; i++) {
      const x = 3.05 + i * 1.3;
      place("chair", x, -9.75, 0.05 * (i % 2 ? 1 : -1));
      place("chair", x, -6.65, Math.PI + 0.05 * (i % 2 ? -1 : 1));
      paperStack(x, 0.79, -8.2 + (i % 2 ? 0.62 : -0.62), i * 0.35);
    }
    place("chair", 1.95, -8.2, Math.PI / 2);
    place("chair", 8.05, -8.2, -Math.PI / 2);
    deskLamp(3.4, 0.79, -8.2);
    deskLamp(6.6, 0.79, -8.2);
    place("chandelier", 5, -8.2, 0.4, 1.18, WALL_H - 0.1);
    wallScreen(9.74, 2.15, -7.6, 3.1, 1.75, -Math.PI / 2, "خطة الفصل", "#2c6e63");
    place("lounge", 8.9, -3.6, -2.4, 0.96);
    place("plant", 1.0, -3.1, 0.7, 1.15);
    framedArt(9.78, 2.0, -11.6, -Math.PI / 2, 0, 0.85, 1.08);
  }

  /* Administration */
  {
    box(root, -5, WALL_H / 2, -12.96, 9.8, WALL_H, 0.08,
      new THREE.MeshStandardMaterial({ map: scaled(slatTexture(), 6, 1.2), roughness: 0.55 }), 0, false);
    bookshelf(-7.6, -12.6, 4.4);
    bookshelf(-2.4, -12.6, 4.4);
    executiveDesk(-5, -10.1, 3.5, 1.55);
    monitor(-6.15, 0.8, -10.35, Math.PI + 0.35, "الإدارة", "#b08d4f");
    deskLamp(-3.55, 0.8, -10.55);
    paperStack(-4.7, 0.81, -10.0, 0.1);
    place("armchair", -6.3, -8.35, Math.PI + 0.18);
    place("armchair", -3.7, -8.35, Math.PI - 0.18);
    place("sofa", -8.75, -4.7, Math.PI / 2, 1.02);
    place("coffee-table", -7.4, -4.7, Math.PI / 2, 1.1);
    place("lounge", -1.6, -4.2, -1.0, 0.96);
    place("chandelier", -5, -8.6, 0.9, 1.18, WALL_H - 0.1);
    place("plant", -0.9, -12.2, 1.8, 1.25);
    framedArt(-0.24, 2.1, -8.6, -Math.PI / 2, 2, 1.1, 1.38);
    framedArt(-9.78, 2.1, -8.6, Math.PI / 2, 1, 1.1, 1.38);
    plane(root, -5, 3.42, -12.86, 1.5, 0.27, texMat(plaqueTexture("الإدارة"), 0.4));
  }

  /* Support: a quiet operations room, not a neon cave */
  {
    box(root, -15, WALL_H / 2, -12.94, 9.8, WALL_H, 0.1, M.navyWall, 0, false);
    for (let i = 0; i < 3; i++) {
      wallScreen(-17.9 + i * 2.9, 2.25, -12.82, 2.55, 1.5, 0,
        ["حالة المنصة", "طلبات الدعم", "التنبيهات"][i], "#35a3b8");
    }
    workTable(-16.4, -8.2, 4.8, 1.35, 0, true);
    workTable(-12.1, -10.6, 3.6, 1.3, Math.PI / 2, true);
    for (let i = 0; i < 3; i++) {
      monitor(-18.1 + i * 1.7, 0.79, -8.45, 0.06 * (i - 1), ["الدعم", "الحسابات", "الأعطال"][i], "#35a3b8");
      place("armchair", -18.1 + i * 1.7, -7.35, Math.PI + 0.1 * (i - 1), 0.94);
    }
    monitor(-12.35, 0.79, -11.6, -Math.PI / 2, "الشبكة", "#35a3b8");
    monitor(-12.35, 0.79, -9.7, -Math.PI / 2, "النسخ الاحتياطي", "#35a3b8");
    place("armchair", -13.3, -10.6, Math.PI / 2, 0.94);
    place("lounge", -18.6, -4.6, 1.2, 0.96);
    place("lounge", -11.4, -4.6, -1.2, 0.96);
    place("pendant", -17.6, -8.2, 0, 1.1, WALL_H - 1.3);
    place("pendant", -15, -8.2, 0, 1.1, WALL_H - 1.3);
    place("pendant", -12.4, -8.2, 0, 1.1, WALL_H - 1.3);
    place("plant", -19.1, -3.2, 0.3, 1.15);
    place("plant", -10.9, -3.2, 2.0, 1.15);
    framedArt(-10.24, 2.0, -5.6, Math.PI / 2, 0, 0.85, 1.08);
  }

  // Corridor dressing between the doors
  for (const [x, v] of [[-10, 0], [0, 1], [10, 2]] as const) {
    framedArt(x, 2.0, -1.78, 0, v, 1.0, 1.26);
    sconce(root, x - 0.95, 2.3, -1.8);
    sconce(root, x + 0.95, 2.3, -1.8);
  }
  place("plant", -19.1, 0.2, 1.4, 1.2);
  place("plant", 19.1, 0.2, 2.8, 1.2);


  /* Dressing: floor lamps, consoles, vases and seating in every room,
     so no office is a desk alone in an empty field of carpet. */
  const floorLamp = (x: number, z: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    root.add(g);
    cyl(g, 0, 0.02, 0, 0.17, 0.2, 0.04, brass(), 22);
    cyl(g, 0, 0.8, 0, 0.016, 0.016, 1.56, brass(), 10);
    const shade = new THREE.Mesh(
      new THREE.CylinderGeometry(0.19, 0.26, 0.3, 24, 1, true),
      new THREE.MeshStandardMaterial({ color: "#f0dfbc", emissive: "#ffca7a", emissiveIntensity: 0.75, side: THREE.DoubleSide, roughness: 0.9 }),
    );
    shade.position.y = 1.68;
    shade.castShadow = true;
    g.add(shade);
  };
  const vase = (x: number, y: number, z: number, s = 1) => {
    const pts: THREE.Vector2[] = [];
    for (const [r, h] of [[0.001, 0], [0.09, 0.01], [0.13, 0.12], [0.11, 0.26], [0.055, 0.38], [0.07, 0.46]] as const) {
      pts.push(new THREE.Vector2(r * s, h * s));
    }
    const m = new THREE.Mesh(new THREE.LatheGeometry(pts, 24),
      new THREE.MeshStandardMaterial({ color: "#2c4a63", roughness: 0.18, metalness: 0.1, envMapIntensity: 1.2 }));
    m.position.set(x, y, z);
    m.castShadow = true;
    root.add(m);
    for (let i = 0; i < 7; i++) {
      const stem = cyl(root, x + Math.sin(i * 2.4) * 0.07 * s, y + 0.62 * s, z + Math.cos(i * 2.4) * 0.07 * s,
        0.006, 0.008, 0.42 * s, mat("#3d5a40", 0.9), 6);
      stem.rotation.set(Math.cos(i * 2.4) * 0.35, 0, Math.sin(i * 2.4) * 0.35);
      const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.055 * s, 12, 10),
        mat(i % 3 ? "#e8dcc4" : "#b97a7a", 0.9));
      bloom.position.set(x + Math.sin(i * 2.4) * 0.16 * s, y + 0.84 * s, z + Math.cos(i * 2.4) * 0.16 * s);
      bloom.scale.y = 0.82;
      root.add(bloom);
    }
  };
  const consoleTable = (x: number, z: number, ry: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = ry;
    root.add(g);
    box(g, 0, 0.86, 0, 1.7, 0.05, 0.42, M.marble);
    box(g, 0, 0.8, 0, 1.6, 0.08, 0.36, M.walnutDark, 0, false);
    for (const sx of [-0.76, 0.76]) {
      cyl(g, sx, 0.4, 0.13, 0.028, 0.04, 0.8, brass(), 12);
      cyl(g, sx, 0.4, -0.13, 0.028, 0.04, 0.8, brass(), 12);
    }
    box(g, 0, 0.16, 0, 1.5, 0.035, 0.34, M.walnut, 0, false);
  };
  // Lobby: seating and light at the edges of the first frame
  floorLamp(-5.2, 10.6); floorLamp(5.2, 10.6);
  place("armchair", -4.4, 11.2, 2.7, 0.96);
  place("armchair", 4.4, 11.2, -2.7, 0.96);
  consoleTable(0, 12.55, 0); vase(-0.5, 0.89, 12.55); vase(0.55, 0.89, 12.55, 0.8);
  vase(12.5, 0.5, 7.5, 0.85); vase(-11.6, 0.5, 7.5, 0.85);
  // Admissions: a waiting salon either side of the counter
  place("lounge", 12.0, -6.0, 1.9, 0.96);
  place("lounge", 18.0, -6.0, -1.9, 0.96);
  place("coffee-table", 12.0, -7.3, 0.3, 0.95);
  place("coffee-table", 18.0, -7.3, -0.3, 0.95);
  vase(12.0, 0.38, -7.3, 0.8); paperStack(18.0, 0.38, -7.3, 0.3);
  floorLamp(10.8, -8.6); floorLamp(19.2, -8.6);
  framedArt(12.2, 2.15, -12.8, 0, 0, 0.9, 1.14);
  framedArt(17.8, 2.15, -12.8, 0, 2, 0.9, 1.14);
  sconce(root, 10.9, 2.3, -12.82); sconce(root, 19.1, 2.3, -12.82);
  consoleTable(18.6, -2.7, 0); vase(18.2, 0.89, -2.7, 0.9); paperStack(19.0, 0.89, -2.7, -0.2);
  // Supervisors: reading chairs and light by the library
  place("lounge", 1.7, -4.3, 2.2, 0.96);
  floorLamp(0.9, -5.6); floorLamp(9.1, -11.9);
  consoleTable(9.55, -4.6, -Math.PI / 2); vase(9.55, 0.89, -4.6, 0.9);
  vase(5, 0.79, -8.2, 0.8);
  // Administration: salon, consoles and art in frame
  place("lounge", -8.3, -7.2, 1.2, 0.96);
  place("lounge", -1.7, -7.2, -1.2, 0.96);
  floorLamp(-9.2, -11.8); floorLamp(-0.8, -6.2);
  consoleTable(-9.55, -10.4, Math.PI / 2); vase(-9.55, 0.89, -10.4);
  consoleTable(-1.6, -2.7, 0); vase(-2.0, 0.89, -2.7, 0.9); paperStack(-1.2, 0.89, -2.7, 0.2);
  vase(-7.4, 0.44, -4.7, 0.8);
  // Support: seating, plants and warm light against the screens
  place("sofa", -18.4, -5.2, Math.PI / 2, 0.92);
  place("coffee-table", -17.1, -5.2, Math.PI / 2, 0.95);
  floorLamp(-19.2, -7.4); floorLamp(-10.8, -7.6);
  
  framedArt(-10.24, 2.0, -9.2, Math.PI / 2, 2, 0.85, 1.08);
  place("plant", -11.0, -12.1, 0.9, 1.1);
  vase(-17.1, 0.38, -5.2, 0.75);

  // One instanced draw for every book in the building
  {
    const books = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ roughness: 0.82 }),
      bookTransforms.length,
    );
    bookTransforms.forEach((b, i) => {
      books.setMatrixAt(i, b.m);
      books.setColorAt(i, b.c);
    });
    books.castShadow = false;
    books.receiveShadow = true;
    root.add(books);
  }

  /* ---------------------------------------------------------------- */
  /* People and hero furniture: rigged GLBs, cloned, with fallbacks    */
  /* ---------------------------------------------------------------- */
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const mixers: THREE.AnimationMixer[] = [];
  let disposed = false;

  const makeFigure = (fallback: THREE.Group): Figure => {
    const group = new THREE.Group();
    group.add(fallback);
    return { group, mixer: null, actions: new Map(), current: "" };
  };
  const staffFigures = CAMPUS_STAFF.map((person) => {
    const figure = makeFigure(fallbackPerson(person.female, person.suit, person.skin));
    figure.group.position.set(person.position.x, 0, person.position.z);
    figure.group.rotation.y = person.facing;
    root.add(figure.group);
    // A brass floor inlay, not a game ring, marks a staffed desk.
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.56, 0.6, 44),
      new THREE.MeshStandardMaterial({ color: BRASS, roughness: 0.3, metalness: 0.8 }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(person.position.x, 0.038, person.position.z);
    ring.receiveShadow = true;
    root.add(ring);
    return { person, figure };
  });
  const player = makeFigure(fallbackPerson(false, "#31597e", "#c68863"));
  player.group.rotation.y = Math.PI;
  root.add(player.group);

  type Gltf = Awaited<ReturnType<GLTFLoader["loadAsync"]>>;
  const cache = new Map<string, Promise<Gltf | null>>();
  const loadModel = (name: string): Promise<Gltf | null> => {
    let p = cache.get(name);
    if (!p) {
      p = loader.loadAsync(`${base}/models/${name}.glb`).catch(() => null);
      cache.set(name, p);
    }
    return p;
  };
  const dress = (obj: THREE.Object3D, shadow = true) => {
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = shadow;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
      }
    });
  };

  /** Swap a procedural fallback for the rigged character when it arrives. */
  const attachCharacter = async (
    figure: Figure, model: string, opts: { scale?: number; tint?: string; hair?: string } = {},
  ) => {
    const gltf = await loadModel(model);
    if (!gltf || disposed) return;
    const obj = cloneSkinned(gltf.scene);
    obj.scale.setScalar(opts.scale ?? 1);
    dress(obj);
    if (opts.tint || opts.hair) {
      obj.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const wasArray = Array.isArray(mesh.material);
        const materials = wasArray ? (mesh.material as THREE.Material[]) : [mesh.material as THREE.Material];
        const tinted = materials.map((m) => {
          const c = (m as THREE.MeshStandardMaterial).clone();
          if (opts.tint && /suit|jacket|trousers|outfit/i.test(c.name)) c.color = new THREE.Color(opts.tint);
          if (opts.hair && /^hair$/i.test(c.name)) c.color = new THREE.Color(opts.hair);
          return c;
        });
        mesh.material = wasArray ? tinted : tinted[0];
      });
    }
    figure.group.clear();
    figure.group.add(obj);
    const mixer = new THREE.AnimationMixer(obj);
    figure.mixer = mixer;
    mixers.push(mixer);
    for (const clip of gltf.animations) {
      const action = mixer.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      figure.actions.set(clip.name, action);
    }
    figure.current = "";
    playClip(figure, "Idle", 0);
    mixer.update(Math.random() * 2);
  };

  // Four committed characters, cloned with different suits and stature:
  // the visitor first, then staff, then furniture — the room is walkable
  // from the first frame and fills in around the visitor.
  const characterPlan: Record<string, { model: string; scale: number; tint?: string; hair?: string }> = {
    reception: { model: "man-suit", scale: 0.97 },
    "admissions-officer": { model: "man-suit", scale: 1.0, tint: "#b9c4de", hair: "#2a1c12" },
    "finance-scholarships": { model: "woman-suit", scale: 1.0 },
    "academic-supervisor": { model: "man-elder", scale: 1.04 },
    "exams-appeals": { model: "woman-suit", scale: 1.05, tint: "#c2d4d2", hair: "#1c1410" },
    administration: { model: "man-suit", scale: 1.02, tint: "#d8c9b8", hair: "#3a3a3a" },
    support: { model: "man-suit", scale: 0.98, tint: "#aebfd4", hair: "#14100c" },
  };
  const whenReady = (async () => {
    await attachCharacter(player, "man-casual", { scale: 1.0 });
    for (const { person, figure } of staffFigures) {
      const plan = characterPlan[person.id];
      if (plan) await attachCharacter(figure, plan.model, plan);
      if (disposed) return;
    }
    const byModel = new Map<string, Placement[]>();
    for (const p of placements) byModel.set(p.model, [...(byModel.get(p.model) ?? []), p]);
    for (const [model, list] of byModel) {
      const gltf = await loadModel(model);
      if (!gltf || disposed) continue;
      for (const p of list) {
        const obj = gltf.scene.clone(true);
        obj.position.set(p.x, p.y ?? 0, p.z);
        obj.rotation.y = p.ry ?? 0;
        obj.scale.setScalar(p.s ?? 1);
        dress(obj, model !== "chandelier" && model !== "pendant");
        (model === "chandelier" || model === "pendant" ? ceilingGroup : root).add(obj);
      }
    }
  })();

  /* Walls between the camera and the visitor fade, so a doorway or the
     glass facade never swallows the view at eye level. */
  const fadeGroups = [partitionGroup, facadeGroup].map((group) => {
    const materials: THREE.Material[] = [];
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.material) return;
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const clones = list.map((m) => {
        const clone = m.clone();
        clone.transparent = true;
        clone.userData.baseOpacity = clone.opacity;
        materials.push(clone);
        return clone;
      });
      mesh.material = Array.isArray(mesh.material) ? clones : clones[0];
    });
    return { group, materials, opacity: 1 };
  });
  const applyFade = (index: number, target: number, dt: number) => {
    const g = fadeGroups[index];
    g.opacity += (target - g.opacity) * Math.min(1, dt * 9);
    const solid = g.opacity > 0.985;
    g.group.visible = g.opacity > 0.22;
    g.materials.forEach((m) => {
      m.opacity = (m.userData.baseOpacity as number) * g.opacity;
      m.depthWrite = g.opacity > 0.6;
      m.transparent = !solid || (m.userData.baseOpacity as number) < 1;
    });
  };

  /* ---------------------------------------------------------------- */
  /* Movement and the eye-level camera                                 */
  /* ---------------------------------------------------------------- */
  let pos: Vec2 = { ...(options.startAt ?? PLAYER_SPAWN) };
  let yaw = options.startYaw ?? 0;
  let pitch = options.startPitch ?? 0.17;
  let distance = options.startDistance ?? 4.9;
  let overview = false;
  let paused = false;
  let joystick = { x: 0, y: 0 };
  const keys = new Set<string>();
  let lastNear: string | null = null;
  let lastRoom: CampusRoomId | "corridor" = roomAt(pos);
  player.group.position.set(pos.x, 0, pos.z);
  player.group.rotation.y = Math.PI + yaw;

  const onKeyDown = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k)) e.preventDefault();
    keys.add(k);
  };
  const onKeyUp = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase());
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);

  let dragging: { id: number; x: number; y: number } | null = null;
  const onPointerDown = (e: PointerEvent) => {
    dragging = { id: e.pointerId, x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging || dragging.id !== e.pointerId) return;
    yaw -= (e.clientX - dragging.x) * 0.006;
    // Eye level is the point: the camera may rise a little, never to the
    // dollhouse view that made the first preview read as a model.
    pitch = Math.min(0.52, Math.max(-0.06, pitch + (e.clientY - dragging.y) * 0.0035));
    dragging = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const onPointerUp = () => { dragging = null; };
  const onWheel = (e: WheelEvent) => {
    distance = Math.min(8, Math.max(3.2, distance + e.deltaY * 0.008));
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: true });

  const resize = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = camera.aspect < 0.7 ? 74 : camera.aspect < 1.1 ? 64 : 55;
    camera.updateProjectionMatrix();
  };
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  const clock = new THREE.Clock();
  const cameraTarget = new THREE.Vector3(pos.x, 1.5, pos.z - 1);
  camera.position.set(
    pos.x - Math.sin(yaw) * distance, 1.7 + Math.sin(pitch) * distance,
    pos.z + Math.cos(yaw) * distance,
  );
  let raf = 0;
  let idleAfter = 0;

  const animate = () => {
    if (disposed) return;
    raf = requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.12);
    const t = clock.elapsedTime;

    let inputX = joystick.x;
    let inputY = joystick.y;
    if (keys.has("w") || keys.has("arrowup")) inputY -= 1;
    if (keys.has("s") || keys.has("arrowdown")) inputY += 1;
    if (keys.has("a") || keys.has("arrowleft")) inputX -= 1;
    if (keys.has("d") || keys.has("arrowright")) inputX += 1;
    if (keys.has("q")) yaw += dt * 1.5;
    if (keys.has("e")) yaw -= dt * 1.5;

    const moving = !paused && !overview && Math.hypot(inputX, inputY) > 0.08;
    let moved = 0;
    if (moving) {
      const forward = { x: Math.sin(yaw), z: -Math.cos(yaw) };
      const right = { x: Math.cos(yaw), z: Math.sin(yaw) };
      // 0.78 of the data-layer speed: a brisk walk the clip can keep up with.
      const world = {
        x: (right.x * inputX - forward.x * inputY) * 0.78,
        z: (right.z * inputX - forward.z * inputY) * 0.78,
      };
      const before = pos;
      const substeps = Math.max(1, Math.ceil(dt / 0.016));
      for (let i = 0; i < substeps; i++) pos = stepPosition(pos, world, dt / substeps);
      moved = Math.hypot(pos.x - before.x, pos.z - before.z);
      if (moved > 0.0005) {
        const targetAngle = Math.atan2(world.x, world.z);
        let diff = targetAngle - player.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        player.group.rotation.y += diff * Math.min(1, dt * 11);
        idleAfter = t + 0.12;
      }
    }
    player.group.position.set(pos.x, 0, pos.z);
    const walk = player.actions.get("Walk");
    if (walk) walk.timeScale = 1.85;
    playClip(player, t < idleAfter ? "Walk" : "Idle");

    staffFigures.forEach(({ person, figure }) => {
      const d = Math.hypot(pos.x - person.position.x, pos.z - person.position.z);
      playClip(figure, d < 3.4 ? "Talk with gestures" : "Idle", 0.45);
      if (d < 5) {
        const target = Math.atan2(pos.x - person.position.x, pos.z - person.position.z);
        let diff = target - figure.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        figure.group.rotation.y += diff * Math.min(1, dt * 3.2);
      }
    });
    mixers.forEach((m) => m.update(dt));

    const near = nearestStaff(pos)?.id ?? null;
    if (near !== lastNear) { lastNear = near; callbacks.onNear(near); }
    const room = roomAt(pos);
    if (room !== lastRoom) { lastRoom = room; callbacks.onRoom(room); }

    ceilingGroup.visible = !overview;
    const overviewScale = camera.aspect >= 1.2 ? 1 : camera.aspect >= 0.8 ? 1.35 : 1.9;
    const shoulder = 0.85;
    const eye = new THREE.Vector3(
      pos.x - Math.sin(yaw) * Math.cos(pitch) * distance + Math.cos(yaw) * shoulder,
      Math.min(WALL_H - 0.35, 1.62 + Math.sin(pitch) * distance),
      pos.z + Math.cos(yaw) * Math.cos(pitch) * distance + Math.sin(yaw) * shoulder,
    );
    // The camera stays inside the building, pulling in at the walls
    // instead of stepping out through the glass.
    eye.x = Math.min(19.4, Math.max(-19.4, eye.x));
    eye.z = Math.min(12.45, Math.max(-12.45, eye.z));
    const desired = overview
      ? new THREE.Vector3(0, 36 * overviewScale, 28 * overviewScale)
      : eye;
    camera.position.lerp(desired, 1 - Math.exp(-dt * (overview ? 2.6 : 9)));
    // Look past the visitor's shoulder, so the room has depth in frame.
    const look = overview
      ? new THREE.Vector3(0, 0, -1)
      : new THREE.Vector3(
          pos.x + Math.sin(yaw) * 1.9 + Math.cos(yaw) * 0.25, 1.42, pos.z - Math.cos(yaw) * 1.9 + Math.sin(yaw) * 0.25,
        );
    cameraTarget.lerp(look, 1 - Math.exp(-dt * 9));
    camera.lookAt(cameraTarget);
    const partitionBetween =
      (camera.position.z > -2 && pos.z < -2.3) || (camera.position.z < -2 && pos.z > -1.7);
    applyFade(0, overview || !partitionBetween ? 1 : 0.08, dt);
    applyFade(1, overview || camera.position.z < 12.6 ? 1 : 0.05, dt);
    renderer.render(scene, camera);
  };
  animate();

  return {
    setJoystick(x, y) { joystick = { x, y }; },
    setPaused(p) { paused = p; keys.clear(); joystick = { x: 0, y: 0 }; },
    setOverview(o) { overview = o; },
    setNight(night) {
      scene.background = new THREE.Color(night ? "#101a2c" : "#aebfd0");
      scene.environmentIntensity = night ? 0.16 : 0.38;
      hemi.intensity = night ? 0.18 : 0.38;
      sun.intensity = night ? 0.35 : 2.15;
      sun.color = new THREE.Color(night ? "#8fb4e0" : "#ffedd0");
      warmLights.forEach((p) => { p.intensity *= night ? 1.7 : 1 / 1.7; });
      gardenMats.forEach((m) => { m.map = night ? gardenNight : gardenDay; m.needsUpdate = true; });
      renderer.toneMappingExposure = night ? 1.18 : 1.12;
    },
    teleport(room) {
      const target = CAMPUS_ROOMS.find((r) => r.id === room);
      if (!target) return;
      pos = { ...target.arrival };
      yaw = 0;
      pitch = 0.17;
      overview = false;
      player.group.rotation.y = Math.PI;
      camera.position.set(pos.x, 2.35, pos.z + distance);
      cameraTarget.set(pos.x, 1.52, pos.z - 1.6);
    },
    whenReady,
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose?.();
        const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        materials.forEach((m) => {
          Object.values(m).forEach((v) => { if (v instanceof THREE.Texture) v.dispose(); });
          m.dispose();
        });
      });
      materialCache.clear();
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
