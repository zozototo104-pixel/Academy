import type { Prisma, PrismaClient } from '@prisma/client'
import { runCursorScan, type ScanOptions, type ScanProgress } from './cron-scan'
import { isAactTestEmail } from './prod-safety'

function dueMaterial(now: Date): Prisma.LearningMaterialMilestoneWhereInput {
  return {
    status: 'EXPECTED', dueAt: { lte: now },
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
    select: { id: true, title: true, semester: true, dueAt: true, plan: {
      select: { supervisorId: true, program: { select: { titleAr: true } } },
    } },
  })
  if (!row) return 0
  const recipients = await tx.user.findMany({
    where: { status: 'ACTIVE', OR: [{ role: 'ADMIN' }, { role: 'SUPERVISOR', id: row.plan.supervisorId }] },
    select: { id: true, email: true, role: true },
  })
  const title = 'تأخر تسليم مادة تعليمية'
  const body = `برنامج «${row.plan.program.titleAr}» · الفصل ${row.semester} · مادة «${row.title}». راجع جدول تسليم المواد.`
  let count = 0
  for (const user of recipients) {
    if (isAactTestEmail(user.email)) continue
    const link = user.role === 'ADMIN' ? '/?view=admin&tab=learning-plans' : 'supervisor'
    const saved = await tx.notificationOutbox.createMany({
      data: [{
        idempotencyKey: `learning-material-overdue:${row.id}:${row.dueAt.toISOString()}:${user.id}`,
        recipientUserId: user.id, kind: 'LEARNING_MATERIAL_OVERDUE', title, body, link,
        status: 'SENT', emailStatus: 'SKIPPED', sentAt: now,
      }],
      skipDuplicates: true,
    })
    if (!saved.count) continue
    await tx.notification.create({ data: { userId: user.id, type: 'LEARNING_MATERIAL_OVERDUE', title, body, link } })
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
