import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");

describe("Stage 4 — Lecture & Meeting Room UI Status, Recovery & Anti-Duplicate Guards", () => {
  test("LectureHallStatus classifies official lecture session states into جارٍ / متاح / غير متاح / انتهى", async () => {
    const mod = await import("../../src/components/campus/LectureHallStatus");
    expect(typeof mod.lectureOfficialStatus).toBe("function");

    const now = Date.parse("2026-12-27T12:00:00Z");
    expect(mod.lectureOfficialStatus({ open: true, live: true, endsAt: "2026-12-27T13:00:00Z" }, now).label).toBe("جارٍ");
    expect(mod.lectureOfficialStatus({ open: true, live: false, early: true, endsAt: "2026-12-27T13:00:00Z" }, now).label).toBe("متاح");
    expect(mod.lectureOfficialStatus({ open: false, live: false, endsAt: "2026-12-27T13:00:00Z" }, now).label).toBe("غير متاح");
    expect(mod.lectureOfficialStatus({ open: false, live: false, endsAt: "2026-12-27T11:00:00Z" }, now).label).toBe("انتهى");
  });

  test("lecture-room-client notifies waiting/left in campus embed and restores #academy-room on status 3 disconnect", () => {
    const src = readFileSync(path.join(ROOT, "public/lecture-room-client.js"), "utf8");
    // Preserve mandatory existing strings verbatim
    expect(src).toContain("if (event?.status === 2) { sdkVisible(attempt); campusStatus(true, 'connected') }");
    expect(src).toContain("if (event?.status === 3) campusStatus(false, 'disconnected')");
    expect(src).toContain("if (event?.status === 4) campusStatus(false, 'reconnecting')");
    // Waiting room status propagation
    expect(src).toContain("campusStatus(false, 'waiting')");
    // Left notification inside campus iframe instead of loading /dashboard inside the blackboard
    expect(src).toContain("campusStatus(false, 'left')");
    // Disconnect recovery restores room UI and reload button
    expect(src).toContain("انتهى اتصال Zoom. يمكنك إعادة تحميل القاعة أو الرجوع إلى المحاضرات.");
  });

  test("CampusJoin handles waiting/left notices and dispatches campus-zoom-close for embedded return", async () => {
    const { zoomConnectionNotice } = await import("../../src/components/campus/CampusJoin");
    expect(zoomConnectionNotice(false, "waiting")).toContain("غرفة انتظار");
    expect(zoomConnectionNotice(false, "left")).toContain("أُغلقت شاشة Zoom");

    const src = readFileSync(path.join(ROOT, "src/components/campus/CampusJoin.tsx"), "utf8");
    expect(src).toContain("campus-zoom-close");
    expect(src).toContain("جارٍ تحميل شاشة قاعة Zoom داخل المقر");
  });

  test("CampusBoard displays LectureHallStatusPill while keeping EmbeddedZoomScreen signature intact", () => {
    const src = readFileSync(path.join(ROOT, "src/components/campus/CampusBoard.tsx"), "utf8");
    expect(src).toContain("LectureHallStatusPill");
    expect(src).toContain("<EmbeddedZoomScreen id={id} connected={connected} onStatus={setZoomStatus}/>");
  });

  test("StudentLectures blocks duplicate join attempts while joining, embedded Zoom is open, or closing", () => {
    const src = readFileSync(path.join(ROOT, "src/components/aact/StudentLectures.tsx"), "utf8");
    expect(src).toContain("joiningRef");
    expect(src).toContain("if (joiningRef.current || embeddedZoom || zoomClosingRef.current) return");
  });

  test("CampusMeetingArrival checks WebGL2 upfront and lets skip immediately seat into lightweight view", () => {
    const src = readFileSync(path.join(ROOT, "src/components/campus/CampusMeetingArrival.tsx"), "utf8");
    expect(src).toContain("if (!ready) return light()");
    expect(src).toContain("typeof window.WebGL2RenderingContext === 'undefined'");
  });
});
