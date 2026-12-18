import { describe, test, expect } from "bun:test";
import {
  atStairs, campusRoute, directory, deskStop, faculty, facultyNear, stairLanding,
  upperSolid, upperWalls, isBlocked, hasLineOfSight, segmentEntry, stepPosition,
  PLAYER_RADIUS, PLAYER_SPAWN, CAMPUS_COLLIDERS,
} from "../../src/components/campus/campus-data";

describe("campus floor navigation", () => {
  test("all four office doors can be entered and the partitions prevent conversations", () => {
    expect(faculty.map(p => p.id).sort()).toEqual(["advisor", "faculty-exams", "lecturer", "research"]);
    for (const p of faculty) {
      let pos = { x: p.position.x, z: 3 };
      for (let i = 0; i < 84; i++) pos = stepPosition(pos, { x: 0, z: -1 }, 1/60, upperSolid);
      expect(facultyNear(pos)?.id).toBe(p.id);
      for (const other of faculty.filter(q => q.id !== p.id)) {
        expect(hasLineOfSight(pos, other.position, upperWalls)).toBe(false);
      }
    }
  });

  test("landing hotspots are reachable on both floors, not triggered at spawn", () => {
    for (const up of [true, false]) {
      expect(atStairs(stairLanding(up), up)).toBe(true);
      expect(atStairs(up ? { x: 0, z: 3.4 } : PLAYER_SPAWN, up)).toBe(false);
      expect(isBlocked(stairLanding(up), up ? upperSolid : CAMPUS_COLLIDERS)).toBe(false);
    }
  });

  test("guidance connects each desk, spawn, lift and landing without crossing any wall, person or furniture", () => {
    for (const up of [true, false]) {
      const solids = up ? upperSolid : CAMPUS_COLLIDERS;
      const starts = [up ? { x: 0, z: 3.4 } : PLAYER_SPAWN, stairLanding(up),
        ...directory.filter(d => faculty.includes(d) === up).map(deskStop)];
      if (!up) starts.push({ x: 16.202, z: -9.292 }, { x: -9.3, z: -2.8 }, { x: 15, z: -11 });
      for (const start of starts) {
        for (const desk of directory) {
          const path = campusRoute(start, up, desk.id);
          expect(path[0]).toEqual(start);
          expect(path.at(-1)).toEqual(faculty.includes(desk) === up ? deskStop(desk) : stairLanding(up));
          for (let i = 1; i < path.length; i++) {
            const blocked = solids.find(c => segmentEntry(path[i-1], path[i], c, PLAYER_RADIUS - 1e-6) !== null);
            expect(blocked).toBeUndefined();
          }
        }
      }
    }
    expect(campusRoute(PLAYER_SPAWN, false, "missing")).toEqual([]);
  });
});
