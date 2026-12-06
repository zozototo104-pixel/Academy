import { expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

let admin = true
const record = {
  id: 'admission-fixture', reference: 'QA-TRACK-ADMISSION', status: 'SUPERVISOR_ASSIGNED',
  fullName: 'QA Student', email: 'student@example.test', phone: '1234567', program: 'QA',
  programId: 'program', deferredStudyProgramId: null as string | null,
  programRef: { category: 'DIPLOMA', learningPlan: { deferredEnrollmentEnabled: true } },
  learningWaitingRegistration: { activatedAt: null as Date | null } as { activatedAt: Date | null } | null,
  payments: [], deliverables: [], files: [],
}
mock.module('@/lib/auth', () => ({ getCurrentUser: async () => admin ? { id: 'admin', role: 'ADMIN' } : null }))
mock.module('@/lib/db', () => ({ db: { admissionApplication: { findUnique: async () => record } } }))
mock.module('@/lib/rate-limit', () => ({ enforceApiRateLimit: () => null, clientIpFromHeaders: () => '127.0.0.1' }))
const { GET } = await import('../../src/app/api/admissions/route')
const track = async () => {
  const res = await GET(new NextRequest('http://localhost/api/admissions?ref=' + record.reference))
  expect(res.status).toBe(200)
  return await res.json()
}

test('private admission tracking distinguishes waiting from actual activation without exposing public details', async () => {
  expect((await track()).application).toMatchObject({ status: 'SUPERVISOR_ASSIGNED', cohortRegistration: 'RESERVED',
    nextAction: 'حُجز لك مقعد انتظار. تبدأ الدراسة ومدتها عند إطلاق الدفعة.' })
  admin = false
  const result = await track()
  expect(result.verified).toBe(false)
  expect(result.application.publicTracking).toBe(true)
  expect(result.application).not.toHaveProperty('cohortRegistration')
  expect(result.application.fullName).not.toBe(record.fullName)
  admin = true
  record.learningWaitingRegistration = { activatedAt: new Date() }
  expect((await track()).application).toMatchObject({ cohortRegistration: null,
    nextAction: 'تم تفعيل قيدك الدراسي. يمكنك متابعة البرنامج من بوابة الطالب.' })
  record.learningWaitingRegistration = null
  record.status = 'AWAITING_TUITION'
  expect((await track()).application.cohortRegistration).toBeNull()
  record.deferredStudyProgramId = 'previous-program'
  expect((await track()).application.cohortRegistration).toBeNull()
  record.deferredStudyProgramId = record.programId
  expect((await track()).application.cohortRegistration).toBe('DEFERRED')
  record.programRef.learningPlan.deferredEnrollmentEnabled = false
  const underReview = (await track()).application
  expect(underReview).toMatchObject({ cohortRegistration: 'PLAN_DISABLED', statusLabel: 'بانتظار مراجعة التسجيل المؤجل' })
  expect(underReview.nextAction).toContain('لم تبدأ الدراسة')
  admin = false
  expect((await track()).application).not.toHaveProperty('cohortRegistration')
  admin = true
  record.status = 'SUPERVISOR_ASSIGNED'
  expect((await track()).application).toMatchObject({ cohortRegistration: null,
    nextAction: 'تم تفعيل قيدك الدراسي. يمكنك متابعة البرنامج من بوابة الطالب.' })
})
