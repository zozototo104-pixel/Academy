import { NextRequest, NextResponse } from 'next/server'
import { requireSupervisor } from '@/lib/supervisor-scope'
import { db } from '@/lib/db'
import { enqueueOutbox } from '@/lib/outbox'
import { canReviewResearch, reviewerSelect, reviewAdmissionSelect } from '@/lib/thesis-review-access'

export async function POST(req: NextRequest) {
  try {
    const actor = await requireSupervisor()
    const { id, action, fileVersion, note } = await req.json()
    const revision = action === 'REQUEST_FINAL_REVISION'
    const message = typeof note === 'string' ? note.trim().slice(0, 2000) : ''
    if (typeof id !== 'string' || !Number.isInteger(fileVersion) || (!revision && action !== 'READY') || (revision && !message)) {
      return NextResponse.json({ error: 'تحقق من النسخة والقرار وملاحظات التعديل' }, { status: 400 })
    }
    const saved = await db.$transaction(async tx => {
      const thesis = await tx.thesisSubmission.findUnique({ where: { id }, select: { userId: true, title: true, admissionId: true } })
      if (!thesis?.admissionId) return false
      const authorized = await tx.$queryRaw<Array<{ supervisorId: string | null }>>`SELECT "supervisorId" FROM "AdmissionApplication" WHERE "id" = ${thesis.admissionId} AND "userId" = ${thesis.userId} FOR UPDATE`
      if (!authorized.length) return false
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "ThesisSubmission" WHERE id = ${id} FOR UPDATE`
      if (locked.length !== 1) return false
      const current = await tx.thesisSubmission.findUnique({ where: { id }, select: { userId: true, admissionId: true, ...reviewerSelect, admission: { select: reviewAdmissionSelect } } })
      if (!current || current.admissionId !== thesis.admissionId || current.userId !== thesis.userId || !canReviewResearch(current, actor)) return false
      const updated = await tx.thesisSubmission.updateMany({
        where: { id, admissionId: thesis.admissionId, userId: thesis.userId, status: 'SUBMITTED', fileVersion, fileStorageKey: { not: null },
          ...(!revision ? { extractionStatus: 'READY', OR: [{ supervisorReadyVersion: null }, { supervisorReadyVersion: { not: fileVersion } }] } : {}) },
        data: revision ? { status: 'FINAL_NEEDS_REVISION', reviewNote: message, revisionRequestedVersion: fileVersion, supervisorReadyVersion: null }
          : { supervisorReadyVersion: fileVersion },
      })
      if (!updated.count) return false
      const decision = revision ? 'طلب المشرف تعديل النسخة' : 'اعتُمدت جاهزية النسخة للمناقشة'
      const body = `${decision} ${fileVersion} من بحث «${thesis.title}». ${message}`
      await tx.thesisReviewNote.create({ data: { thesisId: id, stage: 'FINAL', action, note: body,
        authorId: actor.id, authorName: actor.name } })
      const event = { kind: 'THESIS', title: decision, body:'صدر قرار مراجعة نسخة بحث. راجع التسجيل والصلاحيات النافذة داخل المنصة.', key: `thesis-review:${id}:${fileVersion}:${action}` }
      if(!(await enqueueOutbox(tx, { ...event, recipientUserId: thesis.userId, link: '/dashboard' }))) throw Error('THESIS_REVIEW_NOTICE_NOT_SAVED')
      if(!(await enqueueOutbox(tx, { ...event, key: event.key + ':admins', recipientRole: 'ADMINS', link: '/admin' }))) throw Error('THESIS_REVIEW_NOTICE_NOT_SAVED')
      return true
    })
    return saved ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'النسخة أو التعيين أو حالة البحث تغيّرت' }, { status: 409 })
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحية الإشراف مطلوبة' }, { status: 403 })
    return NextResponse.json({ error: 'تعذر حفظ قرار المشرف' }, { status: 500 })
  }
}
