import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { enqueueThesisExtensionNotice, extendedThesisDeadline, lockThesisExtensionScope, readThesisDeadline } from '@/lib/thesis-deadline'

export const dynamic = 'force-dynamic'
function errorResponse(error: unknown) {
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
  console.error('thesis extension admin error', error)
  return NextResponse.json({ error: 'تعذر تنفيذ إجراء تمديد البحث' }, { status: 500 })
}

export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const status = req.nextUrl.searchParams.get('status') || 'PENDING'
    const page = Number(req.nextUrl.searchParams.get('page') || '1')
    if (!['ALL', 'PENDING', 'APPROVED', 'REJECTED'].includes(status) || !Number.isSafeInteger(page) || page < 1) {
      return NextResponse.json({ error: 'معايير العرض غير صالحة' }, { status: 400 })
    }
    const where = status === 'ALL' ? {} : { status }
    const total = await db.thesisExtensionRequest.count({ where })
    const current = Math.min(page, Math.max(1, Math.ceil(total / 25)))
    const requests = await db.thesisExtensionRequest.findMany({
      where, orderBy: [{ createdAt: status === 'PENDING' ? 'asc' : 'desc' }, { id: 'desc' }],
      skip: (current - 1) * 25, take: 25,
      include: { admission: { select: { reference: true, fullName: true, program: true, thesisDeadline: true } } },
    })
    return NextResponse.json({ requests, total, page: current, pageSize: 25 })
  } catch (error) { return errorResponse(error) }
}

export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json().catch(() => null)
    const requestId = body?.requestId
    const action = body?.action
    const adminNote = typeof body?.adminNote === 'string' ? body.adminNote.trim() : ''
    const grantedDays = body?.grantedDays
    if (typeof requestId !== 'string' || !requestId || !['APPROVE', 'REJECT'].includes(action) ||
        adminNote.length < 3 || adminNote.length > 2000 ||
        (action === 'APPROVE' && (!Number.isInteger(grantedDays) || grantedDays < 1 || grantedDays > 365))) {
      return NextResponse.json({ error: 'القرار المسبب ومدة التمديد الصحيحة مطلوبان' }, { status: 400 })
    }
    const result = await db.$transaction(async tx => {
      const request = await tx.thesisExtensionRequest.findUnique({ where: { id: requestId } })
      if (!request) return { error: 'طلب التمديد غير موجود', status: 404 } as const
      // Use the same admission lock as student requests and final submission.
      // Rejection remains possible when the enrollment has since closed.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "AdmissionApplication" WHERE id = ${request.admissionId} FOR UPDATE`
      if (locked.length !== 1) return { error: 'التسجيل غير موجود', status: 409 } as const
      const fresh = await tx.thesisExtensionRequest.findUnique({ where: { id: requestId } })
      if (fresh?.status !== 'PENDING') return { error: 'تم البت في هذا الطلب مسبقًا', status: 409 } as const
      const now = new Date()
      let validUntil: Date | null = null
      if (action === 'APPROVE') {
        const scope = await lockThesisExtensionScope(tx, fresh.admissionId, fresh.userId)
        if (!scope || scope.enrollment.id !== fresh.enrollmentId || scope.programId !== fresh.programId) {
          return { error: 'تغيّرت حالة التسجيل أو نطاقه', status: 409 } as const
        }
        const deadline = await readThesisDeadline(tx, scope.admission, scope.enrollment.id, now)
        if (!deadline.effective) return { error: 'لا توجد مهلة بحث محددة لتمديدها', status: 409 } as const
        validUntil = extendedThesisDeadline(deadline.effective, grantedDays, now)
      }
      const changed = await tx.thesisExtensionRequest.updateMany({
        where: { id: fresh.id, status: 'PENDING' },
        data: { status: action === 'APPROVE' ? 'APPROVED' : 'REJECTED', grantedDays: action === 'APPROVE' ? grantedDays : null,
          validUntil, adminNote, decidedById: admin.id, decidedAt: now },
      })
      if (changed.count !== 1) return { error: 'تم البت في هذا الطلب مسبقًا', status: 409 } as const
      await enqueueThesisExtensionNotice(tx, {
        key: 'thesis-extension:' + fresh.id + ':decision', kind: 'THESIS', recipientUserId: fresh.userId,
        title: action === 'APPROVE' ? 'تم اعتماد تمديد البحث' : 'تم رفض تمديد البحث',
        body: (validUntil ? 'المهلة الجديدة حتى ' + validUntil.toISOString() + '. ' : '') + adminNote, link: '/dashboard',
      })
      return { validUntil } as const
    })
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ ok: true, ...result })
  } catch (error) { return errorResponse(error) }
}
