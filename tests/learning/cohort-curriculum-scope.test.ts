import { expect, test } from 'bun:test'
import { getAcademicCohortScope, getCurrentCohortContentScope } from '@/lib/cohort-curriculum-scope'

const past = new Date('2026-12-04T10:00:00Z')
const now = new Date('2026-12-09T20:00:00Z')
const academy = 'program-fixture'
const user = 'student-fixture'

function fixture(versionId: string, cohortId: string, membershipId: string | null = cohortId) {
  return {
    cohortCurriculumVersionId: versionId,
    cohortCurriculumVersion: {
      id: versionId, activatedAt: past,
      cohort: { id: cohortId, programId: academy, activatedAt: past, status: 'SCHEDULE_APPROVED' },
    },
    cohortMemberships: membershipId ? [{ cohortId: membershipId, createdAt: past }] : [],
  }
}

type ScopeFixture = Omit<ReturnType<typeof fixture>, 'cohortCurriculumVersionId' | 'cohortCurriculumVersion'> & {
  cohortCurriculumVersionId: string | null
  cohortCurriculumVersion: ReturnType<typeof fixture>['cohortCurriculumVersion'] | null
}

function database(row: ScopeFixture | null) {
  return {
    enrollment: {
      findUnique: async ({ where, select }: any) => {
        expect(where).toEqual({ userId_programId: { userId: user, programId: academy } })
        expect(select.cohortMemberships.where).toEqual({ releasedAt: null })
        return row
      },
    },
  } as any
}

const shared = { cohortCurriculumVersionId: null }
const own = (id: string) => ({ OR: [shared, { cohortCurriculumVersionId: id }] })

test('traditional and AI enrollment scopes exclude every cohort version', async () => {
  for (const client of [database(null), database({ cohortCurriculumVersionId: null, cohortCurriculumVersion: null, cohortMemberships: [] })]) {
    expect(await getAcademicCohortScope(client, user, academy)).toEqual({ versionId: null, unit: shared, assignment: shared })
    expect(await getCurrentCohortContentScope(client, user, academy, now)).toEqual({ versionId: null, unit: shared, assignment: shared })
  }
})

test('two launched cohorts in the same program have different requirements and content', async () => {
  for (const [version, cohort] of [['v-A', 'a'], ['v-B', 'b']]) {
    const client = database(fixture(version, cohort))
    expect(await getAcademicCohortScope(client, user, academy)).toEqual({ versionId: version, unit: own(version), assignment: own(version) })
    expect(await getCurrentCohortContentScope(client, user, academy, now)).toEqual({ versionId: version, unit: own(version), assignment: own(version) })
  }
})

test('transfer or withdrawal retains pinned requirements but does not grant current content', async () => {
  for (const member of ['b', null]) {
    const client = database(fixture('v-A', 'a', member))
    expect((await getAcademicCohortScope(client, user, academy)).unit).toEqual(own('v-A'))
    expect((await getCurrentCohortContentScope(client, user, academy, now)).unit).toEqual(shared)
  }
})

test('a contradictory or unactivated pin cannot cause an undercount', async () => {
  const invalid = fixture('v-A', 'a')
  invalid.cohortCurriculumVersion.cohort.programId = 'other'
  await expect(getAcademicCohortScope(database(invalid), user, academy)).rejects.toThrow('INVALID_ACADEMIC_COHORT_CURRICULUM_VERSION')
  await expect(getCurrentCohortContentScope(database(invalid), user, academy, now)).rejects.toThrow('INVALID_ACADEMIC_COHORT_CURRICULUM_VERSION')
})

test('a future activation or two live memberships cannot enable cohort content', async () => {
  const future = fixture('v-A', 'a')
  future.cohortCurriculumVersion.activatedAt = new Date('2026-12-10T10:00:00Z')
  expect((await getCurrentCohortContentScope(database(future), user, academy, now)).unit).toEqual(shared)

  const ambiguous = fixture('v-A', 'a')
  ambiguous.cohortMemberships.push({ cohortId: 'b', createdAt: past })
  expect((await getCurrentCohortContentScope(database(ambiguous), user, academy, now)).unit).toEqual(shared)
  expect((await getAcademicCohortScope(database(ambiguous), user, academy)).unit).toEqual(own('v-A'))
})
