import { enrollmentAcademicStart, getEnrollmentDeadline } from './program-duration'

export const studyPeriodFields = { maxStudyDays: true, category: true } as const
type StudyEnrollment = {
  status: string
  certificateNo?: string | null
  renewedUntil?: Date | string | null
  createdAt?: Date | string
  academicStartedAt?: Date | string | null
  extensionDays?: number | null
  program?: { maxStudyDays?: number | null; category?: string | null }
}

export const OPEN_ENROLLMENT_STATUSES = ['ACTIVE', 'SUPERVISOR_ASSIGNED', 'THESIS', 'COMPLETED', 'CERTIFIED'] as const
export const REGISTERED_ONLY_STATUS = 'REGISTERED_ONLY'
// Same enrollment row, returned to human-cohort waiting after a wrongful
// immediate activation. Not an open study status: no countdown, no study
// access, and cohort launch reactivates this same row.
export const WAITING_HUMAN_ENROLLMENT_STATUS = 'WAITING_HUMAN_COHORT'

export function buildAdminStudentsEnrollmentRelationFilter(status?: string | null, programId?: string | null) {
  const normalizedStatus = String(status || '').trim()
  const normalizedProgramId = String(programId || '').trim()
  const scoped: Record<string, unknown> = {}
  if (normalizedProgramId && normalizedProgramId !== 'ALL') scoped.programId = normalizedProgramId

  if (normalizedStatus === REGISTERED_ONLY_STATUS) {
    return { none: { status: { in: [...OPEN_ENROLLMENT_STATUSES] } } }
  }

  if (normalizedStatus && normalizedStatus !== 'ALL' && normalizedStatus !== 'INCOMPLETE_ADMISSIONS') {
    return { some: { ...scoped, status: normalizedStatus } }
  }

  return { some: { ...scoped, status: { in: [...OPEN_ENROLLMENT_STATUSES] } } }
}

// A completed enrollment without an issued certificate is a legacy state
// that may still need academic completion. Do not lock it prematurely.
export function enrollmentArchiveMode(enrollment: StudyEnrollment, now = new Date()): 'GRADUATED' | 'EXPIRED' | null {
  if (enrollment.status === 'CERTIFIED' || (enrollment.status === 'COMPLETED' && Boolean(enrollment.certificateNo))) return 'GRADUATED'
  if (enrollment.status === 'EXPIRED') return 'EXPIRED'
  if (['ACTIVE', 'SUPERVISOR_ASSIGNED'].includes(enrollment.status)) {
    const end = enrollment.renewedUntil ? new Date(enrollment.renewedUntil)
      : enrollment.createdAt && enrollment.program ? getEnrollmentDeadline(enrollmentAcademicStart(enrollment as {createdAt:Date|string;academicStartedAt?:Date|string|null}), enrollment.program, enrollment.extensionDays ?? 0) : null
    if (end && end <= now) return 'EXPIRED'
  }
  return null
}

export const STUDY_READ_ENROLLMENT_STATUSES = ['ACTIVE', 'COMPLETED', 'CERTIFIED', 'EXPIRED'] as const

export function canReadEnrollmentStudy(enrollment: { status: string }): boolean {
  return (STUDY_READ_ENROLLMENT_STATUSES as readonly string[]).includes(enrollment.status)
}

export function canModifyEnrollmentStudy(enrollment: { status: string; certificateNo?: string | null }): boolean {
  return !enrollmentArchiveMode(enrollment) && ['ACTIVE', 'COMPLETED'].includes(enrollment.status)
}
