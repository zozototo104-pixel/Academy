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
 * staff file fails to load, the office itself remains usable without a stand-in.
 * A missing visitor model switches to an eye-level view, not a placeholder.
 */
import * as THREE from "three";
import { createGuidedLift } from "./guided-lift";
import { campusMotionKey, hasNativeKeyChord } from "./campus-controls";
import { loadCampusCharacterAsset } from "./campus-visitor-asset";
import { CAMPUS_RECEPTIONIST_MODEL, CAMPUS_STAFF_MODEL, CAMPUS_VISITOR_MODEL, characterLook, defaultStaffModel, showNeutralAdvisor } from "./campus-avatars";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  directory, faculty, facultyNear, upperWalls, upperSolid, upperDesks, deskStop, CAMERA_COLLIDERS, CAMPUS_COLLIDERS,
  halls, hallAt, hallWalls, hallSolid, liftLandings, liftStop, libraryArrival, insideLibrary,
  DIRECTOR_OFFICE_WORLD, directorDoorArrival, directorInteriorArrival, insideDirectorOffice, atDirectorDoor,
  CAMPUS_ROOMS, campusRoute, stairLanding, atStairs,

  DOOR_CENTRES,
  PLAYER_SPAWN,
  WALL_COLLIDERS,
  bestCamera,
  isCloseCamera,
  nearestStaff,
  recordAssetFailure,
  resolveCamera,
  visibleZones,
  type CampusZone,
  roomAt,
  stepPosition,
  type CampusRoomId,
  type Vec2,
} from "./campus-data";

export interface CampusSceneApi {
  setJoystick(x: number, y: number): void;
  setPaused(paused: boolean, staffId?: string): void;
  location(): Vec2 & {yaw:number; floor:number};
  followGuidePoint(point: Vec2, heading: number): void;
  guideMeetingLift(signal?: AbortSignal, from?: number, to?: number): Promise<boolean>;
  uniforms(colors:Record<string,string>):void;
  wing(id?:string): void;
  library(): void;
  directorOffice(stage?: "door" | "inside"): void;
  lift(up: boolean): void;
  stairs(up: boolean): void;
  guide(id: string | null): void;
  setOfficeLabels?(labels:Record<string,string>):void;
  setAdvisor(name: string | null): void;
  setTasks(ids: string[]): void;
  visit(id: string): void;
  setOverview(overview: boolean): void;
  setNight(night: boolean): void;
  teleport(room: CampusRoomId): void;
  setMeetingSeat(index: number | null): void;
  meetingScreen(): { left: number; top: number; width: number; height: number } | null;
  /** Resolves after every texture and model is in and the first
   * real frame has been rendered. The page keeps its loading screen
   * up until then, so no placeholder figure is ever shown. */
  whenReady: Promise<void>;
  retryCharacters(): Promise<void>;
  dispose(forceContextLoss?: boolean): void;
}

interface Callbacks {
  onHall?(id:string|null): void;
  onWing?(active:boolean): void;
  onLibrary?(inside: boolean): void;
  onDirectorZone?(zone: "outside" | "door" | "inside"): void;
  onFloor?(up: boolean): void;
  onLift?(): void;
  onStairs?(near: boolean): void;
  onNear(staffId: string | null): void;
  onRoom(room: CampusRoomId | "corridor"): void;
  /** 0..1 across every texture and model the first frame needs. */
  onProgress?(fraction: number): void;
  /** Files that failed to load; the page must say so, never vanish silently. */
  onDegraded?(failedFiles: string[]): void;
}

export interface CampusSceneOptions {
  /** Asset root; the page uses the committed /campus folder. */
  assetBase?: string;
  startAt?: Vec2;
  startYaw?: number;
  startPitch?: number;
  startDistance?: number;
}

export interface MeetingSeatPose {
  eye: readonly [number, number, number];
  target: readonly [number, number, number];
}

export interface MeetingScreenBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Three seated viewpoints inside the Floor 2 executive "meetings" hall (center x=12, z=-5). */
export const MEETING_SEATS: readonly MeetingSeatPose[] = [
  { eye: [12.0, 1.38, -3.50], target: [12.0, 1.58, -8.72] },
  { eye: [11.05, 1.36, -3.72], target: [12.05, 1.58, -8.72] },
  { eye: [12.95, 1.36, -3.72], target: [11.95, 1.58, -8.72] },
] as const;

/** Four world-space corners of the inner north-wall presentation screen (z=-8.72). */
export const MEETING_SCREEN_CORNERS: readonly (readonly [number, number, number])[] = [
  [9.62, 3.42, -8.72],
  [14.38, 3.42, -8.72],
  [9.62, 1.10, -8.72],
  [14.38, 1.10, -8.72],
] as const;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Project the 3D meeting room wall screen through a camera into inscribed 0..1 viewport fractions. */
export function projectMeetingScreen(camera: THREE.Camera): MeetingScreenBounds | null {
  camera.updateMatrixWorld(true);
  const viewPoint = new THREE.Vector3();
  const ndc = new THREE.Vector3();
  const pts: { u: number; v: number }[] = [];
  for (const [cx, cy, cz] of MEETING_SCREEN_CORNERS) {
    viewPoint.set(cx, cy, cz).applyMatrix4(camera.matrixWorldInverse);
    if (viewPoint.z >= -0.1) return null;
    ndc.set(cx, cy, cz).project(camera);
    pts.push({ u: (ndc.x + 1) / 2, v: (1 - ndc.y) / 2 });
  }
  const [tl, tr, bl, br] = pts;
  const left = clamp01(Math.max(tl.u, bl.u));
  const right = clamp01(Math.min(tr.u, br.u));
  const top = clamp01(Math.max(tl.v, tr.v));
  const bottom = clamp01(Math.min(bl.v, br.v));
  const width = right - left;
  const height = bottom - top;
  return width > 0.05 && height > 0.05 ? { left, top, width, height } : null;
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
  return canvasTexture(1024, 176, (ctx, w, h) => {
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
    ctx.fillStyle = "#ecd7a4";
    let size = 92;
    ctx.font = `800 ${size}px Cairo, Tajawal, sans-serif`;
    while (ctx.measureText(text).width > w - 90 && size > 34) {
      size -= 4;
      ctx.font = `800 ${size}px Cairo, Tajawal, sans-serif`;
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, w / 2, h / 2 + 3);
  });
}

/**
 * A desk screen that cannot be mistaken for live platform state: the desk's
 * name, neutral placeholder rows and a plain "معاينة تجريبية" label. No
 * chart, no numbers, no status colours implying a real system is running.
 */
function screenTexture(title: string, accent = "#2e7fa8"): THREE.CanvasTexture {
  return canvasTexture(640, 400, (ctx, w, h) => {
    ctx.fillStyle = "#0e1728";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#16233c";
    ctx.fillRect(0, 0, w, 56);
    ctx.fillStyle = accent;
    ctx.beginPath(); ctx.roundRect(w - 300, 8, 276, 40, 20); ctx.fill();
    ctx.fillStyle = "#f2f7fc";
    ctx.font = "800 29px Cairo, Tajawal, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("معاينة تجريبية", w - 162, 29);
    ctx.fillStyle = "#eef4fb";
    ctx.font = "800 56px Cairo, Tajawal, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(title, w - 36, 122);
    ctx.fillStyle = "rgba(180,205,235,.55)";
    ctx.font = "700 29px Cairo, Tajawal, sans-serif";
    ctx.fillText("غير متصل ببيانات المنصة بعد", w - 36, 172);
    let seed = title.length * 131 + 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 3; i++) {
      const y = 214 + i * 56;
      ctx.fillStyle = "#16233c";
      ctx.beginPath(); ctx.roundRect(32, y, w - 64, 38, 9); ctx.fill();
      ctx.fillStyle = accent;
      ctx.beginPath(); ctx.arc(w - 62, y + 19, 8, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "rgba(190,214,240,.4)";
      ctx.beginPath(); ctx.roundRect(w - 92 - (240 + rnd() * 180), y + 13, 240 + rnd() * 180, 12, 6); ctx.fill();
    }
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
function fallbackPerson(female: boolean | null, suit: string, skin: string): THREE.Group {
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
  if (female === null) return g; // Neutral, faceless guide, not an implied human likeness.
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
  let pixelRatio = Math.min(window.devicePixelRatio || 1, small ? 1.5 : 1.75);
  renderer.setPixelRatio(pixelRatio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;

  const scene = new THREE.Scene();
  // Share the homepage's original logo across every unwarped, planar seal.
  // The brass mounts remain visible if the deferred texture is unavailable.
  const academySeal = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
  const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  const brandOrbs: THREE.Group[] = [];
  let receptionSeal: THREE.Mesh | undefined;
  scene.background = new THREE.Color("#aebfd0");
  const camera = new THREE.PerspectiveCamera(58, 1, 0.08, 160);
  // Image-based light is what makes polished stone and brass read as real.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const roomEnvironment = new RoomEnvironment();
  const environmentTarget = (() => {
    try {
      return pmrem.fromScene(roomEnvironment, 0.04);
    } catch (error) {
      pmrem.dispose();
      renderer.dispose();
      throw error;
    } finally {
      roomEnvironment.dispose();
    }
  })();
  scene.environment = environmentTarget.texture;
  scene.environmentIntensity = 0.38;

  const hemi = new THREE.HemisphereLight("#fff4e0", "#4d5866", 0.38);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight("#ffedd0", 2.15);
  sun.position.set(14, 17, 24);
  sun.castShadow = true;
  sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
  sun.shadow.camera.left = -9; sun.shadow.camera.right = 9;
  sun.shadow.camera.top = 9; sun.shadow.camera.bottom = -9;
  sun.shadow.camera.far = 75;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.02;
  scene.add(sun);
  scene.add(sun.target);
  // Two warm interior lights, not five: the lobby chandelier and one room
  // light that moves to the room the visitor is in. Every extra point light
  // is paid per fragment on a phone.
  const lobbyLight = new THREE.PointLight("#ffdfae", 30, 14, 1.9);
  lobbyLight.position.set(0, 3.1, 6.5);
  const roomLight = new THREE.PointLight("#ffdfae", 22, 13, 1.9);
  roomLight.position.set(0, 3.1, -0.5);
  scene.add(lobbyLight, roomLight);
  const warmLights = [lobbyLight, roomLight].map(light => ({ light, dayIntensity: light.intensity }));
  const ROOM_LIGHT_AT: Record<string, [number, number]> = {
    lobby: [0, -0.5], corridor: [0, -0.5], admissions: [15, -8.5],
    supervisors: [5, -8.5], administration: [-5, -8.5], support: [-15, -8.5],
  };

  /* Scanned CC0 materials (public/campus/ASSETS.md) */
  const texLoader = new THREE.TextureLoader();
  const maxAniso = Math.min(small ? 4 : 8, renderer.capabilities.getMaxAnisotropy());
  /* Every file the first frame needs is tracked, so the loading screen is
     real: it lifts only when critical entrance textures and rigs are in. */
  const assetPromises: Promise<void>[] = [];
  let assetsDone = 0;
  let drawReady = false;
  let assetFailures: string[] = [];
  let meetingSeat: number | null = null;
  let meetingSeatFrames = 0;
  const markMeetingDirty = (frames = 4) => { meetingSeatFrames = Math.max(meetingSeatFrames, frames); };
  canvas.dataset.staff = "loading";
  const publishDegraded = () => {
    canvas.dataset.degradedAssets = assetFailures.join(",");
    callbacks.onDegraded?.([...assetFailures]);
  };
  const trackAsset = (promise: Promise<unknown>) => {
    assetPromises.push(promise.then(() => {
      assetsDone += 1;
      if (!drawReady) callbacks.onProgress?.(Math.min(.95, assetsDone / Math.max(1, assetPromises.length)));
    }, () => {
      assetsDone += 1;
      if (!drawReady) callbacks.onProgress?.(Math.min(.95, assetsDone / Math.max(1, assetPromises.length)));
    }));
  };
  interface SharedTextureEntry {
    url: string;
    srgb: boolean;
    base: THREE.Texture;
    variants: THREE.Texture[];
    failed: boolean;
    retried: boolean;
    loading: boolean;
  }
  const textureCache = new Map<string, SharedTextureEntry>();
  const syncTextureEntry = (entry: SharedTextureEntry) => {
    entry.base.needsUpdate = true;
    for (const v of entry.variants) {
      v.source = entry.base.source;
      v.needsUpdate = true;
    }
  };
  const fetchEntryTexture = (entry: SharedTextureEntry, done?: () => void) => {
    entry.loading = true;
    texLoader.load(
      entry.url,
      (loaded) => {
        entry.loading = false;
        if (disposed) { release(loaded); done?.(); return; }
        entry.base.source = loaded.source;
        entry.failed = false;
        const file = entry.url.split("/").pop();
        if (file && assetFailures.includes(file)) {
          assetFailures = assetFailures.filter(f => f !== file);
          if (drawReady) publishDegraded();
        }
        syncTextureEntry(entry);
        if (meetingSeat !== null) markMeetingDirty(4);
        done?.();
      },
      undefined,
      () => {
        entry.loading = false;
        if (disposed) { done?.(); return; }
        if (!entry.retried) {
          entry.retried = true;
          setTimeout(() => {
            if (!disposed) fetchEntryTexture(entry, done);
            else done?.();
          }, 400);
          return;
        }
        entry.failed = true;
        assetFailures = recordAssetFailure(assetFailures, entry.url);
        if (drawReady) publishDegraded();
        done?.();
      },
    );
  };
  const loadSharedTexture = (url: string, srgb = true, critical = true): THREE.Texture => {
    const existing = textureCache.get(url);
    if (existing) return existing.base;
    const baseTex = new THREE.Texture();
    baseTex.wrapS = baseTex.wrapT = THREE.RepeatWrapping;
    baseTex.anisotropy = maxAniso;
    if (srgb) baseTex.colorSpace = THREE.SRGBColorSpace;
    baseTex.userData.url = url;
    baseTex.userData.srgb = srgb;
    const entry: SharedTextureEntry = { url, srgb, base: baseTex, variants: [], failed: false, retried: false, loading: false };
    textureCache.set(url, entry);
    if (critical) {
      let done!: () => void;
      trackAsset(new Promise<void>((resolve) => { done = resolve; }));
      fetchEntryTexture(entry, done);
    } else {
      fetchEntryTexture(entry);
    }
    return baseTex;
  };
  const derivedTexture = (baseTex: THREE.Texture, offsetX = 0, repeatX = 1, offsetY = 0, repeatY = 1): THREE.Texture => {
    const url = baseTex.userData.url as string | undefined;
    const entry = url ? textureCache.get(url) : undefined;
    const v = baseTex.clone();
    v.source = baseTex.source;
    v.wrapS = v.wrapT = THREE.RepeatWrapping;
    v.anisotropy = maxAniso;
    if (baseTex.userData.srgb || !url) v.colorSpace = THREE.SRGBColorSpace;
    v.offset.set(offsetX, offsetY);
    v.repeat.set(repeatX, repeatY);
    v.needsUpdate = true;
    if (entry) entry.variants.push(v);
    return v;
  };
  const retryFailedTextures = () => {
    for (const entry of textureCache.values()) {
      if (entry.failed && !entry.loading && !disposed) {
        entry.failed = false;
        fetchEntryTexture(entry);
      }
    }
  };
  const rawTex = (name: string, srgb = true) => loadSharedTexture(`${base}/tex/${name}.webp`, srgb, true);
  const sources = {
    marble: rawTex("marble"), marbleNor: rawTex("marble-nor", false),
    parquet: rawTex("parquet"), parquetNor: rawTex("parquet-nor", false),
    walnut: rawTex("walnut"), walnutNor: rawTex("walnut-nor", false),
    leather: rawTex("leather"), leatherNor: rawTex("leather-nor", false),
    velvet: rawTex("velvet-navy"), carpet: rawTex("carpet-navy"),
  };
  const scaled = (t: THREE.Texture, rx: number, ry: number) => {
    // Share a single fetched image/GPU source across all UV repeats for scanned
    // maps; configure fresh canvas textures in place so nothing is leaked.
    if (t.userData.url) return derivedTexture(t, 0, rx, 0, ry);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = maxAniso;
    t.colorSpace = THREE.SRGBColorSpace;
    t.repeat.set(rx, ry);
    t.needsUpdate = true;
    return t;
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
  /* Shared, never per-piece: one material is what lets the static merge
     below turn hundreds of lamps, curtains and bulbs into single draws. */
  const SHARED = {
    sconceShade: new THREE.MeshStandardMaterial({ color: "#f3e3c2", emissive: "#ffca7a", emissiveIntensity: 0.85, side: THREE.DoubleSide, roughness: 0.9 }),
    floorShade: new THREE.MeshStandardMaterial({ color: "#f0dfbc", emissive: "#ffca7a", emissiveIntensity: 0.75, side: THREE.DoubleSide, roughness: 0.9 }),
    deskShade: new THREE.MeshStandardMaterial({ color: "#24382e", emissive: "#ffca7a", emissiveIntensity: 0.35, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.3 }),
    bulb: new THREE.MeshBasicMaterial({ color: "#ffe2b0", toneMapped: false }),
    cove: new THREE.MeshBasicMaterial({ color: "#ffd9a0", toneMapped: false }),
    curtain: new THREE.MeshStandardMaterial({ map: scaled(sources.velvet, 2, 2), roughness: 0.97, side: THREE.DoubleSide }),
    vase: new THREE.MeshStandardMaterial({ color: "#2c4a63", roughness: 0.18, metalness: 0.1, envMapIntensity: 1.2 }),
    column: pbr(sources.marble, sources.marbleNor, 2.5, 1.6, 0.18),
    deskInset: pbr(sources.leather, sources.leatherNor, 2, 1, 0.6, { color: "#5a6a5e" }),
    stairRunner: pbr(sources.carpet, null, 1.5, 0.4, 0.98),
  };
  const rugMat = (name: string) =>
    new THREE.MeshStandardMaterial({ map: rawTex(name), roughness: 0.98 });
  /* One CC0 photograph (Poly Haven "Ninomaru Teien", Greg Zaal), cropped
     differently per window; real terrace planters and balustrade stand in
     front of the facade copy, so the garden has depth, not a painted board.
     The night variant is fetched lazily only if night mode is toggled on. */
  const gardenMats: Array<{ mat: THREE.MeshBasicMaterial; day: THREE.Texture; night?: THREE.Texture; offset: number; repeat: number }> = [];
  let nightGardenRequested = false;
  let nightMode = false;
  const gardenBaseDay = loadSharedTexture(`${base}/tex/garden.webp`, true, true);
  const gardenMat = (offset = 0, repeat = 1) => {
    const day = derivedTexture(gardenBaseDay, offset, repeat, 0, 1);
    const m = new THREE.MeshBasicMaterial({ map: day, toneMapped: false });
    gardenMats.push({ mat: m, day, offset, repeat });
    return m;
  };
  let gardenVariant = 0;

  const root = new THREE.Group();
  scene.add(root);
  const partitionGroup = new THREE.Group();
  const facadeGroup = new THREE.Group();
  const ceilingGroup = new THREE.Group();
  const exteriorObjects: THREE.Object3D[] = [];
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
  floor(15, -8.6, 6.4, 5.6, rugMat("rug-teal"), 0.03);
  floor(5, -9.0, 7.4, 5.2, rugMat("rug-navy"), 0.03);
  floor(-5, -9.0, 6.6, 5.4, rugMat("rug-burgundy"), 0.03);
  floor(-15, -8.4, 7.0, 5.6, rugMat("rug-navy"), 0.03);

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
      SHARED.sconceShade,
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
    const plaque = box(partitionGroup, x, 2.7, -1.92, 1.86, 0.34, 0.025, brass(), 0, false);
    plaque.castShadow = false;
    plane(partitionGroup, x, 2.7, -1.9, 1.8, 0.31, texMat(plaqueTexture(doorNames[i]), 0.4));
    plane(partitionGroup, x, 2.7, -2.1, 1.8, 0.31, texMat(plaqueTexture(doorNames[i]), 0.4), Math.PI);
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
    const m = new THREE.Mesh(geo, SHARED.curtain);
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
  const windowUnit = (x: number, z: number, ry: number, w = 1.9, h = 2.9, parent: THREE.Object3D = root) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = ry;
    parent.add(g);
    const cy = 0.42 + h / 2;
    box(g, 0, cy, -0.1, w + 0.24, h + 0.24, 0.1, M.stone, 0, false);
    plane(g, 0, cy, -0.035, w, h, gardenMat((gardenVariant++ * 0.17) % 0.8, 0.2));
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
  for (const z of [8.6, 11.6]) windowUnit(19.94, z, -Math.PI / 2);
  windowUnit(19.94, -5.4, -Math.PI / 2);
  windowUnit(19.94, -9.6, -Math.PI / 2);
  windowUnit(-19.94, -5.4, Math.PI / 2);
  windowUnit(-19.94, -9.6, Math.PI / 2);
  windowUnit(-19.94, 11.8, Math.PI / 2);

  /* Entrance facade: stone piers, brass glazing, garden beyond */
  {
    // The photograph sits far back on a shallow curve; between it and the
    // glass are a stone terrace, a balustrade, lawn and planted urns, so
    // parallax is real geometry rather than a flat board behind the doors.
    const backdrop = new THREE.Mesh(
      new THREE.CylinderGeometry(30, 30, 11, 40, 1, true, -0.62, 1.24),
      gardenMat(),
    );
    (backdrop.material as THREE.MeshBasicMaterial).side = THREE.BackSide;
    backdrop.position.set(0, 3.4, -2);
    facadeGroup.add(backdrop);
    exteriorObjects.push(backdrop);
    const lawn = new THREE.Mesh(new THREE.PlaneGeometry(64, 10),
      new THREE.MeshStandardMaterial({ map: scaled(sources.carpet, 14, 3), color: "#5f7350", roughness: 1 }));
    lawn.rotation.x = -Math.PI / 2;
    lawn.position.set(0, -0.04, 19.5);
    facadeGroup.add(lawn);
    exteriorObjects.push(lawn);
    box(facadeGroup, 0, 0.02, 14.6, 42, 0.09, 3.0, M.stone, 0, false);
    for (let x = -19; x <= 19.01; x += 2.375) {
      if (Math.abs(x) < 2.4) continue;
      box(facadeGroup, x, 0.45, 16.05, 0.16, 0.9, 0.16, M.stone, 0, false);
    }
    for (const sx of [-11.2, 11.2]) {
      box(facadeGroup, sx, 0.94, 16.05, 17.4, 0.09, 0.24, M.marble, 0, false);
      box(facadeGroup, sx, 0.16, 16.05, 17.4, 0.08, 0.2, M.stone, 0, false);
    }
    for (const x of [-15, -9.5, -4.2, 4.2, 9.5, 15]) {
      cyl(facadeGroup, x, 0.42, 14.9, 0.52, 0.36, 0.84, M.stone, 20);
      cyl(facadeGroup, x, 0.88, 14.9, 0.58, 0.52, 0.1, M.marble, 20);
    }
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
      SHARED.bulb,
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
    // A pale coffered ceiling: ivory ribs and a hairline of brass. The dark
    // walnut beams of the last round swallowed a third of a phone frame.
    for (const z of [1.2, 4.6, 8.0, 11.4]) {
      box(ceilingGroup, 0, WALL_H - 0.055, z, 40, 0.11, 0.2, M.trim, 0, false);
      box(ceilingGroup, 0, WALL_H - 0.12, z, 40, 0.02, 0.26, brass(), 0, false);
    }
    for (const x of [-13.5, -6.75, 0, 6.75, 13.5]) {
      box(ceilingGroup, x, WALL_H - 0.055, 7, 0.2, 0.11, 12.2, M.trim, 0, false);
    }
    for (const cx of [-10.1, -3.4, 3.4, 10.1, 16.8, -16.8]) {
      for (const cz of [2.9, 6.3, 9.7, 12.4]) downlight(cx, cz, WALL_H - 0.03);
    }
    // Corridor and room trays
    const tray = (cx: number, cz: number, w: number, d: number) => {
      box(ceilingGroup, cx, WALL_H - 0.09, cz - d / 2, w, 0.18, 0.28, M.trim, 0, false);
      box(ceilingGroup, cx, WALL_H - 0.09, cz + d / 2, w, 0.18, 0.28, M.trim, 0, false);
      box(ceilingGroup, cx - w / 2, WALL_H - 0.09, cz, 0.28, 0.18, d, M.trim, 0, false);
      box(ceilingGroup, cx + w / 2, WALL_H - 0.09, cz, 0.28, 0.18, d, M.trim, 0, false);
      const cove = SHARED.cove;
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
  }

  /* Marble columns and pilasters */
  const column = (x: number, z: number) => {
    box(root, x, 0.11, z, 0.92, 0.22, 0.92, M.stone);
    cyl(root, x, 0.3, z, 0.4, 0.46, 0.18, M.stone);
    cyl(root, x, 0.43, z, 0.35, 0.38, 0.09, brass());
    cyl(root, x, (WALL_H + 0.45) / 2, z, 0.29, 0.33, WALL_H - 0.95, SHARED.column, 36);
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
      academySeal);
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
      SHARED.deskInset, 0, false);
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
      SHARED.deskShade,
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
      new THREE.CircleGeometry(0.68, 40),
      new THREE.MeshBasicMaterial({ color: "#ffdfae", transparent: true, opacity: 0.16, toneMapped: false }),
    );
    halo.position.set(0, 2.12, 1.205);
    root.add(halo);
    const med = cyl(root, 0, 2.12, 1.22, 0.56, 0.56, 0.05, brass(), 48);
    med.rotation.x = Math.PI / 2;
    receptionSeal = plane(root, 0, 2.12, 1.282, 1.08, 1.08, academySeal);
    plane(root, 0, 2.96, 1.21, 2.75, 0.4,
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
  paperStack(0.2, 1.11, 4.75, 0.2);
  place("plant", -4.9, 2.6, 0.4, 1.25);
  place("plant", 4.9, 2.6, 2.2, 1.25);
  place("chandelier", 0, 7.4, 0, 0.95, WALL_H + 0.18);
  place("chandelier", -12.5, 7.0, 0.6, 0.82, WALL_H + 0.18);
  place("chandelier", 12.5, 7.0, 1.2, 0.82, WALL_H + 0.18);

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
        SHARED.stairRunner, 0, false);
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

  /* Shared villa pieces for the rooms below */
  const roundTable = (x: number, z: number, r = 0.82) => {
    cyl(root, x, 0.74, z, r, r, 0.05, M.marble, 36);
    cyl(root, x, 0.7, z, r - 0.04, r - 0.04, 0.035, brass(), 36);
    cyl(root, x, 0.36, z, 0.07, 0.11, 0.68, M.walnutDark, 16);
    cyl(root, x, 0.035, z, 0.42, 0.48, 0.07, M.stone, 28);
  };
  const bench = (x: number, z: number, ry: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = ry;
    root.add(g);
    const seat = box(g, 0, 0.47, 0, 2.0, 0.18, 0.68, M.velvet);
    seat.castShadow = true;
    box(g, 0, 0.36, 0, 2.06, 0.05, 0.72, M.walnutDark, 0, false);
    for (const sx of [-0.92, 0.92]) for (const sz of [-0.27, 0.27]) {
      cyl(g, sx, 0.17, sz, 0.025, 0.04, 0.34, brass(), 10);
    }
    for (let i = -3; i <= 3; i++) box(g, i * 0.27, 0.565, 0, 0.018, 0.012, 0.62, brass(), 0, false);
  };
  const planter = (x: number, z: number) => {
    cyl(root, x, 0.3, z, 0.42, 0.32, 0.6, M.stone, 22);
    cyl(root, x, 0.62, z, 0.46, 0.42, 0.08, M.marble, 22);
  };
  /** A framed, readable office board — a name, never invented live data. */
  const board = (x: number, y: number, z: number, ry: number, text: string, w = 2.2, parent: THREE.Object3D = root) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = ry;
    parent.add(g);
    box(g, 0, 0, -0.03, w + 0.1, w * 0.19 + 0.1, 0.05, M.walnutDark, 0, false);
    const material = texMat(plaqueTexture(text), 0.4);
    plane(g, 0, 0, 0.005, w, w * 0.19, material);
    return material;
  };
  board(-18.1, 3.56, 2.65, 0, "الدرج · الطابق الأول", 2.45);
  // Lobby centre: benches and planters flank the rug, urns on the terrace
  bench(2.45, 7.7, Math.PI / 2);
  bench(-2.45, 7.7, Math.PI / 2);
  planter(2.45, 9.9); planter(-2.45, 9.9);
  place("plant", 2.45, 9.9, 0.7, 1.05, 0.5);
  place("plant", -2.45, 9.9, 2.4, 1.05, 0.5);
  for (const x of [-15, -9.5, -4.2, 4.2, 9.5, 15]) place("plant", x, 14.9, x, 1.5, 0.72);

  /* Admissions: its own room, not a second reception. Two consultation
     desks under a teal wall, a round centre table, waiting salon and
     boards naming what each desk does. */
  {
    const teal = new THREE.MeshStandardMaterial({ map: scaled(plasterTexture("#1d4250"), 5, 1.4), roughness: 0.92 });
    box(root, 15, WALL_H / 2, -12.94, 9.8, WALL_H, 0.1, teal, 0, false);
    for (let i = 0; i < 5; i++) box(root, 11.4 + i * 1.8, 1.95, -12.86, 0.05, 3.3, 0.04, brass(), 0, false);
    board(15, 3.05, -12.82, 0, "القبول والتسجيل", 3.4);
    const med = cyl(root, 15, 2.15, -12.82, 0.42, 0.42, 0.045, brass(), 40);
    med.rotation.x = Math.PI / 2;
    plane(root, 15, 2.15, -12.79, 0.8, 0.8,
      academySeal);
    executiveDesk(12.6, -11.2, 2.6, 1.1);
    executiveDesk(17.4, -11.2, 2.6, 1.1);
    monitor(12.15, 0.8, -11.45, Math.PI + 0.25, "القبول", "#2c7a8c");
    monitor(17.85, 0.8, -11.45, Math.PI - 0.25, "الدفع والمنح", "#b08d4f");
    paperStack(12.7, 0.81, -11.0, 0.15); paperStack(17.3, 0.81, -11.0, -0.2);
    place("armchair", 12.6, -10.05, Math.PI + 0.12, 0.96);
    place("armchair", 17.4, -10.05, Math.PI - 0.12, 0.96);
    roundTable(15, -8.5);
    place("lounge", 13.35, -8.5, Math.PI / 2 + 0.25, 0.96);
    place("lounge", 16.65, -8.5, -Math.PI / 2 - 0.25, 0.96);
    place("lounge", 13.8, -7.15, 2.5, 0.96);
    place("lounge", 16.2, -7.15, -2.5, 0.96);
    place("sofa", 18.9, -4.9, -Math.PI / 2, 1.0);
    place("coffee-table", 17.7, -4.9, Math.PI / 2, 1.0);
    board(10.22, 2.55, -7.4, Math.PI / 2, "البرامج", 1.9);
    board(10.22, 1.95, -7.4, Math.PI / 2, "خطوات التسجيل", 1.9);
    board(19.78, 2.55, -10.6, -Math.PI / 2, "الدفع والمنح", 1.9);
    planter(11.2, -12.2); planter(18.8, -12.2);
    place("plant", 11.2, -12.2, 1.1, 1.1, 0.5);
    place("plant", 18.8, -12.2, 2.6, 1.1, 0.5);
    place("pendant", 12.6, -10.6, 0, 1.1, WALL_H - 1.3);
    place("pendant", 17.4, -10.6, 0, 1.1, WALL_H - 1.3);
    place("chandelier", 15, -7.2, 0.3, 0.72, WALL_H + 0.22);
  }

  /* Supervisors: the library */
  {
    bookshelf(5, -12.62, 9.2);
    bookshelf(0.42, -9.6, 5.4, Math.PI / 2);
    board(5, 3.45, -12.3, 0, "المشرفون والدكاترة", 3.6);
    workTable(5, -9.3, 5.3, 2.0);
    const runner = box(root, 5, 0.79, -9.3, 4.6, 0.012, 0.62, M.velvet, 0, false);
    runner.receiveShadow = true;
    for (let i = 0; i < 4; i++) {
      const x = 3.05 + i * 1.3;
      place("chair", x, -10.85, 0.05 * (i % 2 ? 1 : -1));
      place("chair", x, -7.75, Math.PI + 0.05 * (i % 2 ? -1 : 1));
      paperStack(x, 0.79, -9.3 + (i % 2 ? 0.62 : -0.62), i * 0.35);
    }
    place("chair", 1.95, -9.3, Math.PI / 2);
    place("chair", 8.05, -9.3, -Math.PI / 2);
    place("chandelier", 5, -7.0, 0.4, 0.72, WALL_H + 0.22);
    wallScreen(9.74, 2.15, -8.2, 1.9, 1.12, -Math.PI / 2, "المشرفون", "#2c6e63");
    place("lounge", 8.8, -4.2, -2.4, 0.96);
    place("lounge", 1.3, -4.2, 2.4, 0.96);
    framedArt(9.78, 2.0, -11.8, -Math.PI / 2, 0, 0.85, 1.08);
  }

  /* Administration: walnut, books and a meeting cluster, no screens */
  {
    box(root, -5, WALL_H / 2, -12.96, 9.8, WALL_H, 0.08,
      new THREE.MeshStandardMaterial({ map: scaled(slatTexture(), 6, 1.2), roughness: 0.55 }), 0, false);
    bookshelf(-7.7, -12.6, 4.2);
    bookshelf(-2.3, -12.6, 4.2);
    board(-5, 3.38, -12.28, 0, "الإدارة", 2.9);
    executiveDesk(-5, -11.3, 3.5, 1.55);
    monitor(-6.15, 0.8, -11.6, Math.PI + 0.35, "الإدارة", "#b08d4f");
    paperStack(-4.7, 0.81, -11.15, 0.1);
    place("armchair", -6.2, -9.95, Math.PI + 0.15);
    place("armchair", -3.8, -9.95, Math.PI - 0.15);
    roundTable(-5, -7.7, 0.78);
    place("lounge", -6.7, -7.7, Math.PI / 2 + 0.2, 0.96);
    place("lounge", -3.3, -7.7, -Math.PI / 2 - 0.2, 0.96);
    place("sofa", -8.9, -4.9, Math.PI / 2, 1.0);
    place("coffee-table", -7.7, -4.9, Math.PI / 2, 1.0);
    place("chandelier", -5, -7.0, 0.9, 0.72, WALL_H + 0.22);
    framedArt(-0.24, 2.1, -8.6, -Math.PI / 2, 2, 1.1, 1.38);
    framedArt(-9.78, 2.1, -6.8, Math.PI / 2, 1, 1.1, 1.38);
  }

  /* Support: a staffed help island and acoustic slats, screens labelled
     preview, warm seating — an operations room, not a neon cave */
  {
    box(root, -15, WALL_H / 2, -12.94, 9.8, WALL_H, 0.1, M.navyWall, 0, false);
    for (const x of [-19.2, -10.8]) {
      plane(root, x, 1.95, -12.86, 1.4, 3.5,
        new THREE.MeshStandardMaterial({ map: scaled(slatTexture(), 1.4, 1.2), roughness: 0.55 }));
    }
    board(-15, 3.3, -12.84, 0, "الدعم الفني", 2.6);
    for (let i = 0; i < 3; i++) {
      wallScreen(-17.7 + i * 2.7, 2.18, -12.82, 1.7, 1.0, 0,
        ["مساعدة الحساب", "الدعم الفني", "الأعطال"][i], "#35a3b8");
    }
    workTable(-15.4, -9.6, 5.2, 1.5, 0, true);
    for (let i = 0; i < 3; i++) {
      const x = -17.2 + i * 1.8;
      monitor(x, 0.79, -9.95, 0.05 * (i - 1), ["الدعم", "الحسابات", "الأعطال"][i], "#35a3b8");
      monitor(x + 0.9, 0.79, -9.25, Math.PI + 0.05 * (1 - i), "الدعم الفني", "#35a3b8");
      place("armchair", x, -8.35, Math.PI + 0.08 * (i - 1), 0.92);
    }
    workTable(-19.1, -6.2, 3.2, 0.85, Math.PI / 2, true);
    monitor(-19.15, 0.79, -7.0, Math.PI / 2, "الدعم", "#35a3b8");
    monitor(-19.15, 0.79, -5.5, Math.PI / 2, "الحسابات", "#35a3b8");
    place("sofa", -11.0, -4.6, -Math.PI / 2, 0.92);
    place("coffee-table", -12.1, -4.6, Math.PI / 2, 0.95);
    roundTable(-15, -7.3, 0.5);
    place("lounge", -16.6, -6.9, 2.2, 0.96);
    place("lounge", -13.4, -6.9, -2.2, 0.96);
    place("pendant", -17.2, -9.6, 0, 1.05, WALL_H - 1.25);
    place("pendant", -15.4, -9.6, 0, 1.05, WALL_H - 1.25);
    place("pendant", -13.6, -9.6, 0, 1.05, WALL_H - 1.25);
    planter(-19.1, -12.2); planter(-10.9, -12.2);
    place("plant", -19.1, -12.2, 0.3, 1.1, 0.5);
    place("plant", -10.9, -12.2, 2.0, 1.1, 0.5);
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
      SHARED.floorShade,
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
      SHARED.vase);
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
  // No centre console at the spawn camera: its blooms filled the frame.
  vase(12.5, 0.5, 7.5, 0.85); vase(-11.6, 0.5, 7.5, 0.85);
  // Admissions dressing
  vase(15, 0.77, -8.5, 0.95);
  floorLamp(10.8, -10.2); floorLamp(19.2, -7.6);
  sconce(root, 11.0, 2.3, -12.82); sconce(root, 19.0, 2.3, -12.82);
  consoleTable(10.65, -5.2, Math.PI / 2); vase(10.65, 0.89, -5.2, 0.9);
  // Supervisors dressing
  floorLamp(0.9, -5.8); floorLamp(9.1, -11.9);
  consoleTable(9.55, -4.6, -Math.PI / 2); vase(9.55, 0.89, -4.6, 0.9);
  vase(5, 0.79, -9.3, 0.8);
  // Administration dressing
  vase(-5, 0.77, -7.7, 0.95);
  floorLamp(-9.2, -12.0); floorLamp(-0.8, -6.2);
  consoleTable(-9.55, -10.4, Math.PI / 2); vase(-9.55, 0.89, -10.4);
  // Support dressing
  floorLamp(-10.8, -7.2);
  consoleTable(-10.65, -10.8, Math.PI / 2); vase(-10.65, 0.89, -10.8, 0.85);
  framedArt(-10.24, 2.0, -8.4, Math.PI / 2, 2, 0.85, 1.08);
  vase(-15, 0.77, -7.3, 0.75);

  /* ---------------------------------------------------------------- */
  /* Measured phone budget: zones, one static merge per material,     */
  /* hidden rooms, culled furniture, adaptive resolution below.       */
  /* The audited round drew the whole building every frame — 2,994    */
  /* draw calls and 2.68M triangles including shadows.                */
  /* ---------------------------------------------------------------- */
  type Zone = CampusRoomId | "corridor";
  const zoneAt = (x: number, z: number): Zone =>
    z >= 1 ? "lobby" : z > -2.35 ? "corridor"
      : x < -10 ? "support" : x < 0 ? "administration" : x < 10 ? "supervisors" : "admissions";
  const ZONES: Zone[] = ["lobby", "corridor", "admissions", "supervisors", "administration", "support"];
  const zoneGroups = new Map<Zone, THREE.Group[]>(ZONES.map((z) => [z, []]));
  const makeZones = (parent: THREE.Object3D) => {
    const groups = {} as Record<Zone, THREE.Group>;
    for (const zone of ZONES) {
      groups[zone] = new THREE.Group();
      parent.add(groups[zone]);
      zoneGroups.get(zone)!.push(groups[zone]);
    }
    return groups;
  };
  const rootZones = makeZones(root);
  const ceilingZones = makeZones(ceilingGroup);
  zoneGroups.get("lobby")!.push(facadeGroup);

  // Books: one instanced draw per room that has shelves, hidden with it.
  {
    const byZone = new Map<Zone, typeof bookTransforms>();
    const at = new THREE.Vector3();
    for (const b of bookTransforms) {
      at.setFromMatrixPosition(b.m);
      const zone = zoneAt(at.x, at.z);
      byZone.set(zone, [...(byZone.get(zone) ?? []), b]);
    }
    for (const [zone, list] of byZone) {
      const books = new THREE.InstancedMesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ roughness: 0.82 }),
        list.length,
      );
      list.forEach((b, i) => {
        books.setMatrixAt(i, b.m);
        books.setColorAt(i, b.c);
      });
      books.castShadow = false;
      books.receiveShadow = true;
      rootZones[zone].add(books);
    }
  }

  /**
   * Bake every opaque static mesh into one geometry per zone, material and
   * shadow role. Walls and slabs that span the building stay global;
   * transparent glass and logos keep their own mesh but move into their
   * zone, so a hidden room costs nothing at all.
   */
  const sharedGeometries = new WeakSet<THREE.BufferGeometry>();
  const mergeStatic = (
    parent: THREE.Group,
    zones: Record<Zone, THREE.Group> | null,
    skip: THREE.Object3D[],
  ) => {
    scene.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    const walk = (obj: THREE.Object3D) => {
      if (skip.includes(obj)) return;
      if ((obj as THREE.Mesh).isMesh && !(obj as THREE.InstancedMesh).isInstancedMesh) {
        meshes.push(obj as THREE.Mesh);
      }
      obj.children.forEach(walk);
    };
    parent.children.forEach(walk);
    const buckets = new Map<string, { zone: Zone | null; material: THREE.Material; cast: boolean; receive: boolean; geometries: THREE.BufferGeometry[] }>();
    const world = new THREE.Vector3();
    const size = new THREE.Vector3();
    const worldScale = new THREE.Vector3();
    for (const mesh of meshes) {
      mesh.getWorldPosition(world);
      mesh.geometry.computeBoundingBox();
      mesh.geometry.boundingBox!.getSize(size);
      mesh.getWorldScale(worldScale);
      const span = Math.max(size.x * Math.abs(worldScale.x),
        size.z * Math.abs(worldScale.z),
        size.y * 0);
      const zoned = zones !== null && span < 13;
      const zone = zoned ? zoneAt(world.x, world.z) : null;
      const material = mesh.material as THREE.Material;
      if (Array.isArray(mesh.material) || material.transparent) {
        if (zone && zones) zones[zone].attach(mesh);
        continue;
      }
      const key = `${zone ?? "global"}|${material.uuid}|${mesh.castShadow}|${mesh.receiveShadow}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { zone, material, cast: mesh.castShadow, receive: mesh.receiveShadow, geometries: [] };
        buckets.set(key, bucket);
      }
      const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      for (const name of Object.keys(geometry.attributes)) {
        if (!["position", "normal", "uv"].includes(name)) geometry.deleteAttribute(name);
      }
      if (!geometry.attributes.uv) {
        geometry.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count * 2), 2));
      }
      geometry.applyMatrix4(mesh.matrixWorld);
      bucket.geometries.push(geometry);
      mesh.removeFromParent();
      if (!sharedGeometries.has(mesh.geometry)) mesh.geometry.dispose();
    }
    for (const bucket of buckets.values()) {
      const merged = bucket.geometries.length === 1
        ? bucket.geometries[0]
        : mergeGeometries(bucket.geometries, false);
      if (bucket.geometries.length > 1) {
        for (const g of bucket.geometries) g.dispose();
      }
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, bucket.material);
      mesh.castShadow = bucket.cast;
      mesh.receiveShadow = bucket.receive;
      (bucket.zone && zones ? zones[bucket.zone] : parent).add(mesh);
    }
  };
  mergeStatic(root, rootZones, [partitionGroup, facadeGroup, ceilingGroup, ...Object.values(rootZones)]);
  mergeStatic(ceilingGroup, ceilingZones, Object.values(ceilingZones));
  mergeStatic(partitionGroup, null, []);
  mergeStatic(facadeGroup, null, exteriorObjects); // backdrop/lawn stay hideable in overview

  /** Doorway/frustum visibility with hysteresis (campus-data.visibleZones):
      every door in frame opens onto a real room, no x-band pop-in. Overview
      is explicit and simplified below (no shadow pass, no plants). */
  let shownZones: ReadonlySet<CampusZone> = new Set();
  let currentZones: ReadonlySet<CampusZone> = new Set();
  const showZones = (pos2: Vec2, yaw2: number, overviewOn: boolean, eye2: Vec2 = pos2) => {
    const visible: ReadonlySet<CampusZone> = overviewOn ? new Set(ZONES) : visibleZones(pos2, yaw2, shownZones, eye2, Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect));
    if (!overviewOn) shownZones = visible;
    currentZones = visible;
    for (const zone of ZONES) {
      zoneGroups.get(zone)!.forEach((g) => { g.visible = visible.has(zone); });
    }
    sun.castShadow = !overviewOn;
    detailObjects.forEach((o) => { o.visible = !overviewOn && Math.hypot(o.position.x - pos2.x, o.position.z - pos2.z) < 16; });
  };
  const detailObjects: THREE.Object3D[] = [];

  /* ---------------------------------------------------------------- */
  /* People and hero furniture: rigged GLBs, cloned, with fallbacks    */
  /* ---------------------------------------------------------------- */
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const mixers: THREE.AnimationMixer[] = [];
  let disposed = false;
  const assetAbort = new AbortController();
  const released = new WeakSet<object>();
  const release = (resource: { dispose(): void } | undefined) => {
    if (!resource || released.has(resource)) return;
    released.add(resource);
    resource.dispose();
  };
  const releaseMeshes = (root: THREE.Object3D) => root.traverse(obj => {
    const mesh = obj as THREE.Mesh;
    release(mesh.geometry);
    if (obj instanceof THREE.SkinnedMesh) release(obj.skeleton);
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    materials.forEach(material => {
      Object.values(material).forEach(value => { if (value instanceof THREE.Texture) release(value); });
      release(material);
    });
  });

  // Empty until the real character is in: the loading screen covers the
  // wait, so a capsule placeholder is never part of the normal page.
  const makeFigure = (): Figure => ({ group: new THREE.Group(), mixer: null, actions: new Map(), current: "" });
  const upper = new THREE.Group();
  scene.add(upper);
  upper.visible = false;
  box(upper, 0, -.1, -.5, 32, .2, 13, M.parquet);
  const roof = box(upper, 0, 4.1, -.5, 32, .2, 13, M.ceiling, 0, false);
  const directorShell = new THREE.Group();
  directorShell.name = "director-office-placeholder-walls";
  upper.add(directorShell);
  for (const wall of upperWalls) {
    const { x, z, w, d } = wall;
    if (wall.id.startsWith("director-")) {
      box(directorShell, x, 2, z, w, 4, d, M.plasterWarm);
      continue;
    }
    box(upper, x, 2, z, w, 4, d, wall.id === "north" ? M.navyWall : M.plasterWarm);
    box(upper, x, .11, z, w+.04, .22, d+.04, M.walnutDark);
    box(upper, x, 3.84, z, w+.08, .06, d+.08, SHARED.cove, 0, false);
  }
  // Frame the Director Office doorway in the Floor 1 south wall and hang its corridor plaque.
  const dxDoor = DIRECTOR_OFFICE_WORLD.x, dzDoor = DIRECTOR_OFFICE_WORLD.doorZ, dwDoor = DIRECTOR_OFFICE_WORLD.doorWidth;
  box(upper, dxDoor, 3.06, dzDoor, dwDoor, 1.88, .2, M.plasterWarm);
  box(upper, dxDoor, 3.84, dzDoor, dwDoor + .08, .06, .28, SHARED.cove, 0, false);
  for (const side of [-1, 1]) {
    box(upper, dxDoor + side * (dwDoor / 2 + .04), 1.07, dzDoor - .04, .1, 2.14, .26, M.walnutDark);
  }
  box(upper, dxDoor, 2.18, dzDoor - .04, dwDoor + .22, .12, .28, M.walnutDark);
  box(upper, dxDoor, 2.66, dzDoor - .11, 3.12, .62, .05, M.walnutDark);
  board(dxDoor, 2.66, dzDoor - .15, Math.PI, "مكتب الدكتور محمد — مدير الأكاديمية", 2.95, upper);
  // Subtle ceiling soffit light in front of the Director Office door.
  box(upper, dxDoor, 3.96, dzDoor - .95, 1.6, .04, .12, SHARED.bulb, 0, false);
  // East reading room. Leave the corridor and both nearby office doors clear.
  const shelves = new THREE.Group();
  upper.add(shelves);
  box(shelves, 7.6, .015, 3.8, 4.6, .03, 2.65, M.carpet, 0, false);
  box(shelves, 7.6, 1.51, 2.35, 4.8, 3.02, .08, M.walnutDark);
  for (let i = 0; i <= 4; i++) box(shelves, 5.2 + i * 1.2, 1.51, 2.57, .06, 3.02, .46, M.walnut);
  for (let i = 0; i <= 6; i++) box(shelves, 7.6, .17 + i * .47, 2.56, 4.84, .055, .5, M.walnut);
  const spines = new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial({ roughness: .8 }), 4*6*14);
  const transform = new THREE.Matrix4();
  for (let n = 0; n < spines.count; n++) {
    const h = .27 + bookRnd() * .12;
    transform.makeScale(.063 + bookRnd() * .012, h, .25).setPosition(
      5.29 + Math.floor(n / 84) * 1.2 + (n % 14) * .078,
      .2 + Math.floor(n / 14) % 6 * .47 + h / 2, 2.61);
    spines.setMatrixAt(n, transform);
    spines.setColorAt(n, new THREE.Color(bookColours[Math.floor(bookRnd()*bookColours.length)]));
  }
  shelves.add(spines);
  box(shelves, 9.48, .42, 4.1, .82, .84, 1.77, M.walnutDark);
  box(shelves, 9.48, .87, 4.1, 1, .08, 1.95, M.marble);
  box(shelves, 9.34, .94, 4.4, .45, .05, .6, M.leather, .15);
  box(shelves, 7.6, 3.4, 5.2, 2.2, 1.2, .24, M.walnut);
  box(shelves, 7.6, 3.96, 3.1, 4.5, .04, .12, SHARED.bulb, 0, false);
  mergeStatic(shelves, null, []);
  shelves.position.set(18.1, 0, -4.5);
  shelves.rotation.y = -Math.PI/2;
  board(12.75, 3.22, 3.1, -Math.PI/2, "المكتبة العامة", 2.05, upper);
  board(15.72, 3.46, 3.1, -Math.PI/2, "المكتبة العامة", 3.27, upper);
  box(upper, 0, 2, .12, 5.75, 4, .04, M.slats);
  board(.42, 3.46, .22, 0, "مكتب الدكتور محمد  ⟶", 2.15, upper);
  board(.42, 2.92, .22, 0, "الطابق الأول", 2.15, upper);
  board(.42, 2.28, .22, 0, "الامتحانات  ⟶", 2.15, upper);
  board(.42, 1.65, .22, 0, "مكتب المشرف  ⟶", 2.15, upper);
  board(.42, 1.05, .22, 0, "⟵  مكتب المحاضِرة", 2.15, upper);
  board(.42, .45, .22, 0, "⟵  البحوث والشهادات", 2.15, upper);
  board(-13, 2.15, 5.84, Math.PI, "الدرج · الطابق الأرضي", 3.2, upper);
  // Keep each door separate from the wall batches for touch picking.
  const liftDoors: THREE.Group[] = [];
  function buildLift(parent:THREE.Group, floor:number) {
    const landing=liftLandings[floor];
    const frame = new THREE.Group();
    parent.add(frame);
    liftDoors[floor]=frame;
    const steel=mat("#9daab3",.36,.55);
    box(frame,0,1.77,.02,3.18,3.54,.06,M.navyWall);
    for(const side of [-1,1]){
      box(frame,side*.52,1.38,.065,1.025,2.74,.036,steel);
      box(frame,side*.92,1.38,.088,.035,2.72,.012,brass(),0,false);
      box(frame,side*1.10,1.4,.085,.13,2.8,.12,brass());
      box(frame,side*1.51,1.76,.07,.04,3.5,.04,SHARED.cove,0,false);
    }
    box(frame,0,2.8,.085,2.32,.1,.12,brass());
    box(frame,0,2.72,.13,2.04,.036,.026,SHARED.bulb,0,false);
    box(frame,0,.035,.1,2.3,.07,.13,brass());
    board(0,3.18,.12,0,["المصعد · الأرضي","المصعد · الأول","المصعد · الثاني"][floor],2.62,frame);
    box(frame,1.32,1.36,.085,.245,.65,.08,blackMetal());
    for(const side of [-1,1]){
      for(const arm of [-1,1]){
        const arrow=box(frame,1.32+arm*.035,1.36+side*.145,.135,.105,.026,.012,SHARED.bulb,0,false);
        arrow.rotation.z=-arm*side*Math.PI/4;
      }
    }
    mergeStatic(frame,null,[]);
    frame.position.set(landing.x,0,landing.z);
    frame.rotation.y=landing.rotation;
  }
  buildLift(root,0);
  buildLift(upper,1);
  const advisorSigns: THREE.MeshStandardMaterial[] = [];
  const advisorSignMeshes: THREE.Object3D[] = [];
  let advisorLabel = "مكتب مشرف البرنامج";
  for (const { x, z, w, d, id } of upperDesks) {
    windowUnit(x + Math.sign(x)*3.79, -3.5, -Math.sign(x)*Math.PI/2, 2.6, 2.65, upper);
    const name = faculty.find(p => p.id === id)!.role;
    box(upper, x, 3.4, 0, 2, 1.2, .2, M.walnut);
    const door = board(x, 3.25, .16, 0, name, 2.35, upper);
    const doorGroup = upper.children[upper.children.length - 1];
    const back = board(x, 2.45, -6.8, 0, name, 3.5, upper);
    const backGroup = upper.children[upper.children.length - 1];
    if (id === "advisor") {
      advisorSigns.push(door, back);
      advisorSignMeshes.push(doorGroup, backGroup);
    }
    for (const side of [-1, 1]) {
      box(upper, x + side, 1.4, 0, .12, 2.8, .32, M.walnut);
      box(upper, x + side*2.8, 2, -6.84, 1.7, 4, .12, M.slats);
      box(upper, x + side*1.6, 3.98, -3.6, .08, .04, 5, SHARED.bulb, 0, false);
    }
    box(upper, x, .015, -2.6, 3.8, .03, 3.8, M.carpet, 0, false);
    box(upper, x, .44, z, w-.16, .88, d-.1, M.walnutDark);
    box(upper, x, .91, z, w, .08, d, M.marble);
    box(upper, x, .98, z, 1, .04, .55, SHARED.deskInset);
    box(upper, x-.95, 1.18, z, .68, .44, .05, M.navy);
    box(upper, x+.8, .99, z, .32, .08, .45, M.leather);
  }
  // A single low-poly style and a shared official seal keep all eleven
  // ornaments small. The facing logo is planar, never stretched onto a sphere.
  const orbGeometry = new THREE.SphereGeometry(.145, 14, 10);
  const orbitSealGeometry = new THREE.PlaneGeometry(.195, .195);
  const orbBaseGeometry = new THREE.CylinderGeometry(.11, .135, .038, 12);
  sharedGeometries.add(orbGeometry).add(orbitSealGeometry).add(orbBaseGeometry);
  const orbMaterial = new THREE.MeshStandardMaterial({
    color: "#b9e6ff", transparent:true, opacity:.26, depthWrite:false, roughness:.09, metalness:.12,
  });
  const addBrandLamp = (parent: THREE.Object3D, x: number, y: number, z: number) => {
    const stand = new THREE.Mesh(orbBaseGeometry, brass());
    stand.position.set(x, y + .019, z);
    parent.add(stand);
    const ornament = new THREE.Group();
    ornament.position.set(x, y + .038 + .145, z);
    ornament.add(new THREE.Mesh(orbGeometry, orbMaterial));
    const front = new THREE.Mesh(orbitSealGeometry, academySeal);
    front.position.z = .005;
    const back = new THREE.Mesh(orbitSealGeometry, academySeal);
    back.position.z = -.005;
    back.rotation.y = Math.PI;
    ornament.add(front, back);
    parent.add(ornament);
    brandOrbs.push(ornament);
  };
  addBrandLamp(rootZones.lobby, -2.35, 1.11, 3.95);
  addBrandLamp(rootZones.admissions, 13.6, .8, -11.5);
  addBrandLamp(rootZones.admissions, 16.4, .8, -11.5);
  addBrandLamp(rootZones.supervisors, 3.4, .79, -9.3);
  addBrandLamp(rootZones.supervisors, 6.6, .79, -9.3);
  addBrandLamp(rootZones.administration, -3.6, .8, -11.7);
  addBrandLamp(rootZones.support, -13.03, .79, -9.86);
  // The table is in the rotated library group. Use its local coordinates
  // after batching, so the lamp inherits the same transform as its support.
  addBrandLamp(shelves, 9.56, .91, 3.7);
  for (const { x, z } of upperDesks) addBrandLamp(upper, x + 1.18, .95, z + .13);
  mergeStatic(upper, null, [roof, shelves, directorShell, liftDoors[1], ...advisorSignMeshes, ...brandOrbs]);

  // Lazy-mount Dr. Mohammad's batched 3D office inside Floor 1 only when Floor 1 is visited.
  let directorMountStarted = false;
  let directorGroupDispose: (() => void) | null = null;
  let directorFigureDispose: (() => void) | null = null;
  const directorZoneGroup = new THREE.Group();
  directorZoneGroup.name = "director-office-mounted";
  directorZoneGroup.position.set(DIRECTOR_OFFICE_WORLD.x, 0, DIRECTOR_OFFICE_WORLD.z);
  directorZoneGroup.rotation.y = Math.PI;
  upper.add(directorZoneGroup);
  const ensureDirectorOffice = () => {
    if (directorMountStarted || disposed) return;
    directorMountStarted = true;
    canvas.dataset.directorOffice = "loading";
    void Promise.all([
      import("./director-office-scene"),
      import("./director-office-display"),
    ]).then(([office, display]) => {
      if (disposed) return;
      const mounted = office.createDirectorOfficeGroup(
        (label, id) => (id === "entry" ? null : plaqueTexture(label)),
        { deskLabel: "الدكتور محمد" },
      );
      directorGroupDispose = mounted.dispose;
      directorZoneGroup.add(mounted.group);
      directorShell.visible = false;
      canvas.dataset.directorOffice = "ready";
      void display.loadDirectorFigure(assetAbort.signal).then((model) => {
        if (disposed) { model.dispose(); return; }
        directorFigureDispose = model.dispose;
        directorZoneGroup.add(model.root);
      }).catch(() => {
        if (!disposed) {
          canvas.dataset.directorFigure = "unavailable";
        }
      });
    }).catch(() => {
      if (!disposed) {
        canvas.dataset.directorOffice = "degraded";
      }
    });
  };

  // Generic points of light identify offices with tasks without exposing details.
  const students:{student:Figure;side:number}[]=[];
  const annex = new THREE.Group();
  annex.visible = false;
  scene.add(annex);
  // Sliding doors are mounted eagerly. Only the structural group signals a built floor.
  const shell = new THREE.Group();
  const annexCeiling = new THREE.Group();
  let floorDrawn=false, wallsDrawn=false;
  const buildAnnex = () => {
    if (shell.parent === annex) return;
    annex.add(shell,annexCeiling);
    buildLift(annex,2);
    const slab=box(annex,0,-.1,0,32,.2,18,M.parquet);
    slab.onAfterRender=()=>{floorDrawn=true;};
    box(annexCeiling,0,4.1,0,32.16,.2,18.16,M.ceiling,0,false);
    for(const z of [-1.76,1.76]){
      box(annexCeiling,0,3.94,z,32,.12,.24,M.trim,0,false);
      box(annexCeiling,0,3.87,z,32,.03,.09,SHARED.cove,0,false);
      box(shell,0,.035,z,32,.015,.06,brass(),0,false);
    }
    for(const x of [-14,-10,-6,-2,2,6,10,14]){
      box(annexCeiling,x,3.93,0,.32,.09,2.7,M.walnutDark,0,false);
      box(annexCeiling,x,3.87,0,.2,.04,2.5,SHARED.bulb,0,false);
    }
    box(shell,0,.015,0,32,.03,3.9,M.marbleFloor);
    for(const w of hallWalls) {
      if(w.id==="east")continue; // glazed garden end, with a solid collision rail
      const end=Math.abs(w.z)===9;
      box(shell,end?0:w.x,2,w.z,end?32:w.w,4,w.d,end?M.navyWall:M.plasterWarm);
      box(shell,end?0:w.x,.1,w.z,(end?32:w.w)+.05,.2,w.d+.05,M.walnutDark);
      box(shell,end?0:w.x,3.7,w.z,(end?32:w.w)+.06,.055,w.d+.06,SHARED.cove,0,false);
    }
    for (const [i,h] of halls.slice(0,8).entries()) {
      const {x,z}=h.position, s=Math.sign(z), angle=s<0?0:Math.PI;
      box(shell,x,3.39,2*s,2.52,1.22,.24,M.walnutDark);
      for(const edge of [-1,1]){
        box(shell,x+edge*1.16,1.4,2*s,.13,2.8,.25,M.walnutDark);
        box(shell,x+edge*1.16,1.4,1.86*s,.04,2.8,.025,brass(),0,false);
        box(annexCeiling,x+edge*1.8,3.92,z,3,.12,.38,M.trim,0,false);
        box(annexCeiling,x+edge*1.8,3.84,z,2.75,.045,.19,SHARED.bulb,0,false);
      }
      box(shell,x,.04,2*s,2.25,.025,.28,brass(),0,false);
      board(x,3.41,1.84*s,angle,h.role,2.2,annex);
      box(shell,x,.02,z,6.9,.04,5.5,M.carpet,0,false);
      if (h.id === "meetings") {
        // Dedicated north-wall presentation screen (front face matches MEETING_SCREEN_CORNERS at z=-8.72).
        box(shell,x,2.26,-8.79,4.96,2.52,0.08,M.walnutDark);
        box(shell,x,3.535,-8.74,5.00,0.035,0.03,brass(),0,false);
        box(shell,x,0.985,-8.74,5.00,0.035,0.03,brass(),0,false);
        box(shell,x,2.26,-8.74,4.76,2.32,0.04,M.navy,0,false);
        for (const side of [-1,1]) {
          for (const dx of [2.82,3.08,3.34]) {
            box(shell,x+side*dx,2.02,-8.84,0.09,3.35,0.07,M.walnut,0,false);
          }
          box(shell,x+side*3.56,2.35,-8.74,0.09,0.9,0.12,SHARED.bulb,0,false);
        }
        // Room plaque sits above the display frame so it never obscures the screen.
        board(x,3.74,-8.72,0,h.role,2.1,annex);
        // Low walnut + marble media credenza underneath the display.
        box(shell,x,0.31,-8.40,4.30,0.62,0.56,M.walnut);
        box(shell,x,0.64,-8.40,4.38,0.05,0.62,M.marble);
        // Central executive conference table.
        box(shell,x,0.74,-5.65,1.92,0.08,2.92,M.walnut);
        box(shell,x,0.788,-5.65,1.16,0.016,2.28,M.leather,0,false);
        for (const side of [-1,1]) {
          box(shell,x+side*0.60,0.788,-5.65,0.025,0.012,2.30,brass(),0,false);
        }
        for (const pz of [-6.45,-4.85]) {
          box(shell,x,0.35,pz,0.62,0.70,0.34,M.walnutDark);
          box(shell,x,0.025,pz,0.72,0.05,0.44,brass(),0,false);
        }
        // Conference hub puck and agenda folios on the table.
        cyl(shell,x,0.808,-5.65,0.16,0.18,0.035,M.walnutDark);
        cyl(shell,x,0.827,-5.65,0.09,0.09,0.008,brass());
        for (const side of [-1,1]) {
          for (const fz of [-6.35,-4.95]) {
            box(shell,x+side*0.72,0.795,fz,0.28,0.016,0.21,side<0?M.ivory:M.navy,0,false);
          }
        }
        // Six side conference chairs (three west, three east).
        for (const side of [-1,1]) {
          const cx = x + side * 1.38;
          for (const cz of [-6.55,-5.65,-4.75]) {
            box(shell,cx,0.20,cz,0.12,0.40,0.12,M.walnutDark,0,false);
            box(shell,cx,0.03,cz,0.46,0.04,0.46,M.walnutDark,0,false);
            box(shell,cx,0.45,cz,0.52,0.08,0.50,M.velvet,0,false);
            box(shell,cx+side*0.24,0.78,cz,0.09,0.58,0.50,M.velvet,0,false);
            for (const arm of [-0.24,0.24]) {
              box(shell,cx+side*0.02,0.63,cz+arm,0.44,0.05,0.06,M.walnut,0,false);
            }
          }
        }
        // South head chair positioned behind Seat 0's eye (z=-3.50) so it never clips the camera.
        box(shell,x,0.20,-3.58,0.12,0.40,0.12,M.walnutDark,0,false);
        box(shell,x,0.03,-3.58,0.48,0.04,0.48,M.walnutDark,0,false);
        box(shell,x,0.45,-3.58,0.54,0.08,0.50,M.velvet,0,false);
        box(shell,x,0.78,-3.32,0.54,0.58,0.09,M.velvet,0,false);
        for (const arm of [-0.26,0.26]) {
          box(shell,x+arm,0.63,-3.56,0.06,0.05,0.44,M.walnut,0,false);
        }
        continue;
      }
      box(shell,x,.49,s*7.55,3.9,.98,1,M.walnut);
      box(shell,x,1,s*7.55,4,.08,1.14,M.marble);
      box(shell,x,2.45,8.83*s,5.8,2.6,.08,M.walnutDark);
      box(shell,x,2.45,8.76*s,5.6,2.4,.08,i%2?M.navy:SHARED.deskInset);
      board(x,2.5,s*8.66,angle,h.role,3.8,annex);
      for (const side of [-1,1]) {
        const a=x+side*2.7;
        if(i<2){
          // Three separate workstations on each side, within the seat colliders.
          for(let n=-1;n<=1;n++){
            const row=z+n*1.03;
            box(shell,a,.4,row-.31*s,1.25,.07,.34,M.walnut);
            box(shell,a,.69,row-.31*s,1.25,.55,.08,M.velvet);
            box(shell,a,.35,row,1.24,.17,.51,M.velvet);
            box(shell,a,.18,row,1.08,.34,.43,M.walnutDark);
            box(shell,a,.81,row+.38*s,1.32,.065,.32,M.walnut);
            for(const leg of [-.54,.54])box(shell,a+leg,.4,row+.38*s,.055,.8,.07,M.walnutDark);
            box(shell,a,.853,row+.38*s,.34,.018,.24,M.ivory,0,false);
          }
          continue;
        }
        box(shell,a,.32,z,1.28,.64,3,M.walnutDark);
        box(shell,a,.7,z,1.31,.15,3,i%2?M.velvet:M.leather);
        box(shell,a+.57*side,1,z,.19,.8,3,M.velvet);
        if (i===2 || i===6) {
          for(let n=0;n<4;n++) {
            box(shell,a+.95*side,1.35+n*.42,z,.54,.045,3,M.walnut);
            for(let k=0;k<20;k++) box(shell,a+.93*side,1.54+n*.42,z-1.39+k*.145,.32,.28+bookRnd()*.08,.132,[M.navy,M.leather,M.ivory,M.velvet][k%4]);
          }
        }
        box(shell,a,3.35,s*8.66,.09,1,.13,SHARED.bulb,0,false);
      }
    }
    // West reading vestibule connects the lift corridor to the live room.
    box(shell,-17.7,-.10,0,3.5,.2,4,M.parquet);
    box(annexCeiling,-17.7,4.1,0,3.5,.2,4,M.ceiling);
    box(annexCeiling,-17.7,3.92,0,2,.09,.32,SHARED.bulb);
    box(shell,-16,3.39,0,.24,1.22,2.52,M.walnutDark);
    board(-15.84,3.39,0,Math.PI/2,"قاعة المذاكرة",2.24,annex);
    box(shell,-19.2,2,0,.12,1.4,3.65,M.navy);
    board(-19.1,2,0,Math.PI/2,"قاعة المذاكرة",3.28,annex);
    for(const side of [-1,1]){
      box(shell,-16,1.4,side*1.16,.22,2.8,.13,M.walnutDark);
      box(shell,-15.87,1.4,side*1.16,.025,2.8,.04,brass());
      for(let n=0;n<4;n++){
        box(shell,-17.85,.62+n*.52,side*1.8,2.45,.06,.3,M.walnut);
        for(let j=0;j<15;j++)box(shell,-18.93+j*.15,.84+n*.52,side*1.79,.13,.37,.25,[M.navy,M.leather,M.ivory][(n+j)%3]);
      }
    }
    if(!small && !motionPreference.matches){
      for(const side of [-1,1]){
        const student=makeFigure();
        annex.add(student.group);
        students.push({student,side});
        void attachCharacter(student,CAMPUS_VISITOR_MODEL,{scale:side>0?.92:1,tint:side>0?"#875e44":"#37565e"}).catch(()=>{student.group.visible=false;});
      }
    }
    box(shell,17.5,-.1,0,3.1,.2,4,M.walnut);
    box(shell,19, .5,0,.12,1,4,M.walnut);
    plane(annex,19.25,2.2,0,9,5,gardenMat(),-Math.PI/2);
    for(const z of [-1.42,1.42]) {
      cyl(shell,18.45,.35,z,.35,.26,.7,SHARED.vase);
      for(let j=0;j<8;j++) {
        const f=box(shell,18.45+Math.sin(j)*.22,1,z+Math.cos(j)*.22,.14,.85,.13,SHARED.deskInset);
        f.rotation.z=Math.sin(j)*.5;
      }
    }
    mergeStatic(annexCeiling,null,[]);
    mergeStatic(shell,null,[]);
    for(const part of shell.children){
      if(part instanceof THREE.Mesh && (part.material===M.plasterWarm || part.material===M.navyWall)){
        part.onAfterRender=()=>{wallsDrawn=true;};
      }
    }
  };
  const sliding = [...DOOR_CENTRES.map(x=>({x,z:-2,parent:root})),...[-12,-4,4,12].map(x=>({x,z:0,parent:upper})),...halls.slice(0,8).map(h=>({x:h.position.x,z:Math.sign(h.position.z)*2,parent:annex}))].flatMap(({x,z,parent})=>
    [-1,1].map(sign=>{
      const panel = new THREE.Group();
      parent.add(panel);
      box(panel,0,1.39,0,1.1,2.78,.055,M.walnut,0,false);
      box(panel,0,1.7,0,.84,1.52,.07,SHARED.deskInset,0,false);
      box(panel,-sign*.4,1.1,0,.05,.42,.125,brass(),0,false);
      panel.position.set(x+sign*.55,0,z);
      return {panel,x,z,sign,parent, collider:{id:"sliding-panel",x:panel.position.x,z,w:1.12,d:.17}};
    }));
  const taskLight = new THREE.MeshBasicMaterial({ color: "#63ffcf", toneMapped: false });
  const taskMarkers = directory.map(person => {
    const up = faculty.includes(person);
    const entry = CAMPUS_ROOMS.find(r => r.id === person.room)!.arrival;
    const marker = new THREE.Mesh(new THREE.SphereGeometry(.105, 12, 8), taskLight);
    marker.visible = false;
    const x = up ? person.position.x : entry.x;
    if (up) marker.position.set(x + 1.48, 3.25, .27);
    else if (person.room === "lobby") marker.position.set(0, 2.18, 3.7);
    else marker.position.set(x + (person.position.x < x ? -1.18 : 1.18), 2.7, -1.72);
    (up ? upper : root).add(marker);
    return { id: person.id, marker };
  });
  const staffFigures = directory.map((person) => {
    const parent = faculty.includes(person) ? upper : rootZones[person.room];
    const figure = makeFigure();
    figure.group.position.set(person.position.x, 0, person.position.z);
    figure.group.rotation.y = person.facing;
    parent.add(figure.group);
    // A brass floor inlay, not a game ring, marks a staffed desk.
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.56, 0.6, 44),
      new THREE.MeshStandardMaterial({ color: BRASS, roughness: 0.3, metalness: 0.8 }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(person.position.x, 0.038, person.position.z);
    ring.receiveShadow = true;
    parent.add(ring);
    return { person, figure };
  });
  const officeLabels = staffFigures.filter(({person})=>['advisor','academic-supervisor','administration','lecturer'].includes(person.id)).map(({person,figure})=>{
    const sprite=new THREE.Sprite(new THREE.SpriteMaterial({transparent:true,depthWrite:false}))
    sprite.scale.set(1.85,.36,1)
    sprite.position.set(person.position.x,2.18,person.position.z)
    sprite.visible=false
    figure.group.parent!.add(sprite)
    return {id:person.id,sprite,label:''}
  })
  let neutralAdvisor = false;
  const advisorPerson = faculty.find(person => person.id === "advisor")!;
  const advisorMarker = fallbackPerson(null, "#29455a", "#7297a8");
  advisorMarker.position.set(advisorPerson.position.x, 0, advisorPerson.position.z);
  advisorMarker.rotation.y = advisorPerson.facing;
  advisorMarker.visible = false;
  upper.add(advisorMarker);
  const player = makeFigure();
  player.group.rotation.y = Math.PI;
  scene.add(player.group);

  type Gltf = Awaited<ReturnType<GLTFLoader["loadAsync"]>>;
  const cache = new Map<string, Promise<Gltf | null>>();
  const exhaustedModels = new Set<string>();
  const visitorFile = `${CAMPUS_VISITOR_MODEL}.glb`;
  const characterRequests = new Map<string, number>();
  const readModel = async (name: string): Promise<Gltf | null> => {
    const character = name === CAMPUS_VISITOR_MODEL || name === CAMPUS_RECEPTIONIST_MODEL || name === CAMPUS_STAFF_MODEL;
    const file = `${name}.glb`;
    for (let attempt = 0; !disposed; attempt++) {
      const number = characterRequests.get(name) ?? 0;
      if (character) characterRequests.set(name, number + 1);
      try {
        const model = await loadCampusCharacterAsset(base, name, number,
          (binary, folder) => loader.parseAsync(binary, folder),
          late => late.scenes.forEach(releaseMeshes),
          { signal: assetAbort.signal, ...(character ? {} : { transferMs: 30000, decodeMs: 20000 }) });
        if (character) {
          const clips = new Set(model.animations.map(clip => clip.name));
          if (!clips.has("Idle") || !clips.has(name === CAMPUS_VISITOR_MODEL ? "Walk" : "Talk with gestures")) {
            model.scenes.forEach(releaseMeshes);
            throw new Error("Campus character rig is missing its required animation");
          }
        }
        exhaustedModels.delete(name);
        if (!disposed) return model;
        model.scenes.forEach(releaseMeshes);
        return null;
      } catch (error) {
        if (disposed) return null;
        // Never log URLs, response bodies or arbitrary decoder errors.
        const status = (error as { response?: { status?: number } } | null)?.response?.status;
        const reason = typeof status === "number" ? "http-" + status :
          error instanceof DOMException && error.name === "TimeoutError" ? "timeout" :
          navigator.onLine === false ? "offline" : error instanceof SyntaxError ? "parse" : "load";
        console.warn("[campus] model unavailable", file, reason, attempt + 1);
        if (attempt >= (character ? 2 : 1)) {
          exhaustedModels.add(name);
          assetFailures = recordAssetFailure(assetFailures, file);
          return null;
        }
        await new Promise(resolve => setTimeout(resolve, 350 * 2 ** attempt));
      }
    }
    return null;
  };
  const loadModel = (name: string): Promise<Gltf | null> => {
    const existing = cache.get(name);
    if (existing) return existing;
    const pending = readModel(name);
    cache.set(name, pending);
    return pending;
  };
  const dress = (obj: THREE.Object3D, shadow = true, skinned = false) => {
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = shadow;
        mesh.receiveShadow = true;
        // Furniture culls normally; only skinned people opt out, because
        // their bind-pose bounds do not follow the animation.
        mesh.frustumCulled = !skinned;
      }
    });
  };

  const attachingFigures = new WeakMap<Figure, Promise<void>>();
  /** Attach only the selected rig; the office remains usable if it is unavailable. */
  const attachCharacter = (
    figure: Figure, model: string,
    opts: { scale?: number; tint?: string; hair?: string; blouse?: string; envMapIntensity?: number } = {},
  ): Promise<void> => {
    if (figure.mixer) return Promise.resolve();
    const existing = attachingFigures.get(figure);
    if (existing) return existing;
    const task = (async () => {
      const gltf = await loadModel(model);
      if (disposed || !gltf || figure.mixer) return;
      const obj = cloneSkinned(gltf.scene);
      obj.scale.setScalar(opts.scale ?? 1);
      dress(obj, true, true);
      obj.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const wasArray = Array.isArray(mesh.material);
        const materials = wasArray ? (mesh.material as THREE.Material[]) : [mesh.material as THREE.Material];
        const tinted = materials.map((m) => {
          const c = (m as THREE.MeshStandardMaterial).clone();
          if (opts.tint && /suit|jacket|trousers|outfit/i.test(c.name)) c.color = new THREE.Color(opts.tint);
          if (opts.hair && /^hair$/i.test(c.name)) c.color = new THREE.Color(opts.hair);
          if (opts.blouse && /blouse/i.test(c.name)) c.color = new THREE.Color(opts.blouse);
          if (/^(skin|mouth)$/i.test(c.name)) {
            if (c.roughness >= 0.99 || Number.isNaN(c.roughness)) c.roughness = 0.64;
            c.envMapIntensity = opts.envMapIntensity ?? 0.65;
          } else if (/^hair$/i.test(c.name)) {
            c.envMapIntensity = opts.envMapIntensity ?? 0.65;
          } else if (/suit|jacket|trousers|outfit|blouse/i.test(c.name)) {
            c.envMapIntensity = opts.envMapIntensity ?? 0.48;
          }
          return c;
        });
        mesh.material = wasArray ? tinted : tinted[0];
      });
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
    })().finally(() => { attachingFigures.delete(figure); });
    attachingFigures.set(figure, task);
    return task;
  };

  const attachVisitor = async () => {
    try {
      await attachCharacter(player, CAMPUS_VISITOR_MODEL, characterLook("visitor"));
    } catch {
      if (disposed) return;
      assetFailures = recordAssetFailure(assetFailures, visitorFile);
      console.warn("[campus] model unavailable", visitorFile, "attach");
      const mixer = player.mixer;
      if (mixer) {
        mixer.stopAllAction();
        mixer.uncacheRoot(mixer.getRoot());
        const idx = mixers.indexOf(mixer);
        if (idx >= 0) mixers.splice(idx, 1);
      }
      releaseMeshes(player.group);
      player.group.clear();
      player.actions.clear();
      player.mixer = null;
    }
    if (disposed) return;
    canvas.dataset.visitor = player.mixer ? "ready" : "hidden";
    if (player.mixer) {
      exhaustedModels.delete(CAMPUS_VISITOR_MODEL);
      assetFailures = assetFailures.filter(file => file !== visitorFile);
    } else if (!exhaustedModels.has(CAMPUS_VISITOR_MODEL)) {
      cache.delete(CAMPUS_VISITOR_MODEL);
    }
  };
  const publishCharacters = () => {
    canvas.dataset.characters = [
      ...(player.mixer ? ["visitor"] : []),
      ...staffFigures.filter(({person, figure}) => !!figure.mixer &&
        (person.id !== "advisor" || !neutralAdvisor)).map(({person}) => person.id),
    ].join(",");
    const anyStaffMissing = staffFigures.some(
      ({ person, figure }) => defaultStaffModel(person.id) === CAMPUS_STAFF_MODEL && !figure.mixer,
    );
    canvas.dataset.staff = !anyStaffMissing
      ? "ready"
      : exhaustedModels.has(CAMPUS_STAFF_MODEL)
        ? "degraded"
        : "loading";
  };
  let staffLoadInFlight: Promise<void> | undefined;
  const attachStaff = async (model: string, filter?: (person: typeof directory[number]) => boolean) => {
    let incomplete = false;
    for (const { person, figure } of staffFigures) {
      if (disposed || defaultStaffModel(person.id) !== model || figure.mixer) continue;
      if (filter && !filter(person)) continue;
      try {
        await attachCharacter(figure, model, characterLook(person.id));
      } catch {
        console.warn("[campus] model unavailable", model + ".glb", "attach");
      }
      if (!figure.mixer) incomplete = true;
    }
    if (disposed) return;
    const file = model + ".glb";
    const anyMissing = staffFigures.some(({ person, figure }) => defaultStaffModel(person.id) === model && !figure.mixer);
    if (incomplete) {
      if (!exhaustedModels.has(model)) cache.delete(model);
      assetFailures = recordAssetFailure(assetFailures, file);
    } else if (!anyMissing) {
      exhaustedModels.delete(model);
      assetFailures = assetFailures.filter(failed => failed !== file);
    }
    publishCharacters();
  };
  const ensureFloorStaff = (up: boolean): Promise<void> => {
    if (disposed || exhaustedModels.has(CAMPUS_STAFF_MODEL)) return Promise.resolve();
    const isFloor = (person: typeof directory[number]) => faculty.includes(person) === up;
    if (!staffFigures.some(({ person, figure }) => defaultStaffModel(person.id) === CAMPUS_STAFF_MODEL && isFloor(person) && !figure.mixer)) {
      return Promise.resolve();
    }
    return attachStaff(CAMPUS_STAFF_MODEL, isFloor).then(() => {
      if (!disposed) publishDegraded();
    });
  };
  const loadDeferredStaff = async () => {
    if (disposed || staffLoadInFlight) return staffLoadInFlight;
    staffLoadInFlight = (async () => {
      // Yield one frame so the entrance hall paints and responds immediately.
      await new Promise(resolve => setTimeout(resolve, 0));
      if (disposed) return;
      await attachStaff(CAMPUS_STAFF_MODEL, person => !faculty.includes(person));
      if (disposed || exhaustedModels.has(CAMPUS_STAFF_MODEL)) {
        if (!disposed) { publishCharacters(); publishDegraded(); }
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 0));
      if (disposed) return;
      await attachStaff(CAMPUS_STAFF_MODEL, person => faculty.includes(person));
      if (!disposed) publishDegraded();
    })().finally(() => { staffLoadInFlight = undefined; });
    return staffLoadInFlight;
  };
  const failedFurniture = new Set<string>();
  const placedFurniture = new Set<string>();
  const loadFurniture = async (onlyModels?: Set<string>) => {
    const byModel = new Map<string, Placement[]>();
    for (const p of placements) {
      if (placedFurniture.has(p.model)) continue;
      if (onlyModels && !onlyModels.has(p.model)) continue;
      byModel.set(p.model, [...(byModel.get(p.model) ?? []), p]);
    }
    const queue = [...byModel];
    let next = 0;
    const worker = async () => {
      while (next < queue.length && !disposed) {
        const [model, list] = queue[next++];
        const gltf = await loadModel(model);
        if (disposed) continue;
        if (!gltf) {
          failedFurniture.add(model);
          exhaustedModels.add(model);
          assetFailures = recordAssetFailure(assetFailures, `${model}.glb`);
          continue;
        }
        failedFurniture.delete(model);
        exhaustedModels.delete(model);
        assetFailures = assetFailures.filter(file => file !== `${model}.glb`);
        if (placedFurniture.has(model)) continue;
        placedFurniture.add(model);
        for (const p of list) {
          const obj = gltf.scene.clone(true);
          obj.position.set(p.x, p.y ?? 0, p.z);
          obj.rotation.y = p.ry ?? 0;
          obj.scale.setScalar(p.s ?? 1);
          dress(obj, !["chandelier", "pendant", "plant"].includes(model));
          const zone = zoneAt(p.x, p.z);
          (model === "chandelier" || model === "pendant" ? ceilingZones[zone] : rootZones[zone]).add(obj);
          if (model === "plant") detailObjects.push(obj);
        }
      }
    };
    const concurrency = small ? [worker()] : [worker(), worker()];
    await Promise.all(concurrency);
    if (!disposed) publishDegraded();
  };
  let recovering: Promise<void> | undefined;
  const retryCharacters = () => {
    if (disposed) return Promise.resolve();
    if (!recovering) {
      recovering = (async () => {
        const retryVisitor = assetFailures.includes(visitorFile);
        const retryReception = assetFailures.includes(CAMPUS_RECEPTIONIST_MODEL + ".glb");
        const retryStaff = assetFailures.includes(CAMPUS_STAFF_MODEL + ".glb");
        if (retryVisitor) {
          exhaustedModels.delete(CAMPUS_VISITOR_MODEL);
          cache.delete(CAMPUS_VISITOR_MODEL);
        }
        if (retryReception) {
          exhaustedModels.delete(CAMPUS_RECEPTIONIST_MODEL);
          cache.delete(CAMPUS_RECEPTIONIST_MODEL);
        }
        if (retryStaff) {
          exhaustedModels.delete(CAMPUS_STAFF_MODEL);
          cache.delete(CAMPUS_STAFF_MODEL);
        }
        for (const m of failedFurniture) {
          exhaustedModels.delete(m);
          cache.delete(m);
        }
        await Promise.all([
          retryVisitor ? attachVisitor() : Promise.resolve(),
          retryReception ? attachStaff(CAMPUS_RECEPTIONIST_MODEL) : Promise.resolve(),
        ]);
        if (retryStaff) await attachStaff(CAMPUS_STAFF_MODEL);
        if (failedFurniture.size) await loadFurniture(new Set(failedFurniture));
        retryFailedTextures();
        if (!disposed) { publishCharacters(); publishDegraded(); }
      })().finally(() => { recovering = undefined; });
    }
    return recovering;
  };
  let raf = 0;
  let contextLost = false;
  const whenReady = (async () => {
    // Paint the active entrance hall as soon as the two entrance rigs are in;
    // defer remaining staff, furniture and night textures until after first frame.
    await Promise.all([attachVisitor(), attachStaff(CAMPUS_RECEPTIONIST_MODEL)]);
    if (disposed) return;
    publishCharacters();
    callbacks.onProgress?.(1);
    publishDegraded();
    // Use the actual camera and visible zones on the very first draw. A
    // whole-scene compile also prepares hidden floors and off-screen assets.
    if (!contextLost) renderFrame(0);
    drawReady = true;
    if (!contextLost && !raf) raf = requestAnimationFrame(animate);
    void loadDeferredStaff()
      .catch(() => {
        if (!disposed) {
          assetFailures = recordAssetFailure(assetFailures, CAMPUS_STAFF_MODEL + ".glb");
          publishDegraded();
        }
      })
      .finally(() => {
        if (disposed) return;
        void loadFurniture().catch(() => {
          if (!disposed) {
            assetFailures = recordAssetFailure(assetFailures, "furniture");
            publishDegraded();
          }
        });
      });
    // One same-origin, non-blocking request, even with every desk visible.
    new THREE.TextureLoader().load("/aact-logo.png", texture => {
      if (disposed) { release(texture); return; }
      texture.colorSpace = THREE.SRGBColorSpace;
      academySeal.map = texture;
      academySeal.opacity = 1;
      academySeal.needsUpdate = true;
      canvas.dataset.academySeal = "ready";
    }, undefined, () => { if (!disposed) canvas.dataset.academySeal = "unavailable"; });
  })();

  /* ---------------------------------------------------------------- */
  /* Movement and the eye-level camera                                 */
  /* ---------------------------------------------------------------- */
  let pos: Vec2 = { ...(options.startAt ?? PLAYER_SPAWN) };
  let yaw = options.startYaw ?? 0;
  let pitch = options.startPitch ?? 0.13;
  let distance = options.startDistance ?? 4.4;
  let overview = false;
  let paused = false;
  let pausedRendered = false;
  let upstairs = false, wing = false;
  let cameraCut = true;
  let currentHall:string|null = null;
  let libraryNear = false;
  let directorZone: "outside" | "door" | "inside" = "outside";
  let stairsNear = false;
  let destination: string | null = null;
  let pathStart: Vec2 | null = null;
  const ribbonTexture = canvasTexture(64, 8, (ctx, w, h) => {
    const glow = ctx.createLinearGradient(0, 0, w, 0);
    glow.addColorStop(0, "rgba(0,133,118,0)");
    glow.addColorStop(.37, "#009c8a");
    glow.addColorStop(.5, "#d7fff0");
    glow.addColorStop(.63, "#009c8a");
    glow.addColorStop(1, "rgba(0,133,118,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
  });
  const ribbon = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(.38, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: ribbonTexture, transparent: true, depthWrite: false, toneMapped: false }),
    96,
  );
  ribbon.count = 0;
  ribbon.frustumCulled = false;
  scene.add(ribbon);
  const updateGuide = () => {
    if (!destination) { ribbon.count = 0; return; }
    if (pathStart && Math.hypot(pos.x-pathStart.x, pos.z-pathStart.z) < .55) return;
    pathStart = { ...pos };
    const path = campusRoute(pos, upstairs, destination, wing);
    const transform = new THREE.Object3D();
    ribbon.count = Math.max(0, Math.min(path.length - 1, ribbon.instanceMatrix.count));
    for (let i = 0; i < ribbon.count; i++) {
      const a = path[i], b = path[i+1];
      transform.position.set((a.x+b.x)/2, .055, (a.z+b.z)/2);
      transform.rotation.y = Math.atan2(b.x-a.x, b.z-a.z);
      transform.scale.z = Math.hypot(b.x-a.x, b.z-a.z) + .03;
      transform.updateMatrix();
      ribbon.setMatrixAt(i, transform.matrix);
    }
    ribbon.instanceMatrix.needsUpdate = true;
  };
  let speaker: typeof directory[number] | undefined;
  const wingCameraWalls = [...hallWalls,...sliding.filter(d=>d.parent===annex).map(d=>d.collider)];
  const walls = () => wing ? wingCameraWalls : upstairs ? upperWalls : CAMERA_COLLIDERS;
  const arrive = (up: boolean, point: Vec2, activity=false, heading=0) => {
    pausedRendered = false;
    meetingSeat = null;
    delete canvas.dataset.meetingSeat;
    wing = activity;
    cameraCut = true;
    frameDesk();
    annex.visible = wing;
    callbacks.onWing?.(wing);
    upstairs = up;
    pathStart = null;
    root.visible = !up;
    upper.visible = up && !wing;
    overview = false;
    pos = { ...point };
    yaw = heading;
    pitch = .13;
    distance = !up && point.z > 7 ? 4.4 : 3.8;
    player.group.rotation.y = Math.PI - yaw;
    const dx=Math.sin(yaw), dz=-Math.cos(yaw);
    const eye = resolveCamera(pos, { x: pos.x-dx*distance-dz*.78, z: pos.z-dz*distance+dx*.78 }, .18, walls());
    camera.position.set(eye.x, 2, eye.z);
    cameraTarget.set(pos.x+dx*2, 1.3, pos.z+dz*2);
    callbacks.onFloor?.(up);
    if (!activity) {
      if (up) ensureDirectorOffice();
      void ensureFloorStaff(up);
    }
  };
  let joystick = { x: 0, y: 0 };
  const keys = new Set<string>();
  let lastNear: string | null = null;
  let lastRoom: CampusRoomId | "corridor" = roomAt(pos);
  player.group.position.set(pos.x, 0, pos.z);
  player.group.rotation.y = Math.PI - yaw;

  const clearKeys = () => keys.clear();
  const onKeyDown = (e: KeyboardEvent) => {
    if (paused || hasNativeKeyChord(e)) return;
    const key = campusMotionKey(e);
    if (!key) return;
    e.preventDefault();
    keys.add(key);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    const key = campusMotionKey(e);
    if (key) keys.delete(key);
  };
  canvas.addEventListener("keydown", onKeyDown);
  canvas.addEventListener("blur", clearKeys);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", clearKeys);

  let liftTap: Vec2 | null=null;
  let dragging: { id: number; x: number; y: number } | null = null;
  const onPointerDown = (e: PointerEvent) => {
    if (!paused && e.pointerType !== "touch") canvas.focus({ preventScroll: true });
    liftTap = !paused && !overview && e.isPrimary && e.button===0 ? {x:e.clientX,z:e.clientY} : null;
    dragging = { id: e.pointerId, x: e.clientX, y: e.clientY };
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic or lost pointer */ }
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging || dragging.id !== e.pointerId) return;
    if(liftTap && Math.hypot(e.clientX-liftTap.x,e.clientY-liftTap.z)>8) liftTap=null;
    yaw -= (e.clientX - dragging.x) * 0.006;
    // Eye level is the point: the camera may rise a little, never to the
    // dollhouse view that made the first preview read as a model.
    pitch = Math.min(0.42, Math.max(-0.05, pitch + (e.clientY - dragging.y) * 0.0035));
    dragging = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e:PointerEvent) => {
    const tap=liftTap && dragging?.id===e.pointerId && Math.hypot(e.clientX-liftTap.x,e.clientY-liftTap.z)<=8;
    dragging=null;
    liftTap=null;
    if (!tap || paused || overview || e.type!=="pointerup") return;
    const floor=wing?2:upstairs?1:0;
    const landing=liftLandings[floor];
    if (Math.hypot(pos.x-landing.x,pos.z-landing.z)>4.5 || (floor===2 && Math.abs(pos.z)>1.9)) return;
    const rect=canvas.getBoundingClientRect();
    scratchPointer.set(2 * (e.clientX - rect.left) / rect.width - 1, 1 - 2 * (e.clientY - rect.top) / rect.height);
    scratchRay.setFromCamera(scratchPointer, camera);
    if (scratchRay.intersectObject(liftDoors[floor], true).length) callbacks.onLift?.();
  };
  const onWheel = (e: WheelEvent) => {
    distance = Math.min(6.5, Math.max(2.8, distance + e.deltaY * 0.008));
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: true });

  const frameDesk = () => {
    if (wing && meetingSeat !== null) {
      camera.fov = camera.aspect < 1.0 ? 70 : camera.aspect < 1.4 ? 60 : 52;
      camera.updateProjectionMatrix();
      return;
    }
    const base = camera.aspect < 0.7 ? (wing ? 78 : 62) : camera.aspect < 1.1 ? 61 : 55;
    // In split view keep the whole desk sign in frame even on narrow panels.
    const split = speaker && canvas.clientWidth < window.innerWidth * .7;
    const desk = split ? THREE.MathUtils.radToDeg(2 * Math.atan(.53 / camera.aspect)) : base;
    camera.fov = Math.max(base, Math.min(92, desk));
    camera.updateProjectionMatrix();
  };
  const applyMeetingSeatCamera = (index: number) => {
    const seat = MEETING_SEATS[index];
    camera.position.set(seat.eye[0], seat.eye[1], seat.eye[2]);
    cameraTarget.set(seat.target[0], seat.target[1], seat.target[2]);
    frameDesk();
    camera.lookAt(cameraTarget);
    camera.updateMatrixWorld(true);
  };
  let bufferWidth=0, bufferHeight=0;
  const resize = () => {
    pausedRendered = false;
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    // setSize rewrites both canvas attributes, even at the same size.
    // setPixelRatio already resizes the backing buffer on DPR changes.
    if (w !== bufferWidth || h !== bufferHeight) {
      renderer.setSize(w, h, false);
      bufferWidth=w;
      bufferHeight=h;
    }
    camera.aspect = w / h;
    frameDesk();
    if (wing && meetingSeat !== null) markMeetingDirty(4);
  };
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  const clock = new THREE.Clock();
  const cameraTarget = new THREE.Vector3(pos.x, 1.5, pos.z - 1);
  const scratchLook = new THREE.Vector3();
  const scratchEye = new THREE.Vector3();
  const scratchDesired = new THREE.Vector3();
  const scratchSpeakerTarget = new THREE.Vector3();
  const scratchPointer = new THREE.Vector2();
  const scratchRay = new THREE.Raycaster();
  camera.position.set(
    pos.x - Math.sin(yaw) * distance, 1.7 + Math.sin(pitch) * distance,
    pos.z + Math.cos(yaw) * distance,
  );
  let idleAfter = 0;
  let guidedLift: {
    elapsed: number;
    cut: ReturnType<typeof createGuidedLift>;
    finish: (ok: boolean) => void;
  } | undefined;
  let frameCount = 0;

  let frameMs = 16;
  let adaptAt = 0;
  const onContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    cancelAnimationFrame(raf);
    raf = 0;
    canvas.dataset.webglContext = "lost";
  };
  const onContextRestored = () => {
    if (disposed) return;
    contextLost = false;
    pausedRendered = false;
    canvas.dataset.webglContext = "restored";
    scene.traverse(obj => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!m) continue;
        m.needsUpdate = true;
        Object.values(m).forEach(v => { if (v instanceof THREE.Texture) v.needsUpdate = true; });
      }
    });
    if (wing && meetingSeat !== null) markMeetingDirty(4);
    if (drawReady && !raf) raf = requestAnimationFrame(animate);
  };
  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);

  function animate() {
    if (disposed || contextLost) return;
    raf = requestAnimationFrame(animate);
    const rawDt = clock.getDelta();
    if (!document.hidden) renderFrame(rawDt);
  }
  function renderFrame(rawDt: number) {
    if (paused && !speaker && !guidedLift && meetingSeat === null) {
      if (pausedRendered) return;
    }
    const dt = Math.min(rawDt, 0.12);
    // Adaptive resolution: a phone that cannot hold the frame drops pixel
    // ratio in steps and earns it back only with real headroom.
    frameMs = frameMs * 0.92 + Math.min(rawDt * 1000, 250) * 0.08;
    if (clock.elapsedTime > adaptAt && rawDt > 0) {
      const ceiling = Math.min(window.devicePixelRatio || 1, small ? 1.5 : 1.75);
      if (frameMs > 26 && pixelRatio > 1) {
        pixelRatio = Math.max(1, pixelRatio - 0.25);
        renderer.setPixelRatio(pixelRatio);
        resize();
        adaptAt = clock.elapsedTime + 2.5;
      } else if (frameMs < 12 && pixelRatio < ceiling) {
        pixelRatio = Math.min(ceiling, pixelRatio + 0.25);
        renderer.setPixelRatio(pixelRatio);
        resize();
        adaptAt = clock.elapsedTime + 4;
      }
    }
    const t = clock.elapsedTime;
    if (guidedLift) {
      const shot = guidedLift;
      shot.elapsed += Math.min(rawDt, .22);
      const frame = shot.cut.frame(shot.elapsed, camera.aspect, walking => {
        playClip(player, walking ? "Walk" : "Idle", .18);
        player.mixer?.update(dt);
      });
      renderer.render(shot.cut.scene, shot.cut.camera);
      canvas.dataset.liftStage = frame.stage;
      canvas.dataset.liftPressed = String(frame.pressed);
      canvas.dataset.liftFloor = String(frame.floor);
      if (frame.done) shot.finish(frame.pressed);
      return;
    }
    const animateBrand = !motionPreference.matches && frameMs < 28 && (!small || pixelRatio > 1);
    for (let i = 0; i < brandOrbs.length; i++) {
      const orb = brandOrbs[i];
      orb.rotation.y = animateBrand ? t * .55 + i : 0;
    }
    if (receptionSeal) receptionSeal.rotation.y = animateBrand ? Math.sin(t * .45) * .045 : 0;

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
      for (let i = 0; i < substeps; i++) pos = stepPosition(pos, world, dt / substeps, wing ? hallSolid : upstairs ? upperSolid : CAMPUS_COLLIDERS);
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
    let activeMixers = 0;
    if(wing)for(const {student,side} of students){
      const phase=(t+44+side*5)%44;
      const along=phase<22?phase:44-phase;
      const x=(along-11)*1.25,z=side*1.08;
      const proximity=Math.hypot(pos.x-x,pos.z-z);
      student.group.visible=!!student.mixer && !motionPreference.matches && proximity>1.1 && proximity<13;
      if(student.group.visible){
        student.group.position.set(x,0,z);
        student.group.rotation.y=phase<22?Math.PI/2:-Math.PI/2;
        playClip(student,"Walk");
        student.mixer!.update(dt);
        activeMixers++;
      }
    }
    const activeHall = wing ? hallAt(pos)?.id ?? null : null;
    if (activeHall !== currentHall) { currentHall = activeHall; callbacks.onHall?.(activeHall); }
    for(const {panel,x,z,sign,parent,collider} of sliding) {
      if(!parent.visible) continue;
      const open = overview || Math.abs(pos.x-x)<2.6 && Math.abs(pos.z-z)<3;
      panel.position.x = THREE.MathUtils.damp(panel.position.x,x+sign*(open?1.74:.55),12,dt);
      collider.x = panel.position.x;
    }
    const browsing = !wing && upstairs && insideLibrary(pos);
    if (browsing !== libraryNear) {
      libraryNear = browsing;
      callbacks.onLibrary?.(browsing);
    }
    const nextDirectorZone: "outside" | "door" | "inside" =
      !wing && upstairs
        ? (insideDirectorOffice(pos) ? "inside" : atDirectorDoor(pos) ? "door" : "outside")
        : "outside";
    if (nextDirectorZone !== directorZone) {
      directorZone = nextDirectorZone;
      if (directorZone !== "outside") ensureDirectorOffice();
      canvas.dataset.directorZone = directorZone;
      callbacks.onDirectorZone?.(directorZone);
    }
    const onLanding = !wing && atStairs(pos, upstairs);
    if (onLanding !== stairsNear) {
      stairsNear = onLanding;
      callbacks.onStairs?.(onLanding);
    }
    ribbon.visible = !paused && !!destination;
    if (ribbon.visible) updateGuide();
    const walk = player.actions.get("Walk");
    if (walk) walk.timeScale = 1.85;
    playClip(player, t < idleAfter ? "Walk" : "Idle");

    const near = wing ? null : (upstairs ? facultyNear(pos) : nearestStaff(pos))?.id ?? null;
    if (near !== lastNear) { lastNear = near; callbacks.onNear(near); }
    const room = upstairs ? (pos.z >= 0 ? "lobby" : "supervisors") : roomAt(pos);
    if (room !== lastRoom) { lastRoom = room; callbacks.onRoom(room); }

    annexCeiling.visible = !overview;
    roof.visible = !overview;
    ceilingGroup.visible = !overview;
    exteriorObjects.forEach((o) => { o.visible = !overview; }); // no black band from above
    if (upstairs && !wing) {
      lobbyLight.position.set(0, 3.1, 2.2);
    } else {
      lobbyLight.position.set(0, 3.1, 6.5);
    }
    const [lightX, lightZ] = upstairs
      ? [pos.x, pos.z < 0 ? Math.min(pos.z - 1.4, -3.2) : pos.z]
      : ROOM_LIGHT_AT[room];
    roomLight.position.x += (lightX - roomLight.position.x) * Math.min(1, dt * 3);
    roomLight.position.z += (lightZ - roomLight.position.z) * Math.min(1, dt * 3);
    const overviewScale = camera.aspect >= 1.2 ? 1 : camera.aspect >= 0.8 ? 1.35 : 1.9;
    const shoulder = 0.78;
    const eyeAt = (offset: number) => ({
      x: pos.x - Math.sin(yaw) * Math.cos(pitch) * distance + Math.cos(yaw) * offset,
      z: pos.z + Math.cos(yaw) * Math.cos(pitch) * distance + Math.sin(yaw) * offset,
    });
    const wanted = eyeAt(shoulder);
    // Collision against every wall, not a fade: the eye is pulled in along
    // its ray before the first partition, feature wall or outer wall.
    const clear = !player.mixer ? pos : upstairs
      ? resolveCamera(pos, wanted, .18, walls())
      : bestCamera(pos, wanted, [eyeAt(-shoulder), eyeAt(0)]);
    if (!upstairs) showZones(pos, yaw, overview, clear);
    else sun.castShadow = !overview;
    // Update only active-floor, visible AnimationMixers so hidden floors cost zero CPU.
    for (const { person, figure } of staffFigures) {
      const onFloor = !wing && (faculty.includes(person) ? upstairs : !upstairs);
      const d = Math.hypot(pos.x - person.position.x, pos.z - person.position.z);
      const inZone = onFloor && (upstairs || overview || currentZones.has(person.room));
      // Distant shown rooms keep architecture/furniture; skinned people
      // (30k triangles each, unculled) appear well before they are readable.
      figure.group.visible = onFloor && (person.id !== "advisor" || !neutralAdvisor) && (overview || d < 15);
      if (!figure.group.visible || !inZone) continue;
      const sameRoom = upstairs ? Math.abs(pos.x - person.position.x) < 4 && pos.z < 0 : person.room === room;
      playClip(figure, sameRoom && d < 3.4 ? "Talk with gestures" : "Idle", 0.45);
      if (sameRoom && d < 5) {
        const target = Math.atan2(pos.x - person.position.x, pos.z - person.position.z);
        let diff = target - figure.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        figure.group.rotation.y += diff * Math.min(1, dt * 3.2);
      }
      if (figure.mixer) {
        figure.mixer.update(dt);
        activeMixers++;
      }
    }
    scratchEye.set(
      clear.x,
      // First-person fallback sits at eye level, not floating at the
      // height the blocked third-person ray wanted.
      isCloseCamera(pos, clear) ? 1.62 : Math.min(WALL_H - 0.35, 1.58 + Math.sin(pitch) * distance),
      clear.z,
    );
    const desired = overview
      ? scratchDesired.set(0, (upstairs ? 28 : 36) * overviewScale, (upstairs ? 9 : 28) * overviewScale)
      : scratchEye;
    camera.position.lerp(desired, cameraCut ? 1 : 1 - Math.exp(-dt * (overview ? 2.6 : 9)));
    if (!overview) {
      // The smoothing path itself may not clip a corner either.
      const settled = resolveCamera(pos, { x: camera.position.x, z: camera.position.z }, .18, walls());
      camera.position.x = settled.x;
      camera.position.z = settled.z;
    }
    // Look past the visitor's shoulder, so the room has depth in frame.
    const look = overview
      ? scratchLook.set(0, 0, -1)
      : scratchLook.set(
          pos.x + Math.sin(yaw) * 2.8 + Math.cos(yaw) * 0.35, 1.12, pos.z - Math.cos(yaw) * 2.8 + Math.sin(yaw) * 0.35,
        );
    cameraTarget.lerp(look, cameraCut ? 1 : 1 - Math.exp(-dt * 9));
    camera.lookAt(cameraTarget);
    player.group.visible = !!player.mixer && (overview || !isCloseCamera(pos, { x: camera.position.x, z: camera.position.z }));
    if (player.mixer && (player.group.visible || t < idleAfter || moving)) {
      player.mixer.update(dt);
      activeMixers++;
    }
    let frameTarget = cameraTarget;
    if (speaker) {
      const { x, z } = speaker.position;
      const portrait = camera.aspect < 1;
      const d = Math.max(.01, Math.hypot(pos.x - x, pos.z - z));
      const k = (portrait ? 3.1 : 2.45) / d;
      const wantedEye = { x: x + (pos.x - x) * k, z: z + (pos.z - z) * k };
      const cleared = resolveCamera(pos, wantedEye, .20, wing ? hallSolid : upstairs ? upperSolid : CAMPUS_COLLIDERS);
      camera.position.set(cleared.x, portrait ? 1.68 : 1.65, cleared.z);
      frameTarget = scratchSpeakerTarget.set(x, portrait ? .76 : 1.25, z);
      camera.lookAt(frameTarget);
      player.group.visible = false;
    }
    if (wing && meetingSeat !== null && !overview) {
      const seat = MEETING_SEATS[meetingSeat];
      camera.position.set(seat.eye[0], seat.eye[1], seat.eye[2]);
      cameraTarget.set(seat.target[0], seat.target[1], seat.target[2]);
      frameTarget = cameraTarget;
      camera.lookAt(frameTarget);
      player.group.visible = false;
      if (floorDrawn && wallsDrawn) {
        if (meetingSeatFrames <= 0) return;
        meetingSeatFrames -= 1;
      }
    }
    if (!wing && upstairs && insideDirectorOffice(pos) && !overview && !speaker && !guidedLift) {
      // Frame the interior from just inside the doorway, matching DIRECTOR_OFFICE_VIEWS.seat in world space.
      camera.position.set(6.32, 1.38, 7.25);
      cameraTarget.set(7.05, 1.15, 9.75);
      frameTarget = cameraTarget;
      camera.lookAt(frameTarget);
      player.group.visible = false;
    }
    sun.position.set(pos.x + 14, 17, pos.z + 24);
    sun.target.position.set(pos.x, 0, pos.z);
    floorDrawn=false;
    wallsDrawn=false;
    if (!drawReady) {
      // Queue the entrance shaders together before the first draw asks WebGL
      // for link results. compile(scene, ...) would also traverse hidden floors.
      scene.updateMatrixWorld();
      camera.updateMatrixWorld();
      const view = new THREE.Frustum().setFromProjectionMatrix(
        new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      );
      const entrance = new THREE.Group();
      scene.traverseVisible(object => {
        if (!(object instanceof THREE.Mesh) || !object.layers.test(camera.layers)) return;
        if (object.frustumCulled && !view.intersectsObject(object)) return;
        // A read-only traversal list for compile. add() would reparent the mesh.
        entrance.children.push(object);
      });
      renderer.compile(entrance, camera, scene);
    }
    renderer.render(scene, camera);
    if (paused && !speaker && !guidedLift && meetingSeat === null) pausedRendered = true;
    const structure=wing && floorDrawn && wallsDrawn ? "rendered" : "hidden";
    if(canvas.dataset.activityBuilding!==structure)canvas.dataset.activityBuilding=structure;
    // Measured budget, readable by tests and by anyone inspecting the page:
    // draw calls and triangles include the shadow pass.
    if (++frameCount % 2 === 0 || cameraCut) {
      cameraCut = false;
      canvas.dataset.drawCalls = String(renderer.info.render.calls);
      canvas.dataset.triangles = String(renderer.info.render.triangles);
      canvas.dataset.pixelRatio = String(renderer.getPixelRatio());
      canvas.dataset.activeMixers = String(activeMixers);
      canvas.dataset.gpuGeometries = String(renderer.info.memory.geometries);
      canvas.dataset.gpuTextures = String(renderer.info.memory.textures);
      canvas.dataset.room = room;
      canvas.dataset.floor = wing ? "2" : upstairs ? "1" : "0";
      canvas.dataset.guideSegments = String(ribbon.visible ? ribbon.count : 0);
      canvas.dataset.zones = [...currentZones].join(",");
      canvas.dataset.position = `${pos.x.toFixed(2)},${pos.z.toFixed(2)}`;
      canvas.dataset.speaker = speaker?.id ?? "";
      canvas.dataset.camera = camera.position.toArray().map(coordinate => coordinate.toFixed(2)).join(",");
      canvas.dataset.cameraTarget = frameTarget.toArray().map(coordinate => coordinate.toFixed(2)).join(",");
    }
  }

  return {
    setJoystick(x, y) { joystick = { x, y }; },
    location() { return {...pos,yaw,floor:wing?2:upstairs?1:0}; },
    // For a point sampled on a validated campusRoute segment. Keep guided
    // motion independent of software renderer frame rate and joystick state.
    followGuidePoint(point, heading) {
      pos = { ...point };
      yaw = heading;
      player.group.rotation.y = Math.PI - yaw;
      idleAfter = clock.elapsedTime + .35;
    },
    guideMeetingLift(signal, from = 0, to = 2) {
      if (disposed || signal?.aborted || motionPreference.matches || !player.mixer || guidedLift ||
          ![0,1,2].includes(from) || ![0,1,2].includes(to) || from===to) return Promise.resolve(false);
      return new Promise(resolve => {
        const position = player.group.position.clone();
        const rotation = player.group.quaternion.clone();
        const cut = createGuidedLift(player.group, camera.aspect, from, to);
        const finish = (ok: boolean) => {
          if (guidedLift?.cut !== cut) return;
          signal?.removeEventListener("abort", cancel);
          guidedLift = undefined;
          cut.dispose();
          player.group.position.copy(position);
          player.group.quaternion.copy(rotation);
          scene.add(player.group);
          if (!ok) {
            delete canvas.dataset.liftStage;
            delete canvas.dataset.liftPressed;
            delete canvas.dataset.liftFloor;
          }
          resolve(ok);
        };
        const cancel = () => finish(false);
        guidedLift = { elapsed: 0, cut, finish };
        signal?.addEventListener("abort", cancel, {once:true});
      });
    },
    uniforms(colors) {
      for(const {figure,person} of staffFigures){
        const tint=colors[person.id];
        if(!tint)continue;
        figure.group.traverse(obj=>{
          if(!(obj instanceof THREE.Mesh))return;
          for(const m of Array.isArray(obj.material)?obj.material:[obj.material]){
            if(m instanceof THREE.MeshStandardMaterial && /suit|jacket|trousers|outfit/i.test(m.name))m.color.set(tint);
          }
        });
      }
    },
    wing(id) {
      buildAnnex();
      const h = halls.find(item=>item.id===id);
      const heading = h?.id==="study-hall"?-Math.PI/2:!h || h.id==="lounge" ? Math.PI/2 : h.position.z>0 ? Math.PI : 0;
      arrive(true,h?.position ?? liftStop(2),true,heading);
    },
    library() { arrive(true, libraryArrival, false, Math.PI / 2); },
    directorOffice(stage = "door") {
      destination = null;
      arrive(true, stage === "inside" ? directorInteriorArrival : directorDoorArrival, false, Math.PI);
    },
    lift(up) { arrive(up, liftStop(up?1:0), false, up ? Math.PI : -Math.PI/2); },
    stairs(up) {
      if (up !== upstairs && atStairs(pos, upstairs)) arrive(up, stairLanding(up));
    },
    guide(id) {
      destination = id;
      pathStart = null;
    },
    setOfficeLabels(labels){
      for(const item of officeLabels){
        const text=labels[item.id]||''
        if(text===item.label)continue
        item.label=text
        item.sprite.visible=!!text
        const mat=item.sprite.material
        mat.map?.dispose()
        mat.map=text?plaqueTexture(text.slice(0,52)):null
        mat.needsUpdate=true
      }
    },
    setAdvisor(name) {
      const officialName = name?.trim().slice(0, 48);
      neutralAdvisor = showNeutralAdvisor(Boolean(officialName));
      advisorMarker.visible = neutralAdvisor;
      publishCharacters();
      const label = officialName || "مكتب مشرف البرنامج";
      if (advisorLabel === label) return;
      advisorLabel = label;
      for (const sign of advisorSigns) {
        sign.map?.dispose();
        sign.map = plaqueTexture(label);
        sign.needsUpdate = true;
      }
    },
    setTasks(ids) {
      for (const { id, marker } of taskMarkers) marker.visible = ids.includes(id) || (id === "faculty-exams" && ids.includes("exams-appeals"));
    },
    visit(id) {
      destination = null;
      const person = directory.find(p => p.id === id);
      if (person) arrive(faculty.includes(person), deskStop(person));
    },
    setPaused(p, id) {
      speaker = directory.find(person => person.id === id);
      frameDesk();
      paused = p;
      pausedRendered = false;
      keys.clear();
      joystick = { x: 0, y: 0 };
    },
    setOverview(o) {
      overview = o;
      pausedRendered = false;
      if (wing && meetingSeat !== null) markMeetingDirty(4);
    },
    setNight(night) {
      pausedRendered = false;
      scene.background = new THREE.Color(night ? "#101a2c" : "#aebfd0");
      scene.environmentIntensity = night ? 0.16 : 0.38;
      hemi.intensity = night ? 0.18 : 0.38;
      sun.intensity = night ? 0.35 : 2.15;
      sun.color = new THREE.Color(night ? "#8fb4e0" : "#ffedd0");
      warmLights.forEach(({ light, dayIntensity }) => { light.intensity = dayIntensity * (night ? 1.7 : 1); });
      if (night && !nightGardenRequested) {
        nightGardenRequested = true;
        const nightBase = loadSharedTexture(`${base}/tex/garden-night.webp`, true, false);
        gardenMats.forEach((g) => {
          g.night = derivedTexture(nightBase, g.offset, g.repeat);
          if (nightMode) { g.mat.map = g.night; g.mat.needsUpdate = true; }
        });
      }
      nightMode = night;
      gardenMats.forEach((g) => {
        const next = night && g.night ? g.night : g.day;
        if (g.mat.map !== next) { g.mat.map = next; g.mat.needsUpdate = true; }
      });
      renderer.toneMappingExposure = night ? 1.18 : 1.06;
      if (wing && meetingSeat !== null) markMeetingDirty(4);
    },
    teleport(room) {
      destination = null;
      const target = CAMPUS_ROOMS.find((r) => r.id === room);
      if (!target) return;
      arrive(false, target.arrival);
    },
    setMeetingSeat(index) {
      if (index === null || index === undefined) {
        meetingSeat = null;
        delete canvas.dataset.meetingSeat;
        frameDesk();
        return;
      }
      const seat = Math.max(0, Math.min(MEETING_SEATS.length - 1, Math.trunc(index)));
      if (!wing) {
        buildAnnex();
        arrive(true, halls[3].position, true, 0);
      }
      meetingSeat = seat;
      overview = false;
      speaker = undefined;
      canvas.dataset.meetingSeat = String(seat);
      applyMeetingSeatCamera(seat);
      markMeetingDirty(4);
    },
    meetingScreen() {
      if (disposed || !wing || meetingSeat === null || overview || guidedLift) return null;
      applyMeetingSeatCamera(meetingSeat);
      return projectMeetingScreen(camera);
    },
    whenReady,
    retryCharacters,
    dispose(forceContextLoss = true) {
      if (disposed) return;
      disposed = true;
      assetAbort.abort();
      cancelAnimationFrame(raf);
      observer.disconnect();
      canvas.removeEventListener("keydown", onKeyDown);
      canvas.removeEventListener("blur", clearKeys);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", clearKeys);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      guidedLift?.finish(false);
      ribbon.dispose();
      release(ribbonTexture);
      mixers.forEach(mixer => {
        mixer.stopAllAction();
        mixer.uncacheRoot(mixer.getRoot());
      });
      mixers.length = 0;
      directorFigureDispose?.();
      directorFigureDispose = null;
      directorGroupDispose?.();
      directorGroupDispose = null;
      releaseMeshes(scene);
      if (shell.parent !== annex) releaseMeshes(shell);
      if (annexCeiling.parent !== annex) releaseMeshes(annexCeiling);
      for (const item of officeLabels) release(item.sprite.material.map ?? undefined);
      for (const sign of advisorSigns) { release(sign.map ?? undefined); release(sign); }
      for (const g of gardenMats) { release(g.day); release(g.night); release(g.mat); }
      for (const entry of textureCache.values()) {
        for (const variant of entry.variants) release(variant);
        release(entry.base);
      }
      textureCache.clear();
      Object.values(M).forEach(m => { release((m as THREE.MeshStandardMaterial).map ?? undefined); release((m as THREE.MeshStandardMaterial).normalMap ?? undefined); release(m); });
      Object.values(SHARED).forEach(m => { release((m as THREE.MeshStandardMaterial).map ?? undefined); release((m as THREE.MeshStandardMaterial).normalMap ?? undefined); release(m); });
      release(academySeal.map ?? undefined);
      release(academySeal);
      release(orbGeometry);
      release(orbitSealGeometry);
      release(orbBaseGeometry);
      release(orbMaterial);
      release(taskLight);
      for (const m of materialCache.values()) release(m);
      materialCache.clear();
      for (const asset of cache.values()) {
        void asset.then(gltf => { gltf?.scenes.forEach(releaseMeshes); });
      }
      cache.clear();
      scene.environment = null;
      environmentTarget.dispose();
      pmrem.dispose();
      renderer.dispose();
      if (forceContextLoss && !renderer.getContext().isContextLost()) renderer.forceContextLoss();
    },
  };
}
