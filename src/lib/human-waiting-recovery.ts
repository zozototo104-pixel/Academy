import type { Prisma, PrismaClient } from '@prisma/client'
import { WAITING_HUMAN_ENROLLMENT_STATUS } from './enrollment-status'
import { isAactTestEmail } from './prod-safety'
import { inferTotalTuition } from './tuition-installments'
import { LINKED_PAYMENT_SELECT, readExplicitAdmissionLedger, TuitionCollectionOriginConflict } from './tuition-admission-ledger'
import { cohortRefundBlockedUsers, paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims } from './learning-cohort-refund-claims'
import { waitingFinanceReady } from './learning-waiting-registration'

export { WAITING_HUMAN_ENROLLMENT_STATUS }

export type HumanWaitingRecoveryActivity = {
  unitExamAttempts: number
  programExamAttempts: number
  assignmentSubmissions: number
  lectureAttendance: number
  thesisSubmissions: number
  certificates: number
  cohortMemberships: number
  refundRequests: number
  semesterApprovals: number
  extensionRequests: number
  intentDecisions: number
  withdrawnDecisions: number
  raisedDecisions: number
  decidedDecisions: number
  nonNoneDecisions: number
  closedSemesterStates: number
  semesterResults: number
  readyGraduationRequests: number
  reopenAppeals: number
  graduationRequests: number
  priorCohortMemberships: number
}

export type HumanWaitingRecoveryInput = {
  admissionStatus: string
  studyModeChoice: string | null
  enrollmentStatus: string
  enrollmentStudyMode: string | null
  completedUnits: string
  examReadiness: string
  finalScore: number | null
  certificateNo: string | null
  plan: { teachingMode: string } | null
  launchedCohort: boolean
  waitingRegistration: { admissionId?: string; userId?: string; programId?: string; cohortId?: string | null; activatedAt: Date | null; releasedAt: Date | null } | null
  academicStartedAt?: Date | string | null
  renewedUntil?: Date | string | null
  extensionDays?: number | null
  cohortCurriculumVersionId?: string | null
  userRole: string | null
  userStatus: string | null
  approvedAt: Date | string | null
  financiallyEligible: boolean
  activity: HumanWaitingRecoveryActivity
}

// Pure guard for the one-way repair of a legacy admission that was activated
// immediately although the student had chosen the human-lecturer path and no
// cohort had launched. Any academic activity makes the repair unsafe: the
// enrollment must then be handled as a real started enrollment, never rewound.
export function assessHumanWaitingRecovery(input: HumanWaitingRecoveryInput): string[] {
  const issues: string[] = []
  if (!['AWAITING_TUITION', 'SUPERVISOR_ASSIGNED', 'THESIS'].includes(input.admissionStatus)) {
    issues.push('ADMISSION_NOT_IN_RECOVERABLE_STAGE')
  }
  if (input.studyModeChoice === 'AI_SELF_STUDY') issues.push('STUDENT_CHOICE_IS_AI_SELF_STUDY')
  if (!['ACTIVE', WAITING_HUMAN_ENROLLMENT_STATUS].includes(input.enrollmentStatus)) {
    issues.push('ENROLLMENT_NOT_ACTIVE')
  }
  if (input.enrollmentStudyMode === 'AI_SELF_STUDY') issues.push('ENROLLMENT_STUDY_MODE_IS_AI_SELF_STUDY')
  // Official waiting eligibility (seq2188): only an ACTIVE student whose
  // admission was approved and who is financially eligible under the same
  // evaluator the waiting list/launch use may be returned to waiting.
  if (input.userRole !== 'STUDENT') issues.push('STUDENT_ROLE_REQUIRED')
  if (input.userStatus !== 'ACTIVE') issues.push('STUDENT_NOT_ACTIVE')
  if (!input.approvedAt) issues.push('ADMISSION_NOT_APPROVED')
  if (!input.financiallyEligible) issues.push('FINANCIAL_ELIGIBILITY_NOT_MET')
  let completed: unknown
  let readiness: unknown
  try { completed = JSON.parse(input.completedUnits || '[]') } catch { completed = null }
  try { readiness = JSON.parse(input.examReadiness || '[]') } catch { readiness = null }
  if (!Array.isArray(completed) || completed.length > 0) issues.push('COMPLETED_UNITS_EXIST')
  if (!Array.isArray(readiness) || readiness.length > 0) issues.push('EXAM_READINESS_MARKED')
  if (input.finalScore !== null) issues.push('FINAL_SCORE_EXISTS')
  if (input.certificateNo) issues.push('CERTIFICATE_EXISTS')
  if (input.plan && !['HUMAN_LED', 'HYBRID'].includes(input.plan.teachingMode)) {
    issues.push('PLAN_IS_NOT_HUMAN_LED')
  }
  if (input.launchedCohort) issues.push('COHORT_ALREADY_LAUNCHED')
  if (input.waitingRegistration?.activatedAt) issues.push('WAITING_ALREADY_ACTIVATED')
  if (input.waitingRegistration?.releasedAt) issues.push('WAITING_ALREADY_RELEASED')
  const activity = input.activity
  if (activity.unitExamAttempts > 0) issues.push('UNIT_EXAM_ATTEMPTS_EXIST')
  if (activity.programExamAttempts > 0) issues.push('PROGRAM_EXAM_ATTEMPTS_EXIST')
  if (activity.assignmentSubmissions > 0) issues.push('ASSIGNMENT_SUBMISSIONS_EXIST')
  if (activity.lectureAttendance > 0) issues.push('LECTURE_ATTENDANCE_EXISTS')
  if (activity.thesisSubmissions > 0) issues.push('THESIS_SUBMISSIONS_EXIST')
  if (activity.certificates > 0) issues.push('CERTIFICATES_EXIST')
  if (activity.cohortMemberships > 0) issues.push('COHORT_MEMBERSHIP_EXISTS')
  if (activity.refundRequests > 0) issues.push('REFUND_REQUEST_EXISTS')
  if (activity.semesterApprovals > 0) issues.push('SEMESTER_DECISION_EXISTS')
  if (activity.extensionRequests > 0) issues.push('EXTENSION_DECISION_EXISTS')
  // Automatic recovery is NONE-only (seq2150): INTENT/WITHDRAWN may already
  // be a prior academic decision, so any non-NONE decision needs special
  // manual review, never an automated rewind.
  if (activity.intentDecisions > 0) issues.push('INTENT_SEMESTER_DECISION_EXISTS')
  if (activity.withdrawnDecisions > 0) issues.push('WITHDRAWN_SEMESTER_DECISION_EXISTS')
  if (activity.raisedDecisions > 0) issues.push('RAISED_SEMESTER_DECISION_EXISTS')
  if (activity.decidedDecisions > 0) issues.push('DECIDED_SEMESTER_DECISION_EXISTS')
  if (activity.nonNoneDecisions > activity.intentDecisions + activity.withdrawnDecisions
    + activity.raisedDecisions + activity.decidedDecisions) {
    issues.push('NON_NONE_SEMESTER_DECISION_EXISTS')
  }
  if (activity.closedSemesterStates > 0) issues.push('CLOSED_SEMESTER_STATE_EXISTS')
  if (activity.semesterResults > 0) issues.push('SEMESTER_RESULT_EXISTS')
  if (activity.readyGraduationRequests > 0) issues.push('GRADUATION_REQUEST_READY')
  if (activity.reopenAppeals > 0) issues.push('REOPEN_APPEAL_EXISTS')
  if (activity.graduationRequests > 0) issues.push('GRADUATION_DECISION_EXISTS')
  if (activity.priorCohortMemberships > 0) issues.push('PRIOR_COHORT_MEMBERSHIP_EXISTS')
  // A prior academic start / renewal / extension is a real academic record:
  // never zero it away; special manual review only.
  if (input.academicStartedAt) issues.push('ACADEMIC_START_ALREADY_RECORDED')
  if (input.renewedUntil) issues.push('RENEWAL_ALREADY_RECORDED')
  if ((input.extensionDays ?? 0) > 0) issues.push('EXTENSION_ALREADY_GRANTED')
  if (input.cohortCurriculumVersionId) issues.push('COHORT_CURRICULUM_ALREADY_PINNED')
  return issues
}

export class HumanWaitingRecoveryError extends Error {
  constructor(message: string, readonly status: number, readonly issues?: string[]) { super(message) }
}

type Actor = { id: string; name: string }

// Lock order (seq2115/2119): payment-waivers/settlement lock Payment then
// AdmissionApplication (admission NOWAIT there, receipt only after the lock
// succeeds). Recovery never locks Payment; it takes Admission then
// Enrollment, both NOWAIT, and retries the WHOLE transaction a bounded
// number of times only on lock-not-available / known serialization
// conflicts, re-reading and re-validating after each lock. No notification
// exists before commit (it is written inside the transaction), and
// exhaustion is an explicit failure with zero writes, never fake success.
export function isLockNotAvailable(error: unknown): boolean {
  const e = error as { code?: string; meta?: { code?: string }; message?: string } | null
  if (!e || typeof e !== 'object') return false
  if (e.code === '55P03') return true
  if (e.code === 'P2010' && String(e.meta?.code || '') === '55P03') return true
  return /lock_not_available|could not obtain lock/i.test(String(e.message || ''))
}
function isKnownTxConflict(error: unknown): boolean {
  const e = error as { code?: string; meta?: { code?: string } } | null
  if (!e || typeof e !== 'object') return false
  return e.code === 'P2034' || (e.code === 'P2010' && ['40001', '40P01'].includes(String(e.meta?.code || '')))
}

// Returns the SAME enrollment and admission to human-cohort waiting: no row is
// deleted, no second enrollment is created, payments are never touched. The
// study countdown stops because the enrollment leaves ACTIVE; cohort launch
// reactivates this same row and sets academicStartedAt at the launch moment
// (createdAt, the original registration date, is never rewritten), so the
// full study duration runs from the official launch.
export async function recoverHumanWaitingEnrollment(
  client: PrismaClient,
  input: { admissionId: string; actor: Actor; reason: string; dryRun?: boolean; expectedEnrollmentId?: string },
) {
  const reason = input.reason.trim()
  if (reason.length < 8) throw new HumanWaitingRecoveryError('سبب الإرجاع مطلوب', 400)
  for (let attempt = 0; attempt < 3; attempt++) {
   try {
    return await client.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "AdmissionApplication" WHERE id = ${input.admissionId} FOR UPDATE NOWAIT`
    if (!locked) throw new HumanWaitingRecoveryError('طلب الالتحاق غير موجود', 404)
    const admission = await tx.admissionApplication.findUnique({
      where: { id: input.admissionId },
      select: {
        id: true, userId: true, programId: true, status: true, fullName: true, email: true,
        studyModeChoice: true, initialStudyModeChoice: true, thesisDeadline: true, approvedAt: true,
        supervisorId: true, user: { select: { role: true, status: true } },
        programRef: { select: { titleAr: true, price: true } },
        learningWaitingRegistration: { select: { admissionId: true, userId: true, programId: true, activatedAt: true, releasedAt: true, cohortId: true } },
        payments: { select: LINKED_PAYMENT_SELECT },
      },
    })
    if (!admission?.userId || !admission.programId) {
      throw new HumanWaitingRecoveryError('الطلب غير مربوط بحساب طالب وبرنامج', 409)
    }
    const { userId, programId } = admission
    await tx.$queryRaw`SELECT id FROM "Enrollment"
      WHERE "userId" = ${userId} AND "programId" = ${programId} FOR UPDATE NOWAIT`
    const enrollment = await tx.enrollment.findUnique({
      where: { userId_programId: { userId, programId } },
      select: {
        id: true, status: true, studyMode: true, completedUnits: true, examReadiness: true,
        finalScore: true, certificateNo: true, createdAt: true, admissionId: true,
        academicStartedAt: true, renewedUntil: true, extensionDays: true,
        followUpCount: true, lastFollowUpAt: true, lastReminderAt: true,
        cohortCurriculumVersionId: true,
      },
    })
    if (!enrollment) throw new HumanWaitingRecoveryError('لا يوجد تسجيل نشط لإرجاعه للانتظار', 409)
    // The waiting row is keyed by (userId, programId) as well as admission:
    // verify that row directly even when the admission relation is absent,
    // so a row owned by another admission can never be silently bypassed
    // (or collided with on create).
    const userProgramWaitingRow = await tx.learningWaitingRegistration.findUnique({
      where: { userId_programId: { userId, programId } },
      select: { admissionId: true, userId: true, programId: true, activatedAt: true, releasedAt: true, cohortId: true },
    })
    const effectiveWaitingRow = admission.learningWaitingRegistration ?? userProgramWaitingRow
    // Both locks are held. An explicit FK uses the same canonical ledger as
    // settlement/refund. A historical null-FK row must not import an
    // enrollment-only receipt to prove eligibility: inspect those receipts
    // to refuse another admission/owner, but count only this admission's
    // original payments until the link itself is justified.
    let financePayments = admission.payments
    let financialIdentityConflict = false
    let enrollmentPayments: typeof admission.payments = []
    if (enrollment.admissionId === admission.id) {
      try {
        const ledger=await readExplicitAdmissionLedger(tx,admission.id,{userId,programId,expectedEnrollmentId:enrollment.id})
        if(!ledger)financialIdentityConflict=true
        else financePayments=ledger.payments
      } catch(error) { if(error instanceof TuitionCollectionOriginConflict)financialIdentityConflict=true;else throw error }
    } else if (!enrollment.admissionId) {
      enrollmentPayments=await tx.payment.findMany({where:{enrollmentId:enrollment.id},select:LINKED_PAYMENT_SELECT})
      const relevant=(p:typeof admission.payments[number])=>['APPLICATION_FEE','TUITION','TUITION_INSTALLMENT'].includes(p.purpose)
      financialIdentityConflict=[...financePayments,...enrollmentPayments].some(p=>relevant(p)&&(
        (p.admissionId&&p.admissionId!==admission.id)||(p.enrollmentId&&p.enrollmentId!==enrollment.id)||(p.userId&&p.userId!==userId)))
    } else financialIdentityConflict=true
    const preservedPayments=[...new Map([...financePayments,...enrollmentPayments].map(p=>[p.id,p])).values()]
    // Official financial eligibility, identical to the waiting list/launch:
    // paid-refund claims projected out, refund-blocked users excluded,
    // latest pending/approved installment appeal honoured.
    const [appeal, refundBlocked, refundedPaymentIds] = await Promise.all([
      tx.tuitionInstallmentAppeal.findFirst({
        where: { admissionId: admission.id, status: { in: ['PENDING', 'APPROVED'] } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { status: true, approvedInitialAmount: true },
      }),
      cohortRefundBlockedUsers(tx, programId, [userId]),
      paidRefundClaimPaymentIds(tx, financePayments),
    ])
    const financiallyEligible = !financialIdentityConflict && !refundBlocked.has(userId) && waitingFinanceReady(
      projectWithoutPaidRefundClaims(financePayments, refundedPaymentIds),
      inferTotalTuition(financePayments, admission.programRef?.price ?? 0),
      appeal,
    )
    const [plan, launchedCohort, activity] = await Promise.all([
      tx.programLearningPlan.findUnique({ where: { programId }, select: { teachingMode: true } }),
      tx.learningCohort.findFirst({ where: { programId, activatedAt: { not: null } }, select: { id: true } }),
      readActivity(tx, userId, programId, enrollment.id, admission.id),
    ])
    const [semesterStates, semesterDecisions] = await Promise.all([
      tx.enrollmentSemesterState.findMany({ where: { enrollmentId: enrollment.id }, orderBy: { semester: 'asc' } }),
      tx.semesterDecision.findMany({ where: { enrollmentId: enrollment.id }, orderBy: { semester: 'asc' } }),
    ])
    // Both dry-run and confirmation reach here only after the Admission and
    // Enrollment NOWAIT locks above, and every blocker is re-read and
    // re-checked under those locks; a conflict throws before any write, so
    // zero deletes, zero notifications, zero partial writes.
    const issues = assessHumanWaitingRecovery({
      admissionStatus: admission.status,
      studyModeChoice: admission.studyModeChoice,
      enrollmentStatus: enrollment.status,
      enrollmentStudyMode: enrollment.studyMode,
      completedUnits: enrollment.completedUnits,
      examReadiness: enrollment.examReadiness,
      finalScore: enrollment.finalScore,
      certificateNo: enrollment.certificateNo,
      plan,
      launchedCohort: Boolean(launchedCohort),
      waitingRegistration: effectiveWaitingRow,
      userRole: admission.user?.role ?? null,
      userStatus: admission.user?.status ?? null,
      approvedAt: admission.approvedAt,
      financiallyEligible,
      academicStartedAt: enrollment.academicStartedAt,
      renewedUntil: enrollment.renewedUntil,
      extensionDays: enrollment.extensionDays,
      cohortCurriculumVersionId: enrollment.cohortCurriculumVersionId,
      activity,
    })
    if(financialIdentityConflict)issues.push('TUITION_ORIGIN_CONFLICT')
    if(enrollment.status==='ACTIVE'&&admission.thesisDeadline&&(!admission.approvedAt||admission.thesisDeadline.getTime()<=admission.approvedAt.getTime()))issues.push('ORIGINAL_THESIS_DURATION_UNVERIFIED')
    // Official link proof: a previously linked enrollment must belong to
    // this exact admission; never bind by name/program/latest application.
    if (enrollment.admissionId && enrollment.admissionId !== admission.id) {
      issues.push('ENROLLMENT_LINKED_TO_OTHER_ADMISSION')
    }
    // seq2210: a PARTIAL waiting row (raw WAITING status, FK not yet
    // written) is repairable by this same documented recovery: identity is
    // proven by the locked admission + the (userId, programId) unique
    // enrollment, never by name/latest application. A FOREIGN FK above
    // still refuses. Completion is only claimed when actualCompleted.
    if (input.expectedEnrollmentId && input.expectedEnrollmentId !== enrollment.id) {
      issues.push('EXPECTED_ENROLLMENT_MISMATCH')
    }
    // seq2238: before linking the FK, refuse when another admission of the
    // same student/program carries a competing legacy/human claim — the
    // link must never be guessed between two plausible owners.
    if (!enrollment.admissionId) {
      // seq2272: ANY other approved, non-terminal admission for the same
      // student/program is a potential owner — including a legacy row with
      // null choice, no deferred consent and no waiting row. The claim-based
      // branch still covers unapproved rows carrying a human/deferred claim.
      const competing = await tx.admissionApplication.findFirst({
        where: {
          userId, programId, id: { not: admission.id },
          OR: [
            { approvedAt: { not: null }, status: { notIn: ['REJECTED', 'ABANDONED', 'CERTIFIED'] } },
            {
              status: { in: ['AWAITING_TUITION', 'SUPERVISOR_ASSIGNED', 'THESIS', 'UNDER_REVIEW', 'AWAITING_FEE'] },
              OR: [
                { studyModeChoice: 'HUMAN_LECTURER' },
                { deferredStudyProgramId: programId },
                { learningWaitingRegistration: { is: { programId, activatedAt: null, releasedAt: null } } },
              ],
            },
          ],
        },
        select: { id: true },
      })
      if (competing) issues.push('COMPETING_LEGACY_ADMISSION_EXISTS')
    }
    const waitingRow = effectiveWaitingRow
    if (waitingRow && (waitingRow.admissionId !== admission.id || waitingRow.userId !== userId
      || waitingRow.programId !== programId)) {
      issues.push('WAITING_REGISTRATION_IDENTITY_MISMATCH')
    }
    if (admission.learningWaitingRegistration && userProgramWaitingRow
      && admission.learningWaitingRegistration.admissionId !== userProgramWaitingRow.admissionId) {
      issues.push('WAITING_REGISTRATION_IDENTITY_MISMATCH')
    }
    if (waitingRow?.cohortId) {
      const waitingCohort = await tx.learningCohort.findUnique({
        where: { id: waitingRow.cohortId }, select: { programId: true, activatedAt: true },
      })
      if (!waitingCohort || waitingCohort.programId !== programId) issues.push('WAITING_COHORT_PROGRAM_MISMATCH')
      if (waitingCohort?.activatedAt) issues.push('COHORT_ALREADY_LAUNCHED')
    }
    // Raw status is NOT completion (seq2210): alreadyWaiting only mirrors
    // the stored status; actualCompleted/alreadyRecovered require every
    // recovered-state element (mode, exact FK, admission stage/choice,
    // waiting row when a plan exists, no OPEN windows) AND no blockers.
    const actualCompleted = issues.length === 0
      && enrollment.status === WAITING_HUMAN_ENROLLMENT_STATUS
      && enrollment.studyMode === 'HUMAN_LECTURER'
      && enrollment.admissionId === admission.id
      && admission.status === 'AWAITING_TUITION'
      && admission.studyModeChoice === 'HUMAN_LECTURER'
      && (!plan || Boolean(effectiveWaitingRow))
      && !semesterStates.some((state) => state.status === 'OPEN')
    if (input.dryRun) {
      return {
        dryRun: true, eligible: issues.length === 0, issues,
        actualCompleted, alreadyRecovered: actualCompleted,
        admissionId: admission.id, enrollmentId: enrollment.id,
        admissionEnrollmentLink: enrollment.admissionId,
        paymentIdsPreserved: preservedPayments.map((payment) => payment.id),
        semesterStatesPreserved: semesterStates,
        semesterDecisionsPreserved: semesterDecisions,
        enrollmentCreatedAt: enrollment.createdAt,
        enrollmentStatus: enrollment.status,
        admissionStatus: admission.status,
        alreadyWaiting: enrollment.status === WAITING_HUMAN_ENROLLMENT_STATUS,
      }
    }
    if (issues.length) {
      throw new HumanWaitingRecoveryError('لا يمكن إرجاع هذا التسجيل للانتظار بأمان', 409, issues)
    }
    // alreadyRecovered only on ACTUAL completion (seq2188): waiting status
    // alone is not enough — study mode, exact link, admission stage/choice,
    // the waiting row (when a plan exists) and suspended (never OPEN)
    // semester windows must all already be in their recovered state.
    // Anything partial falls through and is completed below instead of
    // being reported as done.
    const alreadyRecovered = actualCompleted
    if (alreadyRecovered) {
      return { alreadyRecovered: true, enrollmentId: enrollment.id, admissionId: admission.id }
    }
    const now = new Date()
    await tx.admissionApplication.update({
      where: { id: admission.id },
      data: {
        status: 'AWAITING_TUITION',
        studyModeChoice: 'HUMAN_LECTURER',
        initialStudyModeChoice: admission.initialStudyModeChoice ?? 'HUMAN_LECTURER',
        // The thesis deadline was derived from the wrongful activation; the
        // launch recomputes it from the official cohort start. Completing a
        // partial recovery of an already-waiting row preserves its original
        // approved deadline instead of clearing it.
        thesisDeadline: enrollment.status === WAITING_HUMAN_ENROLLMENT_STATUS ? admission.thesisDeadline : null,
      },
    })
    await tx.enrollment.update({
      where: { id: enrollment.id },
      data: {
        status: WAITING_HUMAN_ENROLLMENT_STATUS,
        studyMode: 'HUMAN_LECTURER',
        admissionId: admission.id,
        // academicStartedAt/renewedUntil/extensionDays are null/0 here or
        // recovery was refused above; follow-up/reminder history is the
        // student's preserved record and is never zeroed.
      },
    })
    if (plan && !effectiveWaitingRow) {
      await tx.learningWaitingRegistration.create({
        data: { admissionId: admission.id, userId, programId, reservedAt: now },
      })
    }
    // No row is ever deleted (seq2135-2142): empty OPEN semester windows
    // minted by the wrongful activation are SUSPENDED in place with every
    // original date kept on the row and snapshotted in full in the audit;
    // launch recomputes only those empty windows from academicStartedAt.
    // Only NONE decisions reach here (seq2150): INTENT/WITHDRAWN/RAISED/
    // DECIDED, closed states, results, approvals and extensions already
    // blocked recovery above for special manual review. NONE rows stay
    // untouched as the student's preserved record.
    const suspendedStates = semesterStates.filter((state) => state.status === 'OPEN')
    for (const state of suspendedStates) {
      await tx.enrollmentSemesterState.update({
        where: { id: state.id },
        data: { status: 'SUSPENDED_WAITING' },
      })
    }
    await tx.auditLog.create({
      data: {
        actorId: input.actor.id,
        actorName: input.actor.name,
        action: 'LEARNING_HUMAN_WAITING_RECOVERED',
        entity: 'AdmissionApplication',
        entityId: admission.id,
        details: JSON.stringify({
          reason,
          programId,
          admissionId: admission.id,
          enrollmentId: enrollment.id,
          userId,
          admissionEnrollmentLink: 'Enrollment.admissionId',
          paymentIdsPreserved: preservedPayments.map((payment) => payment.id),
          suspendedSemesterStates: suspendedStates,
          preservedSemesterStates: semesterStates,
          preservedSemesterDecisions: semesterDecisions,
          enrollmentCreatedAt: enrollment.createdAt,
          previousAdmissionStatus: admission.status,
          previousEnrollmentStatus: enrollment.status,
          previousThesisDeadline: admission.thesisDeadline ?? null,
          originalApprovedAt: admission.approvedAt ?? null,
          thesisDurationMs: admission.thesisDeadline && admission.approvedAt
            ? admission.thesisDeadline.getTime() - admission.approvedAt.getTime() : null,
          linkIdentity: { admissionId: admission.id, enrollmentId: enrollment.id, userId, programId },
          paymentsPreserved: preservedPayments.length,
          unboundEnrollmentPaymentIds: enrollmentPayments.filter(p=>!p.admissionId).map(p=>p.id),
          preservedEnrollmentFields: {
            academicStartedAt: enrollment.academicStartedAt,
            renewedUntil: enrollment.renewedUntil,
            extensionDays: enrollment.extensionDays,
            followUpCount: enrollment.followUpCount,
            lastFollowUpAt: enrollment.lastFollowUpAt,
            lastReminderAt: enrollment.lastReminderAt,
            examReadiness: enrollment.examReadiness,
            cohortCurriculumVersionId: enrollment.cohortCurriculumVersionId,
          },
          waitingRegistrationCreated: Boolean(plan && !effectiveWaitingRow),
        }),
      },
    })
    if (!isAactTestEmail(admission.email)) {
      await tx.notification.create({
        data: {
          userId,
          type: 'ADMISSION',
          title: 'أنت بانتظار دفعة الدراسة البشرية',
          body: 'برنامج «' + (admission.programRef?.titleAr ?? '') + '» — اختيارك الدراسة بمحاضر بشري محفوظ، ومدة دراستك لم تبدأ ولن تبدأ إلا عند إطلاق الدفعة رسميًا.',
          link: 'dashboard',
        },
      })
    }
    return { alreadyRecovered: false, enrollmentId: enrollment.id, admissionId: admission.id }
    }, { isolationLevel: 'Serializable' })
   } catch (error) {
     if (attempt < 2 && (isLockNotAvailable(error) || isKnownTxConflict(error))) { await new Promise(r => setTimeout(r, 25 * (attempt + 1))); continue }
     if (isLockNotAvailable(error) || isKnownTxConflict(error)) {
       throw new HumanWaitingRecoveryError('تعذر إرجاع التسجيل للانتظار بسبب تزامن آخر؛ لم يتغير أي سجل، أعد المحاولة', 409, ['RECOVERY_LOCK_UNAVAILABLE'])
     }
     throw error
   }
  }
  throw new HumanWaitingRecoveryError('تعذر إرجاع التسجيل للانتظار؛ لم يتغير أي سجل', 409, ['RECOVERY_LOCK_UNAVAILABLE'])
}

async function readActivity(
  tx: Prisma.TransactionClient,
  userId: string,
  programId: string,
  enrollmentId: string,
  admissionId: string,
): Promise<HumanWaitingRecoveryActivity> {
  const [unitExamAttempts, programExamAttempts, assignmentSubmissions, lectureAttendance,
    thesisSubmissions, certificates, cohortMemberships,
    refundRequests, semesterApprovals, extensionRequests, intentDecisions, withdrawnDecisions,
    raisedDecisions, decidedDecisions, nonNoneDecisions,
    closedSemesterStates, semesterResults, readyGraduationRequests, reopenAppeals, graduationRequests, priorCohortMemberships] = await Promise.all([
    tx.examAttempt.count({ where: { userId, exam: { unit: { programId } } } }),
    tx.programExamAttempt.count({ where: { userId, exam: { programId } } }),
    tx.assignmentSubmission.count({ where: { userId, assignment: { programId } } }),
    tx.lectureAttendance.count({ where: { userId, session: { series: { programId } } } }),
    tx.thesisSubmission.count({ where: { admissionId } }),
    tx.certificate.count({ where: { OR: [{ enrollmentId }, { admissionId }] } }),
    tx.learningCohortMember.count({ where: { enrollmentId, releasedAt: null } }),
    tx.learningCohortRefundRequest.count({ where: { OR: [{ enrollmentId }, { admissionId }] } }),
    tx.semesterResultApproval.count({ where: { enrollmentId } }),
    tx.programExtensionRequest.count({ where: { enrollmentId } }),
    tx.semesterDecision.count({ where: { enrollmentId, status: 'INTENT' } }),
    tx.semesterDecision.count({ where: { enrollmentId, status: 'WITHDRAWN' } }),
    tx.semesterDecision.count({ where: { enrollmentId, status: 'RAISED' } }),
    tx.semesterDecision.count({ where: { enrollmentId, status: 'DECIDED' } }),
    tx.semesterDecision.count({ where: { enrollmentId, status: { not: 'NONE' } } }),
    tx.enrollmentSemesterState.count({ where: { enrollmentId, status: 'CLOSED' } }),
    tx.enrollmentSemesterState.count({ where: { enrollmentId, OR: [{ result: { not: null } }, { approvedScore: { not: null } }, { closedAt: { not: null } }] } }),
    tx.graduationRequest.count({ where: { enrollmentId, OR: [{ ready: true }, { status: 'ISSUED' }] } }),
    tx.reopenAppeal.count({ where: { enrollmentId } }),
    tx.graduationRequest.count({ where: { OR: [{enrollmentId},{admissionId}] } }),
    tx.learningCohortMember.count({ where: { enrollmentId } }),
  ])
  return {
    unitExamAttempts, programExamAttempts, assignmentSubmissions, lectureAttendance,
    thesisSubmissions, certificates, cohortMemberships,
    refundRequests, semesterApprovals, extensionRequests, intentDecisions, withdrawnDecisions,
    raisedDecisions, decidedDecisions, nonNoneDecisions,
    closedSemesterStates, semesterResults, readyGraduationRequests, reopenAppeals, graduationRequests, priorCohortMemberships,
  }
}
