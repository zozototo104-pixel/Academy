import { researchEnrollmentLinkConflict } from './thesis-enrollment-link'
import type { Prisma } from '@prisma/client'
import { thesisGate } from '@/lib/progression'
import { enqueueOutbox } from '@/lib/outbox'
import { isMandatoryThesisTitle } from '@/lib/thesis-title-authority'
import type { SupervisorActor } from '@/lib/supervisor-scope'

type Scope = { admissionId: string; userId: string; programId: string }
type Program = { category: string; semestersCount: number | null }
type Input = {
  action: 'ASSIGN_MANDATORY' | 'REVOKE_MANDATORY'
  title: string
  rationale: string
  policyReference: string
  policyConfirmed: boolean
  requestId: string
}

// Caller holds the same admission lock as student proposals, plan submission
// and title review. Releasing the obligation does not erase the approval.
export async function decideMandatoryThesisTitle(tx: Prisma.TransactionClient, actor: SupervisorActor, scope: Scope, program: Program, input: Input) {
  if (actor.role !== 'ADMIN') return { error: 'قرار الإلزام من صلاحيات الإدارة فقط', status: 403 } as const
  if (input.rationale.length < 10 || input.rationale.length > 1500) return { error: 'سبب القرار مطلوب', status: 400 } as const
  if (input.action === 'ASSIGN_MANDATORY' && (!input.policyConfirmed || input.policyReference.length < 3 || input.policyReference.length > 240 ||
      input.title.length < 5 || input.title.length > 260)) {
    return { error: 'يلزم عنوان محدد ومرجع قرار أكاديمي معتمد وتأكيد صريح وسبب للإلزام', status: 400 } as const
  }
  const [latest, thesis, activeMandatory] = await Promise.all([
    tx.thesisTopicRequest.findFirst({ where: scope, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
    tx.thesisSubmission.findFirst({ where: { admissionId: scope.admissionId, userId: scope.userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, status: true } }),
    tx.thesisTopicRequest.findFirst({ where: { ...scope, mandatoryPolicyRef: { not: null }, mandatoryRevokedAt: null } }),
  ])
  const now = new Date()
  if (input.action === 'REVOKE_MANDATORY') {
    if (!activeMandatory || activeMandatory.id !== input.requestId || latest?.id !== activeMandatory.id ||
        !isMandatoryThesisTitle(activeMandatory) || ['SCHEDULED', 'RESULT_APPROVED'].includes(thesis?.status || '')) {
      return { error: 'لا يمكن إلغاء إلزام غير نافذ أو لبحث مجدول أو محسوم', status: 409 } as const
    }
    const changed = await tx.thesisTopicRequest.updateMany({
      where: { ...scope, id: activeMandatory.id, mandatoryRevokedAt: null, mandatoryPolicyRef: { not: null } },
      data: { mandatoryRevokedAt: now, mandatoryRevokedById: actor.id, mandatoryRevocationReason: input.rationale },
    })
    if (changed.count !== 1) return { error: 'تغيّر القرار؛ أعد تحميل التسجيل', status: 409 } as const
    await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name || actor.role,
      action: 'REVOKE_MANDATORY_THESIS_TITLE', entity: 'ThesisTopicRequest', entityId: activeMandatory.id,
      details: 'إلغاء الإلزام دون تعديل الاعتماد الأصلي: ' + input.rationale,
    } })
    if (!(await enqueueOutbox(tx, { key: 'thesis-mandatory-title:' + activeMandatory.id + ':revoked', kind: 'THESIS',
      recipientUserId: scope.userId, title: 'إلغاء إلزام عنوان بحث التخرج',
      body: 'أُلغي إلزام عنوان «' + activeMandatory.proposedTitle + '». يبقى الاعتماد الأصلي محفوظًا ويخضع أي تغيير لاحق للمراجعة. السبب: ' + input.rationale, link: '/dashboard',
    }))) throw new Error('MANDATORY_TITLE_NOTICE_NOT_SAVED')
    return { ok: true } as const
  }

  // The administrative power is intentionally limited to the initial choice.
  // Existing approvals/plans/files and unresolved legacy records are not
  // replaced or relabelled by a mandatory assignment.
  if (activeMandatory || thesis || ['APPROVED', 'PENDING'].includes(latest?.status || '') ||
      await tx.thesisTopicRequest.findFirst({ where: { userId: scope.userId, programId: scope.programId, admissionId: null }, select: { id: true } }) ||
      await tx.thesisSubmission.findFirst({ where: { userId: scope.userId, admissionId: null }, select: { id: true } })) {
    return { error: 'لا يجوز فرض عنوان فوق طلب قائم أو بحث سابق؛ استخدم مسار المراجعة وتغيير العنوان', status: 409 } as const
  }
  const enrollment = await tx.enrollment.findUnique({ where: { userId_programId: { userId: scope.userId, programId: scope.programId } }, select: { id: true, status: true, certificateNo: true, admissionId: true } })
  if (enrollment?.status !== 'ACTIVE' || researchEnrollmentLinkConflict(enrollment, scope.admissionId) || enrollment.certificateNo) return { error: 'التسجيل غير نشط', status: 409 } as const
  const gate = await thesisGate(tx, { id: enrollment.id, userId: scope.userId, programId: scope.programId }, program, { forSubmission: true })
  if (!gate.open || !gate.required) {
    return { error: 'الإلزام متاح فقط لمسار بحث مطلوب أكاديميًا ومفتوح؛ لا يغير متطلبات التخرج', status: 409 } as const
  }
  const request = await tx.thesisTopicRequest.create({ data: {
    ...scope, proposedTitle: input.title, rationale: input.rationale, status: 'APPROVED',
    adminNote: 'تعيين إلزامي بقرار أكاديمي مرجعه: ' + input.policyReference,
    mandatoryPolicyRef: input.policyReference, reviewedById: actor.id, reviewedAt: now,
  } })
  await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name || actor.role,
    action: 'ASSIGN_MANDATORY_THESIS_TITLE', entity: 'ThesisTopicRequest', entityId: request.id,
    details: 'مرجع القرار: ' + input.policyReference + ' — ' + input.title + ' — ' + input.rationale,
  } })
  if (!(await enqueueOutbox(tx, { key: 'thesis-mandatory-title:' + request.id + ':assigned', kind: 'THESIS',
    recipientUserId: scope.userId, title: 'قرار أكاديمي بتعيين عنوان بحث',
    body: 'العنوان الإلزامي: «' + input.title + '». مرجع القرار: ' + input.policyReference + '. السبب: ' + input.rationale, link: '/dashboard',
  }))) throw new Error('MANDATORY_TITLE_NOTICE_NOT_SAVED')
  const admission = await tx.admissionApplication.findUnique({ where: { id: scope.admissionId }, select: { supervisorId: true } })
  if (admission?.supervisorId && !(await enqueueOutbox(tx, { key: 'thesis-mandatory-title:' + request.id + ':supervisor', kind: 'THESIS',
    recipientUserId: admission.supervisorId, title: 'تعيين عنوان بحث بقرار أكاديمي', body: 'صدر قرار عنوان لأحد التسجيلات. راجع صلاحيات الإشراف والقرار داخل المنصة.', link: '/supervisor',
  }))) throw new Error('MANDATORY_TITLE_NOTICE_NOT_SAVED')
  return { ok: true, request } as const
}
