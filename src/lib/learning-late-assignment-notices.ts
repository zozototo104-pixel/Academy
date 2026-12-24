import { enrollmentAcademicStart } from './program-duration'
import type { Prisma, PrismaClient } from '@prisma/client'
import { runCursorScan, type ScanOptions, type ScanProgress } from './cron-scan'
import { isAactTestEmail } from './prod-safety'
import { assignmentDueAtWithRenewal, assignmentWindow, semesterOpenedAtFromApproval } from './assignment-due-date'

const kind = 'LEARNING_LATE_ASSIGNMENT'

// تنبيه الواجب المتأخر للطالب (قرار 10:20): واجب منشور تجاوز موعده
// وطلاب نشطون ما سلّموا. الموعد الفعلي هو نفسه الذي يراه الطالب
// والمشرف (assignmentWindow + التمديد الساري)، لا موعد مخمّن.
// داخل المنصة فقط، بلا بريد. مرة واحدة لكل واجب وطالب وموعد نهائي.

async function loadAssignment(tx: Prisma.TransactionClient, assignmentId: string) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "ProgramAssignment" WHERE id = ${assignmentId} FOR UPDATE
  `
  if (!locked.length) return null
  return tx.programAssignment.findFirst({
    where: { id: assignmentId, status: 'PUBLISHED' },
    select: {
      id: true, semester: true, unitId: true, dueDays: true, dueAt: true, title: true, programId: true,
      program: {
        select: {
          titleAr: true, category: true, maxStudyDays: true, semestersCount: true, active: true,
          learningPlan: { select: { status: true } },
        },
      },
    },
  })
}

// The student must be actively studying by the deadline: exactly one
// current membership in a SCHEDULE_APPROVED cohort activated at or before
// the effective due date. A waiting student, a moved student, or a cohort
// launched after the deadline is not late — they were not expected to
// submit by then. Mirrors the grading-notice attribution rule.
type CohortMembership = { enrollmentId: string; membershipAt: Date; activatedAt: Date | null; cohortStatus: string }

async function currentMemberships(
  tx: Prisma.TransactionClient, programId: string,
): Promise<Map<string, CohortMembership[]>> {
  const rows = await tx.$queryRaw<CohortMembership[]>`
    SELECT e.id AS "enrollmentId", m."createdAt" AS "membershipAt", c."activatedAt", c.status AS "cohortStatus"
    FROM "Enrollment" e
    JOIN "LearningCohortMember" m ON m."enrollmentId" = e.id
    JOIN "LearningCohort" c ON c.id = m."cohortId"
    WHERE e."programId" = ${programId} AND e.status = 'ACTIVE' AND m."releasedAt" IS NULL
    ORDER BY e.id ASC, m.id ASC
    FOR SHARE OF e, m, c
  `
  const byEnrollment = new Map<string, CohortMembership[]>()
  for (const row of rows) {
    const list = byEnrollment.get(row.enrollmentId) || []
    list.push(row)
    byEnrollment.set(row.enrollmentId, list)
  }
  return byEnrollment
}

export async function recordLateAssignmentNotices(
  tx: Prisma.TransactionClient, assignmentId: string, now: Date,
): Promise<number> {
  const assignment = await loadAssignment(tx, assignmentId)
  if (!assignment) return 0
  if (!assignment.program.active || assignment.program.learningPlan?.status !== 'APPROVED') return 0

  const units = await tx.unit.findMany({
    where: { programId: assignment.programId },
    select: { id: true, semester: true, order: true },
  })
  const enrollments = await tx.enrollment.findMany({
    where: { programId: assignment.programId, status: 'ACTIVE', user: { role: 'STUDENT', status: 'ACTIVE' } },
    select: { id: true, userId: true, createdAt: true, academicStartedAt: true, extensionDays: true, user: { select: { email: true } } },
  })
  if (!enrollments.length) return 0
  const enrollmentIds = enrollments.map((e) => e.id)
  const userIds = enrollments.map((e) => e.userId)

  const [submissions, approvals, renewals, memberships] = await Promise.all([
    tx.assignmentSubmission.findMany({
      where: { assignmentId, userId: { in: userIds } },
      select: { userId: true },
    }),
    assignment.semester > 1
      ? tx.semesterResultApproval.findMany({
          where: { enrollmentId: { in: enrollmentIds }, semester: assignment.semester - 1 },
          select: { enrollmentId: true, decidedAt: true, updatedAt: true, createdAt: true },
        })
      : [],
    tx.programExtensionRequest.findMany({
      where: {
        enrollmentId: { in: enrollmentIds }, status: 'APPROVED', validUntil: { gt: now },
        OR: [{ semester: null }, { semester: assignment.semester }],
      },
      orderBy: { validUntil: 'desc' },
      select: { enrollmentId: true, semester: true, validUntil: true },
    }),
    currentMemberships(tx, assignment.programId),
  ])
  const submitted = new Set(submissions.map((s) => s.userId))
  const openedAt = new Map(approvals.map((a) => [a.enrollmentId, semesterOpenedAtFromApproval(a)] as const))
  // Semester 2+ opens only when the progression gate is open: the previous
  // semester's result must be approved and its exam sat. A student in a
  // closed semester is never late for that semester's work — the submission
  // window check refuses them (PROGRESSION_LOCKED). A verification failure
  // counts as closed. Only the gate is used for eligibility: the full
  // submission-window check would also block legitimately overdue work.
  // The previous-semester approval read above stays a historical reference
  // for semesterOpenedAt only.
  const progression = assignment.semester > 1 ? await import('./progression') : null

  const title = 'واجب متأخر لم يُسلَّم'
  const body = `برنامج «${assignment.program.titleAr}» · واجب «${assignment.title}». انتهى موعد التسليم. راجع حالة الواجب من لوحة الطالب.`
  let notified = 0
  for (const enrollment of enrollments) {
    if (isAactTestEmail(enrollment.user.email)) continue
    if (submitted.has(enrollment.userId)) continue
    const renewal = renewals.find(
      (g) => g.enrollmentId === enrollment.id && (g.semester === null || g.semester === assignment.semester),
    )
    const baseDue = assignmentWindow({
      enrolledAt: enrollmentAcademicStart(enrollment), extensionDays: enrollment.extensionDays,
      semester: assignment.semester, unitId: assignment.unitId, dueDays: assignment.dueDays,
      dueAtFixed: assignment.dueAt, semesterOpenedAt: openedAt.get(enrollment.id) ?? null,
      program: assignment.program, units,
    }).dueAt
    const dueAt = assignmentDueAtWithRenewal(baseDue, renewal?.validUntil ?? null)
    // The deadline moment itself is still submittable (the submission route
    // rejects only after it), so the alert fires strictly after it.
    // The due-date check runs first: non-overdue work never invokes the
    // heavy progression gate inside the transaction.
    if (!dueAt || dueAt >= now) continue
    if (progression) {
      const gate = await progression.progressionGate(
        tx,
        // Enrollments are scoped to this assignment's program; the
        // enrollment select does not carry programId, so pass it from
        // the assignment (an undefined programId closes the gate).
        { id: enrollment.id, userId: enrollment.userId, programId: assignment.programId },
        assignment.semester,
        assignment.program.category,
      ).catch(() => ({ open: false, reasons: ['تعذر التحقق من فتح الفصل'] }))
      if (!gate.open) continue
    }
    const members = memberships.get(enrollment.id) || []
    if (members.length !== 1) continue
    const member = members[0]
    if (member.cohortStatus !== 'SCHEDULE_APPROVED' || !member.activatedAt
      || member.activatedAt > dueAt || member.membershipAt > dueAt) continue
    const saved = await tx.notificationOutbox.createMany({
      data: [{
        idempotencyKey: `learning-late-assignment:${assignment.id}:${dueAt.toISOString()}:${enrollment.userId}`,
        recipientUserId: enrollment.userId, kind, title, body, link: 'dashboard',
        status: 'SENT', sentAt: now, emailStatus: 'SKIPPED',
      }],
      skipDuplicates: true,
    })
    if (!saved.count) continue
    await tx.notification.create({ data: { userId: enrollment.userId, type: kind, title, body, link: 'dashboard' } })
    notified++
  }
  return notified
}

export async function scanLateAssignmentNotices(
  client: PrismaClient, now: Date = new Date(), options: ScanOptions = {},
): Promise<{ notified: number } & ScanProgress> {
  let notified = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'learning-late-assignment', batchSize: 20, ...options,
    load: (after, take) => client.programAssignment.findMany({
      where: {
        status: 'PUBLISHED',
        OR: [{ dueAt: { not: null } }, { dueDays: { not: null } }, { unitId: { not: null } }],
        program: { active: true, learningPlan: { status: 'APPROVED' } },
        ...(after ? { id: { gt: after } } : {}),
      },
      select: { id: true }, orderBy: { id: 'asc' }, take,
    }),
    process: async ({ id }) => {
      notified += await client.$transaction(
        (tx) => recordLateAssignmentNotices(tx, id, now),
        { maxWait: 300, timeout: 2_500 },
      )
    },
  })
  return { notified, ...progress }
}
