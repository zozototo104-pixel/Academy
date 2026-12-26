import { db } from '@/lib/db'
import type { Prisma } from '@prisma/client'
import { nextCertSerial, nextReceiptNo } from '@/lib/settings'
import { notify, audit } from '@/lib/notify'
import { isAactTestEmail } from '@/lib/prod-safety'
import { emailCertificateIssued, emailPaymentReceipt, emailFinalRegistration } from '@/lib/mailer'
import { getAdmissionTuitionPlan, inferTotalTuition, tuitionPaidTotal } from '@/lib/tuition-installments'
import { readRefundActivationSnapshot, projectWithoutPaidRefundClaims, lockRefundActivationScope } from '@/lib/learning-cohort-refund-claims'
import { grantGeminiLiveCredit } from '@/lib/live-usage-guard'
import { paymentAmountDollars } from '@/lib/money'
import { tuitionCollectionRefusal } from '@/lib/tuition-collection'
import { admissionPaymentSettled } from '@/lib/tuition-ledger'
import { readOriginalWaitingRecovery, recoveredThesisDeadline, readWaitingActivationActivity, RecoveredWaitingActivationError } from '@/lib/recovered-waiting-activation'
import { readExplicitAdmissionLedger, resolveCollectionAdmissionId, TuitionCollectionOriginConflict, TUITION_ORIGIN_CONFLICT, TUITION_ORIGIN_ERROR } from '@/lib/tuition-admission-ledger'
import { captureEnrollmentSnapshot } from '@/lib/rules-snapshot'
import { ensureSemesterStates } from '@/lib/semester-lifecycle'
import { reserveDeferredAdmission } from '@/lib/learning-waiting-registration'
import { isHumanLecturerAdmission } from '@/lib/study-mode-choice'
import { WAITING_HUMAN_ENROLLMENT_STATUS } from './enrollment-status'
import { ADMISSION_SUPERVISOR_PLAN_DERIVED, derivePlanSupervisorId } from '@/lib/admission-supervisor-linking'
import { randomBytes } from 'crypto'
import { accreditationHolderName, accreditationCategoryInvoiceSettled } from '@/lib/accreditation-certificate'

const ACC_TYPE_LABEL_SETTLE: Record<string, string> = {
  COMPANY: 'اعتماد هيئة تدريبية (شركة/مؤسسة/مركز)',
  CONSULTANT: 'اعتماد مستشار دولي',
  TRAINER: 'اعتماد مدرب دولي معتمد',
  QUALITY: 'اعتماد الجودة',
}

// حارس نطاق إصدار الشهادة عند السداد — دالة نقية قابلة للاختبار:
// الشهادة تُصدر فقط لفاتورة رسوم فئة اعتماد على طلب معتمد بلا شهادة.
// مدفوعات الطلاب (تقديم/رسوم دراسية) ورسوم تقديم الاعتماد نفسها لا
// تصدر شهادة أبداً؛ شهادات الطلاب من المسار الأكاديمي فقط.
export function accreditationCertificateDue(
  payment: { purpose?: string | null; agentId?: string | null; status?: string | null; amount?: number | null; amountCents?: number | null },
  agent: { status?: string | null; kind?: string | null; revokedAt?: unknown; certificates?: unknown[] | null } | null,
): boolean {
  const settled = accreditationCategoryInvoiceSettled(payment)
  return (
    payment.purpose === 'ACCREDITATION' &&
    !!payment.agentId &&
    settled &&
    !!agent &&
    agent.status === 'APPROVED' &&
    !agent.revokedAt &&
    agent.kind === 'ACCREDITATION' &&
    !(agent.certificates && agent.certificates.length > 0)
  )
}

// All paid/waived category invoices converge on the exact linked invoice
// and an application-level lock. Never trust the caller's stale status.
// Only the transaction that creates the certificate dispatches notices.
export async function issueAccreditationCertificateIfDue(
  client: any,
  payment: { id?: string | null; purpose?: string | null; agentId?: string | null },
  source: 'PAYMENT' | 'WAIVER' = 'PAYMENT',
): Promise<string | null> {
  if (!payment.id || !payment.agentId || payment.purpose !== 'ACCREDITATION') return null
  let issued: { serial: string; agent: any } | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      issued = await client.$transaction(async (tx: any) => {
        // Same ordering as waiver settlement: payment, then beneficiary.
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${payment.id} FOR UPDATE`
        const fresh = await tx.payment.findUnique({ where: { id: payment.id } })
        if (!fresh || fresh.agentId !== payment.agentId || fresh.purpose !== 'ACCREDITATION') return null
        await tx.$queryRaw`SELECT id FROM "AgentApplication" WHERE id = ${fresh.agentId} FOR UPDATE`
        const agent = await tx.agentApplication.findUnique({ where: { id: fresh.agentId }, include: { certificates: true } })
        if (!agent || !accreditationCertificateDue(fresh, agent)) return null
        const serial = await nextCertSerial(tx)
        await tx.certificate.create({
          data: {
            serial,
            qrToken: randomBytes(16).toString('hex'),
            type: 'ACCREDITATION',
            holderName: accreditationHolderName(agent),
            program: ACC_TYPE_LABEL_SETTLE[agent.accreditationType || ''] || 'اعتماد دولي',
            country: agent.country,
            agentId: agent.id,
          },
        })
        return { serial, agent }
      })
      break
    } catch (error: any) {
      // A serial conflict aborts the PostgreSQL transaction. Start fresh
      // and recheck the linked invoice and certificate before retrying.
      if (error?.code !== 'P2002' || attempt === 2) throw error
    }
  }
  if (!issued) return null
  const { serial, agent } = issued
  const agentOwner = agent.email ? await client.user.findUnique({ where: { email: agent.email }, select: { id: true } }).catch(() => null) : null
  if (agentOwner?.id) {
    await notify(
      agentOwner.id,
      'AGENT',
      'تم إصدار شهادة اعتمادك',
      `تم إصدار شهادة الاعتماد رقم ${serial} باسم ${accreditationHolderName(agent)} بعد ${source === 'WAIVER' ? 'إعفاء' : 'سداد'} رسوم الفئة. راجع بوابتك أو صفحة التحقق.`,
      'agent'
    ).catch(() => {})
  }
  if (agent.email) {
    await emailCertificateIssued(agent.email, agent.repName, ACC_TYPE_LABEL_SETTLE[agent.accreditationType || ''] || 'اعتماد دولي', serial).catch(() => {})
  }
  return serial
}

// ===== تسوية فاتورة: تُستخدم من تأكيد الدفع داخل المنصة ومن Webhook المزودين =====
// تُطبق آثار السداد الكاملة: الإيصال + تحويل حالة طلب الالتحاق + تفعيل التسجيل + الإشعارات والبريد

export interface SettleResult {
  ok: boolean
  error?: string
  code?: string
  payment?: any
  receiptNo?: string
}

type FinalizeAdmissionAfterSettlementOptions = {
  source: 'PAYMENT' | 'WAIVER'
  actor?: { id?: string | null; name: string } | null
  payment?: any
  receiptNo?: string
  amountDollars?: number
  // استئناف بعد عطل سابق: تُنفَّذ انتقالات الحالة المحروسة فقط، وتُتخطّى
  // إشعارات/رسائل الإيصال حتى لا تتكرر على الطالب.
  resume?: boolean
}

// A freshly activated student must carry a durable ENROLLMENT snapshot:
// the progression gate uses its provenance even when a program has no
// configured semester windows. Never silently treat a failed write as a
// grandfathered legacy enrollment; payment settlement can retry its effects.
export async function initializeAcademicEnrollment(tx: any, enrollment: {
  id: string; userId: string; programId: string; createdAt: Date | string; academicStartedAt: Date | string | null; extensionDays?: number | null
}, requireExactOpenWindows = false) {
  const snapshot = await captureEnrollmentSnapshot(tx, enrollment, 'ENROLLMENT')
  if (!snapshot) throw new Error('ENROLLMENT_RULES_SNAPSHOT_REQUIRED')
  const program = await tx.program.findUnique({
    where: { id: enrollment.programId },
    select: { category: true, maxStudyDays: true, semestersCount: true },
  })
  if (!program) throw new Error('ENROLLMENT_PROGRAM_NOT_FOUND')
  // seq2272/2281: verify every window before the caller's commit — a
  // still-suspended or dateless OPEN window aborts the transaction.
  const states = await ensureSemesterStates(tx, enrollment, program, { requireExactOpenWindows })
  for (const state of states) {
    if (state.status === 'SUSPENDED_WAITING') throw new Error('SEMESTER_STATE_STILL_SUSPENDED')
    if (state.status === 'OPEN' && (!state.openedAt || !state.submissionDeadline
      || new Date(state.openedAt).getTime() >= new Date(state.submissionDeadline).getTime())) {
      throw new Error('SEMESTER_STATE_WINDOW_INVALID')
    }
  }
}

// إنشاء الالتحاق متسامح مع سباق الإنشاء: مسارا تسوية (تأكيد دفع نقدي
// واعتماد إعفاء) قد يصلا إلى تفعيل نفس القبول في اللحظة نفسها، فيجد كلٌّ
// منهما «لا التحاق» ثم يصطدم إنشاء الخاسر بقيد تفرد (userId, programId)
// فيرمي P2002 — وفي مسار الإعفاء يُستدعى التفعيل بعد التزام المعاملة بلا
// أي صيد، فيرى المشرف خطأ 500 رغم أن المال التزم والالتحاق موجود من
// الفائز. عند الاصطدام نعيد قراءة صف الفائز ونكمل بقية آثار التفعيل
// عليه (اللقطة وحالات الفصول محروسة بـcreate-once فلا تتكرر). كل
// المستدعين الحاليين يمررون عميل الجذر (db) في وضع الالتزام التلقائي،
// فإعادة القراءة بعد الاصطدام آمنة؛ داخل معاملة تفاعلية حقيقية تُبطل
// PostgreSQL المعاملة عند P2002 ولا يصلح معها إلا إعادة تنفيذها كلها.
async function createEnrollmentAfterRace(tx: any, userId: string, programId: string, studyMode?: string | null, admissionId?: string | null) {
  try {
    return await tx.enrollment.create({
      data: { userId, programId, status: 'ACTIVE', legacyBookAccess: true, ...(studyMode ? { studyMode } : {}), ...(admissionId ? { admissionId } : {}) },
    })
  } catch (error: any) {
    if (error?.code !== 'P2002') throw error
    const winner = await tx.enrollment.findUnique({ where: { userId_programId: { userId, programId } } })
    if (!winner) throw error
    return winner
  }
}

// A recorded FK is authoritative: neither a matching user/program nor a
// concurrent unique-constraint winner proves another admission's enrollment.
// Do not change legacy null-FK behavior here; it needs separate evidence.
function hasDifferentAdmission(enrollment: { admissionId?: string | null }, admissionId: string): boolean {
  return !!enrollment.admissionId && enrollment.admissionId !== admissionId
}

// ربط مشرف الخطة عند التفعيل (إصلاح الجذر — التعبئة التلقائية):
// يُشتق مشرف الخطة المعتمدة فقط إن لم يكن للطلب مشرف مسمّى ولا قرار
// إداري سابق (supervisorAt فارغ)؛ ويُكتب مع تحديث الحالة نفسه عند
// إنشاء/تفعيل الالتحاق فعلًا — لا في فرع الانتظار المؤجل. مشرف الدفعة
// لا يُكتب أبدًا: دوره إضافي ولا يمنح صلاحيات تصحيح أو ملف طالب.
async function derivePlanSupervisorForActivation(tx: any, app: { supervisorId?: string | null; supervisorAt?: Date | string | null; programId?: string | null; studyModeChoice?: string | null }): Promise<string | null> {
  if (!app || app.supervisorId || app.supervisorAt || app.studyModeChoice === 'AI_SELF_STUDY') return null
  return derivePlanSupervisorId(tx, app.programId)
}

// سجل العلامة الذي يثبت مصدر الإشراف (لقائمة الفجوات وإثبات المصدر) —
// يُكتب مباشرة عبر tx لا عبر مساعد audit الذي يستخدم العميل العام
// ويبتلع الأخطاء. تغيير مشرف الخطة لاحقًا لا يحرّك هذا الربط أبدًا.
async function recordPlanSupervisorDerived(tx: any, app: { id: string; programId?: string | null }, planSupervisorId: string, source: 'SETTLEMENT' | 'LAUNCH', actor: { id?: string | null; name: string } | null, previousId?: string | null) {
  await tx.auditLog.create({ data: { actorId: actor?.id ?? null, actorName: actor?.name ?? source, action: ADMISSION_SUPERVISOR_PLAN_DERIVED, entity: 'AdmissionApplication', entityId: app.id, details: JSON.stringify({ planSupervisorId, previousId: previousId ?? null, programId: app.programId ?? null, source }) } })
}

// كتابة رابط التفعيل ذرّيًا (AUD-238-004): انتقال الحالة + التعيين +
// سجل مصدره ينجحون معًا أو يتراجعون معًا بمعاملة DB قصيرة. الكتابة
// مشروطة ببقاء حقلي المشرف فارغين لحظة الكتابة نفسها (count صفر يعني
// سبقنا تعيين آخر فتُكتب الحالة وحدها دون تعبئة ولا علامة)؛ والبريد
// والتنبيهات تبقى خارج المعاملة كما هي. كل المستدعين الحاليين يمررون
// عميل الجذر (db) فالمعاملة القصيرة آمنة هنا — ومسار الإطلاق مجمّع
// أصلًا بمعاملته فلا يمر من هنا. تعيد true فقط إن غيّرت هذه المحاولة
// الحالة فعلًا؛ محاولة متزامنة سبقتها تعيد false فلا تنبيه ولا بريد
// ولا سجل تفعيل منها.
async function writeActivationLink(tx: any, app: { id: string; programId?: string | null; status?: string | null }, newStatus: string, planSupervisorId: string | null, actor: { id?: string | null; name: string } | null): Promise<boolean> {
  if (planSupervisorId) {
    const filled = await tx.admissionApplication.updateMany({ where: { id: app.id, status: app.status, supervisorId: null, supervisorAt: null }, data: { status: newStatus, supervisorId: planSupervisorId, supervisorAt: new Date(), supervisionMode: 'HYBRID' } })
    if (filled.count === 1) {
      await recordPlanSupervisorDerived(tx, app, planSupervisorId, 'SETTLEMENT', actor)
      return true
    }
  }
  return writeActivationStatusOnly(tx, app, newStatus)
}

// انتقال الحالة وحده، مشروطًا ببقاء الحالة كما قُرئت — محاولة متزامنة
// سبقتنا تعني count صفر فلا تنبيه ولا بريد ولا سجل تفعيل منها.
async function writeActivationStatusOnly(tx: any, app: { id: string; status?: string | null }, newStatus: string): Promise<boolean> {
  const moved = await tx.admissionApplication.updateMany({ where: { id: app.id, status: app.status }, data: { status: newStatus } })
  return moved.count > 0
}


// Free pre-launch switch keeps the SAME enrollment row (seq2210/2213
// contract): activation writes academicStartedAt with NO cohort only on
// exact FK + original recovery audit + STUDY_MODE_SWITCHED_TO_AI audit +
// identity + AI choice + released/absent waiting row, as a one-time CAS.
// seq2238: re-read, evidence, CAS, thesis-deadline rebase, rules snapshot
// and semester-window rebase all run inside ONE transaction — a root
// client opens it, a transaction client (free switch) is used as-is, and
// FOR UPDATE is never issued on the global/autocommit client.
export async function activateSameWaitingEnrollmentForAi(client: any, existing: any, app: any) {
  if (!existing || existing.status !== WAITING_HUMAN_ENROLLMENT_STATUS) return null
  // A transaction client has no $connect; a Proxy fixture may fabricate
  // $transaction on it, so root detection requires both (seq2281).
  if (typeof client?.$transaction === 'function' && typeof client?.$connect === 'function') {
    return client.$transaction((tx: any) => activateSameWaitingEnrollmentForAiTx(tx, existing, app))
  }
  return activateSameWaitingEnrollmentForAiTx(client, existing, app)
}

async function activateSameWaitingEnrollmentForAiTx(tx: any, existing: any, app: any) {
  // Lock order matches the free switch and recovery: admission, then
  // enrollment. Identity and choice are re-read under those locks; the
  // caller's stale copies never govern.
  if (typeof tx.$queryRaw === 'function') {
    await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${app.id} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${existing.id} FOR UPDATE`
  }
  const [freshApp, fresh] = await Promise.all([
    tx.admissionApplication.findUnique({ where: { id: app.id },
      select: { id: true, userId: true, programId: true, status: true, studyModeChoice: true, thesisDeadline: true } }),
    tx.enrollment.findUnique({ where: { id: existing.id } }),
  ])
  if (!freshApp || freshApp.userId !== app.userId || freshApp.programId !== app.programId
    || freshApp.studyModeChoice !== 'AI_SELF_STUDY') return null
  if (!fresh || fresh.status !== WAITING_HUMAN_ENROLLMENT_STATUS || fresh.admissionId !== app.id
    || fresh.userId !== app.userId || fresh.programId !== app.programId || fresh.academicStartedAt) return null
  const [waiting, switches] = await Promise.all([
    tx.learningWaitingRegistration.findUnique({ where: { admissionId: app.id },
      select: { userId: true, programId: true, cohortId: true, activatedAt: true, releasedAt: true } }),
    tx.auditLog.findMany({ where: { entity: 'AdmissionApplication', entityId: app.id, action: 'STUDY_MODE_SWITCHED_TO_AI', actorId: app.userId }, select: { details: true } }),
  ])
  if (waiting && (waiting.userId !== app.userId || waiting.programId !== app.programId || waiting.cohortId || waiting.activatedAt || !waiting.releasedAt)) return null
  if (switches.length !== 1) return null
  let decision: any
  try { decision=JSON.parse(switches[0].details??'') } catch { return null }
  if(decision?.programId!==app.programId||decision.to!=='AI_SELF_STUDY'||!['HUMAN_LECTURER','DOCUMENTED_LEGACY_WAITING'].includes(decision.from)||decision.feeCents!==0)return null
  const now = new Date()
  let deadline:Date|null
  try {
    const recovery=await readOriginalWaitingRecovery(tx,{userId:app.userId,programId:app.programId,admissionId:app.id,enrollmentId:fresh.id})
    if(!waiting&&(recovery.waitingRegistrationCreated!==false||decision.previousCohortId!==null))return null
    const activity=await readWaitingActivationActivity(tx,{userId:app.userId,programId:app.programId,admissionId:app.id},fresh)
    if(activity.issues.length)return null
    deadline=recoveredThesisDeadline(recovery,now)
  } catch(error) { if(error instanceof RecoveredWaitingActivationError)return null; throw error }
  const claimed = await tx.enrollment.updateMany({
    where: { id: fresh.id, status: WAITING_HUMAN_ENROLLMENT_STATUS, admissionId: app.id, academicStartedAt: null },
    data: { status: 'ACTIVE', studyMode: 'AI_SELF_STUDY', academicStartedAt: now },
  })
  if (claimed.count !== 1) return null
  await tx.admissionApplication.updateMany({ where: { id: app.id, userId: app.userId, programId: app.programId }, data: { thesisDeadline: deadline } })
  const activated = await tx.enrollment.findUnique({ where: { id: fresh.id } })
  // Snapshot freeze + suspended-window rebase commit or roll back with
  // the CAS above; a failure never leaves a half-activated enrollment.
  await initializeAcademicEnrollment(tx, activated, true)
  return activated
}

// seq2241/2242 boundary: the canonical reserve (eligibility, audit,
// notice, MANUAL/DATE gate) lives in Hamoud's learning-waiting-registration
// layer. Here we only consume its result: NO direct waiting-row creation,
// and an explicit HUMAN choice never activates study when reserve fails
// or declines — the admission stays held pre-launch instead.
async function reserveOrHoldExplicitHuman(tx: any, app: any, userId: string, programId: string): Promise<boolean> {
  const explicitHuman = app.studyModeChoice === 'HUMAN_LECTURER'
  let waiting = false
  try {
    waiting = await reserveDeferredAdmission(tx, app.id, userId, programId)
  } catch (error) {
    if (!explicitHuman) throw error
    console.error('reserveDeferred failed; explicit human held pre-plan', error)
    return true
  }
  if (!explicitHuman) return waiting
  if (waiting) return true
  // Reserve declined: only an already-ACTIVE enrollment officially linked
  // to this exact admission may proceed (settlement re-entry); every
  // other explicit-human case is held, never activated on payment alone.
  const prior = await tx.enrollment.findUnique({
    where: { userId_programId: { userId, programId } },
    select: { status: true, admissionId: true },
  })
  return !(prior && prior.status === 'ACTIVE' && prior.admissionId === app.id)
}

export async function finalizeAdmissionAfterSettlement(tx: any, admissionId: string, opts: FinalizeAdmissionAfterSettlementOptions = { source: 'PAYMENT' }) {
  const app = await tx.admissionApplication.findUnique({ where: { id: admissionId }, include: { enrollment: { select: { id: true } } } })
  if (!app) return null

  let linkedUserId = app.userId
  if (!linkedUserId && app.email) {
    const matchedUser = await tx.user.findUnique({ where: { email: app.email.trim().toLowerCase() }, select: { id: true, role: true } }).catch(() => null)
    if (matchedUser?.role === 'STUDENT') {
      linkedUserId = matchedUser.id
      await tx.admissionApplication.update({ where: { id: app.id }, data: { userId: linkedUserId } }).catch(() => {})
    }
  }
  if (linkedUserId) {
    await tx.payment.updateMany({ where: { admissionId: app.id, OR: [{ userId: null }, { NOT: { userId: linkedUserId } }] }, data: { userId: linkedUserId } }).catch(() => {})
  }

  // One normalized, locked financial snapshot for a new explicitly linked
  // enrollment. The receipt is already committed; this read holds no
  // Payment/Enrollment locks and performs no delivery or activation effects.
  const linkedSnapshot = app.enrollment ? await tx.$transaction(async (readTx: any) => {
    await readTx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${app.id} FOR UPDATE`
    const ledger = await readExplicitAdmissionLedger(readTx, app.id)
    if (!ledger?.app.enrollment) throw new TuitionCollectionOriginConflict()
    const [refundSnapshot, appeal] = await Promise.all([
      readRefundActivationSnapshot(readTx, ledger.payments, app.programId, linkedUserId),
      readTx.tuitionInstallmentAppeal.findFirst({
        where: { admissionId: app.id, status: { in: ['PENDING', 'APPROVED'] } },
        orderBy: { createdAt: 'desc' },
      }),
    ])
    return { ledger, ...refundSnapshot, appeal }
  }) : null
  const linkedLedger = linkedSnapshot?.ledger ?? null
  // Legacy admissions with no FK retain their prior reads and calculation.
  const all: any[] = linkedLedger ? linkedLedger.payments : await tx.payment.findMany({ where: { admissionId: app.id } })
  const { refundedIds, refundBlocked } = linkedSnapshot ?? await readRefundActivationSnapshot(tx, all, app.programId, linkedUserId)
  const hasPaidRefund = refundedIds.size > 0
  const available: any[] = projectWithoutPaidRefundClaims(all, refundedIds)
  const isSettled = admissionPaymentSettled
  const isTuition = (p: any) => ['TUITION', 'TUITION_INSTALLMENT'].includes(p.purpose)
  const rawTuition = all.filter(isTuition)
  const feeSettled = available.some((p: any) => p.purpose === 'APPLICATION_FEE' && isSettled(p))
  const tuitionSettled = available.some((p: any) => isTuition(p) && isSettled(p))
  let allSettled = available.length > 0 && available.every((p: any) => isSettled(p)) && (!rawTuition.length || tuitionSettled)

  let linkedCovered: number | null = null
  if (linkedLedger) {
    const due = inferTotalTuition(rawTuition, Number(linkedLedger.app.programRef?.price || 0))
    const covered = linkedLedger.app.scholarshipFull ? due : tuitionPaidTotal(available)
    linkedCovered = covered
    const nonTuitionSettled = available.filter((p: any) => !isTuition(p)).every((p: any) => isSettled(p))
    // A missing direct tuition row or a mere partial receipt never implies
    // full settlement; an explicit original may remain UNPAID as reference.
    allSettled = rawTuition.length > 0 && feeSettled && nonTuitionSettled &&
      (due > 0 ? covered >= due : tuitionSettled && rawTuition.every(p => isSettled(p)))
  } else if (hasPaidRefund && rawTuition.length > 0) {
    // After a PAID cohort refund, paying a small replacement invoice (e.g. $20 out of $500)
    // must never satisfy full settlement unless net covered tuition actually covers total due tuition.
    const fullGrant = available.some((p: any) => isTuition(p) && isSettled(p) && p.waiverType === 'FULL_SCHOLARSHIP' && p.waiverStatus === 'APPROVED')
    const nonTuitionSettled = available.filter((p: any) => !isTuition(p)).every((p: any) => isSettled(p))
    if (fullGrant) {
      allSettled = available.length > 0 && nonTuitionSettled
    } else {
      const program = app.programId
        ? await tx.program.findUnique({ where: { id: app.programId }, select: { price: true } })
        : null
      const due = inferTotalTuition(all, Number(program?.price || 0))
      const covered = tuitionPaidTotal(available)
      const tuitionFullyCovered = due > 0 ? covered >= due : tuitionSettled
      allSettled = available.length > 0 && nonTuitionSettled && tuitionFullyCovered
    }
  }

  const isExplicitAi = app.studyModeChoice === 'AI_SELF_STUDY'
  const shouldCheckDeferred = !isExplicitAi && (isHumanLecturerAdmission(app) || app.studyModeChoice == null)
  const enrollmentStudyMode = isExplicitAi ? 'AI_SELF_STUDY' : null

  if (opts.source === 'PAYMENT') {
    const payment = opts.payment
    const receiptNo = opts.receiptNo || payment?.receiptNo || ''
    const amountDollars = opts.amountDollars ?? (payment ? paymentAmountDollars(payment) : 0)
    const amountLabel = amountDollars.toFixed(2)
    if (payment && ['SERVICE_FEE', 'RESEARCHER_RENEWAL', 'RESEARCH_PEER_REVIEW'].includes(payment.purpose)) {
      const research = await import('@/lib/academic-research')
      if (await research.isAcademicResearcherAdmission(tx, app)) {
        if (payment.purpose === 'SERVICE_FEE') {
          await research.activateAcademicResearcherFromAdmission(db, app.id, opts.actor || null)
        }
        if (receiptNo && !opts.resume) {
          await notify(linkedUserId, 'PAYMENT', 'تم استلام دفعتك بنجاح',
            `سُددت فاتورة «${payment.description}» بمبلغ ${amountLabel}$ — رقم الإيصال ${receiptNo}.`,
            '/?view=dashboard&tab=payments')
          if (app.email) await emailPaymentReceipt(app.email, app.fullName, payment.invoiceNo, payment.description, amountDollars, receiptNo)
        }
        return { admissionId: app.id, userId: linkedUserId, allSettled, feeSettled, tuitionSettled, finalRegistration: false }
      }
    }
    const tuitionPlan = linkedSnapshot ? {
      appealStatus: linkedSnapshot.appeal?.status ?? null,
      approvedInitialAmount: linkedSnapshot.appeal?.approvedInitialAmount ?? null,
      paidTuition: linkedCovered ?? 0,
    } : await getAdmissionTuitionPlan(app.id)
    const installmentActivationReady =
      tuitionPlan?.appealStatus === 'APPROVED' &&
      app.status === 'AWAITING_TUITION' &&
      tuitionPlan.approvedInitialAmount !== null &&
      tuitionPlan.paidTuition >= tuitionPlan.approvedInitialAmount &&
      (!linkedSnapshot || (feeSettled && rawTuition.length > 0))
    let newStatus = app.status
    let finalRegistration = false
    let installmentRegistration = false

    // 1) بعد سداد رسوم التقديم (30$): الملف يُحوَّل تلقائياً للإدارة للدراسة والإقرار
    if (feeSettled && app.status === 'AWAITING_FEE') {
      newStatus = 'UNDER_REVIEW'
    }

    // 2) بعد موافقة الإدارة وسداد الرسوم الدراسية كاملة، أو قبول التقسيط وسداد الدفعة الأولى المعتمدة: تفعيل الالتحاق
    if (!refundBlocked && (allSettled || installmentActivationReady) && app.status === 'AWAITING_TUITION') {
      newStatus = app.supervisorId ? 'THESIS' : 'SUPERVISOR_ASSIGNED'
      finalRegistration = true
      installmentRegistration = !!installmentActivationReady && !allSettled
      if (app.programId && linkedUserId) {
        const waiting = shouldCheckDeferred
          ? await reserveOrHoldExplicitHuman(tx, app, linkedUserId, app.programId)
          : false
        if (waiting) {
          // Keep the admission open, retain the receipt path below, and do
          // not run the legacy final-registration notice or academic clocks.
          newStatus = app.status
          finalRegistration = false
        } else {
          const existingEnrollment = await tx.enrollment.findUnique({
            where: { userId_programId: { userId: linkedUserId, programId: app.programId } },
          })
          const switchedWaiting = await activateSameWaitingEnrollmentForAi(tx, existingEnrollment, app)
          if (existingEnrollment?.status === WAITING_HUMAN_ENROLLMENT_STATUS && !switchedWaiting) {
            // Waiting row: payment is preserved, study never activates.
            newStatus = app.status
            finalRegistration = false
          } else if (switchedWaiting) {
            await initializeAcademicEnrollment(tx, switchedWaiting)
          } else {
            const activeEnrollment = existingEnrollment || await createEnrollmentAfterRace(tx, linkedUserId, app.programId, enrollmentStudyMode, app.id)
            if (hasDifferentAdmission(activeEnrollment, app.id)) {
              // Keep the settled receipt and both admissions' identities;
              // do not initialize or announce final registration on a foreign FK.
              newStatus = app.status
              finalRegistration = false
            } else await initializeAcademicEnrollment(tx, activeEnrollment)
          }
        }
      }
    }

    let transitioned = false
    if (newStatus !== app.status) {
      const planSupervisorId = finalRegistration && linkedUserId ? await derivePlanSupervisorForActivation(tx, app) : null
      transitioned = planSupervisorId
        ? await tx.$transaction((ttx: any) => writeActivationLink(ttx, app, newStatus, planSupervisorId, opts.actor || null))
        : await writeActivationStatusOnly(tx, app, newStatus)
    }
    // A newer admission decision (or another settlement) may have won the CAS.
    // Only the successful fee transition can announce that the file awaits review.
    if (transitioned && app.status === 'AWAITING_FEE' && newStatus === 'UNDER_REVIEW') {
      const admins = await tx.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
      for (const a of admins) {
        await notify(
          a.id,
          'ADMISSION',
          'طلب التحاق بانتظار دراستكم وإقراركم',
          `المتقدم ${app.fullName} (${app.country}) سدد رسوم التقديم لطلب (${app.reference}) — برنامج: ${app.program}. الملف مكتمل بالمستندات — راجعه ووافق لإصدار فاتورة الرسوم الدراسية الكاملة.`,
          'admin'
        )
      }
    }
    if (payment && receiptNo && !opts.resume) {
      await notify(
        linkedUserId,
        'PAYMENT',
        'تم استلام دفعتك بنجاح',
        `سُددت فاتورة «${payment.description}» بمبلغ ${amountLabel}$ — رقم الإيصال ${receiptNo}.`,
        'dashboard'
      )
      if (app.email) {
        await emailPaymentReceipt(app.email, app.fullName, payment.invoiceNo, payment.description, amountDollars, receiptNo)
      }
      if (payment.purpose === 'SERVICE_FEE') {
        const admins = await tx.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
        for (const admin of admins) {
          await notify(
            admin.id,
            'SERVICE',
            'الخدمة مدفوعة وجاهزة للتنفيذ والتسليم',
            `تم سداد فاتورة خدمة «${app.program}» للعميل ${app.fullName} (${app.reference}) — رقم الإيصال ${receiptNo}. يمكن الآن رفع المخرج من قسم تنفيذ وتسليم الخدمة.`,
            'admin'
          )
        }
        await audit(opts.actor || null, 'SERVICE_READY_FOR_DELIVERY', 'AdmissionApplication', app.id, `${app.reference} — خدمة مدفوعة وجاهزة للتسليم`)
      }
    }
    if (finalRegistration && transitioned && linkedUserId) {
      await notify(
        linkedUserId,
        'ADMISSION',
        installmentRegistration ? 'تم تفعيل تسجيلك وفق خطة التقسيط المعتمدة' : 'التسجيل النهائي مكتمل — أهلاً بك في برنامجك!',
        installmentRegistration
          ? `تم تفعيل تسجيلك في «${app.program}» بعد سداد الدفعة الأولى المعتمدة. تذكير: لا يفتح امتحان الفصل الأول قبل سداد نصف الرسوم، ولا يفتح امتحان الفصل الثاني قبل سداد كامل المتبقي.`
          : `مبروك! بعد سداد الرسوم الدراسية كاملة أصبح تسجيلك النهائي في «${app.program}» فعالاً — يمكنك الآن الدخول لبوابة الطالب وقراءة الكتب المقررة والبدء مع مشرفك الذكي${app.supervisorId ? ' ومشرفك الأكاديمي' : ''}.`,
        'dashboard'
      )
      const student = await tx.user.findUnique({ where: { id: linkedUserId }, select: { email: true, name: true } })
      if (student) await emailFinalRegistration(student.email, student.name, app.program)
      await audit(
        { id: linkedUserId, name: app.fullName },
        'FINAL_REGISTRATION',
        'Enrollment',
        app.id,
        `تسجيل نهائي فعّال: ${app.fullName} — ${app.program} (${app.reference}) — ${receiptNo}`
      )
    }
    return { admissionId: app.id, userId: linkedUserId, allSettled, feeSettled, tuitionSettled, finalRegistration }
  }

  if (feeSettled && app.status === 'AWAITING_FEE' && !tuitionSettled) {
    await writeActivationStatusOnly(tx, app, 'AWAITING_TUITION')
  }

  if (!refundBlocked && allSettled && tuitionSettled && ['AWAITING_FEE', 'UNDER_REVIEW', 'AWAITING_TUITION'].includes(String(app.status || ''))) {
    const newStatus = app.supervisorId ? 'THESIS' : 'SUPERVISOR_ASSIGNED'
    // ترتيب الآثار (بند 7 — مرآة فرع PAYMENT): الالتحاق يُنشأ ويُهيَّأ
    // أولًا، وحالة القبول تُكتب بعده. كتابة الحالة أولًا كانت تجعل أي
    // عطل منتصف التفعيل (إنشاء الالتحاق مثلًا) يترك القبول متقدمًا بلا
    // التحاق وشرط دخول هذا الفرع منتفيًا — فلا ترى إعادة المحاولة
    // شيئًا تستأنفه ويضيع التفعيل بصمت رغم التزام المال.
    let activated = false
    let waiting = false
    let transitioned = false
    if (app.programId && linkedUserId) {
      waiting = shouldCheckDeferred
        ? await reserveOrHoldExplicitHuman(tx, app, linkedUserId, app.programId)
        : false
      if (!waiting) {
        const existingEnrollment = await tx.enrollment.findUnique({ where: { userId_programId: { userId: linkedUserId, programId: app.programId } } })
        const switchedWaiting = await activateSameWaitingEnrollmentForAi(tx, existingEnrollment, app)
        if (switchedWaiting) {
          await initializeAcademicEnrollment(tx, switchedWaiting)
          activated = true
        } else if (existingEnrollment && !['ACTIVE', 'COMPLETED', 'PENDING_PAYMENT'].includes(existingEnrollment.status)) {
          // Scholarship/waiver never activates a waiting or otherwise
          // inactive enrollment; receipt issuance below still runs.
          waiting = true
        } else {
          const foundEnrollment = existingEnrollment || await createEnrollmentAfterRace(tx, linkedUserId, app.programId, enrollmentStudyMode, app.id)
          if (hasDifferentAdmission(foundEnrollment, app.id)) {
            waiting = true
          } else {
            const activeEnrollment = foundEnrollment.status === 'PENDING_PAYMENT'
              ? await tx.enrollment.update({ where: { id: foundEnrollment.id }, data: { status: 'ACTIVE' } })
              : foundEnrollment
            await initializeAcademicEnrollment(tx, activeEnrollment)
            activated = true
          }
        }
      }
    }
    if (!waiting) {
      const planSupervisorId = activated ? await derivePlanSupervisorForActivation(tx, app) : null
      transitioned = await tx.$transaction(async (ttx: any) => {
        if (!(await writeActivationLink(ttx, app, newStatus, planSupervisorId, opts.actor || null))) return false
        await ttx.auditLog.create({ data: {
          actorId: opts.actor?.id ?? null, actorName: opts.actor?.name ?? opts.source,
          action: 'FINAL_REGISTRATION_BY_WAIVER', entity: 'AdmissionApplication', entityId: app.id,
          details: `${app.reference} — ${app.program}`,
        } })
        return true
      })
    }
    if (activated && transitioned && linkedUserId) {
      await notify(linkedUserId, 'ADMISSION', 'تم تفعيل تسجيلك بمنحة/إعفاء', `أصبح تسجيلك في «${app.program}» فعالاً.`, 'dashboard')
      const student = await tx.user.findUnique({ where: { id: linkedUserId }, select: { email: true, name: true } }).catch(() => null)
      if (student) await emailFinalRegistration(student.email, student.name, app.program)
    }
  }

  const waived = all.find((p: any) => p.status === 'WAIVED' && !p.receiptNo)
  if (waived) {
    const receiptNo = await nextReceiptNo()
    const receipt = await tx.payment.updateMany({
      where: { id: waived.id, status: 'WAIVED', receiptNo: null }, data: { receiptNo, method: 'WAIVER', paidAt: new Date() },
    })
    if (receipt.count === 1 && linkedUserId) await notify(linkedUserId, 'PAYMENT', 'تم اعتماد الإعفاء/المنحة', `تمت تسوية الفاتورة ${waived.invoiceNo} كإعفاء/منحة بقيمة 0$ — رقم الإيصال ${receiptNo}.`, 'dashboard')
  }
  return { admissionId: app.id, userId: linkedUserId, allSettled, feeSettled, tuitionSettled }
}

// آثار قلب الفاتورة إلى PAID: إنهاء الالتحاق، تفعيل التسجيل، رصيد الصوت،
// تنبيهات الوكالة/الاعتماد وإصدار شهادتها، والتدقيق الختامي. كل أثر محروس
// بحالته فلا يتكرر عند إعادة التشغيل — وهذا هو إصلاح فخ «مدفوعة بلا تفعيل»:
// إن تعطّلت الآثار بعد قلب الفاتورة في محاولة أولى، تستأنفها إعادة المحاولة
// (وضع resume: انتقالات الحالة فقط، بلا تكرار إشعارات/رسائل الإيصال).
async function applySettlementEffects(args: {
  payment: any
  updated: any
  receiptNo: string
  method: string
  actor: { id?: string | null; name: string }
  viaWebhook?: boolean
  resume: boolean
}): Promise<SettleResult> {
  const { payment, updated, receiptNo, method, actor, viaWebhook, resume } = args
  const amountDollars = paymentAmountDollars(payment)
  const amountLabel = amountDollars.toFixed(2)

  if (payment.admissionId) {
    await finalizeAdmissionAfterSettlement(db, payment.admissionId, {
      source: 'PAYMENT',
      actor,
      payment,
      receiptNo,
      amountDollars,
      resume,
    })
  }

  // Direct registration: the committed receipt survives any failure in
  // the academic activation transaction. No external delivery while locked.
  if (payment.enrollmentId && payment.purpose !== 'COHORT_TRANSFER_FEE' && payment.purpose !== 'COHORT_DEFERRAL_FEE') {
    const initial = await db.enrollment.findUnique({
      where: { id: payment.enrollmentId },
      select: { id: true, userId: true, programId: true, status: true },
    })
    if (initial?.status === 'PENDING_PAYMENT') {
      const activated = await db.$transaction(async tx => {
        // This scope lock is shared by participating refund writers; the
        // first adoption alone does not prevent non-participating writers.
        await lockRefundActivationScope(tx, initial.programId, initial.userId)
        await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${initial.id} FOR UPDATE`
        const enrollment = await tx.enrollment.findUnique({
          where: { id: initial.id },
          include: { program: { select: { titleAr: true } } },
        })
        if (!enrollment || enrollment.status !== 'PENDING_PAYMENT' ||
            enrollment.userId !== initial.userId || enrollment.programId !== initial.programId) return null
        // The receipt's canonical origin is part of the authorization
        // boundary. Do not wait holding Enrollment for a competing Payment lock.
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${payment.id} FOR SHARE NOWAIT`
        const freshPayment = await tx.payment.findUnique({
          where: { id: payment.id },
          select: { id: true, userId: true, enrollmentId: true, admissionId: true, status: true, purpose: true, receiptNo: true },
        })
        if (!freshPayment || freshPayment.status !== 'PAID' ||
            freshPayment.enrollmentId !== enrollment.id || (freshPayment.receiptNo || '') !== receiptNo ||
            freshPayment.purpose !== payment.purpose) return null
        const freshOrigin = await resolveCollectionAdmissionId(tx, freshPayment)
        if ((payment.admissionId ?? null) !== freshOrigin) return null
        const cohortRefunds = await tx.learningCohortRefundRequest.findMany({
          where: { programId: enrollment.programId, userId: enrollment.userId, status: { in: ['REQUESTED', 'APPROVED', 'PAID'] } },
          select: { status: true },
        })
        const hasPendingRefund = cohortRefunds.some(r => r.status === 'REQUESTED' || r.status === 'APPROVED')
        const hasPaidRefund = cohortRefunds.some(r => r.status === 'PAID')
        if (hasPendingRefund) return null
        if (hasPaidRefund) {
          const { readDirectEnrollmentActivationFinance } = await import('@/lib/tuition-installments')
          const { coverage, plan } = await readDirectEnrollmentActivationFinance(tx, enrollment.userId, enrollment.programId, enrollment.id)
          const installmentReady = Boolean(
            plan?.appealStatus === 'APPROVED' &&
            plan.approvedInitialAmount !== null &&
            plan.paidTuition >= plan.approvedInitialAmount
          )
          if (!(coverage.due <= 0 || coverage.covered >= coverage.due || installmentReady)) return null
        }
        await initializeAcademicEnrollment(tx, enrollment)
        const moved = await tx.enrollment.updateMany({
          where: { id: enrollment.id, userId: enrollment.userId, programId: enrollment.programId, status: 'PENDING_PAYMENT' },
          data: { status: 'ACTIVE' },
        })
        if (moved.count !== 1) throw new Error('DIRECT_ENROLLMENT_ACTIVATION_CONFLICT')
        const student = await tx.user.findUnique({ where: { id: enrollment.userId }, select: { email: true, name: true } })
        if (!isAactTestEmail(student?.email)) await tx.notification.create({ data: {
          userId: enrollment.userId,
          type: 'PAYMENT',
          title: 'تم تفعيل تسجيلك في البرنامج',
          body: `مبروك! بعد سداد الفاتورة أصبح تسجيلك في «${enrollment.program.titleAr}» فعالاً — يمكنك الآن الوصول لجميع الوحدات والاختبارات والمشرف الذكي.`,
          link: 'dashboard',
        } })
        await tx.auditLog.create({ data: {
          actorId: actor.id || null, actorName: actor.name || 'النظام', action: 'ACTIVATE_ENROLLMENT',
          entity: 'Enrollment', entityId: enrollment.id, details: `${enrollment.program.titleAr} — ${receiptNo}`,
        } })
        return { student, title: enrollment.program.titleAr }
      }, { isolationLevel: 'ReadCommitted' })
      if (activated?.student) await emailFinalRegistration(activated.student.email, activated.student.name, activated.title)
    }
  }

  // آثار سداد رسوم تحكيم البحث العلمي: نقل البحث إلى طابور التحكيم وتنبيه الإدارة
  if (payment.purpose === 'RESEARCH_PEER_REVIEW') {
    const { activateResearchSubmissionAfterReviewPayment } = await import('@/lib/academic-research')
    await activateResearchSubmissionAfterReviewPayment(db, updated.id, actor)
  }

  // آثار سداد تجديد اعتماد الباحث الأكاديمي السنوي: تمديد الصلاحية سنة جديدة تلقائياً
  if (payment.purpose === 'RESEARCHER_RENEWAL') {
    const { renewAcademicResearcherAfterPayment } = await import('@/lib/academic-research')
    await renewAcademicResearcherAfterPayment(db, updated.id, actor)
  }

  // آثار سداد باقة دقائق الصوت: إضافة الرصيد تلقائياً لحساب المستخدم
  if (payment.purpose === 'AI_LIVE_CREDIT' && updated.userId) {
    const minutesFromDescription = Number((payment.description.match(/(\d+)\s*دقيقة/) || [])[1] || 0)
    const minutes = minutesFromDescription > 0 ? minutesFromDescription : Math.max(1, Math.floor(amountDollars * 6))
    const credit = await grantGeminiLiveCredit({
      userId: updated.userId,
      minutes,
      source: 'PURCHASE',
      paymentId: updated.id,
      note: `فاتورة ${updated.invoiceNo} — ${payment.description}`,
    })
    if (credit.newlyGranted) {
      await notify(
        updated.userId,
        'PAYMENT',
        'تم تفعيل باقة دقائق الصوت',
        `تمت إضافة ${minutes} دقيقة صوت إضافية إلى رصيدك بعد سداد فاتورة ${updated.invoiceNo}. يمكنك الآن تشغيل المحادثة الصوتية مع المشرف الذكي.`,
        'chat'
      ).catch(() => {})
    }
  }

  // آثار السداد على طلب وكالة/اعتماد: إشعار صاحب الطلب + بريد الإيصال.
  // (إصلاح: الإشعار كان يُمرَّر له مستخدم فارغ فلا يصل لأحد — الآن يُحل
  // صاحب الطلب من بريده فيُرسل له فعلاً.)
  if (payment.agentId) {
    const agent = await db.agentApplication.findUnique({ where: { id: payment.agentId }, include: { certificates: true } })
    if (agent) {
      const agentOwner = agent.email ? await db.user.findUnique({ where: { email: agent.email }, select: { id: true } }).catch(() => null) : null
      if (!resume) {
        await notify(
          agentOwner?.id || null,
          'PAYMENT',
          'تم استلام دفعة اعتماد بنجاح',
          `سُددت فاتورة «${payment.description}» بمبلغ ${amountLabel}$ — رقم الإيصال ${receiptNo} — لطلب ${agent.kind === 'AGENCY' ? 'وكالة' : 'اعتماد'}: ${agent.orgName}.`,
          'agent'
        ).catch(() => {})
        if (agent.email) {
          await emailPaymentReceipt(agent.email, agent.repName, payment.invoiceNo, payment.description, amountDollars, receiptNo)
        }
      }
      // إصدار شهادة الاعتماد عند تسوية رسوم الفئة — الدالة نفسها يشاركها
      // مسار الإعفاء، وحارسها يمنع الإصدار المزدوج.
      await issueAccreditationCertificateIfDue(db, payment, 'PAYMENT')
    }
  }

  await audit(actor, resume ? 'PAYMENT_SETTLEMENT_RESUMED' : 'PAYMENT_RECEIVED', 'Payment', updated.id, `${receiptNo} — ${payment.description} (${amountLabel}$ عبر ${method})${viaWebhook ? ' [Webhook]' : ''}`)

  return { ok: true, payment: updated, receiptNo }
}

export async function markInvoicePaid(
  invoiceNo: string,
  method: string,
  opts?: { viaWebhook?: boolean; actor?: { id?: string | null; name: string } | null; approvePaymentProof?: (tx: Prisma.TransactionClient, lockedPaymentId: string) => Promise<{ code: string; error: string } | null> }
): Promise<SettleResult> {
  const payment = await db.payment.findUnique({ where: { invoiceNo } })
  if (!payment) return { ok: false, error: 'الفاتورة غير موجودة' }
  const proofConflict = { code: 'PAYMENT_PROOF_REVIEW_CONFLICT', error: 'تغيرت حالة الفاتورة أثناء مراجعة الإثبات.' }
  if (opts?.approvePaymentProof && payment.status !== 'UNPAID') return { ok: false, ...proofConflict }
  if (payment.status === 'PAID') {
    // قُلبت PAID في محاولة سابقة وربما تعطّلت آثارها بعد القلب — إعادة
    // المحاولة تستأنف الآثار المحروسة بدل إعلان نجاح كاذب بلا تفعيل.
    let effectPayment = payment
    if (payment.enrollmentId && ['TUITION', 'TUITION_INSTALLMENT'].includes(payment.purpose)) {
      try {
        const scopeId = await resolveCollectionAdmissionId(db, payment)
        if (scopeId) effectPayment = { ...payment, admissionId: scopeId }
      } catch (error) {
        if (error instanceof TuitionCollectionOriginConflict) return { ok: false, code: TUITION_ORIGIN_CONFLICT, error: TUITION_ORIGIN_ERROR }
        throw error
      }
    }
    await applySettlementEffects({
      payment: effectPayment,
      updated: payment,
      receiptNo: payment.receiptNo || '',
      method: payment.method || method,
      actor: opts?.actor || { name: payment.payerName || 'دافع' },
      viaWebhook: opts?.viaWebhook,
      resume: true,
    })
    return { ok: true, payment, receiptNo: payment.receiptNo || '' }
  }
  if (payment.status === 'WAIVED') return { ok: false, error: 'لا يمكن تحويل فاتورة معفاة إلى مدفوعة. ألغِ الإعفاء أولاً إذا أردت إعادة فتح الفاتورة.' }

  let receiptNo = ''
  const paidAt = new Date()
  let settlementPayment = payment
  const update = async (client: Pick<typeof db, 'payment' | '$queryRaw'>) => {
    receiptNo = await nextReceiptNo(client)
    return client.payment.updateMany({
      where: { id: settlementPayment.id, status: 'UNPAID' },
      data: {
        status: 'PAID',
        method: String(method),
        receiptNo,
        paidAt,
        paidViaWebhook: !!opts?.viaWebhook,
        // Keep the payment owner, never the administrator confirming it.
        userId: settlementPayment.userId || null,
      },
    })
  }
  // Match the lock used when creating an installment; enforce again at the
  // common settlement boundary, including verified webhooks and stale UI.
  const linkedTuition = Boolean((payment.admissionId || payment.enrollmentId) && ['TUITION', 'TUITION_INSTALLMENT'].includes(payment.purpose))
  const settleTuitionOnce = () => db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${payment.id} FOR UPDATE`
      const fresh = await tx.payment.findUnique({ where: { id: payment.id } })
      if (!fresh || fresh.status !== 'UNPAID' || fresh.admissionId !== payment.admissionId || fresh.enrollmentId !== payment.enrollmentId || fresh.purpose !== payment.purpose) return { count: 0, refusal: opts?.approvePaymentProof ? proofConflict : null }
      // Recovery can assign the exact Enrollment.admissionId while a payment
      // is in flight. Lock the enrollment without waiting before resolving it.
      if (linkedTuition && fresh.enrollmentId) await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${fresh.enrollmentId} FOR UPDATE NOWAIT`
      let scopeId: string | null
      try { scopeId = linkedTuition ? await resolveCollectionAdmissionId(tx, fresh) : null }
      catch (error) {
        if (error instanceof TuitionCollectionOriginConflict) return { count: 0, refusal: { code: TUITION_ORIGIN_CONFLICT, error: TUITION_ORIGIN_ERROR } }
        throw error
      }
      // Waiver settlement uses Payment → Admission and can update siblings.
      // Never wait for Admission while holding a Payment row: a concurrent
      // recovery/waiver can be holding Admission and need that same row.
      if (scopeId) await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${scopeId} FOR UPDATE NOWAIT`
      const refusal = linkedTuition ? await tuitionCollectionRefusal(fresh, tx) : null
      if (refusal) return { count: 0, refusal }
      // An exact FK can route the receipt/activation effects; never backfill
      // the original Payment.admissionId to make that work.
      settlementPayment = scopeId ? { ...fresh, admissionId: scopeId } : fresh
      // Accept the proof only inside the same transaction that changes the
      // invoice to PAID. Any settlement failure rolls the proof back too.
      if (opts?.approvePaymentProof) {
        const proofRefusal = await opts.approvePaymentProof(tx,fresh.id)
        if (proofRefusal) return { count: 0, refusal: proofRefusal }
      }
      const written = await update(tx)
      if (opts?.approvePaymentProof && written.count !== 1) throw Error('Payment proof settlement lost locked invoice')
      return { ...written, refusal: null }
    })
  const settleTuition = async () => {
    for (let attempt = 0; ; attempt++) {
      try { return await settleTuitionOnce() }
      catch (error: any) {
        const retryable = error?.code === 'P2034' || (error?.code === 'P2010' && ['55P03', '40P01', '40001'].includes(String(error?.meta?.code)))
        if (!retryable) throw error
        if (attempt >= 7) return { count: 0, refusal: { code: 'TUITION_COLLECTION_BUSY', error: 'تعذر حجز السجل المالي بعد عدة محاولات. لا تعِد الدفع؛ راجع الحالة أو أعد تأكيدها بعد زوال التعارض.' } }
        // The failed transaction released its Payment lock before this delay.
        await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)))
      }
    }
  }
  const settled = linkedTuition || opts?.approvePaymentProof
    ? await settleTuition()
    : { ...(await update(db)), refusal: null }
  if (settled.refusal) return { ok: false, ...settled.refusal }
  if (settled.count === 0) {
    const alreadyPaid = await db.payment.findUnique({ where: { id: payment.id } })
    if (alreadyPaid?.status === 'PAID') return { ok: true, payment: alreadyPaid, receiptNo: alreadyPaid.receiptNo || '' }
    return { ok: false, error: 'تعذر تأكيد السداد لأن حالة الفاتورة تغيرت أثناء المعالجة' }
  }
  const updated = await db.payment.findUnique({ where: { id: payment.id } })
  if (!updated) return { ok: false, error: 'تعذر قراءة الفاتورة بعد تأكيد السداد' }
  return applySettlementEffects({
    payment: settlementPayment,
    updated,
    receiptNo,
    method,
    actor: opts?.actor || { name: payment.payerName || 'دافع' },
    viaWebhook: opts?.viaWebhook,
    resume: false,
  })
}
