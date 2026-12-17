import { expect, test } from "bun:test";
import {
  deskStop, directory, faculty, facultyNear, hasLineOfSight, isBlocked, nearestStaff,
  resolveCamera, stepPosition, upperSolid, upperWalls,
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
