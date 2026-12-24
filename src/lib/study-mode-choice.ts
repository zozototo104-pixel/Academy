import type { Prisma } from '@prisma/client'

// A legacy ordinary application never recorded either an explicit choice
// or deferred-study consent. Only a prepared, enabled human track may
// offer a new choice; a settled tuition invoice or prior study disqualifies.
export function legacyStudyChoiceWhere(userId: string): Prisma.AdmissionApplicationWhereInput {
  return {
    userId,
    studyModeChoice: null,
    initialStudyModeChoice: null,
    studyModeSwitchedAt: null,
    deferredStudyProgramId: null,
    learningWaitingRegistration: null,
    scholarshipFull: false,
    status: { in: ['AWAITING_FEE', 'UNDER_REVIEW', 'DOCUMENTS_NEED_REPLACEMENT', 'AWAITING_TUITION'] },
    user: { is: { role: 'STUDENT', status: 'ACTIVE', enrollments: { none: {
      status: { in: ['ACTIVE', 'SUPERVISOR_ASSIGNED', 'THESIS', 'COMPLETED', 'CERTIFIED', 'EXPIRED'] },
    } } } },
    programRef: { is: {
      active: true,
      category: { not: 'SERVICE' },
      learningPlan: { is: {
        status: 'APPROVED',
        deferredEnrollmentEnabled: true,
        teachingMode: { in: ['HUMAN_LED', 'HYBRID'] },
        supervisor: { role: 'SUPERVISOR', status: 'ACTIVE' },
      } },
    } },
    payments: { none: {
      purpose: { in: ['TUITION', 'TUITION_INSTALLMENT'] },
      OR: [{ status: { in: ['PAID', 'WAIVED'] } }, { paidAt: { not: null } }],
    } },
    // A broken tuition-stage application with no invoice at all cannot
    // prove that payment/activation has not already occurred.
    OR: [
      { status: { not: 'AWAITING_TUITION' } },
      { payments: { some: { purpose: { in: ['TUITION', 'TUITION_INSTALLMENT'] }, status: 'UNPAID' } } },
    ],
  }
}

export const STUDENT_STUDY_MODES = {
  AI_SELF_STUDY: 'AI_SELF_STUDY',
  HUMAN_LECTURER: 'HUMAN_LECTURER',
} as const
export type StudentStudyMode = (typeof STUDENT_STUDY_MODES)[keyof typeof STUDENT_STUDY_MODES]

export function parseStudentStudyMode(value: unknown): StudentStudyMode | null {
  const normalized = String(value ?? '').trim().toUpperCase()
  if (normalized === 'AI_SELF_STUDY') return 'AI_SELF_STUDY'
  if (normalized === 'HUMAN_LECTURER') return 'HUMAN_LECTURER'
  return null
}

export function studyModeLabelAr(mode: string | null | undefined): string | null {
  if (mode === 'AI_SELF_STUDY') return 'الدراسة بالذكاء الاصطناعي'
  if (mode === 'HUMAN_LECTURER') return 'الدراسة بمحاضر بشري'
  return null
}

type AdmissionModeLike = {
  programId?: string | null
  deferredStudyProgramId?: string | null
  studyModeChoice?: string | null
}

// Authoritative resolution of whether an AdmissionApplication belongs to the
// human-lecturer deferred path or the traditional AI self-study path:
// 1. Explicit persisted student choice (`studyModeChoice`) always wins.
// 2. Legacy rows (`studyModeChoice == null`) preserve their recorded
//    `deferredStudyProgramId` contract without guessing historical intent.
export function isHumanLecturerAdmission(app: AdmissionModeLike | null | undefined): boolean {
  if (!app) return false
  if (app.studyModeChoice === 'HUMAN_LECTURER') return true
  if (app.studyModeChoice === 'AI_SELF_STUDY') return false
  return Boolean(app.programId && app.deferredStudyProgramId === app.programId)
}

// Fail-closed payment gate for a legacy admission with NO recorded choice:
// only the program's actual policy may hold activation — a human-led/hybrid
// plan that starts at a minimum cohort. A documented AI choice, an explicit
// human choice, legacy deferred consent, and an immediate program keep their
// existing paths. A later cohort launch does NOT reactivate an empty-choice
// student by payment alone: he waits for clarification / the next cohort.
// Holding never invents a choice for the student.
export function shouldHoldUnchosenAdmissionForHumanPolicy(input: {
  studyModeChoice?: string | null
  deferredStudyProgramId?: string | null
  programId: string
  plan: { teachingMode: string; startPolicy: string } | null | undefined
  launchedCohort: boolean
}): boolean {
  if (input.studyModeChoice) return false
  if (input.deferredStudyProgramId === input.programId) return false
  void input.launchedCohort // a launched cohort never overrides the hold
  return Boolean(input.plan
    && ['HUMAN_LED', 'HYBRID'].includes(input.plan.teachingMode)
    && input.plan.startPolicy === 'MINIMUM')
}

export function isAiSelfStudyAdmission(app: AdmissionModeLike | null | undefined): boolean {
  if (!app) return false
  if (app.studyModeChoice === 'AI_SELF_STUDY') return true
  if (app.studyModeChoice === 'HUMAN_LECTURER') return false
  return !isHumanLecturerAdmission(app)
}

export const HUMAN_WAIT_INLINE_NOTICE = {
  title: 'الدراسة البشرية بانتظار التجهيز',
  body: 'عزيزي الطالب، الدراسة بمحاضر بشري تتطلب انتظار تجهيز البرنامج واكتمال العدد المطلوب لبدء الدراسة. يمكنك الاستمرار بالتسجيل بهذا المسار والانتظار، أو اختيار الدراسة بالذكاء الاصطناعي والبدء فور استيفاء شروط التسجيل، بنفس الرسوم الدراسية.',
} as const
