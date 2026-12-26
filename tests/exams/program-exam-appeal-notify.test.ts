import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const notifications: Array<{ userId: string; type: string; title: string; body: string; link?: string }> = []
let updateCount = 1
let notificationInsertFails = false
let enrollmentReadFails = false
let resolverRole = 'ADMIN'
let assignedProgramId: string | null = 'program-1'
let attemptFinalScore: number | null = null
let studentEmail = 'student@example.com'
const assignmentChecks: Array<string | undefined> = []

mock.module('@/lib/auth', () => ({
  requireUser: async () => ({ id: 'resolver-1', name: 'QA resolver', role: resolverRole }),
}))
mock.module('@/lib/prod-safety', () => ({
  isAactTestEmail: (value: unknown) => typeof value === 'string' && value.endsWith('@aact.test'),
}))
mock.module('@/lib/enrollment-completion', () => ({
  registerGraduationRequest: async () => null,
}))
mock.module('@/lib/semester-raise-hooks', () => ({
  matureSemesterRaisesAfterGrading: async () => {},
}))
mock.module('@/lib/supervisor-scope', () => ({
  isAssignedStudent: async (_actor: unknown, _studentId: string, programId?: string) => {
    assignmentChecks.push(programId)
    return programId !== undefined && programId === assignedProgramId
  },
}))
mock.module('@/lib/semester-lifecycle', () => ({
  getSemesterState: async () => null,
  windowContextFor: () => null,
}))
mock.module('@/lib/db', () => ({
  db: {
    programExamAttempt: {
      findUnique: async () => ({
        id: 'attempt-1',
        userId: 'student-1',
        status: 'GRADED',
        appealStatus: 'PENDING',
        score: 48,
        finalScore: attemptFinalScore,
        exam: { title: 'امتحان الفصل الأول', passScore: 50, programId: 'program-1' },
      }),
    },
    enrollment: {
      findUnique: async () => {
        if (enrollmentReadFails) throw new Error('enrollment read unavailable')
        return null
      },
    },
    // محاكاة المعاملة: فشل إدراج الإشعار يرمي فيُلغى الحسم معه.
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      programExamAttempt: { updateMany: async () => ({ count: updateCount }) },
      user: { findUnique: async () => ({ email: studentEmail }) },
      notification: {
        create: async ({ data }: { data: (typeof notifications)[number] }) => {
          if (notificationInsertFails) throw new Error('notification insert unavailable')
          notifications.push(data)
          return data
        },
      },
    }),
  },
}))

const { PATCH } = await import('../../src/app/api/program-exam/appeal/route')
const decide = (body: Record<string, unknown>) => PATCH(new NextRequest('http://localhost/api/program-exam/appeal', {
  method: 'PATCH',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ attemptId: 'attempt-1', ...body }),
}))

beforeEach(() => {
  notifications.length = 0
  assignmentChecks.length = 0
  updateCount = 1
  notificationInsertFails = false
  enrollmentReadFails = false
  resolverRole = 'ADMIN'
  assignedProgramId = 'program-1'
  attemptFinalScore = null
  studentEmail = 'student@example.com'
})

test('approving a semester appeal inserts one student notification in the resolution transaction', async () => {
  const response = await decide({ action: 'APPROVE', finalScore: 62, response: 'أعدنا تصحيح السؤال الثاني.' })
  expect(response.status).toBe(200)
  expect(notifications).toHaveLength(1)
  expect(notifications[0].userId).toBe('student-1')
  expect(notifications[0].title).toBe('تمت مراجعة اعتراضك')
  expect(notifications[0].body).toContain('62%')
  expect(notifications[0].body).toContain('أعدنا تصحيح السؤال الثاني.')
})

test('rejecting uses one official result: standing final score drives both display and pass state', async () => {
  attemptFinalScore = 55
  const response = await decide({ action: 'REJECT', response: 'الدرجة النهائية قائمة بعد المراجعة.' })
  expect(response.status).toBe(200)
  const payload = await response.json()
  expect(payload.finalScore).toBe(55)
  expect(payload.passed).toBe(true)
  expect(notifications).toHaveLength(1)
  expect(notifications[0].body).toContain('55%')
  expect(notifications[0].body).toContain('اجتزت')
})

test('a decision already taken by another session inserts no notification', async () => {
  updateCount = 0
  const response = await decide({ action: 'APPROVE', finalScore: 62 })
  expect(response.status).toBe(409)
  expect(notifications).toHaveLength(0)
})

test('notification insert failure rolls the resolution back instead of deciding silently', async () => {
  notificationInsertFails = true
  const response = await decide({ action: 'REJECT' })
  expect(response.status).toBe(500)
  expect(notifications).toHaveLength(0)
})

test('enrollment read failure after a passing approval keeps the decision and notification, flagged as follow-up failure', async () => {
  enrollmentReadFails = true
  const response = await decide({ action: 'APPROVE', finalScore: 62 })
  expect(response.status).toBe(200)
  const payload = await response.json()
  expect(payload.ok).toBe(true)
  expect(payload.followUpFailed).toBe(true)
  expect(notifications).toHaveLength(1)
})

test('a supervisor assigned only in another program cannot decide this appeal', async () => {
  resolverRole = 'SUPERVISOR'
  assignedProgramId = 'program-2'
  const response = await decide({ action: 'REJECT' })
  expect(response.status).toBe(403)
  expect(assignmentChecks).toEqual(['program-1'])
  expect(notifications).toHaveLength(0)
})

test('test-email blocking is respected inside the transaction', async () => {
  studentEmail = 'qa-student@aact.test'
  const response = await decide({ action: 'REJECT' })
  expect(response.status).toBe(200)
  expect(notifications).toHaveLength(0)
})

test('approving without an explicit numeric final score is rejected before any write or notification', async () => {
  for (const finalScore of [null, '', '   ', true, [], {}]) {
    notifications.length = 0
    const response = await decide({ action: 'APPROVE', finalScore })
    expect(response.status).toBe(400)
    expect(notifications).toHaveLength(0)
  }
  const missing = await decide({ action: 'APPROVE' })
  expect(missing.status).toBe(400)
  expect(notifications).toHaveLength(0)
})

test('an explicit zero final score is still accepted and notified once', async () => {
  const response = await decide({ action: 'APPROVE', finalScore: 0 })
  expect(response.status).toBe(200)
  const payload = await response.json()
  expect(payload.finalScore).toBe(0)
  expect(payload.passed).toBe(false)
  expect(notifications).toHaveLength(1)
  expect(notifications[0].body).toContain('0%')
})
