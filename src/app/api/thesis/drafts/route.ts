import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { enqueueOutbox } from '@/lib/outbox'
import { draftScope, draftStageOpen, draftTransaction, draftView, sameDraftGeneration, DraftError } from '@/lib/thesis-drafts'

export const dynamic = 'force-dynamic'
const errorResponse = (err: unknown) => err instanceof DraftError ? NextResponse.json({ error: err.message }, { status: err.status }) :
  err instanceof Error && err.message === 'UNAUTHORIZED' ? NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401 }) :
  NextResponse.json({ error: 'تعذر تنفيذ إجراء المسودات' }, { status: 500 })

export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    const thesisId = req.nextUrl.searchParams.get('thesisId') || ''
    const requestedPage = Number(req.nextUrl.searchParams.get('page') || 1)
    if (!thesisId || thesisId.length > 120 || !Number.isSafeInteger(requestedPage) || requestedPage < 1) throw new DraftError('حدد البحث والصفحة', 400)
    const result = await draftTransaction(async tx => {
      const scope = await draftScope(tx, actor, thesisId)
      const open = await draftStageOpen(tx, scope)
      const total = await tx.thesisDraft.count({ where: { thesisId } })
      const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / 10)))
      const drafts = await tx.thesisDraft.findMany({ where: { thesisId }, orderBy: { version: 'desc' }, take: 10, skip: (page - 1) * 10 })
      return { planVersion: scope.thesis.planVersion, titleRevision: scope.thesis.titleRevision, total, page, pageSize: 10,
        canUpload: open && actor.role === 'STUDENT', canReview: open && ['ADMIN', 'SUPERVISOR'].includes(actor.role),
        drafts: drafts.map(draft => ({ ...draftView(draft), current: sameDraftGeneration(draft, scope.thesis) })),
      }
    })
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) { return errorResponse(err) }
}

export async function PATCH(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (!['ADMIN', 'SUPERVISOR'].includes(actor.role)) throw new DraftError('صلاحيات مراجعة المسودات مطلوبة', 403)
    const limited = enforceApiRateLimit(req, 'thesis-draft-review', 30, 60_000, actor.id)
    if (limited) return limited
    const body = await req.json().catch(() => null)
    const thesisId = typeof body?.thesisId === 'string' ? body.thesisId : ''
    const draftId = typeof body?.draftId === 'string' ? body.draftId : ''
    const note = typeof body?.note === 'string' ? body.note.trim() : ''
    if (!thesisId || thesisId.length > 120 || !draftId || draftId.length > 120 || !Number.isSafeInteger(body?.version) ||
        !['REVIEWED', 'NEEDS_REVISION'].includes(body?.status) || note.length < 10 || note.length > 5000) throw new DraftError('حدد المسودة والقرار واكتب ملاحظات المراجعة', 400)
    const result = await draftTransaction(async tx => {
      const scope = await draftScope(tx, actor, thesisId, true)
      if (!(await draftStageOpen(tx, scope, true))) throw new DraftError('المراجعة مغلقة في مرحلة البحث الحالية', 409)
      const draft = await tx.thesisDraft.findFirst({ where: { id: draftId, thesisId, version: body.version } })
      if (!draft || draft.status !== 'PENDING' || !sameDraftGeneration(draft, scope.thesis)) throw new DraftError('المسودة غير متاحة للمراجعة أو تخص خطة سابقة', 409)
      const updated = await tx.thesisDraft.update({ where: { id: draft.id }, data: {
        status: body.status, reviewNote: note, reviewerId: actor.id, reviewerName: actor.name || actor.role, reviewedAt: new Date(),
      } })
      await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name || actor.role, action: 'REVIEW_THESIS_DRAFT',
        entity: 'ThesisDraft', entityId: draft.id, details: body.status + ': ' + note } })
      if (!(await enqueueOutbox(tx, { key: 'thesis-draft:' + draft.id + ':reviewed', kind: 'THESIS', recipientUserId: scope.thesis.userId,
        title: 'مراجعة مسودة البحث', body: 'ملاحظات المسودة ' + draft.version + ': ' + note, link: '/dashboard' }))) throw new Error('DRAFT_NOTICE_NOT_SAVED')
      return draftView(updated)
    })
    return NextResponse.json({ ok: true, draft: result })
  } catch (err) { return errorResponse(err) }
}
