import type { Prisma, PrismaClient } from '@prisma/client'
import { runCursorScan, type ScanOptions } from './cron-scan'
import { isAactTestEmail } from './prod-safety'
import { hasActiveGradingNoticeStudy } from './grading-notice-study-scope'

const DAY_MS = 86_400_000
const kind = 'LEARNING_ASSIGNMENT_GRADING_OVERDUE'

/** No academic deadline is assumed. A missing or invalid setting does not start a scan. */
export function assignmentGradingCutoff(value: string | undefined, now: Date) {
  const input = value?.trim()
  if (!input || !/^[1-9]\d*$/.test(input)) return null
  const duration = Number(input) * DAY_MS
  if (!Number.isSafeInteger(duration)) return null
  const cutoff = new Date(now.getTime() - duration)
  return Number.isFinite(cutoff.getTime()) ? cutoff : null
}

export function isAssignmentGradingOverdue(submittedAt: Date, cutoff: Date) {
  return submittedAt.getTime() < cutoff.getTime()
}

function ungradedWhere(cutoff: Date): Prisma.AssignmentSubmissionWhereInput {
  return {
    status: 'SUBMITTED', score: null, gradedAt: null, submittedAt: { lt: cutoff },
    user: { role: 'STUDENT', status: 'ACTIVE' },
    assignment: { status: 'PUBLISHED', program: { active: true, learningPlan: { status: 'APPROVED' } } },
  }
}

export async function recordAssignmentGradingNotice(
  tx: Prisma.TransactionClient, submissionId: string, now: Date, cutoff: Date,
) {
  // Use the same transaction for the outstanding submission, current assignment,
  // and both notification rows. A concurrent grade or resubmission waits here.
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "AssignmentSubmission" WHERE id = ${submissionId} FOR UPDATE
  `
  if (!locked.length) return 0
  const row = await tx.assignmentSubmission.findFirst({
    where: { id: submissionId, ...ungradedWhere(cutoff) },
    select: {
      id: true, userId: true, submittedAt: true, user: { select: { email: true } },
      assignment: { select: { programId: true, program: { select: { titleAr: true } } } },
    },
  })
  if (!row || isAactTestEmail(row.user.email)) return 0
  const programId = row.assignment.programId
  if (!await hasActiveGradingNoticeStudy(tx, {
    userId: row.userId, programId, submittedAt: row.submittedAt,
  }, now)) return 0

  // Match the assignment grading guard's latest exact admission order.
  // Never discard a null supervisor before choosing the latest admission.
  // A lecturer is eligible only when individually responsible via this path.
  const [admission] = await tx.$queryRaw<Array<{ supervisorId: string | null }>>`
    SELECT "supervisorId" FROM "AdmissionApplication"
    WHERE "userId" = ${row.userId} AND "programId" = ${programId}
    ORDER BY "createdAt" DESC, id DESC LIMIT 1 FOR SHARE
  `
  const supervisorId = admission?.supervisorId
  const recipients = await tx.user.findMany({
    where: { status: 'ACTIVE', OR: [
      { role: 'ADMIN' }, ...(supervisorId ? [{ role: 'SUPERVISOR' as const, id: supervisorId }] : []),
    ] },
    select: { id: true, role: true, email: true },
  })
  const title = 'واجب بانتظار التصحيح بعد مهلة التنبيه'
  const body = `تجاوز تسليم واجب في برنامج «${row.assignment.program.titleAr}» مهلة تنبيه التصحيح المضبوطة. راجع الواجبات التي تقع ضمن صلاحياتك.`
  let notified = 0
  for (const recipient of recipients) {
    if (isAactTestEmail(recipient.email)) continue
    const link = recipient.role === 'ADMIN' ? '/?view=admin&tab=books' : 'supervisor'
    const saved = await tx.notificationOutbox.createMany({
      data: [{
        idempotencyKey: `learning-assignment-grading:${row.id}:${row.submittedAt.toISOString()}:${recipient.id}`,
        recipientUserId: recipient.id, kind, title, body, link,
        status: 'SENT', sentAt: now, emailStatus: 'SKIPPED',
      }],
      skipDuplicates: true,
    })
    if (!saved.count) continue
    await tx.notification.create({ data: { userId: recipient.id, type: kind, title, body, link } })
    notified++
  }
  return notified
}

export async function scanAssignmentGradingNotices(
  client: PrismaClient, now: Date, cutoff: Date, options: ScanOptions = {},
) {
  let notified = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'learning-assignment-grading', batchSize: 20, limit: 40, ...options,
    load: (after, take) => client.assignmentSubmission.findMany({
      where: { ...ungradedWhere(cutoff), ...(after ? { id: { gt: after } } : {}) },
      select: { id: true }, orderBy: { id: 'asc' }, take,
    }),
    process: async ({ id }) => {
      notified += await client.$transaction(
        tx => recordAssignmentGradingNotice(tx, id, now, cutoff),
        { maxWait: 300, timeout: 2_500 },
      )
    },
  })
  return { notified, ...progress }
}
