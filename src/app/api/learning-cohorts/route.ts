import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { notifyLearningStaff } from '@/lib/learning-notices'
import { canActOnCohort, cohortScheduleErrors, eligibleCohortRegistration } from '@/lib/learning-cohort-policy'

const id = z.string().trim().min(1).max(100)
const createSchema = z.object({ programId: id, title: z.string().trim().min(1).max(160) }).strict()
const version = { cohortId: id, revision: z.number().int().positive() }
const patchSchema = z.discriminatedUnion('action', [
  z.object({ ...version, action: z.literal('add'), enrollmentId: id }).strict(),
  z.object({ ...version, action: z.literal('remove'), enrollmentId: id }).strict(),
  z.object({ ...version, action: z.literal('recommend'), scheduledStartAt: z.string().datetime({ offset: true }).transform(v => new Date(v)) }).strict(),
  z.object({ ...version, action: z.literal('approve') }).strict(),
  z.object({ ...version, action: z.literal('reopen') }).strict(),
  z.object({ ...version, action: z.literal('cancel') }).strict(),
  z.object({ ...version, action: z.literal('refresh') }).strict(),
])
const enrollmentSelect = { id: true, programId: true, status: true, certificateNo: true, createdAt: true, extensionDays: true, renewedUntil: true,
  user: { select: { name: true, role: true, status: true } }, program: { select: { maxStudyDays: true, category: true } } } as const
const planInclude = { supervisor: { select: { role: true, status: true } }, program: { select: { active: true, titleAr: true } } } as const

class CohortError extends Error {
  constructor(message: string, readonly status: number, readonly issues?: string[]) { super(message) }
}
function fail(error: string, status: number, issues?: string[]) { return NextResponse.json({ error, ...(issues ? { issues } : {}) }, { status }) }
function handle(error: unknown) {
  if (error instanceof CohortError) return fail(error.message, error.status, error.issues)
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return fail('غير مصرح', 401)
  if (error && typeof error === 'object' && 'code' in error && ['P2002', 'P2034'].includes(String(error.code))) return fail('تعارض مع تعديل آخر أو تسجيل مضاف مسبقًا؛ حدّث الصفحة', 409)
  console.error('learning-cohort request failed', error)
  return fail('تعذر تنفيذ العملية', 500)
}
function snapshot(plan: { revision: number; startPolicy: 'IMMEDIATE' | 'DATE' | 'MINIMUM' | 'MANUAL'; minimumStudents: number | null; maximumStudents: number | null; plannedStartAt: Date | null }) {
  return { planRevision: plan.revision, startPolicy: plan.startPolicy, minimumStudents: plan.minimumStudents, maximumStudents: plan.maximumStudents, plannedStartAt: plan.plannedStartAt }
}
function supervisorActive(plan: { supervisor: { role: string; status: string } }) { return plan.supervisor.role === 'SUPERVISOR' && plan.supervisor.status === 'ACTIVE' }
function assertApprovedPlan(plan: { status: string; supervisor: { role: string; status: string }; program: { active: boolean } }) {
  if (plan.status !== 'APPROVED' || !plan.program.active || !supervisorActive(plan)) throw new CohortError('اعتماد الخطة وتعيين مشرف نشط مطلوبان', 409)
}

// Read-only view of existing confirmed registrations. No admissions, payments,
// enrollments, AI generation, grades or study deadlines are mutated here.
export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (!['ADMIN', 'SUPERVISOR'].includes(actor.role)) return fail('غير مصرح', 403)
    const parsed = id.safeParse(req.nextUrl.searchParams.get('programId'))
    if (!parsed.success) return fail('معرف البرنامج مطلوب', 400)
    const programId = parsed.data
    const plan = await db.programLearningPlan.findFirst({ where: { programId, ...(actor.role === 'SUPERVISOR' ? { supervisorId: actor.id } : {}) }, select: { revision: true, status: true } })
    if (!plan) return fail('الخطة غير موجودة', 404)
    const rows = await db.learningCohort.findMany({
      where: { programId, ...(actor.role === 'SUPERVISOR' ? { plan: { supervisorId: actor.id } } : {}) },
      include: { members: { where: { releasedAt: null }, include: { enrollment: { select: enrollmentSelect } }, orderBy: { createdAt: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    })
    const now = new Date()
    const cohorts = rows.map(({ members, ...cohort }) => ({
      ...cohort, stalePlan: cohort.planRevision !== plan.revision || plan.status !== 'APPROVED',
      members: members.map(m => ({ enrollmentId: m.enrollmentId, name: m.enrollment.user.name, eligible: eligibleCohortRegistration(m.enrollment, programId, now) })),
      eligibleCount: members.filter(m => eligibleCohortRegistration(m.enrollment, programId, now)).length,
    }))
    if (actor.role !== 'ADMIN' || req.nextUrl.searchParams.get('candidates') !== '1') return NextResponse.json({ cohorts })
    const search = (req.nextUrl.searchParams.get('q') || '').trim().slice(0, 100)
    const candidates = await db.enrollment.findMany({
      where: { programId, status: { in: ['ACTIVE', 'SUPERVISOR_ASSIGNED'] }, certificateNo: null,
        user: { role: 'STUDENT', status: 'ACTIVE', ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}) },
        cohortMemberships: { none: { releasedAt: null } } },
      select: enrollmentSelect, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 100,
    })
    return NextResponse.json({ cohorts, candidates: candidates.filter(e => eligibleCohortRegistration(e, programId, now)).map(e => ({ enrollmentId: e.id, name: e.user.name })), candidatesLimited: candidates.length === 100 })
  } catch (error) { return handle(error) }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'ADMIN') return fail('إنشاء الدفعات من صلاحيات الإدارة', 403)
    const parsed = createSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return fail('بيانات غير صالحة', 400)
    const { programId, title } = parsed.data
    const cohort = await db.$transaction(async tx => {
      const plan = await tx.programLearningPlan.findUnique({ where: { programId }, include: planInclude })
      if (!plan) throw new CohortError('الخطة غير موجودة', 404)
      assertApprovedPlan(plan)
      const row = await tx.learningCohort.create({ data: { programId, title, ...snapshot(plan) } })
      await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'LEARNING_COHORT_CREATED', entity: 'LearningCohort', entityId: row.id, details: JSON.stringify({ programId, title, planRevision: plan.revision }) } })
      return row
    }, { isolationLevel: 'Serializable' })
    return NextResponse.json({ cohort }, { status: 201 })
  } catch (error) { return handle(error) }
}

export async function PATCH(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (!['ADMIN', 'SUPERVISOR'].includes(actor.role)) return fail('غير مصرح', 403)
    const parsed = patchSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return fail('بيانات غير صالحة', 400)
    const input = parsed.data
    const updated = await db.$transaction(async tx => {
      const cohort = await tx.learningCohort.findFirst({
        where: { id: input.cohortId, ...(actor.role === 'SUPERVISOR' ? { plan: { supervisorId: actor.id } } : {}) },
        include: { plan: { include: planInclude }, members: { where: { releasedAt: null }, include: { enrollment: { select: enrollmentSelect } } } },
      })
      if (!cohort) throw new CohortError('الدفعة غير موجودة', 404)
      if (cohort.revision !== input.revision) throw new CohortError('تغيرت الدفعة؛ حدّث الصفحة', 409)
      if (!canActOnCohort(actor, cohort.plan.supervisorId, cohort.status, input.action)) throw new CohortError('الإجراء غير مسموح', 403)
      const now = new Date()
      let data: { status?: typeof cohort.status; scheduledStartAt?: Date | null } & Partial<ReturnType<typeof snapshot>> = {}
      let notice: string | null = null
      if (input.action === 'add') {
        assertApprovedPlan(cohort.plan)
        if (cohort.planRevision !== cohort.plan.revision) throw new CohortError('حدّث مرجع الخطة أولًا', 409)
        if (cohort.maximumStudents !== null && cohort.members.length >= cohort.maximumStudents) throw new CohortError('اكتمل الحد الأقصى للدفعة', 409)
        const enrollment = await tx.enrollment.findUnique({ where: { id: input.enrollmentId }, select: enrollmentSelect })
        if (!enrollment || !eligibleCohortRegistration(enrollment, cohort.programId, now)) throw new CohortError('التسجيل غير مؤهل لهذه الدفعة', 400)
        if (await tx.learningCohortMember.findFirst({ where: { enrollmentId: enrollment.id, releasedAt: null }, select: { id: true } })) throw new CohortError('التسجيل مضاف إلى دفعة بالفعل', 409)
        await tx.learningCohortMember.upsert({ where: { cohortId_enrollmentId: { cohortId: cohort.id, enrollmentId: enrollment.id } }, create: { cohortId: cohort.id, enrollmentId: enrollment.id }, update: { releasedAt: null } })
        const before = cohort.members.filter(m => eligibleCohortRegistration(m.enrollment, cohort.programId, now)).length
        if (cohort.minimumStudents !== null && before < cohort.minimumStudents && before + 1 >= cohort.minimumStudents) notice = 'اكتمل الحد الأدنى للدفعة'
      } else if (input.action === 'remove') {
        const result = await tx.learningCohortMember.updateMany({ where: { cohortId: cohort.id, enrollmentId: input.enrollmentId, releasedAt: null }, data: { releasedAt: now } })
        if (result.count !== 1) throw new CohortError('التسجيل غير موجود في الدفعة', 404)
      } else if (input.action === 'recommend' || input.action === 'approve') {
        const date = input.action === 'recommend' ? input.scheduledStartAt : cohort.scheduledStartAt
        if (!date) throw new CohortError('موعد البدء مطلوب', 400)
        const eligible = cohort.members.filter(m => eligibleCohortRegistration(m.enrollment, cohort.programId, now)).length
        const errors = cohortScheduleErrors(cohort, eligible, cohort.members.length, date, { revision: cohort.plan.revision, status: cohort.plan.status, supervisorActive: supervisorActive(cohort.plan), programActive: cohort.plan.program.active }, now)
        if (errors.length) throw new CohortError('لم تكتمل شروط اعتماد الموعد', 409, errors)
        data = { status: input.action === 'recommend' ? 'RECOMMENDED' : 'SCHEDULE_APPROVED', scheduledStartAt: date }
        notice = input.action === 'recommend' ? 'موعد دفعة مقترح للاعتماد' : 'تم اعتماد موعد الدفعة التنظيمي'
      } else if (input.action === 'reopen') {
        data = { status: 'COLLECTING', scheduledStartAt: null }
        notice = 'إعادة الدفعة إلى التجميع'
      } else if (input.action === 'cancel') {
        data = { status: 'CANCELLED' }
        notice = 'إلغاء الدفعة التنظيمية'
        await tx.learningCohortMember.updateMany({ where: { cohortId: cohort.id, releasedAt: null }, data: { releasedAt: now } })
      } else {
        assertApprovedPlan(cohort.plan)
        if (cohort.plan.maximumStudents !== null && cohort.members.length > cohort.plan.maximumStudents) throw new CohortError('عدد الطلاب أكبر من الحد الجديد', 409)
        data = snapshot(cohort.plan)
      }
      const result = await tx.learningCohort.updateMany({ where: { id: cohort.id, revision: input.revision, status: cohort.status }, data: { ...data, revision: { increment: 1 } } })
      if (result.count !== 1) throw new CohortError('تغيرت الدفعة؛ حدّث الصفحة', 409)
      await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'LEARNING_COHORT_UPDATED', entity: 'LearningCohort', entityId: cohort.id, details: JSON.stringify({ action: input.action, previousStatus: cohort.status, previousRevision: cohort.revision, ...('enrollmentId' in input ? { enrollmentId: input.enrollmentId } : {}), ...data }) } })
      if (notice) await notifyLearningStaff(tx, cohort.plan.supervisorId, notice, 'برنامج «' + cohort.plan.program.titleAr + '» — دفعة «' + cohort.title + '». راجع الوضع الحالي في لوحة الخطط والدفعات.')
      return tx.learningCohort.findUniqueOrThrow({ where: { id: cohort.id } })
    }, { isolationLevel: 'Serializable' })
    return NextResponse.json({ cohort: updated })
  } catch (error) { return handle(error) }
}
