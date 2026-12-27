"use client";

export type AssignmentStatusSummary = {
  submission?: {
    status: string;
    score?: number;
    fileName?: string;
    submittedAt: string;
  } | null;
  opensAt?: string;
  dueAt?: string;
};

export type AssignmentStatusMeta = {
  code: "graded" | "revision" | "submitted" | "overdue" | "upcoming" | "pending";
  label: string;
  badgeClass: string;
  cardBorderClass: string;
};

/**
 * Pure presentation classifier derived strictly from the official `/api/assignments`
 * response. Never mutates deadlines, eligibility, or submission state.
 */
export function assignmentStatusMeta(
  item: AssignmentStatusSummary,
  nowMs: number = Date.now(),
): AssignmentStatusMeta {
  const sub = item.submission;
  if (sub) {
    if (sub.status === "GRADED") {
      return {
        code: "graded",
        label: sub.score != null ? `تم التقييم · ${sub.score}` : "تم التقييم",
        badgeClass: "bg-emerald-100 text-emerald-900 border border-emerald-300",
        cardBorderClass: "border-r-4 border-emerald-600",
      };
    }
    if (sub.status === "NEEDS_REVISION") {
      return {
        code: "revision",
        label: "مطلوب تعديل",
        badgeClass: "bg-amber-100 text-amber-950 border border-amber-400",
        cardBorderClass: "border-r-4 border-amber-500",
      };
    }
    return {
      code: "submitted",
      label: "تم التسليم",
      badgeClass: "bg-teal-100 text-teal-950 border border-teal-300",
      cardBorderClass: "border-r-4 border-teal-700",
    };
  }
  const opensMs = item.opensAt ? Date.parse(item.opensAt) : NaN;
  if (Number.isFinite(opensMs) && opensMs > nowMs) {
    return {
      code: "upcoming",
      label: "غير متاح بعد",
      badgeClass: "bg-slate-200 text-slate-800 border border-slate-300",
      cardBorderClass: "border-r-4 border-slate-400",
    };
  }
  const dueMs = item.dueAt ? Date.parse(item.dueAt) : NaN;
  if (Number.isFinite(dueMs) && dueMs < nowMs) {
    return {
      code: "overdue",
      label: "معلّق · انتهى الموعد",
      badgeClass: "bg-rose-100 text-rose-900 border border-rose-300",
      cardBorderClass: "border-r-4 border-rose-600",
    };
  }
  return {
    code: "pending",
    label: "معلّق · متاح للتسليم",
    badgeClass: "bg-amber-200/90 text-amber-950 border border-amber-500/60",
    cardBorderClass: "border-r-4 border-amber-700",
  };
}

/**
 * Realistic seated notebook header separating the visual desk context from
 * the official submission status returned by the platform.
 */
export function NotebookDeskHeader({
  title,
  semester,
  points,
  weight,
  status,
  hasDraft,
}: {
  title: string;
  semester: number;
  points: number;
  weight: number;
  status: AssignmentStatusMeta;
  hasDraft: boolean;
}) {
  return (
    <header className="space-y-2 border-b-2 border-dashed border-amber-800/25 pb-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-900/10 px-3 py-1 text-xs font-black text-amber-950">
          دفتر الواجب داخل القاعة · الفصل {semester}
        </span>
        <span
          data-assignment-status={status.code}
          className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-black ${status.badgeClass}`}
        >
          {status.label}
        </span>
      </div>
      <h2 className="text-xl font-black text-slate-950">{title}</h2>
      <p className="text-xs font-bold text-slate-700">
        {points} نقاط {weight > 0 ? `· الوزن ${weight}٪` : ""}
        {hasDraft ? " · مسودتك النصية محفوظة في الحساب دون تسليم" : ""}
      </p>
    </header>
  );
}
