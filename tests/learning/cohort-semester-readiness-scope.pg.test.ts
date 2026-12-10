import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient, type Prisma } from '@prisma/client'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw Error('Dedicated local flexible_ci required')
const pg = url ? test : test.skip
const raw = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
let client: Prisma.TransactionClient = raw
// All queries are real PostgreSQL queries against the same rollback-only transaction.
mock.module('@/lib/db', () => ({ db: {
  get enrollment() { return client.enrollment },
  get unit() { return client.unit },
  get programAssignment() { return client.programAssignment },
  get examAttempt() { return client.examAttempt },
  get programExam() { return client.programExam },
  get programExamAttempt() { return client.programExamAttempt },
  get program() { return client.program },
} }))
const { calculateSemesterReadiness, hasPassedFirstSemesterExam, markSemesterReady } = await import('@/lib/semester-readiness')
afterAll(() => raw.$disconnect())

pg('readiness uses the fixed academic version and common requirements; first-semester lock stays unchanged', async () => {
  const rollback = new Error('ROLL_BACK_READINESS_FIXTURE')
  try {
    await raw.$transaction(async tx => {
      client = tx
      const tag = crypto.randomUUID()
      const user = (suffix: string) => tag + '-' + suffix
      await tx.user.createMany({ data: ['A', 'B', 'legacy', 'self', 'supervisor'].map(key => ({
        id: user(key), name: key, email: user(key) + '@example.test', password: 'fixture-only',
        role: key === 'supervisor' ? 'SUPERVISOR' : 'STUDENT',
      })) })
      const { id: programId } = await tx.program.create({ data: {
        slug: tag, titleAr: 'Isolated cohort readiness', description: 'fixture', category: 'DIPLOMA', semestersCount: 2,
      } })
      await tx.programLearningPlan.create({ data: { programId, supervisorId: user('supervisor'), teachingMode: 'HYBRID' } })
      const version = new Map<string, string>(), cohort = new Map<string, string>()
      const now = new Date()
      for (const key of ['A', 'B', 'staged']) {
        const c = await tx.learningCohort.create({ data: {
          programId, title: key, planRevision: 1, startPolicy: 'IMMEDIATE', status: 'SCHEDULE_APPROVED',
          scheduledStartAt: now, activatedAt: key === 'staged' ? null : now,
        } })
        cohort.set(key, c.id)
        const v = await tx.cohortCurriculumVersion.create({ data: {
          cohortId: c.id, planRevision: 1, revision: 1, manifest: [], createdById: user('supervisor'),
          activatedAt: key === 'staged' ? null : now,
        } })
        version.set(key, v.id)
      }
      const enrollment = new Map<string, string>()
      for (const key of ['A', 'B', 'legacy', 'self']) {
        const pin = version.get(key) ?? null
        const en = await tx.enrollment.create({ data: {
          userId: user(key), programId, cohortCurriculumVersionId: pin,
          studyMode: pin ? 'HUMAN_LECTURER' : key === 'self' ? 'AI_SELF_STUDY' : null,
        } })
        enrollment.set(key, en.id)
        if (pin) await tx.learningCohortMember.create({ data: { enrollmentId: en.id, cohortId: cohort.get(key)! } })
      }
      const exams = new Map<string, string>(), assignments = new Map<string, string>()
      for (const [order, key] of ['shared', 'A', 'B', 'staged'].entries()) {
        const scope = { programId, cohortCurriculumVersionId: version.get(key) ?? null }
        const u = await tx.unit.create({ data: { ...scope, order: order + 1, semester: 1, title: key, content: '[]', status: 'APPROVED' } })
        const exam = await tx.exam.create({ data: { unitId: u.id, title: key, status: 'READY' } })
        exams.set(key, exam.id)
        const a = await tx.programAssignment.create({ data: {
          ...scope, unitId: u.id, title: key, description: 'fixture', semester: 1, points: 100, weight: 10, status: 'PUBLISHED',
        } })
        assignments.set(key, a.id)
      }
      for (const key of ['A', 'B', 'legacy', 'self']) {
        for (const item of ['shared', ...(version.has(key) ? [key] : [])]) {
          await tx.examAttempt.create({ data: { userId: user(key), examId: exams.get(item)!, status: 'GRADED', score: 80, passed: true } })
          await tx.assignmentSubmission.create({ data: { userId: user(key), assignmentId: assignments.get(item)!, status: 'GRADED', score: 80 } })
        }
        const expected = version.has(key) ? ['shared', key].sort() : ['shared']
        const result = await calculateSemesterReadiness(user(key), programId, 1)
        expect(result.complete).toBe(true)
        expect(result.unitsCount).toBe(expected.length)
        expect(result.unitExamsCount).toBe(expected.length)
        expect(result.passedUnitExamsCount).toBe(expected.length)
        expect(result.assignments.map(a => a.title).sort()).toEqual(expected)
        expect(result.assignmentWeight).toBe(expected.length * 10)
        expect(result.missingUnitExams).toEqual([])
        expect(result.missingAssignments).toEqual([])
      }

      // Another cohort and a staged version never increase the denominator.
      // Moving a member never erases the student's original academic duties.
      await tx.learningCohortMember.updateMany({ where: { enrollmentId: enrollment.get('A')!, releasedAt: null }, data: { releasedAt: now } })
      await tx.learningCohortMember.create({ data: { enrollmentId: enrollment.get('A')!, cohortId: cohort.get('B')! } })
      await tx.examAttempt.updateMany({ where: { userId: user('A'), examId: exams.get('A')! }, data: { appealStatus: 'PENDING' } })
      await tx.assignmentSubmission.update({ where: { assignmentId_userId: { assignmentId: assignments.get('A')!, userId: user('A') } }, data: { status: 'SUBMITTED', score: null } })
      const missing = await calculateSemesterReadiness(user('A'), programId, 1)
      expect(missing.complete).toBe(false)
      expect(missing.unitsCount).toBe(2)
      expect(missing.missingUnitExams.map(e => e.id)).toEqual([exams.get('A')!])
      expect(missing.missingAssignments.map(a => a.id)).toEqual([assignments.get('A')!])
      expect(missing.missingAssignmentWeight).toBe(10)
      expect((await calculateSemesterReadiness(user('B'), programId, 1)).complete).toBe(true)

      // A first-semester exam is still mandatory and a pending appeal cannot unlock semester two.
      expect(await hasPassedFirstSemesterExam(user('B'), programId)).toBe(false)
      await expect(markSemesterReady(user('B'), programId, 2)).rejects.toThrow('SEM1_REQUIRED')
      const exam = await tx.programExam.create({ data: {
        programId, title: 'Shared first semester', status: 'READY', semester: 1,
        questions: { create: { order: 1, type: 'ESSAY', text: 'fixture', points: 10, status: 'PUBLISHED' } },
      } })
      const attempt = await tx.programExamAttempt.create({ data: { userId: user('B'), examId: exam.id, status: 'GRADED', passed: true, score: 80, appealStatus: 'PENDING' } })
      await expect(markSemesterReady(user('B'), programId, 2)).rejects.toThrow('SEM1_REQUIRED')
      await tx.programExamAttempt.update({ where: { id: attempt.id }, data: { appealStatus: 'REVIEWED' } })
      expect(await hasPassedFirstSemesterExam(user('B'), programId)).toBe(true)
      expect((await markSemesterReady(user('B'), programId, 2)).readyMarked).toBe(true)

      // Fail closed for an invalid saved pin, including the write path.
      await tx.enrollment.update({ where: { id: enrollment.get('A')! }, data: { cohortCurriculumVersionId: version.get('staged')! } })
      await expect(calculateSemesterReadiness(user('A'), programId, 1)).rejects.toThrow('INVALID_ACADEMIC_COHORT_CURRICULUM_VERSION')
      await expect(markSemesterReady(user('A'), programId, 1)).rejects.toThrow('INVALID_ACADEMIC_COHORT_CURRICULUM_VERSION')
      expect((await tx.enrollment.findUniqueOrThrow({ where: { id: enrollment.get('A')! } })).examReadiness).toBe('[]')
      throw rollback
    }, { timeout: 30000 })
    throw Error('Fixture transaction unexpectedly committed')
  } catch (e) {
    if (e !== rollback) throw e
  } finally {
    client = raw
  }
}, 35000)
