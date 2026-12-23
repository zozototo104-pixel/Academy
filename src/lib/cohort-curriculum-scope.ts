import type { Prisma } from '@prisma/client'

type ScopeClient = Pick<Prisma.TransactionClient, 'enrollment'>

function requirementsFor(versionId: string | null) {
  const scope = versionId
    ? { OR: [{ cohortCurriculumVersionId: null }, { cohortCurriculumVersionId: versionId }] }
    : { cohortCurriculumVersionId: null }

  return {
    versionId,
    unit: scope satisfies Prisma.UnitWhereInput,
    assignment: scope satisfies Prisma.ProgramAssignmentWhereInput,
  }
}

async function readPinnedVersion(client: ScopeClient, where: Prisma.EnrollmentWhereUniqueInput) {
  return client.enrollment.findUnique({
    where,
    select: {
      cohortCurriculumVersionId: true,
      cohortCurriculumVersion: {
        select: {
          id: true,
          activatedAt: true,
          cohort: { select: { id: true, programId: true, activatedAt: true, status: true } },
        },
      },
      cohortMemberships: {
        where: { releasedAt: null },
        select: { cohortId: true, createdAt: true },
        take: 2,
      },
    },
  })
}

function assertAcademicVersion(
  enrollment: NonNullable<Awaited<ReturnType<typeof readPinnedVersion>>>,
  programId: string,
) {
  const version = enrollment.cohortCurriculumVersion
  if (!version || version.id !== enrollment.cohortCurriculumVersionId
    || version.cohort.programId !== programId || !version.activatedAt) {
    // Never calculate a reduced denominator for an invalid saved academic scope.
    throw new Error('INVALID_ACADEMIC_COHORT_CURRICULUM_VERSION')
  }
  return version
}

/** Membership changes and source withdrawal must never reduce the pinned denominator. */
export async function getAcademicCohortScope(client: ScopeClient, userId: string, programId: string) {
  const enrollment = await readPinnedVersion(client, { userId_programId: { userId, programId } })
  if (!enrollment?.cohortCurriculumVersionId) return requirementsFor(null)
  return requirementsFor(assertAcademicVersion(enrollment, programId).id)
}

/**
 * Academic deadlines use the enrollment's pinned requirements even after
 * current cohort access ends. A loaded, unpinned enrollment uses the common
 * programme and needs no further lookup.
 */
export async function getAcademicCohortScopeForEnrollment(
  client: ScopeClient,
  enrollment: { id: string; programId: string; cohortCurriculumVersionId?: string | null },
) {
  if (enrollment.cohortCurriculumVersionId === null) return requirementsFor(null)
  const saved = await readPinnedVersion(client, { id: enrollment.id, programId: enrollment.programId })
  if (!saved || (enrollment.cohortCurriculumVersionId !== undefined
    && enrollment.cohortCurriculumVersionId !== saved.cohortCurriculumVersionId)) {
    throw new Error('INVALID_ACADEMIC_COHORT_CURRICULUM_VERSION')
  }
  return saved.cohortCurriculumVersionId
    ? requirementsFor(assertAcademicVersion(saved, enrollment.programId).id)
    : requirementsFor(null)
}

/**
 * Current activity scope, not a grade rule. Callers must still enforce their
 * existing study window and book/source release gates. A previous permitted
 * attempt may be resumed under its own historical rules.
 */
export async function getCurrentCohortContentScope(
  client: ScopeClient,
  userId: string,
  programId: string,
  now = new Date(),
  expectedEnrollmentId?:string,
) {
  const enrollment = await readPinnedVersion(client, expectedEnrollmentId?{id:expectedEnrollmentId,userId,programId}:{ userId_programId: { userId, programId } })
  if(expectedEnrollmentId&&!enrollment)throw Error('CAMPUS_BOUND_ENROLLMENT_CHANGED')
  if (!enrollment?.cohortCurriculumVersionId) return requirementsFor(null)
  const version = assertAcademicVersion(enrollment, programId)
  const [membership] = enrollment.cohortMemberships
  if (enrollment.cohortMemberships.length !== 1 || membership.cohortId !== version.cohort.id
    || membership.createdAt > now || !version.cohort.activatedAt || version.cohort.activatedAt > now
    || version.cohort.status !== 'SCHEDULE_APPROVED' || version.activatedAt! > now) {
    return requirementsFor(null)
  }
  return requirementsFor(version.id)
}
