import { Prisma, type PrismaClient } from '@prisma/client'
import { runCursorScan, type ScanOptions } from './cron-scan'
import { RESULT_ENTITY, RESULT_RECOMMENDATION } from './flexible-semester-recommendation'
import { readResultQueue } from './learning-result-queue'
import { isAactTestEmail } from './prod-safety'

const noticeType = 'LEARNING_RESULT_RECOMMENDED'
const noticeKey = (id: string) => 'flexible-result-recommended:' + id + ':'
const followUpType = 'LEARNING_RESULT_RECOMMENDATION_OVERDUE'
const followUpKey = (id: string) => 'flexible-result-overdue:' + id + ':'

async function notifyPendingRecommendation(client: PrismaClient, id: string, now: Date, cutoff: Date | null) {
  if (cutoff && (!Number.isFinite(cutoff.getTime()) || cutoff >= now)) return 0
  return client.$transaction(async tx => {
    const entry = await tx.auditLog.findFirst({
      where: { id, action: RESULT_RECOMMENDATION, entity: RESULT_ENTITY, createdAt: cutoff ? { lt: cutoff } : { lte: now } },
      select: { entityId: true, actorId: true },
    })
    const key = entry?.entityId?.match(/^(.+):(1[0-2]|[1-9])$/)
    if (!entry || !key) return 0

    // The same enrollment row is locked when recording a recommendation or
    // deciding a semester result. Recheck eligibility and the marker after it.
    const enrollmentId = key[1]
    const [enrollment] = await tx.$queryRaw<Array<{ programId: string }>>`
      SELECT "programId" FROM "Enrollment" WHERE id = ${enrollmentId} FOR UPDATE
    `
    if (!enrollment) return 0
    if (cutoff) {
      const [plan] = await tx.$queryRaw<Array<{ supervisorId: string }>>`
        SELECT "supervisorId" FROM "ProgramLearningPlan" WHERE "programId" = ${enrollment.programId}
          AND status = 'APPROVED' FOR SHARE
      `
      if (!plan || plan.supervisorId !== entry.actorId) return 0
    }
    const prefix = cutoff ? followUpKey(id) : noticeKey(id)
    if (await tx.notificationOutbox.findFirst({ where: { idempotencyKey: { startsWith: prefix } }, select: { id: true } })) return 0
    // Don't remind for an old record whose first notification was just backfilled.
    if (cutoff && !await tx.notificationOutbox.findFirst({
      where: { idempotencyKey: { startsWith: noticeKey(id) }, kind: noticeType, status: 'SENT', sentAt: { lt: cutoff } },
      select: { id: true },
    })) return 0

    const admins = (await tx.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' }, select: { id: true, email: true },
    })).filter(user => !isAactTestEmail(user.email))
    if (!admins.length) return 0

    // Reuse the read-only decision queue, including the current result version,
    // assignment, semester, completion certificate and prior decision guards.
    const active = await readResultQueue(tx, { id: admins[0].id, role: 'ADMIN' }, enrollment.programId, null, null, id)
    const recommendation = active?.items.find(item => item.id === id)
    if (!recommendation) return 0
    // The queue has revalidated that the author is the current assigned
    // supervisor and this exact version still awaits administrative review.
    const responsible = cutoff && entry.actorId ? await tx.user.findFirst({
      where: { id: entry.actorId, role: 'SUPERVISOR', status: 'ACTIVE' }, select: { id: true, email: true },
    }) : null
    // One notice per person: a responsible supervisor who is also in the
    // admin list (or a duplicated admin row) must never inflate the count.
    const recipients = [...new Map([
      ...admins.map(admin => ({ id: admin.id, link: '/?view=admin&tab=certs' })),
      ...(responsible && !isAactTestEmail(responsible.email) ? [{ id: responsible.id, link: 'supervisor' }] : []),
    ].map(recipient => [recipient.id, recipient])).values()]
    const kind = cutoff ? followUpType : noticeType
    const title = cutoff ? 'تأخرت مراجعة توصية بنتيجة فصل' : 'توصية بنتيجة فصل تنتظر المراجعة'
    const body = `توصية بنتيجة الفصل ${recommendation.semester} ما زالت تنتظر المراجعة ضمن متابعة الفصول.`

    // In-app only. Keep the one follow-up separate from the initial notice.
    await tx.notificationOutbox.createMany({ data: recipients.map(recipient => ({
      idempotencyKey: prefix + recipient.id, recipientUserId: recipient.id, kind,
      title, body, link: recipient.link, status: 'SENT', emailStatus: 'SKIPPED', sentAt: now,
    })) })
    await tx.notification.createMany({ data: recipients.map(recipient => ({
      userId: recipient.id, type: kind, title, body, link: recipient.link,
    })) })
    return recipients.length
  })
}

export function notifyOldResultRecommendation(client: PrismaClient, id: string, now: Date) {
  return notifyPendingRecommendation(client, id, now, null)
}

export function notifyOverdueResultRecommendation(client: PrismaClient, id: string, now: Date, cutoff: Date) {
  return notifyPendingRecommendation(client, id, now, cutoff)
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

// Calling code must have an explicitly configured age; there is no default.
export async function scanOverdueResultRecommendations(client: PrismaClient, now: Date, cutoff: Date, options: ScanOptions = {}) {
  let notices = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'learning-overdue-result-recommendations', batchSize: 10, limit: 15, ...options,
    load: (after, take) => client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT a.id FROM "AuditLog" a WHERE a.action = ${RESULT_RECOMMENDATION} AND a.entity = ${RESULT_ENTITY}
        AND a."createdAt" < ${cutoff}
        ${after ? Prisma.sql`AND a.id > ${after}` : Prisma.empty}
        AND EXISTS (
          SELECT 1 FROM "NotificationOutbox" n
          WHERE n."idempotencyKey" LIKE 'flexible-result-recommended:' || a.id || ':%'
            AND n.kind = ${noticeType} AND n.status = 'SENT' AND n."sentAt" < ${cutoff}
        )
        AND NOT EXISTS (
          SELECT 1 FROM "NotificationOutbox" n
          WHERE n."idempotencyKey" LIKE 'flexible-result-overdue:' || a.id || ':%'
        )
      ORDER BY a.id ASC LIMIT ${take}
    `),
    process: async ({ id }) => { notices += await notifyOverdueResultRecommendation(client, id, now, cutoff) },
  })
  return { notices, ...progress }
}
