import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enqueueThesisExtensionNotice, lockThesisExtensionScope } from '@/lib/thesis-deadline'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    if (user.role !== 'STUDENT') return NextResponse.json({ error: 'الطلب متاح للطالب فقط' }, { status: 403 })
    const body = await req.json().catch(() => null)
    const admissionId = body?.admissionId
    const requestedDays = body?.requestedDays
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
    if (typeof admissionId !== 'string' || !admissionId || admissionId.length > 128 || !Number.isInteger(requestedDays) ||
        requestedDays < 1 || requestedDays > 365 || reason.length < 10 || reason.length > 2000) {
      return NextResponse.json({ error: 'حدد التسجيل ومدة من 1 إلى 365 يومًا وسببًا واضحًا من 10 إلى 2000 حرف' }, { status: 400 })
    }
    const result = await db.$transaction(async tx => {
      const scope = await lockThesisExtensionScope(tx, admissionId, user.id)
      if (!scope) return { error: 'التسجيل غير متاح لطلب تمديد البحث', status: 409 } as const
      const { admission, enrollment, userId, programId } = scope
      if (!admission.thesisDeadline) return { error: 'لا توجد مهلة بحث محددة لهذا التسجيل', status: 409 } as const
      const pending = await tx.thesisExtensionRequest.findFirst({
        where: { admissionId, enrollmentId: enrollment.id, status: 'PENDING' },
      })
      if (pending) return { request: pending, created: false } as const
      const request = await tx.thesisExtensionRequest.create({
        data: { admissionId, enrollmentId: enrollment.id, userId, programId, originalDeadline: admission.thesisDeadline, requestedDays, reason },
      })
      const prog = await tx.program?.findUnique?.({ where: { id: programId }, select: { titleAr: true } }).catch(() => null)
      const programPart = prog?.titleAr ? ` في برنامج «${prog.titleAr}»` : ''
      const compactReason = reason.replace(/\s+/g, ' ').trim()
      const reasonPart = compactReason ? ` — السبب: «${compactReason.length > 100 ? `${compactReason.slice(0, 100)}…` : compactReason}»` : ''
      const event = {
        kind: 'THESIS', title: 'طلب تمديد مهلة بحث التخرج',
        body: `قدّم الطالب ${user.name} التماس تمديد بحث التخرج${programPart} (طلب ${admission.reference}) لمدة ${requestedDays} يومًا${reasonPart}.`,
      }
      await enqueueThesisExtensionNotice(tx, { ...event, key: 'thesis-extension:' + request.id + ':admins', recipientRole: 'ADMINS', link: '/admin?tab=thesis' })
      if (admission.supervisorId) await enqueueThesisExtensionNotice(tx, { ...event, key: 'thesis-extension:' + request.id + ':supervisor', recipientUserId: admission.supervisorId, link: '/supervisor' })
      return { request, created: true } as const
    })
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ ok: true, ...result })
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    console.error('thesis extension request error', error)
    return NextResponse.json({ error: 'تعذر إرسال طلب تمديد البحث' }, { status: 500 })
  }
}
