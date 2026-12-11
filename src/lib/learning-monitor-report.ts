import type { academicSemesterReport } from './learning-academic-monitor'

type Semester = ReturnType<typeof academicSemesterReport>
type Evidence = {
  semesters: readonly Semester[]
  questionGeneration: Readonly<Record<string, number>>
  rechecks: Readonly<Record<string, number>>
}

/**
 * Internal program snapshot. Only counts and fixed labels may cross this
 * boundary; never persist the source report, job errors, titles, or identities.
 * Grouped job states are historical, not a health check of the AI provider.
 */
export function buildLearningMonitorDigest(report: Evidence) {
  const books = new Map<string, Semester['books'][number]>()
  const blockers = {
    partialBooks: 0, overdueMaterials: 0, approvedUnitsMissingObjectives: 0,
    readyUnitExamsNeedingReview: 0, readySemesterExamsNeedingReview: 0,
    publishedAssignmentsMissingRubric: 0,
  }
  const observations = {
    booksWithoutPageLedger: 0, booksWithoutAnalysisEvidence: 0,
    expectedNotOverdueMaterials: 0, materialsAwaitingConfirmation: 0,
    designatedSemesterExamsNotReady: 0,
  }
  for (const semester of report.semesters) {
    // A program-wide book appears in every semester of the source report.
    for (const book of semester.books) books.set(book.id, book)
    blockers.overdueMaterials += semester.counts.overdueMaterials
    observations.expectedNotOverdueMaterials += semester.counts.scheduledMaterials
    observations.materialsAwaitingConfirmation += semester.counts.pendingConfirmation
    for (const unit of semester.units) {
      if (unit.status === 'APPROVED' && !unit.hasObjectives) blockers.approvedUnitsMissingObjectives++
      if (unit.exam?.status === 'READY' && (unit.exam.questionCount === 0 || unit.exam.needsReview)) {
        blockers.readyUnitExamsNeedingReview++
      }
    }
    for (const exam of semester.exams) {
      if (!exam.designated) continue
      if (exam.status !== 'READY') observations.designatedSemesterExamsNotReady++
      else if (!exam.publicationChecksMet || exam.publishedQuestions === 0) blockers.readySemesterExamsNeedingReview++
    }
    blockers.publishedAssignmentsMissingRubric += semester.assignments.filter(a => a.status === 'PUBLISHED' && !a.hasRubric).length
  }
  for (const book of books.values()) {
    if (!book.pages) observations.booksWithoutPageLedger++
    else if (book.pages.failedOrPartial > 0 || book.pages.processed !== book.pages.total) blockers.partialBooks++
    if (!book.hasStoredText || book.knowledgeItems === 0) observations.booksWithoutAnalysisEvidence++
  }

  // Only these known scalar groups can enter the digest. Never copy arbitrary
  // keys or statuses to a stored report; a finished recheck is not approval.
  const g = report.questionGeneration
  const generation = {
    queued: g.QUEUED ?? 0, running: g.RUNNING ?? 0, paused: g.PAUSED ?? 0,
    failed: g.FAILED ?? 0, completed: g.COMPLETED ?? 0,
  }
  const r = report.rechecks
  const verification = {
    pending: r.PENDING ?? 0, running: r.RUNNING ?? 0, failed: r.FAILED ?? 0,
    skipped: r.SKIPPED ?? 0, done: r.DONE ?? 0,
    providerAvailability: 'NOT_MEASURED' as const,
  }
  const recommendations: string[] = []
  if (blockers.partialBooks) recommendations.push(`راجع الصفحات الناقصة أو غير المعالجة في ${blockers.partialBooks} من الكتب.`)
  if (blockers.overdueMaterials) recommendations.push(`تابع تسليم المواد المتأخرة: ${blockers.overdueMaterials}.`)
  if (blockers.approvedUnitsMissingObjectives) recommendations.push(`راجع الوحدات المعتمدة التي تفتقر لأهداف قابلة للقراءة: ${blockers.approvedUnitsMissingObjectives}.`)
  if (blockers.readyUnitExamsNeedingReview) recommendations.push(`راجع امتحانات الوحدات الموسومة جاهزة رغم نقص الأسئلة الصالحة أو وجود أسئلة للمراجعة: ${blockers.readyUnitExamsNeedingReview}.`)
  if (blockers.readySemesterExamsNeedingReview) recommendations.push(`راجع امتحانات الفصول الموسومة جاهزة التي لم تستوفِ فحص النشر: ${blockers.readySemesterExamsNeedingReview}.`)
  if (blockers.publishedAssignmentsMissingRubric) recommendations.push(`راجع معايير تصحيح الواجبات المنشورة الناقصة: ${blockers.publishedAssignmentsMissingRubric}.`)
  const lines = recommendations.length ? recommendations : ['لم تظهر عوائق مؤكدة ضمن المؤشرات المفحوصة.']
  if (observations.expectedNotOverdueMaterials) lines.push(`مواد منتظرة لم تُسجّل متأخرة: ${observations.expectedNotOverdueMaterials}.`)
  if (observations.booksWithoutPageLedger) lines.push(`كتب بلا سجل صفحات يثبت اكتمال القراءة: ${observations.booksWithoutPageLedger}.`)
  if (verification.pending || verification.running) lines.push(`مهام إعادة تحقق معلقة: ${verification.pending}، وجارية: ${verification.running}.`)
  if (verification.failed || verification.skipped) lines.push(`مهام إعادة تحقق فشلت: ${verification.failed}، وتُخطيت: ${verification.skipped}. راجع سجل المهام لمعرفة السبب.`)
  lines.push('هذه متابعة تشغيلية، وليست اعتمادًا أكاديميًا أو إثباتًا لتوفر مزود التحقق.')
  const summary = lines.join(' ')
  return { schemaVersion: 1 as const, summary, blockers, observations, generation, verification }
}
