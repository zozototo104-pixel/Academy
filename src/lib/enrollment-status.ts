export const OPEN_ENROLLMENT_STATUSES = ['ACTIVE', 'SUPERVISOR_ASSIGNED', 'THESIS', 'COMPLETED', 'CERTIFIED'] as const
export const REGISTERED_ONLY_STATUS = 'REGISTERED_ONLY'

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
export function enrollmentArchiveMode(enrollment: { status: string; certificateNo?: string | null }): 'GRADUATED' | 'EXPIRED' | null {
  if (enrollment.status === 'CERTIFIED' || (enrollment.status === 'COMPLETED' && Boolean(enrollment.certificateNo))) return 'GRADUATED'
  if (enrollment.status === 'EXPIRED') return 'EXPIRED'
  return null
}

export const STUDY_READ_ENROLLMENT_STATUSES = ['ACTIVE', 'COMPLETED', 'CERTIFIED', 'EXPIRED'] as const

export function canReadEnrollmentStudy(enrollment: { status: string }): boolean {
  return (STUDY_READ_ENROLLMENT_STATUSES as readonly string[]).includes(enrollment.status)
}

export function canModifyEnrollmentStudy(enrollment: { status: string; certificateNo?: string | null }): boolean {
  return !enrollmentArchiveMode(enrollment) && ['ACTIVE', 'COMPLETED'].includes(enrollment.status)
}
