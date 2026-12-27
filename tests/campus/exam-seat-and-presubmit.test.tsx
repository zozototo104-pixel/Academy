import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");

describe("Stage 3 — Exam Seat Statuses & Pre-Submission Load Recovery", () => {
  test("ExamSeatStatus classifies official semester and unit exam states into جارٍ / متاح / غير متاح / انتهى", async () => {
    const mod = await import("../../src/components/campus/ExamSeatStatus");
    expect(typeof mod.semesterExamOfficialStatus).toBe("function");
    expect(typeof mod.unitExamOfficialStatus).toBe("function");

    expect(
      mod.semesterExamOfficialStatus({
        id: "sem-active",
        title: "امتحان الفصل الأول",
        semester: 1,
        progression: { open: true },
        tuitionGate: { allowed: true },
        readiness: { readyMarked: true },
        activityWindow: { open: true, canResume: true },
      }).label
    ).toBe("جارٍ");

    expect(
      mod.semesterExamOfficialStatus({
        id: "sem-open",
        title: "امتحان الفصل الأول",
        semester: 1,
        progression: { open: true },
        tuitionGate: { allowed: true },
        readiness: { readyMarked: true },
        activityWindow: { open: true, canResume: false },
      }).label
    ).toBe("متاح");

    expect(
      mod.semesterExamOfficialStatus({
        id: "sem-locked",
        title: "امتحان الفصل الثاني",
        semester: 2,
        progression: { open: false, reasons: ["اجتز الفصل الأول"] },
        tuitionGate: { allowed: true },
        readiness: { readyMarked: false },
        activityWindow: { open: false },
      }).label
    ).toBe("غير متاح");

    expect(
      mod.semesterExamOfficialStatus({
        id: "sem-ended",
        title: "امتحان الفصل الأول",
        semester: 1,
        decisionBrief: {
          decision: { status: "DECIDED" },
          periodEnded: true,
          periodEndAt: null,
          examTaken: true,
          pendingCount: 0,
          provisionalAverage: 90,
          units: { total: 1, graded: 1, missingTitles: [] },
          assignments: { total: 1, submitted: 1, missingTitles: [] },
        },
      }).label
    ).toBe("انتهى");

    expect(
      mod.unitExamOfficialStatus({
        examListState: "STARTED",
        examSummary: { detail: "محاولة جارية", action: "resume" },
        progression: { open: true },
      }).label
    ).toBe("جارٍ");

    expect(
      mod.unitExamOfficialStatus({
        examListState: "UNCONFIRMED",
        examSummary: { detail: "متاح", action: "start" },
        progression: { open: true },
      }).label
    ).toBe("متاح");

    expect(
      mod.unitExamOfficialStatus({
        examListState: "PASSED",
        examSummary: { detail: "ناجح" },
        progression: { open: true },
      }).label
    ).toBe("انتهى");

    expect(
      mod.unitExamOfficialStatus({
        examListState: "UNPUBLISHED",
        examSummary: { detail: "مغلق" },
        progression: { open: false },
      }).label
    ).toBe("غير متاح");
  });

  test("CampusExam mounts ExamSeatBanner and ExamStatusPill with official data-exam-status badges", () => {
    const src = readFileSync(path.join(ROOT, "src/components/campus/CampusExam.tsx"), "utf8");
    expect(src).toContain("ExamSeatBanner");
    expect(src).toContain("ExamStatusPill");
    expect(src).toContain("semesterExamOfficialStatus");
    expect(src).toContain("unitExamOfficialStatus");
  });

  test("ExamView offers explicit retry on transient detail load failures without touching submit logic", () => {
    const src = readFileSync(path.join(ROOT, "src/components/aact/ExamView.tsx"), "utf8");
    expect(src).toContain("loadRetry");
    expect(src).toContain("إعادة محاولة تحميل الامتحان");
    expect(src).toContain("transientLoadError");
  });
});
