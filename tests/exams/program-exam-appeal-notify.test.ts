import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const notifications: Array<{ userId: string; type: string; title: string; body: string; link?: string }> = []
let updateCount = 1
let notifyFails = false

mock.module('@/lib/auth', () => ({
  requireUser: async () => ({ id: 'admin-1', name: 'QA administrator', role: 'ADMIN' }),
}))
mock.module('@/lib/notify', () => ({
  notify: async (userId: string, type: string, title: string, body: string, link?: string) => {
    if (notifyFails) throw new Error('notification unavailable')
    notifications.push({ userId, type, title, body, link })
    return true
  },
}))
mock.module('@/lib/enrollment-completion', () => ({
  registerGraduationRequest: async () => null,
}))
mock.module('@/lib/semester-raise-hooks', () => ({
  matureSemesterRaisesAfterGrading: async () => {},
}))
mock.module('@/lib/supervisor-scope', () => ({
  isAssignedStudent: async () => true,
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
        finalScore: null,
        exam: { title: 'امتحان الفصل الأول', passScore: 50, programId: 'program-1' },
      }),
      updateMany: async () => ({ count: updateCount }),
    },
    enrollment: { findUnique: async () => null },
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
  updateCount = 1
  notifyFails = false
})

test('approving a semester appeal notifies the student once with the final score', async () => {
  const response = await decide({ action: 'APPROVE', finalScore: 62, response: 'أعدنا تصحيح السؤال الثاني.' })
  expect(response.status).toBe(200)
  expect(notifications).toHaveLength(1)
  expect(notifications[0].userId).toBe('student-1')
  expect(notifications[0].title).toBe('تمت مراجعة اعتراضك')
  expect(notifications[0].body).toContain('62%')
  expect(notifications[0].body).toContain('أعدنا تصحيح السؤال الثاني.')
})

test('rejecting a semester appeal notifies the student once with the standing score', async () => {
  const response = await decide({ action: 'REJECT', response: 'الدرجة صحيحة بعد المراجعة.' })
  expect(response.status).toBe(200)
  expect(notifications).toHaveLength(1)
  expect(notifications[0].userId).toBe('student-1')
  expect(notifications[0].body).toContain('48%')
  expect(notifications[0].body).toContain('الدرجة صحيحة بعد المراجعة.')
})

test('a decision already taken by another session sends no notification', async () => {
  updateCount = 0
  const response = await decide({ action: 'APPROVE', finalScore: 62 })
  expect(response.status).toBe(409)
  expect(notifications).toHaveLength(0)
})

test('notification failure does not overturn a resolved appeal', async () => {
  notifyFails = true
  const response = await decide({ action: 'REJECT' })
  expect(response.status).toBe(200)
})
