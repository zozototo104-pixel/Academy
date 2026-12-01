import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { canReviewResearch, reviewerSelect, reviewAdmissionSelect } from '@/lib/thesis-review-access'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    const thesisId = req.nextUrl.searchParams.get('thesisId') || ''
    const page = Number(req.nextUrl.searchParams.get('page') || '1')
    if (!thesisId || thesisId.length > 120 || !Number.isSafeInteger(page) || page < 1) return NextResponse.json({ error: 'حدد البحث والصفحة' }, { status: 400 })
    const result = await db.$transaction(async tx => {
      const thesis = await tx.thesisSubmission.findUnique({
        where: { id: thesisId },
        select: { id: true, userId: true, admissionId: true, planVersion: true,
          ...reviewerSelect, admission: { select: reviewAdmissionSelect } },
      })
      if (!thesis) return null
      const student = actor.role === 'STUDENT' && actor.id === thesis.userId
      const supervisor = canReviewResearch(thesis, actor)
      if (!student && !supervisor && actor.role !== 'ADMIN') return null
      const where = { thesisId }
      const total = await tx.thesisPlanRevision.count({ where })
      const current = Math.min(page, Math.max(1, Math.ceil(total / 10)))
      const revisions = await tx.thesisPlanRevision.findMany({ where, orderBy: { version: 'desc' }, skip: (current - 1) * 10, take: 10 })
      const decisions = await tx.thesisReviewNote.findMany({
        where: { thesisId, stage: 'PLAN', planVersion: { in: revisions.map(r => r.version) }, ...(student ? { visibleToStudent: true } : {}) },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, planVersion: true, action: true, note: true, authorName: true, createdAt: true },
      })
      return { currentVersion: thesis.planVersion, total, page: current, pageSize: 10,
        revisions: revisions.map(revision => ({ ...revision, decisions: decisions.filter(item => item.planVersion === revision.version) })) }
    }, { isolationLevel: 'RepeatableRead' })
    if (!result) return NextResponse.json({ error: 'البحث غير متاح ضمن صلاحياتك' }, { status: 404 })
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401 })
    console.error('thesis plan history failed', error)
    return NextResponse.json({ error: 'تعذر تحميل سجل الخطط' }, { status: 500 })
  }
}
