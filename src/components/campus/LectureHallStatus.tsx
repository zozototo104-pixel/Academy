"use client";

export type OfficialLectureStatusCode = "active" | "available" | "ended" | "unavailable";

export type OfficialLectureStatusMeta = {
  code: OfficialLectureStatusCode;
  label: "جارٍ" | "متاح" | "انتهى" | "غير متاح";
  badgeClass: string;
};

type LectureStatusInput = {
  open?: boolean;
  live?: boolean;
  early?: boolean;
  endsAt?: string | null;
};

export function lectureOfficialStatus(
  session: LectureStatusInput,
  nowMs: number = Date.now(),
): OfficialLectureStatusMeta {
  if (session.live) {
    return {
      code: "active",
      label: "جارٍ",
      badgeClass: "border-emerald-300/60 bg-emerald-500/25 text-emerald-100",
    };
  }
  const endMs = session.endsAt ? Date.parse(session.endsAt) : NaN;
  if (Number.isFinite(endMs) && endMs < nowMs) {
    return {
      code: "ended",
      label: "انتهى",
      badgeClass: "border-slate-300/40 bg-slate-500/25 text-slate-200",
    };
  }
  if (session.open || session.early) {
    return {
      code: "available",
      label: "متاح",
      badgeClass: "border-sky-300/60 bg-sky-500/25 text-sky-100",
    };
  }
  return {
    code: "unavailable",
    label: "غير متاح",
    badgeClass: "border-amber-300/50 bg-amber-500/20 text-amber-100",
  };
}

export function LectureHallStatusPill({ status }: { status: OfficialLectureStatusMeta }) {
  return (
    <span
      data-lecture-status={status.code}
      className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${status.badgeClass}`}
    >
      {status.label}
    </span>
  );
}
