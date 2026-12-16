import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  CAMPUS_BOUNDS,
  CAMPUS_ROOMS,
  CAMPUS_STAFF,
  DOOR_CENTRES,
  PLAYER_SPAWN,
  hasLineOfSight,
  isBlocked,
  nearestStaff,
  resolveCamera,
  roomAt,
  stepPosition,
  type Vec2,
} from "../../src/components/campus/campus-data";

/** Walk in a fixed direction for a simulated duration at 60fps. */
function walk(from: Vec2, input: Vec2, seconds: number): Vec2 {
  let pos = { ...from };
  for (let i = 0; i < seconds * 60; i++) pos = stepPosition(pos, input, 1 / 60);
  return pos;
}

describe("campus movement and collision", () => {
  test("spawn and every quick-access arrival are unblocked", () => {
    expect(isBlocked(PLAYER_SPAWN)).toBe(false);
    for (const room of CAMPUS_ROOMS) expect(isBlocked(room.arrival)).toBe(false);
  });

  test("the player walks north from the lobby and is stopped by the reception desk", () => {
    const pos = walk(PLAYER_SPAWN, { x: 0, z: -1 }, 4);
    expect(pos.z).toBeLessThan(PLAYER_SPAWN.z - 2.5);
    // Desk front edge is z=5.65; the player radius keeps them in front of it.
    expect(pos.z).toBeGreaterThan(5.6);
    expect(isBlocked(pos)).toBe(false);
  });

  test("a partition wall blocks, and each door gap lets the player through", () => {
    const atWall = walk({ x: 0, z: 0.5 }, { x: 0, z: -1 }, 3);
    expect(atWall.z).toBeGreaterThan(-2);
    for (const x of DOOR_CENTRES) {
      const through = walk({ x, z: 0.5 }, { x: 0, z: -1 }, 1.2);
      expect(through.z).toBeLessThan(-2.4);
    }
  });

  test("vertical room walls and main furniture block the player", () => {
    expect(walk({ x: 8, z: -5 }, { x: 1, z: 0 }, 3).x).toBeLessThan(10);
    expect(walk({ x: 5, z: -5.4 }, { x: 0, z: -1 }, 3).z).toBeGreaterThan(-8.2);
    expect(walk({ x: 15, z: -7 }, { x: 0, z: -1 }, 3).z).toBeGreaterThan(-9.6);
  });

  test("the player slides along a wall instead of sticking", () => {
    const pos = walk({ x: 0, z: -1.2 }, { x: 1, z: -1 }, 0.6);
    expect(pos.x).toBeGreaterThan(1);
    expect(pos.z).toBeGreaterThan(-2);
  });

  test("bounds hold and a stalled frame cannot tunnel through a wall", () => {
    const far = walk({ x: 18, z: 12 }, { x: 1, z: 1 }, 5);
    expect(far.x).toBeLessThanOrEqual(CAMPUS_BOUNDS.maxX);
    expect(far.z).toBeLessThanOrEqual(CAMPUS_BOUNDS.maxZ);
    const stalled = stepPosition({ x: 0, z: -1.4 }, { x: 0, z: -1 }, 10);
    expect(stalled.z).toBeGreaterThan(-2);
  });

  test("zero and non-finite input do not move the player", () => {
    expect(stepPosition(PLAYER_SPAWN, { x: 0, z: 0 }, 0.016)).toEqual(PLAYER_SPAWN);
    expect(stepPosition(PLAYER_SPAWN, { x: Number.NaN, z: 0 }, 0.016)).toEqual(PLAYER_SPAWN);
  });
});

describe("campus rooms and interaction", () => {
  test("each area is named from its real position", () => {
    expect(roomAt({ x: 0, z: 9 })).toBe("lobby");
    expect(roomAt({ x: 0, z: -0.5 })).toBe("corridor");
    expect(roomAt({ x: 15, z: -6 })).toBe("admissions");
    expect(roomAt({ x: 5, z: -6 })).toBe("supervisors");
    expect(roomAt({ x: -5, z: -6 })).toBe("administration");
    expect(roomAt({ x: -15, z: -6 })).toBe("support");
  });

  test("every staff member can actually be reached and talked to", () => {
    // A standing point in front of each desk/office, inside talk range.
    const standingPoints: Record<string, Vec2> = {
      reception: { x: 0, z: 6.2 },
      "admissions-officer": { x: 12.6, z: -9.8 },
      "finance-scholarships": { x: 17.4, z: -9.8 },
      "academic-supervisor": { x: 3.5, z: -5.8 },
      "exams-appeals": { x: 6.5, z: -5.8 },
      administration: { x: -5, z: -9.9 },
      support: { x: -13.2, z: -6.8 },
    };
    for (const person of CAMPUS_STAFF) {
      const point = standingPoints[person.id];
      expect(point).toBeDefined();
      expect(isBlocked(point)).toBe(false);
      expect(nearestStaff(point)?.id).toBe(person.id);
    }
    expect(nearestStaff(PLAYER_SPAWN)).toBeNull();
  });

  test("staff are role specialists, and the owner's examples are preview paths", () => {
    const questions = CAMPUS_STAFF.flatMap((p) => p.topics.map((t) => t.question)).join(" | ");
    for (const example of ["أسجل", "أدفع", "منح", "التماس", "الفصل الثاني"]) {
      expect(questions).toContain(example);
    }
    for (const person of CAMPUS_STAFF) {
      expect(person.specialty.length).toBeGreaterThan(10);
      expect(person.topics.length).toBeGreaterThanOrEqual(2);
      for (const topic of person.topics) {
        // Preview honesty: labelled, and no copied prices or live claims.
        expect(topic.answer.startsWith("مسار معاينة")).toBe(true);
        expect(topic.answer).not.toMatch(/\$\s?\d|\d+\s?(دولار|%)|30 يوم/);
      }
    }
    // The blocked-semester example names the blocker, not a generic appeal.
    const supervisor = CAMPUS_STAFF.find((p) => p.id === "academic-supervisor")!;
    const semester = supervisor.topics.find((t) => t.id === "semester-two")!;
    expect(semester.answer).toContain("غير مرفوعة أو غير معتمدة");
  });
});

describe("campus camera and talk boundaries", () => {
  test("quick access puts the camera inside the same room, not behind a wall", () => {
    for (const room of CAMPUS_ROOMS) {
      const distance = room.id === "lobby" ? 4.15 : 3.65;
      const eye = resolveCamera(room.arrival, { x: room.arrival.x + 0.45, z: room.arrival.z + distance });
      expect(roomAt(eye)).toBe(room.id);
      expect(hasLineOfSight(room.arrival, eye)).toBe(true);
    }
  });

  test("the camera collides with partitions, room walls, feature wall and outer walls", () => {
    // North of the z=-2 partition, eye wanted in the lobby: pulled inside.
    expect(resolveCamera({ x: 0, z: -3 }, { x: 0, z: 3 }).z).toBeLessThan(-2.16);
    // A real door gap stays passable.
    expect(resolveCamera({ x: 5, z: -3 }, { x: 5.2, z: 1 }).z).toBe(1);
    // Vertical room wall at x=10, feature wall, and the outer glass.
    expect(resolveCamera({ x: 8, z: -7 }, { x: 14, z: -7 }).x).toBeLessThan(9.84);
    expect(resolveCamera({ x: 0, z: 2.2 }, { x: 0, z: -2 }).z).toBeGreaterThan(1.2);
    expect(resolveCamera({ x: 0, z: 10 }, { x: 0, z: 20 }).z).toBeLessThanOrEqual(12.8);
    expect(resolveCamera({ x: -18, z: -7 }, { x: -26, z: -7 }).x).toBeGreaterThanOrEqual(-19.7);
  });

  test("no desk talks through a wall or from another room", () => {
    // Corridor, in range of the exams desk through the partition.
    expect(nearestStaff({ x: 6.5, z: -1.2 })).toBeNull();
    // Admissions side of the x=10 wall, supervisor on the other side.
    expect(nearestStaff({ x: 10.6, z: -7.3 })).toBeNull();
    expect(hasLineOfSight({ x: 6.5, z: -1.2 }, { x: 6.5, z: -7.1 })).toBe(false);
    expect(hasLineOfSight({ x: 5, z: -1.2 }, { x: 5, z: -4 })).toBe(true);
  });

  test("visible centre furniture is solid", () => {
    for (const point of [
      { x: 15, z: -8.5 }, { x: -5, z: -8.6 }, { x: -15.4, z: -9.6 },
      { x: 2.45, z: 7.7 }, { x: 12.6, z: -11.2 }, { x: 18.9, z: -4.9 },
    ]) expect(isBlocked(point)).toBe(true);
  });
});

describe("campus assets", () => {
  const root = join(import.meta.dir, "..", "..");
  const scene = readFileSync(join(root, "src/components/campus/campus-scene.ts"), "utf8");

  test("every model and texture the scene loads is committed, documented and phone-sized", () => {
    const models = ["man-suit", "woman-suit", "man-casual", "man-elder", "sofa", "armchair",
      "lounge", "chair", "chandelier", "coffee-table", "plant", "pendant"];
    let total = 0;
    for (const name of models) {
      const file = join(root, "public/campus/models", `${name}.glb`);
      expect(existsSync(file)).toBe(true);
      const size = statSync(file).size;
      // The unoptimised characters were 8-11MB each; nothing may creep back.
      expect(size).toBeLessThan(1_300_000);
      total += size;
      expect(readFileSync(file).subarray(0, 4).toString()).toBe("glTF");
    }
    expect(total).toBeLessThan(6_500_000);
    for (const name of ["marble", "parquet", "walnut", "leather", "velvet-navy", "carpet-navy",
      "rug-navy", "rug-burgundy", "rug-teal", "garden", "garden-night"]) {
      expect(existsSync(join(root, "public/campus/tex", `${name}.webp`))).toBe(true);
    }
    const assets = readFileSync(join(root, "public/campus/ASSETS.md"), "utf8");
    for (const name of models) expect(assets).toContain(`${name}.glb`);
    expect(assets).toContain("CC0");
  });

  test("the scene stays a preview: no data, auth, AI or money paths", () => {
    expect(scene).not.toMatch(/fetch\(|\/api\/|prisma|getSession|openai|gemini/i);
    // Rigged people with a real walk clip, and a fallback if a file fails.
    expect(scene).toContain('"Walk"');
    expect(scene).toContain("fallbackPerson");
  });

  test("every character GLB really carries idle, walk and talk clips", () => {
    for (const name of ["man-suit", "woman-suit", "man-casual", "man-elder"]) {
      const file = readFileSync(join(root, "public/campus/models", `${name}.glb`));
      const jsonLength = file.readUInt32LE(12);
      const gltf = JSON.parse(file.subarray(20, 20 + jsonLength).toString("utf8"));
      const clips = (gltf.animations ?? []).map((a: { name: string }) => a.name);
      expect(clips).toContain("Idle");
      expect(clips).toContain("Walk");
      expect(clips).toContain("Talk with gestures");
      expect(gltf.skins?.length).toBeGreaterThan(0);
    }
  });

  test("campus tests are wired into the CI regression script", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts["test:campus"]).toContain("tests/campus/campus.test.ts");
    expect(pkg.scripts["test:audit-regressions"]).toContain("test:campus");
  });

  test("screens cannot imply live state and the garden is a documented photograph", () => {
    expect(scene).toContain("معاينة تجريبية");
    expect(scene).toContain("غير متصل ببيانات المنصة بعد");
    const assets = readFileSync(join(root, "public/campus/ASSETS.md"), "utf8");
    expect(assets).toContain("Ninomaru Teien");
    expect(assets).toContain("CMU Graphics Lab");
    expect(assets).toContain("may not be resold");
  });

  test("the colonnade columns are solid and the doors stay walkable", () => {
    expect(isBlocked({ x: 8, z: 1.2 })).toBe(true);
    for (const x of DOOR_CENTRES) {
      expect(walk({ x, z: 0.5 }, { x: 0, z: -1 }, 1.2).z).toBeLessThan(-2.4);
    }
  });
});
