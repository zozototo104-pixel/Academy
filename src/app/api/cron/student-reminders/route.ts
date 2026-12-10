import { NextRequest, NextResponse } from 'next/server'
import { redactDeep } from '@/lib/secret-crypto'
import { processDailyReminders } from '@/lib/student-reminders'
import { processInactivityFollowUps } from '@/lib/student-follow-up'
import { runCronStage } from '@/lib/cron-stage'
import { db } from '@/lib/db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

// GET /api/cron/student-reminders — المحرك اليومي: تذكير بالمهام المعلقة حسب
// القرب/التأخر + تنبيه آخر 10 أيام + إغلاق البرنامج عند انتهاء المدة مع رصد الدرجة.
// قنوات التذكير: منصة + إيميل فقط، أبدًا واتساب.
// يعمل معه في نفس التشغيل محرك متابعة الغياب (خدمة المتابعة): غياب 3 أيام
// متتالية → رسالة متابعة (منصة + إيميل + واتساب بقرار خاص بهذه الخدمة)،
// وبعد 3 رسائل يتوقف الإرسال ويصبح الطالب «يحتاج تدخل». فشل محرك المتابعة
// لا يُفشل التذكيرات.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json(redactDeep({ error: 'UNAUTHORIZED' }), { status: 401 })
  }
  try {
    // Successful CRON requests were previously silent in runtime logs, making
    // it impossible to distinguish an empty cohort from a missed execution.
    console.info('student-reminders cron started')
    const reminders = await runCronStage(db, 'student-reminders:daily', () => processDailyReminders(), (r) => r.errors)
    const stats = reminders.result
    console.info('student-reminders daily enrollment pass completed', {
      checked: stats?.checked, warned: stats?.warned, reminded: stats?.reminded, expired: stats?.closed, gradeErrors: stats?.gradeErrors,
    })
    const followUp = request.nextUrl.searchParams.get('kind') === 'reminders' ? null
      : await runCronStage(db, 'student-reminders:follow-up', () => processInactivityFollowUps(), (result) => result.failed)
    const errors = reminders.errors + (followUp?.errors ?? 0)
    const busy = reminders.busy || (followUp?.busy ?? false)
    const ok = errors === 0 && !busy
    return NextResponse.json(redactDeep({
      ...stats, ok, status: errors ? 'PARTIAL_FAILURE' : busy ? 'BUSY' : 'OK', errors, busy,
      followUp: followUp?.result ?? null, stages: { reminders, followUp },
    }), { status: errors ? 503 : busy ? 202 : 200 })
  } catch (e) {
    console.error('student reminders cron error', e)
    return NextResponse.json(redactDeep({ error: 'تعذر تنفيذ التذكيرات اليومية' }), { status: 500 })
  }
}
