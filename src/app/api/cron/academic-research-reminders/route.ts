import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { notify } from '@/lib/notify'
import { redactDeep } from '@/lib/secret-crypto'
import { isAactTestEmail } from '@/lib/prod-safety'
import { createCertificateNoticeLedger, dispatchCertificateNotice } from '@/lib/certificate-identity'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const DAY_MS = 24 * 60 * 60 * 1000

// One short-lived owner for this cron. An interrupted run never marks unsent
// reminders as delivered. Keyset pagination also advances past failed deliveries.
const runKey = 'ACADEMIC_RESEARCH_REMINDERS_LEASE'
const realRecipient = { NOT: { email: { endsWith: '@aact.test', mode: 'insensitive' as const } } }

async function* batches<T extends { id: string }>(
  read: (page: { take: number; cursor?: { id: string }; skip?: number }) => Promise<T[]>,
  until: number,
) {
  let cursor: string | undefined
  while (Date.now() < until) {
    const rows: T[] = await read({ take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) })
    for (const row of rows) {
      if (Date.now() >= until) return
      yield row
    }
    if (rows.length < 100) return
    cursor = rows[rows.length - 1].id
  }
}

// GET /api/cron/academic-research-reminders
// تذكيرات آلية محمية بـ CRON_SECRET ومحصّنة ضد التكرار وحسابات الاختبار:
//  1) تذكير الباحث قبل انتهاء الاعتماد السنوي بـ 30 يوماً و 7 أيام
//  2) تذكير المحكّم قبل انتهاء مهلة التحكيم بـ 5 أيام
//  3) تنبيه الإدارة عند تأخر محكّم بعد انتهاء المهلة
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json(redactDeep({ error: 'UNAUTHORIZED' }), { status: 401 })
  }

  const now = new Date()
  const in30Days = new Date(now.getTime() + 30 * DAY_MS)
  const in7Days = new Date(now.getTime() + 7 * DAY_MS)
  const in5Days = new Date(now.getTime() + 5 * DAY_MS)

  let sentRenewal30d = 0
  let sentRenewal7d = 0
  let sentReviewerReminders = 0
  let failedReviewerReminders = 0
  let uncertainReviewerReminders = 0
  let reconciledReviewerReminders = 0
  let sentOverdueAlerts = 0
  let expiredResearchers = 0

  const token = crypto.randomUUID()
  let owned = false
  try {
    const acquired = await db.$executeRaw`
      INSERT INTO "Setting" ("key", "value", "updatedAt")
      VALUES (${runKey}, ${token}, CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
      ON CONFLICT ("key") DO UPDATE
      SET "value" = EXCLUDED."value", "updatedAt" = EXCLUDED."updatedAt"
      WHERE "Setting"."updatedAt" < EXCLUDED."updatedAt" - INTERVAL '2 minutes'
    `
    if (acquired !== 1) return NextResponse.json({ ok: true, skipped: 'BUSY' })
    owned = true
    const deadline = now.getTime() + 50_000
    const mailer = await import('@/lib/mailer')
    const reviewerDeliveryLedger = createCertificateNoticeLedger(db)

    // Mirror elapsed annual accreditations into the stored rows so plain
    // Certificate.valid readers agree with the clock. Verification never
    // waits for this sweep (it reads expiresAt itself), expiry writes no
    // revokedAt/reason, and every renewal path restores valid=true in the
    // same transaction that extends expiresAt. Each profile is rechecked
    // under its row lock, so a renewal racing the sweep is never invalidated.
    const elapsed = batches(page => db.academicResearcherProfile.findMany({
      where: { status: 'ACTIVE', revokedAt: null, deletedAt: null, expiresAt: { lte: now } },
      select: { id: true },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      ...page,
    }), Math.min(deadline, Date.now() + 12_000))
    for await (const row of elapsed) {
      const swept = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "AcademicResearcherProfile" WHERE id = ${row.id} FOR UPDATE`
        const fresh = await tx.academicResearcherProfile.findUnique({ where: { id: row.id } })
        if (!fresh || fresh.status !== 'ACTIVE' || fresh.revokedAt || fresh.deletedAt || fresh.expiresAt.getTime() > Date.now()) return false
        await tx.academicResearcherProfile.update({ where: { id: fresh.id }, data: { status: 'EXPIRED' } })
        if (fresh.certificateId) {
          await tx.certificate.updateMany({
            where: { id: fresh.certificateId, type: 'ACADEMIC_RESEARCHER', revokedAt: null },
            data: { valid: false },
          })
        }
        return true
      })
      if (swept) expiredResearchers += 1
    }

    // Recheck the exact cycle just before delivery and again when recording it.
    for (const field of ['renewalReminder7dSentAt', 'renewalReminder30dSentAt'] as const) {
      const lastWeek = field === 'renewalReminder7dSentAt'
      const eligible = {
        status: 'ACTIVE', deletedAt: null, revokedAt: null, [field]: null,
        user: realRecipient,
      }
      const profiles = batches(page => db.academicResearcherProfile.findMany({
        where: { ...eligible, expiresAt: lastWeek ? { gt: now, lte: in7Days } : { gt: in7Days, lte: in30Days } },
        select: { id: true, expiresAt: true },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        ...page,
      }), Math.min(deadline, Date.now() + 12_000))
      for await (const row of profiles) {
        const where = { ...eligible, id: row.id, expiresAt: row.expiresAt }
        const profile = await db.academicResearcherProfile.findFirst({
          where, include: { user: { select: { email: true } } },
        })
        if (!profile || isAactTestEmail(profile.user.email) || profile.expiresAt.getTime() <= Date.now()) continue
        const daysLeft = Math.max(1, Math.ceil((profile.expiresAt.getTime() - now.getTime()) / DAY_MS))
        const date = profile.expiresAt.toISOString().slice(0, 10)
        let inApp = false
        let email = false
        try {
          inApp = (await notify(
            profile.userId, 'ACADEMIC_RESEARCH',
            lastWeek ? `تنبيه أخير: ينتهي اعتماد الباحث الأكاديمي خلال ${daysLeft} أيام`
              : `تذكير بتجديد اعتماد الباحث الأكاديمي (${daysLeft} يوماً متبقية)`,
            `ينتهي اعتمادك السنوي كباحث أكاديمي بتاريخ ${date}. يمكنك طلب التجديد مباشرة من تبويب الباحث الأكاديمي.`,
            '/?view=dashboard&tab=researcher',
          )) === true
        } catch (err) {
          console.warn('Researcher renewal in-app notice failed:', err)
        }
        if (profile.user.email) {
          try {
            email = (await mailer.emailResearcherRenewalReminder?.(profile.user.email, profile.fullName, profile.expiresAt, daysLeft)) === true
          } catch (err) {
            console.warn('Researcher renewal email failed:', err)
          }
        }
        if (!inApp && !email) continue
        const marked = await db.academicResearcherProfile.updateMany({ where, data: { [field]: new Date() } })
        if (!marked.count) continue
        if (lastWeek) sentRenewal7d += 1
        else sentRenewal30d += 1
      }
    }

    for (const field of ['reminderSentAt', 'overdueNotifiedAt'] as const) {
      const overdue = field === 'overdueNotifiedAt'
      const eligible = {
        status: 'PENDING', [field]: null, reviewer: { active: true, ...realRecipient },
        submission: { status: 'IN_REVIEW' },
      }
      const rows = batches(page => db.academicResearchReviewAssignment.findMany({
        where: { ...eligible, expiresAt: overdue ? { lte: now } : { gt: now, lte: in5Days } },
        select: { id: true, expiresAt: true, submissionRevision: true },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        ...page,
      }), overdue ? deadline : Math.min(deadline, Date.now() + 12_000))
      const admins = overdue ? await db.user.findMany({
        where: { role: 'ADMIN', status: 'ACTIVE', ...realRecipient }, select: { id: true, email: true },
      }) : []
      for await (const row of rows) {
        const where = {
          ...eligible, id: row.id, expiresAt: row.expiresAt, submissionRevision: row.submissionRevision,
          submission: { status: 'IN_REVIEW', revisionNumber: row.submissionRevision },
        }
        const assign = await db.academicResearchReviewAssignment.findFirst({
          where, include: { reviewer: { select: { name: true, email: true } }, submission: { select: { title: true } } },
        })
        if (!assign || isAactTestEmail(assign.reviewer.email)) continue
        if (!overdue) {
          if (assign.expiresAt.getTime() <= Date.now()) continue
          const daysLeft = Math.max(1, Math.ceil((assign.expiresAt.getTime() - now.getTime()) / DAY_MS))
          // Keep delivery state separate from the convenience timestamp on
          // the assignment. A retry can restore that timestamp without sending
          // again. An interrupted/unknown provider attempt is never retried.
          const deliveryKey = ['RESEARCH_REVIEWER_REMINDER_V1', assign.id, assign.reviewerId,
            assign.submissionRevision, assign.expiresAt.getTime()].join(':')
          const result = await dispatchCertificateNotice(reviewerDeliveryLedger, deliveryKey, async () => {
            const current = await db.academicResearchReviewAssignment.findFirst({
              where: { ...where, reviewer: { ...eligible.reviewer, email: assign.reviewer.email } },
              select: { id: true },
            })
            return current && assign.expiresAt.getTime() > Date.now() ? null : 'REVIEWER_REMINDER_NOT_CURRENT'
          }, async () => {
            const status = await mailer.emailResearchReviewerReminder({
              to: assign.reviewer.email,
              reviewerName: assign.reviewer.name,
              paperTitle: assign.submission.title,
              expiresAt: assign.expiresAt,
              daysLeft,
            })
            return { status }
          })
          if (result.view.status !== 'SENT') {
            if (result.view.status === 'RETRYABLE') failedReviewerReminders += 1
            if (result.view.status === 'UNKNOWN') uncertainReviewerReminders += 1
            continue
          }
          // Prefer the original accepted time when repairing a prior run.
          const marked = await db.academicResearchReviewAssignment.updateMany({
            where, data: { [field]: new Date(result.view.at ?? Date.now()) },
          })
          if (result.newlySent) sentReviewerReminders += 1
          else if (marked.count) reconciledReviewerReminders += 1
          continue
        }
        let delivered = false
        for (const admin of admins) {
          if (isAactTestEmail(admin.email)) continue
          try {
            const ok = await notify(
              admin.id,
              'ACADEMIC_RESEARCH',
              'تنبيه: تأخر محكّم عن موعد تسليم التحكيم',
              `انتهت مهلة تحكيم المحكّم ${assign.reviewer.name} للبحث «${assign.submission.title}» (النسخة #${assign.submissionRevision}). يمكنك سحب الدعوة أو تعيين محكّم بديل من تبويب البحوث الأكاديمية.`,
              '/?view=admin&tab=academic-research',
            )
            if (ok === true) delivered = true
          } catch (err) {
            console.warn('Research overdue admin notice failed:', err)
          }
        }
        if (!delivered) continue
        const marked = await db.academicResearchReviewAssignment.updateMany({ where, data: { [field]: new Date() } })
        if (!marked.count) continue
        sentOverdueAlerts += 1
      }
    }

    const ok = failedReviewerReminders === 0 && uncertainReviewerReminders === 0
    return NextResponse.json({
      ok,
      sentRenewal30d,
      sentRenewal7d,
      sentReviewerReminders,
      failedReviewerReminders,
      uncertainReviewerReminders,
      reconciledReviewerReminders,
      sentOverdueAlerts,
      expiredResearchers,
    }, { status: ok ? 200 : 503 })
  } catch (error) {
    console.error('academic-research-reminders cron error:', error)
    return NextResponse.json({ error: 'تعذر تشغيل تذكيرات البحوث الأكاديمية' }, { status: 500 })
  } finally {
    if (owned) {
      await db.setting.deleteMany({ where: { key: runKey, value: token } }).catch(() => {
        console.warn('Research reminder lease will expire automatically')
      })
    }
  }
}
