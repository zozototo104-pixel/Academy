import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { overviewPlanScope } from '@/lib/learning-overview-policy'

export const dynamic = 'force-dynamic'
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

// Scope the recipient picker, never the authority to read/send a conversation.
// The existing message endpoint independently checks both admission and channel
// on every read and write. Site contacts and internal notes are never listed.
export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    const q = req.nextUrl.searchParams
    const programId = q.get('programId')?.trim() || ''
    const cohortId = q.get('cohortId')?.trim() || ''
    const after = q.get('after')?.trim() || ''
    const search = q.get('q')?.trim() || ''
    const scope = overviewPlanScope(actor, programId)
    if (!scope) return reply({ error: 'غير مصرح' }, 403)
    if (!programId || [programId, cohortId, after, search].some(value => value.length > 100)) return reply({ error: 'معايير التصفية غير صالحة' }, 400)
    const result = await db.$transaction(async tx => {
      const plan = await tx.programLearningPlan.findFirst({ where: scope, select: { programId: true } })
      if (!plan) return null
      if (cohortId && !await tx.learningCohort.findFirst({ where: { id: cohortId, programId }, select: { id: true } })) return null
      const recipients = await tx.admissionApplication.findMany({
        where: {
          programId,
          userId: { not: null },
          user: { role: 'STUDENT', status: 'ACTIVE' },
          ...(actor.role === 'SUPERVISOR' ? { supervisorId: actor.id } : {}),
          // Exact cohort↔admission link only. Historical roster entries without
          // this link are never guessed from email, name or a different application.
          ...(cohortId ? { learningWaitingRegistration: { is: { programId, cohortId, releasedAt: null } } } : {}),
          ...(search ? { fullName: { contains: search, mode: 'insensitive' } } : {}),
          ...(after ? { id: { gt: after } } : {}),
        },
        select: { id: true, fullName: true, reference: true },
        orderBy: { id: 'asc' },
        take: 26,
      })
      return { scope: actor.role === 'ADMIN' ? 'ADMIN' : 'SUPERVISION', recipients: recipients.slice(0, 25), next: recipients.length > 25 ? recipients[24].id : null }
    }, { isolationLevel: 'RepeatableRead' })
    return result ? reply(result) : reply({ error: 'نطاق المتابعة غير موجود' }, 404)
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return reply({ error: 'غير مصرح' }, 401)
    return reply({ error: 'تعذر تحميل مستلمي المراسلات' }, 500)
  }
}
