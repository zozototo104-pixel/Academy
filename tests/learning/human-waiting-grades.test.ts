import { expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// Waiting (WAITING_HUMAN_COHORT) grade scope: no grade is computed from
// stale attempts, no rules snapshot is created or handed back, tracking
// is empty, and the transcript/PDF/supervisor displays carry no dates or
// results — bound by the official admissionId/enrollmentId FKs.
mock.module('@/lib/db', () => ({ db: {} }))
const { calculateFinalGrade } = await import('../../src/lib/final-grade')
const { calculateSemesterAverages } = await import('../../src/lib/semester-grade')
const { getStudentSemesterTracking } = await import('../../src/lib/student-tracking')
const { captureEnrollmentSnapshot, ensureEnrollmentSnapshot } =
  await import('../../src/lib/rules-snapshot')

function makeClient(status: string) {
  const state = { snapshotCreates: 0 }
  const enrollment = {
    id: 'enr1', userId: 'u1', programId: 'p1', admissionId: 'adm1', status,
    createdAt: new Date('2026-11-26'), academicStartedAt: null, finalScore: 99,
    cohortCurriculumVersionId: null,
  }
  const client: any = {
    program: { findUnique: async () => ({ category: 'DIPLOMA', admissionRules: null, semestersCount: 2 }) },
    enrollment: {
      findUnique: async ({ where }: any) =>
        where.id && where.id !== 'enr1' ? null : enrollment,
    },
    enrollmentRulesSnapshot: {
      // A stale freeze from a wrongful activation already exists.
      findUnique: async () => ({
        id: 'snap1', enrollmentId: 'enr1', weightSource: 'category_default',
        weightsJson: JSON.stringify({ quizzes: 20, assignments: 20, final_exam: 60 }),
        requirementsJson: JSON.stringify({ semestersCount: 2, requiredComponents: ['final_exam'] }),
        passThreshold: 50, thresholdStrict: true, basis: 'ENROLLMENT',
        capturedAt: new Date('2026-11-26'),
      }),
      create: async ({ data }: any) => {
        state.snapshotCreates++
        return { id: 'snap-new', ...data, capturedAt: new Date() }
      },
    },
    exam: { findMany: async () => [
      { id: 'ue1', passScore: 60, unit: { title: 'وحدة', semester: 1 }, _count: { questions: 5 } },
    ] },
    examAttempt: { findMany: async () => [{ score: 100, passed: true, status: 'GRADED', answers: [] }] },
    programExam: { findMany: async () => [
      { id: 'pe1', title: 'امتحان', semester: 1, passScore: 60 },
    ] },
    programExamAttempt: { findMany: async () => [
      { score: 100, finalScore: null, passed: true, status: 'GRADED', answers: [] },
    ] },
    programAssignment: { findMany: async () => [] },
    assignmentSubmission: { findMany: async () => [], findUnique: async () => null },
    thesisSubmission: { findFirst: async () => ({
      status: 'RESULT_APPROVED', passed: true, resultScore: 100, writtenScore: 100,
    }) },
    mercyRequest: { findFirst: async () => ({ score: 100, weightPercent: 50 }) },
    semesterResultApproval: { findUnique: async () => ({ status: 'APPROVED', score: 100 }) },
  }
  return { client, state, enrollment }
}

test('waiting: final + semester engines return no grade and freeze nothing', async () => {
  const { client, state } = makeClient('WAITING_HUMAN_COHORT')
  const flat = await calculateFinalGrade({ userId: 'u1', programId: 'p1', admissionId: 'adm1', client })
  expect(flat.score).toBeNull()
  expect(flat.earnedScore).toBe(0)
  expect(flat.components).toEqual([])
  const sem = await calculateSemesterAverages({ userId: 'u1', programId: 'p1', admissionId: 'adm1', client })
  expect(sem.semesters.map((s) => s.average)).toEqual([null, null])
  expect(sem.semesters.map((s) => s.passed)).toEqual([null, null])
  expect(sem.composedFinal).toBeNull()
  expect(sem.thesis).toEqual({ research: null, defense: null })
  expect(state.snapshotCreates).toBe(0)
})

test('waiting: tracking is empty, stored approval never displayed', async () => {
  const { client } = makeClient('WAITING_HUMAN_COHORT')
  expect(await getStudentSemesterTracking(client, { userId: 'u1', programId: 'p1', admissionId: 'adm1' }))
    .toEqual({ programme: null, semesters: [] })
  // Mismatched official admission FK shows nothing either.
  const active = makeClient('ACTIVE')
  expect(await getStudentSemesterTracking(active.client, { userId: 'u1', programId: 'p1', admissionId: 'other' }))
    .toEqual({ programme: null, semesters: [] })
})

test('waiting: snapshot capture/ensure refuse, with or without passed status', async () => {
  const { client, state, enrollment } = makeClient('WAITING_HUMAN_COHORT')
  expect(await captureEnrollmentSnapshot(client, enrollment, 'ENROLLMENT')).toBeNull()
  expect(await ensureEnrollmentSnapshot(client, enrollment)).toBeNull()
  const { status: _s, ...withoutStatus } = enrollment
  expect(await captureEnrollmentSnapshot(client, withoutStatus, 'BACKFILL')).toBeNull()
  expect(await ensureEnrollmentSnapshot(client, withoutStatus)).toBeNull()
  expect(state.snapshotCreates).toBe(0)
})

test('control: ACTIVE still computes a grade (guard discriminates)', async () => {
  const { client } = makeClient('ACTIVE')
  const flat = await calculateFinalGrade({ userId: 'u1', programId: 'p1', admissionId: 'adm1', client })
  expect(flat.earnedScore).toBeGreaterThan(0)
  const sem = await calculateSemesterAverages({ userId: 'u1', programId: 'p1', admissionId: 'adm1', client })
  expect(sem.semesters[0].average).not.toBeNull()
})

test('display wiring: pdf/supervisor/transcript waiting branches precede grades', () => {
  const pdf = readFileSync('src/app/api/pdf/transcript/route.ts', 'utf8')
  expect(pdf.indexOf("en.status === 'WAITING_HUMAN_COHORT'"))
    .toBeLessThan(pdf.indexOf('calculateFinalGrade('))
  expect(pdf).toContain('readTranscriptAdmissionsForEnrollments(user,enrollments)')
  expect(pdf).toContain('admissionId: gradebookPlan.admissionId')
  expect(pdf).not.toContain('admissionId: null')
  const source = readFileSync('src/lib/transcript-source.ts', 'utf8')
  expect(source).toContain('readTranscriptProgramAdmission(user,en.programId,en.admissionId)')
  expect(source).toContain('admission:null,ambiguous:true')
  const sup = readFileSync('src/app/api/supervisor/students/route.ts', 'utf8')
  expect(sup.indexOf("enrollment?.status === 'WAITING_HUMAN_COHORT'"))
    .toBeLessThan(sup.indexOf('calculateFinalGrade('))
  expect(sup).toContain('where: { admissionId: app.id }')
  expect(sup).toContain('enrollment.admissionId !== admission.id')
  expect(sup).toContain('waitingForHumanCohort ? null : app.thesisDeadline')
  const transcript = readFileSync('src/app/api/transcript/route.ts', 'utf8')
  expect(transcript).toContain('certificateNo: null, enrolledAt: null')
  const resultPdf = readFileSync('src/app/api/pdf/results/[id]/route.ts', 'utf8')
  expect(resultPdf).toContain("enrollment?.status === 'WAITING_HUMAN_COHORT'")
})
