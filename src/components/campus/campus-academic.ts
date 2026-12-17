type Gate = { open: boolean; reasons?: string[] };
type Exam = {
  title: string; semester: number; progression?: Gate;
  activityWindow?: { open: boolean; message?: string; canResume?: boolean };
  tuitionGate?: { allowed: boolean; message?: string };
  readiness?: { missingAssignments: unknown[]; missingUnitExams: unknown[] } | null;
};
type Progress = { semesterExams: Exam[]; units: { semester: number; progression?: Gate }[] };
type GradeReview = { semester?: number; unitTitle?: string | null; title: string; status: string; canAppeal: boolean; unavailableReason?: string | null };
type Reopening = { programId: string; semester: number; unitId?: string | null; status: string };

// Preserve official gate explanations. A passing score or an open gate alone
// does not grant entry to an exam, or imply permission to reopen an assignment.
export function academicSummary(programId: string, progress?: Progress, reviews?: GradeReview[], appeals?: Reopening[]) {
  const lines = new Set<string>();
  if (!progress) lines.add("تعذّر التحقق من حالة الفصول.");
  for (const row of [...(progress?.units ?? []), ...(progress?.semesterExams ?? [])]) {
    if (row.progression?.open === false) {
      const why = row.progression.reasons?.join(" · ") || "راجع حالة الفصل في البرنامج";
      lines.add("الفصل " + row.semester + " مغلق · " + why);
    }
  }
  for (const exam of progress?.semesterExams ?? []) {
    const reasons: string[] = [];
    if (exam.tuitionGate?.allowed === false) reasons.push(exam.tuitionGate.message || "راجع متطلبات السداد");
    if (exam.activityWindow?.open === false && !exam.activityWindow.canResume) reasons.push(exam.activityWindow.message || "النافذة مغلقة");
    const missing = exam.readiness;
    if (missing?.missingAssignments?.length) reasons.push("واجبات مطلوبة " + missing.missingAssignments.length);
    if (missing?.missingUnitExams?.length) reasons.push("اختبارات وحدات مطلوبة " + missing.missingUnitExams.length);
    lines.add(exam.title + " · " + (reasons.join(" · ") || "راجع تفاصيل الامتحان في البرنامج"));
  }
  if (!reviews) lines.add("تعذّر التحقق من أهلية الاعتراض على الدرجات.");
  for (const r of reviews ?? []) {
    const state = r.status === "PENDING" ? "الاعتراض قيد الدراسة" : r.status === "REVIEWED" ? "تمت مراجعة الاعتراض"
      : r.canAppeal ? "يمكنك الاعتراض على الدرجة" : r.unavailableReason || "الاعتراض غير متاح";
    lines.add([r.semester ? "الفصل " + r.semester : "", r.unitTitle, r.title, state].filter(Boolean).join(" · "));
  }
  if (!appeals) lines.add("تعذّر تحميل سجل التماسات إعادة الفتح.");
  for (const a of appeals ?? []) {
    if (a.programId !== programId) continue;
    const state = a.status === "PENDING" ? "قيد الدراسة" : a.status === "APPROVED" ? "مقبول" : a.status === "REJECTED" ? "مرفوض" : "راجع الطلب";
    lines.add("ملخص التماسات الفصل " + a.semester + (a.unitId ? " للوحدات" : "") + " · " + state);
  }
  return [...lines];
}
