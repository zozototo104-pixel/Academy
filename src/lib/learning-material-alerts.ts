import type { Prisma, PrismaClient } from '@prisma/client'
import { runCursorScan, type ScanOptions, type ScanProgress } from './cron-scan'
import { isAactTestEmail } from './prod-safety'

function dueMaterial(now: Date): Prisma.LearningMaterialMilestoneWhereInput {
  return {
    dueAt: { lte: now },
    OR: [
      { status: 'EXPECTED' },
      // The document can be removed after receipt. The same material deadline
      // still applies; use the definitive missing foreign key, not a guessed SLA.
      { status: { in: ['RECEIVED', 'CONFIRMED'] }, bookId: null },
    ],
    plan: { status: 'APPROVED', program: { active: true } },
  }
}

// In-app only. The durable trace and the visible notification must commit
// together, so retrying a failed write neither loses nor duplicates an alert.
export async function recordOverdueMaterialAlerts(tx: Prisma.TransactionClient, materialId: string, now: Date) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "LearningMaterialMilestone" WHERE id = ${materialId} FOR UPDATE`
  if (!locked.length) return 0
  const row = await tx.learningMaterialMilestone.findFirst({
    where: { id: materialId, ...dueMaterial(now) },
    select: { id: true, title: true, programId: true, semester: true, dueAt: true, status: true, plan: {
      select: { supervisorId: true, program: { select: { titleAr: true } } },
    } },
  })
  if (!row) return 0
  // An assigned intake shares the material's explicit due date. A revoked
  // assignment, mismatched revision, or unavailable source is not actionable.
  const intake = row.status === 'EXPECTED' ? await tx.learningMaterialIntake.findFirst({
    where: {
      materialId: row.id, active: true,
      assignment: { active: true, lecturer: { role: 'SUPERVISOR', status: 'ACTIVE' },
        cohort: { programId: row.programId, status: { not: 'CANCELLED' } } },
      sourceBook: { programId: row.programId, AND: [
        { OR: [{ semester: row.semester }, { semester: null }] },
        { OR: [{ link: { not: '' } }, { storageKey: { not: '' } }, { fileUrl: { not: '' } }, { data: { not: '' } }] },
      ] },
    },
    select: { cohortId: true, lecturerId: true, assignmentRevision: true, assignment: { select: { revision: true } } },
  }) : null
  let activeIntake: typeof intake = null
  if (intake && intake.assignmentRevision === intake.assignment.revision && intake.lecturerId !== row.plan.supervisorId) {
    // Serialize the final check against assignment revoke/update. Holding a share
    // lock does not block unrelated assignments or widen the lecturer's scope.
    const [current] = await tx.$queryRaw<{ active: boolean }[]>`
      SELECT active FROM "LearningCohortLecturerAssignment"
      WHERE "cohortId" = ${intake.cohortId} AND "lecturerId" = ${intake.lecturerId}
        AND active AND revision = ${intake.assignmentRevision}
      FOR SHARE
    `
    if (current?.active) activeIntake = intake
  }
  const assignedLecturerId = activeIntake?.lecturerId
  const recipients = await tx.user.findMany({
    where: { status: 'ACTIVE', OR: [{ role: 'ADMIN' }, { role: 'SUPERVISOR', id: row.plan.supervisorId },
      ...(assignedLecturerId ? [{ role: 'SUPERVISOR' as const, id: assignedLecturerId }] : [])] },
    select: { id: true, email: true, role: true },
  })
  const missingSource = row.status !== 'EXPECTED'
  const title = missingSource ? 'مصدر مادة متأخرة غير متاح' : 'تأخر تسليم مادة تعليمية'
  const body = `برنامج «${row.plan.program.titleAr}» · الفصل ${row.semester} · مادة «${row.title}». ${missingSource ? 'أعد ربط المصدر من جدول تسليم المواد.' : 'راجع جدول تسليم المواد.'}`
  let count = 0
  for (const user of recipients) {
    if (isAactTestEmail(user.email)) continue
    const link = user.role === 'ADMIN' ? '/?view=admin&tab=learning-plans' : 'supervisor'
    const isAssigned = user.id === assignedLecturerId
    const kind = isAssigned ? 'LEARNING_ASSIGNED_MATERIAL_OVERDUE' : 'LEARNING_MATERIAL_OVERDUE'
    const noticeTitle = isAssigned ? 'تأخر موعد تسليم مادة مكلّف بها' : title
    const noticeBody = isAssigned
      ? `برنامج «${row.plan.program.titleAr}» · مادة «${row.title}». انتهى موعد التسليم المسجّل؛ راجع مواد الدفعات المكلّف بتسليمها.`
      : body
    const noticeSuffix = isAssigned && activeIntake ? `:assigned:${activeIntake.assignmentRevision}` : missingSource ? ':missing-source' : ''
    const saved = await tx.notificationOutbox.createMany({
      data: [{
        idempotencyKey: `learning-material-overdue:${row.id}:${row.dueAt.toISOString()}:${user.id}${noticeSuffix}`,
        recipientUserId: user.id, kind, title: noticeTitle, body: noticeBody, link,
        status: 'SENT', emailStatus: 'SKIPPED', sentAt: now,
      }],
      skipDuplicates: true,
    })
    if (!saved.count) continue
    await tx.notification.create({ data: { userId: user.id, type: kind, title: noticeTitle, body: noticeBody, link } })
    count++
  }
  return count
}

export async function scanOverdueLearningMaterials(
  client: PrismaClient, now = new Date(), options: ScanOptions = {},
): Promise<{ notified: number } & ScanProgress> {
  let notified = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'learning-material-overdue', batchSize: 50, ...options,
    load: (after, take) => client.learningMaterialMilestone.findMany({
      where: { ...dueMaterial(now), ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: 'asc' }, select: { id: true }, take,
    }),
    process: async ({ id }) => {
      notified += await client.$transaction(tx => recordOverdueMaterialAlerts(tx, id, now))
    },
  })
  return { notified, ...progress }
}
