type Gate = { open: boolean; reasons?: string[] };
type Exam = {
  durationMin?: number; passScore?: number; bestScore?: number | null;
  title: string; semester: number; progression?: Gate;
  activityWindow?: { open: boolean; message?: string; canResume?: boolean };
  tuitionGate?: { allowed: boolean; message?: string };
  readiness?: { missingAssignments: unknown[]; missingUnitExams: unknown[] } | null;
};
type Progress = { semesterExams: Exam[]; units: { semester: number; progression?: Gate }[] };
type GradeReview = { response?: string | null; semester?: number; unitTitle?: string | null; title: string; status: string; canAppeal: boolean; unavailableReason?: string | null };
type Reopening = { programId: string; semester: number; unitId?: string | null; status: string };

export function gradeReviewLines(reviews?: GradeReview[]) {
  const lines: string[] = [];
  if (!reviews) lines.push("تعذّر التحقق من أهلية الاعتراض على الدرجات.");
  for (const r of reviews ?? []) {
    const state = r.status === "PENDING" ? "الاعتراض قيد الدراسة" : r.status === "REVIEWED" ? "تمت مراجعة الاعتراض"
      : r.canAppeal ? "يمكنك الاعتراض على الدرجة" : r.unavailableReason || "الاعتراض غير متاح";
    lines.push([r.semester ? "الفصل " + r.semester : "", r.unitTitle, r.title, state, r.status === "REVIEWED" ? r.response : null].filter(Boolean).join(" · "));
  }
  return lines;
}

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
    if (Number.isFinite(exam.durationMin)) reasons.push("المدة بالدقائق " + exam.durationMin);
    if (Number.isFinite(exam.passScore)) reasons.push("علامة النجاح " + exam.passScore);
    if (Number.isFinite(exam.bestScore)) reasons.push("أفضل علامة مسجّلة " + exam.bestScore);
    if (exam.activityWindow?.canResume) reasons.push("راجع خيار استئناف المحاولة");
    if (exam.tuitionGate?.allowed === false) reasons.push(exam.tuitionGate.message || "راجع متطلبات السداد");
    if (exam.activityWindow?.open === false && !exam.activityWindow.canResume) reasons.push(exam.activityWindow.message || "النافذة مغلقة");
    const missing = exam.readiness;
    if (missing?.missingAssignments?.length) reasons.push("واجبات مطلوبة " + missing.missingAssignments.length);
    if (missing?.missingUnitExams?.length) reasons.push("اختبارات وحدات مطلوبة " + missing.missingUnitExams.length);
    lines.add(exam.title + " · " + (reasons.join(" · ") || "راجع تفاصيل الامتحان في البرنامج"));
  }
  for (const line of gradeReviewLines(reviews)) lines.add(line);
  if (!appeals) lines.add("تعذّر تحميل سجل التماسات إعادة الفتح.");
  for (const a of appeals ?? []) {
    if (a.programId !== programId) continue;
    const state = a.status === "PENDING" ? "قيد الدراسة" : a.status === "APPROVED" ? "مقبول" : a.status === "REJECTED" ? "مرفوض" : "راجع الطلب";
    lines.add("ملخص التماسات الفصل " + a.semester + (a.unitId ? " للوحدات" : "") + " · " + state);
  }
  return [...lines];
}

type StudyRecord = Omit<Progress, "units"> & {
  program: { id: string; titleAr: string; books?: { title: string; semester: number }[]; assignments?: { title: string; semester: number }[] };
  progress?: number;
  units: (Progress["units"][number] & { title: string; completed: boolean })[];
  gradeProgress?: { missing?: string[] };
  researchRequired?: boolean;
};

// Only use the visible curriculum. The official progress percentage can have
// a different denominator, so never recompute it from the displayed units.
export function studyFacts(programId: string, record: StudyRecord | undefined, question: string) {
  if (!record || record.program?.id !== programId) return ["تعذّر التحقق من سجل هذا البرنامج. أعد المحاولة من حساب الطالب."];
  const lines = [record.program.titleAr];
  const books = /كتاب|كتب|مراجع/.test(question);
  const work = /واجب|تكليف/.test(question);
  if (books || work) {
    const rows = books ? record.program.books : record.program.assignments;
    lines.push(books ? "الكتب الظاهرة لك" : "الواجبات المنشورة الظاهرة لك");
    if (!rows?.length) lines.push("لا تظهر عناصر في هذا القسم حاليًا.");
    else for (const row of rows) lines.push("الفصل " + row.semester + " · " + row.title);
  } else {
    if (Number.isFinite(record.progress)) lines.push("نسبة التقدّم المسجّلة " + record.progress + "٪");
    const remaining = record.units?.filter(unit => unit.completed === false) ?? [];
    const next = remaining.find(unit => unit.progression?.open === true);
    if (remaining.length) lines.push("الوحدات الظاهرة غير المكتملة · " + remaining.length);
    if (next) lines.push("وحدة متاحة للمتابعة · " + next.title);
    if (record.gradeProgress?.missing?.length) lines.push("متطلبات النتيجة المتبقية · " + record.gradeProgress.missing.join("، "));
    if (record.researchRequired === true) lines.push("بحث التخرّج مطلوب لهذا التسجيل.");
  }
  for (const line of academicSummary(programId, record, [], [])) lines.push(line);
  return lines;
}
