import type { Prisma, PrismaClient } from '@prisma/client'
import { runCursorScan, type ScanOptions, type ScanProgress } from './cron-scan'
import { isLecturesEnabled, isLecturesEnabledForProgram } from './lectures/config'
import { isAactTestEmail } from './prod-safety'

const kind = 'LEARNING_LECTURE_EVIDENCE_MISSING'
const activationKey = 'LEARNING_LECTURE_EVIDENCE_TRACKING_STARTED_AT'

/** This only asks staff to review absent records. External teaching can occur
 * without an attendance row or recording; never infer a no-show or mark absence. */
export function lectureEvidenceReviewWhere(from: Date, now: Date): Prisma.LectureSessionWhereInput {
  return {
    status: { in: ['SCHEDULED', 'LIVE', 'ENDED'] },
    deliveryMode: 'EXTERNAL_LINK',
    endsAt: { gte: from, lt: now },
    // JOINED records a link-opening attempt, not a confirmed attendance decision.
    attendances: { none: { status: { in: ['PRESENT', 'ABSENT'] }, confirmedAt: { not: null } } },
    videos: { none: {} },
    series: {
      active: true,
      cohort: { is: {
        status: 'SCHEDULE_APPROVED', activatedAt: { not: null },
        members: { some: { releasedAt: null, enrollment: { status: 'ACTIVE' } } },
        plan: { status: 'APPROVED', teachingMode: { in: ['HUMAN_LED', 'HYBRID'] }, program: { active: true } },
      } },
    },
  }
}

export async function recordLectureEvidenceReview(tx: Prisma.TransactionClient, id: string, from: Date, now: Date) {
  if (!isLecturesEnabled()) return 0
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "LectureSession" WHERE id = ${id} FOR UPDATE
  `
  if (!locked.length) return 0
  const row = await tx.lectureSession.findFirst({
    where: { id, ...lectureEvidenceReviewWhere(from, now) },
    select: { id: true, title: true, startsAt: true, endsAt: true, series: { select: { programId: true,
      cohort: { select: { title: true, programId: true, activatedAt: true,
        plan: { select: { supervisorId: true, program: { select: { titleAr: true } } } },
      } },
    } } },
  })
  const cohort = row?.series.cohort
  if (!row || !cohort?.activatedAt || cohort.programId !== row.series.programId
    || row.startsAt < cohort.activatedAt || row.startsAt >= row.endsAt
    || !isLecturesEnabledForProgram(cohort.programId)) return 0
  const recipients = await tx.user.findMany({
    where: { status: 'ACTIVE', OR: [{ role: 'ADMIN' }, { role: 'SUPERVISOR', id: cohort.plan.supervisorId }] },
    select: { id: true, email: true, role: true },
  })
  const title = 'محاضرة تحتاج مراجعة التوثيق'
  const body = `برنامج «${cohort.plan.program.titleAr}» · دفعة «${cohort.title}» · محاضرة «${row.title}». انتهى موعدها المجدول ولا يوجد في المنصة حضور أو غياب مؤكّد أو تسجيل مرتبط. محاولة فتح رابط الانضمام لا تُعد توثيقًا مؤكّدًا. هذا لا يحدد إن كانت المحاضرة انعقدت.`
  let notified = 0
  for (const user of recipients) {
    if (isAactTestEmail(user.email)) continue
    const link = user.role === 'ADMIN' ? '/?view=admin&tab=lectures' : 'supervisor'
    const saved = await tx.notificationOutbox.createMany({
      data: [{
        idempotencyKey: `learning-lecture-evidence:${row.id}:${row.endsAt.toISOString()}:${user.id}`,
        recipientUserId: user.id, kind, title, body, link,
        status: 'SENT', emailStatus: 'SKIPPED', sentAt: now,
      }],
      skipDuplicates: true,
    })
    if (!saved.count) continue
    await tx.notification.create({ data: { userId: user.id, type: kind, title, body, link } })
    notified++
  }
  return notified
}

export async function scanLectureEvidenceReviews(
  client: PrismaClient, now = new Date(), options: ScanOptions = {},
): Promise<({ notified: number } & ScanProgress) | { notified: 0; skipped: true }> {
  if (!isLecturesEnabled()) return { notified: 0, skipped: true }
  // Don't retroactively notify about old lectures from before this check existed.
  // This is a rollout boundary, not an academic duration or grading rule.
  await client.setting.createMany({ data: [{ key: activationKey, value: now.toISOString() }], skipDuplicates: true })
  const setting = await client.setting.findUnique({ where: { key: activationKey }, select: { value: true } })
  const from = new Date(setting?.value ?? '')
  if (!Number.isFinite(from.getTime())) throw Error('LECTURE_EVIDENCE_TRACKING_START_INVALID')
  let notified = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'learning-lecture-evidence', batchSize: 25, limit: 75, ...options,
    load: (after, take) => client.lectureSession.findMany({
      where: { ...lectureEvidenceReviewWhere(from, now), ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: 'asc' }, select: { id: true }, take,
    }),
    process: async ({ id }) => {
      notified += await client.$transaction(tx => recordLectureEvidenceReview(tx, id, from, now))
    },
  })
  return { notified, ...progress }
}
