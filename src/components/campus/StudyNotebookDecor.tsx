"use client";

export type AssignmentStatusSummary = {
  submission?: {
    status: string;
    score?: number;
    fileName?: string;
    submittedAt: string;
  } | null;
  status?: string;
  promptVisible?: boolean;
  draft?: { scope?: string; value?: string; revision?: number } | null;
  opensAt?: string;
  dueAt?: string;
};

export type AssignmentStatusMeta = {
  code: "graded" | "revision" | "submitted" | "unavailable" | "pending";
  label: string;
  badgeClass: string;
  cardBorderClass: string;
};

/**
 * Pure presentation classifier derived strictly from official `/api/assignments`
 * submission & visibility facts. Never judges submission eligibility or reopen
 * windows from local `opensAt`/`dueAt` comparisons alone.
 */
export function assignmentStatusMeta(
  item: AssignmentStatusSummary,
  _nowMs?: number,
): AssignmentStatusMeta {
  void _nowMs;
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
  const notPublished = Boolean(item.status && item.status !== "PUBLISHED");
  const promptHidden = item.promptVisible === false || ("draft" in item && !item.draft);
  if (notPublished || promptHidden) {
    return {
      code: "unavailable",
      label: "معلّق · راجع الإتاحة الرسمية",
      badgeClass: "bg-slate-200 text-slate-800 border border-slate-300",
      cardBorderClass: "border-r-4 border-slate-400",
    };
  }
  return {
    code: "pending",
    label: "معلّق · لم يُسلَّم بعد",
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
