import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { ActivePaymentWaiverExistsError, approvePaymentWaiver, createPaymentWaiverCode, isPaymentWaiverType, resendPaymentWaiverCode } from '@/lib/payment-waivers'
import { releaseStaleGrantOperations, notifyWaitlistForFreeSeats, pruneWaitlistForHolder, isLiveWaiverCode, hasLiveWaiverOnAdmission, hasLiveWaiverOnAgent, ABANDONED_ISSUING_AFTER_MS } from '@/lib/scholarship-waitlist'
import { audit } from '@/lib/notify'

// Administrative scholarship metadata has its own additive Prisma migration.
// The legacy waiver ledger remains the only source of financial settlement.
// Organization issuance is gated until seat reservations, linked-code
// approvals and rollout tests are complete. Historical codes remain valid.
function grantOrganizationReady(): boolean {
  // Off by default: only enable after the deployment migration, ledger
  // checks and end-to-end financial regressions pass.
  return process.env.SCHOLARSHIP_ORGANIZATION_ENABLED === '1'
}
// Receiving a scholarship anywhere removes the student from every
// waitlist (locked rule). Pruning runs after issuance and approval and is
// always failure-isolated: it must never block the financial action that
// granted the benefit.
async function pruneWaitlistsQuietly(userId: string | null | undefined) {
  if (!userId) return
  await pruneWaitlistForHolder(db, userId)
    .catch((error) => console.error('Waitlist prune after grant failed:', error))
}
function grantOrganizationUnavailable() {
  return NextResponse.json({
    error: 'تنظيم المنح قيد الاستكمال: يلزم ترحيل الجداول المستقلة والتحقق من سلامة المقاعد قبل الإصدار.',
    code: 'GRANT_ORGANIZATION_NOT_READY',
  }, { status: 503 })
}
const AGENT_ACCREDITATION_TYPES = ['TRAINER', 'CONSULTANT', 'COMPANY', 'QUALITY'] as const
const RESEARCHER_ACCREDITATION_TYPE = 'ACADEMIC_RESEARCHER'
const ALL_GRANT_COVERAGES = ['REGISTRATION', 'TUITION', 'BOTH', 'PEER_REVIEW', 'RESEARCH_BOTH'] as const

type GrantPolicy = {
  id: string; title: string; scope: 'GENERAL' | 'PROGRAM' | 'INDIVIDUAL'
  programIds: string[]; admissionId: string | null
  // Accreditation policies: non-empty accreditationTypes with TRAINER/CONSULTANT/COMPANY/QUALITY
  // targets accreditation; ['ACADEMIC_RESEARCHER'] targets Academic Researcher & Peer Review.
  accreditationTypes: string[]; agentId: string | null
  coverage: 'REGISTRATION' | 'TUITION' | 'BOTH' | 'PEER_REVIEW' | 'RESEARCH_BOTH'
  valueMode: 'FULL' | 'PERCENT' | 'AMOUNT'
  value: number; reason: string; active: boolean; createdAt: string
  updatedAt: string; financialLocked?: boolean; canDelete?: boolean
  targetUserId?: string | null
  startsAt?: string | null; endsAt?: string | null
  programAvailability?: Array<{
    programId: string; seats: number | null; occupied: number; remaining: number | null
  }>
}
type GrantQuote = {
  policy: GrantPolicy; paymentId: string
  // Student quotes carry admissionId/programId/userId; accreditation quotes
  // carry agentId/accreditationType; researcher quotes carry userId/admissionId + accreditationType='ACADEMIC_RESEARCHER'.
  admissionId: string | null; programId: string | null; userId: string | null
  agentId: string | null; accreditationType: string | null
  waiverType: 'APPLICATION_FEE' | 'PARTIAL_TUITION' | 'FULL_SCHOLARSHIP'
  requestedAmount: number | null; grantCents: number; baseCents: number; invoiceBaseCents: number
  // Researcher quotes pin the invoice purpose they were priced for, so the
  // reservation can refuse an invoice whose purpose moved under the lock.
  paymentPurpose?: string
  paymentIds: string[]; signature: string; summary: string
}
function grantError(message: string, status = 409) {
  return Object.assign(new Error(message), { status, code: 'GRANT_NOT_ELIGIBLE' })
}
type StoredGrantDefinition = {
  id: string
  title: string
  scope: string
  coverage: string
  valueMode: string
  value: number
  reason: string
  active: boolean
  accreditationTypes?: string[]
  startsAt: Date | null
  endsAt: Date | null
  createdAt: Date
  updatedAt?: Date
  programs: Array<{ programId: string; seats?: number | null }>
  operations: Array<{ admissionId: string | null; userId: string | null; agentId: string | null; accreditationType: string | null; status: string }>
}
function toGrantPolicy(row: StoredGrantDefinition): GrantPolicy {
  if (!['GENERAL', 'PROGRAM', 'INDIVIDUAL'].includes(row.scope)
    || !(ALL_GRANT_COVERAGES as readonly string[]).includes(row.coverage)
    || !['FULL', 'PERCENT', 'AMOUNT'].includes(row.valueMode)) {
    throw grantError('تعريف منحة في قاعدة البيانات يحتوي نوعاً غير معروف؛ أوقف الإصدار')
  }
  if (!Number.isSafeInteger(row.value) || row.value < 0) {
    throw grantError('قيمة المنحة في قاعدة البيانات غير صالحة')
  }
  const targets = row.operations.filter((operation) => operation.status === 'TARGETED')
  const accreditationTypes = Array.isArray(row.accreditationTypes) ? row.accreditationTypes : []
  const allowedAccTypes = new Set<string>([...AGENT_ACCREDITATION_TYPES, RESEARCHER_ACCREDITATION_TYPE])
  if (accreditationTypes.some((type) => !allowedAccTypes.has(type))) {
    throw grantError('تعريف منحة يحتوي نوع اعتماد غير معروف؛ أوقف الإصدار')
  }
  const isResearcherPolicy = accreditationTypes.includes(RESEARCHER_ACCREDITATION_TYPE)
  if (isResearcherPolicy && accreditationTypes.length > 1) {
    throw grantError('لا يمكن خلط منحة الباحث الأكاديمي مع أنواع اعتماد أخرى')
  }
  if (row.scope === 'INDIVIDUAL') {
    const target = targets[0]
    const studentTarget = targets.length === 1 && !!target?.admissionId && !!target?.userId
    const accreditationTarget = targets.length === 1 && !!target?.agentId && !!target?.accreditationType
    if (!studentTarget && !accreditationTarget) {
      throw grantError('منحة فردية بلا مستفيد واحد موثق؛ لا يجوز إصدارها')
    }
    // An accreditation INDIVIDUAL policy must name the types it covers,
    // including its target's type.
    if (accreditationTarget && (!accreditationTypes.length || !accreditationTypes.includes(target.accreditationType as string))) {
      throw grantError('المنحة الفردية للاعتماد بلا نوع اعتماد موثق؛ لا يجوز إصدارها')
    }
  }
  return {
    id: row.id,
    title: row.title,
    scope: row.scope as GrantPolicy['scope'],
    coverage: row.coverage as GrantPolicy['coverage'],
    valueMode: row.valueMode as GrantPolicy['valueMode'],
    value: row.valueMode === 'FULL' ? 0 : row.value / 100,
    reason: row.reason,
    active: row.active,
    programIds: row.programs.map((program) => program.programId),
    accreditationTypes,
    // A TARGETED operation is an immutable recipient assignment (not an
    // issued code): it consumes no seat and does not affect financial state.
    admissionId: row.scope === 'INDIVIDUAL' ? (targets[0].admissionId || null) : null,
    agentId: row.scope === 'INDIVIDUAL' ? (targets[0].agentId || null) : null,
    targetUserId: row.scope === 'INDIVIDUAL' ? (targets[0].userId || null) : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: (row.updatedAt || row.createdAt).toISOString(),
    startsAt: row.startsAt?.toISOString() || null,
    endsAt: row.endsAt?.toISOString() || null,
  }
}
async function loadGrantPolicies(): Promise<GrantPolicy[]> {
  const rows = await db.scholarshipDefinition.findMany({
    include: {
      programs: { select: { programId: true, seats: true } },
      operations: { where: { status: 'TARGETED' }, select: { userId: true, admissionId: true, agentId: true, accreditationType: true, status: true } },
      _count: { select: { links: true, waitlist: true, operations: { where: { status: { not: 'TARGETED' } } } } },
    },
    orderBy: { createdAt: 'desc' },
  })
  if (!rows.length) return []
  // Reservations whose codes have all expired release their seat on their
  // own; close them before counting so availability is never overstated.
  await releaseStaleGrantOperations(db, { definitionIds: rows.map((row) => row.id) })
  // An issued or incomplete operation still occupies a campaign seat.
  // Terminal cancelled operations release it. This is a read-only live count;
  // the issuer uses its own serialized lock before reserving a seat.
  const counts = await db.scholarshipGrantOperation.groupBy({
    by: ['definitionId', 'programId'],
    where: {
      definitionId: { in: rows.map((row) => row.id) },
      status: { in: ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] },
    },
    _count: { _all: true },
  })
  const occupied = new Map(counts.map((item) => [
    item.definitionId + ':' + item.programId, item._count._all,
  ]))
  // Rollback/forward compatibility for the LIST only: one definition this
  // code cannot read (an unknown coverage or accreditation type written by
  // a newer branch, or a malformed individual target) must not take the
  // whole grants screen down with it. It is skipped and logged by id, never
  // guessed at. Issuance stays fail-closed: loadGrantPolicy still throws
  // for that same row, so an unreadable definition can never mint money.
  // Note this only protects code that CONTAINS this reader — older code
  // already deployed elsewhere keeps its old all-or-nothing map.
  return rows.flatMap((row) => {
    let policy: GrantPolicy
    try {
      policy = toGrantPolicy(row)
    } catch (error) {
      console.error('Skipping unreadable scholarship definition in grants list:', row.id, error instanceof Error ? error.message : error)
      return []
    }
    const hasHistory = !row._count || row._count.links > 0 || row._count.waitlist > 0 || row._count.operations > 0
    policy.financialLocked = hasHistory
    policy.canDelete = !hasHistory && !row.active
    policy.programAvailability = row.programs.map((program) => {
      const seats = program.seats ?? null
      const used = occupied.get(row.id + ':' + program.programId) || 0
      return {
        programId: program.programId,
        seats,
        occupied: used,
        remaining: seats == null ? null : Math.max(0, seats - used),
      }
    })
    return [policy]
  })
}
async function loadGrantPolicy(id: string): Promise<GrantPolicy> {
  if (!id || id.length > 80 || !/^[a-zA-Z0-9_-]+$/.test(id)) throw grantError('معرف المنحة غير صالح', 400)
  const record = await db.scholarshipDefinition.findUnique({
    where: { id },
    include: {
      programs: { select: { programId: true } },
      operations: { where: { status: 'TARGETED' }, select: { userId: true, admissionId: true, agentId: true, accreditationType: true, status: true } },
    },
  })
  if (!record) throw grantError('تعريف المنحة غير موجود')
  return toGrantPolicy(record)
}
function amountCents(row: { amountCents?: number | null; amount: number }) {
  const cents = row.amountCents == null ? Math.round(row.amount * 100) : row.amountCents
  if (!Number.isSafeInteger(cents) || cents < 0) throw grantError('قيمة الفاتورة غير قابلة للحساب')
  return cents
}
function percentageGrantCents(baseCents: number, percentage: number): number {
  const rawBasisPoints = percentage * 100
  const basisPoints = Math.round(rawBasisPoints)
  if (!Number.isSafeInteger(baseCents) || baseCents <= 0
    || !Number.isFinite(rawBasisPoints) || basisPoints <= 0 || basisPoints >= 10000
    || Math.abs(rawBasisPoints - basisPoints) > 0.00000001) {
    throw grantError('نسبة المنحة الجزئية يجب أن تكون أكبر من صفر وأقل من 100، بدقة منزلتين عشريتين كحد أقصى')
  }
  // A half-up integer division avoids floating-point rounding of money.
  const result = Number(
    (BigInt(baseCents) * BigInt(basisPoints) + BigInt(5000)) / BigInt(10000),
  )
  if (!Number.isSafeInteger(result)) throw grantError('قيمة المنحة خارج حدود السنتات المدعومة')
  return result
}
async function grantQuote(paymentId: string, policyId: string): Promise<GrantQuote> {
  const policy = await loadGrantPolicy(policyId)
  if (!policy.active) throw grantError('هذه المنحة موقوفة عن الإصدار')
  const payment = await db.payment.findUnique({
    where: { id: paymentId },
    include: {
      admission: { select: { id: true, programId: true, fullName: true, userId: true, programRef: { select: { slug: true } } } },
      agent: { select: { id: true, userId: true, email: true, orgName: true, repName: true, accreditationType: true, kind: true, status: true } },
      academicResearchSubmission: { select: { id: true, researcherId: true, userId: true, researcher: { select: { admissionId: true, userId: true } } } },
    },
  })
  // Accreditation invoices resolve through the agent application, not an
  // admission — same policy engine, different identity.
  if (payment?.agentId && ['ACCREDITATION_FEE', 'ACCREDITATION'].includes(String(payment.purpose || '').toUpperCase())) {
    return grantAccreditationQuote(payment, policy)
  }
  const paymentPurposeUpper = String(payment?.purpose || '').toUpperCase()
  const isResearcherInvoice = Boolean(
    payment && (
      paymentPurposeUpper === 'RESEARCH_PEER_REVIEW'
      || paymentPurposeUpper === 'RESEARCHER_RENEWAL'
      || (paymentPurposeUpper === 'SERVICE_FEE' && payment.admission?.programRef?.slug === 'academic-researcher-accreditation')
    )
  )
  if (isResearcherInvoice) {
    return grantResearcherQuote(payment, policy)
  }
  if (policy.accreditationTypes?.includes(RESEARCHER_ACCREDITATION_TYPE)) {
    throw grantError('هذه المنحة لبرنامج الباحث الأكاديمي والتحكيم وليست لبرامج الدراسة')
  }
  if (policy.accreditationTypes?.length) throw grantError('هذه المنحة لطلبات الاعتماد وليست للطلاب')
  if (!payment || !payment.admission || !payment.admission.programId) {
    throw grantError('الفاتورة ليست مرتبطة بطلب قبول وتخصص محدد')
  }
  if (payment.status !== 'UNPAID') throw grantError('لا يمكن إعفاء فاتورة مدفوعة أو معفاة')
  const admissionId = payment.admission.id
  const programId = payment.admission.programId
  const admissionUserId = payment.admission.userId || null
  const paymentUserId = payment.userId || null
  if (admissionUserId && paymentUserId && admissionUserId !== paymentUserId) {
    throw grantError('هوية طالب الفاتورة مختلفة عن صاحب طلب القبول')
  }
  const studentUserId = admissionUserId || paymentUserId
  if (!studentUserId) throw grantError('هوية الطالب غير مربوطة بحساب موثق؛ لا يجوز إصدار منحة دراسية قبل المطابقة')
  const priorScholarships = await db.paymentWaiverCode.findMany({
    where: {
      // An expired unapproved code cannot be verified or approved by the
      // existing engine. It must not block a later eligible scholarship.
      OR: [
        { status: 'APPROVED' },
        { status: { in: ['ISSUED', 'VERIFIED'] }, expiresAt: { gt: new Date() } },
      ],
      waiverType: { in: ['FULL_SCHOLARSHIP', 'PARTIAL_TUITION'] },
      payment: { is: {
        // Accreditation & academic researcher codes are separate domains;
        // they never count as a student study scholarship.
        agentId: null,
        purpose: { in: ['APPLICATION_FEE', 'TUITION', 'TUITION_INSTALLMENT'] },
        OR: [{ userId: studentUserId }, { admission: { is: { userId: studentUserId } } }],
      } },
    },
    select: { id: true },
    take: 1,
  })
  if (priorScholarships.length) {
    throw grantError('لدى هذا الطالب منحة دراسية نشطة أو معتمدة على تسجيل آخر؛ لا يجوز إصدار منحة دراسية ثانية')
  }
  if (policy.coverage !== 'REGISTRATION') {
    await releaseStaleGrantOperations(db, { userId: studentUserId })
    const reservedOperation = await db.scholarshipGrantOperation.findFirst({
      where: {
        userId: studentUserId,
        agentId: null,
        accreditationType: null,
        status: { in: ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] },
        definition: { is: { coverage: { in: ['TUITION', 'BOTH'] } } },
      },
      select: { id: true },
    })
    if (reservedOperation) {
      throw grantError('هناك عملية منحة دراسية محجوزة أو قيد المراجعة لهذا الطالب؛ يجب إنهاؤها بأمان قبل إصدار منحة جديدة')
    }
  }
  if (policy.scope === 'INDIVIDUAL'
    && (policy.admissionId !== admissionId || policy.targetUserId !== studentUserId)) {
    throw grantError('هذه منحة فردية لطالب أو طلب قبول آخر')
  }
  const now = Date.now()
  if (policy.startsAt && now < Date.parse(policy.startsAt)) throw grantError('لم تبدأ فترة إصدار المنحة بعد')
  if (policy.endsAt && now > Date.parse(policy.endsAt)) throw grantError('انتهت فترة إصدار هذه المنحة')
  if (policy.scope === 'PROGRAM' && !policy.programIds.includes(programId)) {
    throw grantError('تخصص هذا الطالب غير مشمول بالمنحة المختارة')
  }
  const purpose = payment.purpose
  if (policy.coverage === 'REGISTRATION' && purpose !== 'APPLICATION_FEE') throw grantError('هذه المنحة لرسوم التسجيل فقط')
  if (policy.coverage === 'BOTH' && purpose !== 'APPLICATION_FEE') throw grantError('منحة الرسوم معًا يجب إصدارها من فاتورة التسجيل')
  if (policy.coverage === 'TUITION' && !['TUITION', 'TUITION_INSTALLMENT'].includes(purpose)) throw grantError('هذه المنحة للرسوم الدراسية فقط')
  if (policy.valueMode === 'FULL' && purpose === 'TUITION_INSTALLMENT') {
    throw grantError('المنحة الدراسية الكاملة تُصدر من فاتورة الرسوم الكاملة، وليس من قسط منفرد')
  }
  if (policy.coverage === 'REGISTRATION' && policy.valueMode !== 'FULL') {
    throw grantError('المنظومة المالية الحالية لا تدعم إعفاءً جزئيًا من رسوم التسجيل وحدها')
  }
  const basePaymentCents = amountCents(payment)
  let baseCents = basePaymentCents
  let relatedTuition: { id: string; amountCents: number; status: string } | null = null
  const paymentIds = [payment.id]
  if (policy.coverage === 'BOTH') {
    const tuition = await db.payment.findMany({
      where: { admissionId, purpose: { in: ['TUITION', 'TUITION_INSTALLMENT'] } },
      select: { id: true, purpose: true, status: true, amount: true, amountCents: true },
    })
    if (tuition.some((row) => row.status === 'PAID' || row.status === 'WAIVED')) {
      throw grantError('يوجد قسط دراسي مسدد أو معفى؛ لا يمكن احتساب منحة موحدة للفاتورتين')
    }
    if (policy.valueMode !== 'FULL' && tuition.some((row) => row.purpose === 'TUITION_INSTALLMENT')) {
      throw grantError('لا يمكن جمع منحة التسجيل والدراسة الجزئية مع خطة تقسيط موجودة؛ اختر إعفاءً متوافقًا مع الفواتير الحالية')
    }
    relatedTuition = tuition.find((row) => row.purpose === 'TUITION')?.status === 'UNPAID'
      ? { id: tuition.find((row) => row.purpose === 'TUITION')!.id, amountCents: amountCents(tuition.find((row) => row.purpose === 'TUITION')!), status: 'UNPAID' }
      : null
    if (policy.valueMode !== 'FULL' && !relatedTuition) {
      throw grantError('المنحة الجزئية للتسجيل والدراسة معًا تتطلب فاتورة رسوم دراسية كاملة غير مسددة')
    }
    paymentIds.push(...tuition.map((row) => row.id))
    if (policy.valueMode !== 'FULL') baseCents = relatedTuition!.amountCents
  }
  if (baseCents <= 0) throw grantError('لا توجد رسوم متبقية قابلة للإعفاء')
  const pending = await db.paymentWaiverCode.count({
    where: { paymentId: { in: paymentIds }, status: { in: ['ISSUED', 'VERIFIED'] } },
  })
  if (pending) throw grantError('يوجد كود إعفاء نشط مرتبط بإحدى الفواتير؛ أوقف الإصدار حتى تُحسم الأكواد السابقة')

  let grantCents = policy.valueMode === 'FULL' ? baseCents
    : policy.valueMode === 'PERCENT' ? percentageGrantCents(baseCents, policy.value)
    : Math.round(policy.value * 100)
  if (!Number.isSafeInteger(grantCents) || grantCents <= 0 || grantCents > baseCents) {
    throw grantError('قيمة المنحة أكبر من المستحق أو لا يمكن احتسابها')
  }
  if (policy.valueMode !== 'FULL' && grantCents === baseCents) {
    throw grantError('الإعفاء الجزئي يساوي كامل المتبقي؛ استخدم منحة كاملة')
  }
  const waiverType = policy.valueMode === 'FULL'
    ? (policy.coverage === 'REGISTRATION' ? 'APPLICATION_FEE' : 'FULL_SCHOLARSHIP')
    : 'PARTIAL_TUITION'
  const requestedAmount = policy.valueMode === 'FULL' ? null
    : (policy.coverage === 'BOTH' ? basePaymentCents + grantCents : grantCents) / 100
  const signature = [policy.id, payment.id, policy.coverage, policy.valueMode,
    policy.value, policy.updatedAt, baseCents, grantCents, basePaymentCents, ...paymentIds.sort()].join(':')
  const summary = policy.coverage === 'BOTH'
    ? 'إعفاء التسجيل ' + (basePaymentCents / 100).toFixed(2) + ' دولار، و'
      + (policy.valueMode === 'FULL' ? 'منحة دراسية كاملة' : 'خصم ' + (grantCents / 100).toFixed(2) + ' دولار من الرسوم الدراسية')
    : (policy.coverage === 'REGISTRATION' ? 'رسوم التسجيل' : 'الرسوم الدراسية')
      + ': أساس ' + (baseCents / 100).toFixed(2) + ' دولار، إعفاء ' + (grantCents / 100).toFixed(2) + ' دولار'

  return { policy, paymentId, admissionId, programId, userId: studentUserId, agentId: null, accreditationType: null, waiverType, requestedAmount, grantCents, baseCents, invoiceBaseCents: basePaymentCents, paymentIds, signature, summary }
}

// Accreditation twin of grantQuote: the same policy engine, but the
// applicant resolves through the invoice's agentId (AgentApplication),
// not an admission. Coverage maps onto accreditation fees exactly as it
// maps onto student fees: REGISTRATION = the application fee
// (ACCREDITATION_FEE), TUITION = the category fee (ACCREDITATION), BOTH =
// either invoice, one at a time — a BOTH policy is picked on the fee
// invoice for the fee and again on the category invoice for the fee's
// category, because the category invoice does not exist until accept.
// The one-scholarship rule is agent-scoped and never crosses into the
// student domain: a student scholarship does not block an accreditation
// grant, and an accreditation grant does not consume a student scholarship.
async function grantAccreditationQuote(payment: any, policy: GrantPolicy): Promise<GrantQuote> {
  const agent = payment.agent
  if (!agent || agent.kind !== 'ACCREDITATION') throw grantError('الفاتورة ليست مرتبطة بطلب اعتماد')
  const accreditationType = String(agent.accreditationType || '')
  if (!['TRAINER', 'CONSULTANT', 'COMPANY', 'QUALITY'].includes(accreditationType)) {
    throw grantError('نوع الاعتماد في الطلب غير معروف')
  }
  if (payment.status !== 'UNPAID') throw grantError('لا يمكن إعفاء فاتورة مدفوعة أو معفاة')
  if (!policy.accreditationTypes?.length) throw grantError('هذه المنحة للطلاب وليست لطلبات الاعتماد')
  const agentId = agent.id
  const agentUserId = agent.userId || payment.userId || null
  if (agent.userId && payment.userId && agent.userId !== payment.userId) {
    throw grantError('هوية صاحب فاتورة الاعتماد مختلفة عن صاحب الطلب')
  }
  const purpose = String(payment.purpose || '').toUpperCase()
  if (policy.coverage === 'REGISTRATION' && purpose !== 'ACCREDITATION_FEE') {
    throw grantError('هذه المنحة لرسوم تقديم الاعتماد فقط')
  }
  if (policy.coverage === 'TUITION' && purpose !== 'ACCREDITATION') {
    throw grantError('هذه المنحة لرسوم فئة الاعتماد فقط')
  }
  if (policy.coverage === 'REGISTRATION' && policy.valueMode !== 'FULL') {
    throw grantError('المنظومة المالية الحالية لا تدعم إعفاءً جزئيًا من رسوم التقديم وحدها')
  }
  const now = Date.now()
  if (policy.startsAt && now < Date.parse(policy.startsAt)) throw grantError('لم تبدأ فترة إصدار المنحة بعد')
  if (policy.endsAt && now > Date.parse(policy.endsAt)) throw grantError('انتهت فترة إصدار هذه المنحة')
  if (policy.scope === 'PROGRAM' && !policy.accreditationTypes.includes(accreditationType)) {
    throw grantError('نوع هذا الاعتماد غير مشمول بالمنحة المختارة')
  }
  if (policy.scope === 'INDIVIDUAL'
    && (policy.agentId !== agentId || (policy.targetUserId && agentUserId && policy.targetUserId !== agentUserId))) {
    throw grantError('هذه منحة فردية لطلب اعتماد آخر')
  }
  const waiverType = policy.valueMode === 'FULL'
    ? (purpose === 'ACCREDITATION_FEE' ? 'APPLICATION_FEE' : 'FULL_SCHOLARSHIP')
    : 'PARTIAL_TUITION'
  // Registration-only waivers do not consume the one accreditation
  // scholarship — same intent as the student rule. Category-fee waivers do.
  if (waiverType !== 'APPLICATION_FEE') {
    const priorScholarships = await db.paymentWaiverCode.findMany({
      where: {
        OR: [
          { status: 'APPROVED' },
          { status: { in: ['ISSUED', 'VERIFIED'] }, expiresAt: { gt: new Date() } },
        ],
        waiverType: { in: ['FULL_SCHOLARSHIP', 'PARTIAL_TUITION'] },
        payment: { is: { OR: [{ agentId }] } },
      },
      select: { id: true },
      take: 1,
    })
    if (priorScholarships.length) {
      throw grantError('لهذا الطلب منحة اعتماد نشطة أو معتمدة؛ لا يجوز إصدار منحة اعتماد ثانية')
    }
    await releaseStaleGrantOperations(db, { agentId })
    const reservedOperation = await db.scholarshipGrantOperation.findFirst({
      where: {
        agentId,
        status: { in: ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] },
        definition: { is: { coverage: { in: ['TUITION'] } } },
      },
      select: { id: true },
    })
    if (reservedOperation) {
      throw grantError('هناك عملية منحة اعتماد محجوزة أو قيد المراجعة لهذا الطلب؛ يجب إنهاؤها بأمان قبل إصدار منحة جديدة')
    }
  }
  const basePaymentCents = amountCents(payment)
  if (basePaymentCents <= 0) throw grantError('لا توجد رسوم متبقية قابلة للإعفاء')
  const paymentIds = [payment.id]
  const pending = await db.paymentWaiverCode.count({
    where: { paymentId: { in: paymentIds }, status: { in: ['ISSUED', 'VERIFIED'] } },
  })
  if (pending) throw grantError('يوجد كود إعفاء نشط مرتبط بالفاتورة؛ أوقف الإصدار حتى تُحسم الأكواد السابقة')
  let grantCents = policy.valueMode === 'FULL' ? basePaymentCents
    : policy.valueMode === 'PERCENT' ? percentageGrantCents(basePaymentCents, policy.value)
    : Math.round(policy.value * 100)
  if (!Number.isSafeInteger(grantCents) || grantCents <= 0 || grantCents > basePaymentCents) {
    throw grantError('قيمة المنحة أكبر من المستحق أو لا يمكن احتسابها')
  }
  if (policy.valueMode !== 'FULL' && grantCents === basePaymentCents) {
    throw grantError('الإعفاء الجزئي يساوي كامل المتبقي؛ استخدم منحة كاملة')
  }
  const requestedAmount = policy.valueMode === 'FULL' ? null : grantCents / 100
  const signature = [policy.id, payment.id, policy.coverage, policy.valueMode,
    policy.value, policy.updatedAt, basePaymentCents, grantCents, basePaymentCents, ...paymentIds.sort()].join(':')
  const summary = purpose === 'ACCREDITATION_FEE'
    ? 'رسوم تقديم الاعتماد: أساس ' + (basePaymentCents / 100).toFixed(2) + ' دولار، إعفاء ' + (grantCents / 100).toFixed(2) + ' دولار'
    : 'رسوم فئة الاعتماد: أساس ' + (basePaymentCents / 100).toFixed(2) + ' دولار، إعفاء ' + (grantCents / 100).toFixed(2) + ' دولار'
  return { policy, paymentId: payment.id, admissionId: null, programId: null, userId: agentUserId, agentId, accreditationType, waiverType, requestedAmount, grantCents, baseCents: basePaymentCents, invoiceBaseCents: basePaymentCents, paymentIds, signature, summary }
}

async function grantResearcherQuote(payment: any, policy: GrantPolicy): Promise<GrantQuote> {
  if (payment.status !== 'UNPAID') throw grantError('لا يمكن إعفاء فاتورة مدفوعة أو معفاة')
  if (!policy.accreditationTypes?.includes(RESEARCHER_ACCREDITATION_TYPE)) {
    throw grantError('هذه المنحة ليست مخصصة لبرنامج الباحث الأكاديمي والتحكيم')
  }
  const purpose = String(payment.purpose || '').toUpperCase()
  const isAccreditationFee = purpose === 'RESEARCHER_RENEWAL' || (purpose === 'SERVICE_FEE' && payment.admission?.programRef?.slug === 'academic-researcher-accreditation')
  const isPeerReviewFee = purpose === 'RESEARCH_PEER_REVIEW'
  if (!isAccreditationFee && !isPeerReviewFee) {
    throw grantError('الفاتورة ليست فاتورة اعتماد باحث أكاديمي أو تحكيم بحث')
  }
  if (policy.coverage === 'TUITION' && !isAccreditationFee) {
    throw grantError('هذه المنحة لرسوم اعتماد الباحث الأكاديمي فقط')
  }
  if (policy.coverage === 'PEER_REVIEW' && !isPeerReviewFee) {
    throw grantError('هذه المنحة لرسوم تحكيم البحث العلمي فقط')
  }
  if (!['TUITION', 'PEER_REVIEW', 'RESEARCH_BOTH'].includes(policy.coverage)) {
    throw grantError('نطاق الرسوم في هذه المنحة لا ينطبق على برنامج الباحث الأكاديمي')
  }
  const now = Date.now()
  if (policy.startsAt && now < Date.parse(policy.startsAt)) throw grantError('لم تبدأ فترة إصدار المنحة بعد')
  if (policy.endsAt && now > Date.parse(policy.endsAt)) throw grantError('انتهت فترة إصدار هذه المنحة')

  const admissionId = payment.admission?.id || payment.academicResearchSubmission?.researcher?.admissionId || null
  const programId = payment.admission?.programId || null
  const researcherUserId = payment.userId || payment.admission?.userId || payment.academicResearchSubmission?.userId || payment.academicResearchSubmission?.researcher?.userId || null
  if (!researcherUserId) throw grantError('هوية الباحث غير مربوطة بحساب موثق؛ لا يجوز إصدار منحة قبل المطابقة')

  if (policy.scope === 'INDIVIDUAL') {
    const matchesUser = policy.targetUserId && policy.targetUserId === researcherUserId
    const matchesAdmission = policy.admissionId && admissionId && policy.admissionId === admissionId
    if (!matchesUser && !matchesAdmission) {
      throw grantError('هذه منحة فردية لباحث أكاديمي آخر')
    }
  }

  const basePaymentCents = amountCents(payment)
  if (basePaymentCents <= 0) throw grantError('لا توجد رسوم متبقية قابلة للإعفاء')
  if (Number(payment.waivedAmountCents || 0) > 0 || Number(payment.waivedAmount || 0) > 0) {
    throw grantError('تم تطبيق منحة أو إعفاء مسبق على هذه الفاتورة؛ لا يُسمح بتكرار منحة أخرى فوق نفس الفاتورة')
  }
  const paymentIds = [payment.id]
  const existingCode = await db.paymentWaiverCode.findFirst({
    where: { paymentId: { in: paymentIds }, status: { in: ['ISSUED', 'VERIFIED', 'APPROVED'] } },
    select: { status: true },
  })
  if (existingCode) {
    throw grantError(
      existingCode.status === 'APPROVED'
        ? 'تم تطبيق منحة أو إعفاء مسبق على هذه الفاتورة؛ لا يُسمح بتكرار منحة أخرى فوق نفس الفاتورة'
        : 'يوجد كود إعفاء نشط مرتبط بالفاتورة؛ أوقف الإصدار حتى تُحسم الأكواد السابقة',
    )
  }

  const grantCents = policy.valueMode === 'FULL' ? basePaymentCents
    : policy.valueMode === 'PERCENT' ? percentageGrantCents(basePaymentCents, policy.value)
    : Math.round(policy.value * 100)
  if (!Number.isSafeInteger(grantCents) || grantCents <= 0 || grantCents > basePaymentCents) {
    throw grantError('قيمة المنحة أكبر من المستحق أو لا يمكن احتسابها')
  }
  if (policy.valueMode !== 'FULL' && grantCents === basePaymentCents) {
    throw grantError('الإعفاء الجزئي يساوي كامل المتبقي؛ استخدم منحة كاملة')
  }
  const waiverType = policy.valueMode === 'FULL' ? 'FULL_SCHOLARSHIP' : 'PARTIAL_TUITION'
  const requestedAmount = policy.valueMode === 'FULL' ? null : grantCents / 100
  const signature = [policy.id, payment.id, purpose, policy.coverage, policy.valueMode,
    policy.value, policy.updatedAt, basePaymentCents, grantCents, basePaymentCents, ...paymentIds.sort()].join(':')
  const feeLabel = isPeerReviewFee ? 'رسوم تحكيم البحث' : 'رسوم اعتماد الباحث الأكاديمي'
  const summary = `${feeLabel}: أساس ${(basePaymentCents / 100).toFixed(2)} دولار، إعفاء ${(grantCents / 100).toFixed(2)} دولار`

  return {
    policy,
    paymentId: payment.id,
    admissionId,
    programId,
    userId: researcherUserId,
    agentId: null,
    accreditationType: RESEARCHER_ACCREDITATION_TYPE,
    waiverType,
    requestedAmount,
    grantCents,
    baseCents: basePaymentCents,
    invoiceBaseCents: basePaymentCents,
    paymentPurpose: purpose,
    paymentIds,
    signature,
    summary,
  }
}

function cleanText(value: unknown, max = 700) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

class WaiverCancelUnsafeError extends Error {
  status = 409
  code = 'WAIVER_CANCEL_UNSAFE'

  constructor() {
    super('تعذّر إلغاء هذا الإعفاء تلقائياً لأن تفعيل الطالب لم يعد قائماً على هذا الإعفاء وحده (توجد مبالغ مسددة فعلياً، أو إعفاء آخر مستقل، أو نشاط أكاديمي بدأ). راجع التحاق الطالب وعالج الإلغاء يدوياً من شاشة القبول والتسجيل ثم أعد المحاولة.')
  }
}

class WaiverDecisionConflictError extends Error {
  status = 409
  code = 'WAIVER_DECISION_CONFLICT'

  constructor() {
    super('تغيّرت حالة هذا الإعفاء بقرار متزامن أثناء المعالجة. أعد تحميل البيانات وراجع الحالة الحالية قبل إعادة المحاولة.')
  }
}

// عكس تفعيل الإعفاء عند إلغاء كود معتمد: اعتماد الإعفاء قد فعّل التحاق
// الطالب (حالة القبول + التحاق ACTIVE) عبر finalizeAdmissionAfterSettlement،
// فإعادة الفاتورة وحدها إلى UNPAID تترك المال والوصول على خلاف. نخطط العكس
// داخل نفس معاملة الإلغاء، ولا ننفذه إلا إذا كان آمناً بالكامل:
//  - لا فاتورة شقيقة مسددة فعلياً (PAID) لنفس القبول — التفعيل ليس من هذا
//    الإعفاء وحده.
//  - كل فاتورة شقيقة معفاة (WAIVED) صنعها هذا الإعفاء نفسه (نفس النوع والسبب
//    والمعتمِد: مسح المنحة الكاملة أو رصيد فاتورة التقديم) — إعفاء شقيق
//    مستقل يعني رفضاً.
//  - القبول لم يتجاوز مرحلتي التفعيل (THESIS/SUPERVISOR_ASSIGNED).
//  - لا بصمة أكاديمية: لا وحدات مكتملة، لا محاولات امتحانات، لا فصل مغلق
//    أو نتيجة معتمدة، لا طلب تخرج، لا درجة نهائية/شهادة، والتحاق غير مكتمل.
// عندها: الفواتير الشقيقة تُستعاد كما تُستعاد فاتورة الكود، والقبول يعود
// إلى AWAITING_TUITION، والالتحاق النشط يعود إلى PENDING_PAYMENT (حالته
// قبل التفعيل في مسار التسجيل المباشر). لقطة القواعد وحالات الفصول التي
// أنشأها التفعيل تبقى كما هي: إنشاؤها عند أي تفعيل لاحق محروس بـ
// create-once فلا تتكرر ولا تتعارض.
async function planWaiverCancelReversal(tx: any, waiver: any) {
  const plan: { siblings: any[]; admissionData: Record<string, any> | null; enrollmentUpdate: { id: string; data: Record<string, any> } | null } = {
    siblings: [],
    admissionData: null,
    enrollmentUpdate: null,
  }
  const admissionId = waiver.payment.admissionId
  const app = await tx.admissionApplication.findUnique({ where: { id: admissionId } })
  if (!app) return plan

  const payments = await tx.payment.findMany({ where: { admissionId } })
  const others = payments.filter((p: any) => p.id !== waiver.paymentId)
  // A separately paid application fee does not finance tuition. Preserve its
  // paid invoice/receipt, and revoke tuition access if this grant alone covered
  // tuition. Any other real cash settlement still prevents automatic reversal.
  if (others.some((p: any) => p.status === 'PAID' && p.purpose !== 'APPLICATION_FEE')) {
    throw new WaiverCancelUnsafeError()
  }
  for (const p of others) {
    if (p.status !== 'WAIVED') continue
    const byThisWaiver = p.waiverType === waiver.waiverType
      && p.waiverReason === waiver.reason
      && (p.waiverApprovedById || null) === (waiver.approvedById || null)
    if (!byThisWaiver) throw new WaiverCancelUnsafeError()
    plan.siblings.push(p)
  }

  const appStatus = String(app.status || '')
  if (['SCHEDULED', 'RESULT_APPROVED', 'CERTIFIED'].includes(appStatus)) throw new WaiverCancelUnsafeError()

  const userId = app.userId || waiver.payment.userId || null
  if (app.programId && userId) {
    const enrollment = await tx.enrollment.findUnique({ where: { userId_programId: { userId, programId: app.programId } } })
    if (enrollment) {
      let completedUnits: unknown[] = []
      try {
        const parsed = JSON.parse(enrollment.completedUnits || '[]')
        if (Array.isArray(parsed)) completedUnits = parsed
      } catch { /* قيمة غير صالحة تُعامل كقائمة فارغة */ }
      // Only academic attempts in the affected program make reversal unsafe.
      // An exam the student took in another program must not block revoking
      // this unrelated scholarship.
      const attempts = (await tx.examAttempt.count({
        where: { userId, exam: { is: { unit: { is: { programId: app.programId } } } } },
      })) + (await tx.programExamAttempt.count({
        where: { userId, exam: { is: { programId: app.programId } } },
      }))
      const semesterProgress = await tx.enrollmentSemesterState.findFirst({
        where: { enrollmentId: enrollment.id, OR: [{ status: 'CLOSED' }, { result: { not: null } }, { approvedScore: { not: null } }] },
      })
      const graduation = await tx.graduationRequest.findUnique({ where: { enrollmentId: enrollment.id } })
      if (
        enrollment.status === 'COMPLETED'
        || completedUnits.length > 0
        || enrollment.finalScore != null
        || !!enrollment.certificateNo
        || attempts > 0
        || !!semesterProgress
        || !!graduation
      ) {
        throw new WaiverCancelUnsafeError()
      }
      if (enrollment.status === 'ACTIVE') {
        plan.enrollmentUpdate = { id: enrollment.id, data: { status: 'PENDING_PAYMENT' } }
      }
    }
  }

  const admissionData: Record<string, any> = {}
  if (['THESIS', 'SUPERVISOR_ASSIGNED'].includes(appStatus)) admissionData.status = 'AWAITING_TUITION'
  if (waiver.waiverType === 'FULL_SCHOLARSHIP') admissionData.scholarshipFull = false
  plan.admissionData = Object.keys(admissionData).length ? admissionData : null
  return plan
}

export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const mode = req.nextUrl.searchParams.get('mode')
    if (mode === 'policies') {
      const stuckOperations = await db.scholarshipGrantOperation.findMany({
        where: { status: { in: ['ISSUING', 'INCOMPLETE'] } },
        select: {
          id: true, status: true, createdAt: true, userId: true, programId: true,
          expectedCodes: true, definition: { select: { title: true } },
        },
        orderBy: { createdAt: 'asc' },
        take: 100,
      }).catch(() => [])
      return NextResponse.json({ policies: await loadGrantPolicies(), ready: grantOrganizationReady(), stuckOperations }, { headers: { 'Cache-Control': 'no-store' } })
    }
    if (mode === 'quote') {
      const policyId = cleanText(req.nextUrl.searchParams.get('policyId'), 60)
      const paymentId = cleanText(req.nextUrl.searchParams.get('paymentId'), 80)
      const quote = await grantQuote(paymentId, policyId)
      return NextResponse.json({ quote }, { headers: { 'Cache-Control': 'no-store' } })
    }
    return NextResponse.json({ error: 'طلب غير مدعوم' }, { status: 400 })
  } catch (e: any) {
    return NextResponse.json({ error: e?.code === 'GRANT_NOT_ELIGIBLE' ? e.message : 'تعذر فحص المنح', code: e?.code }, { status: e?.status || 400 })
  }
}

async function validatePolicyTerms(body: any) {
  const title = cleanText(body.title, 100)
  const reason = cleanText(body.reason, 500)
  const scope = String(body.scope || '')
  const coverage = String(body.coverage || '')
  const valueMode = String(body.valueMode || '')
  const value = Number(body.value || 0)
  if (title.length < 3 || reason.length < 6) throw grantError('اسم المنحة وسببها مطلوبان', 400)
  if (!['GENERAL', 'PROGRAM', 'INDIVIDUAL'].includes(scope)) throw grantError('نوع المنحة غير صحيح', 400)
  if (!(ALL_GRANT_COVERAGES as readonly string[]).includes(coverage)) throw grantError('نطاق الرسوم غير صحيح', 400)
  if (!['FULL', 'PERCENT', 'AMOUNT'].includes(valueMode)) throw grantError('قيمة المنحة غير صحيحة', 400)
  if (coverage === 'REGISTRATION' && valueMode !== 'FULL') {
    throw grantError('إعفاء التسجيل الجزئي غير مدعوم ماليًا في النظام الحالي؛ لا يمكن إصدار وعد غير قابل للتطبيق', 400)
  }
  if (valueMode === 'PERCENT' && (!Number.isFinite(value) || value <= 0 || value >= 100)) {
    throw grantError('النسبة الجزئية يجب أن تكون أكبر من صفر وأقل من 100%', 400)
  }
  if (valueMode === 'AMOUNT' && (!Number.isFinite(value) || value <= 0 || value > 100000 || Math.round(value * 100) / 100 !== value)) {
    throw grantError('المبلغ الجزئي يجب أن يكون موجبًا ودقيقًا بالسنت', 400)
  }
  const rawAccTypes = Array.isArray(body.accreditationTypes) ? body.accreditationTypes : []
  const isResearcher = rawAccTypes.includes(RESEARCHER_ACCREDITATION_TYPE)
  // A non-empty accreditationTypes list marks either an accreditation policy
  // (trainer / consultant / company / quality) or a researcher policy (['ACADEMIC_RESEARCHER']).
  const accreditationTypes: string[] = isResearcher
    ? [RESEARCHER_ACCREDITATION_TYPE]
    : Array.from(new Set<string>(rawAccTypes.filter((t: unknown): t is string => typeof t === 'string' && (AGENT_ACCREDITATION_TYPES as readonly string[]).includes(t))))
  const isAccreditation = !isResearcher && accreditationTypes.length > 0
  if (isResearcher) {
    if (!['TUITION', 'PEER_REVIEW', 'RESEARCH_BOTH'].includes(coverage)) {
      throw grantError('نطاق رسوم منحة الباحث الأكاديمي يجب أن يكون رسوم الاعتماد أو رسوم التحكيم أو الاثنين معاً', 400)
    }
    if (scope === 'PROGRAM') {
      throw grantError('منحة الباحث الأكاديمي تكون عامة لكل الباحثين أو فردية لباحث محدد', 400)
    }
  } else if (!['REGISTRATION', 'TUITION', 'BOTH'].includes(coverage)) {
    throw grantError('نطاق رسوم التحكيم متاح لمنح الباحث الأكاديمي فقط', 400)
  }
  const programIds: string[] = scope === 'PROGRAM' && !isAccreditation && !isResearcher
    ? Array.from(new Set<string>((Array.isArray(body.programIds) ? body.programIds : []).filter((id: unknown): id is string => typeof id === 'string' && id.length <= 80)))
    : []
  if (scope === 'PROGRAM' && isAccreditation) {
    if (!accreditationTypes.length || accreditationTypes.length > 4) throw grantError('اختر نوع اعتماد واحداً على الأقل', 400)
  }
  if (scope === 'PROGRAM' && !isAccreditation && !isResearcher) {
    if (!programIds.length || programIds.length > 100) throw grantError('اختر تخصصًا واحدًا على الأقل', 400)
    const count = await db.program.count({ where: { id: { in: programIds } } })
    if (count !== programIds.length) throw grantError('بعض التخصصات المختارة غير موجودة', 400)
  }
  const seatLimits: Record<string, number | null> = {}
  if (scope === 'PROGRAM' && !isAccreditation && !isResearcher) {
    const requestedLimits = body.seatLimits
    if (requestedLimits != null && (typeof requestedLimits !== 'object' || Array.isArray(requestedLimits))) {
      throw grantError('بيانات المقاعد لكل تخصص غير صالحة', 400)
    }
    for (const programId of programIds) {
      const raw = requestedLimits?.[programId]
      if (raw === undefined || raw === null || raw === '') {
        seatLimits[programId] = null
        continue
      }
      const seats = Number(raw)
      if (!Number.isSafeInteger(seats) || seats < 1 || seats > 100000) {
        throw grantError('عدد مقاعد كل تخصص يجب أن يكون عددًا صحيحًا بين 1 و100000', 400)
      }
      seatLimits[programId] = seats
    }
  }
  const admissionId = scope === 'INDIVIDUAL' && !isAccreditation ? cleanText(body.admissionId, 80) : null
  const admission = scope === 'INDIVIDUAL' && admissionId
    ? await db.admissionApplication.findUnique({
      where: { id: admissionId },
      select: { id: true, userId: true, programId: true },
    })
    : null
  if (scope === 'INDIVIDUAL' && !isAccreditation && (!admission?.userId || !admission.programId)) {
    throw grantError('المنحة الفردية تتطلب طلب قبول مرتبطًا بهوية مستخدم وبرنامج موثّقين', 400)
  }
  const agentId = scope === 'INDIVIDUAL' && isAccreditation ? cleanText(body.agentId, 80) : null
  const agent = scope === 'INDIVIDUAL' && agentId
    ? await db.agentApplication.findUnique({
      where: { id: agentId },
      select: { id: true, userId: true, kind: true, accreditationType: true },
    })
    : null
  if (scope === 'INDIVIDUAL' && isAccreditation) {
    if (!agent || agent.kind !== 'ACCREDITATION' || !agent.accreditationType) {
      throw grantError('المنحة الفردية للاعتماد تتطلب طلب اعتماد موثق بنوع محدد', 400)
    }
    if (!accreditationTypes.includes(agent.accreditationType)) {
      throw grantError('نوع اعتماد الطلب المستهدف غير مشمول بأنواع المنحة', 400)
    }
  }
  const integerValue = valueMode === 'FULL' ? 0 : Math.round(value * 100)
  if (!Number.isSafeInteger(integerValue)
    || (valueMode !== 'FULL' && Math.abs(value * 100 - integerValue) > 0.00000001)) {
    throw grantError('قيمة المنحة يجب أن تكون دقيقة للسنت أو لنقطتين عشريتين في النسبة', 400)
  }
  const startsAt = body.startsAt ? new Date(body.startsAt) : null
  const endsAt = body.endsAt ? new Date(body.endsAt) : null
  if ((startsAt && Number.isNaN(startsAt.getTime()))
    || (endsAt && Number.isNaN(endsAt.getTime()))
    || (startsAt && endsAt && endsAt <= startsAt)) {
    throw grantError('تاريخ بداية أو نهاية المنحة غير صالح', 400)
  }
  return { title, reason, scope, coverage, valueMode, integerValue, accreditationTypes, isAccreditation, programIds, seatLimits, admission, agent, startsAt, endsAt }
}

async function createOrganizedPolicy(body: any, admin: { id: string; name?: string | null; email?: string | null }) {
  const { title, reason, scope, coverage, valueMode, integerValue, accreditationTypes, isAccreditation, programIds, seatLimits, admission, agent, startsAt, endsAt } = await validatePolicyTerms(body)
  const record = await db.scholarshipDefinition.create({
    data: {
      title, scope, coverage, valueMode, value: integerValue, reason,
      // New scholarship definitions are drafts until an admin explicitly activates them.
      active: false, createdById: admin.id, startsAt, endsAt,
      accreditationTypes,
      ...(scope === 'PROGRAM' && !isAccreditation ? { programs: { create: programIds.map((programId) => ({ programId, seats: seatLimits[programId] })) } } : {}),
      ...(scope === 'INDIVIDUAL' && admission ? {
        operations: {
          create: {
            userId: admission.userId as string,
            admissionId: admission.id,
            programId: admission.programId as string,
            status: 'TARGETED',
            expectedCodes: 0,
            expectedCents: 0,
            createdById: admin.id,
          },
        },
      } : {}),
      ...(scope === 'INDIVIDUAL' && agent ? {
        operations: {
          create: {
            userId: agent.userId || null,
            admissionId: null,
            programId: null,
            agentId: agent.id,
            accreditationType: agent.accreditationType,
            status: 'TARGETED',
            expectedCodes: 0,
            expectedCents: 0,
            createdById: admin.id,
          },
        },
      } : {}),
    },
    include: {
      programs: { select: { programId: true } },
      operations: { where: { status: 'TARGETED' }, select: { userId: true, admissionId: true, agentId: true, accreditationType: true, status: true } },
    },
  })
  const policy = toGrantPolicy(record)
  await audit({ id: admin.id, name: admin.name || admin.email || 'Admin' },
    'GRANT_POLICY_CREATED', 'ScholarshipDefinition', policy.id,
    title + ' — ' + scope + ' — ' + coverage + ' — ' + valueMode)
  return policy
}

// Policy edits, removal, activation and issuance serialize on the definition row.
// Keep all prior issuance and waitlist history, including cancelled operations.
function policyConflict(message: string, code = 'GRANT_POLICY_CONFLICT', status = 409) {
  return Object.assign(new Error(message), { status, code })
}
function policyVersion(row: { updatedAt?: Date; createdAt: Date }) {
  return (row.updatedAt || row.createdAt).toISOString()
}
function nextPolicyVersion(row: { updatedAt?: Date; createdAt: Date }) {
  return new Date(Math.max(Date.now(), new Date(policyVersion(row)).getTime() + 1))
}
function assertPolicyVersion(row: { updatedAt?: Date; createdAt: Date }, expected: unknown) {
  if (typeof expected !== 'string' || expected !== policyVersion(row)) {
    throw policyConflict('تغيرت المنحة منذ فتح النموذج؛ أعد تحميل بياناتها قبل الحفظ', 'GRANT_POLICY_STALE')
  }
}
function policyId(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) throw grantError('معرف المنحة غير صالح', 400)
  return value
}
const policyRelations = {
  programs: { select: { programId: true, seats: true } },
  operations: { where: { status: 'TARGETED' }, select: { userId: true, admissionId: true, programId: true, agentId: true, accreditationType: true, status: true } },
} as const
async function lockPolicy(tx: Prisma.TransactionClient, id: string) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "ScholarshipDefinition" WHERE id = ${id} FOR UPDATE`
  if (locked.length !== 1) throw grantError('تعريف المنحة غير موجود', 404)
  const row = await tx.scholarshipDefinition.findUnique({ where: { id }, include: policyRelations })
  if (!row) throw grantError('تعريف المنحة غير موجود', 404)
  return row
}
async function policyHasHistory(tx: Prisma.TransactionClient, id: string) {
  const [links, operations, waitlist] = await Promise.all([
    tx.scholarshipGrantLink.count({ where: { definitionId: id } }),
    tx.scholarshipGrantOperation.count({ where: { definitionId: id, status: { not: 'TARGETED' } } }),
    tx.scholarshipWaitlistEntry.count({ where: { definitionId: id } }),
  ])
  return links > 0 || operations > 0 || waitlist > 0
}

async function updateOrganizedPolicy(body: any, admin: { id: string; name?: string | null; email?: string | null }) {
  const id = policyId(body.policyId)
  // Activation is a separate explicit action, never an incidental form save.
  if ('active' in body) throw grantError('غيّر حالة النشاط من زر التفعيل أو الإيقاف فقط', 400)
  const terms = body.metadataOnly === true ? null : await validatePolicyTerms(body)
  const title = cleanText(body.title, 100)
  const reason = cleanText(body.reason, 500)
  const startsAt = body.startsAt ? new Date(body.startsAt) : null
  const endsAt = body.endsAt ? new Date(body.endsAt) : null
  if (title.length < 3 || reason.length < 6 || (startsAt && Number.isNaN(startsAt.getTime()))
      || (endsAt && Number.isNaN(endsAt.getTime())) || (startsAt && endsAt && endsAt <= startsAt)) {
    throw grantError('اسم المنحة وسببها وفترتها يجب أن تكون صالحة', 400)
  }
  const updated = await db.$transaction(async (tx) => {
    const row = await lockPolicy(tx, id)
    assertPolicyVersion(row, body.expectedUpdatedAt)
    const hasHistory = await policyHasHistory(tx, id)
    if (terms && hasHistory) throw policyConflict('لا يمكن تغيير الشروط المالية لمنحة لها إصدار أو سجل انتظار؛ عدّل البيانات الوصفية فقط', 'GRANT_POLICY_FINANCIAL_LOCKED')
    // For protected definitions only metadata is writable. The update data
    // never contains any financial field, relationship or active flag.
    const metadata = { title, reason, startsAt, endsAt, updatedAt: nextPolicyVersion(row) }
    if (terms) {
      const { scope, coverage, valueMode, integerValue, accreditationTypes, isAccreditation, programIds, seatLimits, admission, agent } = terms
      await tx.scholarshipDefinitionProgram.deleteMany({ where: { definitionId: id } })
      await tx.scholarshipGrantOperation.deleteMany({ where: { definitionId: id, status: 'TARGETED' } })
      await tx.scholarshipDefinition.update({ where: { id }, data: { ...metadata, scope, coverage, valueMode, value: integerValue, accreditationTypes } })
      if (scope === 'PROGRAM' && !isAccreditation) {
        for (const programId of programIds) {
          await tx.scholarshipDefinitionProgram.create({ data: { definitionId: id, programId, seats: seatLimits[programId] } })
        }
      }
      if (scope === 'INDIVIDUAL' && (admission || agent)) {
        await tx.scholarshipGrantOperation.create({ data: {
          definitionId: id, userId: admission?.userId || agent?.userId || null,
          admissionId: admission?.id || null, programId: admission?.programId || null,
          agentId: agent?.id || null, accreditationType: agent?.accreditationType || null,
          status: 'TARGETED', expectedCodes: 0, expectedCents: 0, createdById: admin.id,
        } })
      }
    } else {
      await tx.scholarshipDefinition.update({ where: { id }, data: metadata })
    }
    const fresh = await tx.scholarshipDefinition.findUniqueOrThrow({ where: { id }, include: policyRelations })
    return toGrantPolicy(fresh)
  })
  await audit({ id: admin.id, name: admin.name || admin.email || 'Admin' }, 'GRANT_POLICY_UPDATED', 'ScholarshipDefinition', id, title)
  return updated
}

async function deleteOrganizedPolicy(id: string, expected: unknown, admin: { id: string; name?: string | null; email?: string | null }) {
  const title = await db.$transaction(async (tx) => {
    const row = await lockPolicy(tx, id)
    assertPolicyVersion(row, expected)
    if (row.active) throw policyConflict('أوقف إصدار المنحة قبل حذفها', 'GRANT_POLICY_ACTIVE')
    if (await policyHasHistory(tx, id)) throw policyConflict('لا يجوز حذف منحة لها تاريخ إصدار أو سجلات انتظار؛ أوقفها مع حفظ سجلها', 'GRANT_POLICY_HAS_HISTORY')
    // Only unused target assignments may be removed. Never cascade historical rows.
    await tx.scholarshipGrantOperation.deleteMany({ where: { definitionId: id, status: 'TARGETED' } })
    await tx.scholarshipDefinition.delete({ where: { id } })
    return row.title
  })
  await audit({ id: admin.id, name: admin.name || admin.email || 'Admin' }, 'GRANT_POLICY_DELETED', 'ScholarshipDefinition', id, title)
}

function assertQuotePolicyVersion(definition: { updatedAt?: Date; createdAt: Date } | null, quote: GrantQuote) {
  if (!definition || policyVersion(definition) !== quote.policy.updatedAt) {
    throw policyConflict('تغيرت شروط المنحة؛ أعد المعاينة قبل الإصدار', 'GRANT_QUOTE_CHANGED')
  }
}

// One engine-issued code per operation. The existing waiver engine may apply
// that code to multiple invoices; do not make extra codes for those effects.
async function reserveGrantOperation(quote: GrantQuote, adminId: string) {
  return db.$transaction(async (tx) => {
    // These row locks serialize separate admins racing for one student or the
    // final campaign seat. They do not change any existing student records.
    const userRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "User" WHERE id = ${quote.userId} FOR UPDATE`
    if (userRows.length !== 1) throw grantError('تعذر تثبيت هوية الطالب وقت إصدار المنحة')
    const policyRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "ScholarshipDefinition" WHERE id = ${quote.policy.id} FOR UPDATE`
    if (policyRows.length !== 1) throw grantError('تعذر تثبيت تعريف المنحة وقت الإصدار')
    const definition = await tx.scholarshipDefinition.findUnique({
      where: { id: quote.policy.id },
      include: { programs: { select: { programId: true, seats: true } } },
    })
    assertQuotePolicyVersion(definition, quote)
    if (!definition?.active) throw grantError('تم إيقاف هذه المنحة')
    if ((definition.startsAt && new Date() < definition.startsAt)
      || (definition.endsAt && new Date() > definition.endsAt)) {
      throw grantError('المنحة خارج فترة الإصدار المسموحة')
    }
    if (definition.scope === 'PROGRAM'
      && !definition.programs.some((item) => item.programId === quote.programId)) {
      throw grantError('البرنامج غير مشمول بهذه المنحة')
    }
    if (definition.scope === 'INDIVIDUAL') {
      const target = await tx.scholarshipGrantOperation.findFirst({
        where: { definitionId: quote.policy.id, status: 'TARGETED' },
        select: { userId: true, admissionId: true },
      })
      if (!target || target.userId !== quote.userId || target.admissionId !== quote.admissionId) {
        throw grantError('مستفيد المنحة الفردية لا يطابق الطالب الحالي')
      }
    }
    // Free seats (and the one-scholarship hold) of reservations whose codes
    // have all expired, under the row locks above, before the checks below
    // read the operation ledger.
    await releaseStaleGrantOperations(tx, { userId: quote.userId ?? undefined })
    await releaseStaleGrantOperations(tx, { definitionId: definition.id, programId: quote.programId ?? undefined })
    const invoice = await tx.payment.findUnique({
      where: { id: quote.paymentId },
      include: { admission: { select: { id: true, userId: true, programId: true } } },
    })
    if (!invoice || invoice.status !== 'UNPAID'
      || invoice.admission?.id !== quote.admissionId
      || invoice.admission?.userId !== quote.userId
      || invoice.admission?.programId !== quote.programId
      || amountCents(invoice) !== quote.invoiceBaseCents) {
      throw grantError('تغيرت الفاتورة أو صاحبها؛ أعد معاينة المنحة قبل الإصدار')
    }
    const coveredInvoices = await tx.payment.findMany({
      where: { id: { in: quote.paymentIds } },
      select: { id: true, status: true, purpose: true, amount: true, amountCents: true },
    })
    if (coveredInvoices.length !== quote.paymentIds.length
      || coveredInvoices.some((item) => item.status !== 'UNPAID')) {
      throw grantError('تغيرت فواتير الرسوم المشمولة؛ لا يمكن إصدار المنحة الجزئية')
    }
    if (definition.coverage === 'BOTH' && definition.valueMode !== 'FULL') {
      const tuitionInvoices = coveredInvoices.filter((item) => item.purpose === 'TUITION')
      if (tuitionInvoices.length !== 1 || amountCents(tuitionInvoices[0]) !== quote.baseCents) {
        throw grantError('تغير أساس احتساب خصم الدراسة؛ أعد المعاينة')
      }
    }
    if (definition.coverage !== 'REGISTRATION') {
      const otherIssue = await tx.scholarshipGrantOperation.findFirst({
        where: {
          userId: quote.userId,
          agentId: null,
          accreditationType: null,
          status: { in: ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] },
          definition: { is: { coverage: { in: ['TUITION', 'BOTH'] } } },
        },
        select: { id: true },
      })
      if (otherIssue) throw grantError('يوجد إصدار منحة دراسية قائم لهذا الطالب أو قيد المراجعة')
      const otherCode = await tx.paymentWaiverCode.findFirst({
        where: {
          OR: [
            { status: 'APPROVED' },
            { status: { in: ['ISSUED', 'VERIFIED'] }, expiresAt: { gt: new Date() } },
          ],
          waiverType: { in: ['PARTIAL_TUITION', 'FULL_SCHOLARSHIP'] },
          payment: {
            is: {
              agentId: null,
              purpose: { in: ['APPLICATION_FEE', 'TUITION', 'TUITION_INSTALLMENT'] },
              OR: [{ userId: quote.userId }, { admission: { is: { userId: quote.userId } } }],
            },
          },
        },
        select: { id: true },
      })
      if (otherCode) throw grantError('لدى الطالب منحة دراسية قديمة سارية؛ يمنع إصدار منحة ثانية')
    }
    const seatRule = definition.programs.find((item) => item.programId === quote.programId)
    if (seatRule?.seats != null) {
      if (!Number.isSafeInteger(seatRule.seats) || seatRule.seats < 1) throw grantError('عدد مقاعد المنحة غير صالح')
      const occupied = await tx.scholarshipGrantOperation.count({
        where: {
          definitionId: definition.id, programId: quote.programId,
          status: { in: ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] },
        },
      })
      if (occupied >= seatRule.seats) throw grantError('اكتملت المقاعد المتاحة لهذا البرنامج')
    }
    return tx.scholarshipGrantOperation.create({
      data: {
        definitionId: definition.id, userId: quote.userId,
        admissionId: quote.admissionId, programId: quote.programId,
        status: 'ISSUING', expectedCodes: 1,
        expectedCents: quote.grantCents, createdById: adminId,
      },
    })
  })
}

// Accreditation twin of reserveGrantOperation: serializes issuance for one
// agent application under its row lock (plus the user row when the
// applicant has an account), re-validates the policy, the invoice and the
// one-scholarship hold inside the lock, then reserves the operation.
// No per-type seat caps for accreditation in v1 — seats are a
// student-campaign feature; the one-scholarship hold is the binding rule.
async function reserveAccreditationGrantOperation(quote: GrantQuote, adminId: string) {
  return db.$transaction(async (tx) => {
    if (quote.agentId) {
      const agentRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "AgentApplication" WHERE id = ${quote.agentId} FOR UPDATE`
      if (agentRows.length !== 1) throw grantError('تعذر تثبيت طلب الاعتماد وقت إصدار المنحة')
    }
    if (quote.userId) {
      const userRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "User" WHERE id = ${quote.userId} FOR UPDATE`
      if (userRows.length !== 1) throw grantError('تعذر تثبيت هوية صاحب الطلب وقت إصدار المنحة')
    }
    const policyRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "ScholarshipDefinition" WHERE id = ${quote.policy.id} FOR UPDATE`
    if (policyRows.length !== 1) throw grantError('تعذر تثبيت تعريف المنحة وقت الإصدار')
    const definition = await tx.scholarshipDefinition.findUnique({
      where: { id: quote.policy.id },
    })
    assertQuotePolicyVersion(definition, quote)
    if (!definition?.active) throw grantError('تم إيقاف هذه المنحة')
    if ((definition.startsAt && new Date() < definition.startsAt)
      || (definition.endsAt && new Date() > definition.endsAt)) {
      throw grantError('المنحة خارج فترة الإصدار المسموحة')
    }
    if (!definition.accreditationTypes?.length) throw grantError('هذه المنحة للطلاب وليست لطلبات الاعتماد')
    if (definition.scope === 'PROGRAM' && quote.accreditationType
      && !definition.accreditationTypes.includes(quote.accreditationType)) {
      throw grantError('نوع الاعتماد غير مشمول بهذه المنحة')
    }
    if (definition.scope === 'INDIVIDUAL') {
      const target = await tx.scholarshipGrantOperation.findFirst({
        where: { definitionId: quote.policy.id, status: 'TARGETED' },
        select: { userId: true, agentId: true, accreditationType: true },
      })
      if (!target || target.agentId !== quote.agentId
        || (target.userId && quote.userId && target.userId !== quote.userId)) {
        throw grantError('مستفيد المنحة الفردية لا يطابق طلب الاعتماد الحالي')
      }
    }
    // Free the hold of reservations whose codes have all expired, under
    // the row locks above, before the checks below read the ledger.
    await releaseStaleGrantOperations(tx, { agentId: quote.agentId || undefined })
    const invoice = await tx.payment.findUnique({
      where: { id: quote.paymentId },
      include: { agent: { select: { id: true, userId: true, accreditationType: true } } },
    })
    if (!invoice || invoice.status !== 'UNPAID'
      || invoice.agent?.id !== quote.agentId
      || (invoice.agent?.userId && quote.userId && invoice.agent.userId !== quote.userId)
      || invoice.agent?.accreditationType !== quote.accreditationType
      || amountCents(invoice) !== quote.invoiceBaseCents) {
      throw grantError('تغيرت الفاتورة أو صاحبها؛ أعد معاينة المنحة قبل الإصدار')
    }
    const coveredInvoices = await tx.payment.findMany({
      where: { id: { in: quote.paymentIds } },
      select: { id: true, status: true, purpose: true, amount: true, amountCents: true },
    })
    if (coveredInvoices.length !== quote.paymentIds.length
      || coveredInvoices.some((item) => item.status !== 'UNPAID')) {
      throw grantError('تغيرت فواتير الرسوم المشمولة؛ لا يمكن إصدار المنحة الجزئية')
    }
    if (quote.waiverType !== 'APPLICATION_FEE') {
      const otherIssue = await tx.scholarshipGrantOperation.findFirst({
        where: {
          agentId: quote.agentId,
          status: { in: ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] },
          definition: { is: { coverage: { in: ['TUITION'] } } },
        },
        select: { id: true },
      })
      if (otherIssue) throw grantError('يوجد إصدار منحة اعتماد قائم لهذا الطلب أو قيد المراجعة')
      const otherCode = await tx.paymentWaiverCode.findFirst({
        where: {
          OR: [
            { status: 'APPROVED' },
            { status: { in: ['ISSUED', 'VERIFIED'] }, expiresAt: { gt: new Date() } },
          ],
          waiverType: { in: ['PARTIAL_TUITION', 'FULL_SCHOLARSHIP'] },
          payment: { is: { OR: [{ agentId: quote.agentId }] } },
        },
        select: { id: true },
      })
      if (otherCode) throw grantError('لهذا الطلب منحة اعتماد سارية؛ يمنع إصدار منحة ثانية')
    }
    return tx.scholarshipGrantOperation.create({
      data: {
        definitionId: definition.id, userId: quote.userId,
        admissionId: null, programId: null,
        agentId: quote.agentId, accreditationType: quote.accreditationType,
        status: 'ISSUING', expectedCodes: 1,
        expectedCents: quote.grantCents, createdById: adminId,
      },
    })
  })
}

async function reserveResearcherGrantOperation(quote: GrantQuote, adminId: string) {
  return db.$transaction(async (tx) => {
    if (quote.userId) {
      const userRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "User" WHERE id = ${quote.userId} FOR UPDATE`
      if (userRows.length !== 1) throw grantError('تعذر تثبيت هوية الباحث وقت إصدار المنحة')
    }
    const policyRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "ScholarshipDefinition" WHERE id = ${quote.policy.id} FOR UPDATE`
    if (policyRows.length !== 1) throw grantError('تعذر تثبيت تعريف المنحة وقت الإصدار')
    const definition = await tx.scholarshipDefinition.findUnique({ where: { id: quote.policy.id } })
    assertQuotePolicyVersion(definition, quote)
    if (!definition?.active) throw grantError('تم إيقاف هذه المنحة')
    if ((definition.startsAt && new Date() < definition.startsAt)
      || (definition.endsAt && new Date() > definition.endsAt)) {
      throw grantError('المنحة خارج فترة الإصدار المسموحة')
    }
    if (!definition.accreditationTypes?.includes(RESEARCHER_ACCREDITATION_TYPE)) {
      throw grantError('هذه المنحة ليست مخصصة لبرنامج الباحث الأكاديمي')
    }
    if (definition.scope === 'INDIVIDUAL') {
      const target = await tx.scholarshipGrantOperation.findFirst({
        where: { definitionId: quote.policy.id, status: 'TARGETED' },
        select: { userId: true, admissionId: true },
      })
      const matchesUser = Boolean(target?.userId && quote.userId && target.userId === quote.userId)
      const matchesAdmission = Boolean(target?.admissionId && quote.admissionId && target.admissionId === quote.admissionId)
      if (!target || (!matchesUser && !matchesAdmission)) {
        throw grantError('مستفيد المنحة الفردية لا يطابق الباحث الحالي')
      }
    }
    // Same stale release the student/accreditation twins run, under the
    // locks above, before the duplicate checks below read the ledger.
    await releaseStaleGrantOperations(tx, { userId: quote.userId ?? undefined })
    // Lock the invoice row itself and re-prove EVERYTHING the quote was
    // priced on — owner, admission, program, purpose, researcher slug and
    // coverage fit — from the fresh row, not the pre-lock quote. The quote
    // is recomputed in POST, but an invoice reassigned or re-purposed
    // between that quote and this reservation must refuse here, exactly
    // like the student twin compares admission/owner/program.
    const invoiceRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Payment" WHERE id = ${quote.paymentId} FOR UPDATE`
    if (invoiceRows.length !== 1) throw grantError('تعذر تثبيت الفاتورة وقت إصدار المنحة')
    const invoice = await tx.payment.findUnique({
      where: { id: quote.paymentId },
      include: {
        admission: { select: { id: true, programId: true, userId: true, programRef: { select: { slug: true } } } },
        academicResearchSubmission: { select: { userId: true, researcher: { select: { admissionId: true, userId: true } } } },
      },
    })
    const purpose = String(invoice?.purpose || '').toUpperCase()
    const isAccreditationFee = purpose === 'RESEARCHER_RENEWAL'
      || (purpose === 'SERVICE_FEE' && invoice?.admission?.programRef?.slug === 'academic-researcher-accreditation')
    const isPeerReviewFee = purpose === 'RESEARCH_PEER_REVIEW'
    const coverageFits = (definition.coverage === 'TUITION' && isAccreditationFee)
      || (definition.coverage === 'PEER_REVIEW' && isPeerReviewFee)
      || (definition.coverage === 'RESEARCH_BOTH' && (isAccreditationFee || isPeerReviewFee))
    const invoiceAdmissionId = invoice?.admission?.id || invoice?.academicResearchSubmission?.researcher?.admissionId || null
    const invoiceProgramId = invoice?.admission?.programId || null
    const invoiceUserId = invoice?.userId || invoice?.admission?.userId
      || invoice?.academicResearchSubmission?.userId || invoice?.academicResearchSubmission?.researcher?.userId || null
    if (!invoice || invoice.status !== 'UNPAID' || invoice.agentId
      || amountCents(invoice) !== quote.invoiceBaseCents
      || !quote.paymentPurpose || purpose !== quote.paymentPurpose
      || !coverageFits
      || invoiceUserId !== quote.userId
      || invoiceAdmissionId !== quote.admissionId
      || invoiceProgramId !== quote.programId) {
      throw grantError('تغيرت الفاتورة أو صاحبها أو غرضها؛ أعد معاينة المنحة قبل الإصدار')
    }
    if (Number(invoice.waivedAmountCents || 0) > 0 || Number(invoice.waivedAmount || 0) > 0) {
      throw grantError('تم تطبيق منحة أو إعفاء مسبق على هذه الفاتورة؛ لا يُسمح بتكرار منحة أخرى فوق نفس الفاتورة')
    }
    const existingCode = await tx.paymentWaiverCode.findFirst({
      where: { paymentId: invoice.id, status: { in: ['ISSUED', 'VERIFIED', 'APPROVED'] } },
      select: { status: true },
    })
    if (existingCode) {
      throw grantError(
        existingCode.status === 'APPROVED'
          ? 'تم تطبيق منحة أو إعفاء مسبق على هذه الفاتورة؛ لا يُسمح بتكرار منحة أخرى فوق نفس الفاتورة'
          : 'يوجد كود إعفاء نشط مرتبط بالفاتورة',
      )
    }
    // Same invoice, organized layer: a still-occupying operation LINKED to
    // this invoice (including a stuck INCOMPLETE whose code is no longer
    // live) blocks a second grant on it until the admin settles it.
    const linkedOperation = await tx.scholarshipGrantOperation.findFirst({
      where: {
        status: { in: ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] },
        links: { some: { paymentId: invoice.id } },
      },
      select: { id: true },
    })
    if (linkedOperation) {
      throw grantError('يوجد عملية منحة قائمة أو عالقة مرتبطة بهذه الفاتورة؛ سوّها قبل إصدار منحة جديدة عليها')
    }
    // An operation row carries no paymentId, so an UNLINKED ISSUING or
    // INCOMPLETE researcher operation cannot be told apart from one that
    // is minting a code for THIS invoice right now (reservation commits
    // before the code issuer runs). Serialize only that in-flight window:
    // once the first grant is ISSUED and linked, a different invoice for
    // the same researcher issues normally. This is deliberately NOT a
    // one-grant-per-person rule — issued accreditation, peer-review and
    // renewal grants on different invoices stay allowed; any wider limit
    // is the owner's policy decision, not a code guess.
    const inFlightOperation = await tx.scholarshipGrantOperation.findFirst({
      where: {
        userId: quote.userId,
        accreditationType: RESEARCHER_ACCREDITATION_TYPE,
        status: { in: ['ISSUING', 'INCOMPLETE'] },
        links: { none: {} },
      },
      select: { id: true },
    })
    if (inFlightOperation) {
      throw grantError('يوجد إصدار منحة باحث قيد التنفيذ أو عالق لهذا الباحث؛ أكمله أو سوّ العملية العالقة ثم أعد المحاولة')
    }
    return tx.scholarshipGrantOperation.create({
      data: {
        definitionId: definition.id,
        userId: quote.userId,
        admissionId: quote.admissionId,
        programId: quote.programId,
        agentId: null,
        accreditationType: RESEARCHER_ACCREDITATION_TYPE,
        status: 'ISSUING',
        expectedCodes: 1,
        expectedCents: quote.grantCents,
        createdById: adminId,
      },
    })
  })
}

export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json().catch(() => ({}))
    if ((body.action === 'CREATE_POLICY' || body.action === 'ISSUE_POLICY') && !grantOrganizationReady()) {
      return grantOrganizationUnavailable()
    }
    if (body.action === 'CREATE_POLICY') {
      const policy = await createOrganizedPolicy(body, admin)
      return NextResponse.json({ policy }, { status: 201 })
    }
    if (body.action === 'ISSUE_POLICY') {
      const quote = await grantQuote(cleanText(body.paymentId, 80), cleanText(body.policyId, 60))
      if (quote.signature !== String(body.signature || '')) {
        return NextResponse.json({ error: 'تغيّرت الفاتورة أو قيمة المنحة منذ المعاينة؛ أعد المعاينة قبل إصدار الكود', code: 'GRANT_QUOTE_CHANGED' }, { status: 409 })
      }
      const operation = quote.agentId
        ? await reserveAccreditationGrantOperation(quote, admin.id)
        : quote.accreditationType === RESEARCHER_ACCREDITATION_TYPE
          ? await reserveResearcherGrantOperation(quote, admin.id)
          : await reserveGrantOperation(quote, admin.id)
      const reason = quote.policy.reason + ' [GRANT:' + quote.policy.id + ']'
      let result: Awaited<ReturnType<typeof createPaymentWaiverCode>>
      try {
        // Preserve the one established financial code issuer and its delivery.
        result = await createPaymentWaiverCode({
          paymentId: quote.paymentId,
          waiverType: quote.waiverType,
          requestedAmount: quote.requestedAmount,
          reason,
          actor: { id: admin.id, name: admin.name || admin.email || 'Admin' },
        })
      } catch (issueError) {
        // The existing engine can persist a code before a delivery failure.
        // Never free the reserved seat when an unlinked code may exist.
        const possiblyIssued = await db.paymentWaiverCode.findFirst({
          where: { paymentId: quote.paymentId, reason,
            createdAt: { gte: operation.createdAt } },
          select: { id: true },
        }).catch(() => null)
        await db.scholarshipGrantOperation.update({
          where: { id: operation.id },
          data: { status: possiblyIssued ? 'INCOMPLETE' : 'CANCELLED' },
        }).catch((error) => console.error('Failed to reconcile grant operation after issuance error:', error))
        throw issueError
      }
      try {
        await db.$transaction(async (tx) => {
          await tx.scholarshipGrantLink.create({
            data: {
              definitionId: quote.policy.id, operationId: operation.id,
              waiverCodeId: result.waiver.id, paymentId: quote.paymentId,
              userId: quote.userId, admissionId: quote.admissionId, programId: quote.programId,
              agentId: quote.agentId, accreditationType: quote.accreditationType,
              percentBps: quote.policy.valueMode === 'PERCENT' ? Math.round(quote.policy.value * 100) : null,
              baseCents: quote.baseCents, grantCents: quote.grantCents,
            },
          })
          await tx.scholarshipGrantOperation.update({
            where: { id: operation.id },
            data: { status: 'ISSUED' },
          })
        })
      } catch (linkError) {
        await db.scholarshipGrantOperation.update({
          where: { id: operation.id }, data: { status: 'INCOMPLETE' },
        }).catch((error) => console.error('Failed to quarantine unlinked grant:', error))
        console.error('Organized scholarship code issued but ledger linking failed:', linkError)
        throw grantError('صدر الكود ولكن ربط العملية لم يكتمل. تم منع الاعتماد ويجب أن تراجع الإدارة العملية قبل إعادة المحاولة')
      }
      await audit({ id: admin.id, name: admin.name || admin.email || 'Admin' },
        'GRANT_POLICY_ISSUED', 'ScholarshipGrantOperation', operation.id,
        quote.policy.title + ' — ' + quote.summary)
      await pruneWaitlistsQuietly(operation.userId)
      return NextResponse.json({ ...result, quote, operationId: operation.id })
    }
    const paymentId = cleanText(body.paymentId, 80)
    const waiverType = cleanText(body.waiverType, 40)
    const reason = cleanText(body.reason)
    const requestedAmount = body.requestedAmount === undefined || body.requestedAmount === null || body.requestedAmount === '' ? null : Number(body.requestedAmount)
    if (!paymentId) return NextResponse.json({ error: 'معرّف الفاتورة مطلوب' }, { status: 400 })
    // During rollout the established waiver issuer remains unchanged. Once
    // organized grants are enabled, creation must pass the server-side grant
    // eligibility, seat and operation guards via ISSUE_POLICY. Lifecycle
    // actions (resend, verify, approve, cancel) remain available separately.
    if (grantOrganizationReady()) {
      return NextResponse.json({
        error: 'إصدار الإعفاءات أصبح عبر إدارة المنح بعد اختيار سياسة مستحقة ومعاينتها.',
        code: 'GRANT_POLICY_REQUIRED',
      }, { status: 409 })
    }
    if (!isPaymentWaiverType(waiverType)) return NextResponse.json({ error: 'نوع الإعفاء غير صحيح' }, { status: 400 })
    const result = await createPaymentWaiverCode({
      paymentId,
      waiverType,
      reason,
      requestedAmount,
      actor: { id: admin.id, name: admin.name || admin.email || 'Admin' },
      expiresDays: Number(body.expiresDays || 7),
    })
    const createdPayment = await db.payment.findUnique({
      where: { id: paymentId },
      select: { userId: true, admission: { select: { userId: true } } },
    }).catch(() => null)
    await pruneWaitlistsQuietly(createdPayment?.userId || createdPayment?.admission?.userId)
    return NextResponse.json({
      code: result.code, waiver: result.waiver, emailStatus: result.emailStatus,
      whatsapp: result.whatsapp, whatsappArchiveWarning: result.whatsappArchiveWarning,
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    if (e?.code === 'GRANT_NOT_ELIGIBLE' || e?.code === 'GRANT_QUOTE_CHANGED') return NextResponse.json({ error: e.message, code: e.code }, { status: e.status || 409 })
    if (e instanceof ActivePaymentWaiverExistsError || e?.code === 'ACTIVE_WAIVER_EXISTS') {
      return NextResponse.json({ error: e.message, code: 'ACTIVE_WAIVER_EXISTS' }, { status: 409 })
    }
    // لا تعكس نص الخطأ الداخلي (Prisma/قاعدة بيانات) إلى المتصل: رسالة
    // عامة للواجهة، والخطأ الحقيقي كاملاً في سجل الخادم فقط.
    console.error('payment waiver code creation failed:', e)
    return NextResponse.json({ error: 'تعذر توليد كود الإعفاء' }, { status: 400 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json().catch(() => ({}))
    const action = cleanText(body.action, 40).toUpperCase()
    if (['TOGGLE_POLICY', 'UPDATE_POLICY'].includes(action) && !grantOrganizationReady()) return grantOrganizationUnavailable()
    if (action === 'UPDATE_POLICY') {
      return NextResponse.json({ policy: await updateOrganizedPolicy(body, admin) })
    }
    if (action === 'TOGGLE_POLICY') {
      const id = policyId(body.policyId)
      if (typeof body.active !== 'boolean') throw grantError('يجب تحديد حالة المنحة المطلوبة صراحةً', 400)
      const active = body.active as boolean
      const updated = await db.$transaction(async (tx) => {
        const row = await lockPolicy(tx, id)
        assertPolicyVersion(row, body.expectedUpdatedAt)
        if (row.active === active) return toGrantPolicy(row)
        const record = await tx.scholarshipDefinition.update({
          where: { id }, data: { active, updatedAt: nextPolicyVersion(row) },
          include: policyRelations,
        })
        return toGrantPolicy(record)
      })
      await audit({ id: admin.id, name: admin.name || admin.email || 'Admin' }, 'GRANT_POLICY_TOGGLED', 'ScholarshipDefinition', id, updated.title + ' — ' + (updated.active ? 'نشطة' : 'موقوفة'))
      return NextResponse.json({ policy: updated })
    }
    if (action === 'RESEND') {
      const paymentId = cleanText(body.paymentId, 80)
      if (!paymentId) return NextResponse.json({ error: 'معرّف الفاتورة مطلوب' }, { status: 400 })
      // Organized grants: never mint a replacement code for a grant
      // operation that is no longer ISSUED. After the stale-release closes
      // an expired operation, its seat may already belong to another
      // student, and the approval guard would refuse the replacement
      // forever — refuse the resend up front and point at a fresh issuance
      // instead of handing out a code that can never be approved. Legacy
      // codes (no [GRANT:] marker) keep the historical behavior untouched.
      let preOperationClosed = false
      try {
        const currentCode = await db.paymentWaiverCode.findFirst({
          where: { paymentId, status: 'ISSUED' },
          orderBy: { createdAt: 'desc' },
          select: { id: true, reason: true },
        })
        const preMarker = currentCode?.reason?.match(/\[GRANT:([a-zA-Z0-9_-]{1,80})\]/)
        if (preMarker && currentCode) {
          const preLink = await db.scholarshipGrantLink.findFirst({
            where: { waiverCodeId: currentCode.id },
            select: { operationId: true },
          })
          const preOperation = preLink?.operationId ? await db.scholarshipGrantOperation.findUnique({
            where: { id: preLink.operationId },
            select: { status: true },
          }) : null
          preOperationClosed = !preOperation || preOperation.status === 'CANCELLED'
        }
      } catch (error) {
        // The preflight must never break the historical resend path: if its
        // reads fail, the resend proceeds exactly as before.
        console.error('Resend grant-operation preflight failed; continuing with the resend:', error)
      }
      if (preOperationClosed) {
        return NextResponse.json({
          error: 'عملية المنحة المرتبطة بهذا الكود مغلقة وتحرر مقعدها؛ لا يمكن إعادة الإرسال. أعِد إصدار المنحة من جديد عبر تنظيم المنح.',
          code: 'GRANT_OPERATION_CLOSED',
        }, { status: 409 })
      }
      // Historical resends continue through the same engine without any extra
      // preflight reads. Only organized codes have post-resend ledger linking.
      const result = await resendPaymentWaiverCode({ paymentId, actor: { id: admin.id, name: admin.name || admin.email || 'Admin' } })
      const marker = result.waiver.reason?.match(/\[GRANT:([a-zA-Z0-9_-]{1,80})\]/)
      let organizationWarning: string | undefined
      if (marker) {
        try {
          const oldLink = await db.scholarshipGrantLink.findFirst({
            where: { definitionId: marker[1], paymentId },
            orderBy: { createdAt: 'desc' },
          })
          if (!oldLink?.operationId) throw new Error('NO_ORGANIZATION_LINK')
          // Link under the operation's row lock, re-checking its status
          // inside the lock: if a release closed the operation after the
          // preflight, the replacement is NOT linked to a cancelled
          // operation (the approval guard would refuse it forever) and
          // the admin is warned instead of seeing a silent success.
          const linkData = {
            definitionId: oldLink.definitionId,
            operationId: oldLink.operationId,
            waiverCodeId: result.waiver.id,
            paymentId,
            userId: oldLink.userId,
            admissionId: oldLink.admissionId,
            programId: oldLink.programId,
            agentId: oldLink.agentId || null,
            accreditationType: oldLink.accreditationType || null,
            percentBps: oldLink.percentBps,
            baseCents: oldLink.baseCents,
            grantCents: oldLink.grantCents,
          }
          if (typeof db.$transaction === 'function') {
            const linked = await db.$transaction(async (tx: any) => {
              if (typeof tx.$queryRaw === 'function') {
                await tx.$queryRaw`SELECT id FROM "ScholarshipGrantOperation" WHERE id = ${oldLink.operationId} FOR UPDATE`
              }
              const current = await tx.scholarshipGrantOperation.findUnique({
                where: { id: oldLink.operationId },
                select: { status: true },
              })
              if (!current || current.status === 'CANCELLED') return false
              await tx.scholarshipGrantLink.create({ data: linkData })
              return true
            })
            if (!linked) throw new Error('GRANT_OPERATION_CLOSED_AT_LINK')
          } else {
            await db.scholarshipGrantLink.create({ data: linkData })
          }
        } catch (error) {
          console.error('Waiver reissued, but organization ledger could not be linked:', error)
          organizationWarning = 'تم إنشاء كود جديد لكن ربط المنحة بحاجة لمراجعة الإدارة؛ يمنع الاعتماد حتى التصحيح'
        }
      }
      return NextResponse.json({
        code: result.code, waiver: result.waiver, emailStatus: result.emailStatus,
        whatsapp: result.whatsapp, whatsappArchiveWarning: result.whatsappArchiveWarning, organizationWarning,
      })
    }
    if (action === 'RESOLVE_GRANT_OPERATION') {
      // Admin settlement for operations stuck in ISSUING or INCOMPLETE.
      // RELEASE frees the seat only when no live code depends on the
      // operation — neither a linked code nor any live code sitting on
      // the operation's payments — so settlement can never orphan money.
      // RESTORE returns a quarantined operation to ISSUED only when its
      // link set is complete and at least one linked code is live.
      const operationId = cleanText(body.operationId, 80)
      const decision = body.decision === 'RESTORE' ? 'RESTORE' : 'RELEASE'
      if (!operationId) return NextResponse.json({ error: 'معرف العملية مطلوب', code: 'GRANT_OPERATION_REQUIRED' }, { status: 400 })
      const outcome = await db.$transaction(async (tx: any) => {
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM "ScholarshipGrantOperation" WHERE id = ${operationId} FOR UPDATE`
        }
        const operation = await tx.scholarshipGrantOperation.findUnique({ where: { id: operationId } })
        if (!operation) return { status: 404, body: { error: 'العملية غير موجودة', code: 'GRANT_OPERATION_NOT_FOUND' } }
        if (!['ISSUING', 'INCOMPLETE'].includes(operation.status)) {
          return { status: 409, body: { error: 'هذه العملية ليست عالقة؛ حالتها الحالية: ' + operation.status, code: 'GRANT_OPERATION_NOT_STUCK' } }
        }
        const links = await tx.scholarshipGrantLink.findMany({ where: { operationId }, select: { waiverCodeId: true, paymentId: true } })
        const linkedCodes = links.length
          ? await tx.paymentWaiverCode.findMany({ where: { id: { in: links.map((link: any) => link.waiverCodeId) } }, select: { status: true, expiresAt: true } })
          : []
        const anyLinkedLive = linkedCodes.some((code: any) => isLiveWaiverCode(code))
        if (decision === 'RELEASE') {
          // A live issuance request can still be between reservation and
          // creating the waiver. Do not let an operator free that seat early.
          if (operation.status === 'ISSUING' && Date.now() - new Date(operation.createdAt).getTime() < ABANDONED_ISSUING_AFTER_MS) {
            return { status: 409, body: { error: 'إصدار المنحة لا يزال ضمن مهلة التنفيذ؛ لا يمكن تحرير الحجز الآن.', code: 'GRANT_OPERATION_ISSUING_IN_PROGRESS' } }
          }
          if (anyLinkedLive) {
            return { status: 409, body: { error: 'يوجد كود حي مرتبط بهذه العملية؛ ألغِ الكود أولًا أو انتظر انتهاءه قبل تحرير المقعد.', code: 'GRANT_OPERATION_HAS_LIVE_CODE' } }
          }
          const paymentIds = [...new Set(links.map((link: any) => link.paymentId).filter(Boolean))]
          if (paymentIds.length) {
            const paymentCodes = await tx.paymentWaiverCode.findMany({ where: { paymentId: { in: paymentIds } }, select: { status: true, expiresAt: true } })
            if (paymentCodes.some((code: any) => isLiveWaiverCode(code))) {
              return { status: 409, body: { error: 'يوجد كود حي على فواتير هذه العملية؛ لا يمكن تحرير المقعد قبل إلغائه أو انتهائه.', code: 'GRANT_OPERATION_HAS_LIVE_CODE' } }
            }
          }
          // The code issuer commits its waiver before creating the organized
          // operation link. A crashed request can therefore leave ISSUING
          // with zero links but a real, live code on this admission (or
          // agent application). Query the underlying waiver ledger
          // independently of grant links. Any DB failure aborts this
          // transaction instead of freeing a seat.
          const hasLiveUnlinkedCode = operation.agentId
            ? await hasLiveWaiverOnAgent(tx, operation.agentId)
            : await hasLiveWaiverOnAdmission(tx, operation.admissionId)
          if (hasLiveUnlinkedCode) {
            return { status: 409, body: { error: operation.agentId ? 'يوجد كود حي لطلب الاعتماد، حتى لو لم يكتمل ربطه بعملية المنحة. لا يمكن تحرير الحجز قبل تسوية الكود.' : 'يوجد كود حي لطلب القبول، حتى لو لم يكتمل ربطه بعملية المنحة. لا يمكن تحرير المقعد قبل تسوية الكود.', code: 'GRANT_OPERATION_HAS_LIVE_CODE' } }
          }
          await tx.scholarshipGrantOperation.update({ where: { id: operationId }, data: { status: 'CANCELLED' } })
          return { status: 200, body: { ok: true, operationId, decision, operation }, audit: 'GRANT_OPERATION_RESOLVED_RELEASE' }
        }
        const expected = operation.expectedCodes || 0
        if (!links.length || (expected > 0 && links.length < expected) || !anyLinkedLive) {
          return { status: 409, body: { error: 'لا يمكن الاستعادة: روابط العملية غير مكتملة أو لا يوجد كود حي مرتبط بها.', code: 'GRANT_OPERATION_NOT_RESTORABLE' } }
        }
        await tx.scholarshipGrantOperation.update({ where: { id: operationId }, data: { status: 'ISSUED' } })
        return { status: 200, body: { ok: true, operationId, decision, operation }, audit: 'GRANT_OPERATION_RESOLVED_RESTORE' }
      })
      if (outcome.audit) {
        const resolvedOperation = outcome.body.operation
        await audit({ id: admin.id, name: admin.name || admin.email || 'Admin' }, outcome.audit, 'ScholarshipGrantOperation', operationId,
          'تسوية عملية منحة عالقة — ' + decision + ' — ' + (resolvedOperation.agentId ? 'طلب اعتماد ' + resolvedOperation.agentId : 'طالب ' + resolvedOperation.userId))
        if (decision === 'RELEASE') {
          await pruneWaitlistsQuietly(resolvedOperation.userId)
          // Accreditation operations hold no campaign seat and no waitlist.
          if (resolvedOperation.programId) {
            await notifyWaitlistForFreeSeats(db, resolvedOperation.definitionId, resolvedOperation.programId).catch(() => {})
          }
        }
      }
      const { audit: _audit, ...responseBody } = outcome.body as any
      return NextResponse.json(responseBody, { status: outcome.status })
    }


    const waiverId = cleanText(body.waiverId, 80)
    if (!waiverId) return NextResponse.json({ error: 'معرّف كود الإعفاء مطلوب' }, { status: 400 })

    if (action === 'APPROVE') {
      let approvedOperationId: string | null = null
      const existing = await db.paymentWaiverCode.findUnique({
        where: { id: waiverId },
        include: { payment: { include: { admission: { select: { id: true, programId: true, userId: true } }, agent: { select: { id: true, userId: true, accreditationType: true } } } } },
      })
      // Only organized codes contain this marker. Historical waivers continue
      // through the same financial engine with no extra approval prerequisites.
      const marker = existing?.reason?.match(/\[GRANT:([a-zA-Z0-9_-]{1,80})\]/)
      if (marker) {
        const policy = await loadGrantPolicy(marker[1])
        const link = await db.scholarshipGrantLink.findUnique({
          where: { waiverCodeId: waiverId },
          include: { operation: true },
        })
        if (!link || !link.operation || link.operation.definitionId !== policy.id) {
          return NextResponse.json({
            error: 'ربط المنحة بعملية إصدار مكتملة مفقود. لا يمكن اعتماد كود غير موثق.',
            code: 'GRANT_LINK_MISSING',
          }, { status: 409 })
        }
        const operation = link.operation
        const resumingAccreditation = existing?.status === 'APPROVED' &&
          !!existing.payment.agentId && existing.payment.purpose === 'ACCREDITATION'
        if ((operation.status !== 'ISSUED' && !(resumingAccreditation && operation.status === 'APPROVED')) || operation.expectedCodes < 1) {
          return NextResponse.json({
            error: 'عملية إصدار المنحة لم تكتمل أو تحتاج مراجعة؛ لا يجوز اعتماد جزء منها.',
            code: 'GRANT_OPERATION_INCOMPLETE',
          }, { status: 409 })
        }
        const operationLinks = await db.scholarshipGrantLink.findMany({
          where: { operationId: operation.id },
          select: { waiverCodeId: true, grantCents: true },
        })
        const linkedCodes = await db.paymentWaiverCode.findMany({
          where: { id: { in: operationLinks.map((item) => item.waiverCodeId) },
            status: { in: ['ISSUED', 'VERIFIED', 'APPROVED'] } },
          select: { id: true },
        })
        const currentCodes = new Set(linkedCodes.map((item) => item.id))
        const validLinks = operationLinks.filter((item) => currentCodes.has(item.waiverCodeId))
        const grantedCents = validLinks.reduce((total, item) => total + item.grantCents, 0)
        if (validLinks.length !== operation.expectedCodes || grantedCents !== operation.expectedCents) {
          return NextResponse.json({
            error: 'مجموعة أكواد المنحة غير مكتملة أو مبالغها غير متطابقة؛ يمنع الاعتماد.',
            code: 'GRANT_OPERATION_MISMATCH',
          }, { status: 409 })
        }
        const paymentAdmission = existing?.payment.admission
        const paymentAgent = existing?.payment.agent
        if (existing?.payment.agentId) {
          // Accreditation grant: the beneficiary is the agent application,
          // not a student admission.
          if (!paymentAgent
            || link.paymentId !== existing?.paymentId
            || link.agentId !== operation.agentId
            || paymentAgent.id !== link.agentId
            || paymentAgent.id !== operation.agentId
            || paymentAgent.accreditationType !== link.accreditationType
            || operation.accreditationType !== link.accreditationType
            || (link.userId || null) !== (operation.userId || null)
            || (paymentAgent.userId && operation.userId && paymentAgent.userId !== operation.userId)
            || (policy.scope === 'PROGRAM' && !(policy.accreditationTypes || []).includes(link.accreditationType || ''))
            || (policy.scope === 'INDIVIDUAL'
              && (policy.agentId !== link.agentId || (policy.targetUserId && link.userId && policy.targetUserId !== link.userId)))) {
            return NextResponse.json({
              error: 'تغير مستفيد المنحة أو نوع اعتماده؛ يلزم تصحيح إداري موثق قبل الاعتماد.',
              code: 'GRANT_PROGRAM_CHANGED',
            }, { status: 409 })
          }
        } else if (!paymentAdmission
          || link.paymentId !== existing?.paymentId
          || link.userId !== operation.userId
          || paymentAdmission.userId !== operation.userId
          || paymentAdmission.id !== link.admissionId
          || paymentAdmission.programId !== link.programId
          || operation.admissionId !== link.admissionId
          || operation.programId !== link.programId
          || (policy.scope === 'PROGRAM' && (link.programId === null || !policy.programIds.includes(link.programId)))
          || (policy.scope === 'INDIVIDUAL'
            && (policy.admissionId !== link.admissionId || policy.targetUserId !== link.userId))) {
          return NextResponse.json({
            error: 'تغير مستفيد المنحة أو تخصصه؛ يلزم تصحيح إداري موثق قبل الاعتماد.',
            code: 'GRANT_PROGRAM_CHANGED',
          }, { status: 409 })
        }
        if (operation.status === 'ISSUED') approvedOperationId = operation.id
      }
      const payment = await approvePaymentWaiver({
        waiverId, actor: { id: admin.id, name: admin.name || admin.email || 'Admin' },
      })
      // The financial engine commits independently. A later metadata sync
      // problem must never be reported as a failed financial approval.
      let organizationWarning: string | undefined
      if (approvedOperationId) {
        try {
          const synced = await db.scholarshipGrantOperation.updateMany({
            where: { id: approvedOperationId, status: 'ISSUED' },
            data: { status: 'APPROVED' },
          })
          if (synced.count !== 1) {
            const persisted = await db.scholarshipGrantOperation.findUnique({ where: { id: approvedOperationId }, select: { status: true } })
            if (persisted?.status !== 'APPROVED') organizationWarning = 'اعتمد الإعفاء ماليًا، لكن سجل المنحة يحتاج مراجعة إدارية'
          }
        } catch (error) {
          console.error('Financial waiver approved but grant operation sync failed:', error)
          organizationWarning = 'اعتمد الإعفاء ماليًا، لكن تحديث سجل المنحة تعذّر؛ المقعد لا يزال محجوزًا للمراجعة'
        }
      }
      // Accreditation grants never touch student waitlists.
      if (!existing?.payment?.agentId) {
        await pruneWaitlistsQuietly(existing?.payment?.userId || existing?.payment?.admission?.userId)
      }
      return NextResponse.json({ payment, organizationWarning })
    }
    if (action === 'REJECT' || action === 'CANCEL') {
      const status = action === 'REJECT' ? 'REJECTED' : 'CANCELLED'
      const waiver = await db.paymentWaiverCode.findUnique({ where: { id: waiverId }, include: { payment: true } })
      if (!waiver) return NextResponse.json({ error: 'كود الإعفاء غير موجود' }, { status: 404 })
      if (action === 'REJECT' && waiver.status === 'APPROVED') {
        return NextResponse.json({ error: 'لا يمكن رفض إعفاء معتمد. استخدم إلغاء الإعفاء لإعادة الفاتورة لحالتها.' }, { status: 400 })
      }
      let result: any
      let decidedStatus = waiver.status
      try {
        result = await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${waiver.paymentId} FOR UPDATE`
          // إعادة قراءة الكود والفاتورة داخل المعاملة بعد قفل صف الفاتورة:
          // اللقطة المقروءة قبل المعاملة قد تسبق اعتماداً متزامناً التزم
          // أثناء انتظار القفل، فبناء قرار الرفض/الإلغاء وخطة العكس عليها
          // يترك الكود «ملغياً» والفاتورة ما زالت معفاة والتفعيل قائماً.
          // كل القرارات أدناه تُبنى على القراءة الطازجة، والقلب نفسه مشروط
          // بالحالة المرصودة (CAS) فيُكشف أي تغيير لا يمر بقفل الفاتورة.
          const fresh = await tx.paymentWaiverCode.findUnique({ where: { id: waiverId }, include: { payment: true } })
          if (!fresh?.payment) throw new WaiverDecisionConflictError()
          decidedStatus = fresh.status
          // قرار مطابق اتُّخذ متزامناً وانتهى: نجاح بلا أي كتابة إضافية.
          if (fresh.status === status) {
            const settledWaiver = await tx.paymentWaiverCode.findUnique({ where: { id: waiverId } })
            return { waiver: settledWaiver, payment: fresh.payment }
          }
          if (action === 'REJECT' && fresh.status === 'APPROVED') throw new WaiverDecisionConflictError()
          // حارس إلغاء الإعفاء على فاتورته نفسها: مخطط أمان العكس يفحص
          // الفواتير الشقيقة المسددة ويستبعد فاتورة الإعفاء نفسها، وإعادة
          // الضبط أدناه تمسح حقول السداد — فلو دفع الطالب باقي فاتورة
          // إعفاء جزئي فصارت PAID بإيصال، كان الإلغاء يمحو سداداً حقيقياً
          // ويرجع 200. البصمة النقدية هنا: حالة PAID، أو ختم إيصال/دفع
          // على فاتورة غير معفاة ليس من صنع الإعفاء (إيصال الإعفاء نفسه
          // يُختم بطريقة WAIVER على فاتورة WAIVED، وهو مسار الإلغاء
          // الآمن القائم ولا يدخل هذا الحارس). الحارس في جسم مسار
          // الإلغاء نفسه فيعمل سواء ارتبطت الفاتورة بقبول أم لا.
          if (action === 'CANCEL' && fresh.status === 'APPROVED') {
            const own = fresh.payment
            const cashCollected = own.status === 'PAID'
              || (own.status !== 'WAIVED' && (!!own.receiptNo || !!own.paidAt) && own.method !== 'WAIVER')
            if (cashCollected) throw new WaiverCancelUnsafeError()
          }
          // إلغاء كود معتمد مرتبط بقبول: خطط عكس التفعيل أولاً — إن لم يكن
          // آمناً تُرفض العملية كلها (409) قبل أي كتابة.
          const reversal = action === 'CANCEL' && fresh.status === 'APPROVED' && fresh.payment.admissionId
            ? await planWaiverCancelReversal(tx, fresh)
            : null
          const flipped = await tx.paymentWaiverCode.updateMany({
            where: { id: waiverId, status: fresh.status },
            data: { status },
          })
          if (flipped.count === 0) throw new WaiverDecisionConflictError()
          const updatedWaiver = await tx.paymentWaiverCode.findUnique({ where: { id: waiverId } })
          let updatedPayment: any = null
          if (action === 'CANCEL' && fresh.status === 'APPROVED') {
            const originalCents = Math.max(Number(fresh.payment.originalAmountCents || 0), Number(fresh.payment.amountCents || 0) + Number(fresh.payment.waivedAmountCents || 0))
            const originalAmount = originalCents > 0 ? originalCents / 100 : Number(fresh.payment.originalAmount || fresh.payment.amount || 0)
            updatedPayment = await tx.payment.update({
              where: { id: fresh.paymentId },
              data: {
                status: 'UNPAID',
                amount: originalAmount,
                amountCents: Math.round(originalAmount * 100),
                waivedAmount: 0,
                waivedAmountCents: 0,
                waiverStatus: 'CANCELLED',
                waiverReason: fresh.payment.waiverReason ? `${fresh.payment.waiverReason} — تم إلغاء الإعفاء المعتمد` : 'تم إلغاء الإعفاء المعتمد',
                waiverApprovedById: null,
                waiverApprovedAt: null,
                paidAt: null,
                method: null,
                receiptNo: null,
              },
            })
            if (reversal) {
              for (const sibling of reversal.siblings) {
                const siblingOriginalCents = Math.max(Number(sibling.originalAmountCents || 0), Number(sibling.amountCents || 0) + Number(sibling.waivedAmountCents || 0))
                const siblingOriginalAmount = siblingOriginalCents > 0 ? siblingOriginalCents / 100 : Number(sibling.originalAmount || sibling.amount || 0)
                await tx.payment.update({
                  where: { id: sibling.id },
                  data: {
                    status: 'UNPAID',
                    amount: siblingOriginalAmount,
                    amountCents: Math.round(siblingOriginalAmount * 100),
                    waivedAmount: 0,
                    waivedAmountCents: 0,
                    waiverStatus: 'CANCELLED',
                    waiverReason: sibling.waiverReason ? `${sibling.waiverReason} — تم إلغاء الإعفاء المعتمد` : 'تم إلغاء الإعفاء المعتمد',
                    waiverApprovedById: null,
                    waiverApprovedAt: null,
                    paidAt: null,
                    method: null,
                    receiptNo: null,
                  },
                })
              }
              if (reversal.admissionData) {
                const admissionId = fresh.payment.admissionId
                if (!admissionId) throw new WaiverCancelUnsafeError()
                await tx.admissionApplication.update({ where: { id: admissionId }, data: reversal.admissionData })
              }
              if (reversal.enrollmentUpdate) {
                await tx.enrollment.update({ where: { id: reversal.enrollmentUpdate.id }, data: reversal.enrollmentUpdate.data })
              }
            } else if (fresh.waiverType === 'FULL_SCHOLARSHIP' && fresh.payment.admissionId) {
              await tx.admissionApplication.update({ where: { id: fresh.payment.admissionId }, data: { scholarshipFull: false } }).catch(() => null)
            }
          } else {
            updatedPayment = await tx.payment.updateMany({ where: { id: fresh.paymentId, waiverStatus: { in: ['REQUESTED', 'VERIFIED'] } }, data: { waiverStatus: status } })
          }
          // Release an organized campaign seat only when every code in its
          // operation is terminal. This runs in the SAME financial reversal
          // transaction, so a failed reversal cannot release a seat.
          const organized = fresh.reason?.match(/\[GRANT:([a-zA-Z0-9_-]{1,80})\]/)
          if (organized) {
            const link = await tx.scholarshipGrantLink.findUnique({
              where: { waiverCodeId: waiverId },
              select: { operationId: true },
            })
            if (link?.operationId) {
              const linked = await tx.scholarshipGrantLink.findMany({
                where: { operationId: link.operationId },
                select: { waiverCodeId: true },
              })
              if (linked.length) {
                const codes = await tx.paymentWaiverCode.findMany({
                  where: { id: { in: linked.map((item) => item.waiverCodeId) } },
                  select: { id: true, status: true },
                })
                if (codes.length === linked.length
                  && codes.every((code) => ['CANCELLED', 'REJECTED', 'EXPIRED'].includes(code.status))) {
                  await tx.scholarshipGrantOperation.updateMany({
                    where: {
                      id: link.operationId,
                      status: { in: ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] },
                    },
                    data: { status: 'CANCELLED' },
                  })
                }
              }
            }
          }
          return { waiver: updatedWaiver, payment: updatedPayment }
        })
      } catch (e: any) {
        if (e instanceof WaiverCancelUnsafeError || e?.code === 'WAIVER_CANCEL_UNSAFE') {
          return NextResponse.json({ error: e.message, code: 'WAIVER_CANCEL_UNSAFE' }, { status: 409 })
        }
        if (e instanceof WaiverDecisionConflictError || e?.code === 'WAIVER_DECISION_CONFLICT') {
          return NextResponse.json({ error: e.message, code: 'WAIVER_DECISION_CONFLICT' }, { status: 409 })
        }
        throw e
      }
      await audit({ id: admin.id, name: admin.name || admin.email || 'Admin' }, `PAYMENT_WAIVER_${status}`, 'Payment', waiver.paymentId, `${waiver.codePreview} — ${waiver.waiverType}${decidedStatus === 'APPROVED' ? ' — إعادة الفاتورة إلى UNPAID' : ''}`)
      // If this decision closed an organized grant operation, a campaign
      // seat just freed: invite the head of that campaign's waitlist.
      // Notification failure never fails the financial decision.
      try {
        const grantLink = await db.scholarshipGrantLink.findUnique({
          where: { waiverCodeId: waiverId },
          select: { operationId: true },
        })
        if (grantLink?.operationId) {
          const operation = await db.scholarshipGrantOperation.findUnique({
            where: { id: grantLink.operationId },
            select: { status: true, definitionId: true, programId: true },
          })
          if (operation?.status === 'CANCELLED' && operation.programId) {
            await notifyWaitlistForFreeSeats(db, operation.definitionId, operation.programId)
          }
        }
      } catch (notifyError) {
        console.error('Failed to notify scholarship waitlist after cancellation:', notifyError)
      }
      return NextResponse.json(result)
    }

    return NextResponse.json({ error: 'إجراء غير مدعوم' }, { status: 400 })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    if (e?.code === 'GRANT_NOT_ELIGIBLE' || (typeof e?.code === 'string' && e.code.startsWith('GRANT_POLICY_'))) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: e.status || 409 })
    }
    return NextResponse.json({ error: e?.message || 'تعذر تحديث الإعفاء' }, { status: 400 })
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    if (!grantOrganizationReady()) return grantOrganizationUnavailable()
    const id = policyId(req.nextUrl.searchParams.get('policyId'))
    await deleteOrganizedPolicy(id, req.nextUrl.searchParams.get('expectedUpdatedAt'), admin)
    return NextResponse.json({ deleted: true, policyId: id })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    if (e?.code === 'GRANT_NOT_ELIGIBLE' || (typeof e?.code === 'string' && e.code.startsWith('GRANT_POLICY_'))) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: e.status || 409 })
    }
    console.error('Grant policy deletion failed:', e)
    return NextResponse.json({ error: 'تعذر حذف المنحة' }, { status: 400 })
  }
}
