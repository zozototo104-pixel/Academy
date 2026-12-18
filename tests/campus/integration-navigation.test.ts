import { expect, test } from "bun:test";
import {
  CAMERA_COLLIDERS, CAMPUS_COLLIDERS, deskStop, FURNITURE_COLLIDERS, directory, faculty, facultyNear,
  hasLineOfSight, isBlocked, nearestStaff, resolveCamera, stepPosition,
  upperDesks, upperSolid, upperWalls,
} from "../../src/components/campus/campus-data";
import { deskFor, services, suggest, visits } from "../../src/components/campus/campus-services";
import { isKnownAppPath, routeStateFromLocation } from "../../src/lib/app-routes";

test("Arabic questions rank the specific service before general registration", () => {
  for (const [q, topic] of [
    ["أُرِيدُ التَّسْجِيل", "register"], ["متابعة طلب القبول", "status"], ["رفع مستند ناقص", "status"],
    ["طلب لقاء مع المشرف", "contact"], ["سَدَاد الفاتورة", "pay"], ["فصلي الثاني مقفل", "semester-two"],
    ["طلب إعفاء", "scholarship"], ["تقسيط الرسوم", "installments"], ["دخول Zoom", "lecture"],
    ["أبحث عن مشرفي", "contact"], ["تقديم التماس", "appeal"], ["محاولات امتحاني", "attempts"], ["تجديد الفصل الثاني", "renew"],
    ["محاضر بشري", "mode"], ["أين وصلت في وحداتي", "progress"], ["الزر لا يعمل", "bug"],
  ] as const) expect(suggest(q)[0]?.id).toBe(topic);
  expect(suggest("  ")).toEqual([]);
  expect(new Set(visits.map(v => v.id)).size).toBe(visits.length);
  expect(new Set(directory.map(p => p.id)).size).toBe(directory.length);
});

test("each suggested office is reachable and actions resolve through the platform router", () => {
  for (const { id } of visits) {
    const person = deskFor(id)!;
    const near = faculty.includes(person) ? facultyNear : nearestStaff;
    expect(near(deskStop(person))?.id).toBe(person.id);
    for (const [label, href] of services[id]) {
      expect(label.trim().length).toBeGreaterThan(0);
      const url = new URL(href, "https://campus.invalid");
      expect(url.origin).toBe("https://campus.invalid");
      expect(isKnownAppPath(url.pathname)).toBe(true);
      const state = routeStateFromLocation(url.pathname, url.search);
      if (href === "/verify") {
        expect(id).toBe("certificates");
        expect(state.view).toBe("verify");
        continue;
      }
      expect(["apply", "auth", "contact", "dashboard", "programs"]).toContain(state.view);
      if (id === "status") expect(state.applyTab).toBe("track");
    }
  }
  for (const [query, tab] of [["بحث التخرج", "thesis"], ["شهادتي", "certs"]]) {
    expect(services[suggest(query)[0].id].map(a => a[1])).toContain("/dashboard?tab=" + tab);
  }
  expect(deskFor("contact")?.id).toBe("advisor");
  expect(deskFor("lecture")?.id).toBe("lecturer");
  expect(deskFor("appeal")?.id).toBe("faculty-exams");
  expect(deskFor("certificates")?.id).toBe("research");
});

test("stalled frames against a desk cannot push a visitor through to staff", () => {
  for (const topic of ["contact", "lecture"]) {
    const person = deskFor(topic)!;
    for (const fps of [24, 120]) {
      let pos = deskStop(person);
      const delta = { x: person.position.x - pos.x, z: person.position.z - pos.z };
      for (let i = 0; i < fps; i++) {
        pos = stepPosition(pos, delta, i % 4 === 0 ? 3 : 1 / fps, upperSolid);
        expect(isBlocked(pos, upperSolid)).toBe(false);
      }
      expect((person.position.z - pos.z) * delta.z).toBeGreaterThan(0);
      expect(facultyNear(pos)?.id).toBe(person.id);
      const eye = resolveCamera(pos, { x: -pos.x, z: -10 }, .18, upperWalls);
      expect(hasLineOfSight(pos, eye, upperWalls)).toBe(true);
    }
  }
});

test("every map desk stop frames its speaker without entering a wall or desk", () => {
  // Haris iPhone 2026-12-17: map -> research opened the card over a close
  // blue surface with no desk/person. Geometry alone cannot prove the
  // rendered frame (the e2e dataset gate covers that), but every desk must
  // at least satisfy the speaker-camera contract the scene implements:
  // stop in talk range, clear sightline, camera 2m from the speaker on the
  // visitor side, outside walls and the desk itself.
  for (const person of directory) {
    const up = faculty.includes(person);
    const stop = deskStop(person);
    const walls = up ? upperWalls : CAMERA_COLLIDERS;
    expect(isBlocked(stop, up ? upperSolid : CAMPUS_COLLIDERS)).toBe(false);
    expect(hasLineOfSight(stop, person.position, walls)).toBe(true);
    const d = Math.hypot(stop.x - person.position.x, stop.z - person.position.z);
    const k = Math.min(1, 2 / Math.max(.01, d));
    const camera = {
      x: person.position.x + (stop.x - person.position.x) * k,
      z: person.position.z + (stop.z - person.position.z) * k,
    };
    expect(Math.hypot(camera.x - person.position.x, camera.z - person.position.z))
      .toBeCloseTo(Math.min(d, 2), 5);
    expect(hasLineOfSight(camera, person.position, walls)).toBe(true);
    const desks = up ? upperDesks : FURNITURE_COLLIDERS.filter(c => /desk|island|table/.test(c.id));
    expect(isBlocked(camera, desks, 0)).toBe(false);
  }
});
