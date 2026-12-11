import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { overviewQuery } from '@/lib/learning-overview-policy'
import { readResultQueue } from '@/lib/learning-result-queue'

export const dynamic = 'force-dynamic'
const reply = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } })
export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPERVISOR') return reply({ error: 'غير مصرح' }, 403)
    const q = overviewQuery(req.nextUrl.searchParams)
    const reviewId = req.nextUrl.searchParams.get('recommendationId')
    if (reviewId !== null && (!reviewId || reviewId.length > 120 || q.before)) return reply({ error: 'معرّف التوصية غير صالح' }, 400)
    if (reviewId && actor.role !== 'ADMIN') return reply({ error: 'مراجعة الإدارة فقط' }, 403)
    const page = await db.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      return readResultQueue(tx, actor, q.programId, q.cohortId, q.before && { at: q.before.at.toISOString(), id: q.before.id }, reviewId)
    }, { isolationLevel: 'RepeatableRead', timeout: 30000 })
    return page ? reply(page) : reply({ error: 'ملف المتابعة غير موجود' }, 404)
  } catch (e) {
    if (e instanceof Error && e.message === 'UNAUTHORIZED') return reply({ error: 'يلزم تسجيل الدخول' }, 401)
    if (e instanceof Error && e.message === 'FILTER') return reply({ error: 'معايير التصفية غير صالحة' }, 400)
    return reply({ error: 'تعذّر التحقق من التوصيات. أعد المحاولة.' }, 503)
  }
}
