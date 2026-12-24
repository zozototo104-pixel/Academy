import type { Prisma, PrismaClient } from '@prisma/client'
import { WAITING_HUMAN_ENROLLMENT_STATUS } from './enrollment-status'
import { isAactTestEmail } from './prod-safety'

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
  waitingRegistration: { activatedAt: Date | null; releasedAt: Date | null } | null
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
  return issues
}

export class HumanWaitingRecoveryError extends Error {
  constructor(message: string, readonly status: number, readonly issues?: string[]) { super(message) }
}

type Actor = { id: string; name: string }

// Returns the SAME enrollment and admission to human-cohort waiting: no row is
// deleted, no second enrollment is created, payments are never touched. The
// study countdown stops because the enrollment leaves ACTIVE; cohort launch
// reactivates this same row and sets academicStartedAt at the launch moment
// (createdAt, the original registration date, is never rewritten), so the
// full study duration runs from the official launch.
export async function recoverHumanWaitingEnrollment(
  client: PrismaClient,
  input: { admissionId: string; actor: Actor; reason: string },
) {
  const reason = input.reason.trim()
  if (reason.length < 8) throw new HumanWaitingRecoveryError('سبب الإرجاع مطلوب', 400)
  return client.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "AdmissionApplication" WHERE id = ${input.admissionId} FOR UPDATE`
    if (!locked) throw new HumanWaitingRecoveryError('طلب الالتحاق غير موجود', 404)
    const admission = await tx.admissionApplication.findUnique({
      where: { id: input.admissionId },
      select: {
        id: true, userId: true, programId: true, status: true, fullName: true, email: true,
        studyModeChoice: true, initialStudyModeChoice: true, thesisDeadline: true,
        supervisorId: true, programRef: { select: { titleAr: true } },
        learningWaitingRegistration: { select: { activatedAt: true, releasedAt: true, cohortId: true } },
        payments: { select: { id: true, amount: true, status: true } },
      },
    })
    if (!admission?.userId || !admission.programId) {
      throw new HumanWaitingRecoveryError('الطلب غير مربوط بحساب طالب وبرنامج', 409)
    }
    const { userId, programId } = admission
    await tx.$queryRaw`SELECT id FROM "Enrollment"
      WHERE "userId" = ${userId} AND "programId" = ${programId} FOR UPDATE`
    const enrollment = await tx.enrollment.findUnique({
      where: { userId_programId: { userId, programId } },
      select: {
        id: true, status: true, studyMode: true, completedUnits: true, examReadiness: true,
        finalScore: true, certificateNo: true, createdAt: true,
      },
    })
    if (!enrollment) throw new HumanWaitingRecoveryError('لا يوجد تسجيل نشط لإرجاعه للانتظار', 409)
    const [plan, launchedCohort, activity] = await Promise.all([
      tx.programLearningPlan.findUnique({ where: { programId }, select: { teachingMode: true } }),
      tx.learningCohort.findFirst({ where: { programId, activatedAt: { not: null } }, select: { id: true } }),
      readActivity(tx, userId, programId, enrollment.id, admission.id),
    ])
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
      waitingRegistration: admission.learningWaitingRegistration,
      activity,
    })
    if (issues.length) {
      throw new HumanWaitingRecoveryError('لا يمكن إرجاع هذا التسجيل للانتظار بأمان', 409, issues)
    }
    const alreadyRecovered = enrollment.status === WAITING_HUMAN_ENROLLMENT_STATUS
      && admission.status === 'AWAITING_TUITION'
      && admission.studyModeChoice === 'HUMAN_LECTURER'
      && (!plan || Boolean(admission.learningWaitingRegistration))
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
        // launch recomputes it from the official cohort start.
        thesisDeadline: null,
      },
    })
    await tx.enrollment.update({
      where: { id: enrollment.id },
      data: {
        status: WAITING_HUMAN_ENROLLMENT_STATUS,
        studyMode: 'HUMAN_LECTURER',
        academicStartedAt: null,
        renewedUntil: null,
        extensionDays: 0,
        examReadiness: '[]',
      },
    })
    if (plan && !admission.learningWaitingRegistration) {
      await tx.learningWaitingRegistration.create({
        data: { admissionId: admission.id, userId, programId, reservedAt: now },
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
          enrollmentId: enrollment.id,
          enrollmentCreatedAt: enrollment.createdAt,
          previousAdmissionStatus: admission.status,
          previousEnrollmentStatus: enrollment.status,
          previousThesisDeadline: admission.thesisDeadline,
          paymentsPreserved: admission.payments.length,
          waitingRegistrationCreated: Boolean(plan && !admission.learningWaitingRegistration),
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
    refundRequests, semesterApprovals, extensionRequests] = await Promise.all([
    tx.examAttempt.count({ where: { userId, exam: { unit: { programId } } } }),
    tx.programExamAttempt.count({ where: { userId, exam: { programId } } }),
    tx.assignmentSubmission.count({ where: { userId, assignment: { programId } } }),
    tx.lectureAttendance.count({ where: { userId, session: { series: { programId } } } }),
    tx.thesisSubmission.count({ where: { admissionId } }),
    tx.certificate.count({ where: { enrollmentId } }),
    tx.learningCohortMember.count({ where: { enrollmentId, releasedAt: null } }),
    tx.learningCohortRefundRequest.count({ where: { OR: [{ enrollmentId }, { admissionId }] } }),
    tx.semesterResultApproval.count({ where: { enrollmentId } }),
    tx.programExtensionRequest.count({ where: { enrollmentId } }),
  ])
  return {
    unitExamAttempts, programExamAttempts, assignmentSubmissions, lectureAttendance,
    thesisSubmissions, certificates, cohortMemberships,
    refundRequests, semesterApprovals, extensionRequests,
  }
}
