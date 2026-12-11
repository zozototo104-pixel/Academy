import type { Prisma, PrismaClient } from '@prisma/client'
import { runCursorScan, type ScanOptions } from '@/lib/cron-scan'
import { readLearningAcademicMonitor } from '@/lib/learning-academic-monitor-read'
import { buildLearningMonitorDigest } from '@/lib/learning-monitor-report'
import { isAactTestEmail } from '@/lib/prod-safety'

const entity = 'LearningAcademicMonitorSnapshot'
const action = 'LEARNING_ACADEMIC_MONITOR_SNAPSHOT'
const deliveryKind = 'LEARNING_ACADEMIC_MONITOR_REPORT'
const eligible = { status: 'APPROVED', program: { active: true } } as const

type Snapshot = { capturedAt: string; planRevision: number; summary: string }

function decodeSnapshot(details: string | null): Snapshot | null {
  if (!details) return null
  try {
    const item = JSON.parse(details) as Partial<Snapshot> | null
    if (!item || typeof item.capturedAt !== 'string' || !Number.isFinite(Date.parse(item.capturedAt))
      || typeof item.planRevision !== 'number' || !Number.isSafeInteger(item.planRevision)
      || typeof item.summary !== 'string' || !item.summary.trim()) return null
    return { capturedAt: item.capturedAt, planRevision: item.planRevision, summary: item.summary }
  } catch { return null }
}

async function latestSnapshot(tx: Prisma.TransactionClient, programId: string) {
  const row = await tx.auditLog.findFirst({
    where: { entity, entityId: programId, action },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { details: true },
  })
  return decodeSnapshot(row?.details ?? null)
}

// Call only after the live program report has established the caller's scope.
// A reopened/edited plan must not display a snapshot of the older revision.
export async function readLatestLearningMonitorSnapshot(tx: Prisma.TransactionClient, programId: string, revision: number) {
  const plan = await tx.programLearningPlan.findFirst({ where: { programId, revision, ...eligible }, select: { programId: true } })
  if (!plan) return null
  const snapshot = await latestSnapshot(tx, programId)
  return snapshot?.planRevision === revision ? snapshot : null
}

const transactionBudget = { maxWait: 300, timeout: 3_500 }

function alreadyCaptured(prior: Snapshot | null, revision: number, capturedAt: string) {
  return !!prior && (Date.parse(prior.capturedAt) > Date.parse(capturedAt)
    || (prior.planRevision === revision && prior.capturedAt.slice(0, 10) === capturedAt.slice(0, 10)))
}

export async function captureLearningMonitorSnapshot(client: PrismaClient, programId: string, now: Date) {
  const capturedAt = now.toISOString()
  // Read all evidence from one coherent transaction, not a series of drifting
  // counts. The repeatable snapshot ends before the idempotent write phase.
  const report = await client.$transaction(async tx => {
    const plan = await tx.programLearningPlan.findFirst({ where: { programId, ...eligible }, select: { revision: true } })
    if (!plan || alreadyCaptured(await latestSnapshot(tx, programId), plan.revision, capturedAt)) return null
    return readLearningAcademicMonitor(tx, programId, { approvedActiveOnly: true }, now)
  }, { isolationLevel: 'RepeatableRead', ...transactionBudget })
  if (!report) return false
  const digest = buildLearningMonitorDigest(report)
  return client.$transaction(async tx => {
    // Serialize report creation per program.
    const [guard] = await tx.$queryRaw<{ acquired: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${`learning-monitor:${programId}`}, 0)) AS acquired
    `
    if (!guard?.acquired) return false
    // Keep the recipient scope current through the notification commit. A
    // concurrent plan reassignment must not deliver the report to old staff.
    const locked = await tx.$queryRaw<{ programId: string }[]>`
      SELECT "programId" FROM "ProgramLearningPlan" WHERE "programId" = ${programId} FOR SHARE
    `
    if (!locked.length) return false
    const current = await tx.programLearningPlan.findFirst({
      where: { programId, ...eligible },
      select: { revision: true, supervisorId: true, program: { select: { titleAr: true } } },
    })
    if (current?.revision !== report.revision
      || alreadyCaptured(await latestSnapshot(tx, programId), report.revision, capturedAt)) return false
    await tx.auditLog.create({ data: {
      actorName: 'النظام', action, entity, entityId: programId, createdAt: now,
      details: JSON.stringify({ ...digest, capturedAt, planRevision: report.revision }),
    } })
    // Deliver the same sanitized digest as the stored snapshot, in-app only.
    // Snapshot, durable delivery key and visible notice commit atomically.
    // Never send historic reports or expose raw monitor evidence.
    const recipients = await tx.user.findMany({
      where: { status: 'ACTIVE', OR: [{ role: 'ADMIN' }, { role: 'SUPERVISOR', id: current.supervisorId }] },
      select: { id: true, email: true, role: true },
    })
    const title = `تقرير الرقابة الأكاديمية الدوري — ${current.program.titleAr}`
    for (const recipient of recipients) {
      if (isAactTestEmail(recipient.email)) continue
      const link = recipient.role === 'ADMIN' ? '/?view=admin&tab=learning-plans' : 'supervisor'
      const saved = await tx.notificationOutbox.createMany({
        data: [{
          idempotencyKey: `learning-monitor-report:${programId}:${report.revision}:${capturedAt.slice(0, 10)}:${recipient.id}`,
          recipientUserId: recipient.id, kind: deliveryKind, title, body: digest.summary, link,
          status: 'SENT', emailStatus: 'SKIPPED', sentAt: now,
        }],
        skipDuplicates: true,
      })
      if (!saved.count) continue
      await tx.notification.create({ data: { userId: recipient.id, type: deliveryKind, title, body: digest.summary, link } })
    }
    return true
  }, { isolationLevel: 'ReadCommitted', ...transactionBudget })
}

export async function scanLearningMonitorReports(client: PrismaClient, now = new Date(), options: ScanOptions = {}) {
  let captured = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'learning-academic-monitor-report', batchSize: 20, limit: 40, ...options,
    load: async (after, take) => (await client.programLearningPlan.findMany({
      where: { ...eligible, ...(after ? { programId: { gt: after } } : {}) },
      orderBy: { programId: 'asc' }, select: { programId: true }, take,
    })).map(row => ({ id: row.programId })),
    process: async ({ id }) => {
      // Keep the existing cursor's lease and the parent cron's time budget intact.
      if (await captureLearningMonitorSnapshot(client, id, now)) captured++
    },
  })
  return { captured, ...progress }
}
