import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { HumanWaitingRecoveryError, recoverHumanWaitingEnrollment } from '@/lib/human-waiting-recovery'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  admissionId: z.string().trim().min(1).max(100),
  reason: z.string().trim().min(8).max(500),
  // Explicit admin confirmation that the student chose the human path; the
  // choice may be missing from legacy rows, so it is never guessed silently.
  confirmHumanChoice: z.literal(true),
  dryRun: z.boolean().optional(),
  expectedEnrollmentId: z.string().trim().min(1).max(100).optional(),
}).strict()

// POST /api/admin/enrollments/human-waiting-recovery — return a wrongfully
// activated legacy enrollment to human-cohort waiting (same rows, payments
// untouched, countdown stopped until official cohort launch).
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user || user.role !== 'ADMIN') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    const parsed = schema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return NextResponse.json({ error: 'بيانات غير صالحة؛ يلزم تأكيد اختيار الدراسة البشرية وسبب واضح' }, { status: 400 })
    if (!parsed.data.dryRun && !parsed.data.expectedEnrollmentId) return NextResponse.json({ error: 'يلزم معاينة جافة أولًا وربط التنفيذ بمعرف التسجيل المعاين' }, { status: 400 })
    const result = await recoverHumanWaitingEnrollment(db, {
      admissionId: parsed.data.admissionId,
      actor: { id: user.id, name: user.name },
      reason: parsed.data.reason,
      dryRun: parsed.data.dryRun,
      expectedEnrollmentId: parsed.data.expectedEnrollmentId,
    })
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof HumanWaitingRecoveryError) {
      return NextResponse.json({ error: e.message, ...(e.issues ? { issues: e.issues } : {}) }, { status: e.status })
    }
    console.error('human waiting recovery error', e)
    return NextResponse.json({ error: 'تعذر إرجاع التسجيل للانتظار؛ لم يتغير أي سجل' }, { status: 500 })
  }
}
