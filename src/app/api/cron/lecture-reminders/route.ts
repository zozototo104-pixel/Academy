import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { redactDeep } from '@/lib/secret-crypto'
import { isLecturesEnabled, isLecturesEnabledForProgram } from '@/lib/lectures/config'
import { getLectureRecipientIds } from '@/lib/lectures/manage'
import { reminderScanWindows, selectDueReminders, type ReminderKind } from '@/lib/lectures/reminders'
import { dispatchOutboxBatch, MAX_EMAIL_ATTEMPTS } from '@/lib/outbox'
import { isAactTestEmail } from '@/lib/prod-safety'
import type { Prisma } from '@prisma/client'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

function formatWhen(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(date)
  } catch {
    return date.toISOString()
  }
}

function reminderKey(sessionId: string, kind: ReminderKind, userId: string) {
  return `lecture-reminder:${sessionId}:${kind}:${userId}`
}

async function eligibleRecipients(tx: Prisma.TransactionClient, programId: string, cohortId: string | null) {
  const studentIds = await getLectureRecipientIds(programId, cohortId, tx)
  const users = await tx.user.findMany({
    where: { id: { in: studentIds }, role: 'STUDENT', status: 'ACTIVE' },
    select: { id: true, email: true },
  })
  return users.filter(u => !isAactTestEmail(u.email)).map(u => u.id)
}

const SESSION_PAGE_SIZE = 50
const scanTimestamps = { reminder24hSentAt: null, reminder15mSentAt: null }

async function* scanDueSessions(now: Date, deadline: number) {
  const windows = reminderScanWindows(now).map(({ from, to }) => ({ startsAt: { gte: from, lte: to } }))
  let after: { id: string; startsAt: Date } | undefined
  while (Date.now() < deadline) {
    const page: Array<{ id: string; status: string; startsAt: Date; series: { programId: string } }> =
      await db.lectureSession.findMany({
        where: {
          status: 'SCHEDULED',
          series: { active: true },
          endsAt: { gt: now },
          AND: [{ OR: windows }, ...(after ? [{ OR: [
            { startsAt: { gt: after.startsAt } }, { startsAt: after.startsAt, id: { gt: after.id } },
          ] }] : [])],
        },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        select: { id: true, status: true, startsAt: true, series: { select: { programId: true } } },
        take: SESSION_PAGE_SIZE,
      })
    for (const row of page) if (isLecturesEnabledForProgram(row.series.programId)) {
      yield* selectDueReminders([{ ...row, ...scanTimestamps }], now)
    }
    if (page.length < SESSION_PAGE_SIZE) return
    after = page[page.length - 1]
  }
}

// Durable per-recipient events separate claim from delivery. Confirm the
// timestamp only when every current non-test recipient has a saved platform
// notification or a confirmed email. Failed channels retain retry state.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json(redactDeep({ error: 'UNAUTHORIZED' }), { status: 401 })
  }
  if (!isLecturesEnabled()) return NextResponse.json({ ok: true, skipped: 'lectures-disabled' })

  const now = new Date()
  // Leave room for an in-flight provider call and the final confirmation transaction.
  const deadline = now.getTime() + 28_000
  let sent24h = 0, sent15m = 0, errors = 0, pending = 0
  try {
    // A confirmed timestamp does not end retries for other channels inside the same window.
    for await (const item of scanDueSessions(now, deadline)) {
      if (Date.now() >= deadline) { pending++; break }
      try {
        const prepared = await db.$transaction(async tx => {
          const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "LectureSession" WHERE id = ${item.sessionId} FOR UPDATE`
          if (!locked.length) return null
          const session = await tx.lectureSession.findUnique({
            where: { id: item.sessionId },
            include: { series: { include: { program: { select: { titleAr: true } } } } },
          })
          if (!session || !session.series.active || !isLecturesEnabledForProgram(session.series.programId) ||
            !selectDueReminders([{ ...session, ...scanTimestamps }], new Date()).some(d => d.kind === item.kind) || session.endsAt <= new Date()) return null
          const is24h = item.kind === 'BEFORE_24H'
          const snapshot = { startsAt: session.startsAt, endsAt: session.endsAt, programId: session.series.programId, cohortId: session.series.cohortId }
          const actionable: Prisma.NotificationOutboxWhereInput = { OR: [
            { status: 'PENDING' },
            { emailStatus: { in: ['PENDING', 'FAILED'] }, emailAttempts: { lt: MAX_EMAIL_ATTEMPTS } },
            { emailStatus: 'SENDING' },
          ] }
          if (is24h ? session.reminder24hSentAt : session.reminder15mSentAt) {
            const rows = await tx.notificationOutbox.findMany({
              where: { ...actionable, idempotencyKey: { startsWith: reminderKey(session.id, item.kind, '') } },
              orderBy: { id: 'asc' }, select: { id: true },
            })
            return rows.length ? { ...snapshot, ids: rows.map(r => r.id), alreadyConfirmed: true } : null
          }
          const ids = await eligibleRecipients(tx, session.series.programId, session.series.cohortId)
          if (!ids.length) return null
          const when = formatWhen(session.startsAt, session.series.timezone)
          const title = is24h ? 'تذكير بمحاضرة' : 'محاضرتك تبدأ قريبًا'
          const body = is24h
            ? `تذكير: محاضرة «${session.title}» في برنامج «${session.series.program.titleAr}» تبدأ في ${when}.`
            : `محاضرة «${session.title}» في برنامج «${session.series.program.titleAr}» تبدأ في ${when} — الانضمام يفتح قبل الموعد بـ 15 دقيقة.`
          const events = ids.map(userId => ({
            idempotencyKey: reminderKey(session.id, item.kind, userId),
            kind: is24h ? 'LECTURE_REMINDER_24H' : 'LECTURE_REMINDER_15M',
            recipientUserId: userId, title, body,
          }))
          await tx.notificationOutbox.createMany({ data: events, skipDuplicates: true })
          const rows = await tx.notificationOutbox.findMany({
            where: { ...actionable, idempotencyKey: { in: events.map(e => e.idempotencyKey) } }, orderBy: { id: 'asc' }, select: { id: true },
          })
          // Confirmation checks the full current roster, not just this pending subset.
          return { ...snapshot, ids: rows.map(r => r.id), alreadyConfirmed: false }
        })
        if (!prepared) continue
        for (let i = 0; i < prepared.ids.length && Date.now() < deadline; i += 25) {
          const batch = prepared.ids.slice(i, i + 25)
          const delivery = await dispatchOutboxBatch(db, batch.length, batch, deadline)
          errors += delivery.errors + delivery.emailsFailed
        }
        if (prepared.alreadyConfirmed) continue
        const confirmed = await db.$transaction(async tx => {
          const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "LectureSession" WHERE id = ${item.sessionId} FOR UPDATE`
          if (!locked.length) return false
          const session = await tx.lectureSession.findUnique({ where: { id: item.sessionId }, include: { series: true } })
          if (!session || session.status !== 'SCHEDULED' || !session.series.active ||
            session.startsAt.getTime() !== prepared.startsAt.getTime() || session.endsAt.getTime() !== prepared.endsAt.getTime() ||
            session.series.programId !== prepared.programId || session.series.cohortId !== prepared.cohortId) return false
          const ids = await eligibleRecipients(tx, prepared.programId, prepared.cohortId)
          if (!ids.length) return false
          const rows = await tx.notificationOutbox.findMany({
            where: { idempotencyKey: { in: ids.map(id => reminderKey(session.id, item.kind, id)) } },
            select: { status: true, recipients: { select: { status: true } } },
          })
          if (rows.length !== ids.length || rows.some(row => row.status !== 'SENT' && !row.recipients.some(r => r.status === 'SENT'))) return false
          const is24h = item.kind === 'BEFORE_24H'
          const claim = await tx.lectureSession.updateMany({
            where: { id: session.id, ...(is24h ? { reminder24hSentAt: null } : { reminder15mSentAt: null }) },
            data: is24h ? { reminder24hSentAt: new Date() } : { reminder15mSentAt: new Date() },
          })
          return claim.count === 1
        })
        if (confirmed) {
          if (item.kind === 'BEFORE_24H') sent24h++
          else sent15m++
        } else pending++
      } catch (error) {
        errors++
        console.error('lecture reminder delivery failed', item.sessionId, item.kind, error)
      }
    }
  } catch (error) {
    errors++
    console.error('lecture reminder scan failed', error)
  }
  return NextResponse.json(redactDeep({ ok: errors === 0, sent24h, sent15m, ...(errors ? { errors } : {}), ...(pending ? { pending } : {}) }), { status: errors ? 503 : 200 })
}
