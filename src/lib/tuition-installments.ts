import {campusBoundPaymentOwnerWhere} from '@/lib/campus-record-scope'
import type {CampusBoundScope} from '@/lib/campus-read-binding'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { withoutPaidRefundClaims } from '@/lib/learning-cohort-refund-claims'
import { readExplicitAdmissionLedger, TuitionCollectionOriginConflict } from '@/lib/tuition-admission-ledger'
import { isHumanLecturerAdmission } from '@/lib/study-mode-choice'
import { admissionPaymentSettled, TUITION_PURPOSES, TUITION_PAYMENT_SELECT, tuitionPaidTotal, inferTotalTuition, roundMoney, isTuitionPayment, type TuitionPayment } from '@/lib/tuition-ledger'
export { TUITION_PURPOSES, TUITION_PAYMENT_SELECT, tuitionPaidTotal, inferTotalTuition, roundMoney } from '@/lib/tuition-ledger'

export interface TuitionPlanSummary {
  admissionId: string
  tuitionReferenceOnly?: boolean
  reference: string
  program: string
  totalTuition: number
  paidTuition: number
  remainingTuition: number
  halfRequired: number
  finalRequired: number
  firstSemesterAllowed: boolean
  secondSemesterAllowed: boolean
  appealStatus: string | null
  appealId: string | null
  approvedInitialAmount: number | null
  firstSemesterRequiredAmount: number | null
  finalRequiredAmount: number | null
  admissionStatus: string
  applicationFeePaid: boolean
  canRequestInstallmentAppeal: boolean
  installmentAppealBlockedReason: string | null
}

export interface TuitionCoverage {
  due: number
  covered: number
  ratio: number
}

function clampMoney(value: number, min: number, max: number) {
  const normalizedMax = Math.max(min, max)
  return roundMoney(Math.min(normalizedMax, Math.max(min, Number(value) || 0)))
}

function installmentThresholds(totalTuition: number, appeal?: { firstSemesterRequiredAmount?: number | null; finalRequiredAmount?: number | null } | null) {
  if (totalTuition <= 0) return { halfRequired: 0, finalRequired: 0 }
  const first = clampMoney(Math.max(totalTuition / 2, Number(appeal?.firstSemesterRequiredAmount ?? 0)), 0, totalTuition)
  const second = clampMoney(Math.max(first, Number(appeal?.finalRequiredAmount ?? totalTuition)), first, totalTuition)
  return { halfRequired: first, finalRequired: second }
}

const INSTALLMENT_APPEAL_ALLOWED_STATUSES = new Set(['AWAITING_TUITION', 'SUPERVISOR_ASSIGNED', 'THESIS'])

function applicationFeePaid(payments: TuitionPayment[]): boolean {
  return payments.some((p) => p.purpose === 'APPLICATION_FEE' && admissionPaymentSettled(p))
}

function installmentAppealEligibility(args: {
  admissionStatus: string
  applicationFeePaid: boolean
  remainingTuition: number
  appealStatus: string | null
}) {
  if (!args.applicationFeePaid) return { ok: false, reason: 'يتاح طلب تقسيط الرسوم بعد سداد رسوم التقديم وحجز المقعد أولاً.' }
  if (!INSTALLMENT_APPEAL_ALLOWED_STATUSES.has(args.admissionStatus)) return { ok: false, reason: 'يتاح طلب تقسيط الرسوم بعد موافقة الإدارة على الطلب وظهور فاتورة الرسوم الدراسية.' }
  if (args.remainingTuition <= 0) return { ok: false, reason: 'لا يوجد متبقٍ من الرسوم الدراسية لطلب تقسيطه.' }
  if (args.appealStatus === 'PENDING') return { ok: false, reason: 'يوجد طلب تقسيط قيد الدراسة بالفعل.' }
  if (args.appealStatus === 'APPROVED') return { ok: false, reason: 'يوجد طلب تقسيط معتمد بالفعل.' }
  return { ok: true, reason: null }
}

function uniquePayments(payments: TuitionPayment[]): TuitionPayment[] {
  const seen = new Set<string>()
  const result: TuitionPayment[] = []
  for (const payment of payments) {
    const key = payment.id || `${payment.purpose}:${payment.status}:${payment.amount}:${payment.originalAmount}:${payment.waivedAmount}:${result.length}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(payment)
  }
  return result
}

// Shared enrollment origin for both the cohort ledger and semester gates.
export const ENROLLMENT_FINANCE_PAYMENT_SELECT = {
  ...TUITION_PAYMENT_SELECT,
  admissionId: true,
  enrollmentId: true,
  currency: true,
  receiptNo: true,
  paidAt: true,
} as const

export class CohortFinanceOriginError extends Error {
  constructor() { super('COHORT_FINANCE_ORIGIN_UNVERIFIED') }
}

// The launch timestamp plus historical membership proves the original
// waiting registration even after a transfer or release. Return only its ID.
export function findEnrollmentWaitingActivationOrigins(
  tx: Prisma.TransactionClient,
  input: { userId: string; programId: string; enrollmentId: string; enrolledAt: Date },
) {
  return tx.learningWaitingRegistration.findMany({
    where: {
      userId: input.userId, programId: input.programId, activatedAt: input.enrolledAt,
      cohort: { is: { programId: input.programId, activatedAt: input.enrolledAt,
        members: { some: { enrollmentId: input.enrollmentId } } } },
    },
    select: { admissionId: true },
    take: 2,
  })
}

// Restored enrollment retains historical createdAt. The audited recovery
// binds this exact enrollment to the original admission before launch;
// after launch, the canonical academic start must match the same waiting row.
const RECOVERY_ACTION = 'LEARNING_HUMAN_WAITING_RECOVERED'
export async function findEnrollmentFinanceActivationOrigins(
  tx: Prisma.TransactionClient,
  input: { userId: string; programId: string; enrollmentId: string; admissionId: string | null; createdAt: Date; academicStartedAt: Date | null; status: string; studyMode: string | null; allowReleasedWaiting?: boolean },
): Promise<{ admissionId: string }[]> {
  const { userId, programId, enrollmentId, admissionId, createdAt, academicStartedAt, status, studyMode } = input
  const needsRecoveryEvidence = status === 'WAITING_HUMAN_COHORT' || academicStartedAt !== null
  // Existing rows without a direct admission link keep their historical origin.
  if (!needsRecoveryEvidence && admissionId === null) {
    return findEnrollmentWaitingActivationOrigins(tx, { userId, programId, enrollmentId, enrolledAt: createdAt })
  }
  if (!admissionId) throw new CohortFinanceOriginError()
  const logs = await tx.auditLog.findMany({
    where: { action: RECOVERY_ACTION, entity: 'AdmissionApplication', details: { contains: JSON.stringify(enrollmentId) } },
    select: { entityId: true, details: true },
  })
  let originalRecovery: any = null
  for (const log of logs) {
    let record: any
    try { record = JSON.parse(log.details || '{}') }
    catch { throw new CohortFinanceOriginError() }
    if (record.enrollmentId !== enrollmentId) continue
    if (!log.entityId || record.programId !== programId || record.userId !== userId ||
        record.admissionId !== log.entityId || log.entityId !== admissionId ||
        record.admissionEnrollmentLink !== 'Enrollment.admissionId' ||
        record.linkIdentity?.admissionId !== admissionId || record.linkIdentity?.enrollmentId !== enrollmentId ||
        record.linkIdentity?.userId !== userId || record.linkIdentity?.programId !== programId ||
        typeof record.enrollmentCreatedAt !== 'string' || new Date(record.enrollmentCreatedAt).getTime() !== createdAt.getTime()) throw new CohortFinanceOriginError()
    // Incomplete/replayed WAITING recovery is not proof of the original
    // ACTIVE→WAITING transition. Never take the newest partial audit.
    if (record.previousEnrollmentStatus === 'ACTIVE') {
      if (originalRecovery) throw new CohortFinanceOriginError()
      originalRecovery = record
    }
  }
  if (!needsRecoveryEvidence && logs.length === 0) {
    // New non-recovered enrollments may have the direct FK without an audit.
    // A historical waiting origin, if present, must agree with it.
    const origins = await findEnrollmentWaitingActivationOrigins(tx, { userId, programId, enrollmentId, enrolledAt: createdAt })
    if (origins.length > 1 || (origins.length && origins[0].admissionId !== admissionId)) throw new CohortFinanceOriginError()
    return [{ admissionId }]
  }
  if (!originalRecovery) {
    // A first-time cohort launch creates a new exact-FK enrollment with
    // createdAt and academicStartedAt equal to the actual cohort activation.
    // Unlike recovery of an older row, it has no recovery audit by design.
    // Require the canonical activation row and membership, not merely a
    // non-null timestamp or mode flag; existing recovered rows still need
    // their original ACTIVE→WAITING audit.
    if (logs.length === 0 && status !== 'WAITING_HUMAN_COHORT' &&
        studyMode === 'HUMAN_LECTURER' && academicStartedAt &&
        academicStartedAt.getTime() === createdAt.getTime()) {
      const [origins, app] = await Promise.all([
        findEnrollmentWaitingActivationOrigins(tx, { userId, programId, enrollmentId, enrolledAt: academicStartedAt }),
        tx.admissionApplication.findFirst({ where: { id: admissionId, userId, programId }, select: { programId: true, studyModeChoice: true, deferredStudyProgramId: true } }),
      ])
      if (origins.length === 1 && origins[0].admissionId === admissionId && isHumanLecturerAdmission(app)) return origins
    }
    throw new CohortFinanceOriginError()
  }
  const recordedWithoutNewWaitingRow = originalRecovery.waitingRegistrationCreated === false
  // A confirmed free human→AI switch starts the same recovered enrollment
  // without a cohort launch. Require the actual student decision, not a
  // mode guessed from the new academic start or the absence of a cohort.
  const switches = await tx.auditLog.findMany({
    where: { action: 'STUDY_MODE_SWITCHED_TO_AI', entity: 'AdmissionApplication', entityId: admissionId, actorId: userId },
    select: { details: true },
  })
  if (switches.length) {
    if (switches.length !== 1) throw new CohortFinanceOriginError()
    let decision: any
    try { decision = JSON.parse(switches[0].details || '{}') } catch { throw new CohortFinanceOriginError() }
    if (decision?.programId !== programId || decision.to !== 'AI_SELF_STUDY' ||
        !['HUMAN_LECTURER', 'DOCUMENTED_LEGACY_WAITING'].includes(decision.from) || decision.feeCents !== 0) throw new CohortFinanceOriginError()
    const app = await tx.admissionApplication.findFirst({
      where: { id: admissionId, userId, programId }, select: { studyModeChoice: true, studyModeSwitchedAt: true },
    })
    if (app?.studyModeChoice !== 'AI_SELF_STUDY' || !app.studyModeSwitchedAt) throw new CohortFinanceOriginError()
    const released = await tx.learningWaitingRegistration.findUnique({
      where: { admissionId }, select: { admissionId: true, userId: true, programId: true, activatedAt: true, releasedAt: true, cohortId: true },
    })
    if (released) {
      if (released.userId !== userId || released.programId !== programId || released.activatedAt !== null ||
          released.releasedAt === null || released.cohortId !== null) throw new CohortFinanceOriginError()
    } else if (!recordedWithoutNewWaitingRow || decision.previousCohortId !== null) {
      throw new CohortFinanceOriginError()
    }
    if (status === 'WAITING_HUMAN_COHORT') {
      if (academicStartedAt !== null) throw new CohortFinanceOriginError()
    } else if (!academicStartedAt || studyMode !== 'AI_SELF_STUDY' || app.studyModeSwitchedAt.getTime() > academicStartedAt.getTime()) {
      throw new CohortFinanceOriginError()
    }
    return [{ admissionId }]
  }
  if (studyMode === 'AI_SELF_STUDY') throw new CohortFinanceOriginError()
  if (status === 'WAITING_HUMAN_COHORT') {
    if (academicStartedAt !== null) throw new CohortFinanceOriginError()
    const waiting = await tx.learningWaitingRegistration.findFirst({
      where: { admissionId, userId, programId, activatedAt: null, releasedAt: null }, select: { admissionId: true },
    })
    if (waiting) return [waiting]
    // Refund callers may explicitly prove the same released, never-activated
    // registration after historical cohort membership has been verified.
    // Default eligibility/launch callers still reject a released seat.
    if (input.allowReleasedWaiting) {
      const released = await tx.learningWaitingRegistration.findUnique({
        where: { admissionId }, select: { admissionId: true, userId: true, programId: true, activatedAt: true, releasedAt: true },
      })
      if (released && released.admissionId === admissionId && released.userId === userId && released.programId === programId &&
          released.activatedAt === null && released.releasedAt !== null) return [{ admissionId }]
    }
    // Recovery explicitly supports the period before a learning plan exists;
    // no synthetic waiting row is needed for a proved financial origin.
    // A released/differently scoped row is not absence and must fail closed.
    if (recordedWithoutNewWaitingRow) {
      const existing = await tx.learningWaitingRegistration.findUnique({ where: { admissionId }, select: { admissionId: true } })
      const plan = await tx.programLearningPlan.findUnique({ where: { programId }, select: { programId: true } })
      if (!existing && !plan) return [{ admissionId }]
    }
    throw new CohortFinanceOriginError()
  }
  if (!academicStartedAt) throw new CohortFinanceOriginError()
  const activated = await findEnrollmentWaitingActivationOrigins(tx, { userId, programId, enrollmentId, enrolledAt: academicStartedAt })
  if (activated.length !== 1 || activated[0].admissionId !== admissionId) throw new CohortFinanceOriginError()
  return activated
}

// Take the same origin evidence for financial operations and read-only summaries.
export function linkedEnrollmentTuitionAdmissionIds(
  payments: readonly { purpose: string; admissionId: string | null }[],
  origins: readonly { admissionId: string }[],
): Set<string> {
  const ids = new Set(origins.map(row => row.admissionId))
  for (const row of payments) {
    if (row.admissionId && ['APPLICATION_FEE', ...TUITION_PURPOSES].includes(row.purpose)) ids.add(row.admissionId)
  }
  return ids
}

export async function resolveEnrollmentTuitionOrigin(
  tx: Prisma.TransactionClient,
  input: { userId: string; programId: string; enrollmentId?: string; bound?:{scope:CampusBoundScope;email:string}; allowReleasedWaiting?: boolean },
) {
  const enrollments = await tx.enrollment.findMany({
    where: { userId: input.userId, programId: input.programId, ...(input.enrollmentId ? { id: input.enrollmentId } : {}) },
    select: { id: true, createdAt: true, academicStartedAt: true, admissionId: true, status: true, studyMode: true },
    take: 2,
  })
  if (enrollments.length > 1 || (input.enrollmentId && enrollments.length !== 1)) throw new CohortFinanceOriginError()
  const enrollment = enrollments[0] ?? null
  if(input.bound && enrollment && !input.bound.scope.enrollmentIds.includes(enrollment.id))throw new CohortFinanceOriginError()
  const boundPayments=input.bound?campusBoundPaymentOwnerWhere(input.bound.scope,{id:input.userId,email:input.bound.email,role:input.bound.scope.role},input.programId):undefined
  // Never silently calculate a partial balance if the official origin
  // contains a cross-linked or no-longer-owned payment in the live DB.
  if(enrollment&&boundPayments&&await tx.payment.count({where:{enrollmentId:enrollment.id,NOT:boundPayments}}))throw new CohortFinanceOriginError()
  const enrollmentPayments = enrollment ? await tx.payment.findMany({
    where: { enrollmentId: enrollment.id,...(boundPayments?{AND:[boundPayments]}:{}) },
    select: ENROLLMENT_FINANCE_PAYMENT_SELECT,
  }) : []
  const origins = enrollment ? await findEnrollmentFinanceActivationOrigins(tx, {
    userId: input.userId, programId: input.programId, enrollmentId: enrollment.id, admissionId: enrollment.admissionId, createdAt: enrollment.createdAt, academicStartedAt: enrollment.academicStartedAt, status: enrollment.status, studyMode: enrollment.studyMode, allowReleasedWaiting: input.allowReleasedWaiting,
  }) : []
  const linkedIds = linkedEnrollmentTuitionAdmissionIds(enrollmentPayments, origins)
  if (linkedIds.size > 1) throw new CohortFinanceOriginError()
  const linkedId = [...linkedIds][0]
  if(input.bound&&linkedId&&!input.bound.scope.admissionIds.includes(linkedId))throw new CohortFinanceOriginError()
  if(input.bound&&enrollmentPayments.some(payment=>payment.admissionId!==null&&!input.bound!.scope.admissionIds.includes(payment.admissionId)))throw new CohortFinanceOriginError()
  const admissions = await tx.admissionApplication.findMany({
    where: { userId: input.userId, programId: input.programId, ...(linkedId ? { id: linkedId } : {}) },
    take: 2,
    include: {
      payments: {
        where: { OR: [{ enrollmentId: null }, ...(enrollment ? [{ enrollmentId: enrollment.id }] : [])],...(boundPayments?{AND:[boundPayments]}:{}) },
        select: ENROLLMENT_FINANCE_PAYMENT_SELECT,
      },
      ...(boundPayments?{_count:{select:{payments:{where:{NOT:boundPayments}}}}}:{}),
      programRef: { select: { price: true } },
    },
  })
  if (admissions.length > 1 || (linkedId && admissions.length !== 1)) throw new CohortFinanceOriginError()
  const admission = admissions[0] ?? null
  // Preserve the official origin ambiguity rule. Do not filter out
  // competing admissions by email first; a unique result must itself
  // still satisfy the captured ID and the portal's fresh email predicate.
  if(input.bound&&(!admission||!input.bound.scope.admissionIds.includes(admission.id)||
    admission.email!==input.bound.email||admission._count?.payments))throw new CohortFinanceOriginError()
  // A later application by itself does not prove the origin of an existing
  // registration. Retain the legacy single earlier application fallback.
  if (!linkedId && enrollment && admission && admission.createdAt > enrollment.createdAt) throw new CohortFinanceOriginError()
  return { admission, enrollmentPayments }
}

async function readStudentTuitionEvidence(userId: string, programId: string,bound?:{scope:CampusBoundScope;email:string}, client: Prisma.TransactionClient = db, enrollmentId?: string) {
  const [program, origin] = await Promise.all([
    client.program.findUnique({ where: { id: programId }, select: { price: true } }),
    resolveEnrollmentTuitionOrigin(client, { userId, programId,bound,enrollmentId }),
  ])
  const payments = uniquePayments([...(origin.admission?.payments ?? []), ...origin.enrollmentPayments])
  const due = inferTotalTuition(payments, Number(program?.price || 0))
  const availablePayments = await withoutPaidRefundClaims(client, payments)
  const rawCovered = tuitionPaidTotal(availablePayments)
  const covered = origin.admission?.scholarshipFull === true ? due : due > 0 ? roundMoney(Math.min(due, rawCovered)) : rawCovered
  const ratio = due <= 0 ? 1 : Math.max(0, Math.min(1, covered / due))
  return { ...origin, availablePayments, coverage: { due, covered, ratio } }
}

export async function computeTuitionCoverage(userId: string, programId: string): Promise<TuitionCoverage> {
  return (await readStudentTuitionEvidence(userId, programId)).coverage
}

function requiredCoverageRatioForSemester(semester: number, semestersCount?: number | null): number {
  const normalizedSemester = Math.max(1, Number(semester) || 1)
  const totalSemesters = Math.max(2, Number(semestersCount || 2) || 2)
  if (totalSemesters > 2) return Math.min(1, Math.max(0.5, normalizedSemester / totalSemesters))
  return normalizedSemester <= 1 ? 0.5 : 1
}

export async function readActiveTuitionInstallmentAppeal(admissionId: string, options: { requireVerifiedRead?: boolean; client?: Pick<Prisma.TransactionClient, 'tuitionInstallmentAppeal'> } = {}) {
  try {
    return await (options.client ?? db).tuitionInstallmentAppeal.findFirst({
      where: { admissionId, status: { in: ['PENDING', 'APPROVED'] } },
      orderBy: { createdAt: 'desc' },
    })
  } catch (e) {
    if (options.requireVerifiedRead) throw e
    // يحافظ على عمل لوحة الإدارة والطالب إذا لم يتم تشغيل db push بعد إضافة جدول التقسيط.
    console.warn('tuition installment appeal table is not ready yet:', e)
    return null
  }
}

export async function getAdmissionTuitionPlan(admissionId: string, bound?:{scope:CampusBoundScope;email:string}, client: Prisma.TransactionClient = db): Promise<TuitionPlanSummary | null> {
  if(bound&&(!bound.scope.actorId||bound.scope.kind==='public'||!bound.scope.admissionIds.includes(admissionId)))return null
  const ledger = await readExplicitAdmissionLedger(client, admissionId).catch(error => {
    if (error instanceof TuitionCollectionOriginConflict) throw new CohortFinanceOriginError()
    throw error
  })
  if (!ledger) return null
  const { app, payments } = ledger
  if (bound) {
    // The explicit FK ledger is canonical; the campus bound scope is an
    // additional intersection, never a reason to return a partial balance.
    if (app.userId !== bound.scope.actorId ||
        (bound.scope.programId && app.programId !== bound.scope.programId) ||
        (app.enrollment && !bound.scope.enrollmentIds.includes(app.enrollment.id))) return null
    const owned = await client.admissionApplication.findFirst({
      where: { id: admissionId, userId: bound.scope.actorId, email: bound.email,
        ...(bound.scope.programId ? { programId: bound.scope.programId } : {}) },
      select: { id: true },
    })
    if (!owned) return null
    const boundPayments = campusBoundPaymentOwnerWhere(bound.scope,
      { id: bound.scope.actorId!, email: bound.email, role: bound.scope.role }, bound.scope.programId)
    const outside = payments.length ? await client.payment.count({
      where: { id: { in: payments.map(payment => payment.id) }, NOT: boundPayments },
    }) : 0
    if (outside) return null
  }
  const [appeal, availablePayments] = await Promise.all([
    readActiveTuitionInstallmentAppeal(app.id, { client, requireVerifiedRead: client !== db }),
    withoutPaidRefundClaims(client, payments),
  ])
  const totalTuition = inferTotalTuition(payments, Number(app.programRef?.price || 0))
  const paidTuition = app.enrollment && app.scholarshipFull ? totalTuition : tuitionPaidTotal(availablePayments)
  const remainingTuition = roundMoney(Math.max(0, totalTuition - paidTuition))
  const { halfRequired, finalRequired } = installmentThresholds(totalTuition, appeal)
  const feePaid = applicationFeePaid(availablePayments)
  const eligibility = installmentAppealEligibility({
    admissionStatus: app.status,
    applicationFeePaid: feePaid,
    remainingTuition,
    appealStatus: appeal?.status || null,
  })
  return {
    admissionId: app.id,
    tuitionReferenceOnly: appeal?.status === 'APPROVED' || payments.some(row => row.purpose === 'TUITION_INSTALLMENT' && ['UNPAID','PAID','WAIVED'].includes(row.status)),
    reference: app.reference,
    program: app.program,
    totalTuition,
    paidTuition,
    remainingTuition,
    halfRequired,
    finalRequired,
    firstSemesterAllowed: totalTuition <= 0 || paidTuition >= halfRequired,
    secondSemesterAllowed: totalTuition <= 0 || paidTuition >= finalRequired,
    appealStatus: appeal?.status || null,
    appealId: appeal?.id || null,
    approvedInitialAmount: appeal?.approvedInitialAmount ?? null,
    firstSemesterRequiredAmount: appeal?.firstSemesterRequiredAmount ?? null,
    finalRequiredAmount: appeal?.finalRequiredAmount ?? null,
    admissionStatus: app.status,
    applicationFeePaid: feePaid,
    canRequestInstallmentAppeal: eligibility.ok,
    installmentAppealBlockedReason: eligibility.reason,
  }
}

// Policy: tuition plans and semester exam gates deduct ONLY actually disbursed (`PAID`) refund claims
// via `withoutPaidRefundClaims`. Pending refund requests (`REQUESTED`/`APPROVED`) keep the receipt
// counted in the payments ledger and do NOT block semester exams prior to payout; pending requests
// only freeze cohort waiting/transfer/defer/activation transitions via `cohortRefundBlockedUsers`.
export async function getStudentTuitionPlan(userId: string, programId: string,bound?:{scope:CampusBoundScope;email:string}): Promise<TuitionPlanSummary | null> {
  if(bound&&(bound.scope.actorId!==userId||bound.scope.kind==='public'||(bound.scope.programId&&bound.scope.programId!==programId)))return null
  return studentTuitionPlanFromEvidence(await readStudentTuitionEvidence(userId, programId,bound))
}

async function studentTuitionPlanFromEvidence(evidence: Awaited<ReturnType<typeof readStudentTuitionEvidence>>, client: Prisma.TransactionClient = db): Promise<TuitionPlanSummary | null> {
  const { admission: app, coverage, availablePayments } = evidence
  if (!app) return null
  const appeal = await readActiveTuitionInstallmentAppeal(app.id, { client, requireVerifiedRead: client !== db })
  const totalTuition = coverage.due
  const paidTuition = coverage.covered
  const remainingTuition = roundMoney(Math.max(0, totalTuition - paidTuition))
  const { halfRequired, finalRequired } = installmentThresholds(totalTuition, appeal)
  const feePaid = applicationFeePaid(availablePayments)
  const eligibility = installmentAppealEligibility({
    admissionStatus: app.status,
    applicationFeePaid: feePaid,
    remainingTuition,
    appealStatus: appeal?.status || null,
  })
  return {
    admissionId: app.id,
    reference: app.reference,
    program: app.program,
    totalTuition,
    paidTuition,
    remainingTuition,
    halfRequired,
    finalRequired,
    firstSemesterAllowed: totalTuition <= 0 || paidTuition >= halfRequired,
    secondSemesterAllowed: totalTuition <= 0 || paidTuition >= finalRequired,
    appealStatus: appeal?.status || null,
    appealId: appeal?.id || null,
    approvedInitialAmount: appeal?.approvedInitialAmount ?? null,
    firstSemesterRequiredAmount: appeal?.firstSemesterRequiredAmount ?? null,
    finalRequiredAmount: appeal?.finalRequiredAmount ?? null,
    admissionStatus: app.status,
    applicationFeePaid: feePaid,
    canRequestInstallmentAppeal: eligibility.ok,
    installmentAppealBlockedReason: eligibility.reason,
  }
}

// Internal activation caller already holds its exact enrollment lock.
// Reuse the same financial evidence and unchanged coverage/plan formulas.
export async function readDirectEnrollmentActivationFinance(client: Prisma.TransactionClient, userId: string, programId: string, enrollmentId: string) {
  const evidence = await readStudentTuitionEvidence(userId, programId, undefined, client, enrollmentId)
  return { coverage: evidence.coverage, plan: await studentTuitionPlanFromEvidence(evidence, client) }
}

export async function enforceSemesterTuitionGate(userId: string, programId: string, semester: number) {
  const evidence = await readStudentTuitionEvidence(userId, programId).catch(error => {
    if (!(error instanceof CohortFinanceOriginError)) throw error
    return null
  })
  if (!evidence) return {
    ok: false as const,
    code: 'TUITION_ORIGIN_UNVERIFIED',
    plan: null,
    error: 'تعذر التحقق من أصل التسجيل المالي. يرجى مراجعة الإدارة قبل فتح الامتحان.',
  }
  const [plan, program] = await Promise.all([
    studentTuitionPlanFromEvidence(evidence),
    db.program.findUnique({ where: { id: programId }, select: { semestersCount: true } }),
  ])
  if (!plan && !evidence.enrollmentPayments.some(isTuitionPayment)) return { ok: true as const, plan }

  const coverage = evidence.coverage
  if (coverage.due <= 0) return { ok: true as const, plan }

  const requiredRatio = requiredCoverageRatioForSemester(semester, program?.semestersCount)
  const requiredAmount = roundMoney(coverage.due * requiredRatio)
  const gatePlan = plan
    ? {
        ...plan,
        totalTuition: coverage.due,
        paidTuition: coverage.covered,
        remainingTuition: roundMoney(Math.max(0, coverage.due - coverage.covered)),
        halfRequired: roundMoney(coverage.due * 0.5),
        finalRequired: coverage.due,
        firstSemesterAllowed: coverage.ratio >= 0.5,
        secondSemesterAllowed: coverage.ratio >= 1,
      }
    : plan

  if (coverage.ratio + 0.000001 < requiredRatio) {
    if (semester === 1) {
      return {
        ok: false as const,
        code: 'TUITION_HALF_REQUIRED',
        totalTuition: coverage.due,
        paidTuition: coverage.covered,
        requiredAmount,
        remainingTuition: roundMoney(Math.max(0, coverage.due - coverage.covered)),
        plan: gatePlan,
        error: `لا يمكن فتح امتحان الفصل الأول قبل سداد نصف الرسوم الدراسية على الأقل. المسدد حالياً ${coverage.covered}$ والمطلوب ${requiredAmount}$.`,
      }
    }
    return {
      ok: false as const,
      code: 'TUITION_FULL_REQUIRED',
      totalTuition: coverage.due,
      paidTuition: coverage.covered,
      requiredAmount,
      remainingTuition: roundMoney(Math.max(0, coverage.due - coverage.covered)),
      plan: gatePlan,
      error: `لا يمكن فتح امتحان الفصل الثاني قبل سداد بقية الرسوم الدراسية كاملة. المسدد حالياً ${coverage.covered}$ والمطلوب ${requiredAmount}$.`,
    }
  }
  return {
    ok: true as const,
    totalTuition: coverage.due,
    paidTuition: coverage.covered,
    requiredAmount,
    remainingTuition: roundMoney(Math.max(0, coverage.due - coverage.covered)),
    plan: gatePlan,
  }
}
