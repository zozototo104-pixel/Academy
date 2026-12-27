"use client";

import type { UnitExamListState } from "@/lib/unit-exam-list-state";

export type OfficialExamStatusCode = "active" | "available" | "ended" | "unavailable";

export type OfficialExamStatusMeta = {
  code: OfficialExamStatusCode;
  label: "جارٍ" | "متاح" | "انتهى" | "غير متاح";
  badgeClass: string;
};

type SemesterExamStatusInput = {
  id: string;
  title: string;
  semester: number;
  decisionBrief?: {
    decision: { status: string } | null;
    periodEnded: boolean;
    periodEndAt: string | null;
    examTaken: boolean;
    pendingCount: number;
    provisionalAverage: number | null;
    units: { total: number; graded: number; missingTitles: string[] };
    assignments: { total: number; submitted: number; missingTitles: string[] };
  } | null;
  progression?: { open: boolean; reasons?: string[] };
  activityWindow?: { open: boolean; canResume?: boolean; message?: string };
  readiness?: { readyMarked: boolean };
  tuitionGate?: { allowed: boolean; message?: string };
};

type UnitExamStatusInput = {
  examListState?: UnitExamListState | null;
  examSummary?: { detail: string; action?: "start" | "resume" | "appeal" };
  progression?: { open: boolean };
};

const ENDED_UNIT_STATES = new Set<string>([
  "PASSED",
  "GRADING",
  "REVIEW",
  "EXPIRED",
  "FAILED",
  "MAX_ATTEMPTS",
  "SUBMITTED",
]);

export function semesterExamOfficialStatus(exam: SemesterExamStatusInput): OfficialExamStatusMeta {
  const decisionStatus = exam.decisionBrief?.decision?.status ?? "NONE";
  if (decisionStatus === "DECIDED" || exam.decisionBrief?.periodEnded) {
    return {
      code: "ended",
      label: "انتهى",
      badgeClass: "border-slate-300/40 bg-slate-500/25 text-slate-100",
    };
  }
  if (exam.activityWindow?.canResume) {
    return {
      code: "active",
      label: "جارٍ",
      badgeClass: "border-sky-300/60 bg-sky-500/25 text-sky-100",
    };
  }
  const ready =
    (exam.semester === 1 || exam.progression?.open) &&
    exam.tuitionGate?.allowed &&
    exam.readiness?.readyMarked &&
    exam.activityWindow?.open;
  if (ready) {
    return {
      code: "available",
      label: "متاح",
      badgeClass: "border-emerald-300/60 bg-emerald-500/25 text-emerald-100",
    };
  }
  return {
    code: "unavailable",
    label: "غير متاح",
    badgeClass: "border-amber-300/50 bg-amber-500/20 text-amber-100",
  };
}

export function unitExamOfficialStatus(unit: UnitExamStatusInput): OfficialExamStatusMeta {
  if (unit.examListState === "STARTED" || unit.examSummary?.action === "resume") {
    return {
      code: "active",
      label: "جارٍ",
      badgeClass: "border-sky-300/60 bg-sky-500/25 text-sky-100",
    };
  }
  if (unit.examListState && ENDED_UNIT_STATES.has(unit.examListState)) {
    return {
      code: "ended",
      label: "انتهى",
      badgeClass: "border-slate-300/40 bg-slate-500/25 text-slate-100",
    };
  }
  const canStart =
    (unit.examSummary?.action === "start" && unit.progression?.open !== false) ||
    (!unit.examSummary && unit.examListState === "AVAILABLE" && unit.progression?.open !== false);
  if (canStart) {
    return {
      code: "available",
      label: "متاح",
      badgeClass: "border-emerald-300/60 bg-emerald-500/25 text-emerald-100",
    };
  }
  return {
    code: "unavailable",
    label: "غير متاح",
    badgeClass: "border-amber-300/50 bg-amber-500/20 text-amber-100",
  };
}

export function ExamStatusPill({ status }: { status: OfficialExamStatusMeta }) {
  return (
    <span
      data-exam-status={status.code}
      className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${status.badgeClass}`}
    >
      {status.label}
    </span>
  );
}

export function ExamSeatBanner({
  programTitle,
  semesterCount,
  unitCount,
  activeCount,
}: {
  programTitle: string;
  semesterCount: number;
  unitCount: number;
  activeCount: number;
}) {
  return (
    <div
      dir="rtl"
      data-campus-exam-seat="true"
      className="mb-3 rounded-xl border border-[#c9a227]/40 bg-[#0b1f34]/90 p-3 text-right text-white shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[11px] font-bold text-amber-200">مقعد الامتحان الرسمي · داخل المقر</p>
          <p className="text-sm font-black">{programTitle}</p>
        </div>
        <div className="flex flex-wrap gap-1.5 text-[11px] font-bold">
          <span className="rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5">
            امتحانات الفصل: {semesterCount}
          </span>
          <span className="rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5">
            اختبارات الوحدات: {unitCount}
          </span>
          {activeCount > 0 && (
            <span className="rounded-full border border-sky-300/60 bg-sky-500/25 px-2.5 py-0.5 text-sky-100">
              محاولات جارية: {activeCount}
            </span>
          )}
        </div>
      </div>
      <p className="mt-1.5 text-[11px] leading-5 text-slate-200">
        معاينة المقعد لا تبدأ المؤقّت ولا تكشف الأسئلة المحمية؛ لا تبدأ أي محاولة إلا بعد التأكيد الصريح داخل شاشة الامتحان الرسمية.
      </p>
    </div>
  );
}
