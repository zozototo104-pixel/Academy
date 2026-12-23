import {campusBoundPaymentOwnerWhere} from '@/lib/campus-record-scope'
import type {CampusBoundScope} from '@/lib/campus-read-binding'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { paymentAmountDollars } from '@/lib/money'
import { withoutPaidRefundClaims } from '@/lib/learning-cohort-refund-claims'

export const TUITION_PURPOSES = ['TUITION', 'TUITION_INSTALLMENT']

type TuitionPayment = { id?: string; purpose: string; status: string; amount: number; amountCents?: number | null; waiverType?: string | null; waiverStatus?: string | null; waivedAmount?: number | null; waivedAmountCents?: number | null; originalAmount?: number | null; originalAmountCents?: number | null }

export const TUITION_PAYMENT_SELECT = {
  id: true,
  purpose: true,
  status: true,
  amount: true,
  amountCents: true,
  waiverType: true,
  waiverStatus: true,
  waivedAmount: true,
  waivedAmountCents: true,
  originalAmount: true,
  originalAmountCents: true,
} as const

function amountOf(payment: TuitionPayment): number {
  return paymentAmountDollars(payment)
}

function originalAmountOf(payment: TuitionPayment): number {
  const originalCents = Number(payment.originalAmountCents || 0)
  if (originalCents > 0) return roundMoney(originalCents / 100)
  const original = Number(payment.originalAmount || 0)
  if (original > 0) return roundMoney(original)
  return roundMoney(amountOf(payment) + waivedAmountOf(payment))
}

function waivedAmountOf(payment: TuitionPayment): number {
  const waivedCents = Number(payment.waivedAmountCents || 0)
  if (waivedCents > 0) return roundMoney(waivedCents / 100)
  return roundMoney(Number(payment.waivedAmount || 0))
}

function isTuitionPayment(payment: TuitionPayment): boolean {
  return TUITION_PURPOSES.includes(payment.purpose)
}

function actualPaidAmountOf(payment: TuitionPayment): number {
  return payment.status === 'PAID' ? amountOf(payment) : 0
}

function approvedWaiverCreditOf(payment: TuitionPayment): number {
  if (payment.waiverStatus !== 'APPROVED') return 0
  if (!['PARTIAL_TUITION', 'FULL_SCHOLARSHIP'].includes(String(payment.waiverType || ''))) return 0
  const waived = waivedAmountOf(payment)
  if (waived > 0) return waived
  return payment.status === 'WAIVED' ? originalAmountOf(payment) : 0
}

function settledAmountOf(payment: TuitionPayment): number {
  return roundMoney(actualPaidAmountOf(payment) + approvedWaiverCreditOf(payment))
}

export interface TuitionPlanSummary {
  admissionId: string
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

export function roundMoney(n: number): number {
  return Math.max(0, Math.round((Number(n) || 0) * 100) / 100)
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
  return payments.some((p) => p.purpose === 'APPLICATION_FEE' && (p.status === 'PAID' || p.status === 'WAIVED'))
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

export function tuitionPaidTotal(payments: TuitionPayment[]): number {
  return roundMoney(payments.filter(isTuitionPayment).reduce((sum, payment) => sum + settledAmountOf(payment), 0))
}

export function inferTotalTuition(payments: TuitionPayment[], fallback = 0): number {
  const fallbackTuition = Number(fallback) || 0
  const fullTuition = payments.filter((p) => p.purpose === 'TUITION').map(originalAmountOf)
  const maxFull = Math.max(0, ...fullTuition)

  // لا نجمع فاتورة الرسوم الكاملة مع فواتير التقسيط، لأن التقسيط يمثل
  // دفعات على نفس الرسوم وليس رسوماً إضافية. إذا توفر سعر البرنامج أو
  // فاتورة TUITION كاملة فهما مصدر إجمالي الرسوم. نستخدم مجموع التقسيط
  // فقط كخطة احتياطية للبيانات القديمة التي لا تحتوي فاتورة TUITION/سعر برنامج.
  if (fallbackTuition > 0 || maxFull > 0) {
    return roundMoney(Math.max(fallbackTuition, maxFull))
  }

  const installmentsOnly = payments
    .filter((p) => p.purpose === 'TUITION_INSTALLMENT')
    .reduce((sum, p) => sum + originalAmountOf(p), 0)
  return roundMoney(installmentsOnly)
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
  input: { userId: string; programId: string; enrollmentId?: string; bound?:{scope:CampusBoundScope;email:string} },
) {
  const enrollments = await tx.enrollment.findMany({
    where: { userId: input.userId, programId: input.programId, ...(input.enrollmentId ? { id: input.enrollmentId } : {}) },
    select: { id: true, createdAt: true },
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
  const origins = enrollment ? await findEnrollmentWaitingActivationOrigins(tx, {
    userId: input.userId, programId: input.programId, enrollmentId: enrollment.id, enrolledAt: enrollment.createdAt,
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

async function readStudentTuitionEvidence(userId: string, programId: string,bound?:{scope:CampusBoundScope;email:string}) {
  const [program, origin] = await Promise.all([
    db.program.findUnique({ where: { id: programId }, select: { price: true } }),
    resolveEnrollmentTuitionOrigin(db, { userId, programId,bound }),
  ])
  const payments = uniquePayments([...(origin.admission?.payments ?? []), ...origin.enrollmentPayments])
  const due = inferTotalTuition(payments, Number(program?.price || 0))
  const availablePayments = await withoutPaidRefundClaims(db, payments)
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

export async function readActiveTuitionInstallmentAppeal(admissionId: string, options: { requireVerifiedRead?: boolean } = {}) {
  try {
    return await db.tuitionInstallmentAppeal.findFirst({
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

export async function getAdmissionTuitionPlan(admissionId: string, bound?:{scope:CampusBoundScope;email:string}): Promise<TuitionPlanSummary | null> {
  if(bound&&(!bound.scope.actorId||bound.scope.kind==='public'||!bound.scope.admissionIds.includes(admissionId)))return null
  const boundPayments=bound?campusBoundPaymentOwnerWhere(bound.scope,{id:bound.scope.actorId!,email:bound.email,role:bound.scope.role},bound.scope.programId):undefined
  const app = await db.admissionApplication.findUnique({
    where: { id: admissionId,...(bound?{userId:bound.scope.actorId!,email:bound.email,...(bound.scope.programId?{programId:bound.scope.programId}:{})}:{}) },
    include: {
      payments: { select: TUITION_PAYMENT_SELECT,...(boundPayments?{where:boundPayments}:{}) },
      ...(boundPayments?{_count:{select:{payments:{where:{NOT:boundPayments}}}}}:{}),
      programRef: { select: { price: true } },
    },
  })
  if (!app||bound&&app._count?.payments) return null
  const [appeal, availablePayments] = await Promise.all([
    readActiveTuitionInstallmentAppeal(app.id),
    withoutPaidRefundClaims(db, app.payments),
  ])
  const totalTuition = inferTotalTuition(app.payments, Number(app.programRef?.price || 0))
  const paidTuition = tuitionPaidTotal(availablePayments)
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

// Policy: tuition plans and semester exam gates deduct ONLY actually disbursed (`PAID`) refund claims
// via `withoutPaidRefundClaims`. Pending refund requests (`REQUESTED`/`APPROVED`) keep the receipt
// counted in the payments ledger and do NOT block semester exams prior to payout; pending requests
// only freeze cohort waiting/transfer/defer/activation transitions via `cohortRefundBlockedUsers`.
export async function getStudentTuitionPlan(userId: string, programId: string,bound?:{scope:CampusBoundScope;email:string}): Promise<TuitionPlanSummary | null> {
  if(bound&&(bound.scope.actorId!==userId||bound.scope.kind==='public'||(bound.scope.programId&&bound.scope.programId!==programId)))return null
  return studentTuitionPlanFromEvidence(await readStudentTuitionEvidence(userId, programId,bound))
}

async function studentTuitionPlanFromEvidence(evidence: Awaited<ReturnType<typeof readStudentTuitionEvidence>>): Promise<TuitionPlanSummary | null> {
  const { admission: app, coverage, availablePayments } = evidence
  if (!app) return null
  const appeal = await readActiveTuitionInstallmentAppeal(app.id)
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
