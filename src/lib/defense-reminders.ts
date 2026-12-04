import type { db } from '@/lib/db'
import { enqueueOutbox } from '@/lib/outbox'
import { currentDefenseSession } from '@/lib/defense-sessions'
import { lockedResearch, ResearchError } from '@/lib/thesis-supervision'
import { runCursorScan, type ScanOptions } from '@/lib/cron-scan'

type Client = typeof db
const HORIZON_MS = 24 * 60 * 60_000
type ReminderActor = { id: string; name: string; committeeRevision: number; lifecycleRevision: number }

// Both cron and administrator action use the exact same transaction and key.
export async function queueDefenseCommitteeReminder(client: Client, sessionId: string, actor?: ReminderActor, now = new Date()) {
  const unavailable = () => {
    if (actor) throw new ResearchError('التذكير للمحاولة الحالية خلال 24 ساعة قبل الموعد؛ حدّث الصفحة',409)
    return { added: 0, duplicate: false }
  }
  return client.$transaction(async tx => {
    const anchor = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: { thesisId: true } })
    if (!anchor) return unavailable()
    const thesis = await lockedResearch(tx, anchor.thesisId)
    const session = await tx.defenseSession.findUnique({ where: { id: sessionId }, include: { members: { select: { userId: true } } } })
    const latest = await tx.defenseSession.findFirst({ where: { thesisId: thesis.id }, orderBy: { attempt: 'desc' }, select: { id: true } })
    if (!session || latest?.id !== sessionId || session.state !== 'SCHEDULED' || !session.configuredAt ||
        thesis.defenseStatus || thesis.defenseCompletedAt || thesis.admission?.userId !== thesis.userId ||
        thesis.admission?.status !== 'SCHEDULED' || !currentDefenseSession(session, thesis) ||
        session.title !== thesis.title || session.mode !== thesis.defenseMode || session.meetingUrl !== thesis.defenseMeetingUrl ||
        session.location !== thesis.defenseLocation ||
        (actor && (session.committeeRevision !== actor.committeeRevision || session.lifecycleRevision !== actor.lifecycleRevision))) return unavailable()
    const remaining = session.scheduledAt.getTime() - Math.max(now.getTime(), Date.now())
    if (remaining <= 0 || remaining > HORIZON_MS) return unavailable()
    const users = await tx.user.findMany({ where: { id: { in: session.members.map(m => m.userId) },
      status: 'ACTIVE', role: { in: ['ADMIN','SUPERVISOR'] } }, select: { id: true, role: true } })
    if (!session.quorum || users.length < session.quorum || !users.some(u => u.id === session.chairUserId)) return unavailable()
    const key = 'defense-committee-reminder:' + session.id + ':' + session.committeeRevision + ':' + session.lifecycleRevision + ':'
    let added = 0
    for (const user of users) {
      const exists = await tx.notificationOutbox.findUnique({ where: { idempotencyKey: key + user.id }, select: { id: true } })
      if (exists) continue
      const event = await enqueueOutbox(tx, { key: key + user.id, recipientUserId: user.id, kind: 'DEFENSE',
        title: 'تذكير بموعد مناقشة', body: 'راجع لوحة المناقشات للتحقق من موعدك وتعيينك الحالي ووقت الانضمام. لا يُعد هذا التذكير إثبات حضور.',
        link: user.role === 'ADMIN' ? '/?view=admin' : '/supervisor' })
      if (!event) throw Error('DEFENSE_COMMITTEE_REMINDER_NOT_SAVED')
      added++
    }
    if (added && actor) await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'REMIND_DEFENSE_COMMITTEE',
      entity: 'DefenseSession', entityId: sessionId, details: JSON.stringify({ committeeRevision: session.committeeRevision, lifecycleRevision: session.lifecycleRevision, added }) } })
    return { added, duplicate: added === 0 }
  })
}

export async function scanDefenseCommitteeReminders(client: Client, now = new Date(), options: ScanOptions = {}) {
  let added = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'defense-committee-reminders', batchSize: 30, ...options,
    load: (after, take) => client.defenseSession.findMany({
      where: { state: 'SCHEDULED', configuredAt: { not: null }, scheduledAt: { gt: now, lte: new Date(now.getTime() + HORIZON_MS) },
        ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: 'asc' }, take, select: { id: true },
    }),
    process: async row => { added += (await queueDefenseCommitteeReminder(client, row.id, undefined, now)).added },
  })
  return { added, ...progress }
}
