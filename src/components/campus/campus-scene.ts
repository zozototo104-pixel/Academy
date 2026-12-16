/**
 * Plain three.js scene for the AACT campus preview. Loaded lazily, only when
 * /campus opens, so the 3D bundle never touches the homepage or dashboards.
 *
 * Everything is procedural (no downloaded models, no external assets): the
 * Virtual Office GLB cast is ~6-9MB per character and its phone twins carry
 * no walk clip, which is the wrong trade for a phone-first preview. Figures
 * here are stylised, fully clothed and animated in code; they are not claimed
 * to be photorealistic.
 */
import * as THREE from "three";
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
  dispose(): void;
}

interface Callbacks {
  onNear(staffId: string | null): void;
  onRoom(room: CampusRoomId | "corridor"): void;
}

const NAVY = "#1d2947";
const GOLD = "#c9a45c";
const TEAL = "#1f6f8b";
const CREAM = "#f3ead9";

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
  t.anisotropy = 4;
  return t;
}

function marbleTexture(): THREE.CanvasTexture {
  const t = canvasTexture(512, 512, (ctx, w, h) => {
    ctx.fillStyle = "#e9e2d4";
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 90; i++) {
      ctx.strokeStyle = `rgba(${150 + (i % 40)},${140 + (i % 30)},115,${0.05 + (i % 5) * 0.02})`;
      ctx.lineWidth = 1 + (i % 3);
      ctx.beginPath();
      let x = (i * 61) % w;
      let y = 0;
      ctx.moveTo(x, y);
      while (y < h) {
        y += 42;
        x += Math.sin(i * 7 + y) * 26;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(120,108,88,.55)";
    ctx.lineWidth = 3;
    for (let i = 0; i <= 2; i++) {
      ctx.beginPath(); ctx.moveTo((w / 2) * i, 0); ctx.lineTo((w / 2) * i, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, (h / 2) * i); ctx.lineTo(w, (h / 2) * i); ctx.stroke();
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function woodTexture(base = "#8a5a33", dark = "#6b4122"): THREE.CanvasTexture {
  const t = canvasTexture(512, 512, (ctx, w, h) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);
    for (let p = 0; p < 6; p++) {
      ctx.fillStyle = p % 2 ? "rgba(255,220,180,.07)" : "rgba(40,20,5,.08)";
      ctx.fillRect(0, (h / 6) * p, w, h / 6);
      for (let i = 0; i < 26; i++) {
        ctx.strokeStyle = `rgba(60,35,15,${0.1 + (i % 4) * 0.05})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        const y = (h / 6) * p + ((i * 37) % (h / 6));
        ctx.moveTo(0, y);
        for (let x = 0; x <= w; x += 32) ctx.lineTo(x, y + Math.sin(x / 60 + i) * 3);
        ctx.stroke();
      }
      ctx.fillStyle = dark;
      ctx.fillRect(0, (h / 6) * p, w, 3);
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function carpetTexture(colour: string): THREE.CanvasTexture {
  const t = canvasTexture(256, 256, (ctx, w, h) => {
    ctx.fillStyle = colour;
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 2600; i++) {
      ctx.fillStyle = i % 3 ? "rgba(255,255,255,.06)" : "rgba(0,0,0,.12)";
      ctx.fillRect((i * 37) % w, (i * 91) % h, 2, 2);
    }
    ctx.strokeStyle = "rgba(201,164,92,.8)";
    ctx.lineWidth = 5;
    ctx.strokeRect(12, 12, w - 24, h - 24);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(201,164,92,.2)";
    ctx.strokeRect(26, 26, w - 52, h - 52);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const cx = 32 + x * 64, cy = 32 + y * 64;
      ctx.beginPath();
      ctx.moveTo(cx, cy - 20); ctx.lineTo(cx + 20, cy); ctx.lineTo(cx, cy + 20); ctx.lineTo(cx - 20, cy);
      ctx.closePath(); ctx.stroke();
      ctx.fillStyle = "rgba(201,164,92,.3)";
      ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function signTexture(text: string, bg = NAVY, fg = "#ffffff"): THREE.CanvasTexture {
  return canvasTexture(640, 160, (ctx, w, h) => {
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(4, 4, w - 8, h - 8, 34);
    ctx.fill();
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.font = "800 62px Cairo, Tajawal, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, w / 2, h / 2 + 4);
  });
}

function screenTexture(title: string, hue: string): THREE.CanvasTexture {
  return canvasTexture(512, 288, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, "#0b1626");
    g.addColorStop(1, hue);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#eaf6ff";
    ctx.font = "800 40px Cairo, Tajawal, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(title, w - 28, 58);
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = `rgba(140,220,255,${0.25 + i * 0.12})`;
      const bw = 90 + ((i * 83) % 260);
      ctx.beginPath();
      ctx.roundRect(w - 28 - bw, 92 + i * 36, bw, 16, 8);
      ctx.fill();
    }
    ctx.strokeStyle = "rgba(90,200,240,.9)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    for (let i = 0; i <= 8; i++) {
      const x = 24 + i * 22;
      const y = 250 - ((i * 47) % 110);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  });
}

function booksTexture(): THREE.CanvasTexture {
  const colours = ["#6e3436", "#274b5e", "#a98a58", "#33503f", "#453a56", "#77552f", "#2c3e52", "#5c4433"];
  return canvasTexture(512, 512, (ctx, w, h) => {
    ctx.fillStyle = "#4c2f18";
    ctx.fillRect(0, 0, w, h);
    for (let shelf = 0; shelf < 4; shelf++) {
      const top = shelf * 128;
      let x = 12;
      let i = shelf * 31;
      while (x < w - 24) {
        const bw = 8 + ((i * 13) % 11);
        const bh = 82 + ((i * 29) % 26);
        ctx.fillStyle = colours[i % colours.length];
        ctx.fillRect(x, top + 118 - bh, bw, bh);
        ctx.fillStyle = "rgba(232,205,150,.9)";
        ctx.fillRect(x + 2, top + 118 - bh + 10, bw - 4, 3);
        ctx.fillRect(x + 2, top + 104, bw - 4, 3);
        x += bw + 3;
        i++;
      }
      ctx.fillStyle = "#6b4122";
      ctx.fillRect(0, top + 118, w, 10);
    }
  });
}

function logoTexture(): THREE.CanvasTexture {
  return canvasTexture(512, 512, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 236, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 12;
    ctx.stroke();
    // Open book
    ctx.fillStyle = TEAL;
    ctx.beginPath();
    ctx.moveTo(256, 330);
    ctx.bezierCurveTo(190, 290, 120, 285, 84, 300);
    ctx.lineTo(84, 168);
    ctx.bezierCurveTo(130, 150, 198, 158, 256, 196);
    ctx.bezierCurveTo(314, 158, 382, 150, 428, 168);
    ctx.lineTo(428, 300);
    ctx.bezierCurveTo(392, 285, 322, 290, 256, 330);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 7;
    ctx.beginPath(); ctx.moveTo(256, 196); ctx.lineTo(256, 330); ctx.stroke();
    ctx.fillStyle = NAVY;
    ctx.font = "900 64px Cairo, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("AACT", w / 2, 432);
  });
}

function nameSprite(text: string): THREE.Sprite {
  const texture = canvasTexture(512, 112, (ctx, w, h) => {
    ctx.fillStyle = "rgba(13,22,40,.92)";
    ctx.beginPath();
    ctx.roundRect(6, 10, w - 12, h - 20, 42);
    ctx.fill();
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 42px Cairo, Tajawal, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, w / 2, h / 2 + 2);
  });
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  sprite.scale.set(2.0, 0.44, 1);
  sprite.position.y = 2.25;
  return sprite;
}

function panelTexture(): THREE.CanvasTexture {
  const t = canvasTexture(512, 512, (ctx, w, h) => {
    ctx.fillStyle = "#efe7d7";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#e3d7bf";
    ctx.fillRect(0, h - 120, w, 120);
    ctx.strokeStyle = "rgba(160,138,100,.65)";
    ctx.lineWidth = 4;
    for (let i = 0; i < 4; i++) {
      ctx.strokeRect(18 + i * 128, 34, 92, h - 210);
      ctx.strokeStyle = "rgba(201,164,92,.5)";
      ctx.strokeRect(28 + i * 128, 46, 72, h - 234);
      ctx.strokeStyle = "rgba(160,138,100,.65)";
    }
    ctx.fillStyle = "#c9a45c";
    ctx.fillRect(0, h - 126, w, 6);
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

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
  segments = 20,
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
  texture: THREE.Texture,
  ry = 0,
): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshStandardMaterial({ map: texture, roughness: 0.7, transparent: true }),
  );
  mesh.position.set(x, y, z);
  mesh.rotation.y = ry;
  parent.add(mesh);
  return mesh;
}

function floorPlane(parent: THREE.Object3D, x: number, z: number, w: number, d: number, texture: THREE.Texture, y = 0.02, rx = 1, rz = 1) {
  const t = texture.clone();
  t.needsUpdate = true;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, rz);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshStandardMaterial({ map: t, roughness: 0.32, metalness: 0.05 }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, y, z);
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function plant(parent: THREE.Object3D, x: number, z: number, s = 1) {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.scale.setScalar(s);
  parent.add(g);
  cyl(g, 0, 0.28, 0, 0.3, 0.22, 0.56, mat("#e6ddcb", 0.6));
  cyl(g, 0, 0.58, 0, 0.32, 0.32, 0.06, mat(GOLD, 0.35, 0.6));
  cyl(g, 0, 0.9, 0, 0.035, 0.05, 0.7, mat("#4c3823"));
  const greens = ["#2e6b45", "#357a4e", "#265c3a", "#3f8a58"];
  for (let i = 0; i < 14; i++) {
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), mat(greens[i % 4], 0.95));
    const a = (i / 14) * Math.PI * 2;
    leaf.position.set(Math.cos(a) * (0.18 + (i % 3) * 0.13), 1.25 + (i % 5) * 0.16, Math.sin(a) * (0.18 + (i % 3) * 0.13));
    leaf.scale.set(1, 0.62, 0.55);
    leaf.rotation.set(Math.sin(a) * 0.7, a, Math.cos(a) * 0.7);
    leaf.castShadow = true;
    g.add(leaf);
  }
}

function chair(parent: THREE.Object3D, x: number, z: number, ry: number, colour = "#2c4a6b") {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.rotation.y = ry;
  parent.add(g);
  const seat = new THREE.Mesh(new THREE.CapsuleGeometry(0.27, 0.12, 6, 14), mat(colour, 0.95));
  seat.position.y = 0.47; seat.rotation.z = Math.PI / 2; seat.scale.set(0.42, 1, 1.05);
  seat.castShadow = true; g.add(seat);
  const back = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.34, 6, 16), mat(colour, 0.95));
  back.position.set(0, 0.95, -0.27); back.scale.set(1.05, 1, 0.34); back.rotation.x = -0.09;
  back.castShadow = true; g.add(back);
  box(g, 0, 0.62, -0.24, 0.07, 0.3, 0.05, mat("#39424f", 0.35, 0.7));
  cyl(g, 0, 0.24, 0, 0.035, 0.035, 0.44, mat("#39424f", 0.35, 0.7), 10);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    box(g, Math.cos(a) * 0.2, 0.05, Math.sin(a) * 0.2, 0.34, 0.045, 0.06, mat("#39424f", 0.35, 0.7), -a);
  }
}

function sofa(parent: THREE.Object3D, x: number, z: number, ry: number, colour = "#2e6f92", w = 4.2) {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.rotation.y = ry;
  parent.add(g);
  box(g, 0, 0.34, 0, w, 0.5, 1.25, mat(colour, 0.98));
  box(g, 0, 0.86, -0.52, w, 0.95, 0.28, mat(colour, 0.98));
  box(g, -w / 2 + 0.18, 0.72, 0, 0.36, 0.85, 1.25, mat(colour, 0.98));
  box(g, w / 2 - 0.18, 0.72, 0, 0.36, 0.85, 1.25, mat(colour, 0.98));
  const seats = Math.max(2, Math.round(w / 1.3));
  for (let i = 0; i < seats; i++) {
    const cx = -w / 2 + 0.55 + i * ((w - 1.1) / Math.max(1, seats - 1 || 1));
    box(g, seats === 1 ? 0 : cx, 0.64, 0.08, (w - 0.9) / seats - 0.08, 0.18, 0.92, mat("#3b7fa3", 0.98));
    const pillow = box(g, seats === 1 ? 0 : cx, 0.92, -0.3, 0.52, 0.52, 0.14, mat(i % 2 ? GOLD : CREAM, 0.95));
    pillow.rotation.x = -0.16;
  }
  box(g, 0, 0.06, 0, w - 0.2, 0.12, 1.05, mat("#5a3b20", 0.6));
}

function monitor(parent: THREE.Object3D, x: number, y: number, z: number, ry: number, title: string, hue = "#144a6b") {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = ry;
  parent.add(g);
  box(g, 0, 0.02, 0, 0.42, 0.04, 0.26, mat("#151a22", 0.4, 0.4));
  box(g, 0, 0.16, -0.04, 0.07, 0.28, 0.05, mat("#151a22", 0.4, 0.4));
  box(g, 0, 0.4, 0, 0.82, 0.5, 0.05, mat("#10151e", 0.35, 0.4));
  const s = plane(g, 0, 0.4, 0.032, 0.75, 0.43, screenTexture(title, hue));
  (s.material as THREE.MeshStandardMaterial).emissive = new THREE.Color("#1a3a52");
  box(g, 0, 0.025, 0.34, 0.62, 0.03, 0.2, mat("#222a36", 0.5));
}

/** Segmented curved counter, like the reference admissions desk. */
function curvedDesk(parent: THREE.Object3D, cx: number, cz: number, width: number, front: string, top: THREE.Texture) {
  const segments = 7;
  const radius = 4.6;
  const span = width / radius;
  for (let i = 0; i < segments; i++) {
    const a = -span / 2 + (span * (i + 0.5)) / segments;
    const x = cx + Math.sin(a) * radius;
    const z = cz - radius + Math.cos(a) * radius;
    const segW = width / segments + 0.06;
    box(parent, x, 0.52, z, segW, 1.04, 0.78, mat(front, 0.55, 0.08), a);
    box(parent, x, 0.86, z + 0.4 * Math.cos(a), segW, 0.1, 0.06, mat(GOLD, 0.3, 0.65), a);
    const topMesh = box(parent, x, 1.08, z, segW + 0.08, 0.09, 1.0, new THREE.MeshStandardMaterial({ map: top, roughness: 0.35 }), a);
    topMesh.castShadow = true;
  }
}

function bookshelf(parent: THREE.Object3D, x: number, z: number, w: number, ry = 0) {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.rotation.y = ry;
  parent.add(g);
  box(g, 0, 1.35, 0, w, 2.7, 0.42, mat("#5a3b20", 0.65));
  plane(g, 0, 1.35, 0.23, w - 0.24, 2.46, booksTexture());
  box(g, 0, 2.76, 0, w + 0.16, 0.12, 0.56, mat("#6b4826", 0.55));
}

interface PersonRig {
  group: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  body: THREE.Group;
}

function limb(parent: THREE.Object3D, x: number, y: number, length: number, radius: number, colour: string): THREE.Group {
  const pivot = new THREE.Group();
  pivot.position.set(x, y, 0);
  parent.add(pivot);
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length - radius * 2, 6, 12), mat(colour, 0.92));
  mesh.position.y = -length / 2;
  mesh.castShadow = true;
  pivot.add(mesh);
  return pivot;
}

/** Stylised, fully clothed figure: suit or long coat with hijab, never bare. */
function makePerson(opts: {
  female: boolean; suit: string; accent: string; skin: string; hair?: string; student?: boolean;
}): PersonRig {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const trousers = opts.student ? "#2b3444" : opts.female ? "#232c3e" : opts.suit;
  const legL = limb(body, -0.13, 0.92, 0.86, 0.085, trousers);
  const legR = limb(body, 0.13, 0.92, 0.86, 0.085, trousers);
  for (const leg of [legL, legR]) {
    box(leg, 0, -0.88, 0.07, 0.13, 0.09, 0.3, mat("#1c1712", 0.45));
  }
  if (opts.female) {
    // Long coat to below the knee.
    const coat = cyl(body, 0, 1.02, 0, 0.21, 0.3, 0.98, mat(opts.suit, 0.94), 24);
    coat.scale.z = 0.72;
  }
  const torso = cyl(body, 0, 1.24, 0, 0.205, 0.165, 0.68, mat(opts.suit, 0.92), 24);
  torso.scale.z = 0.68;
  const shoulders = new THREE.Mesh(new THREE.SphereGeometry(0.22, 20, 14), mat(opts.suit, 0.92));
  shoulders.position.y = 1.55;
  shoulders.scale.set(1.25, 0.62, 0.72);
  shoulders.castShadow = true;
  body.add(shoulders);
  if (!opts.female) {
    box(body, 0, 1.34, 0.135, 0.17, 0.46, 0.035, mat("#f5f2ea", 0.9), 0, false);
    if (!opts.student) box(body, 0, 1.32, 0.16, 0.055, 0.4, 0.02, mat(opts.accent, 0.7), 0, false);
    box(body, 0, 0.98, 0, 0.34, 0.07, 0.24, mat("#191411", 0.5));
  } else {
    box(body, 0, 1.18, 0.15, 0.05, 0.62, 0.02, mat(opts.accent, 0.6), 0, false);
  }
  if (opts.student) {
    // Backpack, so the visitor reads as a student at a glance.
    const pack = box(body, 0, 1.26, -0.2, 0.36, 0.48, 0.17, mat("#1f6f8b", 0.95));
    pack.rotation.x = 0.05;
    box(body, 0, 1.16, -0.3, 0.26, 0.2, 0.05, mat(GOLD, 0.8));
  }
  const armL = limb(body, -0.29, 1.52, 0.62, 0.068, opts.suit);
  const armR = limb(body, 0.29, 1.52, 0.62, 0.068, opts.suit);
  armL.rotation.z = 0.1;
  armR.rotation.z = -0.1;
  for (const arm of [armL, armR]) {
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.062, 12, 10), mat(opts.skin, 0.75));
    hand.position.y = -0.66;
    hand.scale.y = 1.25;
    arm.add(hand);
  }
  cyl(body, 0, 1.64, 0, 0.055, 0.065, 0.12, mat(opts.skin, 0.75), 12);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.145, 24, 18), mat(opts.skin, 0.72));
  head.position.y = 1.8;
  head.scale.set(0.9, 1.08, 0.96);
  head.castShadow = true;
  body.add(head);
  for (const sx of [-0.05, 0.05]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 8), mat("#191411", 0.3));
    eye.position.set(sx, 1.82, 0.132);
    body.add(eye);
  }
  if (opts.female) {
    const hijab = new THREE.Mesh(new THREE.SphereGeometry(0.168, 24, 18), mat(opts.accent === GOLD ? "#e8ddc8" : "#31465e", 0.96));
    hijab.position.set(0, 1.83, -0.028);
    hijab.scale.set(0.96, 1.12, 1);
    hijab.castShadow = true;
    body.add(hijab);
    const drape = cyl(body, 0, 1.52, -0.02, 0.15, 0.24, 0.42, mat(opts.accent === GOLD ? "#e8ddc8" : "#31465e", 0.96), 20);
    drape.scale.z = 0.8;
    // Face stays visible in front of the hijab shell.
    head.position.z = 0.045;
  } else {
    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(0.152, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.58),
      mat(opts.hair ?? "#241a12", 0.95),
    );
    hair.position.set(0, 1.825, -0.012);
    hair.scale.set(0.92, 1.05, 0.98);
    hair.rotation.x = -0.12;
    body.add(hair);
  }
  return { group, armL, armR, legL, legR, body };
}

export function createCampusScene(canvas: HTMLCanvasElement, callbacks: Callbacks): CampusSceneApi {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  const small = Math.min(window.innerWidth, window.innerHeight) < 640;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.6 : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#bcd6e8");
  scene.fog = new THREE.Fog("#bcd6e8", 85, 170);
  const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 200);

  const hemi = new THREE.HemisphereLight("#fff6e6", "#5b6a7d", 1.05);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight("#fff1d8", 2.0);
  sun.position.set(18, 26, 14);
  sun.castShadow = true;
  sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
  sun.shadow.camera.left = -26; sun.shadow.camera.right = 26;
  sun.shadow.camera.top = 20; sun.shadow.camera.bottom = -20;
  sun.shadow.camera.far = 70;
  sun.shadow.bias = -0.0004;
  scene.add(sun);
  const roomLights: THREE.PointLight[] = [];
  for (const [x, z] of [[-15, -7], [-5, -7], [5, -7], [15, -7], [0, 6]] as const) {
    const p = new THREE.PointLight("#ffe3b3", 12, 15, 1.8);
    p.position.set(x, 3.4, z);
    scene.add(p);
    roomLights.push(p);
  }

  const marble = marbleTexture();
  const wood = woodTexture();
  const darkWood = woodTexture("#6b4423", "#4c2f18");
  const root = new THREE.Group();
  scene.add(root);
  const partitionGroup = new THREE.Group();
  const facadeGroup = new THREE.Group();
  root.add(partitionGroup, facadeGroup);

  // Ground and floors
  const outside = new THREE.Mesh(new THREE.PlaneGeometry(140, 100), mat("#8fa5a0", 1));
  outside.rotation.x = -Math.PI / 2;
  outside.position.y = -0.06;
  outside.receiveShadow = true;
  root.add(outside);
  box(root, 0, -0.09, 0, 41.4, 0.18, 27.4, mat("#cbbfa4", 0.7), 0, false);
  floorPlane(root, 0, 0, 40, 26, marble, 0.01, 13, 8.5);
  floorPlane(root, 15, -7.5, 10, 11, wood, 0.025, 3, 3.3);
  floorPlane(root, 5, -7.5, 10, 11, wood, 0.025, 3, 3.3);
  floorPlane(root, -5, -7.5, 10, 11, darkWood, 0.025, 3, 3.3);
  floorPlane(root, -15, -7.5, 10, 11, carpetTexture("#1a2739"), 0.025, 3, 3.3);
  floorPlane(root, 0, -0.5, 39, 2.7, carpetTexture("#22365c"), 0.03, 10, 1);
  floorPlane(root, 0, 9.2, 10, 5.6, carpetTexture("#24466e"), 0.03, 3, 1.7);
  floorPlane(root, 5, -8.2, 7.6, 4.6, carpetTexture("#2c4a6b"), 0.04);
  floorPlane(root, -5, -8.6, 7.4, 5.4, carpetTexture("#5a2f2b"), 0.04);

  // Outer walls and glass entrance
  const wallMat = new THREE.MeshStandardMaterial({ map: panelTexture(), roughness: 0.9 });
  box(root, 0, 1.6, -13.15, 40.6, 3.2, 0.35, wallMat, 0, false);
  box(root, -20.15, 1.6, 0, 0.35, 3.2, 26.6, wallMat, 0, false);
  box(root, 20.15, 1.6, 0, 0.35, 3.2, 26.6, wallMat, 0, false);
  box(root, 0, 3.28, -13.15, 40.8, 0.18, 0.55, mat(NAVY, 0.6), 0, false);
  box(root, -20.15, 3.28, 0, 0.55, 0.18, 26.8, mat(NAVY, 0.6), 0, false);
  box(root, 20.15, 3.28, 0, 0.55, 0.18, 26.8, mat(NAVY, 0.6), 0, false);
  const glass = new THREE.MeshPhysicalMaterial({
    color: "#9fd2e8", transparent: true, opacity: 0.2, roughness: 0.08, metalness: 0.1, side: THREE.DoubleSide,
  });
  for (let x = -19; x <= 19; x += 2.72) {
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 2.65), glass);
    pane.position.set(x, 1.35, 13.15);
    facadeGroup.add(pane);
    box(facadeGroup, x - 1.32, 1.35, 13.15, 0.08, 2.7, 0.1, mat(NAVY, 0.4, 0.5), 0, false);
  }
  box(facadeGroup, 0, 2.78, 13.15, 40.8, 0.16, 0.3, mat(NAVY, 0.55), 0, false);
  plane(facadeGroup, 0, 2.78, 12.96, 7.5, 0.5, signTexture("الأكاديمية الأمريكية للاستشارات والتدريب"), Math.PI);
  // Entrance doors, open
  for (const sx of [-1.5, 1.5]) {
    const door = box(facadeGroup, sx, 1.25, 12.9, 1.35, 2.5, 0.07, glass, sx > 0 ? -0.65 : 0.65, false);
    door.castShadow = false;
    box(facadeGroup, sx * 0.35, 1.2, 12.55, 0.05, 0.8, 0.05, mat(GOLD, 0.3, 0.7));
  }
  // Tall windows on side walls
  for (const side of [-19.95, 19.95]) {
    for (let z = -10; z <= 10; z += 4) {
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.2), glass);
      pane.position.set(side, 1.8, z);
      pane.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
      root.add(pane);
    }
  }

  // Interior partitions, from the same colliders the player hits
  for (const c of WALL_COLLIDERS) {
    box(partitionGroup, c.x, 1.35, c.z, c.w, 2.7, c.d, wallMat, 0, false);
    box(partitionGroup, c.x, 2.76, c.z, c.w === 0.32 ? 0.44 : c.w, 0.12, c.d === 0.32 ? 0.44 : c.d, mat(GOLD, 0.35, 0.55), 0, false);
    box(partitionGroup, c.x, 0.09, c.z, c.w === 0.32 ? 0.4 : c.w, 0.18, c.d === 0.32 ? 0.4 : c.d, mat(NAVY, 0.7), 0, false);
  }
  // Door frames and signs
  const doorNames = ["الدعم الفني", "الإدارة", "المشرفون والدكاترة", "القبول والتسجيل"];
  DOOR_CENTRES.forEach((x, i) => {
    for (const sx of [-1.16, 1.16]) box(partitionGroup, x + sx, 1.25, -2, 0.14, 2.5, 0.46, mat("#6b4826", 0.5));
    box(partitionGroup, x, 2.56, -2, 2.5, 0.16, 0.46, mat("#6b4826", 0.5));
    plane(partitionGroup, x, 2.98, -1.72, 3.4, 0.72, signTexture(doorNames[i]));
    // Open wooden door leaf
    const leaf = box(partitionGroup, x - 1.55, 1.18, -2.75, 0.07, 2.36, 1.05, new THREE.MeshStandardMaterial({ map: darkWood, roughness: 0.6 }));
    leaf.rotation.y = 0.25;
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), mat(GOLD, 0.25, 0.8));
    knob.position.set(x - 1.42, 1.1, -3.2);
    partitionGroup.add(knob);
  });

  // Accent walls per room, as in the reference
  box(root, 15, 1.6, -12.92, 9.6, 3.2, 0.1, mat("#2a7d9e", 0.85), 0, false);
  box(root, -15, 1.6, -12.92, 9.6, 3.2, 0.1, mat("#101c2e", 0.9), 0, false);
  box(root, -5, 1.6, -12.92, 9.6, 3.2, 0.1, new THREE.MeshStandardMaterial({ map: darkWood, roughness: 0.7 }), 0, false);
  box(root, 5, 1.6, -12.92, 9.6, 3.2, 0.1, mat("#cfe0ea", 0.9), 0, false);
  plane(root, 15, 2.05, -12.84, 1.9, 1.9, logoTexture());

  // Lobby feature wall behind reception, with pillars either side
  box(root, 0, 1.7, 1.05, 7.6, 3.4, 0.22, new THREE.MeshStandardMaterial({ map: darkWood, roughness: 0.62 }), 0, false);
  box(root, 0, 1.7, 1.14, 2.7, 3.1, 0.08, mat("#1d5a73", 0.8), 0, false);
  box(root, 0, 3.46, 1.05, 7.9, 0.16, 0.4, mat(GOLD, 0.35, 0.55), 0, false);
  for (const x of [-16, -8, 8, 16]) {
    cyl(root, x, 1.6, 1.05, 0.26, 0.3, 3.2, mat("#e6ddcb", 0.55), 18);
    cyl(root, x, 3.05, 1.05, 0.36, 0.3, 0.22, mat(GOLD, 0.3, 0.6), 18);
    cyl(root, x, 0.14, 1.05, 0.36, 0.4, 0.28, mat(NAVY, 0.6), 18);
  }
  for (let x = -3.6; x <= 3.6; x += 0.45) {
    if (Math.abs(x) < 1.15) continue;
    box(root, x, 1.55, 1.19, 0.055, 2.9, 0.04, mat(GOLD, 0.32, 0.6), 0, false);
  }
  plane(root, 0, 2.25, 1.2, 1.6, 1.6, logoTexture());
  plane(root, 0, 0.72, 1.18, 4.6, 0.6, signTexture("أهلًا بكم في مقر الأكاديمية"));

  // Reception
  curvedDesk(root, 0, 5, 6.2, "#256f8e", marble);
  monitor(root, -1.2, 1.13, 4.8, 0.25, "الاستقبال");
  monitor(root, 1.4, 1.13, 4.8, -0.2, "المواعيد");
  plant(root, -4.6, 3.4, 1.15); plant(root, 4.6, 3.4, 1.15);
  sofa(root, 12.5, 8.6, Math.PI, "#2e6f92", 4.2);
  sofa(root, -12.5, 8.6, Math.PI, "#2e6f92", 4.2);
  sofa(root, 17.6, 5.6, -Math.PI / 2, "#35688a", 3.2);
  for (const x of [12.5, -12.5]) {
    cyl(root, x, 0.42, 6.4, 0.85, 0.85, 0.08, new THREE.MeshStandardMaterial({ map: marble, roughness: 0.3 }), 28);
    cyl(root, x, 0.2, 6.4, 0.09, 0.14, 0.4, mat(GOLD, 0.3, 0.65), 12);
    plant(root, x + (x > 0 ? 4.4 : -4.4), 10.6, 1.25);
    plant(root, x - (x > 0 ? 4.6 : -4.6), 11.4, 1);
  }
  // Information screens and framed certificates in the lobby
  for (let i = 0; i < 3; i++) {
    plane(root, 19.9, 2, 3.4 + i * 2.3, 1.7, 2.1, signTexture(["شهادات", "اعتماد", "تميز"][i], "#f6efdd", NAVY), -Math.PI / 2);
  }

  // Admissions: curved blue counter, waiting seats, program screen
  curvedDesk(root, 15, -9.6, 5.4, "#2a7d9e", marble);
  monitor(root, 13.6, 1.13, -9.9, Math.PI + 0.2, "القبول");
  monitor(root, 16.4, 1.13, -9.9, Math.PI - 0.2, "المنح");
  chair(root, 13.4, -8.2, Math.PI); chair(root, 15, -8.1, Math.PI); chair(root, 16.6, -8.2, Math.PI);
  sofa(root, 18.4, -4.6, -Math.PI / 2, "#2e6f92", 3.4);
  plant(root, 11, -12, 1.2); plant(root, 19, -12, 1.2); plant(root, 11, -3.2, 1);
  const admScreen = plane(root, 10.35, 1.9, -7.5, 4.2, 2.1, screenTexture("البرامج المتاحة", "#1f5a78"), Math.PI / 2);
  (admScreen.material as THREE.MeshStandardMaterial).emissive = new THREE.Color("#14384e");
  plane(root, 15, 3.0, -12.84, 4.2, 0.66, signTexture("القبول والتسجيل"));

  // Supervisors: long meeting table, library, whiteboard
  box(root, 5, 0.76, -8.2, 5.4, 0.12, 2.2, new THREE.MeshStandardMaterial({ map: wood, roughness: 0.4 }));
  for (const [x, z] of [[2.7, -9], [7.3, -9], [2.7, -7.4], [7.3, -7.4]] as const) box(root, x, 0.37, z, 0.16, 0.74, 0.16, mat("#4c2f18", 0.6));
  for (let i = 0; i < 4; i++) {
    chair(root, 3 + i * 1.35, -9.9, 0, "#33506e");
    chair(root, 3 + i * 1.35, -6.5, Math.PI, "#33506e");
    box(root, 3 + i * 1.35, 0.86, -8.2 + (i % 2 ? 0.55 : -0.55), 0.42, 0.035, 0.3, mat("#f5f2ea", 0.9), i * 0.3);
  }
  monitor(root, 5, 0.82, -8.2, 0, "المتابعة الأكاديمية");
  bookshelf(root, 5, -12.5, 8.6);
  box(root, 9.72, 1.85, -7.5, 0.08, 2, 4.4, mat("#f7f9fb", 0.35), 0, false);
  plane(root, 9.66, 1.85, -7.5, 4.1, 1.75, screenTexture("خطة الفصل", "#2a5a78"), -Math.PI / 2);
  plant(root, 1, -12, 1.15); plant(root, 9, -3.2, 1);
  plane(root, 5, 3.05, -12.84, 4.6, 0.66, signTexture("المشرفون والدكاترة"));

  // Administration: dark wood office
  box(root, -5, 0.78, -10, 4.6, 0.14, 1.7, new THREE.MeshStandardMaterial({ map: darkWood, roughness: 0.35 }));
  box(root, -6.9, 0.38, -10, 0.7, 0.76, 1.5, mat("#4c2f18", 0.6));
  box(root, -3.1, 0.38, -10, 0.7, 0.76, 1.5, mat("#4c2f18", 0.6));
  box(root, -5, 0.88, -10, 1.7, 0.04, 0.9, mat("#243b2e", 0.95));
  monitor(root, -6.2, 0.85, -10.2, Math.PI + 0.35, "الإدارة", "#4a3420");
  chair(root, -6.1, -8.5, Math.PI, "#6b3f2a"); chair(root, -3.9, -8.5, Math.PI, "#6b3f2a");
  bookshelf(root, -5, -12.5, 8.6);
  sofa(root, -8.6, -4.6, Math.PI / 2, "#6b3f2a", 3.4);
  plant(root, -1.2, -12, 1.3); plant(root, -1.2, -3.2, 1.05);
  // Desk lamp and flags of colour (no national flags invented)
  cyl(root, -3.4, 1.1, -10.4, 0.03, 0.09, 0.5, mat(GOLD, 0.3, 0.7), 10);
  const shade = cyl(root, -3.4, 1.42, -10.4, 0.13, 0.2, 0.22, mat("#243b2e", 0.6), 16);
  (shade.material as THREE.MeshStandardMaterial).emissive = new THREE.Color("#2c4a38");
  plane(root, -5, 3.05, -12.84, 3.4, 0.66, signTexture("الإدارة", "#2a1c10"));

  // Support: dark room, glowing screens
  for (const [x, z, ry] of [[-16.4, -8, 0], [-12.2, -11, Math.PI / 2]] as const) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = ry;
    root.add(g);
    box(g, 0, 0.76, 0, 4.6, 0.1, 1.3, mat("#1b2739", 0.45, 0.2));
    box(g, 0, 0.72, 0.68, 4.6, 0.05, 0.05, mat("#35b6c9", 0.3, 0.3));
    for (const sx of [-2.1, 2.1]) box(g, sx, 0.37, 0, 0.12, 0.74, 1.1, mat("#131c2a", 0.6));
    for (let i = 0; i < 3; i++) {
      monitor(g, -1.5 + i * 1.5, 0.81, -0.15, 0, ["الدعم", "الحسابات", "الأعطال"][i], "#173a5e");
      chair(g, -1.5 + i * 1.5, 1.05, Math.PI, "#1c2c42");
    }
  }
  for (let i = 0; i < 3; i++) {
    const s = plane(root, -17.8 + i * 2.8, 2.05, -12.82, 2.55, 1.5, screenTexture(["حالة المنصة", "طلبات الدعم", "التنبيهات"][i], "#173a5e"));
    (s.material as THREE.MeshStandardMaterial).emissive = new THREE.Color("#1b4a66");
    box(root, -17.8 + i * 2.8, 2.05, -12.9, 2.7, 1.65, 0.08, mat("#0b111c", 0.4), 0, false);
  }
  plant(root, -19, -3.2, 1); plant(root, -11, -3.2, 1);
  plane(root, -15, 3.05, -12.82, 3.6, 0.66, signTexture("الدعم الفني", "#0d1a2c"));

  // Pendant lights
  const pendants: THREE.Mesh[] = [];
  for (const [x, z] of [[-15, -7], [-5, -7], [5, -7], [15, -7], [-12, 6], [-6, 8], [6, 8], [12, 6], [0, -0.5], [-12, -0.5], [12, -0.5]] as const) {
    cyl(root, x, 4.05, z, 0.015, 0.015, 0.8, mat("#39424f", 0.4, 0.6), 8);
    const globe = new THREE.Mesh(
      new THREE.SphereGeometry(0.18, 18, 14),
      new THREE.MeshStandardMaterial({ color: "#fff3da", emissive: "#ffdf9e", emissiveIntensity: 0.9, roughness: 0.3 }),
    );
    globe.position.set(x, 3.62, z);
    root.add(globe);
    pendants.push(globe);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.02, 8, 28), mat(GOLD, 0.3, 0.7));
    ring.position.set(x, 3.62, z);
    ring.rotation.x = Math.PI / 2;
    root.add(ring);
  }


  // ---- Villa layer: chandelier, beams, arches, staircase, garden ----
  const column = (x: number, z: number, h = 4.3) => {
    cyl(root, x, 0.16, z, 0.42, 0.48, 0.32, mat(NAVY, 0.55), 20);
    cyl(root, x, 0.4, z, 0.36, 0.42, 0.18, mat(GOLD, 0.32, 0.6), 20);
    cyl(root, x, h / 2 + 0.2, z, 0.27, 0.31, h - 0.6, new THREE.MeshStandardMaterial({ map: marble, roughness: 0.3 }), 24);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      cyl(root, x + Math.cos(a) * 0.29, h / 2 + 0.2, z + Math.sin(a) * 0.29, 0.022, 0.022, h - 0.7, mat("#d8cbb0", 0.5), 6);
    }
    cyl(root, x, h - 0.12, z, 0.44, 0.3, 0.26, mat(GOLD, 0.32, 0.6), 20);
    box(root, x, h + 0.06, z, 0.95, 0.14, 0.95, mat("#e6ddcb", 0.55));
  };
  column(-6, 7.6); column(6, 7.6); column(-6, 11.6); column(6, 11.6);
  column(-13, 11.6); column(13, 11.6);
  // Coffered walnut beams high above the lobby
  for (const z of [2.6, 5.6, 8.6, 11.6]) {
    box(root, 0, 4.55, z, 40, 0.28, 0.42, new THREE.MeshStandardMaterial({ map: darkWood, roughness: 0.6 }), 0, false);
    box(root, 0, 4.38, z, 40, 0.07, 0.5, mat(GOLD, 0.35, 0.55), 0, false);
  }
  for (const x of [-13, -6, 6, 13]) box(root, x, 4.55, 7, 0.42, 0.28, 13, new THREE.MeshStandardMaterial({ map: darkWood, roughness: 0.6 }), 0, false);
  // Crystal chandelier over the reception approach
  {
    const g = new THREE.Group(); g.position.set(0, 0, 6.4); root.add(g);
    cyl(g, 0, 4.35, 0, 0.02, 0.02, 0.7, mat(GOLD, 0.3, 0.7), 8);
    const crystal = new THREE.MeshStandardMaterial({ color: "#fff6df", emissive: "#ffdf9e", emissiveIntensity: 1.1, roughness: 0.15 });
    for (const [r, y, n] of [[1.15, 3.72, 22], [0.78, 3.98, 16], [0.42, 4.2, 10]] as const) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.035, 8, 40), mat(GOLD, 0.28, 0.75));
      ring.position.y = y; ring.rotation.x = Math.PI / 2; g.add(ring);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const drop = new THREE.Mesh(new THREE.OctahedronGeometry(0.075), crystal);
        drop.position.set(Math.cos(a) * r, y - 0.16 - (i % 2) * 0.08, Math.sin(a) * r);
        drop.scale.y = 1.8; g.add(drop);
        const candle = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), crystal);
        candle.position.set(Math.cos(a) * r, y + 0.13, Math.sin(a) * r); g.add(candle);
      }
    }
    const centre = new THREE.Mesh(new THREE.OctahedronGeometry(0.2), crystal);
    centre.position.y = 3.45; centre.scale.y = 1.9; g.add(centre);
  }
  // Arches and sconces over every office door
  for (const x of DOOR_CENTRES) {
    const arch = new THREE.Mesh(new THREE.TorusGeometry(1.28, 0.1, 10, 28, Math.PI), mat("#e6ddcb", 0.5));
    arch.position.set(x, 2.42, -1.78); partitionGroup.add(arch);
    const trim = new THREE.Mesh(new THREE.TorusGeometry(1.42, 0.035, 8, 28, Math.PI), mat(GOLD, 0.3, 0.65));
    trim.position.set(x, 2.42, -1.76); partitionGroup.add(trim);
    for (const sx of [-1.75, 1.75]) {
      cyl(partitionGroup, x + sx, 2.05, -1.72, 0.035, 0.06, 0.3, mat(GOLD, 0.3, 0.7), 8);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10),
        new THREE.MeshStandardMaterial({ color: "#fff3da", emissive: "#ffdf9e", emissiveIntensity: 1.2 }));
      bulb.position.set(x + sx, 2.28, -1.68); partitionGroup.add(bulb);
    }
  }
  // Grand marble staircase along the west wall, decorative and railed
  {
    const steps = 15;
    for (let i = 0; i < steps; i++) {
      const z = 10.6 - i * 0.52;
      const h = 0.22 + i * 0.21;
      box(root, -18.1, h / 2, z, 3.1, h, 0.56, new THREE.MeshStandardMaterial({ map: marble, roughness: 0.28 }));
      box(root, -18.1, h + 0.015, z, 2.2, 0.03, 0.5, mat("#24466e", 0.95), 0, false);
      cyl(root, -16.65, h + 0.42, z, 0.025, 0.035, 0.84, mat(GOLD, 0.3, 0.7), 8);
    }
    const rail = cyl(root, -16.65, 2.75, 6.95, 0.055, 0.055, 8.6, new THREE.MeshStandardMaterial({ map: darkWood, roughness: 0.4 }), 12);
    rail.rotation.x = Math.PI / 2 - 0.385;
    box(root, -18.1, 1.68, 2.2, 3.1, 3.36, 1.8, new THREE.MeshStandardMaterial({ map: marble, roughness: 0.3 }));
    for (const [x, z, h] of [[-16.6, 11, 1.15], [-16.6, 2.4, 4.3]] as const) {
      cyl(root, x, h / 2, z, 0.09, 0.12, h, new THREE.MeshStandardMaterial({ map: darkWood, roughness: 0.45 }), 14);
      const finial = new THREE.Mesh(new THREE.SphereGeometry(0.14, 14, 12), mat(GOLD, 0.25, 0.8));
      finial.position.set(x, h + 0.12, z); root.add(finial);
    }
  }
  // Curtains on the tall east windows
  for (let z = -10; z <= 10; z += 4) {
    for (const dz of [-1.35, 1.35]) {
      for (let i = 0; i < 5; i++) {
        const fold = cyl(root, 19.72 - (i % 2) * 0.07, 1.75, z + dz + (i - 2) * 0.09, 0.07, 0.1, 2.7, mat(i % 2 ? "#24365c" : "#2c4268", 0.98), 10);
        fold.scale.x = 0.6;
      }
      cyl(root, 19.7, 1.15, z + dz, 0.16, 0.16, 0.09, mat(GOLD, 0.35, 0.6), 12);
    }
    cyl(root, 19.75, 3.18, z, 0.03, 0.03, 3.4, mat(GOLD, 0.3, 0.7), 8).rotation.x = Math.PI / 2;
  }
  // Garden glimpsed through the glass: fountain, hedges, trees
  {
    cyl(root, 0, 0.25, 19, 2.3, 2.5, 0.5, new THREE.MeshStandardMaterial({ map: marble, roughness: 0.35 }), 36);
    const water = cyl(root, 0, 0.52, 19, 2.05, 2.05, 0.06, new THREE.MeshStandardMaterial({ color: "#5fb3cf", roughness: 0.1, metalness: 0.2 }), 36);
    water.castShadow = false;
    cyl(root, 0, 1.05, 19, 0.16, 0.3, 1.1, new THREE.MeshStandardMaterial({ map: marble, roughness: 0.35 }), 16);
    cyl(root, 0, 1.72, 19, 0.85, 0.3, 0.22, new THREE.MeshStandardMaterial({ map: marble, roughness: 0.35 }), 24);
    for (const [x, z] of [[-9, 17], [9, 17], [-16, 19], [16, 19], [-24, 6], [24, 6], [-24, -6], [24, -6]] as const) {
      cyl(root, x, 1.4, z, 0.14, 0.22, 2.8, mat("#4c3823", 0.9), 10);
      for (let i = 0; i < 7; i++) {
        const crown = new THREE.Mesh(new THREE.SphereGeometry(1.25 - (i % 3) * 0.22, 12, 10), mat(i % 2 ? "#2e6b45" : "#357a4e", 0.95));
        crown.position.set(x + Math.sin(i * 2.4) * 0.9, 3.4 + (i % 4) * 0.55, z + Math.cos(i * 2.4) * 0.9);
        crown.castShadow = true; root.add(crown);
      }
    }
    for (const x of [-13, -5.5, 5.5, 13]) {
      const hedge = new THREE.Mesh(new THREE.CapsuleGeometry(0.55, 2.4, 6, 12), mat("#265c3a", 0.98));
      hedge.position.set(x, 0.55, 15.2); hedge.rotation.z = Math.PI / 2; hedge.castShadow = true; root.add(hedge);
    }
  }

  // People
  const staffRigs = CAMPUS_STAFF.map((person, i) => {
    const rig = makePerson({ female: person.female, suit: person.suit, accent: person.accent, skin: person.skin, hair: i % 2 ? "#17110c" : "#33241a" });
    rig.group.position.set(person.position.x, 0, person.position.z);
    rig.group.rotation.y = person.facing;
    rig.group.add(nameSprite(person.role));
    root.add(rig.group);
    // Soft gold ring marks who can be talked to.
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.52, 0.64, 36),
      new THREE.MeshBasicMaterial({ color: GOLD, transparent: true, opacity: 0.75, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(person.position.x, 0.06, person.position.z);
    root.add(ring);
    return { person, rig, ring };
  });

  const player = makePerson({ female: false, suit: "#31597e", accent: GOLD, skin: "#c68863", student: true });
  player.group.rotation.y = Math.PI;
  root.add(player.group);

  // Walls between the camera and the student fade out, dollhouse style,
  // so a door sign or the glass facade never swallows the view.
  const fadeGroups = [partitionGroup, facadeGroup].map((group) => {
    const materials: THREE.Material[] = [];
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.material) return;
      const clone = (mesh.material as THREE.Material).clone();
      clone.transparent = true;
      clone.userData.baseOpacity = clone.opacity;
      mesh.material = clone;
      materials.push(clone);
    });
    return { materials, opacity: 1 };
  });
  const applyFade = (index: number, target: number, dt: number) => {
    const g = fadeGroups[index];
    g.opacity += (target - g.opacity) * Math.min(1, dt * 9);
    g.materials.forEach((m) => {
      m.opacity = (m.userData.baseOpacity as number) * g.opacity;
      m.depthWrite = g.opacity > 0.6;
    });
  };

  // State and input
  let pos: Vec2 = { ...PLAYER_SPAWN };
  let yaw = 0;
  let pitch = 0.44;
  let distance = 6.2;
  let overview = false;
  let paused = false;
  let joystick = { x: 0, y: 0 };
  const keys = new Set<string>();
  let walkPhase = 0;
  let lastNear: string | null = null;
  let lastRoom: CampusRoomId | "corridor" = "lobby";
  let disposed = false;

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
    pitch = Math.min(1.15, Math.max(0.28, pitch + (e.clientY - dragging.y) * 0.004));
    dragging = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const onPointerUp = () => { dragging = null; };
  const onWheel = (e: WheelEvent) => {
    distance = Math.min(13, Math.max(5.5, distance + e.deltaY * 0.01));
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
    camera.fov = camera.aspect < 0.7 ? 55 : 46;
    camera.updateProjectionMatrix();
  };
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  const clock = new THREE.Clock();
  const cameraTarget = new THREE.Vector3(0, 1, 8);
  let raf = 0;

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
    if (keys.has("q")) yaw += dt * 1.6;
    if (keys.has("e")) yaw -= dt * 1.6;

    const moving = !paused && !overview && Math.hypot(inputX, inputY) > 0.08;
    if (moving) {
      const forward = { x: Math.sin(yaw), z: -Math.cos(yaw) };
      const right = { x: Math.cos(yaw), z: Math.sin(yaw) };
      const world = {
        x: right.x * inputX - forward.x * inputY,
        z: right.z * inputX - forward.z * inputY,
      };
      const before = pos;
      const substeps = Math.max(1, Math.ceil(dt / 0.016));
      for (let i = 0; i < substeps; i++) pos = stepPosition(pos, world, dt / substeps);
      const moved = Math.hypot(pos.x - before.x, pos.z - before.z);
      walkPhase += dt * (moved > 0.001 ? 9.5 : 3);
      const targetAngle = Math.atan2(world.x, world.z);
      let diff = targetAngle - player.group.rotation.y;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      player.group.rotation.y += diff * Math.min(1, dt * 12);
    }
    player.group.position.set(pos.x, 0, pos.z);
    const swing = moving ? Math.sin(walkPhase) * 0.62 : 0;
    player.legL.rotation.x += (swing - player.legL.rotation.x) * 0.35;
    player.legR.rotation.x += (-swing - player.legR.rotation.x) * 0.35;
    player.armL.rotation.x += (-swing * 0.8 - player.armL.rotation.x) * 0.35;
    player.armR.rotation.x += (swing * 0.8 - player.armR.rotation.x) * 0.35;
    player.body.position.y = moving ? Math.abs(Math.sin(walkPhase)) * 0.05 : Math.sin(t * 1.6) * 0.012;

    staffRigs.forEach(({ person, rig, ring }, i) => {
      rig.body.position.y = Math.sin(t * 1.4 + i * 1.7) * 0.014;
      rig.armL.rotation.x = Math.sin(t * 1.1 + i) * 0.07;
      rig.armR.rotation.x = -Math.sin(t * 1.1 + i) * 0.07;
      (ring.material as THREE.MeshBasicMaterial).opacity = 0.55 + Math.sin(t * 2.4 + i) * 0.25;
      const d = Math.hypot(pos.x - person.position.x, pos.z - person.position.z);
      if (d < 4) {
        const target = Math.atan2(pos.x - person.position.x, pos.z - person.position.z);
        let diff = target - rig.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        rig.group.rotation.y += diff * Math.min(1, dt * 4);
      }
    });

    const near = nearestStaff(pos)?.id ?? null;
    if (near !== lastNear) { lastNear = near; callbacks.onNear(near); }
    const room = roomAt(pos);
    if (room !== lastRoom) { lastRoom = room; callbacks.onRoom(room); }

    const overviewScale = camera.aspect >= 1.2 ? 1 : camera.aspect >= 0.8 ? 1.35 : 1.9;
    const desired = overview
      ? new THREE.Vector3(0, 34 * overviewScale, 27 * overviewScale)
      : new THREE.Vector3(
          pos.x - Math.sin(yaw) * Math.cos(pitch) * distance,
          1.4 + Math.sin(pitch) * distance,
          pos.z + Math.cos(yaw) * Math.cos(pitch) * distance,
        );
    camera.position.lerp(desired, 1 - Math.exp(-dt * (overview ? 2.6 : 7)));
    const look = overview ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(pos.x, 1.45, pos.z);
    cameraTarget.lerp(look, 1 - Math.exp(-dt * 8));
    camera.lookAt(cameraTarget);
    const partitionBetween =
      (camera.position.z > -2 && pos.z < -2.3) || (camera.position.z < -2 && pos.z > -1.7);
    applyFade(0, overview || !partitionBetween ? 1 : 0.1, dt);
    applyFade(1, overview || camera.position.z < 12.7 ? 1 : 0.06, dt);
    renderer.render(scene, camera);
  };
  camera.position.set(0, 8, 19);
  animate();

  return {
    setJoystick(x, y) { joystick = { x, y }; },
    setPaused(p) { paused = p; keys.clear(); joystick = { x: 0, y: 0 }; },
    setOverview(o) { overview = o; },
    setNight(night) {
      scene.background = new THREE.Color(night ? "#0c1424" : "#bcd6e8");
      scene.fog = new THREE.Fog(night ? "#0c1424" : "#bcd6e8", 85, 170);
      hemi.intensity = night ? 0.42 : 1.05;
      sun.intensity = night ? 0.35 : 2.0;
      sun.color = new THREE.Color(night ? "#8fb4e0" : "#fff1d8");
      roomLights.forEach((p) => { p.intensity = night ? 26 : 12; });
      pendants.forEach((p) => {
        (p.material as THREE.MeshStandardMaterial).emissiveIntensity = night ? 1.8 : 0.9;
      });
      renderer.toneMappingExposure = night ? 1.15 : 1.08;
    },
    teleport(room) {
      const target = CAMPUS_ROOMS.find((r) => r.id === room);
      if (!target) return;
      pos = { ...target.arrival };
      yaw = 0;
      overview = false;
      player.group.rotation.y = Math.PI;
    },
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
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
