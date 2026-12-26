import { researchEnrollmentLinkConflict } from './thesis-enrollment-link'
import type { Prisma } from '@prisma/client'
import { canReviewResearch, canDecideResearchPlan } from '@/lib/thesis-review-access'
import { captureLegacyPlan, matchesPlanVersion } from '@/lib/thesis-plan-history'
import { enqueueOutbox } from '@/lib/outbox'
import { stripPostgresForbiddenChars } from '@/lib/postgres-text'
import { getServiceFlow } from '@/lib/service-flows'

export type ResearchActor = { id: string; name: string; role: string }
export class ResearchError extends Error { constructor(message: string, public status: number) { super(message) } }
export const cleanResearchText = (value: unknown) => typeof value === 'string' ? stripPostgresForbiddenChars(value).trim() : ''
export const reviewStages = ['PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION', 'SUBMITTED', 'FINAL_NEEDS_REVISION']
export function researchStage(status: string) {
  return ['PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(status) ? 'PLAN' :
    ['SUBMITTED', 'FINAL_NEEDS_REVISION'].includes(status) ? 'FINAL' : status === 'SCHEDULED' ? 'DEFENSE' : 'RESULT'
}
export async function lockedResearch(tx: Prisma.TransactionClient, id: string) {
  const anchor = await tx.thesisSubmission.findUnique({ where: { id }, select: { userId: true, admissionId: true } })
  if (!anchor) throw new ResearchError('البحث غير موجود', 404)
  if (anchor.admissionId) {
    const admissions = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "AdmissionApplication" WHERE id = ${anchor.admissionId} AND "userId" = ${anchor.userId} FOR UPDATE`
    if (admissions.length !== 1) throw new ResearchError('تغيّر التسجيل', 409)
  }
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "ThesisSubmission" WHERE id = ${id} FOR UPDATE`
  if (rows.length !== 1) throw new ResearchError('تغيّر البحث', 409)
  const current = await tx.thesisSubmission.findUnique({ where: { id }, include: {
    admission: { select: { id: true, userId: true, programId: true, status: true, supervisorId: true, supervisionMode: true, supervisorAt: true } },
    user: { select: { id: true, name: true, email: true } },
  } })
  if (!current || current.admissionId !== anchor.admissionId || current.userId !== anchor.userId) throw new ResearchError('تغيّر نطاق البحث', 409)
  return current
}
type ResearchRegistration = { userId: string; admission: { id: string; programId: string | null; userId: string | null; status: string } | null }
export async function activeResearchProblem(tx: Prisma.TransactionClient, current: ResearchRegistration): Promise<string | null> {
  const admission = current.admission
  if (!admission?.programId || admission.userId !== current.userId || !['SUPERVISOR_ASSIGNED','THESIS'].includes(admission.status)) return 'يلزم تسجيل دراسي نشط ومحدد'
  const program = await tx.program.findUnique({ where: { id: admission.programId }, select: { slug: true, category: true } })
  if (!program || program.category === 'SERVICE' || getServiceFlow(program.slug)?.isStudyProgram === false) return 'هذا التسجيل ليس برنامجاً دراسياً'
  const count = await tx.admissionApplication.count({ where: { userId: current.userId, programId: admission.programId, status: { not: 'REJECTED' } } })
  const enrollment = await tx.enrollment.findUnique({ where: { userId_programId: { userId: current.userId, programId: admission.programId } }, select: { status: true, certificateNo: true, admissionId: true } })
  if (count !== 1 || enrollment?.status !== 'ACTIVE' || researchEnrollmentLinkConflict(enrollment, admission.id) || enrollment.certificateNo) return 'التسجيل غير نشط أو ملتبس'
  return null
}
export async function requireActiveResearch(tx: Prisma.TransactionClient, current: ResearchRegistration) {
  if (current.admission?.programId) await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE "userId" = ${current.userId} AND "programId" = ${current.admission.programId} FOR UPDATE`
  const problem = await activeResearchProblem(tx, current)
  if (problem) throw new ResearchError(problem, 409)
}
// Bind administration decisions to both research and assignment state.
export function researchScopeRevision(row: { updatedAt: Date; admissionId: string | null; admission: {
  supervisorId: string | null; supervisionMode: string | null; supervisorAt: Date | null; status: string
} | null }) {
  return JSON.stringify([row.updatedAt.toISOString(), row.admissionId, row.admission?.supervisorId ?? null,
    row.admission?.supervisionMode ?? null, row.admission?.supervisorAt?.toISOString() ?? null, row.admission?.status ?? null])
}
export async function decideResearchPlan(tx: Prisma.TransactionClient, actor: ResearchActor,
  current: Awaited<ReturnType<typeof lockedResearch>>, action: string, version: unknown, suppliedNote: string) {
  if (!canDecideResearchPlan(current, actor)) throw new ResearchError('لا يوجد تفويض نافذ لمراجعة خطة هذا البحث', 403)
  if (actor.role !== 'ADMIN') await requireActiveResearch(tx, current)
  // Preserve administration's historical workflow, but never write a decision
  // against an explicitly contradictory official enrollment link.
  if (actor.role === 'ADMIN' && current.admission?.programId && current.admissionId) {
    await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE "userId" = ${current.userId} AND "programId" = ${current.admission.programId} FOR UPDATE`
    const enrollment = await tx.enrollment.findUnique({ where: { userId_programId: { userId: current.userId, programId: current.admission.programId } }, select: { admissionId: true } })
    if (researchEnrollmentLinkConflict(enrollment, current.admissionId)) throw new ResearchError('رابط التسجيل الرسمي لا يطابق البحث', 409)
  }
  const approving = action === 'APPROVE_PLAN'
  const allowed = approving ? ['PLAN_SUBMITTED'] : ['PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION']
  if (!allowed.includes(current.status)) throw new ResearchError('حالة البحث لا تسمح بمراجعة الخطة', 400)
  if (!matchesPlanVersion(current.planVersion, version)) throw new ResearchError('تغيّرت مراجعة الخطة؛ حدّث الصفحة', 409)
  if (!approving && current.planVersion > 0 && !suppliedNote) throw new ResearchError('اكتب سبب طلب تعديل الخطة', 400)
  if (!approving && current.status === 'PLAN_NEEDS_REVISION' && (current.reviewNote || '') === suppliedNote) return current
  const note = suppliedNote || (approving ? 'تم اعتماد خطة البحث' : 'خطة البحث تحتاج تعديلًا')
  await captureLegacyPlan(tx, current)
  const updated = await tx.thesisSubmission.update({ where: { id: current.id },
    data: { status: approving ? 'PLAN_APPROVED' : 'PLAN_NEEDS_REVISION', reviewNote: suppliedNote || null, reviewedAt: new Date() } })
  const decision = await tx.thesisReviewNote.create({ data: {
    thesisId: current.id, stage: 'PLAN', planVersion: current.planVersion, action, note,
    authorId: actor.id, authorName: actor.name || actor.role, visibleToStudent: true,
  } })
  if (!(await enqueueOutbox(tx, { key: 'thesis-plan-decision:' + current.id + ':' + decision.id, kind: 'THESIS', recipientUserId: current.userId,
    title: approving ? 'تم اعتماد خطة بحث التخرج' : 'خطة البحث تحتاج تعديلًا',
    body: 'راجع قرار الخطة وملاحظات المراجعة في تسجيلك الدراسي داخل لوحة الطالب.', link: '/dashboard' }))) throw new Error('THESIS_PLAN_NOTICE_NOT_SAVED')
  await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name || actor.role,
    action: approving ? 'APPROVE_THESIS_PLAN' : 'REQUEST_THESIS_PLAN_REVISION', entity: 'ThesisSubmission', entityId: current.id,
    details: 'Plan version ' + current.planVersion + ': ' + note } })
  return updated
}
export function requireResearchStaff(current: Awaited<ReturnType<typeof lockedResearch>>, actor: ResearchActor) {
  if (!canReviewResearch(current, actor)) throw new ResearchError('البحث خارج نطاق صلاحياتك', 404)
}
