/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from 'bun:test'

type ProgramRow = { id: string; price: number; category: string; semestersCount?: number | null }
type EnrollmentRow = { id: string; createdAt: Date; userId: string; programId: string; status: string }
type PaymentRow = {
  id: string
  purpose: string
  status: string
  amount: number
  amountCents?: number | null
  waiverType?: string | null
  waiverStatus?: string | null
  waivedAmount?: number | null
  waivedAmountCents?: number | null
  originalAmount?: number | null
  originalAmountCents?: number | null
  admissionId?: string | null
  enrollmentId?: string | null
  enrollmentUserId?: string | null
  enrollmentProgramId?: string | null
}
type AdmissionRow = { id: string; userId: string; programId: string; status: string; payments: PaymentRow[]; scholarshipFull?: boolean; createdAt?: Date }

let programs: ProgramRow[] = []
let enrollments: EnrollmentRow[] = []
let admissions: AdmissionRow[] = []
let enrollmentPayments: PaymentRow[] = []
let waitingOrigins: { admissionId: string }[] = []
let paidRefundClaimIds: string[] = []
let failRefundClaimRead = false

function selectedProgram(row: ProgramRow | null, select: any) {
  if (!row || !select) return row
  const out: any = {}
  for (const key of Object.keys(select)) if (select[key]) out[key] = (row as any)[key]
  return out
}

function matchesStatus(status: string, where: any) {
  if (!where?.status) return true
  if (Array.isArray(where.status.in)) return where.status.in.includes(status)
  return status === where.status
}

function isNonServiceEnrollment(row: EnrollmentRow, where: any) {
  const program = programs.find((item) => item.id === row.programId)
  const notCategory = where?.program?.is?.category?.not
  return !notCategory || program?.category !== notCategory
}

const db: any = {
  enrollment: {
    findFirst: async ({ where }: any) => enrollments.find(row => row.userId === where?.userId && (!where?.programId || row.programId === where.programId) && matchesStatus(row.status, where)) || null,
    findMany: async ({ where }: any) => enrollments.filter((row) =>
      row.userId === where?.userId
      && (!where?.programId || row.programId === where.programId)
      && (!where?.id || row.id === where.id)
      && matchesStatus(row.status, where)
      && isNonServiceEnrollment(row, where)
    ).map(row => ({ ...row, academicStartedAt: null, admissionId: null })),
  },
  program: {
    findUnique: async ({ where, select }: any) => selectedProgram(programs.find((row) => row.id === where?.id) || null, select),
  },
  learningWaitingRegistration: {
    findMany: async () => waitingOrigins,
  },
  admissionApplication: {
    findFirst: async ({ where }: any) => {
      const row = admissions.find((item) => item.userId === where?.userId && (!where?.programId || item.programId === where.programId))
      if (!row) return null
      return {
        ...row,
        reference: row.id,
        program: 'برنامج أكاديمي',
        supervisionMode: 'AI',
        supervisorAt: new Date(),
        programRef: programs.find((program) => program.id === row.programId) || null,
      }
    },
    findMany: async ({ where, take }: any) => admissions
      .filter(row => row.userId === where?.userId && row.programId === where?.programId && (!where.id || row.id === where.id))
      .slice(0, take ?? admissions.length)
      .map(row => ({
        ...row,
        createdAt: row.createdAt ?? new Date('2026-01-01'),
        reference: row.id,
        program: 'برنامج أكاديمي',
        programRef: programs.find(program => program.id === row.programId) || null,
      })),
  },
  payment: {
    findMany: async ({ where, take }: any) => {
      const purposeIn = Array.isArray(where?.purpose?.in) ? where.purpose.in : null
      const rows = enrollmentPayments
        .filter(row => where?.enrollmentId
          ? (row.enrollmentId || enrollments.find(e => e.userId === row.enrollmentUserId && e.programId === row.enrollmentProgramId)?.id) === where.enrollmentId
          : row.enrollmentUserId === where?.enrollment?.is?.userId && row.enrollmentProgramId === where?.enrollment?.is?.programId)
        .filter((row) => !purposeIn || purposeIn.includes(row.purpose))
      return typeof take === 'number' ? rows.slice(0, take) : rows
    },
  },
  tuitionInstallmentAppeal: {
    findFirst: async () => null,
  },
  learningCohortRefundPaymentClaim: {
    findMany: async ({ where }: any) => {
      if (failRefundClaimRead) throw new Error('SIMULATED_REFUND_CLAIM_TABLE_UNAVAILABLE')
      const ids: string[] = Array.isArray(where?.paymentId?.in) ? where.paymentId.in : []
      return paidRefundClaimIds.filter((id) => ids.includes(id)).map((paymentId) => ({ paymentId }))
    },
  },
}

mock.module('@/lib/db', () => ({ db }))

const { getStudentAiSupervisorAccess } = await import('../src/lib/student-ai-access')
const { enforceSemesterTuitionGate, computeTuitionCoverage } = await import('../src/lib/tuition-installments')

function resetRows() {
  programs = [
    { id: 'program-a', price: 100, category: 'DIPLOMA', semestersCount: 2 },
    { id: 'service-a', price: 100, category: 'SERVICE', semestersCount: 2 },
  ]
  enrollments = []
  admissions = []
  enrollmentPayments = []
  waitingOrigins = []
  paidRefundClaimIds = []
  failRefundClaimRead = false
}

function enroll(programId = 'program-a', status = 'ACTIVE', userId = 'student-1') {
  enrollments = [{ id: 'enr-1', createdAt: new Date('2026-02-01'), userId, programId, status }]
}

function admit(payments: PaymentRow[], programId = 'program-a', userId = 'student-1', scholarshipFull = false) {
  admissions = [{ id: 'adm-1', userId, programId, status: 'AWAITING_TUITION', payments, scholarshipFull }]
}

function tuitionPayment(partial: Partial<PaymentRow>): PaymentRow {
  return {
    id: partial.id || `pay-${Math.random()}`,
    purpose: partial.purpose || 'TUITION',
    status: partial.status || 'UNPAID',
    amount: partial.amount ?? 0,
    amountCents: partial.amountCents,
    waiverType: partial.waiverType ?? null,
    waiverStatus: partial.waiverStatus ?? null,
    waivedAmount: partial.waivedAmount ?? null,
    waivedAmountCents: partial.waivedAmountCents ?? null,
    originalAmount: partial.originalAmount ?? null,
    originalAmountCents: partial.originalAmountCents ?? null,
    admissionId: partial.admissionId ?? null,
    enrollmentId: partial.enrollmentId ?? null,
    enrollmentUserId: partial.enrollmentUserId ?? null,
    enrollmentProgramId: partial.enrollmentProgramId ?? null,
  }
}

async function semesterGate(semester: number) {
  return enforceSemesterTuitionGate('student-1', 'program-a', semester)
}

beforeEach(resetRows)

describe('student supervisor access by enrollment', () => {
  test('ACTIVE academic enrollment opens supervisor even with no payment, but exams stay locked', async () => {
    enroll('program-a', 'ACTIVE')
    admit([tuitionPayment({ status: 'UNPAID', amount: 100, originalAmount: 100 })])

    const access = await getStudentAiSupervisorAccess('student-1')
    const gate = await semesterGate(1)

    expect(access.allowed).toBe(true)
    expect(gate.ok).toBe(false)
    expect((gate as any).code).toBe('TUITION_HALF_REQUIRED')
  })

  test('SERVICE enrollment does not open supervisor through enrollment rule', async () => {
    enroll('service-a', 'ACTIVE')

    const access = await getStudentAiSupervisorAccess('student-1')

    expect(access.allowed).toBe(false)
  })
})

describe('tuition coverage exam gates', () => {
  test('ACTIVE enrollment without admission or enrollment tuition invoices opens both exams', async () => {
    enroll()

    expect((await semesterGate(1)).ok).toBe(true)
    expect((await semesterGate(2)).ok).toBe(true)
  })

  test('admission scholarshipFull without tuition invoices opens both exams', async () => {
    enroll()
    admit([], 'program-a', 'student-1', true)

    const coverage = await computeTuitionCoverage('student-1', 'program-a')
    expect(coverage.due).toBe(100)
    expect(coverage.covered).toBe(100)
    expect(coverage.ratio).toBe(1)
    expect((await semesterGate(1)).ok).toBe(true)
    expect((await semesterGate(2)).ok).toBe(true)
  })

  test('approved full scholarship gives 100% coverage and opens supervisor plus both exams', async () => {
    enroll()
    admit([tuitionPayment({ status: 'WAIVED', amount: 0, originalAmount: 100, waivedAmount: 100, waiverType: 'FULL_SCHOLARSHIP', waiverStatus: 'APPROVED' })])

    expect((await getStudentAiSupervisorAccess('student-1')).allowed).toBe(true)
    expect((await semesterGate(1)).ok).toBe(true)
    expect((await semesterGate(2)).ok).toBe(true)
  })

  test('approved 50% partial scholarship opens first semester and locks second', async () => {
    enroll()
    admit([tuitionPayment({ status: 'UNPAID', amount: 50, originalAmount: 100, waivedAmount: 50, waiverType: 'PARTIAL_TUITION', waiverStatus: 'APPROVED' })])

    expect((await semesterGate(1)).ok).toBe(true)
    const second = await semesterGate(2)
    expect(second.ok).toBe(false)
    expect((second as any).code).toBe('TUITION_FULL_REQUIRED')
  })

  test('approved 50% scholarship plus paid remainder opens both exams', async () => {
    enroll()
    admit([tuitionPayment({ status: 'PAID', amount: 50, originalAmount: 100, waivedAmount: 50, waiverType: 'PARTIAL_TUITION', waiverStatus: 'APPROVED' })])

    expect((await semesterGate(1)).ok).toBe(true)
    expect((await semesterGate(2)).ok).toBe(true)
  })

  test('approved 30% scholarship keeps exams locked but supervisor remains open', async () => {
    enroll()
    admit([tuitionPayment({ status: 'UNPAID', amount: 70, originalAmount: 100, waivedAmount: 30, waiverType: 'PARTIAL_TUITION', waiverStatus: 'APPROVED' })])

    const access = await getStudentAiSupervisorAccess('student-1')
    const first = await semesterGate(1)

    expect(access.allowed).toBe(true)
    expect(first.ok).toBe(false)
    expect((await computeTuitionCoverage('student-1', 'program-a')).ratio).toBe(0.3)
  })

  test('approved 30% scholarship plus paid 20% installment opens first semester', async () => {
    enroll()
    admit([
      tuitionPayment({ id: 'tuition-1', status: 'UNPAID', amount: 70, originalAmount: 100, waivedAmount: 30, waiverType: 'PARTIAL_TUITION', waiverStatus: 'APPROVED' }),
      tuitionPayment({ id: 'installment-1', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 20 }),
    ])

    const gate = await semesterGate(1)

    expect(gate.ok).toBe(true)
    expect((await computeTuitionCoverage('student-1', 'program-a')).covered).toBe(50)
  })

  test('REQUESTED scholarship does not count toward coverage', async () => {
    enroll()
    admit([tuitionPayment({ status: 'UNPAID', amount: 50, originalAmount: 100, waivedAmount: 50, waiverType: 'PARTIAL_TUITION', waiverStatus: 'REQUESTED' })])

    const gate = await semesterGate(1)

    expect(gate.ok).toBe(false)
    expect((await computeTuitionCoverage('student-1', 'program-a')).covered).toBe(0)
  })

  test('paid application fee alone does not open any exam', async () => {
    enroll()
    admit([tuitionPayment({ id: 'app-fee-1', purpose: 'APPLICATION_FEE', status: 'PAID', amount: 30 })])

    expect((await semesterGate(1)).ok).toBe(false)
    expect((await semesterGate(2)).ok).toBe(false)
    expect((await computeTuitionCoverage('student-1', 'program-a')).covered).toBe(0)
  })

  test('PAID cohort refund excludes refunded tuition receipt from semester exam gates without lowering due, and fresh payment restores access', async () => {
    enroll()
    admit([tuitionPayment({ id: 'tuition-refunded', status: 'PAID', amount: 100 })])
    paidRefundClaimIds = ['tuition-refunded']

    const covAfterRefund = await computeTuitionCoverage('student-1', 'program-a')
    expect(covAfterRefund).toEqual({ due: 100, covered: 0, ratio: 0 })
    const gate1Blocked = await semesterGate(1)
    expect(gate1Blocked.ok).toBe(false)
    expect(gate1Blocked.code).toBe('TUITION_HALF_REQUIRED')
    const gate2Blocked = await semesterGate(2)
    expect(gate2Blocked.ok).toBe(false)
    expect(gate2Blocked.code).toBe('TUITION_FULL_REQUIRED')

    // Adding a fresh 50% installment opens semester 1 while keeping semester 2 locked.
    admit([
      tuitionPayment({ id: 'tuition-refunded', status: 'PAID', amount: 100 }),
      tuitionPayment({ id: 'tuition-fresh-1', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 50 }),
    ])
    expect((await computeTuitionCoverage('student-1', 'program-a'))).toEqual({ due: 100, covered: 50, ratio: 0.5 })
    expect((await semesterGate(1)).ok).toBe(true)
    expect((await semesterGate(2)).ok).toBe(false)

    // Completing the remaining 50% opens semester 2 as well.
    admit([
      tuitionPayment({ id: 'tuition-refunded', status: 'PAID', amount: 100 }),
      tuitionPayment({ id: 'tuition-fresh-1', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 50 }),
      tuitionPayment({ id: 'tuition-fresh-2', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 50 }),
    ])
    expect((await semesterGate(2)).ok).toBe(true)
  })

  test('partial waiver remains counted when only a separate cash installment was refunded, and full scholarship stays unaffected', async () => {
    enroll()
    admit([
      tuitionPayment({ id: 'tuition-waiver', status: 'UNPAID', amount: 70, originalAmount: 100, waivedAmount: 30, waiverType: 'PARTIAL_TUITION', waiverStatus: 'APPROVED' }),
      tuitionPayment({ id: 'inst-refunded', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 20 }),
    ])
    paidRefundClaimIds = ['inst-refunded']

    expect(await computeTuitionCoverage('student-1', 'program-a')).toEqual({ due: 100, covered: 30, ratio: 0.3 })
    expect((await semesterGate(1)).ok).toBe(false)

    admissions = [{ id: 'adm-full', userId: 'student-1', programId: 'program-a', status: 'APPROVED', payments: [], scholarshipFull: true }]
    expect(await computeTuitionCoverage('student-1', 'program-a')).toEqual({ due: 100, covered: 100, ratio: 1 })
    expect((await semesterGate(2)).ok).toBe(true)
  })

  test('single-row partial waiver plus cash paid then refunded drops coverage to zero on PAID payout per Section 13 policy', async () => {
    enroll()
    // $100 tuition, $30 APPROVED partial waiver, $70 cash paid on the SAME Payment row, then $70 cash refunded (PAID).
    const mixedRow = tuitionPayment({
      id: 'tuition-mixed-1',
      status: 'PAID',
      amount: 70,
      amountCents: 7000,
      originalAmount: 100,
      originalAmountCents: 10000,
      waivedAmount: 30,
      waivedAmountCents: 3000,
      waiverType: 'PARTIAL_TUITION',
      waiverStatus: 'APPROVED',
    })
    admit([mixedRow])
    // Before PAID disbursement (no PAID claim), the mixed row covers 100/100.
    paidRefundClaimIds = []
    expect(await computeTuitionCoverage('student-1', 'program-a')).toEqual({ due: 100, covered: 100, ratio: 1 })
    expect((await semesterGate(2)).ok).toBe(true)

    // Once PAID refund is disbursed, both the refunded $70 cash AND the $30 partial waiver on that receipt drop -> 0/100.
    paidRefundClaimIds = ['tuition-mixed-1']
    expect(await computeTuitionCoverage('student-1', 'program-a')).toEqual({ due: 100, covered: 0, ratio: 0 })
    expect((await semesterGate(1)).ok).toBe(false)
    expect((await semesterGate(2)).ok).toBe(false)

    // Fresh $20 -> 20% (S1 still locked).
    admit([
      mixedRow,
      tuitionPayment({ id: 'fresh-inst-20', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 20 }),
    ])
    expect(await computeTuitionCoverage('student-1', 'program-a')).toEqual({ due: 100, covered: 20, ratio: 0.2 })
    expect((await semesterGate(1)).ok).toBe(false)
    expect((await semesterGate(2)).ok).toBe(false)

    // Fresh $50 total ($20 + $30) -> 50% (S1 opens, S2 locked).
    admit([
      mixedRow,
      tuitionPayment({ id: 'fresh-inst-20', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 20 }),
      tuitionPayment({ id: 'fresh-inst-30', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 30 }),
    ])
    expect(await computeTuitionCoverage('student-1', 'program-a')).toEqual({ due: 100, covered: 50, ratio: 0.5 })
    expect((await semesterGate(1)).ok).toBe(true)
    expect((await semesterGate(2)).ok).toBe(false)

    // Fresh $100 total ($20 + $30 + $50) -> 100% (S2 opens).
    admit([
      mixedRow,
      tuitionPayment({ id: 'fresh-inst-20', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 20 }),
      tuitionPayment({ id: 'fresh-inst-30', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 30 }),
      tuitionPayment({ id: 'fresh-inst-50', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 50 }),
    ])
    expect(await computeTuitionCoverage('student-1', 'program-a')).toEqual({ due: 100, covered: 100, ratio: 1 })
    expect((await semesterGate(2)).ok).toBe(true)
  })

  test('linked original admission wins over a newer full scholarship and duplicate invoices count once', async () => {
    enroll()
    const original = tuitionPayment({ id: 'original', status: 'PAID', amount: 20, originalAmount: 100, admissionId: 'adm-1', enrollmentId: 'enr-1' })
    admit([original])
    admissions.unshift({ id: 'later', userId: 'student-1', programId: 'program-a', status: 'AWAITING_TUITION', payments: [], scholarshipFull: true, createdAt: new Date('2026-03-01') })
    enrollmentPayments = [original]
    expect(await computeTuitionCoverage('student-1', 'program-a')).toEqual({ due: 100, covered: 20, ratio: 0.2 })
    expect((await semesterGate(1)).ok).toBe(false)
    expect((await semesterGate(2)).ok).toBe(false)
  })

  test('ambiguous or conflicting financial origins fail closed', async () => {
    enroll()
    admit([])
    admissions.push({ id: 'later', userId: 'student-1', programId: 'program-a', status: 'AWAITING_TUITION', payments: [], scholarshipFull: true })
    expect(await semesterGate(1)).toMatchObject({ ok: false, code: 'TUITION_ORIGIN_UNVERIFIED' })
    await expect(computeTuitionCoverage('student-1', 'program-a')).rejects.toThrow('COHORT_FINANCE_ORIGIN_UNVERIFIED')
    waitingOrigins = [{ admissionId: 'adm-1' }]
    expect((await semesterGate(1)).ok).toBe(false)
    enrollmentPayments = [tuitionPayment({ status: 'PAID', amount: 100, admissionId: 'later', enrollmentId: 'enr-1' })]
    expect(await semesterGate(2)).toMatchObject({ ok: false, code: 'TUITION_ORIGIN_UNVERIFIED' })
  })

  test('a sole application created after enrollment cannot grant a new scholarship to the old enrollment', async () => {
    enroll()
    admit([], 'program-a', 'student-1', true)
    admissions[0].createdAt = new Date('2026-03-01')
    expect(await semesterGate(1)).toMatchObject({ ok: false, code: 'TUITION_ORIGIN_UNVERIFIED' })
  })

  test('refund claim read errors fail closed and never grant fake financial eligibility', async () => {
    enroll()
    admit([tuitionPayment({ id: 'tuition-1', status: 'PAID', amount: 100 })])
    failRefundClaimRead = true

    await expect(computeTuitionCoverage('student-1', 'program-a')).rejects.toThrow('SIMULATED_REFUND_CLAIM_TABLE_UNAVAILABLE')
    await expect(semesterGate(1)).rejects.toThrow('SIMULATED_REFUND_CLAIM_TABLE_UNAVAILABLE')
  })
})
