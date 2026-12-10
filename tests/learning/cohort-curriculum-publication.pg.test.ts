import { afterAll, expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { publishPreparedCohortCurriculum, readCohortCurriculumForLaunch } from '../../src/lib/cohort-curriculum-publication'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) {
  throw Error('Dedicated local flexible_ci required')
}
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
afterAll(() => db.$disconnect())

pg('publication materializes the exact reviewed cohort version once and leaves existing enrollments alone', async () => {
  const rollback = new Error('ROLL_BACK_CURRICULUM_PUBLICATION_FIXTURE')
  try {
    await db.$transaction(async tx => {
      const tag = crypto.randomUUID()
      const admin = tag + '-admin', supervisor = tag + '-supervisor', student = tag + '-student'
      for (const [id, role] of [[admin, 'ADMIN'], [supervisor, 'SUPERVISOR'], [student, 'STUDENT']] as const) {
        await tx.user.create({ data: { id, role, status: 'ACTIVE', name: role, email: id + '@example.test', password: 'fixture-only' } })
      }
      const { id: programId } = await tx.program.create({
        data: { slug: tag, titleAr: 'Publication fixture', description: 'Synthetic', category: 'DIPLOMA', semestersCount: 1 },
      })
      await tx.programLearningPlan.create({
        data: { programId, supervisorId: supervisor, teachingMode: 'HUMAN_LED', status: 'APPROVED', approvedAt: new Date() },
      })
      const cohort = await tx.learningCohort.create({ data: { programId, title: 'Cohort A', planRevision: 1, startPolicy: 'IMMEDIATE' } })
      const sibling = await tx.learningCohort.create({ data: { programId, title: 'Cohort B', planRevision: 1, startPolicy: 'IMMEDIATE' } })
      const legacy = await tx.enrollment.create({ data: { userId: student, programId, completedUnits: '["history"]' } })
      await tx.unit.create({ data: { programId, semester: 1, order: 1, title: 'Common unit', content: '[]' } })

      const draftId = crypto.randomUUID()
      const payload = {
        programId, cohortId: cohort.id, planRevision: 1, requestId: draftId, sourceBookId: null,
        title: 'Reviewed snapshot', summary: 'Synthetic unit', semester: 1,
        objectives: ['Explain'], content: [{ heading: 'One', body: 'Sample text' }],
        guide: { title: 'Guide', overview: 'Overview', objectives: ['Explain'], keyTerms: ['Sample'],
          sections: [{ title: 'One', summary: 'Summary', outcomes: ['Describe'] }],
          activities: ['Practice'], discussionQuestions: ['Explain one'], sourceKnowledgeIds: [] },
        exam: { title: 'Assessment', passScore: 60, questions: [1, 2, 3].map(i => ({
          type: 'MCQ', text: 'Synthetic question ' + i, options: ['A', 'B'], correctAnswer: '0', points: 10,
        })) },
        reviewedExam: true, acknowledgeCohort: true,
      }
      const staged = await tx.cohortCurriculumVersion.create({ data: {
        cohortId: cohort.id, planRevision: 1, revision: 1, createdById: admin,
        manifest: [{ id: draftId, revision: 2, payload }],
      } })
      const input = { cohortId: cohort.id, versionId: staged.id, planRevision: 1, versionRevision: 1 }
      await expect(publishPreparedCohortCurriculum(tx, supervisor, input)).rejects.toHaveProperty('status', 403)
      await expect(publishPreparedCohortCurriculum(tx, admin, { ...input, cohortId: sibling.id }))
        .rejects.toHaveProperty('status', 404)
      await expect(publishPreparedCohortCurriculum(tx, admin, { ...input, versionRevision: 2 }))
        .rejects.toHaveProperty('status', 409)
      expect(await tx.unit.count({ where: { programId } })).toBe(1)
      const result = await publishPreparedCohortCurriculum(tx, admin, input)
      expect(result).toMatchObject({ id: staged.id, replayed: false })
      expect(await publishPreparedCohortCurriculum(tx, admin, input)).toEqual({ ...result, replayed: true })
      const units = await tx.unit.findMany({ where: { cohortCurriculumVersionId: staged.id },
        include: { exam: { include: { questions: true } }, studyGuides: true } })
      expect(units).toHaveLength(1)
      expect(units[0]).toMatchObject({ title: payload.title, status: 'APPROVED', exam: { status: 'READY' },
        studyGuides: [{ status: 'DRAFT' }] })
      expect(units[0].exam?.questions).toHaveLength(3)
      expect(await tx.auditLog.count({ where: { entityId: staged.id, action: 'COHORT_CURRICULUM_PUBLISHED' } })).toBe(1)
      expect(await tx.unit.count({ where: { programId, cohortCurriculumVersionId: null } })).toBe(1)
      expect(await tx.enrollment.findUniqueOrThrow({ where: { id: legacy.id } }))
        .toMatchObject({ cohortCurriculumVersionId: null, completedUnits: '["history"]' })
      expect((await tx.learningCohort.findUniqueOrThrow({ where: { id: sibling.id } })).activatedAt).toBeNull()
      const stale = await tx.cohortCurriculumVersion.create({ data: {
        cohortId: cohort.id, planRevision: 1, revision: 2, createdById: admin,
        manifest: [{ id: draftId, revision: 2, payload }],
      } })
      await tx.programLearningPlan.update({ where: { programId }, data: { revision: 2 } })
      await tx.learningCohort.update({ where: { id: cohort.id }, data: { planRevision: 2 } })
      await expect(publishPreparedCohortCurriculum(tx, admin, {
        ...input, versionId: stale.id, versionRevision: 2,
      })).rejects.toHaveProperty('status', 409)
      expect(await tx.unit.count({ where: { cohortCurriculumVersionId: stale.id } })).toBe(0)
      const next = await tx.cohortCurriculumVersion.create({ data: {
        cohortId: cohort.id, planRevision: 2, revision: 3, createdById: admin,
        manifest: [{ id: draftId, revision: 3, payload: { ...payload, planRevision: 2 } }],
      } })
      expect(await publishPreparedCohortCurriculum(tx, admin, {
        ...input, versionId: next.id, versionRevision: 3, planRevision: 2,
      })).toMatchObject({ id: next.id, replayed: false })
      expect(await readCohortCurriculumForLaunch(tx, { cohortId: sibling.id, planRevision: 1 })).toBeNull()
      await expect(readCohortCurriculumForLaunch(tx, { cohortId: cohort.id, planRevision: 2, selectedVersionId: staged.id })).rejects.toHaveProperty('status', 409)
      await expect(readCohortCurriculumForLaunch(tx, { cohortId: cohort.id, planRevision: 2 })).rejects.toHaveProperty('status', 409)
      expect(await readCohortCurriculumForLaunch(tx, { cohortId: cohort.id, planRevision: 2, selectedVersionId: next.id })).toBe(next.id)
      expect(await tx.unit.count({ where: { cohortCurriculumVersionId: staged.id } })).toBe(1)
      expect(await tx.unit.count({ where: { cohortCurriculumVersionId: next.id } })).toBe(1)
      expect(await tx.enrollment.count({ where: { programId, cohortCurriculumVersionId: { not: null } } })).toBe(0)
      throw rollback
    }, { isolationLevel: 'Serializable', timeout: 30000 })
    throw Error('Fixture unexpectedly committed')
  } catch (e) {
    if (e !== rollback) throw e
  }
}, 35000)
