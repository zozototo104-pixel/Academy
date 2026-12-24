import { describe, expect, mock, test } from 'bun:test'
import { approvedTeachingMode, approvedTeachingModeLabel } from '@/lib/learning-plan-policy'

describe('student approved study mode projection', () => {
  test('projects only APPROVED program plans and hides draft, submitted, or legacy programs', () => {
    expect(approvedTeachingMode(null)).toBeNull()
    expect(approvedTeachingMode(undefined)).toBeNull()
    expect(approvedTeachingMode({ status: 'DRAFT', teachingMode: 'HUMAN_LED' })).toBeNull()
    expect(approvedTeachingMode({ status: 'SUBMITTED', teachingMode: 'HYBRID' })).toBeNull()
    expect(approvedTeachingMode({ status: 'APPROVED', teachingMode: 'SELF_STUDY' })).toBe('SELF_STUDY')
    expect(approvedTeachingMode({ status: 'APPROVED', teachingMode: 'HUMAN_LED' })).toBe('HUMAN_LED')
    expect(approvedTeachingMode({ status: 'APPROVED', teachingMode: 'HYBRID' })).toBe('HYBRID')
    expect(approvedTeachingMode({ status: 'APPROVED', teachingMode: 'UNKNOWN' })).toBeNull()
  })

  test('maps approved teaching modes to clear Arabic student labels', () => {
    expect(approvedTeachingModeLabel('SELF_STUDY')).toBe('التعليم الذاتي')
    expect(approvedTeachingModeLabel('HUMAN_LED')).toBe('التعليم بمحاضر بشري')
    expect(approvedTeachingModeLabel('HYBRID')).toBe('التعليم المدمج')
    expect(approvedTeachingModeLabel(null)).toBeNull()
    expect(approvedTeachingModeLabel('OTHER')).toBeNull()
  })

  test('/api/my/enrollments exposes approvedTeachingMode only for APPROVED plans and preserves legacy programs', async () => {
    const rows = [
      {
        id: 'enr-legacy',
        programId: 'prog-legacy',
        status: 'ACTIVE',
        finalScore: null,
        certificateNo: null,
        program: { id: 'prog-legacy', titleAr: 'برنامج تقليدي', slug: 'legacy', learningPlan: null },
      },
      {
        id: 'enr-draft',
        programId: 'prog-draft',
        status: 'ACTIVE',
        finalScore: null,
        certificateNo: null,
        program: { id: 'prog-draft', titleAr: 'برنامج بمسودة', slug: 'draft', learningPlan: { status: 'DRAFT', teachingMode: 'HUMAN_LED' } },
      },
      {
        id: 'enr-hybrid',
        programId: 'prog-hybrid',
        status: 'ACTIVE',
        finalScore: null,
        certificateNo: null,
        program: { id: 'prog-hybrid', titleAr: 'برنامج مدمج', slug: 'hybrid', learningPlan: { status: 'APPROVED', teachingMode: 'HYBRID' } },
      },
      {
        id: 'enr-waiting',
        programId: 'prog-waiting',
        status: 'WAITING_HUMAN_COHORT',
        studyMode: 'HUMAN_LECTURER',
        academicStartedAt: null,
        finalScore: null,
        certificateNo: null,
        program: { id: 'prog-waiting', titleAr: 'برنامج بانتظار دفعة', slug: 'waiting', learningPlan: { status: 'APPROVED', teachingMode: 'HUMAN_LED' } },
      },
    ]
    mock.module('@/lib/auth', () => ({
      requireUser: async () => ({ id: 'student-1', role: 'STUDENT' }),
    }))
    mock.module('@/lib/db', () => ({
      db: {
        enrollment: {
          findMany: async () => rows,
        },
      },
    }))
    const route = await import('../../src/app/api/my/enrollments/route')
    const res = await route.GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.enrollments).toEqual([
      {
        id: 'enr-legacy',
        programId: 'prog-legacy',
        status: 'ACTIVE',
        finalScore: null,
        certificateNo: null,
        approvedTeachingMode: null,
        program: { id: 'prog-legacy', titleAr: 'برنامج تقليدي', slug: 'legacy' },
      },
      {
        id: 'enr-draft',
        programId: 'prog-draft',
        status: 'ACTIVE',
        finalScore: null,
        certificateNo: null,
        approvedTeachingMode: null,
        program: { id: 'prog-draft', titleAr: 'برنامج بمسودة', slug: 'draft' },
      },
      {
        id: 'enr-hybrid',
        programId: 'prog-hybrid',
        status: 'ACTIVE',
        finalScore: null,
        certificateNo: null,
        approvedTeachingMode: 'HYBRID',
        program: { id: 'prog-hybrid', titleAr: 'برنامج مدمج', slug: 'hybrid' },
      },
      // Waiting-only fields appear here alone; the ACTIVE rows above carry
      // neither waitingForHumanCohort:false nor statusLabelAr:null (toEqual).
      {
        id: 'enr-waiting',
        programId: 'prog-waiting',
        status: 'WAITING_HUMAN_COHORT',
        waitingForHumanCohort: true,
        statusLabelAr: 'بانتظار دفعة المحاضر البشري — لم تبدأ الدراسة بعد',
        studyMode: 'HUMAN_LECTURER',
        academicStartedAt: null,
        finalScore: null,
        certificateNo: null,
        approvedTeachingMode: 'HUMAN_LED',
        program: { id: 'prog-waiting', titleAr: 'برنامج بانتظار دفعة', slug: 'waiting' },
      },
    ])
  })
})
