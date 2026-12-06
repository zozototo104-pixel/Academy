import { describe, test, expect, mock } from 'bun:test'

// Independence of the three notification parties (Haris's merge criterion):
// a failing send to one party must never block the others. The senders are
// mocked to throw on demand — the property under test is the caller's
// isolation, whatever the senders' own internal safety nets are.

const sent: string[] = []
let failStudentNotify = false

mock.module('@/lib/notify', () => ({
  notify: async (userId: string) => {
    if (failStudentNotify && userId === 'student-1') throw new Error('STUDENT_NOTIFY_DOWN')
    sent.push(`notify:${userId}`)
  },
  notifyAdmins: async () => { sent.push('admins') },
}))
let activeSupervisor = true
const lookups: string[] = []
mock.module('@/lib/db', () => ({ db: { admissionApplication: {
  findFirst: async ({ where, orderBy }: { where: { userId: string; programId: string }; orderBy: unknown }) => {
    expect(Object.keys(where).sort()).toEqual(['programId', 'userId'])
    expect(orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }])
    lookups.push(where.programId)
    if (where.programId === 'program-without-current-supervisor') return { supervisor: null }
    return { supervisor: { id: 'sup-1', role: 'SUPERVISOR', status: activeSupervisor ? 'ACTIVE' : 'DISABLED' } }
  },
} } }))

const { notifyAttemptNeedsReview, notifyAttemptGraded } = await import('../../src/lib/exam-attempt-notifications')

describe('attempt notification independence', () => {
  test('a failing student notification does not block admins or the supervisor', async () => {
    sent.length = 0
    failStudentNotify = true
    await notifyAttemptNeedsReview({
      studentId: 'student-1', programId: 'own-program',
      studentName: 'طالب تجريبي',
      examTitle: 'اختبار الوحدة',
      preliminary: { gradedPoints: 5, gradedMaxPoints: 10, pendingCount: 1 },
    })
    expect(sent).not.toContain('notify:student-1')
    expect(sent).toContain('admins')
    expect(sent).toContain('notify:sup-1')
  })

  test('all three parties are notified when nothing fails', async () => {
    sent.length = 0
    failStudentNotify = false
    await notifyAttemptNeedsReview({ studentId: 'student-1', programId: 'own-program', examTitle: 'اختبار الوحدة' })
    expect(sent).toContain('notify:student-1')
    expect(sent).toContain('admins')
    expect(sent).toContain('notify:sup-1')
  })

  test('the graded notification reaches admins and the supervisor independently', async () => {
    sent.length = 0
    failStudentNotify = false
    await notifyAttemptGraded({ studentId: 'student-1', programId: 'own-program', examTitle: 'اختبار الوحدة', score: 88 })
    expect(sent).toContain('admins')
    expect(sent).toContain('notify:sup-1')
  })
})

test('supervisor notices require the current active assignment in the specific program', async () => {
  sent.length = 0
  lookups.length = 0
  await notifyAttemptGraded({ studentId: 'student-1', programId: 'program-without-current-supervisor', examTitle: 'Fixture', score: 88 })
  expect(lookups).toEqual(['program-without-current-supervisor'])
  expect(sent).toEqual(['admins'])
  activeSupervisor = false
  try {
    sent.length = 0
    await notifyAttemptGraded({ studentId: 'student-1', programId: 'own-program', examTitle: 'Fixture', score: 88 })
    expect(sent).toEqual(['admins'])
  } finally { activeSupervisor = true }
  sent.length = 0
  lookups.length = 0
  await notifyAttemptNeedsReview({ studentId: 'student-1', programId: null, examTitle: 'Fixture recovery' })
  expect(lookups).toEqual([])
  expect(sent).toEqual(['notify:student-1', 'admins'])
})
