import { enrollmentAcademicStart } from './program-duration'
import { db } from '@/lib/db'
import { audit } from '@/lib/notify'
import { enqueueOutbox } from '@/lib/outbox'
import { CronScanBusyError, CronScanPartialFailureError, runCursorScan, type ScanOptions, type ScanProgress } from '@/lib/cron-scan'
import { calculateFinalGrade } from '@/lib/final-grade'
import { assignmentWindow, semesterOpenedAtFromApproval } from '@/lib/assignment-due-date'
import {
  getProgramMaxDays,
  getEnrollmentDeadline,
  getSemesterUnitWindows,
  daysLeftUntil,
} from '@/lib/program-duration'

// محرك التذكير اليومي + إغلاق البرنامج عند انتهاء المدة القصوى.
// القنوات: منصة + إيميل فقط، أبدًا واتساب (قرار هاريس).
// مرحلة الدراسة فقط: ACTIVE و SUPERVISOR_ASSIGNED. مرحلة البحث (THESIS) لها
// مهلتها الخاصة (3-6 أشهر) ولا يُغلقها هذا المحرك، والمكتمل/المصدَّق لا يُمسّ.

export const REMINDER_ENROLLMENT_STATUSES = ['ACTIVE', 'SUPERVISOR_ASSIGNED'] as const

function safeJsonArray(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || '[]')
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

function sameDay(a: Date, b: Date): boolean {
  return a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate()
}

function fmtDate(d: Date): string {
  try {
    return d.toLocaleDateString('ar-EG', { timeZone: 'Asia/Gaza' })
  } catch {
    return d.toISOString().slice(0, 10)
  }
}

export interface PendingItem {
  kind: 'UNIT' | 'ASSIGNMENT' | 'UNIT_EXAM'
  title: string
  detail: string
  link: string
}

export interface EnrollmentReminder {
  enrollmentId: string
  programId: string
  programTitle: string
  maxDays: number | null
  deadlineAt: Date | null
  daysLeft: number | null
  unitWindows: { unitId: string; semester: number; startAt: Date; endAt: Date; title: string }[]
  pending: PendingItem[]
}

export async function buildEnrollmentReminder(enrollment: any, now = new Date()): Promise<EnrollmentReminder> {
  const program = enrollment.program
  const maxDays = getProgramMaxDays(program)
  const deadlineAt = enrollment.renewedUntil ?? getEnrollmentDeadline(enrollmentAcademicStart(enrollment), program, enrollment.extensionDays || 0)
  const daysLeft = deadlineAt ? daysLeftUntil(deadlineAt, now) : null
  const completedUnits = safeJsonArray(enrollment.completedUnits)
  const [allUnits, approvals, closedStates, grants] = await Promise.all([
    db.unit.findMany({
      where: { programId: enrollment.programId },
      orderBy: [{ semester: 'asc' }, { order: 'asc' }],
      select: { id: true, title: true, semester: true, order: true, status: true },
    }),
    db.semesterResultApproval.findMany({
      where: { enrollmentId: enrollment.id },
      select: { semester: true, decidedAt: true, updatedAt: true, createdAt: true },
    }),
    db.enrollmentSemesterState.findMany({
      where: { enrollmentId: enrollment.id, status: 'CLOSED' },
      select: { semester: true },
    }),
    db.programExtensionRequest.findMany({
      where: { enrollmentId: enrollment.id,userId:enrollment.userId,programId:enrollment.programId,status:'APPROVED',validUntil:{gt:now} },
      orderBy: { validUntil: 'desc' }, select: { semester: true, validUntil: true },
    }),
  ])
  const units = allUnits.filter(u => u.status === 'APPROVED')
  const closedSemesters = new Set([...approvals, ...closedStates].map(s => s.semester))
  const renewedEnd = (semester: number): Date | null => {
    if (closedSemesters.has(semester)) return null
    const end = grants.find(g => g.semester === null || g.semester === semester)?.validUntil
    if (!end) return null
    return deadlineAt && deadlineAt < end ? deadlineAt : end
  }
  const windows = getSemesterUnitWindows(enrollmentAcademicStart(enrollment), program, allUnits, enrollment.extensionDays || 0)
    .map(w => ({ ...w, endAt: renewedEnd(w.semester) ?? w.endAt }))
  const windowByUnit = new Map(windows.map(w => [w.unitId, w]))
  const unitWindows = windows.filter(w => units.some(u => u.id === w.unitId)).map(w => ({
    ...w,
    title: units.find(u => u.id === w.unitId)?.title || '',
  }))
  const pending: PendingItem[] = []
  for (const unit of units) {
    if (completedUnits.includes(unit.id) || closedSemesters.has(unit.semester)) continue
    const w = windowByUnit.get(unit.id)
    const detail = w
      ? w.endAt <= now
        ? `انتهت نافذتها في ${fmtDate(w.endAt)} — راجع أهلية الالتماس`
        : `نافذتها حتى ${fmtDate(w.endAt)}`
      : 'بانتظار الإكمال'
    pending.push({ kind: 'UNIT', title: unit.title, detail, link: '/?view=dashboard' })
  }
  const assignments = await db.programAssignment.findMany({
    where: { programId: enrollment.programId, status: 'PUBLISHED' },
    select: { id: true, title: true, dueDays: true, dueAt: true, semester: true, unitId: true },
  })
  const submissions = await db.assignmentSubmission.findMany({
    where: { userId: enrollment.userId, assignmentId: { in: assignments.map((a) => a.id) } },
    select: { assignmentId: true, status: true },
  })
  const submittedIds = new Set(submissions.filter((s) => s.status === 'SUBMITTED' || s.status === 'GRADED').map((s) => s.assignmentId))
  for (const a of assignments) {
    if (submittedIds.has(a.id) || closedSemesters.has(a.semester)) continue
    const openedAt = semesterOpenedAtFromApproval(approvals.find(ap => ap.semester === a.semester - 1))
    const dueAt = renewedEnd(a.semester) ?? assignmentWindow({
      enrolledAt: enrollmentAcademicStart(enrollment), extensionDays: enrollment.extensionDays,
      semester: a.semester, unitId: a.unitId, dueDays: a.dueDays, dueAtFixed: a.dueAt,
      program, units: allUnits, semesterOpenedAt: openedAt,
    }).dueAt
    const detail = dueAt
      ? dueAt <= now
        ? `انتهى موعده في ${fmtDate(dueAt)} — راجع أهلية الالتماس`
        : `آخر موعد ${fmtDate(dueAt)}`
      : 'بانتظار التسليم'
    pending.push({ kind: 'ASSIGNMENT', title: a.title, detail, link: '/?view=dashboard' })
  }
  const exams = await db.exam.findMany({
    where: { unit: { programId: enrollment.programId }, status: 'READY', questions: { some: {} } },
    select: { id: true, title: true, unitId: true, unit: { select: { title: true, semester: true } } },
  })
  const passedAttempts = await db.examAttempt.findMany({
    where: { userId: enrollment.userId, examId: { in: exams.map((e) => e.id) }, passed: true },
    select: { examId: true },
  })
  const passedIds = new Set(passedAttempts.map((a) => a.examId))
  for (const exam of exams) {
    if (passedIds.has(exam.id) || closedSemesters.has(exam.unit.semester)) continue
    if (completedUnits.includes(exam.unitId)) continue
    const w = windowByUnit.get(exam.unitId)
    const detail = w && w.endAt <= now ? 'انتهت نافذة الوحدة — راجع أهلية الالتماس' : 'أسئلة الوحدة بانتظار الحل'
    pending.push({ kind: 'UNIT_EXAM', title: exam.unit?.title || exam.title, detail, link: '/?view=dashboard' })
  }
  return { enrollmentId: enrollment.id, programId: enrollment.programId, programTitle: program.titleAr, maxDays, deadlineAt, daysLeft, unitWindows, pending }
}

export function reminderText(reminder: EnrollmentReminder, userName: string): { title: string; body: string } {
  const lines: string[] = []
  if (reminder.deadlineAt && reminder.daysLeft != null && reminder.daysLeft <= 10 && reminder.daysLeft > 0) {
    lines.push(`تنبيه مهم: باقي ${reminder.daysLeft} أيام على انتهاء مدة برنامج «${reminder.programTitle}» (${fmtDate(reminder.deadlineAt)})، وبعدها يُغلق البرنامج وتُرصَّد درجتك. إذا احتجت وقتًا إضافيًا، اطلب تمديدًا بأسباب مقنعة من لوحتك بعد انتهاء المدة.`)
  }
  const top = reminder.pending.slice(0, 5)
  for (const item of top) {
    const kindLabel = item.kind === 'UNIT' ? 'وحدة' : item.kind === 'ASSIGNMENT' ? 'واجب' : 'أسئلة وحدة'
    lines.push(`${kindLabel}: «${item.title}» — ${item.detail}`)
  }
  if (reminder.pending.length > 5) lines.push(`و${reminder.pending.length - 5} مهام أخرى بانتظارك.`)
  lines.push('تابع مع مشرفك الذكي من لوحتك إذا علقت في أي نقطة.')
  const title = reminder.deadlineAt && reminder.daysLeft != null && reminder.daysLeft <= 10
    ? `اقترب انتهاء برنامجك — باقي ${reminder.daysLeft} أيام`
    : `تذكير دراسي: ${reminder.pending.length} مهام بانتظارك في «${reminder.programTitle}»`
  return { title, body: lines.join('\n') }
}

// CAS claim for the daily reminder: status + academic start + deadline
// fields + previous lastReminderAt must still match, so two concurrent
// sessions cannot both notify, and a recovery/launch in between wins.
export async function claimDailyReminder(tx: any, enrollment: any, now: Date): Promise<boolean> {
  const claimed = await tx.enrollment.updateMany({
    where: {
      id: enrollment.id,
      status: enrollment.status,
      academicStartedAt: enrollment.academicStartedAt ?? null,
      renewedUntil: enrollment.renewedUntil ?? null,
      extensionDays: enrollment.extensionDays ?? 0,
      lastReminderAt: enrollment.lastReminderAt ?? null,
    },
    data: { lastReminderAt: now },
  })
  return claimed.count === 1
}

export async function closeExpiredEnrollment(enrollment: any): Promise<{ closed: boolean; finalScore: number | null }> {
  // A transient calculation error leaves the enrollment eligible for the next run.
  const { score: finalScore } = await calculateFinalGrade({ userId: enrollment.userId, programId: enrollment.programId })
  const closed = await db.$transaction(async (tx) => {
    const change = await tx.enrollment.updateMany({
      where: { id: enrollment.id, status: enrollment.status,
        academicStartedAt: enrollment.academicStartedAt ?? null,
        extensionDays: enrollment.extensionDays, renewedUntil: enrollment.renewedUntil ?? null },
      // An incomplete recalculation must not erase a previously stored grade.
      data: { status: 'EXPIRED', ...(finalScore != null ? { finalScore } : {}) },
    })
    if (!change.count) return false
    const program = await tx.program.findUnique({ where: { id: enrollment.programId }, select: { titleAr: true } })
    const gradeMessage = finalScore == null ? 'لا توجد درجة نهائية مكتملة بعد.' : `رُصدت درجتك النهائية (${finalScore}).`
    await enqueueOutbox(tx, {
      key: `enrollment-expired:${enrollment.id}:${enrollment.extensionDays}:${enrollment.renewedUntil?.getTime() ?? 0}`,
      kind: 'GENERAL', recipientUserId: enrollment.userId,
      title: `أُغلق برنامج «${program?.titleAr || ''}» لانتهاء مدته`,
      body: `انتهت المدة القصوى لبرنامجك. ${gradeMessage} يمكنك طلب تمديد من لوحتك.`,
      link: '/?view=dashboard',
    })
    return true
  })
  if (!closed) return { closed: false, finalScore: null }
  await audit(null, 'ENROLLMENT_EXPIRED', 'Enrollment', enrollment.id, `انتهت مدة البرنامج — الدرجة: ${finalScore ?? 'غير مكتملة'}`)
  return { closed, finalScore }
}

export async function processDailyReminders(now = new Date(), options: ScanOptions = {}) {
  let reminded = 0
  let closed = 0
  let gradeErrors = 0
  let warned = 0
  let checked = 0
  let errors = 0
  let progress: ScanProgress | null = null
  try {
    progress = await runCursorScan<any>(db, {
      key: 'student-reminders', batchSize: 100, budgetMs: 30_000, ...options,
      load: (after, take) => db.enrollment.findMany({
        where: { status: { in: [...REMINDER_ENROLLMENT_STATUSES] }, ...(after ? { id: { gt: after } } : {}) },
        orderBy: { id: 'asc' }, take,
        include: { program: { select: { id: true, titleAr: true, category: true, maxStudyDays: true, semestersCount: true } }, user: { select: { id: true, name: true, email: true } } },
      }),
      process: async (enrollment) => {
        checked++
        const reminder = await buildEnrollmentReminder(enrollment, now)
        if (reminder.deadlineAt && reminder.deadlineAt <= now) {
          try {
            if ((await closeExpiredEnrollment(enrollment)).closed) closed++
          } catch (error) {
            gradeErrors++
            // Let the scanner persist this failure before advancing. A later
            // bounded invocation must still report the unresolved enrollment.
            throw error
          }
          return
        }
        const needsWarning = reminder.deadlineAt && reminder.daysLeft != null && reminder.daysLeft <= 10
        if (needsWarning) warned++
        if (!reminder.pending.length && !needsWarning) return
        if (enrollment.lastReminderAt && sameDay(new Date(enrollment.lastReminderAt), now)) return
        const { title, body } = reminderText(reminder, enrollment.user?.name || 'الطالب')
        // Queue and mark the day atomically. A restart cannot lose the email or
        // generate a second platform reminder; delivery uses the recipient ledger.
        const claimedReminder = await db.$transaction(async (tx) => {
          if (!await claimDailyReminder(tx, enrollment, now)) return false
          const notice = await enqueueOutbox(tx, {
            key: `student-reminder:${enrollment.id}:${now.toISOString().slice(0, 10)}`,
            kind: 'STUDENT_REMINDER', recipientUserId: enrollment.userId,
            title, body, link: '/?view=dashboard',
          })
          if (!notice) throw new Error('STUDENT_REMINDER_NOT_SAVED')
          return true
        })
        if (claimedReminder) reminded++
      },
    })
  } catch (error) {
    // A different worker owns this scan. Preserve its authoritative health;
    // runCronStage reports the skipped invocation without a success heartbeat.
    if (error instanceof CronScanBusyError) throw error
    if (error instanceof CronScanPartialFailureError) {
      progress = error.progress
      errors = progress.errors
    } else {
      errors = 1
    }
    console.error('Student reminder batch will resume from its checkpoint', error)
  }
  return { checked, reminded, closed, warned, gradeErrors, errors, progress }
}
