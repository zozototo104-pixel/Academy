import { expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const cohortId = 'fixture-cohort'
const programId = 'fixture-program'
const edition = '5eb930cc-832a-49c5-b506-62cc6bff65e5'
const stale = 'ded3fcb9-c50d-4b61-87a2-1b7bf461d34a'
const enrollments: Record<string, unknown>[] = []
const unitsRead: Record<string, unknown>[] = []
let activatedAt: Date | null = null
let launchDetails: string | null = null
let qaAllowed = false
let dbMatches = true
const tx = {
  $queryRaw: async () => [],
  learningCohort: {
    findUnique: async () => ({
      id: cohortId, programId, revision: 3, status: 'SCHEDULE_APPROVED', activatedAt,
      plan: { revision: 2, status: 'APPROVED', supervisorId: 'supervisor', teachingMode: 'HUMAN_LED',
        program: { id: programId, active: true, academicApproved: true, academicReadinessStatus: 'APPROVED' },
        supervisor: { role: 'SUPERVISOR', status: 'ACTIVE' } },
      waitingRegistrations: [{ admissionId: 'fixture-application', userId: 'fixture-student', programId, reservedAt: new Date() }],
      _count: { members: 0 },
    }),
    updateMany: async ({ data }: { data: { activatedAt: Date } }) => {
      activatedAt = data.activatedAt
      return { count: 1 }
    },
  },
  cohortCurriculumVersion: {
    findMany: async () => [{ id: stale, planRevision: 1 }, { id: edition, planRevision: 2 }],
    findFirst: async () => ({ manifest: [{
      id: edition, revision: 1, payload: {
        cohortId, programId, semester: 1, planRevision: 2, reviewedExam: true,
        acknowledgeCohort: true, requestId: edition, title: 'Synthetic unit', summary: 'Reviewed scope', objectives: ['Explain'],
        content: [{ heading: 'Topic', body: 'Synthetic content' }],
        guide: { title: 'Guide', overview: 'Overview', objectives: ['Explain'], keyTerms: ['Scope'],
          sections: [{ title: 'Topic', summary: 'Summary', outcomes: ['Describe'] }], activities: ['Practice'], discussionQuestions: ['Explain?'] },
        exam: { title: 'Exam', passScore: 60, questions: [1, 2, 3].map(i => ({
          type: 'MCQ', text: 'Synthetic ' + i, options: ['A', 'B'], correctAnswer: '0', points: 10,
        })) },
      },
    }] }),
  },
  unit: { findMany: async ({ where }: { where: Record<string, unknown> }) => { unitsRead.push(where); return [] } },
  enrollment: { findUnique: async () => null, create: async ({ data }: { data: Record<string, unknown> }) => {
    enrollments.push(data)
    return { ...data, id: 'fixture-enrollment' }
  } },
  setting: { findUnique: async () => ({ value: '6' }) },
  learningWaitingRegistration: { count: async () => enrollments.length, updateMany: async ({ where }: any) => {
    expect(where).toMatchObject({ admissionId: 'fixture-application', cohortId, activatedAt: null, releasedAt: null })
    return { count: 1 }
  } },
  enrollmentSemesterState: { findMany: async () => [] },
  semesterDecision: { findMany: async () => [] },
  semesterResultApproval: { count: async () => 0 },
  programExtensionRequest: { count: async () => 0 },
  examAttempt: { count: async ({ where }: any) => { expect(where.exam.unit.programId).toBe(programId); return 0 } },
  programExamAttempt: { count: async ({ where }: any) => { expect(where.exam.programId).toBe(programId); return 0 } },
  assignmentSubmission: { count: async ({ where }: any) => { expect(where.assignment.programId).toBe(programId); return 0 } },
  lectureAttendance: { count: async ({ where }: any) => { expect(where.session.series.programId).toBe(programId); return 0 } },
  thesisSubmission: { count: async ({ where }: any) => { expect(where.admissionId).toBe('fixture-application'); return 0 } },
  certificate: { count: async ({ where }: any) => { expect(where.OR[0].admissionId).toBe('fixture-application'); return 0 } },
  reopenAppeal: { count: async () => 0 },
  graduationRequest: { count: async ({ where }: any) => { expect(where.OR[0].admissionId).toBe('fixture-application'); return 0 } },
  learningCohortMember: { count: async () => 0, findFirst: async () => null, create: async () => ({}) },
  admissionApplication: { updateMany: async () => ({ count: 1 }) },
  auditLog: {
    create: async ({ data }: { data: { action: string; details: string } }) => {
      if (data.action === 'LEARNING_COHORT_ACTIVATED') launchDetails = data.details
    },
    findFirst: async () => ({ details: launchDetails }),
    findMany: async () => [],
  },
}
mock.module('@/lib/db', () => ({ db: { $transaction: async (run: (db: typeof tx) => unknown) => run(tx) } }))
mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: 'admin', name: 'Admin', role: 'ADMIN' }) }))
mock.module('@/lib/rules-snapshot', () => ({ captureEnrollmentSnapshot: async () => true }))
mock.module('@/lib/semester-lifecycle', () => ({ ensureSemesterStates: async () => [], getSemesterWindows: () => [] }))
mock.module('@/lib/learning-waiting-registration', () => ({
  readWaitingEligibility: async () => ({ id: 'fixture-application', email: 'student@aact.test', thesisDeadline: null,
    supervisorId: null, supervisorAt: null, studyModeChoice: 'HUMAN_LECTURER' }),
}))
mock.module('@/lib/learning-launch-policy', () => ({ launchErrors: () => [], usesProgressiveTeachingReadiness: () => false }))
mock.module('@/lib/learning-teaching-readiness', () => ({ readTeachingReadiness: async () => null }))
mock.module('@/lib/learning-notices', () => ({ notifyLearningStaff: async () => {} }))
mock.module('@/lib/admission-supervisor-linking', () => ({
  ADMISSION_SUPERVISOR_PLAN_DERIVED: 'ADMISSION_SUPERVISOR_PLAN_DERIVED', derivePlanSupervisorId: async () => null,
}))
mock.module('@/lib/cohort-curriculum-qa', () => ({
  curriculumPublicationQaIdentity: () => qaAllowed ? 'isolated-preview' : null,
  isMatchingCurriculumQaDatabase: async () => dbMatches,
}))

const { POST } = await import('../../src/app/api/learning-cohorts/launch/route')
const launch = (curriculumVersionId?: string) => POST(new NextRequest('http://localhost/api/learning-cohorts/launch', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ cohortId, revision: 3, curriculumVersionId }),
}))

test('launch only pins the explicit current edition in authorized QA and cannot change it on replay', async () => {
  expect((await launch()).status).toBe(409)
  expect((await launch(stale)).status).toBe(409)
  expect((await launch(edition)).status).toBe(409)
  qaAllowed = true
  dbMatches = false
  expect((await launch(edition)).status).toBe(409)
  expect(enrollments).toEqual([])
  expect(activatedAt).toBeNull()
  dbMatches = true
  expect((await launch(edition)).status).toBe(200)
  expect(enrollments).toHaveLength(1)
  expect(enrollments[0]).toMatchObject({ programId, cohortCurriculumVersionId: edition })
  expect(unitsRead).toEqual([{ programId, OR: [{ cohortCurriculumVersionId: null }, { cohortCurriculumVersionId: edition }] }])
  expect((await launch(stale)).status).toBe(409)
  const replay = await launch(edition)
  expect(replay.status).toBe(200)
  expect(await replay.json()).toMatchObject({ alreadyStarted: true, count: 1 })
  expect(enrollments).toHaveLength(1)
})
