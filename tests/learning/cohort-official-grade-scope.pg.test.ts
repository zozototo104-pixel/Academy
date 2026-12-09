import { afterAll, expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { calculateFinalGrade } from '@/lib/final-grade'
import { calculateSemesterAverages } from '@/lib/semester-grade'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/flexible_ci') {
    throw Error('Dedicated local flexible_ci database required')
  }
}
const pgTest = url ? test : test.skip
const raw = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
afterAll(() => raw.$disconnect())

pgTest('official and semester grades preserve shared work and count only the pinned curriculum, even after transfer', async () => {
  // Roll back the *entire* fixture, including captured rules and attempts.
  const rollback = new Error('ROLL_BACK_SUCCESSFUL_GRADE_FIXTURE')
  try {
    await raw.$transaction(async tx => {
      const tag = crypto.randomUUID()
      const student = (key: string) => tag + '-' + key
      const learners = ['A', 'B', 'legacy', 'self-study'] as const
      await tx.user.createMany({ data: [...learners, 'supervisor'].map(key => ({
        id: student(key), name: key, password: 'unused-fixture', email: student(key) + '@example.test',
        role: key === 'supervisor' ? 'SUPERVISOR' : 'STUDENT',
      })) })
      const { id: programId } = await tx.program.create({ data: {
        slug: tag, titleAr: 'isolated grade fixture', description: 'scope fixture', category: 'DIPLOMA', semestersCount: 1,
      } })
      await tx.programLearningPlan.create({ data: { programId, supervisorId: student('supervisor'), teachingMode: 'HYBRID' } })
      const version: Record<string, string> = {}
      const cohort: Record<string, string> = {}
      const launchedAt = new Date()
      for (const key of ['A', 'B']) {
        const c = await tx.learningCohort.create({ data: {
          programId, title: key, planRevision: 1, startPolicy: 'IMMEDIATE',
          status: 'SCHEDULE_APPROVED', scheduledStartAt: launchedAt, activatedAt: launchedAt,
        } })
        cohort[key] = c.id
        const v = await tx.cohortCurriculumVersion.create({ data: {
          cohortId: c.id, planRevision: 1, revision: 1, manifest: {}, createdById: student('supervisor'), activatedAt: new Date(),
        } })
        version[key] = v.id
      }
      for (const key of learners) {
        const en = await tx.enrollment.create({ data: {
          userId: student(key), programId, cohortCurriculumVersionId: version[key] ?? null,
          studyMode: key === 'self-study' ? 'AI_SELF_STUDY' : version[key] ? 'HUMAN_LECTURER' : null,
        } })
        if (version[key]) await tx.learningCohortMember.create({ data: { enrollmentId: en.id, cohortId: cohort.B } })
      }
      const exams: Record<string, string> = {}
      const assignments: Record<string, string> = {}
      for (const [order, key] of ['shared', 'A', 'B'].entries()) {
        const scope = { cohortCurriculumVersionId: version[key] ?? null, programId }
        const u = await tx.unit.create({ data: { ...scope, order, title: key, content: '[]', status: 'APPROVED' } })
        exams[key] = (await tx.exam.create({ data: {
          unitId: u.id, title: key, status: 'READY',
          questions: { create: { order: 1, type: 'ESSAY', text: key } },
        } })).id
        assignments[key] = (await tx.programAssignment.create({ data: {
          ...scope, unitId: u.id, title: key, description: 'published fixture', points: 100, weight: 0,
        } })).id
      }
      const final = await tx.programExam.create({ data: { programId, title: 'shared final', status: 'READY', semester: 1 } })
      for (const key of learners) {
        const userId = student(key)
        // Both cohorts get their own work and the common curriculum. Individual
        // assignment weights all zero retain the existing equal-share rule.
        for (const content of ['shared', ...(version[key] ? [key] : [])]) {
          await tx.examAttempt.create({ data: {
            examId: exams[content], userId, status: 'GRADED', passed: true,
            score: content === 'shared' ? 80 : content === 'A' ? 60 : 100,
          } })
          await tx.assignmentSubmission.create({ data: {
            assignmentId: assignments[content], userId, status: 'GRADED',
            score: content === 'shared' ? 100 : content === 'A' ? 60 : 80,
          } })
        }
        await tx.programExamAttempt.create({ data: { examId: final.id, userId, status: 'GRADED', passed: true, score: 90 } })
        const args = { client: tx, userId, programId }
        const grade = await calculateFinalGrade(args)
        const quiz = key === 'A' ? 70 : key === 'B' ? 90 : 80
        const assignment = key === 'A' ? 80 : key === 'B' ? 90 : 100
        const total = 0.2 * quiz + 0.2 * assignment + 0.6 * 90
        expect(grade.components.map(c => [c.key, c.weight, c.score])).toEqual([
          ['quizzes', 20, quiz], ['assignments', 20, assignment], ['final_exam', 60, 90],
        ])
        expect(grade.missing).toEqual([])
        expect(grade.score).toBeCloseTo(total)
        const semester = (await calculateSemesterAverages(args)).semesters[0]
        expect(semester.gradesComplete).toBe(true)
        expect(semester.average).toBeCloseTo(total)
      }

      // A still owes the pinned A assignment, despite current B membership.
      const userId = student('A')
      await tx.assignmentSubmission.update({
        where: { assignmentId_userId: { assignmentId: assignments.A, userId } },
        data: { status: 'SUBMITTED', score: null },
      })
      const grade = await calculateFinalGrade({ client: tx, userId, programId })
      expect(grade.score).toBeNull()
      expect(grade.components.find(c => c.key === 'assignments')?.score).toBe(50)
      expect(grade.earnedScore).toBeCloseTo(78)
      const incomplete = (await calculateSemesterAverages({ client: tx, userId, programId })).semesters[0]
      expect(incomplete.gradesComplete).toBe(false)
      await tx.cohortCurriculumVersion.update({ where: { id: version.A }, data: { activatedAt: null } })
      await expect(calculateFinalGrade({ client: tx, userId, programId })).rejects.toThrow('INVALID_ACADEMIC_COHORT_CURRICULUM_VERSION')
      throw rollback
    }, { timeout: 30000 })
  } catch (error) {
    if (error !== rollback) throw error
  }
}, 35000)
