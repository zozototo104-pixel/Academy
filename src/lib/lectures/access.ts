import { db } from '@/lib/db'
import { enrollmentArchiveMode, studyPeriodFields, STUDY_READ_ENROLLMENT_STATUSES } from '@/lib/enrollment-status'
import { isLecturesEnabledForProgram } from './config'

// Server-side access rules for student lecture endpoints. Every check runs
// against the database on each request; hiding UI controls is never enough.

// Program ids the student is actively enrolled in AND where the lectures
// feature is enabled (global flag + pilot scope).
export async function getActiveLectureProgramIds(userId: string, includeArchived = false, campus = false): Promise<string[]> {
  const enrollments = await db.enrollment.findMany({
    where: { userId, status: includeArchived ? { in: [...STUDY_READ_ENROLLMENT_STATUSES] } : 'ACTIVE' },
    include: { program: { select: studyPeriodFields } },
  })
  return enrollments.filter(e => (!campus || e.studyMode !== 'AI_SELF_STUDY') && (includeArchived || !enrollmentArchiveMode(e)))
    .map((e: { programId: string }) => e.programId)
    .filter((id: string) => isLecturesEnabledForProgram(id))
}

export async function canStudentAccessProgram(userId: string, programId: string, includeArchived = false): Promise<boolean> {
  if (!isLecturesEnabledForProgram(programId)) return false
  const enrollment = await db.enrollment.findFirst({
    where: { userId, programId, status: includeArchived ? { in: [...STUDY_READ_ENROLLMENT_STATUSES] } : 'ACTIVE' },
    include: { program: { select: studyPeriodFields } },
  })
  return !!enrollment && (includeArchived || !enrollmentArchiveMode(enrollment))
}

// Shared include for session queries: only the series fields the public
// projection needs. Meeting credentials stay on the session row itself and
// are selected explicitly by the join endpoint only.
export const LECTURE_SESSION_INCLUDE = {
  series: {
    select: {
      programId: true,
      cohortId: true,
      unitId: true,
      timezone: true,
      supervisor: { select: { name: true } },
      program: { select: { titleAr: true } },
    },
  },
} as const

// One attendance per (session, student). Never fetch or return a class roster here.
export function studentSessionInclude(userId: string) {
  return {
    ...LECTURE_SESSION_INCLUDE,
    attendances: { where: { userId }, select: { status: true, confirmedAt: true } },
  } as const
}
