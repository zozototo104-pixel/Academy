import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { Prisma, type LearningCohortStatus } from '@prisma/client'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { notifyLearningStaff } from '@/lib/learning-notices'
import { readLegacyPayoutEvidence, readScopedLegacyPayout, refundPayoutReferenceConflict, lockRefundActivationScope, lockRefundPayoutReference, refundSettlementAdminStillAuthorized, tryRefundActivationScope } from '@/lib/learning-cohort-refund-claims'
import { cohortRefundBlockedUsers, eligibleWaitingAdmissions, readWaitingEligibility } from '@/lib/learning-waiting-registration'
import { canActOnCohort, cohortScheduleErrors, eligibleCohortRegistration } from '@/lib/learning-cohort-policy'
import {
  COHORT_DEFERRAL_FEE_CENTS,
  CohortFinanceOriginError,
  CohortChangeHistoryError,
  reserveFirstIndividualChange,
  cohortPaidRefundBlockedEnrollments,
  eligibleCohortEnrollmentIds,
  COHORT_TRANSFER_FEE_CENTS,
  canDefer,
  canTransfer,
  hasActivePaymentArrangement,
  issueCohortFeeInvoice,
  readAdmissionFinance,
  readCohortMemberFinance,
  refundDueBy,
  refundDueCents,
  verifiedPaidTuitionCents,
  type TransferBlockReason,
} from '@/lib/learning-cohort-finance-rules'
import { resolveEnrollmentTuitionOrigin } from '@/lib/tuition-installments'

const transferBlockMessages: Record<TransferBlockReason, string> = {
  TARGET_ALREADY_STARTED: 'الدفعة المستهدفة بدأت دراستها؛ النقل قبل فتح الدفعة فقط',
  TARGET_CANCELLED: 'الدفعة المستهدفة ملغاة',
  TARGET_FULL: 'اكتمل الحد الأقصى للدفعة المستهدفة',
  NO_PAYMENT_ARRANGEMENT: 'النقل يتطلب ترتيباً مالياً سارياً (دفع المبلغ المتفق عليه أو تقسيط نشط أو منحة)',
}

const id = z.string().trim().min(1).max(100)
const historyPageSize = 50
const historyPageSchema = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number)
const releasedWaitingWhere = { releasedAt: { not: null }, waiting: { activatedAt: null } } satisfies Prisma.LearningCohortWaitingHistoryWhereInput
const createSchema = z.object({ programId: id, title: z.string().trim().min(1).max(160) }).strict()
const version = { cohortId: id, revision: z.number().int().positive() }
const amendmentReason = z.string().trim().min(1).max(500)
const limit = z.number().int().positive().max(10000).nullable()
const patchSchema = z.discriminatedUnion('action', [
  z.object({ ...version, action: z.literal('proposeAmendment'), title: z.string().trim().min(1).max(160), minimumStudents: limit, maximumStudents: limit, reason: amendmentReason }).strict(),
  z.object({ ...version, action: z.literal('proposeLifecycle'), change:z.enum(['POSTPONE','CANCEL']), reason:amendmentReason }).strict(),
  z.object({ ...version, action: z.literal('decideAmendment'), amendmentId: id, decision: z.enum(['APPROVED','RETURNED','REJECTED']), reason: amendmentReason }).strict(),
  z.object({ ...version, action: z.literal('add'), enrollmentId: id }).strict(),
  z.object({ ...version, action: z.literal('addWaiting'), admissionId: id }).strict(),
  z.object({ ...version, action: z.literal('removeWaiting'), admissionId: id }).strict(),
  z.object({ ...version, action: z.literal('remove'), enrollmentId: id }).strict(),
  z.object({ ...version, action: z.literal('transfer'), targetCohortId: id, enrollmentId: id.optional(), admissionId: id.optional(), reason: amendmentReason }).strict(),
  z.object({ ...version, action: z.literal('defer'), enrollmentId: id.optional(), admissionId: id.optional(), reason: amendmentReason }).strict(),
  z.object({ ...version, action: z.literal('refund'), enrollmentId: id.optional(), admissionId: id.optional(), reason: amendmentReason }).strict(),
  z.object({ ...version, action: z.literal('settleRefund'), refundId: id, decision: z.enum(['APPROVED','REJECTED','PAID']), reason: amendmentReason, payoutReference: z.string().trim().min(1).max(160).optional(), paidCents: z.number().int().nonnegative().optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional() }).strict(),
  z.object({ ...version, action: z.literal('recommend'), scheduledStartAt: z.string().datetime({ offset: true }).transform(v => new Date(v)) }).strict(),
  z.object({ ...version, action: z.literal('approve') }).strict(),
  z.object({ ...version, action: z.literal('reopen'), reason: amendmentReason.optional() }).strict(),
  z.object({ ...version, action: z.literal('cancel'), reason: amendmentReason.optional() }).strict(),
  z.object({ ...version, action: z.literal('refresh') }).strict(),
])
const notYetStudying = (status: string) => status === 'PENDING_PAYMENT'
// seq2210: exact held FK waiting enrollment, not launched, is pre-launch.
const exactHeldWaiting = (e: { status: string; admissionId?: string | null; academicStartedAt?: Date | null }, admissionId?: string | null) =>
  e.status === 'WAITING_HUMAN_COHORT' && !e.academicStartedAt && Boolean(admissionId) && e.admissionId === admissionId
const refundAfterStudyError = 'لا يوجد استرداد بعد تفعيل التسجيل في البرنامج'
const enrollmentSelect = { id: true, userId: true, programId: true, status: true, admissionId: true, certificateNo: true, createdAt: true, academicStartedAt: true, extensionDays: true, renewedUntil: true,
  user: { select: { name: true, role: true, status: true } }, program: { select: { maxStudyDays: true, category: true } } } as const
const planInclude = { supervisor: { select: { role: true, status: true } }, program: { select: { active: true, titleAr: true } } } as const

class CohortError extends Error {
  constructor(message: string, readonly status: number, readonly issues?: string[]) { super(message) }
}
function fail(error: string, status: number, issues?: string[]) { return NextResponse.json({ error, ...(issues ? { issues } : {}) }, { status }) }
function handle(error: unknown) {
  if (error instanceof CohortError) return fail(error.message, error.status, error.issues)
  if (error instanceof CohortChangeHistoryError) return fail('تعذر مطابقة سجل التأجيل مع السجل المالي؛ لم يُنفّذ التأجيل أو تُصدر فاتورة', 409)
  if (error instanceof CohortFinanceOriginError) return fail('تعذر التحقق من طلب القبول الذي موّل التسجيل؛ يلزم مراجعة السجل المالي قبل المتابعة', 409)
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return fail('غير مصرح', 401)
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2010' && ['55P03', '40P01', '40001'].includes(String(error.meta?.code))) return fail('تعارض مع تعديل آخر؛ حدّث الصفحة', 409)
  if (error && typeof error === 'object' && 'code' in error && ['P2002', 'P2034'].includes(String(error.code))) return fail('تعارض مع تعديل آخر أو طلب مسجّل مسبقًا؛ حدّث الصفحة', 409)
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

type LifecycleChange = 'POSTPONE' | 'CANCEL'
type CohortSchedule = {id:string; status:LearningCohortStatus; activatedAt:Date|null; scheduledStartAt:Date|null}
function validateTransition(c:CohortSchedule,change:LifecycleChange) {
  if(c.activatedAt || c.status==='CANCELLED') throw new CohortError('لا يجوز تغيير دفعة ملغاة أو بدأت دراستها',409)
  if(change==='POSTPONE' && (!(c.status==='RECOMMENDED'||c.status==='SCHEDULE_APPROVED')||!c.scheduledStartAt)) throw new CohortError('لا يوجد موعد مقترح أو معتمد لتأجيله',409)
}
// Used by direct administration and by an approved proposal under the same serializable transaction.
// Postponement never sets a replacement date. The existing recommendation + approval must be used again.
async function lifecycleData(tx:Prisma.TransactionClient,c:CohortSchedule,change:LifecycleChange) {
  validateTransition(c,change)
  if(change==='POSTPONE') return {status:'COLLECTING' as const,scheduledStartAt:null}
  const releasedAt = new Date()
  await tx.learningCohortMember.updateMany({where:{cohortId:c.id,releasedAt:null},data:{releasedAt}})
  // Preserve historical waiting-cohort link before clearing cohortId so pre-launch
  // refund eligibility does not depend on whether cancel/remove happened first.
  const linkedWaiting = await tx.learningWaitingRegistration.findMany({
    where: { cohortId: c.id, activatedAt: null },
    select: { admissionId: true },
  })
  for (const row of linkedWaiting) {
    await tx.learningCohortWaitingHistory.upsert({
      where: { cohortId_admissionId: { cohortId: c.id, admissionId: row.admissionId } },
      create: { cohortId: c.id, admissionId: row.admissionId, releasedAt },
      update: { releasedAt },
    })
  }
  await tx.learningWaitingRegistration.updateMany({where:{cohortId:c.id,activatedAt:null},data:{cohortId:null}})
  // CANCELLED keeps the last schedule for history, exactly as in the original admin action.
  return {status:'CANCELLED' as const}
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
    const plan = await db.programLearningPlan.findFirst({ where: { programId, ...(actor.role === 'SUPERVISOR' ? { supervisorId: actor.id } : {}) }, select: { revision: true, status: true, deferredEnrollmentEnabled: true } })
    if (!plan) return fail('الخطة غير موجودة', 404)
    const isAdmin = actor.role === 'ADMIN'
    const historyCohortId = req.nextUrl.searchParams.get('historyCohortId')
    const refundPage = historyPageSchema.safeParse(req.nextUrl.searchParams.get('refundPage') ?? '1')
    const waitingPage = historyPageSchema.safeParse(req.nextUrl.searchParams.get('waitingPage') ?? '1')
    if (historyCohortId !== null && !isAdmin) return fail('سجلات الاسترداد والحجوزات السابقة من صلاحيات الإدارة', 403)
    if (!refundPage.success || !waitingPage.success || (historyCohortId !== null && !id.safeParse(historyCohortId).success)) return fail('صفحة السجلات غير صالحة', 400)
    if (historyCohortId === null && (refundPage.data !== 1 || waitingPage.data !== 1)) return fail('حدد الدفعة لعرض صفحة السجلات', 400)
    const rows = await db.learningCohort.findMany({
      where: { programId, ...(historyCohortId !== null ? { id: historyCohortId } : {}), ...(actor.role === 'SUPERVISOR' ? { plan: { supervisorId: actor.id } } : {}) },
      include: {
        amendments: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20 },
        members: { include: { enrollment: { select: enrollmentSelect } }, orderBy: { createdAt: 'asc' } },
        waitingRegistrations: { where: { activatedAt: null, releasedAt: null }, include: { user: { select: { name: true } } } },
        ...(isAdmin
          ? {
              _count: { select: { refundRequests: true, waitingHistory: { where: releasedWaitingWhere } } },
              refundRequests: {
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                skip: (refundPage.data - 1) * historyPageSize,
                take: historyPageSize,
                select: { id: true, cohortId: true, userId: true, enrollmentId: true, admissionId: true, dueCents: true, currency: true, dueBy: true, status: true, reason: true, createdAt: true, programId: true, payoutReference: true },
              },
              waitingHistory: {
                where: releasedWaitingWhere,
                orderBy: [{ releasedAt: 'desc' }, { id: 'desc' }],
                skip: (waitingPage.data - 1) * historyPageSize,
                take: historyPageSize,
                select: { admissionId: true, releasedAt: true, waiting: { select: { userId: true, cohortId: true, activatedAt: true, user: { select: { name: true } } } } },
              },
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
    })
    if (historyCohortId !== null && !rows.length) return fail('الدفعة غير موجودة في البرنامج', 404)
    const now = new Date()
    const eligibleWaiting = await eligibleWaitingAdmissions(db, programId, rows.flatMap(row => row.waitingRegistrations))
    const waitingUserIds = isAdmin ? [...new Set(rows.flatMap(row => [
      ...row.waitingRegistrations.map(w => w.userId),
      ...((row as unknown as { waitingHistory?: Array<{ waiting: { userId: string } }> }).waitingHistory ?? []).map(h => h.waiting.userId),
    ]))] : []
    const waitingEnrollments = new Map(waitingUserIds.length ? (await db.enrollment.findMany({
      where: { programId, userId: { in: waitingUserIds } },
      select: { userId: true, status: true, admissionId: true, academicStartedAt: true },
    })).map(e => [e.userId, e] as const) : [])
    const waitingRefundCandidate = (userId: string, admissionId: string) => {
      const e = waitingEnrollments.get(userId)
      return !e || exactHeldWaiting(e, admissionId) || (notYetStudying(e.status) && !e.academicStartedAt && (!e.admissionId || e.admissionId === admissionId))
    }
    // Use the same program/user pending-refund guard as creation, independent
    // of the visible refund-history page. Supervisors keep their member scope.
    const blockedRefundUsers = await cohortRefundBlockedUsers(db, programId, [
      ...rows.flatMap(row => row.members.map(m => m.enrollment.userId)), ...waitingUserIds,
    ])
    const paidBlockedMembers = await cohortPaidRefundBlockedEnrollments(db, programId, rows.flatMap(row => row.members.map(m => m.enrollment)))
    // A released held enrollment's exact waiting-origin proof must not
    // disappear when its history row moves off the displayed 50-row page.
    // Read only candidate identity/timestamps, never the full waiting list.
    const historicalKeys = isAdmin ? rows.flatMap(row => row.members.flatMap(m => {
      const e = m.enrollment
      if (!m.releasedAt || (row.activatedAt && m.releasedAt > row.activatedAt) ||
          !e.admissionId || !exactHeldWaiting(e, e.admissionId)) return []
      return [{ cohortId: row.id, admissionId: e.admissionId }]
    })) : []
    const historicalWaiting = new Map((historicalKeys.length
      ? await db.learningCohortWaitingHistory.findMany({
          where: { ...releasedWaitingWhere, OR: historicalKeys, waiting: { activatedAt: null, programId } },
          select: { cohortId: true, admissionId: true, releasedAt: true, waiting: { select: { userId: true, programId: true, cohortId: true, activatedAt: true } } },
        })
      : []).map(h => [JSON.stringify([h.cohortId, h.admissionId]), h] as const))

    type RawRefundRow = { id: string; cohortId: string | null; programId: string; payoutReference: string | null; userId: string; enrollmentId: string | null; admissionId: string | null; dueCents: number; currency: string; dueBy: Date | null; status: string; reason: string; createdAt: Date }
    const allAdminRefunds: RawRefundRow[] = isAdmin
      ? rows.flatMap(row => ('refundRequests' in row ? ((row as unknown as { refundRequests?: RawRefundRow[] }).refundRequests ?? []) : []))
      : []
    const refundUserNames = new Map<string, string>()
    const refundAdmissionRefs = new Map<string, string>()
    const refundPayoutRefs = new Map<string, string>()
    if (isAdmin && allAdminRefunds.length) {
      const refundUserIds = [...new Set(allAdminRefunds.map(r => r.userId).filter(Boolean))]
      const refundAdmissionIds = [...new Set(allAdminRefunds.map(r => r.admissionId).filter((v): v is string => Boolean(v)))]
      const paidRefundIds = [...new Set(allAdminRefunds.filter(r => r.status === 'PAID' && !r.payoutReference).map(r => r.id))]
      const [refundUsers, refundAdmissions, payoutLogs] = await Promise.all([
        refundUserIds.length ? db.user.findMany({ where: { id: { in: refundUserIds } }, select: { id: true, name: true } }) : [],
        refundAdmissionIds.length ? db.admissionApplication.findMany({ where: { id: { in: refundAdmissionIds } }, select: { id: true, reference: true } }) : [],
        paidRefundIds.length
          ? db.auditLog.findMany({
              where: { entity: 'LearningCohortRefundRequest', action: 'LEARNING_COHORT_REFUND_PAID', entityId: { in: paidRefundIds } },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              select: { entityId: true, details: true },
            })
          : [],
      ])
      for (const u of refundUsers) if (u.name?.trim()) refundUserNames.set(u.id, u.name)
      for (const a of refundAdmissions) if (a.reference?.trim()) refundAdmissionRefs.set(a.id, a.reference)
      const refundsById = new Map(allAdminRefunds.map(refund => [refund.id, refund]))
      for (const log of payoutLogs) {
        if (!log.entityId || refundPayoutRefs.has(log.entityId)) continue
        const refund = refundsById.get(log.entityId)
        const reference = refund && readLegacyPayoutEvidence(log.details, refund)
        if (reference) refundPayoutRefs.set(log.entityId, reference)
      }
    }
    const cohorts = rows.map((row) => {
      const { members: allMembers, waitingRegistrations, amendments, ...rest } = row
      const rawRefunds = isAdmin && 'refundRequests' in rest ? ((rest as unknown as { refundRequests?: RawRefundRow[] }).refundRequests ?? []) : undefined
      const refundRequests = isAdmin
        ? (rawRefunds ?? []).map(({ userId, programId: _programId, payoutReference, ...item }) => ({
            ...item,
            studentName: refundUserNames.get(userId) ?? null,
            admissionReference: item.admissionId ? (refundAdmissionRefs.get(item.admissionId) ?? null) : null,
            payoutReference: item.status === 'PAID' ? (payoutReference ?? refundPayoutRefs.get(item.id) ?? null) : null,
          }))
        : undefined
      const waitingHistoryRows = isAdmin && 'waitingHistory' in rest
        ? (rest as unknown as { waitingHistory?: Array<{ admissionId: string; releasedAt: Date | null; waiting: { userId: string; cohortId: string | null; activatedAt: Date | null; user: { name: string } } }> }).waitingHistory
        : undefined
      const counts = (rest as unknown as { _count?: { refundRequests: number; waitingHistory: number } })._count
      const cohort = { ...rest }
      delete (cohort as { _count?: unknown })._count
      delete (cohort as { refundRequests?: unknown }).refundRequests
      delete (cohort as { waitingHistory?: unknown }).waitingHistory
      const activeMembers = allMembers.filter(m => m.releasedAt === null)
      const releasedBeforeCohort = (releasedAt: Date | null) => !!releasedAt && (!row.activatedAt || releasedAt.getTime() <= row.activatedAt.getTime())
      const releasedMembers = isAdmin
        ? allMembers.filter(m => m.releasedAt !== null).map(m => {
            const e = m.enrollment
            const history = e.admissionId ? historicalWaiting.get(JSON.stringify([row.id, e.admissionId])) : undefined
            const historicalAdmission = history && history.waiting.userId === e.userId && history.waiting.programId === programId &&
              !history.waiting.activatedAt && releasedBeforeCohort(history.releasedAt) &&
              (!row.activatedAt || history.waiting.cohortId !== row.id) ? history.admissionId : null
            const currentAdmission = !row.activatedAt
              ? waitingRegistrations.find(w => w.userId === e.userId && w.programId === programId && w.admissionId === e.admissionId)?.admissionId
              : null
            return { enrollmentId: m.enrollmentId, name: e.user.name, releasedAt: m.releasedAt,
              canRequestRefund: !blockedRefundUsers.has(e.userId) && releasedBeforeCohort(m.releasedAt) && !e.academicStartedAt &&
                (notYetStudying(e.status) || exactHeldWaiting(e, historicalAdmission ?? currentAdmission)) }
          })
        : undefined
      const releasedWaiting = isAdmin
        ? (waitingHistoryRows ?? [])
            .filter(h => h.releasedAt !== null)
            .map(h => ({ admissionId: h.admissionId, name: h.waiting.user.name, releasedAt: h.releasedAt, canRequestRefund: !blockedRefundUsers.has(h.waiting.userId) && !h.waiting.activatedAt && releasedBeforeCohort(h.releasedAt) && (!row.activatedAt || h.waiting.cohortId !== row.id) && waitingRefundCandidate(h.waiting.userId, h.admissionId) }))
        : undefined
      return {
        amendments: amendments.filter(a => !a.lecturerId), pendingLecturerProposal: amendments.some(a => a.lecturerId && a.status === 'PENDING'),
        ...cohort, stalePlan: cohort.planRevision !== plan.revision || plan.status !== 'APPROVED',
        members: activeMembers.map(m => ({ enrollmentId: m.enrollmentId, name: m.enrollment.user.name, ...(isAdmin ? { canRequestRefund: !blockedRefundUsers.has(m.enrollment.userId) && (notYetStudying(m.enrollment.status) || (row.activatedAt === null && exactHeldWaiting(m.enrollment, row.waitingRegistrations.find(w => w.userId === m.enrollment.userId)?.admissionId))) } : {}), eligible: !blockedRefundUsers.has(m.enrollment.userId) && !paidBlockedMembers.has(m.enrollmentId) && eligibleCohortRegistration(m.enrollment, programId, now) })),
        eligibleCount: activeMembers.filter(m => !blockedRefundUsers.has(m.enrollment.userId) && !paidBlockedMembers.has(m.enrollmentId) && eligibleCohortRegistration(m.enrollment, programId, now)).length,
        waiting: waitingRegistrations.map(w => ({ admissionId: w.admissionId, name: w.user.name, ...(isAdmin ? { canRequestRefund: !blockedRefundUsers.has(w.userId) && !row.activatedAt && waitingRefundCandidate(w.userId, w.admissionId) } : {}), eligible: eligibleWaiting.has(w.admissionId) })),
        ...(isAdmin ? { releasedMembers, releasedWaiting, refundRequests: refundRequests ?? [],
          refundHistory: { page: refundPage.data, pageSize: historyPageSize, total: counts?.refundRequests ?? 0 },
          waitingHistoryPage: { page: waitingPage.data, pageSize: historyPageSize, total: counts?.waitingHistory ?? 0 },
        } : {}),
      }
    })
    if (actor.role !== 'ADMIN' || req.nextUrl.searchParams.get('candidates') !== '1') return NextResponse.json({ cohorts, deferredEnrollmentEnabled:plan.deferredEnrollmentEnabled })
    const search = (req.nextUrl.searchParams.get('q') || '').trim().slice(0, 100)
    const candidates = await db.enrollment.findMany({
      where: { programId, status: 'ACTIVE', certificateNo: null,
        user: { role: 'STUDENT', status: 'ACTIVE', ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}) },
        cohortMemberships: { none: { releasedAt: null } } },
      select: enrollmentSelect, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 100,
    })
    const existingWaitingCandidates = plan.deferredEnrollmentEnabled
      ? await db.learningWaitingRegistration.findMany({
          where: { programId, activatedAt: null, releasedAt: null, cohortId: null, ...(search ? { user: { name: { contains: search, mode: 'insensitive' } } } : {}) },
          select: { admissionId: true, userId: true, programId: true, user: { select: { name: true } } },
          orderBy: { reservedAt: 'asc' },
          take: 100,
        })
      : []
    const prePlanHumanAdmissions = plan.deferredEnrollmentEnabled
      ? await db.admissionApplication.findMany({
          where: {
            programId,
            status: 'AWAITING_TUITION',
            studyModeChoice: 'HUMAN_LECTURER',
            userId: { not: null },
            learningWaitingRegistration: null,
            user: { role: 'STUDENT', status: 'ACTIVE', ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}) },
          },
          select: { id: true, userId: true, programId: true, user: { select: { name: true } } },
          orderBy: { createdAt: 'asc' },
          take: 100,
        })
      : []
    const seenWaitingAdmissionIds = new Set(existingWaitingCandidates.map((w) => w.admissionId))
    const waitingCandidates = [
      ...existingWaitingCandidates,
      ...prePlanHumanAdmissions
        .filter((a): a is typeof a & { userId: string; programId: string; user: { name: string } } => Boolean(a.userId && a.programId && a.user && !seenWaitingAdmissionIds.has(a.id)))
        .map((a) => ({ admissionId: a.id, userId: a.userId, programId: a.programId, user: a.user })),
    ]
    const blockedCandidates = await cohortRefundBlockedUsers(db, programId, [...candidates.map(e=>e.userId), ...waitingCandidates.map(w=>w.userId)])
    const eligibleCandidates = await eligibleWaitingAdmissions(db, programId, waitingCandidates)
    const paidBlockedCandidates = await cohortPaidRefundBlockedEnrollments(db, programId, candidates)
    return NextResponse.json({ cohorts, deferredEnrollmentEnabled:plan.deferredEnrollmentEnabled, waitingCandidates:waitingCandidates.filter(w=>!blockedCandidates.has(w.userId)&&eligibleCandidates.has(w.admissionId)).map(w=>({admissionId:w.admissionId,name:w.user.name})), candidates: candidates.filter(e => !blockedCandidates.has(e.userId) && !paidBlockedCandidates.has(e.id) && eligibleCohortRegistration(e, programId, now)).map(e => ({ enrollmentId: e.id, name: e.user.name })), candidatesLimited: candidates.length === 100 })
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
    if ((input.action === 'refund' || input.action === 'transfer' || input.action === 'defer') && Boolean(input.enrollmentId) === Boolean(input.admissionId)) {
      return fail('حدد معرف التسجيل أو معرف طلب القبول فقط', 400)
    }
    // Financial outcomes computed inside the transaction, recorded in the
    // audit log and durable ledger tables there and returned in the response.
    // FIN-03: `refund` is set only by the explicit `refund` action, never by
    // `remove` — it always holds a confirmed amount, never a null/uncertain one.
    let refund: { id: string; dueCents: number; dueBy?: string; currency: string; status: string; enrollmentId?: string; admissionId?: string; paymentIds: string[] } | null = null
    let transfer: { targetCohortId: string; feeCents: number; feeCurrency: string; feePaymentId: string; feeInvoiceNo: string; enrollmentId?: string; admissionId?: string } | null = null
    let deferral: { feeCents: number; feeCurrency: string; feePaymentId: string | null; feeInvoiceNo: string | null; enrollmentId?: string; admissionId?: string } | null = null
    // External payout documentation keeps its ReadCommitted lock contract.
    // Creation and every other cohort operation retain Serializable.
    const settleIdentity = input.action === 'settleRefund' && actor.role === 'ADMIN'
      ? await db.learningCohortRefundRequest.findFirst({
        where: { id: input.refundId, cohortId: input.cohortId },
        select: { id: true, programId: true, userId: true, cohortId: true },
      })
      : null
    // The identity is only a hint for choosing the canonical scope. Validate
    // the actual target and its eligibility again inside Serializable.
    let refundIdentity: { programId: string; userId: string } | null = null
    if (input.action === 'refund') {
      if (actor.role !== 'ADMIN') throw new CohortError('الاسترداد من صلاحيات الإدارة', 403)
      const hint = await db.learningCohort.findFirst({ where: { id: input.cohortId }, select: { programId: true } })
      if (!hint) throw new CohortError('الدفعة غير موجودة', 404)
      const target = input.admissionId
        ? await db.learningWaitingRegistration.findFirst({
            where: { admissionId: input.admissionId, programId: hint.programId }, select: { userId: true, programId: true },
          })
        : await db.enrollment.findFirst({
            where: { id: input.enrollmentId!, programId: hint.programId }, select: { userId: true, programId: true },
          })
      if (!target) throw new CohortError(input.admissionId ? 'حجز الانتظار غير مرتبط بهذه الدفعة' : 'التسجيل غير موجود', 404)
      refundIdentity = { userId: target.userId, programId: target.programId }
    }
    const updated = await db.$transaction(async tx => {
      if (input.action === 'refund' && refundIdentity) {
        // Do not wait on an old Serializable snapshot. Match the D2 scope,
        // with cohort before enrollment as in launch/switch; lock every
        // existing enrollment status, including PENDING_PAYMENT.
        if (!await tryRefundActivationScope(tx, refundIdentity.programId, refundIdentity.userId)) throw new CohortError('تعارض مع تعديل آخر؛ حدّث الصفحة', 409)
        await tx.$queryRaw`SELECT id FROM "LearningCohort" WHERE id = ${input.cohortId} FOR UPDATE NOWAIT`
        await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE "userId" = ${refundIdentity.userId} AND "programId" = ${refundIdentity.programId} FOR UPDATE NOWAIT`
        if (!await refundSettlementAdminStillAuthorized(tx, actor.id)) throw new CohortError('الاسترداد من صلاحيات الإدارة', 403)
      }
      if (input.action === 'settleRefund' && settleIdentity) {
        await lockRefundActivationScope(tx, settleIdentity.programId, settleIdentity.userId)
        if (input.decision === 'PAID' && input.payoutReference) await lockRefundPayoutReference(tx, input.payoutReference)
        if (!await refundSettlementAdminStillAuthorized(tx, actor.id)) throw new CohortError('تسوية الاسترداد من صلاحيات الإدارة', 403)
      }
      const cohort = await tx.learningCohort.findFirst({
        where: { id: input.cohortId, ...(actor.role === 'SUPERVISOR' ? { plan: { supervisorId: actor.id } } : {}) },
        include: { plan: { include: planInclude }, members: { where: { releasedAt: null }, include: { enrollment: { select: enrollmentSelect } } }, waitingRegistrations:{where:{activatedAt:null,releasedAt:null}} },
      })
      if (!cohort) throw new CohortError('الدفعة غير موجودة', 404)
      if (input.action === 'refund' && (!refundIdentity || cohort.programId !== refundIdentity.programId)) throw new CohortError('تغير ربط التسجيل؛ حدّث الصفحة', 409)
      // Settlement is independent of operational cohort cancellation or revision changes.
      // Record an externally completed payout; this does not initiate a bank transfer.
      if (input.action === 'settleRefund') {
        if (actor.role !== 'ADMIN') throw new CohortError('تسوية الاسترداد من صلاحيات الإدارة', 403)
        const row = await tx.learningCohortRefundRequest.findFirst({
          where: { id: input.refundId, cohortId: cohort.id, programId: cohort.programId },
          include: { claims: true },
        })
        if (!row || !settleIdentity) throw new CohortError('طلب الاسترداد غير موجود', 404)
        if (row.userId !== settleIdentity.userId || row.programId !== settleIdentity.programId || row.cohortId !== settleIdentity.cohortId) {
          throw new CohortError('تغيرت حالة الطلب؛ حدّث الصفحة', 409)
        }
        const allowed = row.status === 'REQUESTED' ? ['APPROVED','REJECTED'] : row.status === 'APPROVED' ? ['PAID','REJECTED'] : []
        let payoutReference: string | undefined
        if (input.decision === 'PAID' && (row.status === 'APPROVED' || row.status === 'PAID')) {
          if (!input.payoutReference || input.paidCents !== row.dueCents || input.currency !== row.currency) throw new CohortError('وثّق مرجع الصرف الفعلي والمبلغ والعملة المطابقين للطلب', 400)
          payoutReference = input.payoutReference
          if (row.status === 'PAID') {
            const logs = row.payoutReference ? [] : await tx.auditLog.findMany({
              where: { entity: 'LearningCohortRefundRequest', entityId: row.id, action: 'LEARNING_COHORT_REFUND_PAID' }, select: { details: true },
            })
            const historical = [...new Set(logs.flatMap(log => readScopedLegacyPayout(log.details, row)?.reference ?? []))]
            const inconsistent = logs.some(log => {
              const evidence = readScopedLegacyPayout(log.details, row)
              return evidence && !evidence.amountsMatch
            })
            if (inconsistent || (row.payoutReference ?? (historical.length === 1 ? historical[0] : null)) !== payoutReference) throw new CohortError('الطلب مصروف مسبقًا بمرجع مختلف أو يتطلب مراجعة سجل الصرف', 409)
            return tx.learningCohort.findUniqueOrThrow({ where: { id: cohort.id } })
          }
          if (row.claims.some(claim => claim.currency !== row.currency) || row.claims.reduce((sum, claim) => sum + claim.amountCents, 0) !== row.dueCents) throw new CohortError('أصول مبلغ الاسترداد غير مطابقة؛ راجع السجل المالي', 409)
          const conflict = await refundPayoutReferenceConflict(tx, payoutReference, row.id)
          if (conflict === 'RECONCILE') throw new CohortError('مرجع الصرف مرتبط بسجل مصروف لا يتطابق مبلغه أو عملته؛ راجع السجل المالي قبل التوثيق', 409)
          if (conflict === 'USED') throw new CohortError('مرجع الصرف موثّق لطلب استرداد آخر', 409)
        } else if (input.decision !== 'PAID' && (input.payoutReference !== undefined || input.paidCents !== undefined || input.currency !== undefined)) {
          throw new CohortError('بيانات الصرف تخص توثيق الصرف فقط', 400)
        }
        if (!allowed.includes(input.decision)) throw new CohortError('انتقال حالة الاسترداد غير مسموح أو سبق البت فيه', 409)
        const changed = await tx.learningCohortRefundRequest.updateMany({
          where: { id: row.id, status: row.status, userId: settleIdentity.userId, programId: settleIdentity.programId, cohortId: settleIdentity.cohortId },
          data: { status: input.decision, ...(payoutReference ? { payoutReference } : {}), ...(input.decision === 'REJECTED' ? { zeroClaimKey: null } : {}) },
        })
        if (changed.count !== 1) throw new CohortError('تغيرت حالة الطلب؛ حدّث الصفحة', 409)
        // Rejected requests never consumed the money. Retain their claim evidence
        // in the audit log and release unique claims so a new request can be made.
        if (input.decision === 'REJECTED') await tx.learningCohortRefundPaymentClaim.deleteMany({ where: { refundRequestId: row.id } })
        await tx.auditLog.create({ data: {
          actorId: actor.id, actorName: actor.name, action: 'LEARNING_COHORT_REFUND_' + input.decision,
          entity: 'LearningCohortRefundRequest', entityId: row.id,
          details: JSON.stringify({ cohortId: cohort.id, programId: cohort.programId, previousStatus: row.status,
            nextStatus: input.decision, reason: input.reason, dueCents: row.dueCents, currency: row.currency,
            claims: row.claims.map(claim => ({ paymentId: claim.paymentId, amountCents: claim.amountCents, currency: claim.currency })),
            ...(input.decision === 'PAID' ? { payoutReference: input.payoutReference, paidCents: input.paidCents } : {}),
          }),
        } })
        return tx.learningCohort.findUniqueOrThrow({ where: { id: cohort.id } })
      }
      const pending = input.action === 'decideAmendment' && actor.role==='ADMIN' ? await tx.learningCohortAmendment.findFirst({
        where: { id: input.amendmentId, cohortId: cohort.id, lecturerId: null },
      }) : null
      if(input.action==='proposeLifecycle' || (input.action==='decideAmendment' && pending?.lifecycleChange)) {
        const proposing=input.action==='proposeLifecycle'
        if((proposing && actor.role!=='SUPERVISOR')||(!proposing && actor.role!=='ADMIN')) throw new CohortError('الإجراء غير مسموح',403)
        if(input.revision!==cohort.revision) throw new CohortError('تغيرت الدفعة؛ حدّث الصفحة',409)
        const change=proposing?input.change:pending!.lifecycleChange
        if(change!=='POSTPONE' && change!=='CANCEL') throw new CohortError('نوع اقتراح غير صالح',409)
        const applying=input.action==='decideAmendment' && input.decision==='APPROVED'
        if(!proposing && pending!.status!=='PENDING') throw new CohortError('سبق البتّ في الاقتراح',409)
        if(proposing || applying) {
          assertApprovedPlan(cohort.plan)
          validateTransition(cohort,change)
          if(cohort.planRevision!==cohort.plan.revision || (pending && (
            pending.baseCohortRevision!==cohort.revision || pending.basePlanRevision!==cohort.plan.revision ||
            pending.proposedById!==cohort.plan.supervisorId || pending.previousCohortStatus!==cohort.status ||
            pending.previousScheduledStartAt?.getTime()!==cohort.scheduledStartAt?.getTime()
          ))) throw new CohortError('تغيرت الخطة أو الدفعة أو الموعد منذ المراجعة',409)
        }
        let proposalId:string
        if(proposing){
          const row=await tx.learningCohortAmendment.create({data:{
            cohortId:cohort.id,pendingSlot:cohort.id,baseCohortRevision:cohort.revision,basePlanRevision:cohort.plan.revision,
            lifecycleChange:change,previousCohortStatus:cohort.status,previousScheduledStartAt:cohort.scheduledStartAt,
            previousTitle:cohort.title,title:cohort.title,previousMinimum:cohort.minimumStudents,minimumStudents:cohort.minimumStudents,
            previousMaximum:cohort.maximumStudents,maximumStudents:cohort.maximumStudents,proposedById:actor.id,proposedByName:actor.name,reason:input.reason,
          }})
          proposalId=row.id
        }else{
          proposalId=pending!.id
          const claim=await tx.learningCohortAmendment.updateMany({where:{id:proposalId,cohortId:cohort.id,status:'PENDING',lifecycleChange:change},
            data:{status:input.decision,decidedAt:new Date(),decidedById:actor.id,decidedByName:actor.name,decisionReason:input.reason,pendingSlot:null}})
          if(claim.count!==1) throw new CohortError('سبق البتّ في الاقتراح',409)
          if(applying){
            const data=await lifecycleData(tx,cohort,change)
            const updated=await tx.learningCohort.updateMany({where:{id:cohort.id,revision:input.revision,activatedAt:null,status:cohort.status,planRevision:cohort.plan.revision},data:{...data,revision:{increment:1}}})
            if(updated.count!==1) throw new CohortError('تغيرت الدفعة؛ حدّث الصفحة',409)
          }
        }
        const decision=proposing?'PROPOSED':input.decision
        const status=applying?(change==='CANCEL'?'CANCELLED':'COLLECTING'):cohort.status
        await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,action:'LEARNING_COHORT_AMENDMENT_'+decision,entity:'LearningCohort',entityId:cohort.id,
          details:JSON.stringify({programId:cohort.programId,proposalId,action:change==='CANCEL'?'cancel':'postpone',previousStatus:cohort.status,status,from:cohort.scheduledStartAt,
            to:applying && change==='POSTPONE'?null:cohort.scheduledStartAt,previousRevision:cohort.revision,nextRevision:cohort.revision+(applying?1:0),
            proposalCohortRevision:pending?.baseCohortRevision??cohort.revision,proposalPlanRevision:pending?.basePlanRevision??cohort.plan.revision,applied:applying,reason:input.reason})}})
        const operation=change==='CANCEL'?'إلغاء الدفعة':'تأجيل الدفعة'
        const notice={PROPOSED:'اقتراح',APPROVED:'اعتماد اقتراح',RETURNED:'إعادة اقتراح',REJECTED:'رفض اقتراح'}[decision]+' '+operation
        await notifyLearningStaff(tx,cohort.plan.supervisorId,notice,'برنامج «'+cohort.plan.program.titleAr+'» / دفعة «'+cohort.title+'». راجع ملف الدفعة.')
        return tx.learningCohort.findUniqueOrThrow({where:{id:cohort.id}})
      }
      if (input.action === 'proposeAmendment' || input.action === 'decideAmendment') {
        const propose = input.action === 'proposeAmendment'
        if ((propose && actor.role !== 'SUPERVISOR') || (!propose && actor.role !== 'ADMIN')) throw new CohortError('الإجراء غير مسموح', 403)
        if (cohort.revision !== input.revision) throw new CohortError('تغيرت الدفعة؛ حدّث الصفحة', 409)
        if (input.action === 'decideAmendment' && !pending) throw new CohortError('الاقتراح غير موجود', 404)
        if (pending && pending.status !== 'PENDING') throw new CohortError('سبق البتّ في الاقتراح', 409)
        const applies = input.action === 'decideAmendment' && input.decision === 'APPROVED'
        // Stale proposals can still be closed or returned. They can never change the cohort.
        if (propose || applies) {
          assertApprovedPlan(cohort.plan)
          if (cohort.activatedAt || cohort.status !== 'COLLECTING' || cohort.planRevision !== cohort.plan.revision) throw new CohortError('يلزم أن تكون الدفعة قيد التجميع ومرجع خطتها معتمدًا وحديثًا', 409)
          if (pending && (pending.baseCohortRevision !== cohort.revision || pending.basePlanRevision !== cohort.plan.revision || pending.proposedById !== cohort.plan.supervisorId)) throw new CohortError('تغيرت الخطة أو الدفعة منذ تقديم الاقتراح', 409)
          const next = input.action === 'proposeAmendment' ? input : pending!
          if ((next.minimumStudents !== null) !== (cohort.startPolicy === 'MINIMUM')) throw new CohortError('الحد الأدنى يجب أن يطابق سياسة بدء الدفعة', 400)
          if (next.maximumStudents !== null && (next.maximumStudents < (next.minimumStudents ?? 1) || next.maximumStudents < cohort.members.length + cohort.waitingRegistrations.length)) throw new CohortError('الحد الأعلى لا يغطي الحد الأدنى أو الطلاب المرتبطين بالدفعة', 409)
          if (next.title === cohort.title && next.minimumStudents === cohort.minimumStudents && next.maximumStudents === cohort.maximumStudents) throw new CohortError('لم تتغير بيانات الدفعة', 400)
        }
        const before = {title:cohort.title,minimumStudents:cohort.minimumStudents,maximumStudents:cohort.maximumStudents}
        let notice: string
        let proposalId: string
        let proposed: typeof before
        if (input.action === 'proposeAmendment') {
          proposed = { title:input.title, minimumStudents:input.minimumStudents, maximumStudents:input.maximumStudents }
          const created = await tx.learningCohortAmendment.create({ data: {
            cohortId: cohort.id, pendingSlot:cohort.id, baseCohortRevision:cohort.revision, basePlanRevision:cohort.plan.revision,
            previousTitle:before.title,previousMinimum:before.minimumStudents,previousMaximum:before.maximumStudents,
            ...proposed, proposedById:actor.id,proposedByName:actor.name,reason:input.reason,
          } })
          proposalId=created.id
          notice='اقتراح تعديل بيانات الدفعة'
        } else {
          const row = pending!
          proposalId = row.id
          proposed = { title:row.title, minimumStudents:row.minimumStudents, maximumStudents:row.maximumStudents }
          const claimed = await tx.learningCohortAmendment.updateMany({where:{id:row.id,cohortId:cohort.id,status:'PENDING'},data:{status:input.decision,decidedAt:new Date(),decidedById:actor.id,decidedByName:actor.name,decisionReason:input.reason,pendingSlot:null}})
          if (claimed.count!==1) throw new CohortError('سبق البتّ في الاقتراح',409)
          if (applies) {
            const changed = await tx.learningCohort.updateMany({where:{id:cohort.id,revision:row.baseCohortRevision,status:'COLLECTING',activatedAt:null,planRevision:row.basePlanRevision},data:{...proposed,revision:{increment:1}}})
            if (changed.count!==1) throw new CohortError('تغيرت الدفعة منذ تقديم الاقتراح',409)
          }
          notice = {APPROVED:'اعتماد تعديل الدفعة',RETURNED:'إعادة اقتراح الدفعة للتعديل',REJECTED:'رفض اقتراح تعديل الدفعة'}[input.decision]
        }
        await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,action:'LEARNING_COHORT_AMENDMENT_'+(input.action==='proposeAmendment'?'PROPOSED':input.decision),entity:'LearningCohort',entityId:cohort.id,details:JSON.stringify({programId:cohort.programId,proposalId,proposalCohortRevision:pending?.baseCohortRevision??cohort.revision,proposalPlanRevision:pending?.basePlanRevision??cohort.plan.revision,before,proposed,applied:applies,reason:input.reason})}})
        let minimumReached = false
        // Put the threshold transition in the existing decision notice, not a
        // second delivery. Count eligible students, never just occupied seats.
        const nextMinimum = proposed.minimumStudents
        if (applies && nextMinimum !== null && before.minimumStudents !== null && nextMinimum < before.minimumStudents
          && cohort.members.length + cohort.waitingRegistrations.length >= nextMinimum) {
          const active = await eligibleCohortEnrollmentIds(tx, cohort.programId, cohort.members.map(row => row.enrollment), new Date())
          const waiting = await eligibleWaitingAdmissions(tx, cohort.programId, cohort.waitingRegistrations)
          const eligible = active.size + waiting.size
          minimumReached = eligible >= nextMinimum && eligible < before.minimumStudents
        }
        const thresholdNote = minimumReached ? ' اكتمل الحد الأدنى للدفعة بعد اعتماد هذا التعديل.' : ''
        await notifyLearningStaff(tx, cohort.plan.supervisorId, notice,
          'برنامج «' + cohort.plan.program.titleAr + '» / دفعة «' + (applies ? proposed.title : cohort.title) + '».'
          + thresholdNote + ' راجع القرار في ملف الدفعة.')
        return tx.learningCohort.findUniqueOrThrow({where:{id:cohort.id}})
      }
      if ((input.action === 'refund' || input.action === 'transfer' || input.action === 'defer') && actor.role !== 'ADMIN') {
        throw new CohortError('هذا الإجراء المالي من صلاحيات الإدارة فقط', 403)
      }
      // Refund alone may continue to its strict individual pre-study proof.
      // Every other mutation of a launched cohort remains prohibited.
      if (cohort.activatedAt && input.action !== 'refund') {
        throw new CohortError('بدأت الدراسة؛ لا يجوز إعادة الدفعة إلى التجميع أو إلغاؤها', 409)
      }
      if (cohort.revision !== input.revision) throw new CohortError('تغيرت الدفعة؛ حدّث الصفحة', 409)
      if (!canActOnCohort(actor, cohort.plan.supervisorId, cohort.status, input.action)) throw new CohortError('الإجراء غير مسموح', 403)
      const now = new Date()
      let data: { status?: typeof cohort.status; scheduledStartAt?: Date | null } & Partial<ReturnType<typeof snapshot>> = {}
      let notice: string | null = null
      const assertRefundClear = async (userId: string) => {
        if ((await cohortRefundBlockedUsers(tx, cohort.programId, [userId])).has(userId)) throw new CohortError('يوجد طلب استرداد سارٍ لهذا الطالب في البرنامج؛ لا يمكن إعادة الحجز أو النقل أو التأجيل قبل تسويته', 409)
      }
      if(input.action==='addWaiting'||input.action==='removeWaiting'){
        if(input.action==='addWaiting'){
          assertApprovedPlan(cohort.plan)
          if(!cohort.plan.deferredEnrollmentEnabled||cohort.planRevision!==cohort.plan.revision||cohort.members.length)throw new CohortError('استخدم دفعة مخصصة للتسجيل المؤجل وخطة معتمدة حديثة',409)
          if(cohort.maximumStudents!==null&&cohort.waitingRegistrations.length>=cohort.maximumStudents)throw new CohortError('اكتمل الحد الأقصى للدفعة',409)
          let row=await tx.learningWaitingRegistration.findUnique({where:{admissionId:input.admissionId}})
          if(!row){
            const prePlanApp = await tx.admissionApplication.findFirst({
              where: { id: input.admissionId, programId: cohort.programId, status: 'AWAITING_TUITION', studyModeChoice: 'HUMAN_LECTURER', userId: { not: null } },
              select: { id: true, userId: true, programId: true },
            })
            if(!prePlanApp || !prePlanApp.userId || !prePlanApp.programId)throw new CohortError('تسجيل الانتظار غير مؤهل أو مرتبط بدفعة أخرى',409)
            if(!await readWaitingEligibility(tx,prePlanApp.id,prePlanApp.userId,prePlanApp.programId))throw new CohortError('تسجيل الانتظار غير مؤهل أو مرتبط بدفعة أخرى',409)
            row = await tx.learningWaitingRegistration.create({
              data: { admissionId: prePlanApp.id, userId: prePlanApp.userId, programId: prePlanApp.programId, cohortId: cohort.id },
            })
          } else {
            if(row.programId!==cohort.programId||row.activatedAt||row.releasedAt||row.cohortId||!await readWaitingEligibility(tx,row.admissionId,row.userId,row.programId))throw new CohortError('تسجيل الانتظار غير مؤهل أو مرتبط بدفعة أخرى',409)
            const changed=await tx.learningWaitingRegistration.updateMany({where:{admissionId:row.admissionId,activatedAt:null,releasedAt:null,cohortId:null},data:{cohortId:cohort.id}})
            if(changed.count!==1)throw new CohortError('تغير تسجيل الانتظار',409)
          }
          await tx.learningCohortWaitingHistory.upsert({
            where: { cohortId_admissionId: { cohortId: cohort.id, admissionId: row.admissionId } },
            create: { cohortId: cohort.id, admissionId: row.admissionId, releasedAt: null },
            update: { releasedAt: null },
          })
          if (cohort.minimumStudents !== null) {
            const before = (await eligibleWaitingAdmissions(tx, cohort.programId, cohort.waitingRegistrations)).size
            if (before < cohort.minimumStudents && before + 1 >= cohort.minimumStudents) notice = 'اكتمل الحد الأدنى للدفعة'
          }
        }else{
          const changed=await tx.learningWaitingRegistration.updateMany({where:{admissionId:input.admissionId,cohortId:cohort.id,activatedAt:null,releasedAt:null},data:{cohortId:null}})
          if(changed.count!==1)throw new CohortError('تسجيل الانتظار غير موجود في الدفعة',404)
          await tx.learningCohortWaitingHistory.upsert({
            where: { cohortId_admissionId: { cohortId: cohort.id, admissionId: input.admissionId } },
            create: { cohortId: cohort.id, admissionId: input.admissionId, releasedAt: now },
            update: { releasedAt: now },
          })
        }
      } else if (input.action === 'add') {
        if(cohort.waitingRegistrations.length)throw new CohortError('لا تخلط التسجيلات النشطة مع تسجيلات الانتظار',409)
        assertApprovedPlan(cohort.plan)
        if (cohort.planRevision !== cohort.plan.revision) throw new CohortError('حدّث مرجع الخطة أولًا', 409)
        if (cohort.maximumStudents !== null && cohort.members.length >= cohort.maximumStudents) throw new CohortError('اكتمل الحد الأقصى للدفعة', 409)
        const enrollment = await tx.enrollment.findUnique({ where: { id: input.enrollmentId }, select: enrollmentSelect })
        if (!enrollment || !eligibleCohortRegistration(enrollment, cohort.programId, now)) throw new CohortError('التسجيل غير مؤهل لهذه الدفعة', 400)
        await assertRefundClear(enrollment.userId)
        if ((await cohortPaidRefundBlockedEnrollments(tx, cohort.programId, [enrollment])).has(enrollment.id)) throw new CohortError('يلزم إثبات ترتيب مالي جديد بعد صرف الاسترداد', 409)
        if (await tx.learningCohortMember.findFirst({ where: { enrollmentId: enrollment.id, releasedAt: null }, select: { id: true } })) throw new CohortError('التسجيل مضاف إلى دفعة بالفعل', 409)
        await tx.learningCohortMember.upsert({ where: { cohortId_enrollmentId: { cohortId: cohort.id, enrollmentId: enrollment.id } }, create: { cohortId: cohort.id, enrollmentId: enrollment.id }, update: { releasedAt: null } })
        const before = cohort.members.filter(m => eligibleCohortRegistration(m.enrollment, cohort.programId, now)).length
        if (cohort.minimumStudents !== null && before < cohort.minimumStudents && before + 1 >= cohort.minimumStudents) notice = 'اكتمل الحد الأدنى للدفعة'
      } else if (input.action === 'remove') {
        // FIN-03: removal is operational only — it unlinks the member and
        // settles no refund. A refund is a separate explicit `refund`
        // request, so an unverified amount is never shown as a confirmed
        // due amount here.
        const result = await tx.learningCohortMember.updateMany({ where: { cohortId: cohort.id, enrollmentId: input.enrollmentId, releasedAt: null }, data: { releasedAt: now } })
        if (result.count !== 1) throw new CohortError('التسجيل غير موجود في الدفعة', 404)
      } else if (input.action === 'transfer') {
        if (actor.role !== 'ADMIN') throw new CohortError('النقل من صلاحيات الإدارة', 403)
        if (input.targetCohortId === cohort.id) throw new CohortError('الدفعة المستهدفة هي نفس الدفعة', 400)
        const target = await tx.learningCohort.findFirst({
          where: { id: input.targetCohortId, programId: cohort.programId },
          include: { plan: { include: planInclude }, members: { where: { releasedAt: null }, select: { enrollmentId: true } }, waitingRegistrations: { where: { activatedAt: null, releasedAt: null }, select: { admissionId: true, userId: true, programId: true } } },
        })
        if (!target) throw new CohortError('الدفعة المستهدفة غير موجودة', 404)
        const targetOccupiedCount = target.members.length + target.waitingRegistrations.length
        // A transfer can reach the destination threshold just like an addition.
        // Count only eligible people, not every occupied seat.
        const threshold = target.minimumStudents !== null && targetOccupiedCount + 1 >= target.minimumStudents
          ? target.minimumStudents : null
        let reachedMinimum = false

        if (input.admissionId) {
          const waitingRecord = await tx.learningWaitingRegistration.findFirst({
            where: { admissionId: input.admissionId, cohortId: cohort.id, programId: cohort.programId, activatedAt: null, releasedAt: null },
            select: { admissionId: true, userId: true },
          })
          if (!waitingRecord) throw new CohortError('تسجيل الانتظار غير موجود في الدفعة', 404)
          await assertRefundClear(waitingRecord.userId)
          const finance = await readAdmissionFinance(tx, { admissionId: waitingRecord.admissionId, userId: waitingRecord.userId, programId: cohort.programId })
          if (!finance) throw new CohortError('طلب القبول غير موجود', 404)
          const gate = canTransfer({
            target: { activatedAt: target.activatedAt, status: target.status, maximumStudents: target.maximumStudents, memberCount: targetOccupiedCount },
            hasArrangement: hasActivePaymentArrangement(finance),
          })
          if (!gate.ok) throw new CohortError(transferBlockMessages[gate.reason], 409)
          assertApprovedPlan(target.plan)
          if (!target.plan.deferredEnrollmentEnabled || target.planRevision !== target.plan.revision) throw new CohortError('حدّث مرجع الخطة وفعّل التسجيل المؤجل للدفعة المستهدفة أولًا', 409)
          if (target.members.length) throw new CohortError('لا تخلط تسجيلات الانتظار مع التسجيلات النشطة', 409)
          if (!await readWaitingEligibility(tx, waitingRecord.admissionId, waitingRecord.userId, cohort.programId)) throw new CohortError('تسجيل الانتظار غير مؤهل للنقل حاليًا', 409)
          if (threshold !== null) {
            const before = await eligibleWaitingAdmissions(tx, target.programId, target.waitingRegistrations)
            reachedMinimum = before.size + 1 === threshold
          }
          const moved = await tx.learningWaitingRegistration.updateMany({
            where: { admissionId: waitingRecord.admissionId, cohortId: cohort.id, activatedAt: null, releasedAt: null },
            data: { cohortId: target.id },
          })
          if (moved.count !== 1) throw new CohortError('تغير تسجيل الانتظار؛ حدّث الصفحة', 409)
          await tx.learningCohortWaitingHistory.upsert({
            where: { cohortId_admissionId: { cohortId: cohort.id, admissionId: waitingRecord.admissionId } },
            create: { cohortId: cohort.id, admissionId: waitingRecord.admissionId, releasedAt: now },
            update: { releasedAt: now },
          })
          await tx.learningCohortWaitingHistory.upsert({
            where: { cohortId_admissionId: { cohortId: target.id, admissionId: waitingRecord.admissionId } },
            create: { cohortId: target.id, admissionId: waitingRecord.admissionId, releasedAt: null },
            update: { releasedAt: null },
          })
          const targetBumped = await tx.learningCohort.updateMany({ where: { id: target.id, revision: target.revision }, data: { revision: { increment: 1 } } })
          if (targetBumped.count !== 1) throw new CohortError('تغيرت الدفعة المستهدفة؛ حدّث الصفحة', 409)
          const feeInvoice = await issueCohortFeeInvoice(tx, {
            userId: waitingRecord.userId,
            enrollmentId: null,
            purpose: 'COHORT_TRANSFER_FEE',
            description: `رسوم نقل دفعة: ${cohort.title} ← ${target.title}`,
            amountCents: COHORT_TRANSFER_FEE_CENTS,
          })
          await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'LEARNING_COHORT_MEMBER_TRANSFERRED', entity: 'LearningCohort', entityId: target.id, details: JSON.stringify({ programId: cohort.programId, admissionId: waitingRecord.admissionId, fromCohortId: cohort.id, toCohortId: target.id, feeCents: COHORT_TRANSFER_FEE_CENTS, feeCurrency: 'USD', feePaymentId: feeInvoice.id, feeInvoiceNo: feeInvoice.invoiceNo, reason: input.reason }) } })
          transfer = { targetCohortId: target.id, feeCents: COHORT_TRANSFER_FEE_CENTS, feeCurrency: 'USD', feePaymentId: feeInvoice.id, feeInvoiceNo: feeInvoice.invoiceNo, admissionId: waitingRecord.admissionId }
          notice = 'نقل طالب انتظار إلى دفعة أخرى'
        } else {
          const enrollmentId = input.enrollmentId!
          const member = cohort.members.find(m => m.enrollmentId === enrollmentId)
          if (!member) throw new CohortError('التسجيل غير موجود في الدفعة', 404)
          const memberEnrollment = await tx.enrollment.findUnique({ where: { id: enrollmentId }, select: { id: true, userId: true, programId: true } })
          if (!memberEnrollment) throw new CohortError('التسجيل غير موجود', 404)
          await assertRefundClear(memberEnrollment.userId)
          const finance = await readCohortMemberFinance(tx, { userId: memberEnrollment.userId, programId: memberEnrollment.programId, enrollmentId: memberEnrollment.id })
          const gate = canTransfer({
            target: { activatedAt: target.activatedAt, status: target.status, maximumStudents: target.maximumStudents, memberCount: targetOccupiedCount },
            hasArrangement: hasActivePaymentArrangement(finance),
          })
          if (!gate.ok) throw new CohortError(transferBlockMessages[gate.reason], 409)
          assertApprovedPlan(target.plan)
          if (target.planRevision !== target.plan.revision) throw new CohortError('حدّث مرجع الخطة أولًا', 409)
          if (target.waitingRegistrations.length) throw new CohortError('لا تخلط التسجيلات النشطة مع تسجيلات الانتظار', 409)
          const enrollment = await tx.enrollment.findUnique({ where: { id: enrollmentId }, select: enrollmentSelect })
          if (!enrollment || !eligibleCohortRegistration(enrollment, cohort.programId, now)) throw new CohortError('التسجيل غير مؤهل لهذه الدفعة', 400)
          if (await tx.learningCohortMember.findFirst({ where: { cohortId: target.id, enrollmentId: enrollment.id, releasedAt: null }, select: { id: true } })) throw new CohortError('التسجيل مضاف إلى الدفعة المستهدفة بالفعل', 409)
          if (threshold !== null) {
            const existing = target.members.length ? await tx.enrollment.findMany({
              where: { id: { in: target.members.map(row => row.enrollmentId) } }, select: enrollmentSelect,
            }) : []
            const after = await eligibleCohortEnrollmentIds(tx, target.programId, [...existing, enrollment], now)
            reachedMinimum = after.size === threshold && after.has(enrollment.id)
          }
          const released = await tx.learningCohortMember.updateMany({ where: { cohortId: cohort.id, enrollmentId: enrollment.id, releasedAt: null }, data: { releasedAt: now } })
          if (released.count !== 1) throw new CohortError('التسجيل غير موجود في الدفعة', 404)
          await tx.learningCohortMember.upsert({ where: { cohortId_enrollmentId: { cohortId: target.id, enrollmentId: enrollment.id } }, create: { cohortId: target.id, enrollmentId: enrollment.id }, update: { releasedAt: null } })
          const targetBumped = await tx.learningCohort.updateMany({ where: { id: target.id, revision: target.revision }, data: { revision: { increment: 1 } } })
          if (targetBumped.count !== 1) throw new CohortError('تغيرت الدفعة المستهدفة؛ حدّث الصفحة', 409)
          const feeInvoice = await issueCohortFeeInvoice(tx, {
            userId: memberEnrollment.userId,
            enrollmentId: memberEnrollment.id,
            purpose: 'COHORT_TRANSFER_FEE',
            description: `رسوم نقل دفعة: ${cohort.title} ← ${target.title}`,
            amountCents: COHORT_TRANSFER_FEE_CENTS,
          })
          await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'LEARNING_COHORT_MEMBER_TRANSFERRED', entity: 'LearningCohort', entityId: target.id, details: JSON.stringify({ programId: cohort.programId, enrollmentId: enrollment.id, fromCohortId: cohort.id, toCohortId: target.id, feeCents: COHORT_TRANSFER_FEE_CENTS, feeCurrency: 'USD', feePaymentId: feeInvoice.id, feeInvoiceNo: feeInvoice.invoiceNo, reason: input.reason }) } })
          transfer = { targetCohortId: target.id, feeCents: COHORT_TRANSFER_FEE_CENTS, feeCurrency: 'USD', feePaymentId: feeInvoice.id, feeInvoiceNo: feeInvoice.invoiceNo, enrollmentId: enrollment.id }
          notice = 'نقل طالب إلى دفعة أخرى'
        }
        // Use the same in-app notice, in the same serializable transaction as
        // the destination revision update, so a failed or stale move can't alert.
        if (reachedMinimum) await notifyLearningStaff(tx, target.plan.supervisorId, 'اكتمل الحد الأدنى للدفعة',
          'برنامج «' + target.plan.program.titleAr + '» — دفعة «' + target.title + '». راجع الوضع الحالي في لوحة الخطط والدفعات.')
      } else if (input.action === 'defer') {
        if (actor.role !== 'ADMIN') throw new CohortError('التأجيل من صلاحيات الإدارة', 403)
        const recordDeferral = async (userId: string, origin: { enrollmentId: string } | { admissionId: string }) => {
          const free = await reserveFirstIndividualChange(tx, userId)
          const invoice = free ? null : await issueCohortFeeInvoice(tx, {
            userId, enrollmentId: 'enrollmentId' in origin ? origin.enrollmentId : null,
            purpose: 'COHORT_DEFERRAL_FEE', description: `رسوم تأجيل دفعة: ${cohort.title}`, amountCents: COHORT_DEFERRAL_FEE_CENTS,
          })
          const result = { ...origin, feeCents: invoice?.amountCents ?? 0, feeCurrency: 'USD', feePaymentId: invoice?.id ?? null, feeInvoiceNo: invoice?.invoiceNo ?? null }
          await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'LEARNING_COHORT_MEMBER_DEFERRED', entity: 'LearningCohort', entityId: cohort.id, details: JSON.stringify({ programId: cohort.programId, userId, ...result, reason: input.reason }) } })
          return result
        }
        if (input.admissionId) {
          const waitingRecord = await tx.learningWaitingRegistration.findFirst({
            where: { admissionId: input.admissionId, cohortId: cohort.id, programId: cohort.programId, activatedAt: null, releasedAt: null },
            select: { admissionId: true, userId: true },
          })
          if (!waitingRecord) throw new CohortError('تسجيل الانتظار غير موجود في الدفعة', 404)
          await assertRefundClear(waitingRecord.userId)
          const finance = await readAdmissionFinance(tx, { admissionId: waitingRecord.admissionId, userId: waitingRecord.userId, programId: cohort.programId })
          if (!finance) throw new CohortError('طلب القبول غير موجود', 404)
          const gate = canDefer({ hasArrangement: hasActivePaymentArrangement(finance) })
          if (!gate.ok) throw new CohortError('التأجيل يتطلب ترتيباً مالياً سارياً (دفع المبلغ المتفق عليه أو تقسيط نشط أو منحة)', 409)
          const released = await tx.learningWaitingRegistration.updateMany({
            where: { admissionId: waitingRecord.admissionId, cohortId: cohort.id, activatedAt: null, releasedAt: null },
            data: { cohortId: null },
          })
          if (released.count !== 1) throw new CohortError('تسجيل الانتظار غير موجود في الدفعة', 404)
          await tx.learningCohortWaitingHistory.upsert({
            where: { cohortId_admissionId: { cohortId: cohort.id, admissionId: waitingRecord.admissionId } },
            create: { cohortId: cohort.id, admissionId: waitingRecord.admissionId, releasedAt: now },
            update: { releasedAt: now },
          })
          deferral = await recordDeferral(waitingRecord.userId, { admissionId: waitingRecord.admissionId })
          notice = 'تأجيل طالب انتظار إلى دفعة لاحقة'
        } else {
          const enrollmentId = input.enrollmentId!
          const member = cohort.members.find(m => m.enrollmentId === enrollmentId)
          if (!member) throw new CohortError('التسجيل غير موجود في الدفعة', 404)
          const memberEnrollment = await tx.enrollment.findUnique({ where: { id: enrollmentId }, select: { id: true, userId: true, programId: true } })
          if (!memberEnrollment) throw new CohortError('التسجيل غير موجود', 404)
          await assertRefundClear(memberEnrollment.userId)
          const finance = await readCohortMemberFinance(tx, { userId: memberEnrollment.userId, programId: memberEnrollment.programId, enrollmentId: memberEnrollment.id })
          const gate = canDefer({ hasArrangement: hasActivePaymentArrangement(finance) })
          if (!gate.ok) throw new CohortError('التأجيل يتطلب ترتيباً مالياً سارياً (دفع المبلغ المتفق عليه أو تقسيط نشط أو منحة)', 409)
          const released = await tx.learningCohortMember.updateMany({ where: { cohortId: cohort.id, enrollmentId: memberEnrollment.id, releasedAt: null }, data: { releasedAt: now } })
          if (released.count !== 1) throw new CohortError('التسجيل غير موجود في الدفعة', 404)
          deferral = await recordDeferral(memberEnrollment.userId, { enrollmentId: memberEnrollment.id })
          notice = 'تأجيل طالب إلى دفعة لاحقة'
        }
      } else if (input.action === 'refund') {
        // FIN-03: explicit refund request separated from operational removal/cancellation.
        // Supports pre-study registrations (`enrollmentId`) and
        // pre-launch waiting registrations without any Enrollment (`admissionId`),
        // whether the waiting link is still active or historically recorded
        // before removeWaiting / defer / cancel.
        // Deduplication is enforced atomically in PostgreSQL via
        // LearningCohortRefundPaymentClaim.paymentId (@unique), preventing
        // double-refund across cohort transfers and under concurrent requests.
        if (actor.role !== 'ADMIN') throw new CohortError('الاسترداد من صلاحيات الإدارة', 403)
        let targetUserId: string
        let resolvedEnrollmentId: string | null = null
        let resolvedAdmissionId: string | null = null
        let finance: Awaited<ReturnType<typeof readCohortMemberFinance>>

        const refundWaitingHistory = (admissionId: string) => tx.learningCohortWaitingHistory.findUnique({
          where: { cohortId_admissionId: { cohortId: cohort.id, admissionId } },
          select: { releasedAt: true },
        })
        const releasedBeforeLaunch = (releasedAt: Date | null | undefined) =>
          !!releasedAt && (!cohort.activatedAt || releasedAt.getTime() <= cohort.activatedAt.getTime())
        const pendingEnrollment = (e: { status: string; academicStartedAt?: Date | null }) =>
          e.status === 'PENDING_PAYMENT' && !e.academicStartedAt
        const readWaitingRefund = async (waitingRecord: { admissionId: string; userId: string }, enrollment?: {
          id: string; status: string; admissionId: string | null; academicStartedAt: Date | null
        }) => {
          if (enrollment && pendingEnrollment(enrollment) && !enrollment.admissionId) {
            // Legacy enrollment has no FK. Only the canonical member-origin
            // proof plus the exact historical waiting admission may bind its
            // finances; include enrollment-only receipts, never write a FK.
            const legacyFinance = await readCohortMemberFinance(tx, {
              userId: waitingRecord.userId, programId: cohort.programId, enrollmentId: enrollment.id,
            })
            if (legacyFinance.admissionId !== waitingRecord.admissionId) throw new CohortError(refundAfterStudyError, 409)
            return legacyFinance
          }
          if (enrollment && !(exactHeldWaiting(enrollment, waitingRecord.admissionId) ||
              (pendingEnrollment(enrollment) && enrollment.admissionId === waitingRecord.admissionId))) {
            throw new CohortError(refundAfterStudyError, 409)
          }
          const result = await readAdmissionFinance(tx, {
            admissionId: waitingRecord.admissionId, userId: waitingRecord.userId, programId: cohort.programId,
            ...(enrollment ? { expectedEnrollmentId: enrollment.id } : {}), allowReleasedWaiting: true,
          })
          if (!result) throw new CohortError('طلب القبول غير موجود', 404)
          if (result.admissionId !== waitingRecord.admissionId) throw new CohortError(refundAfterStudyError, 409)
          return result
        }

        if (input.admissionId) {
          const waitingRecord = await tx.learningWaitingRegistration.findFirst({
            where: { admissionId: input.admissionId, programId: cohort.programId },
            select: { admissionId: true, userId: true, cohortId: true, activatedAt: true, releasedAt: true },
          })
          if (!waitingRecord) throw new CohortError('حجز الانتظار غير مرتبط بهذه الدفعة', 404)
          if (!refundIdentity || waitingRecord.userId !== refundIdentity.userId) throw new CohortError('تغير ربط التسجيل؛ حدّث الصفحة', 409)
          if (waitingRecord.activatedAt) throw new CohortError(refundAfterStudyError, 409)
          const history = await refundWaitingHistory(waitingRecord.admissionId)
          if (waitingRecord.cohortId !== cohort.id && !history) throw new CohortError('حجز الانتظار غير مرتبط بهذه الدفعة', 404)
          if (cohort.activatedAt && (waitingRecord.cohortId === cohort.id || !releasedBeforeLaunch(history?.releasedAt))) {
            throw new CohortError(refundAfterStudyError, 409)
          }
          const enrollments = await tx.enrollment.findMany({
            where: { userId: waitingRecord.userId, programId: cohort.programId },
            select: { id: true, status: true, admissionId: true, academicStartedAt: true }, take: 2,
          })
          if (enrollments.length > 1) throw new CohortError(refundAfterStudyError, 409)
          finance = await readWaitingRefund(waitingRecord, enrollments[0])
          targetUserId = waitingRecord.userId
          resolvedEnrollmentId = enrollments[0]?.id ?? null
          resolvedAdmissionId = waitingRecord.admissionId
        } else {
          const enrollmentId = input.enrollmentId!
          const memberEnrollment = await tx.enrollment.findUnique({ where: { id: enrollmentId }, select: { id: true, userId: true, programId: true, status: true, admissionId: true, academicStartedAt: true } })
          if (!memberEnrollment || memberEnrollment.programId !== cohort.programId) throw new CohortError('التسجيل غير موجود', 404)
          if (!refundIdentity || memberEnrollment.userId !== refundIdentity.userId) throw new CohortError('تغير ربط التسجيل؛ حدّث الصفحة', 409)
          const memberRecord = await tx.learningCohortMember.findFirst({ where: { cohortId: cohort.id, enrollmentId: memberEnrollment.id }, select: { id: true, releasedAt: true } })
          const waitingRecords = await tx.learningWaitingRegistration.findMany({
            where: {
              userId: memberEnrollment.userId, programId: cohort.programId,
              OR: [{ cohortId: cohort.id }, { cohortHistory: { some: { cohortId: cohort.id } } }],
            },
            select: { admissionId: true, userId: true, programId: true, cohortId: true, activatedAt: true, releasedAt: true }, take: 2,
          })
          if (waitingRecords.length > 1) throw new CohortError(refundAfterStudyError, 409)
          const waitingRecord = waitingRecords[0]
          if (!memberRecord && !waitingRecord) throw new CohortError('التسجيل غير مرتبط بهذه الدفعة', 404)
          if (memberEnrollment.academicStartedAt || (!pendingEnrollment(memberEnrollment) && !exactHeldWaiting(memberEnrollment, waitingRecord?.admissionId))) {
            throw new CohortError(refundAfterStudyError, 409)
          }
          targetUserId = memberEnrollment.userId
          resolvedEnrollmentId = memberEnrollment.id
          if (waitingRecord) {
            if (waitingRecord.activatedAt) throw new CohortError(refundAfterStudyError, 409)
            const history = await refundWaitingHistory(waitingRecord.admissionId)
            if (cohort.activatedAt && (waitingRecord.cohortId === cohort.id || !releasedBeforeLaunch(history?.releasedAt))) {
              throw new CohortError(refundAfterStudyError, 409)
            }
            finance = await readWaitingRefund(waitingRecord, memberEnrollment)
            resolvedAdmissionId = waitingRecord.admissionId
          } else {
            if (cohort.activatedAt && !releasedBeforeLaunch(memberRecord?.releasedAt)) throw new CohortError(refundAfterStudyError, 409)
            finance = await readCohortMemberFinance(tx, {
              userId: memberEnrollment.userId, programId: memberEnrollment.programId, enrollmentId: memberEnrollment.id,
            })
            resolvedAdmissionId = finance.admissionId
            if (memberEnrollment.admissionId && memberEnrollment.admissionId !== finance.admissionId) throw new CohortError(refundAfterStudyError, 409)
          }
        }

        // Claim uniqueness alone does not cover a zero request in the
        // other route/cohort or a new receipt arriving after a pending request.
        if ((await cohortRefundBlockedUsers(tx, cohort.programId, [targetUserId])).has(targetUserId)) {
          throw new CohortError('يوجد طلب استرداد سارٍ لهذا الطالب في البرنامج؛ سوِّه أولًا', 409)
        }
        const paid = verifiedPaidTuitionCents(finance.availablePayments)
        if (paid.ok && paid.paidRows.length === 0 && finance.hasPaidRefundClaims) throw new CohortError('لا توجد مدفوعات جديدة قابلة للاسترداد', 409)
        if (!paid.ok) throw new CohortError(`تعذر تأكيد مبلغ الاسترداد: المدفوعات غير موثّقة (${paid.reason})`, 409)
        // All successful branches proved this individual never started. A
        // different student's cohort launch cannot consume this refund right.
        const dueCents = refundDueCents({ cohortStarted: false, paidTuitionCents: paid.cents })
        const dueByDate = dueCents > 0 ? refundDueBy(now) : null
        const dueBy = dueByDate ? dueByDate.toISOString() : undefined
        const paymentIds = paid.paidRows.map((row) => row.id)

        if (paymentIds.length > 0) {
          // Lock the underlying Payment rows in deterministic order so concurrent
          // refund requests across any cohorts serialize cleanly on the payment origin.
          const sortedIds = [...paymentIds].sort()
          await tx.$queryRaw`SELECT id FROM "Payment" WHERE id IN (${Prisma.join(sortedIds)}) ORDER BY id ASC FOR UPDATE`
          const claimed = await tx.learningCohortRefundPaymentClaim.findFirst({
            where: { paymentId: { in: sortedIds } },
            select: { paymentId: true, refundRequestId: true },
          })
          if (claimed) throw new CohortError('سبق تسجيل طلب استرداد لأصل الدفع نفسه؛ لا يجوز تكرار الاسترداد حتى بعد النقل بين الدفعات', 409)
        }

        const zeroClaimKey = paymentIds.length === 0
          ? `zero:${cohort.id}:${resolvedEnrollmentId ?? resolvedAdmissionId}`
          : null
        if (zeroClaimKey) {
          const existingZero = await tx.learningCohortRefundRequest.findUnique({
            where: { zeroClaimKey },
            select: { id: true },
          })
          if (existingZero) throw new CohortError('سبق تسجيل طلب استرداد لهذا التسجيل في هذه الدفعة', 409)
        }

        const refundRow = await tx.learningCohortRefundRequest.create({
          data: {
            cohortId: cohort.id,
            programId: cohort.programId,
            userId: targetUserId,
            enrollmentId: resolvedEnrollmentId,
            admissionId: resolvedAdmissionId,
            dueCents,
            currency: paid.currency,
            dueBy: dueByDate,
            status: 'REQUESTED',
            reason: input.reason,
            requestedById: actor.id,
            zeroClaimKey,
          },
          select: { id: true, status: true },
        })
        if (paid.paidRows.length > 0) {
          await tx.learningCohortRefundPaymentClaim.createMany({
            data: paid.paidRows.map((row) => ({
              refundRequestId: refundRow.id,
              paymentId: row.id,
              amountCents: row.amountCents,
              currency: row.currency,
            })),
          })
        }

        refund = {
          id: refundRow.id,
          dueCents,
          currency: paid.currency,
          status: refundRow.status,
          ...(dueBy ? { dueBy } : {}),
          ...(resolvedEnrollmentId ? { enrollmentId: resolvedEnrollmentId } : {}),
          ...(resolvedAdmissionId ? { admissionId: resolvedAdmissionId } : {}),
          paymentIds,
        }
        await tx.auditLog.create({
          data: {
            actorId: actor.id,
            actorName: actor.name,
            action: 'LEARNING_COHORT_REFUND_REQUESTED',
            entity: 'LearningCohort',
            entityId: cohort.id,
            details: JSON.stringify({
              refundRequestId: refundRow.id,
              programId: cohort.programId,
              ...(resolvedEnrollmentId ? { enrollmentId: resolvedEnrollmentId } : {}),
              ...(resolvedAdmissionId ? { admissionId: resolvedAdmissionId } : {}),
              paymentIds,
              dueCents,
              currency: paid.currency,
              ...(dueBy ? { dueBy } : {}),
              reason: input.reason,
            }),
          },
        })
        await notifyLearningStaff(tx, cohort.plan.supervisorId, 'طلب استرداد لطالب', 'برنامج «' + cohort.plan.program.titleAr + '» — دفعة «' + cohort.title + '». راجع حالة الطلب ضمن صلاحياتك.')
        // A refund does not change cohort membership or bump cohort revision.
        return tx.learningCohort.findUniqueOrThrow({ where: { id: cohort.id } })
      } else if (input.action === 'recommend' || input.action === 'approve') {
        const date = input.action === 'recommend' ? input.scheduledStartAt : cohort.scheduledStartAt
        if (!date) throw new CohortError('موعد البدء مطلوب', 400)
        let eligible = (await eligibleCohortEnrollmentIds(tx, cohort.programId, cohort.members.map(row => row.enrollment), now)).size
        for(const w of cohort.waitingRegistrations)if(w.programId===cohort.programId&&await readWaitingEligibility(tx,w.admissionId,w.userId,w.programId))eligible++
        const errors = cohortScheduleErrors(cohort, eligible, cohort.members.length+cohort.waitingRegistrations.length, date, { revision: cohort.plan.revision, status: cohort.plan.status, supervisorActive: supervisorActive(cohort.plan), programActive: cohort.plan.program.active }, now)
        if (errors.length) throw new CohortError('لم تكتمل شروط اعتماد الموعد', 409, errors)
        data = { status: input.action === 'recommend' ? 'RECOMMENDED' : 'SCHEDULE_APPROVED', scheduledStartAt: date }
        notice = input.action === 'recommend' ? 'موعد دفعة مقترح للاعتماد' : 'تم اعتماد موعد الدفعة التنظيمي'
      } else if (input.action === 'reopen' || input.action === 'cancel') {
        if(!input.reason) throw new CohortError('سبب التعديل مطلوب',400)
        data=await lifecycleData(tx,cohort,input.action==='reopen'?'POSTPONE':'CANCEL')
        notice=input.action==='reopen'?'إعادة الدفعة إلى التجميع':'إلغاء الدفعة التنظيمية'
      } else {
        assertApprovedPlan(cohort.plan)
        if (cohort.plan.maximumStudents !== null && cohort.members.length + cohort.waitingRegistrations.length > cohort.plan.maximumStudents) throw new CohortError('عدد الطلاب أكبر من الحد الجديد', 409)
        data = snapshot(cohort.plan)
      }
      const result = await tx.learningCohort.updateMany({ where: { id: cohort.id, revision: input.revision, status: cohort.status }, data: { ...data, revision: { increment: 1 } } })
      if (result.count !== 1) throw new CohortError('تغيرت الدفعة؛ حدّث الصفحة', 409)
      const dateDecision=input.action==='recommend'||input.action==='approve'
      const auditAction=input.action==='recommend'?'LEARNING_COHORT_START_RECOMMENDED'
        :input.action==='approve'?'LEARNING_COHORT_START_APPROVED':'LEARNING_COHORT_UPDATED'
      await tx.auditLog.create({ data: {
        actorId:actor.id,actorName:actor.name,action:auditAction,entity:'LearningCohort',entityId:cohort.id,
        details:JSON.stringify({
          action:input.action,previousStatus:cohort.status,previousRevision:cohort.revision,
          ...((input.action==='cancel'||input.action==='reopen')?
            {from:cohort.scheduledStartAt,to:input.action==='cancel'?cohort.scheduledStartAt:null,reason:input.reason,nextRevision:cohort.revision+1}:{}),
          ...(dateDecision?{from:cohort.scheduledStartAt,nextRevision:cohort.revision+1}:{}),
          ...('enrollmentId' in input ? { enrollmentId: input.enrollmentId } : {}),
          ...(refund ? { refund } : {}), ...(transfer ? { transfer } : {}), ...(deferral ? { deferral } : {}), ...data,
        }),
      } })
      if (notice) await notifyLearningStaff(tx, cohort.plan.supervisorId, notice, 'برنامج «' + cohort.plan.program.titleAr + '» — دفعة «' + cohort.title + '». راجع الوضع الحالي في لوحة الخطط والدفعات.')
      return tx.learningCohort.findUniqueOrThrow({ where: { id: cohort.id } })
    }, { isolationLevel: input.action === 'settleRefund' ? 'ReadCommitted' : 'Serializable' })
    return NextResponse.json({ cohort: updated, ...(refund ? { refund } : {}), ...(transfer ? { transfer } : {}), ...(deferral ? { deferral } : {}) })
  } catch (error) { return handle(error) }
}
