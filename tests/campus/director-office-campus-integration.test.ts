import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as T from "three";
import {
  atDirectorDoor,
  campusRoute,
  DIRECTOR_OFFICE_WORLD,
  directorDoorArrival,
  directorInteriorArrival,
  directorOfficeStop,
  directory,
  faculty,
  floorOf,
  insideDirectorOffice,
  isBlocked,
  liftStop,
  PLAYER_RADIUS,
  segmentEntry,
  stepPosition,
  stops,
  upperSolid,
  upperWalls,
  type Vec2,
} from "../../src/components/campus/campus-data";
import { findStops, mapSelection } from "../../src/components/campus/CampusMap";
import { walkCampusTask } from "../../src/components/campus/campus-guided-walk";
import { createDirectorOfficeGroup } from "../../src/components/campus/director-office-scene";

const root = join(import.meta.dir, "..", "..");

function pathIsClear(path: Vec2[]) {
  for (let i = 1; i < path.length; i++) {
    const blocked = upperSolid.find((c) => segmentEntry(path[i - 1]!, path[i]!, c, PLAYER_RADIUS - 1e-6) !== null);
    expect(blocked).toBeUndefined();
  }
}

describe("Dr. Mohammad's office integrated into Campus Floor 1", () => {
  test("preserves faculty (4) and directory (11) counts while adding director-office stop on Floor 1", () => {
    expect(faculty).toHaveLength(4);
    expect(directory).toHaveLength(11);
    expect(stops.some((s) => s.id === "director-office")).toBe(true);
    expect(floorOf("director-office")).toBe(1);
    expect(directorOfficeStop.role).toBe("مكتب الدكتور محمد — مدير الأكاديمية");
  });

  test("doorway opening and office interior are unobstructed and walls/furniture block clipping", () => {
    expect(isBlocked(directorDoorArrival, upperSolid)).toBe(false);
    expect(isBlocked(directorInteriorArrival, upperSolid)).toBe(false);
    expect(atDirectorDoor(directorDoorArrival)).toBe(true);
    expect(insideDirectorOffice(directorDoorArrival)).toBe(false);
    expect(insideDirectorOffice(directorInteriorArrival)).toBe(true);

    // Door center is open between south-west and south-east segments.
    const doorCenter = { x: DIRECTOR_OFFICE_WORLD.x, z: DIRECTOR_OFFICE_WORLD.doorZ };
    expect(isBlocked(doorCenter, upperWalls)).toBe(false);

    // Perimeter walls block walking straight through them.
    let west = { x: 4.9, z: 8.3 };
    for (let i = 0; i < 120; i++) west = stepPosition(west, { x: -1, z: 0 }, 1 / 60, upperSolid);
    expect(west.x).toBeGreaterThan(3.9 + PLAYER_RADIUS);

    let south = { x: 6.8, z: 7.45 };
    for (let i = 0; i < 120; i++) south = stepPosition(south, { x: 0, z: 1 }, 1 / 60, upperSolid);
    // Stopped by the walnut desk in front of the director chair.
    expect(south.z).toBeLessThan(8.94 - 0.4);
  });

  test("campusRoute connects lift <-> doorway <-> interior <-> reception cleanly with zero collisions", () => {
    const toOffice = campusRoute(liftStop(1), true, "director-office", false);
    expect(toOffice.length).toBeGreaterThan(1);
    expect(toOffice.at(-1)).toEqual(directorInteriorArrival);
    pathIsClear(toOffice);

    // From lobby (Floor 0), cross-floor guidance routes to the ground-floor lift.
    const fromLobby = campusRoute({ x: 0, z: 8.7 }, false, "director-office", false);
    expect(fromLobby.length).toBeGreaterThan(1);
    expect(fromLobby.at(-1)).toEqual(liftStop(0));

    // From inside office back to Floor 0 reception routes cleanly back to Floor 1 lift.
    const backOut = campusRoute(directorInteriorArrival, true, "reception", false);
    expect(backOut.length).toBeGreaterThan(1);
    pathIsClear(backOut);
  });

  test("automatic guided walk rides the lift from Floor 0 to Floor 1, enters the office, and respects cancellation", async () => {
    function makeHarness(start: Vec2 & { floor: number }) {
      let position = { ...start };
      let now = 0;
      let serial = 0;
      const frames = new Map<number, (t: number) => void>();
      const events: string[] = [];
      const controller = new AbortController();
      const clock = {
        request(fn: (t: number) => void) { frames.set(++serial, fn); return serial; },
        cancel(id: number) { frames.delete(id); },
      };
      const scene = {
        location: () => ({ ...position }),
        guide: (id: string | null) => { events.push(`guide:${id ?? "none"}`); },
        followGuidePoint: (p: Vec2) => { position = { ...p, floor: position.floor }; },
        rideLift: async (floor: number, signal: AbortSignal) => {
          if (signal.aborted) return false;
          events.push(`lift:${position.floor}->${floor}`);
          position = { ...liftStop(floor), floor };
          return true;
        },
      };
      const tick = async () => {
        now += 50;
        const cbs = [...frames.values()];
        frames.clear();
        cbs.forEach((cb) => cb(now));
        await Promise.resolve();
      };
      return { scene, clock, controller, events, frames, getPos: () => position, tick };
    }

    const h = makeHarness({ x: 0, z: 8.7, floor: 0 });
    let done = false;
    const promise = walkCampusTask(h.scene, "director-office", { clock: h.clock, signal: h.controller.signal })
      .finally(() => { done = true; });
    for (let i = 0; !done && i < 1500; i++) await h.tick();
    expect(await promise).toBe("arrived");
    expect(h.events).toContain("lift:0->1");
    expect(h.getPos().floor).toBe(1);
    expect(insideDirectorOffice(h.getPos())).toBe(true);
    expect(h.events.at(-1)).toBe("guide:none");

    // Cancel mid-walk aborts cleanly without claiming arrival.
    const c = makeHarness({ x: 0, z: 8.7, floor: 0 });
    const cancelled = walkCampusTask(c.scene, "director-office", { clock: c.clock, signal: c.controller.signal });
    await c.tick();
    c.controller.abort();
    expect(await cancelled).toBe("cancelled");
    expect(c.frames.size).toBe(0);
    expect(c.getPos().floor).toBe(0);
  });

  test("CampusMap search resolves Arabic queries to director-office first", () => {
    for (const q of ["مكتب الدكتور محمد", "الدكتور محمد", "مدير الأكاديمية", "مكتب المدير"]) {
      const results = findStops(q);
      expect(results[0]?.id, q).toBe("director-office");
      expect(mapSelection(results, undefined, [])?.id).toBe("director-office");
    }
  });

  test("reusable createDirectorOfficeGroup supports custom plaque labels and disposes cleanly", () => {
    const seen: Array<{ label: string; id: string }> = [];
    let disposedTextures = 0;
    const built = createDirectorOfficeGroup(
      (label, id) => {
        seen.push({ label, id });
        const tex = new T.Texture();
        tex.addEventListener("dispose", () => disposedTextures++);
        return tex;
      },
      { entryLabel: "مكتب الدكتور محمد — مدير الأكاديمية", deskLabel: "الدكتور محمد" },
    );
    expect(seen).toEqual([
      { label: "مكتب الدكتور محمد — مدير الأكاديمية", id: "entry" },
      { label: "الدكتور محمد", id: "desk" },
    ]);
    built.dispose();
    built.dispose();
    expect(disposedTextures).toBe(2);
    expect(built.group.children).toHaveLength(0);
  });

  test("campus-scene.ts keeps Director Office lazy-loaded and preserves preview-only invariant", () => {
    const scene = readFileSync(join(root, "src/components/campus/campus-scene.ts"), "utf8");
    expect(scene).toContain("ensureDirectorOffice");
    expect(scene).toContain('import("./director-office-scene")');
    expect(scene).toContain('import("./director-office-display")');
    expect(scene).toContain("مكتب الدكتور محمد — مدير الأكاديمية");
    expect(scene).not.toMatch(/fetch\(|\/api\/|prisma|getSession|openai|gemini/i);
  });
});
