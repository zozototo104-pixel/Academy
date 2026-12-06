import { Prisma, type PrismaClient } from '@prisma/client'
import { runCursorScan, type ScanOptions } from './cron-scan'
import { RESULT_ENTITY, RESULT_RECOMMENDATION } from './flexible-semester-recommendation'
import { readResultQueue } from './learning-result-queue'
import { isAactTestEmail } from './prod-safety'

const noticeType = 'LEARNING_RESULT_RECOMMENDED'
const noticeKey = (id: string) => 'flexible-result-recommended:' + id + ':'

export async function notifyOldResultRecommendation(client: PrismaClient, id: string, now: Date) {
  return client.$transaction(async tx => {
    const entry = await tx.auditLog.findFirst({
      where: { id, action: RESULT_RECOMMENDATION, entity: RESULT_ENTITY, createdAt: { lte: now } },
      select: { entityId: true },
    })
    const key = entry?.entityId?.match(/^(.+):(1[0-2]|[1-9])$/)
    if (!key) return 0

    // The same enrollment row is locked when recording a recommendation or
    // deciding a semester result. Recheck eligibility and the marker after it.
    const enrollmentId = key[1]
    const [enrollment] = await tx.$queryRaw<Array<{ programId: string }>>`
      SELECT "programId" FROM "Enrollment" WHERE id = ${enrollmentId} FOR UPDATE
    `
    if (!enrollment) return 0
    const prefix = noticeKey(id)
    if (await tx.notificationOutbox.findFirst({ where: { idempotencyKey: { startsWith: prefix } }, select: { id: true } })) return 0

    const admins = (await tx.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' }, select: { id: true, email: true },
    })).filter(user => !isAactTestEmail(user.email))
    if (!admins.length) return 0

    // Reuse the read-only decision queue, including the current result version,
    // assignment, semester, completion certificate and prior decision guards.
    const active = await readResultQueue(tx, { id: admins[0].id, role: 'ADMIN' }, enrollment.programId, null, null, id)
    const recommendation = active?.items.find(item => item.id === id)
    if (!recommendation) return 0
    const title = 'توصية بنتيجة فصل تنتظر المراجعة'
    const body = `توصية بنتيجة الفصل ${recommendation.semester} ما زالت تنتظر المراجعة ضمن متابعة الفصول.`
    const link = '/?view=admin&tab=certs'

    // In-app only. Commit the notice and delivery marker together, with the
    // same key namespace used by newly submitted recommendations.
    await tx.notificationOutbox.createMany({ data: admins.map(admin => ({
      idempotencyKey: prefix + admin.id, recipientUserId: admin.id, kind: noticeType,
      title, body, link, status: 'SENT', emailStatus: 'SKIPPED', sentAt: now,
    })) })
    await tx.notification.createMany({ data: admins.map(admin => ({
      userId: admin.id, type: noticeType, title, body, link,
    })) })
    return admins.length
  })
}

export async function scanUnnotifiedResultRecommendations(client: PrismaClient, now = new Date(), options: ScanOptions = {}) {
  let notices = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'learning-unnotified-result-recommendations', batchSize: 10, limit: 15, ...options,
    load: (after, take) => client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT a.id FROM "AuditLog" a WHERE a.action = ${RESULT_RECOMMENDATION} AND a.entity = ${RESULT_ENTITY}
        AND a."createdAt" <= ${now}
        ${after ? Prisma.sql`AND a.id > ${after}` : Prisma.empty}
        AND NOT EXISTS (
          SELECT 1 FROM "NotificationOutbox" n
          WHERE n."idempotencyKey" LIKE 'flexible-result-recommended:' || a.id || ':%'
        )
      ORDER BY a.id ASC LIMIT ${take}
    `),
    process: async ({ id }) => { notices += await notifyOldResultRecommendation(client, id, now) },
  })
  return { notices, ...progress }
}
