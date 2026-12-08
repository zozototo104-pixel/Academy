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
