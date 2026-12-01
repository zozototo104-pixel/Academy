import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { audit, notify } from '@/lib/notify'
import { emailThesisTopicDecision } from '@/lib/mailer'
import { hasDelegatedTitleAuthority, isMandatoryThesisTitle } from '@/lib/thesis-title-authority'
import type { SupervisorActor } from '@/lib/supervisor-scope'

function clean(value: unknown, max = 3000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

// Both administrative and delegated reviews use the same transition rules.
export async function reviewThesisTitleRequest(admin: SupervisorActor, body: any) {
  const requestId = clean(body.requestId, 120)
  const status = clean(body.status, 40)
  const adminNote = clean(body.adminNote, 1500)
  const approvedTitle = clean(body.approvedTitle, 260)
  if (!['APPROVED', 'NEEDS_REVISION', 'REJECTED'].includes(status) ||
      (status !== 'APPROVED' && !adminNote) || (approvedTitle && (status !== 'APPROVED' || !adminNote))) {
    return NextResponse.json({ error: 'قرار العنوان غير صالح؛ يلزم سبب التعديل أو الرفض' }, { status: 400 })
  }
  const candidate = await db.thesisTopicRequest.findUnique({ where: { id: requestId } })
  if (!candidate) return NextResponse.json({ error: 'طلب العنوان غير موجود' }, { status: 404 })
  if (admin.role !== 'ADMIN' && admin.role !== 'SUPERVISOR') return NextResponse.json({ error: 'صلاحيات المراجعة مطلوبة' }, { status: 403 })
  if (admin.role === 'SUPERVISOR' && (!candidate.admissionId || !(await db.admissionApplication.findFirst({ where: { id: candidate.admissionId, supervisorId: admin.id, userId: candidate.userId, programId: candidate.programId }, select: { id: true } })))) return NextResponse.json({ error: 'طلب العنوان خارج نطاق الإشراف' }, { status: 403 })
  const outcome = await db.$transaction(async tx => {
    const admissions = await tx.admissionApplication.findMany({
      where: { userId: candidate.userId, programId: candidate.programId, status: { not: 'REJECTED' } },
      select: { id: true, status: true },
    })
    if (!candidate.admissionId || admissions.length !== 1 || admissions[0].id !== candidate.admissionId || !['SUPERVISOR_ASSIGNED', 'THESIS'].includes(admissions[0].status)) {
      return { error: 'لا يمكن مراجعة عنوان غير مربوط بتسجيل نشط وغير ملتبس' } as const
    }
    const admissionId = candidate.admissionId
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "AdmissionApplication" WHERE "id" = ${admissionId} AND "userId" = ${candidate.userId} FOR UPDATE`
    if (locked.length !== 1) return { error: 'تغيّر التسجيل؛ أعد تحميل الطلب' } as const
    const currentAdmission = await tx.admissionApplication.findUnique({ where: { id: admissionId }, select: { userId: true, programId: true, status: true, supervisorId: true, supervisorAt: true, titleApprovalSupervisorId: true, titleApprovalGrantedAt: true } })
    if (!currentAdmission || currentAdmission.userId !== candidate.userId || currentAdmission.programId !== candidate.programId || !['SUPERVISOR_ASSIGNED', 'THESIS'].includes(currentAdmission.status)) return { error: 'تغيّر نطاق التسجيل؛ أعد تحميل الطلب' } as const
    if (admin.role !== 'ADMIN' && !hasDelegatedTitleAuthority(currentAdmission, admin.id)) return { error: 'لا يوجد تفويض نافذ لاعتماد عنوان هذا التسجيل' } as const
    const enrollment = await tx.enrollment.findUnique({
      where: { userId_programId: { userId: candidate.userId, programId: candidate.programId } },
      select: { status: true },
    })
    if (enrollment?.status !== 'ACTIVE') return { error: 'التسجيل غير نشط' } as const
    const thesis = await tx.thesisSubmission.findFirst({
      where: { userId: candidate.userId, admissionId }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, title: true, fileStorageKey: true },
    })
    const titleChangeable = thesis && ['PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(thesis.status) && !thesis.fileStorageKey
    if (status === 'APPROVED' && thesis && !titleChangeable) {
      return { error: 'لا يمكن اعتماد تغيير العنوان بعد رفع الملف النهائي أو جدولة المناقشة' } as const
    }
    const unresolved = await tx.thesisTopicRequest.findFirst({ where: { userId: candidate.userId, programId: candidate.programId, admissionId: null }, select: { id: true } })
    if (unresolved) return { error: 'يجب ربط طلبات العنوان التاريخية أولًا' } as const
    const latest = await tx.thesisTopicRequest.findFirst({
      where: { userId: candidate.userId, programId: candidate.programId, admissionId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    if (isMandatoryThesisTitle(latest)) return { error: 'العنوان إلزامي بقرار أكاديمي؛ يلزم إجراء إلغاء الإلزام من الإدارة أولًا' } as const
    if (!latest || latest.id !== requestId ||
        (latest.status !== 'PENDING' && !(latest.status === 'APPROVED' && status === 'NEEDS_REVISION'))) {
      return { error: 'لا يمكن تعديل طلب قديم أو محسوم؛ أعد تحميل الطلبات' } as const
    }
    if (latest.status === 'APPROVED' && thesis && !['PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(thesis.status)) {
      return { error: 'العنوان معتمد ضمن الخطة؛ افتح مراجعة الخطة أو انتظر طلب تغيير رسميًا' } as const
    }
    const now = new Date()
    const correction = status === 'APPROVED' && approvedTitle && approvedTitle !== latest.proposedTitle
    // Keep the student's original title in its original row. An admin
    // correction creates a new approved request with a documented reason.
    const updated = await tx.thesisTopicRequest.updateMany({
      where: { id: latest.id, admissionId, status: latest.status },
      data: { status: correction ? 'NEEDS_REVISION' : status, adminNote: adminNote || null, reviewedById: admin.id, reviewedAt: now },
    })
    if (updated.count !== 1) return { error: 'حُسم الطلب بالتزامن؛ أعد التحميل' } as const
    const reqItem = correction
      ? await tx.thesisTopicRequest.create({
          data: { userId: latest.userId, programId: latest.programId, admissionId, proposedTitle: approvedTitle, rationale: latest.rationale,
            status: 'APPROVED', adminNote, reviewedById: admin.id, reviewedAt: now },
          include: { user: { select: { name: true, email: true } } },
        })
      : await tx.thesisTopicRequest.findUniqueOrThrow({
          where: { id: latest.id }, include: { user: { select: { name: true, email: true } } },
        })
    if (status === 'APPROVED' && thesis && thesis.title !== reqItem.proposedTitle) {
      // Approval changes the authoritative title only after the request
      // decision. Reopen the plan so its methodology is approved again.
      const note = 'اعتماد تغيير عنوان البحث من «' + thesis.title + '» إلى «' + reqItem.proposedTitle + '». يجب إعادة تقديم الخطة.' + (adminNote ? ' ' + adminNote : '')
      const changed = await tx.thesisSubmission.updateMany({
        where: { id: thesis.id, userId: candidate.userId, admissionId, status: thesis.status, title: thesis.title, fileStorageKey: null },
        data: { title: reqItem.proposedTitle, status: 'PLAN_NEEDS_REVISION', reviewNote: note, reviewedAt: now },
      })
      if (changed.count !== 1) throw new Error('THESIS_TITLE_SCOPE_CONFLICT')
      await tx.thesisReviewNote.create({ data: {
        thesisId: thesis.id, stage: 'PLAN', action: 'APPROVE_TITLE_CHANGE', note,
        authorId: admin.id, authorName: admin.name || 'الإدارة', visibleToStudent: true,
      } })
    }
    return { request: reqItem, oldTitle: latest.proposedTitle } as const
  })
  if ('error' in outcome) return NextResponse.json({ error: outcome.error }, { status: 409 })
  const reqItem = outcome.request
  await audit({ id: admin.id, name: admin.name }, 'REVIEW_THESIS_TOPIC', 'ThesisTopicRequest', reqItem.id,
    `${status}: ${outcome.oldTitle} → ${reqItem.proposedTitle}. ${adminNote}`)
  await notify(reqItem.userId, 'THESIS', 'قرار عنوان بحث التخرج', `${reqItem.proposedTitle} — ${status === 'APPROVED' ? 'معتمد' : status === 'REJECTED' ? 'مرفوض' : 'يحتاج تعديلًا'}${adminNote ? ': ' + adminNote : ''}`, '/dashboard')
  if (reqItem.user?.email) {
    await emailThesisTopicDecision(reqItem.user.email, reqItem.user.name || 'الطالب',
      reqItem.proposedTitle, reqItem.status, reqItem.adminNote || undefined).catch(error => console.warn('Thesis topic decision email failed', error))
  }
  return NextResponse.json({ ok: true, request: reqItem })
}
