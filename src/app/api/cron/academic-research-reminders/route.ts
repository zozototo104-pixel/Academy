import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { notify } from '@/lib/notify'
import { redactDeep } from '@/lib/secret-crypto'
import { isAactTestEmail } from '@/lib/prod-safety'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const DAY_MS = 24 * 60 * 60 * 1000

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
  let sentOverdueAlerts = 0

  try {
    const mailer = await import('@/lib/mailer')

    // 1a) الباحثون الذين ينتهي اعتمادهم خلال 8–30 يوماً ولم يُرسل لهم تذكير 30 يوماً
    const due30d = await db.academicResearcherProfile.findMany({
      where: {
        status: 'ACTIVE',
        revokedAt: null,
        deletedAt: null,
        renewalReminder30dSentAt: null,
        expiresAt: { gt: in7Days, lte: in30Days },
      },
      include: { user: { select: { id: true, email: true } } },
      take: 100,
    })

    for (const profile of due30d) {
      if (isAactTestEmail(profile.user.email)) continue
      const claimAt = new Date()
      const claimed = await db.academicResearcherProfile.updateMany({
        where: { id: profile.id, renewalReminder30dSentAt: null },
        data: { renewalReminder30dSentAt: claimAt },
      })
      if (claimed.count === 0) continue
      const daysLeft = Math.max(1, Math.ceil((profile.expiresAt.getTime() - now.getTime()) / DAY_MS))
      let inAppDelivered = false
      try {
        inAppDelivered = (await notify(
          profile.userId,
          'ACADEMIC_RESEARCH',
          `تذكير بتجديد اعتماد الباحث الأكاديمي (${daysLeft} يوماً متبقية)`,
          `ينتهي اعتمادك السنوي كباحث أكاديمي بتاريخ ${profile.expiresAt.toISOString().slice(0, 10)}. يمكنك طلب التجديد مباشرة من تبويب الباحث الأكاديمي.`,
          '/?view=dashboard&tab=researcher',
        )) === true
      } catch (err) {
        console.warn('Researcher 30d renewal in-app notice failed:', err)
      }
      let emailDelivered = false
      if (profile.user.email) {
        try {
          emailDelivered = (await mailer.emailResearcherRenewalReminder?.(profile.user.email, profile.fullName, profile.expiresAt, daysLeft)) === true
        } catch (err) {
          console.warn('Researcher 30d renewal email failed:', err)
        }
      }
      if (!inAppDelivered && !emailDelivered) {
        await db.academicResearcherProfile.updateMany({
          where: { id: profile.id, renewalReminder30dSentAt: claimAt },
          data: { renewalReminder30dSentAt: null },
        })
        continue
      }
      sentRenewal30d += 1
    }

    // 1b) الباحثون الذين ينتهي اعتمادهم خلال 7 أيام ولم يُرسل لهم تذكير 7 أيام
    const due7d = await db.academicResearcherProfile.findMany({
      where: {
        status: 'ACTIVE',
        revokedAt: null,
        deletedAt: null,
        renewalReminder7dSentAt: null,
        expiresAt: { gt: now, lte: in7Days },
      },
      include: { user: { select: { id: true, email: true } } },
      take: 100,
    })

    for (const profile of due7d) {
      if (isAactTestEmail(profile.user.email)) continue
      const claimAt = new Date()
      const claimed = await db.academicResearcherProfile.updateMany({
        where: { id: profile.id, renewalReminder7dSentAt: null },
        data: { renewalReminder7dSentAt: claimAt },
      })
      if (claimed.count === 0) continue
      const daysLeft = Math.max(1, Math.ceil((profile.expiresAt.getTime() - now.getTime()) / DAY_MS))
      let inAppDelivered = false
      try {
        inAppDelivered = (await notify(
          profile.userId,
          'ACADEMIC_RESEARCH',
          `تنبيه أخير: ينتهي اعتماد الباحث الأكاديمي خلال ${daysLeft} أيام`,
          `ينتهي اعتمادك السنوي بتاريخ ${profile.expiresAt.toISOString().slice(0, 10)}. جدّد الآن من تبويب الباحث الأكاديمي للاستمرار في رفع ونشر البحوث.`,
          '/?view=dashboard&tab=researcher',
        )) === true
      } catch (err) {
        console.warn('Researcher 7d renewal in-app notice failed:', err)
      }
      let emailDelivered = false
      if (profile.user.email) {
        try {
          emailDelivered = (await mailer.emailResearcherRenewalReminder?.(profile.user.email, profile.fullName, profile.expiresAt, daysLeft)) === true
        } catch (err) {
          console.warn('Researcher 7d renewal email failed:', err)
        }
      }
      if (!inAppDelivered && !emailDelivered) {
        await db.academicResearcherProfile.updateMany({
          where: { id: profile.id, renewalReminder7dSentAt: claimAt },
          data: { renewalReminder7dSentAt: null },
        })
        continue
      }
      sentRenewal7d += 1
    }

    // 2) تذكير المحكّمين قبل انتهاء مهلة التحكيم بـ 5 أيام (إعادة المحاولة تظل ممكنة حتى ينجح الإرسال الفعلي)
    const dueReviewers = await db.academicResearchReviewAssignment.findMany({
      where: {
        status: 'PENDING',
        reminderSentAt: null,
        expiresAt: { gt: now, lte: in5Days },
        submission: { status: { notIn: ['DELETED', 'PUBLISHED', 'REJECTED'] } },
      },
      include: {
        reviewer: { select: { name: true, email: true } },
        submission: { select: { title: true } },
      },
      take: 100,
    })

    for (const assign of dueReviewers) {
      if (isAactTestEmail(assign.reviewer.email)) continue
      const claimAt = new Date()
      const claimed = await db.academicResearchReviewAssignment.updateMany({
        where: { id: assign.id, status: 'PENDING', reminderSentAt: null },
        data: { reminderSentAt: claimAt },
      })
      if (claimed.count === 0) continue
      const daysLeft = Math.max(1, Math.ceil((assign.expiresAt.getTime() - now.getTime()) / DAY_MS))
      let delivered = false
      try {
        delivered = (await mailer.emailResearchReviewerReminder?.({
          to: assign.reviewer.email,
          reviewerName: assign.reviewer.name,
          paperTitle: assign.submission.title,
          expiresAt: assign.expiresAt,
          daysLeft,
        })) === true
      } catch (err) {
        console.warn('Research reviewer reminder email failed:', err)
        delivered = false
      }
      if (!delivered) {
        await db.academicResearchReviewAssignment.updateMany({
          where: { id: assign.id, reminderSentAt: claimAt },
          data: { reminderSentAt: null },
        })
        failedReviewerReminders += 1
        continue
      }
      sentReviewerReminders += 1
    }

    // 3) تنبيه الإدارة عند تأخر محكّم بعد انتهاء مهلة التحكيم
    const overdueAssignments = await db.academicResearchReviewAssignment.findMany({
      where: {
        status: 'PENDING',
        overdueNotifiedAt: null,
        expiresAt: { lte: now },
        submission: { status: { notIn: ['DELETED', 'PUBLISHED', 'REJECTED'] } },
      },
      include: {
        reviewer: { select: { name: true, email: true } },
        submission: { select: { title: true, revisionNumber: true } },
      },
      take: 100,
    })

    if (overdueAssignments.length > 0) {
      const admins = await db.user.findMany({ where: { role: 'ADMIN', status: 'ACTIVE' }, select: { id: true, email: true } })
      const realAdmins = admins.filter((a) => !isAactTestEmail(a.email))
      if (realAdmins.length > 0) {
        for (const assign of overdueAssignments) {
          const claimAt = new Date()
          const claimed = await db.academicResearchReviewAssignment.updateMany({
            where: { id: assign.id, status: 'PENDING', overdueNotifiedAt: null },
            data: { overdueNotifiedAt: claimAt },
          })
          if (claimed.count === 0) continue
          let deliveredAdmins = 0
          for (const admin of realAdmins) {
            try {
              const ok = await notify(
                admin.id,
                'ACADEMIC_RESEARCH',
                'تنبيه: تأخر محكّم عن موعد تسليم التحكيم',
                `انتهت مهلة تحكيم المحكّم ${assign.reviewer.name} للبحث «${assign.submission.title}» (النسخة #${assign.submissionRevision}). يمكنك سحب الدعوة أو تعيين محكّم بديل من تبويب البحوث الأكاديمية.`,
                '/?view=admin&tab=academic-research',
              )
              if (ok === true) deliveredAdmins += 1
            } catch (err) {
              console.warn('Research overdue admin notice failed:', err)
            }
          }
          if (deliveredAdmins === 0) {
            await db.academicResearchReviewAssignment.updateMany({
              where: { id: assign.id, overdueNotifiedAt: claimAt },
              data: { overdueNotifiedAt: null },
            })
            continue
          }
          sentOverdueAlerts += 1
        }
      }
    }

    return NextResponse.json({
      ok: true,
      sentRenewal30d,
      sentRenewal7d,
      sentReviewerReminders,
      failedReviewerReminders,
      sentOverdueAlerts,
    })
  } catch (error) {
    console.error('academic-research-reminders cron error:', error)
    return NextResponse.json({ error: 'تعذر تشغيل تذكيرات البحوث الأكاديمية' }, { status: 500 })
  }
}
