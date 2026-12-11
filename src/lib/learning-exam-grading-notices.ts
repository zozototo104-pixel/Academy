import type { Prisma, PrismaClient } from '@prisma/client'
import { runCursorScan, type ScanOptions } from './cron-scan'
import { isAactTestEmail } from './prod-safety'
import { hasActiveGradingNoticeStudy } from './grading-notice-study-scope'

const kind = 'LEARNING_EXAM_GRADING_OVERDUE'
const ungradedStatuses = ['NEEDS_REVIEW', 'SUBMITTED']

export function isExamGradingOverdue(submittedAt: Date | null | undefined, cutoff: Date): boolean {
  return Boolean(submittedAt) && submittedAt!.getTime() < cutoff.getTime()
}

function ungradedUnitExamWhere(cutoff: Date): Prisma.ExamAttemptWhereInput {
  return {
    status: { in: ungradedStatuses },
    score: null,
    reviewedAt: null,
    submittedAt: { lt: cutoff },
    user: { role: 'STUDENT', status: 'ACTIVE' },
    // Deliberately no exam.status filter: a submitted attempt still needs
    // grading even if its exam is later moved out of READY.
    exam: { unit: { program: { active: true, learningPlan: { status: 'APPROVED' } } } },
  }
}

function ungradedProgramExamWhere(cutoff: Date): Prisma.ProgramExamAttemptWhereInput {
  return {
    status: { in: ungradedStatuses },
    score: null,
    finalScore: null,
    reviewedAt: null,
    // Strictly keyed on submittedAt: rows without a submission timestamp are never counted as overdue.
    submittedAt: { lt: cutoff },
    user: { role: 'STUDENT', status: 'ACTIVE' },
    // Deliberately no exam.status filter: a submitted attempt still needs
    // grading even if its exam is later moved out of READY.
    exam: { program: { active: true, learningPlan: { status: 'APPROVED' } } },
  }
}

async function deliverExamGradingNotice(
  tx: Prisma.TransactionClient,
  input: {
    attemptKind: 'unit' | 'program'
    attemptId: string
    userId: string
    userEmail: string
    programId: string
    programTitle: string
    submittedAt: Date
  },
  now: Date,
) {
  if (isAactTestEmail(input.userEmail)) return 0

  if (!await hasActiveGradingNoticeStudy(tx, input, now)) return 0

  // Match the exam & assignment grading guard's latest admission order:
  // never skip a null supervisor on the latest admission to notify a former one.
  const [admission] = await tx.$queryRaw<Array<{ supervisorId: string | null }>>`
    SELECT "supervisorId" FROM "AdmissionApplication"
    WHERE "userId" = ${input.userId} AND "programId" = ${input.programId}
    ORDER BY "createdAt" DESC, id DESC LIMIT 1 FOR SHARE
  `
  const supervisorId = admission?.supervisorId
  const recipients = await tx.user.findMany({
    where: {
      status: 'ACTIVE',
      OR: [
        { role: 'ADMIN' },
        ...(supervisorId ? [{ role: 'SUPERVISOR' as const, id: supervisorId }] : []),
      ],
    },
    select: { id: true, role: true, email: true },
  })
  const title = 'امتحان بانتظار التصحيح بعد مهلة التنبيه'
  const body = `تجاوزت محاولة امتحان في برنامج «${input.programTitle}» مهلة تنبيه التصحيح المضبوطة. راجع المحاولات المعلّقة التي تقع ضمن صلاحياتك.`
  let notified = 0
  for (const recipient of recipients) {
    if (isAactTestEmail(recipient.email)) continue
    const link = recipient.role === 'ADMIN' ? '/?view=admin&tab=grading-review' : 'supervisor'
    const saved = await tx.notificationOutbox.createMany({
      data: [{
        idempotencyKey: `learning-exam-grading:${input.attemptKind}:${input.attemptId}:${input.submittedAt.toISOString()}:${recipient.id}`,
        recipientUserId: recipient.id,
        kind,
        title,
        body,
        link,
        status: 'SENT',
        sentAt: now,
        emailStatus: 'SKIPPED',
      }],
      skipDuplicates: true,
    })
    if (!saved.count) continue
    await tx.notification.create({ data: { userId: recipient.id, type: kind, title, body, link } })
    notified++
  }
  return notified
}

export async function recordUnitExamGradingNotice(
  tx: Prisma.TransactionClient, attemptId: string, now: Date, cutoff: Date,
) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "ExamAttempt" WHERE id = ${attemptId} FOR UPDATE
  `
  if (!locked.length) return 0
  const row = await tx.examAttempt.findFirst({
    where: { id: attemptId, ...ungradedUnitExamWhere(cutoff) },
    select: {
      id: true,
      userId: true,
      submittedAt: true,
      user: { select: { email: true } },
      exam: { select: { unit: { select: { programId: true, program: { select: { titleAr: true } } } } } },
    },
  })
  if (!row || !isExamGradingOverdue(row.submittedAt, cutoff)) return 0
  return deliverExamGradingNotice(tx, {
    attemptKind: 'unit',
    attemptId: row.id,
    userId: row.userId,
    userEmail: row.user.email,
    programId: row.exam.unit.programId,
    programTitle: row.exam.unit.program.titleAr,
    submittedAt: row.submittedAt,
  }, now)
}

export async function recordProgramExamGradingNotice(
  tx: Prisma.TransactionClient, attemptId: string, now: Date, cutoff: Date,
) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "ProgramExamAttempt" WHERE id = ${attemptId} FOR UPDATE
  `
  if (!locked.length) return 0
  const row = await tx.programExamAttempt.findFirst({
    where: { id: attemptId, ...ungradedProgramExamWhere(cutoff) },
    select: {
      id: true,
      userId: true,
      submittedAt: true,
      user: { select: { email: true } },
      exam: { select: { programId: true, program: { select: { titleAr: true } } } },
    },
  })
  if (!row || !row.submittedAt || !isExamGradingOverdue(row.submittedAt, cutoff)) return 0
  return deliverExamGradingNotice(tx, {
    attemptKind: 'program',
    attemptId: row.id,
    userId: row.userId,
    userEmail: row.user.email,
    programId: row.exam.programId,
    programTitle: row.exam.program.titleAr,
    submittedAt: row.submittedAt,
  }, now)
}

export async function scanUnitExamGradingNotices(
  client: PrismaClient, now: Date, cutoff: Date, options: ScanOptions = {},
) {
  let notified = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'learning-unit-exam-grading', batchSize: 20, limit: 40, ...options,
    load: (after, take) => client.examAttempt.findMany({
      where: { ...ungradedUnitExamWhere(cutoff), ...(after ? { id: { gt: after } } : {}) },
      select: { id: true }, orderBy: { id: 'asc' }, take,
    }),
    process: async ({ id }) => {
      notified += await client.$transaction(
        tx => recordUnitExamGradingNotice(tx, id, now, cutoff),
        { maxWait: 300, timeout: 2_500 },
      )
    },
  })
  return { notified, ...progress }
}

export async function scanProgramExamGradingNotices(
  client: PrismaClient, now: Date, cutoff: Date, options: ScanOptions = {},
) {
  let notified = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'learning-program-exam-grading', batchSize: 20, limit: 40, ...options,
    load: (after, take) => client.programExamAttempt.findMany({
      where: { ...ungradedProgramExamWhere(cutoff), ...(after ? { id: { gt: after } } : {}) },
      select: { id: true }, orderBy: { id: 'asc' }, take,
    }),
    process: async ({ id }) => {
      notified += await client.$transaction(
        tx => recordProgramExamGradingNotice(tx, id, now, cutoff),
        { maxWait: 300, timeout: 2_500 },
      )
    },
  })
  return { notified, ...progress }
}
