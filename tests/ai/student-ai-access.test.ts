/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from 'bun:test'

type EnrollmentRow = {
  id: string
  userId: string
  status: string
  program: { titleAr: string; category: string }
  grantPercent?: number | null
}

type CertificateRow = {
  id: string
  userId: string
  type: string
  enrollmentId?: string | null
  program: string
  legacy?: boolean
}

let enrollments: EnrollmentRow[] = []
let certificates: CertificateRow[] = []
let admissionLookups = 0
let admissionProgram: string | null = null

const db: any = {
  enrollment: {
    findMany: async ({ where }: any) => enrollments.filter((enrollment) => (
      enrollment.userId === where.userId
      && (!where.programId || where.programId === enrollment.id)
      // Production queries status both as { in: [...] } (academic rows)
      // and as the bare WAITING_HUMAN_COHORT string (waiting rows).
      && (typeof where.status === 'string'
        ? where.status === enrollment.status
        : where.status.in.includes(enrollment.status))
      && enrollment.program.category !== 'SERVICE'
    )).map((enrollment) => ({
      id: enrollment.id,
      programId: enrollment.id,
      status: enrollment.status,
      program: { titleAr: enrollment.program.titleAr },
    })),
  },
  certificate: {
    findMany: async ({ where }: any) => certificates.filter((certificate) => {
      if (certificate.userId !== where.userId) return false
      if (certificate.type !== where.type) return false
      return where.OR.some((clause: any) => (
        (clause.enrollmentId?.in && clause.enrollmentId.in.includes(certificate.enrollmentId))
        || (clause.program?.in && clause.program.in.includes(certificate.program))
      ))
    }).map((certificate) => ({ enrollmentId: certificate.enrollmentId || null, program: certificate.program })),
  },
  admissionApplication: {
    findFirst: async ({ where }: any) => {
      admissionLookups += 1
      if (!admissionProgram || where.AND?.[0].programId.notIn.includes(admissionProgram) || (where.programId && where.programId !== admissionProgram)) return null
      return { id: 'application', status: 'THESIS', supervisionMode: 'AI', supervisorAt: new Date(), payments: [{ purpose: 'APPLICATION_FEE', status: 'PAID' }] }
    },
  },
}

mock.module('@/lib/db', () => ({ db }))

const { getStudentAiSupervisorAccess } = await import('../../src/lib/student-ai-access')

beforeEach(() => {
  enrollments = []
  certificates = []
  admissionLookups = 0
  admissionProgram = null
})

describe('student AI supervisor access after graduation', () => {
  test('ACTIVE academic enrollment keeps supervisor open', async () => {
    enrollments = [{ id: 'enr-active', userId: 'student-1', status: 'ACTIVE', program: { titleAr: 'دبلوم القيادة', category: 'DIPLOMA' } }]
    const access = await getStudentAiSupervisorAccess('student-1')
    expect(access.allowed).toBe(true)
    expect(admissionLookups).toBe(0)
  })

  test('COMPLETED enrollment without issued certificate keeps supervisor open', async () => {
    enrollments = [{ id: 'enr-completed', userId: 'student-1', status: 'COMPLETED', program: { titleAr: 'دبلوم القيادة', category: 'DIPLOMA' } }]
    const access = await getStudentAiSupervisorAccess('student-1')
    expect(access.allowed).toBe(true)
    expect(admissionLookups).toBe(0)
  })

  test('COMPLETED enrollment with issued certificate locks supervisor', async () => {
    enrollments = [{ id: 'enr-completed', userId: 'student-1', status: 'COMPLETED', program: { titleAr: 'دبلوم القيادة', category: 'DIPLOMA' } }]
    certificates = [{ id: 'cert-1', userId: 'student-1', type: 'PROGRAM_COMPLETION', enrollmentId: 'enr-completed', program: 'دبلوم القيادة' }]
    const access = await getStudentAiSupervisorAccess('student-1')
    expect(access.allowed).toBe(false)
    expect(access.reason).toContain('بعد التخرج')
    expect(admissionLookups).toBe(1)
  })

  test('legacy graduate with completed enrollment and legacy certificate is locked', async () => {
    enrollments = [{ id: 'enr-legacy', userId: 'student-1', status: 'COMPLETED', program: { titleAr: 'دبلوم القيادة', category: 'DIPLOMA' } }]
    certificates = [{ id: 'cert-legacy', userId: 'student-1', type: 'PROGRAM_COMPLETION', enrollmentId: null, program: 'دبلوم القيادة', legacy: true }]
    const access = await getStudentAiSupervisorAccess('student-1')
    expect(access.allowed).toBe(false)
    expect(admissionLookups).toBe(1)
  })

  test('legacy graduate with another ACTIVE academic program stays open', async () => {
    enrollments = [
      { id: 'enr-legacy', userId: 'student-1', status: 'COMPLETED', program: { titleAr: 'دبلوم القيادة', category: 'DIPLOMA' } },
      { id: 'enr-active', userId: 'student-1', status: 'ACTIVE', program: { titleAr: 'ماجستير الإدارة', category: 'MASTER' } },
    ]
    certificates = [{ id: 'cert-legacy', userId: 'student-1', type: 'PROGRAM_COMPLETION', enrollmentId: null, program: 'دبلوم القيادة', legacy: true }]
    const access = await getStudentAiSupervisorAccess('student-1')
    expect(access.allowed).toBe(true)
    expect(admissionLookups).toBe(0)
  })

  test('an archived admission cannot restore access; a different eligible program still works', async () => {
    enrollments = [{ id: 'archived', userId: 'student-1', status: 'EXPIRED', program: { titleAr: 'أ', category: 'DIPLOMA' } }]
    admissionProgram = 'archived'
    expect((await getStudentAiSupervisorAccess('student-1')).allowed).toBe(false)
    admissionProgram = 'current'
    expect((await getStudentAiSupervisorAccess('student-1')).allowed).toBe(true)
    expect((await getStudentAiSupervisorAccess('student-1', 'archived')).allowed).toBe(false)
    expect((await getStudentAiSupervisorAccess('student-1', 'current')).allowed).toBe(true)
  })

  test('full grant ACTIVE student stays open', async () => {
    enrollments = [{ id: 'enr-grant', userId: 'student-1', status: 'ACTIVE', grantPercent: 100, program: { titleAr: 'دبلوم القيادة', category: 'DIPLOMA' } }]
    const access = await getStudentAiSupervisorAccess('student-1')
    expect(access.allowed).toBe(true)
    expect(admissionLookups).toBe(0)
  })
})
