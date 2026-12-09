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

async function readPinnedVersion(client: ScopeClient, userId: string, programId: string) {
  return client.enrollment.findUnique({
    where: { userId_programId: { userId, programId } },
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
  const enrollment = await readPinnedVersion(client, userId, programId)
  if (!enrollment?.cohortCurriculumVersionId) return requirementsFor(null)
  return requirementsFor(assertAcademicVersion(enrollment, programId).id)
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
) {
  const enrollment = await readPinnedVersion(client, userId, programId)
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
