import { applyPolicyAmendment, hasLearningPlanPolicyUse, proposePolicySchema, decidePolicySchema, PolicyAmendmentError } from '@/lib/learning-plan-policy-amendment'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { usesProgressiveTeachingReadiness } from '@/lib/learning-launch-policy'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { getServiceFlow } from '@/lib/service-flows'
import { notifyLearningStaff } from '@/lib/learning-notices'
import { clearPublicProgramsCache } from '@/lib/programs-public-cache'
import { canReadLearningPlan, canActOnLearningPlan, learningPlanReviewErrors, learningPlanSettingsErrors, type PlanAdministrativeDecision } from '@/lib/learning-plan-policy'
import { ADMISSION_SUPERVISOR_PLAN_DERIVED, latestSupervisorProvenance } from '@/lib/admission-supervisor-linking'

const id = z.string().trim().min(1).max(100)
const settings = z.object({
  supervisorId: id,
  teachingMode: z.enum(['SELF_STUDY', 'HUMAN_LED', 'HYBRID']),
  contentPolicy: z.enum(['PRELOADED', 'PROGRESSIVE', 'LECTURER_MATERIALS', 'MIXED']),
  startPolicy: z.enum(['IMMEDIATE', 'DATE', 'MINIMUM', 'MANUAL']),
  minimumStudents: z.number().int().min(1).max(10000).nullable(),
  maximumStudents: z.number().int().min(1).max(10000).nullable(),
  plannedStartAt: z.string().datetime({ offset: true }).transform(value => new Date(value)).nullable(),
}).strict()
const outline = z.object({
  outline: z.string().trim().max(20000),
  assessmentPlan: z.string().trim().max(10000),
}).strict()
const createSchema = z.object({ programId: id, settings }).strict()
const version = { programId: id, revision: z.number().int().positive() }
const patchSchema = z.discriminatedUnion('action', [
  proposePolicySchema, decidePolicySchema,
  z.object({ ...version, action: z.literal('deferred'), enabled: z.boolean() }).strict(),
  z.object({ ...version, action: z.literal('settings'), settings }).strict(),
  z.object({ ...version, action: z.literal('outline'), outline }).strict(),
  z.object({ ...version, action: z.literal('submit') }).strict(),
  z.object({ ...version, action: z.literal('approve') }).strict(),
  z.object({ ...version, action: z.literal('reopen') }).strict(),
  z.object({ ...version, action: z.literal('return'), reason: z.string().trim().min(1).max(500) }).strict(),
  z.object({ ...version, action: z.literal('reject'), reason: z.string().trim().min(1).max(500) }).strict(),
])

const RETURNED = 'LEARNING_PLAN_RETURNED'
const REJECTED = 'LEARNING_PLAN_REJECTED'
const decisionDetails = z.object({
  reason: z.string().trim().min(1).max(500),
  previousStatus: z.literal('SUBMITTED'),
  nextStatus: z.literal('DRAFT'),
  previousRevision: z.number().int().positive(),
  nextRevision: z.number().int().positive(),
})
async function latestPlanDecisions(programIds: string[]) {
  const byProgram = new Map<string, PlanAdministrativeDecision>()
  if (!programIds.length) return byProgram
  const decisions = await db.auditLog.findMany({
    where: { entity: 'ProgramLearningPlan', entityId: { in: programIds }, action: { in: [RETURNED, REJECTED] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], distinct: ['entityId'],
    select: { entityId: true, action: true, actorName: true, createdAt: true, details: true },
  })
  for (const row of decisions) {
    if (!row.entityId || !row.details) continue
    try {
      const parsed = decisionDetails.safeParse(JSON.parse(row.details))
      if (!parsed.success) continue
      const { reason, previousRevision, nextRevision } = parsed.data
      byProgram.set(row.entityId, { action: row.action === RETURNED ? 'return' : 'reject',
        reason, previousRevision, nextRevision, decidedAt: row.createdAt.toISOString(), actorName: row.actorName })
    } catch { /* audit text from an older format is not a verified decision */ }
  }
  return byProgram
}

function failure(error: string, status: number, issues?: unknown) {
  return NextResponse.json({ error, ...(issues ? { issues } : {}) }, { status })
}

function handleError(error: unknown) {
  if (error instanceof PolicyAmendmentError) return failure(error.message,error.status)
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return failure('غير مصرح', 401)
  if (error && typeof error === 'object' && 'code' in error && ['P2002','P2034'].includes(String(error.code))) return failure('توجد خطة لهذا البرنامج', 409)
  console.error('learning-plan request failed', error)
  return failure('تعذر تنفيذ العملية', 500)
}

async function activeSupervisor(supervisorId: string) {
  const user = await db.user.findUnique({ where: { id: supervisorId }, select: { role: true, status: true } })
  return user?.role === 'SUPERVISOR' && user.status === 'ACTIVE'
}

// This endpoint serves planning metadata only. It does not publish a program,
// create enrollments, start a cohort, generate AI content or change grades.
export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPERVISOR') return failure('غير مصرح', 403)
    const programId = req.nextUrl.searchParams.get('programId')
    const plans = await db.programLearningPlan.findMany({
      where: { ...(programId ? { programId } : {}), ...(actor.role === 'SUPERVISOR' ? { supervisorId: actor.id } : {}) },
      include: { _count: { select: { cohorts: true, waitingRegistrations: true, materials: true } }, policyAmendments: {orderBy: [{createdAt:'desc'},{id:'desc'}],take:5}, program: { select: { titleAr: true, slug: true, active: true, registrationStatus: true, academicApproved: true, academicReadinessStatus: true, _count: { select: { admissions: true, enrollments: true } } } }, supervisor: { select: { id: true, name: true } } },
      orderBy: { updatedAt: 'desc' },
    })
    const decisions = await latestPlanDecisions(plans.map(plan => plan.programId))
    const visiblePlans = plans.map(({ _count: policyUse, ...plan }) => ({
      ...plan,
      policyApprovalBlockedByUse: hasLearningPlanPolicyUse(plan, plan.program?._count, policyUse),
      lastAdministrativeDecision: decisions.get(plan.programId) ?? null,
    }))
    if (actor.role !== 'ADMIN' || req.nextUrl.searchParams.get('options') !== '1') return NextResponse.json({ plans: visiblePlans })
    const [programs, supervisors] = await Promise.all([
      db.program.findMany({ where: { category: { not: 'SERVICE' }, learningPlan: null }, select: { id: true, titleAr: true, slug: true, active: true }, orderBy: { titleAr: 'asc' } }),
      db.user.findMany({ where: { role: 'SUPERVISOR', status: 'ACTIVE' }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ])
    return NextResponse.json({ plans: visiblePlans, programs: programs.filter(p => getServiceFlow(p.slug)?.isStudyProgram !== false), supervisors })
  } catch (error) { return handleError(error) }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'ADMIN') return failure('إنشاء الخطة من صلاحيات الإدارة', 403)
    const parsed = createSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return failure('بيانات غير صالحة', 400, parsed.error.issues)
    const { programId, settings: input } = parsed.data
    const program = await db.program.findUnique({ where: { id: programId }, select: { category: true, slug: true, titleAr: true } })
    if (!program) return failure('البرنامج غير موجود', 404)
    if (program.category === 'SERVICE' || getServiceFlow(program.slug)?.isStudyProgram === false) return failure('الخطة خاصة بالبرامج الدراسية', 400)
    const errors = learningPlanSettingsErrors(input)
    if (errors.length) return failure('راجع إعدادات بدء الدراسة', 400, errors)
    if (!(await activeSupervisor(input.supervisorId))) return failure('المشرف غير نشط أو غير مخول', 400)
    const plan = await db.$transaction(async tx => {
      const row = await tx.programLearningPlan.create({ data: { programId, ...input } })
      await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'LEARNING_PLAN_CREATED', entity: 'ProgramLearningPlan', entityId: programId, details: JSON.stringify({ supervisorId: row.supervisorId, revision: row.revision }) } })
      await notifyLearningStaff(tx, row.supervisorId, 'خطة تدريسية جديدة', 'أُنشئت خطة تنظيمية لبرنامج «' + program.titleAr + '». راجع الخطط والدفعات الدراسية.')
      return row
    })
    return NextResponse.json({ plan }, { status: 201 })
  } catch (error) { return handleError(error) }
}

export async function PATCH(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPERVISOR') return failure('غير مصرح', 403)
    const parsed = patchSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return failure('بيانات غير صالحة', 400, parsed.error.issues)
    const input = parsed.data
    if (input.action==='proposePolicy'||input.action==='decidePolicy') return NextResponse.json({proposal:await applyPolicyAmendment(actor,input)})
    const plan = await db.programLearningPlan.findUnique({ where: { programId: input.programId } })
    if (!plan || !canReadLearningPlan(actor, plan)) return failure('الخطة غير موجودة', 404)
    if (plan.revision !== input.revision) return failure('تغيرت الخطة؛ أعد تحميلها', 409)
    if (input.action === 'deferred') {
      if (actor.role !== 'ADMIN') return failure('تفعيل التسجيل المؤجل من صلاحية الإدارة', 403)
      const result = await db.$transaction(async tx => {
        const fresh = await tx.programLearningPlan.findUnique({where:{programId:plan.programId},include:{program:{select:{active:true}},supervisor:{select:{status:true,role:true}}}})
        if (!fresh || fresh.revision !== input.revision) return 'STALE'
        if (fresh.deferredEnrollmentEnabled === input.enabled) return 'OK'
        if (input.enabled && (fresh.status !== 'APPROVED' || fresh.startPolicy === 'IMMEDIATE' || !fresh.program.active || fresh.supervisor.role !== 'SUPERVISOR' || fresh.supervisor.status !== 'ACTIVE')) return 'PLAN'
        if (!input.enabled && (await tx.learningWaitingRegistration.count({where:{programId:plan.programId,activatedAt:null}}) || await tx.admissionApplication.count({where:{programId:plan.programId,status:{in:['UPLOADING_DOCUMENTS','AWAITING_FEE','UNDER_REVIEW','DOCUMENTS_NEED_REPLACEMENT','AWAITING_TUITION','PENDING']}}}))) return 'WAITING'
        // Turning off an unused opt-in restores the ordinary book path. Once
        // a cohort has started or a release is scheduled, preserve its audience.
        const keepScopedMaterials = fresh.progressiveMaterialsEnabled && !input.enabled && Boolean(
          await tx.learningCohort.findFirst({ where: { programId: fresh.programId, activatedAt: { not: null } }, select: { id: true } }) ||
          await tx.learningMaterialMilestone.findFirst({ where: { programId: fresh.programId, releasedAt: { not: null } }, select: { id: true } }),
        )
        const progressiveMaterialsEnabled = input.enabled
          ? fresh.progressiveMaterialsEnabled || usesProgressiveTeachingReadiness({ ...fresh, deferredEnrollmentEnabled: true })
          : keepScopedMaterials
        const changed = await tx.programLearningPlan.updateMany({where:{programId:plan.programId,revision:input.revision},data:{deferredEnrollmentEnabled:input.enabled,progressiveMaterialsEnabled,revision:{increment:1}}})
        if (changed.count!==1) return 'STALE'
        await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,action:'LEARNING_DEFERRED_ENROLLMENT_CHANGED',entity:'ProgramLearningPlan',entityId:plan.programId,details:JSON.stringify({enabled:input.enabled,revision:input.revision})}})
        return 'OK'
      },{isolationLevel:'Serializable'})
      if(result==='PLAN')return failure('اعتمد خطة نشطة ببدء غير فوري قبل تفعيل الانتظار',409)
      if(result==='WAITING')return failure('يوجد طلاب في الانتظار؛ لا يمكن تعطيل الخيار قبل معالجة تسجيلاتهم',409)
      if(result!=='OK')return failure('تغيرت الخطة؛ أعد تحميلها',409)
      clearPublicProgramsCache()
      return NextResponse.json({ok:true})
    }
    if (!canActOnLearningPlan(actor, plan, input.action)) return failure('الإجراء غير مسموح لهذا الدور أو لهذه الحالة', 403)
    let data:
      | { supervisorId: string; teachingMode: typeof plan.teachingMode; contentPolicy: typeof plan.contentPolicy; startPolicy: typeof plan.startPolicy; minimumStudents: number | null; maximumStudents: number | null; plannedStartAt: Date | null }
      | { outline: string; assessmentPlan: string }
      | { status: typeof plan.status; approvedAt: Date | null }
    if (input.action === 'settings') {
      if(plan.deferredEnrollmentEnabled && input.settings.startPolicy==='IMMEDIATE')return failure('عطّل التسجيل المؤجل أولًا قبل اختيار البدء الفوري',409)
      const errors = learningPlanSettingsErrors(input.settings)
      if (errors.length) return failure('راجع إعدادات بدء الدراسة', 400, errors)
      if (!(await activeSupervisor(input.settings.supervisorId))) return failure('المشرف غير نشط أو غير مخول', 400)
      data = input.settings
    } else if (input.action === 'outline') {
      data = input.outline
    } else if (input.action === 'submit' || input.action === 'approve') {
      const errors = learningPlanReviewErrors(plan, await activeSupervisor(plan.supervisorId))
      if (errors.length) return failure('الخطة غير مكتملة', 400, errors)
      data = { status: input.action === 'approve' ? 'APPROVED' : 'SUBMITTED', approvedAt: input.action === 'approve' ? new Date() : null }
    } else {
      data = { status: 'DRAFT', approvedAt: null }
    }
    const updated = await db.$transaction(async tx => {
      // Revision and assigned supervisor are checked again in the atomic write;
      // a stale supervisor or concurrent administrator cannot overwrite a new plan.
      const result = await tx.programLearningPlan.updateMany({
        where: { programId: plan.programId, revision: input.revision, status: plan.status, supervisorId: plan.supervisorId },
        data: { ...data, ...(input.action==='approve' && usesProgressiveTeachingReadiness(plan) ? {progressiveMaterialsEnabled:true} : {}), revision: { increment: 1 } },
      })
      if (result.count !== 1) return null
      const decisionAction = input.action === 'return' ? RETURNED : input.action === 'reject' ? REJECTED : null
      await tx.auditLog.create({ data: {
        actorId: actor.id, actorName: actor.name, action: decisionAction ?? 'LEARNING_PLAN_UPDATED',
        entity: 'ProgramLearningPlan', entityId: plan.programId,
        details: JSON.stringify({ action: input.action, previousRevision: plan.revision, nextRevision: plan.revision + 1,
          previousStatus: plan.status, nextStatus: 'status' in data ? data.status : plan.status,
          ...('reason' in input ? { reason: input.reason } : {}) }),
      } })
      const updated = await tx.programLearningPlan.findUniqueOrThrow({ where: { programId: plan.programId }, include: { program: { select: { titleAr: true } } } })
      // P3 — تغيير مشرف الخطة: الطلبات التي اشتُق مشرفها من الخطة
      // (العلامة ADMISSION_SUPERVISOR_PLAN_DERIVED) تنتقل للمشرف الجديد؛
      // التعيين الإداري الصريح لا يُمسّ أبدًا، والصفوف بلا علامة تبقى
      // لقائمة الفجوات ولا تُنقَل تلقائيًا.
      if (input.action === 'settings' && plan.supervisorId !== updated.supervisorId) {
        const now = new Date()
        const derived = await tx.admissionApplication.findMany({ where: { programId: plan.programId, supervisorId: plan.supervisorId }, select: { id: true } })
        for (const adm of derived) {
          if ((await latestSupervisorProvenance(tx as any, adm.id)) !== 'PLAN_DERIVED') continue
          await tx.admissionApplication.update({ where: { id: adm.id }, data: { supervisorId: updated.supervisorId, supervisorAt: now } })
          await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: ADMISSION_SUPERVISOR_PLAN_DERIVED, entity: 'AdmissionApplication', entityId: adm.id, details: JSON.stringify({ planSupervisorId: updated.supervisorId, previousId: plan.supervisorId, programId: plan.programId, source: 'PLAN_SETTINGS' }) } })
        }
      }
      if (input.action !== 'outline') {
        const title = input.action === 'return' ? 'أعيد إصدار الخطة للتعديل' : input.action === 'reject' ? 'رُفض الإصدار المقدّم من الخطة' :
          input.action === 'submit' ? 'خطة بانتظار الاعتماد' : input.action === 'approve' ? 'تم اعتماد الخطة التنظيمية' :
          input.action === 'reopen' ? 'إعادة الخطة للمراجعة' : 'تحديث إعدادات الخطة'
        await notifyLearningStaff(tx, updated.supervisorId, title, 'برنامج «' + updated.program.titleAr + '» — راجع حالة الخطة الحالية في تبويب الخطط والدفعات الدراسية.')
      }
      return updated
    })
    if (!updated) return failure('تغيرت الخطة؛ أعد تحميلها', 409)
    return NextResponse.json({ plan: updated })
  } catch (error) { return handleError(error) }
}
