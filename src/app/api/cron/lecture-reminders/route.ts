import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { redactDeep } from '@/lib/secret-crypto'
import { isLecturesEnabled, isLecturesEnabledForProgram } from '@/lib/lectures/config'
import { notifyProgramStudents, getProgramStudentIds } from '@/lib/lectures/manage'
import { selectDueReminders } from '@/lib/lectures/reminders'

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

// GET /api/cron/lecture-reminders — تذكيرات المحاضرات (قبل 24 ساعة وقبل
// 15 دقيقة). كل تذكير يُطالَب به ذرّيًا قبل إرساله فلا يتكرر أبدًا مهما
// تكرر تشغيل البوابة أو تداخل.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json(redactDeep({ error: 'UNAUTHORIZED' }), { status: 401 })
  }
  if (!isLecturesEnabled()) {
    return NextResponse.json(redactDeep({ ok: true, skipped: 'lectures-disabled' }))
  }

  type CronSession = {
    id: string
    status: string
    title: string
    startsAt: Date
    endsAt: Date
    reminder24hSentAt: Date | null
    reminder15mSentAt: Date | null
    series: { programId: string; cohortId?: string | null; timezone: string; program: { titleAr: string } }
  }

  const now = new Date()
  const candidates = (await db.lectureSession.findMany({
    where: {
      status: 'SCHEDULED',
      startsAt: { lte: new Date(now.getTime() + 24 * 3_600_000) },
      endsAt: { gte: new Date(now.getTime() - 15 * 60_000) },
      OR: [{ reminder24hSentAt: null }, { reminder15mSentAt: null }],
    },
    include: {
      series: {
        select: {
          programId: true,
          cohortId: true,
          timezone: true,
          program: { select: { titleAr: true } },
        },
      },
    },
  })) as unknown as CronSession[]
  const eligible = candidates.filter((s) => isLecturesEnabledForProgram(s.series.programId))
  const due = selectDueReminders(eligible, now)
  const byId = new Map(eligible.map((s) => [s.id, s]))

  let sent24h = 0
  let sent15m = 0
  for (const item of due) {
    const session = byId.get(item.sessionId)
    if (!session) continue
    // A prepared cohort or program with no eligible students must not consume a reminder.
    const studentIds = await getProgramStudentIds(session.series.programId, session.series.cohortId)
    if (!studentIds.length) continue

    // Recheck the reminder window after resolving the roster. Claim only the
    // same scheduled slot and audience, not a cancellation or edit since selection.
    const claimAt = new Date()
    if (!selectDueReminders([session], claimAt).some((due) => due.kind === item.kind)) continue
    const scheduledSlot = {
      id: session.id,
      status: 'SCHEDULED' as const,
      startsAt: session.startsAt,
      endsAt: session.endsAt,
      series: { active: true, programId: session.series.programId, cohortId: session.series.cohortId ?? null },
    }
    const claim = item.kind === 'BEFORE_24H'
      ? await db.lectureSession.updateMany({
          where: { ...scheduledSlot, reminder24hSentAt: null },
          data: { reminder24hSentAt: claimAt },
        })
      : await db.lectureSession.updateMany({
          where: { ...scheduledSlot, reminder15mSentAt: null },
          data: { reminder15mSentAt: claimAt },
        })
    if (claim.count !== 1) continue

    const when = formatWhen(session.startsAt, session.series.timezone)
    const is24h = item.kind === 'BEFORE_24H'
    await notifyProgramStudents(session.series.programId, {
      type: is24h ? 'LECTURE_REMINDER_24H' : 'LECTURE_REMINDER_15M',
      title: is24h ? 'تذكير بمحاضرة' : 'محاضرتك تبدأ قريبًا',
      body: is24h
        ? `تذكير: محاضرة «${session.title}» في برنامج «${session.series.program.titleAr}» تبدأ في ${when}.`
        : `محاضرة «${session.title}» في برنامج «${session.series.program.titleAr}» تبدأ في ${when} — الانضمام يفتح قبل الموعد بـ 15 دقيقة.`,
      emailSubject: is24h ? 'تذكير بمحاضرة في برنامجك' : 'محاضرتك تبدأ قريبًا',
    }, studentIds)
    if (is24h) sent24h += 1
    else sent15m += 1
  }

  return NextResponse.json(redactDeep({ ok: true, sent24h, sent15m }))
}
