import { beforeEach, expect, mock, test } from 'bun:test'
const origin = { id: 'fee-origin', purpose: 'TUITION', status: 'UNPAID', amount: 320, amountCents: 32000, admissionId: 'admission', enrollmentId: null }
const fee = { id: 'seat', purpose: 'APPLICATION_FEE', status: 'PAID', amount: 30, amountCents: 3000, admissionId: 'admission', enrollmentId: null }
const partial = { id: 'partial', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 80, amountCents: 8000, admissionId: null, enrollmentId: 'enrollment', receiptNo: 'existing-receipt', paidAt: new Date('2026-12-02'), currency:'USD' }
const appBase = { id: 'admission', userId: 'student', programId: 'program', status: 'AWAITING_TUITION', reference: 'REF', program: 'QA', scholarshipFull: false, programRef: { price: 320 }, createdAt: new Date('2026-11-01') }
const enrollmentBase = { id: 'enrollment', admissionId: 'admission', userId: 'student', programId: 'program', status: 'ACTIVE', createdAt: new Date('2026-12-01'), academicStartedAt: null }
let app: any, enrollment: any, directRows: any[], admissionRows: any[], approvedInitial: number | null, refunded: string[], batchReads: number, singleReads: number, recoveryLogs: any[], releasedWaiting: any
const db: any = {
  admissionApplication: {
    findFirst: async ({where}: any) => where.id===app.id && where.userId===app.userId && where.programId===app.programId ? { ...app, payments:admissionRows, enrollment: enrollment.admissionId ? {...enrollment,payments:directRows} : null } : null,
    findUnique: async ({ where }: any) => { singleReads++; return where.id === app.id ? { ...app, payments: admissionRows, enrollment: enrollment.admissionId ? { ...enrollment, payments: directRows } : null } : null },
    findMany: async ({ where }: any) => { batchReads++; if (where.id?.in) return where.id.in.includes(app.id) && where.programId === app.programId ? [{ ...app, payments: admissionRows, enrollment: enrollment.admissionId ? { ...enrollment, payments: directRows } : null }] : []; return where.id === app.id && where.userId === app.userId && where.programId === app.programId ? [{ ...app, payments: admissionRows }] : [] },
  },
  enrollment: {
    findUnique: async () => ({ ...enrollment, admission: enrollment.admissionId ? { id: enrollment.admissionId, userId: enrollment.userId, programId: enrollment.programId } : null }),
    findMany: async () => [enrollment],
  },
  payment: { findMany: async ({ where }: any) => where.enrollmentId ? directRows : [...admissionRows, ...directRows].filter(p => p.purpose === 'TUITION_INSTALLMENT').map(p => ({ admissionId: p.admissionId, enrollment: p.enrollmentId ? { admissionId: enrollment.admissionId } : null })) },
  tuitionInstallmentAppeal: { findFirst: async () => approvedInitial === null ? null : { status: 'APPROVED', approvedInitialAmount: approvedInitial }, findMany: async () => approvedInitial === null ? [] : [{ admissionId: app.id, status: 'APPROVED', approvedInitialAmount: approvedInitial }] },
  learningCohortRefundPaymentClaim: { findMany: async () => refunded.map(paymentId => ({ paymentId })) },
  learningCohortRefundRequest: { findMany: async () => [] },
  auditLog: { findFirst: async () => null, findMany: async ({where}:any) => where.action==='LEARNING_HUMAN_WAITING_RECOVERED' ? recoveryLogs : [] },
  learningWaitingRegistration: { findMany: async () => [], findFirst: async () => null, findUnique: async () => releasedWaiting },
  program: { findUnique: async () => ({ price: 320 }) },
}
mock.module('@/lib/db', () => ({ db }))
const { readTuitionCollectionBalance, tuitionCollectionRefusal, tuitionReferenceAdmissionIds } = await import('@/lib/tuition-collection')
const { getAdmissionTuitionPlan, getStudentTuitionPlan } = await import('@/lib/tuition-installments')
beforeEach(() => { app = { ...appBase }; enrollment = { ...enrollmentBase }; admissionRows = [{ ...origin }, { ...fee }]; directRows = [{ ...partial }]; approvedInitial = null; refunded = []; batchReads = singleReads = 0; recoveryLogs=[]; releasedWaiting=null })
test('linked-only installment contributes once to admission, collection and student plans and blocks original', async () => {
  expect(await readTuitionCollectionBalance(app.id)).toEqual({ total: 320, paid: 80, remaining: 240 })
  expect(await getAdmissionTuitionPlan(app.id)).toMatchObject({ paidTuition: 80, remainingTuition: 240, tuitionReferenceOnly: true })
  expect(await getStudentTuitionPlan(app.userId, app.programId)).toMatchObject({ paidTuition: 80, remainingTuition: 240 })
  expect(await tuitionCollectionRefusal(origin)).toMatchObject({ code: 'TUITION_REFERENCE_ONLY' })
  expect(await tuitionReferenceAdmissionIds()).toEqual([app.id])
  expect(await tuitionCollectionRefusal({ ...partial, id: 'new-oversized', status: 'UNPAID', amount: 250, amountCents: 25000 })).toMatchObject({ code: 'TUITION_INSTALLMENT_BALANCE_CHANGED' })
})
test('same payment returned through both paths is counted exactly once', async () => {
  const both = { ...partial, admissionId: app.id }
  directRows = [both]; admissionRows.push(both)
  expect(await readTuitionCollectionBalance(app.id)).toEqual({ total: 320, paid: 80, remaining: 240 })
  expect(await getAdmissionTuitionPlan(app.id)).toMatchObject({ paidTuition: 80, remainingTuition: 240 })
  expect(await getStudentTuitionPlan(app.userId, app.programId)).toMatchObject({ paidTuition: 80, remainingTuition: 240 })
})
test('different linked request or mismatched owner/program is refused, not guessed', async () => {
  expect(await tuitionCollectionRefusal({ ...partial, admissionId: 'other', status: 'UNPAID' })).toMatchObject({ code: 'TUITION_ORIGIN_CONFLICT' })
  enrollment.userId = 'other-user'
  expect(await tuitionCollectionRefusal({ ...partial, status: 'UNPAID', userId: app.userId })).toMatchObject({ code: 'TUITION_ORIGIN_CONFLICT' })
  await expect(readTuitionCollectionBalance(app.id)).rejects.toThrow()
  enrollment = { ...enrollmentBase }
  directRows = [{ ...partial, admissionId: 'other' }]
  expect(await tuitionCollectionRefusal(origin)).toMatchObject({ code: 'TUITION_ORIGIN_CONFLICT' })
  await expect(getAdmissionTuitionPlan(app.id)).rejects.toThrow()
})
test('legacy enrollment with no FK is not guessed or added to the admission ledger', async () => {
  enrollment.admissionId = null
  expect(await readTuitionCollectionBalance(app.id)).toEqual({ total: 320, paid: 0, remaining: 320 })
  expect(await tuitionCollectionRefusal({ ...partial, status: 'UNPAID' })).toBeNull()
  expect(await tuitionCollectionRefusal(origin)).toBeNull()
})

const { eligibleWaitingAdmissions } = await import('@/lib/learning-waiting-registration')
const waitReservation = [{ admissionId: appBase.id, userId: appBase.userId, programId: appBase.programId }]
function readyForWaiting() {
  app.studyModeChoice = 'HUMAN_LECTURER'
  enrollment.status = 'WAITING_HUMAN_COHORT'
  approvedInitial = 80
}
test('waiting eligibility counts linked-only installment in one scoped admission read', async () => {
  readyForWaiting()
  expect((await eligibleWaitingAdmissions(db, app.programId, waitReservation)).has(app.id)).toBe(true)
  expect(batchReads).toBe(1); expect(singleReads).toBe(0)
})
test('waiting eligibility de-duplicates both paths and rejects insufficient or refunded coverage', async () => {
  readyForWaiting()
  approvedInitial = 160
  const both = { ...partial, admissionId: app.id }; admissionRows.push(both); directRows = [both]
  expect((await eligibleWaitingAdmissions(db, app.programId, waitReservation)).has(app.id)).toBe(false)
  approvedInitial = 80; refunded = [both.id]
  expect((await eligibleWaitingAdmissions(db, app.programId, waitReservation)).has(app.id)).toBe(false)
})
test('waiting eligibility refuses conflicting FK and does not guess legacy enrollment-only money', async () => {
  readyForWaiting()
  directRows = [{ ...partial, admissionId: 'other' }]
  expect((await eligibleWaitingAdmissions(db, app.programId, waitReservation)).has(app.id)).toBe(false)
  directRows = [{ ...partial }]; enrollment.admissionId = null
  expect((await eligibleWaitingAdmissions(db, app.programId, waitReservation)).has(app.id)).toBe(false)
})

const { readAdmissionFinance } = await import('@/lib/learning-cohort-finance-rules')
function exactReleasedWaiting() {
  enrollment.status = 'WAITING_HUMAN_COHORT'
  enrollment.studyMode = 'HUMAN_LECTURER'
  recoveryLogs = [{ entityId: app.id, details: JSON.stringify({
    enrollmentId:enrollment.id,enrollmentCreatedAt:enrollment.createdAt.toISOString(),userId:app.userId,programId:app.programId,admissionId:app.id,
    previousEnrollmentStatus:'ACTIVE',admissionEnrollmentLink:'Enrollment.admissionId',linkIdentity:{admissionId:app.id,enrollmentId:enrollment.id,userId:app.userId,programId:app.programId},waitingRegistrationCreated:true,
  }) }]
  releasedWaiting={admissionId:app.id,userId:app.userId,programId:app.programId,activatedAt:null,releasedAt:new Date('2026-12-03')}
}
test('refund finance reads the linked-only receipt and admits released prelaunch origin only with explicit refund scope', async () => {
  exactReleasedWaiting()
  const scope={admissionId:app.id,userId:app.userId,programId:app.programId}
  await expect(readAdmissionFinance(db,scope)).rejects.toThrow()
  await expect(readAdmissionFinance(db,{...scope,allowReleasedWaiting:true,expectedEnrollmentId:'foreign-enrollment'})).rejects.toThrow()
  const result=await readAdmissionFinance(db,{...scope,allowReleasedWaiting:true,expectedEnrollmentId:enrollment.id})
  expect(result?.admissionId).toBe(app.id)
  expect(result?.availablePayments.find(p=>p.id===partial.id)).toMatchObject({receiptNo:'existing-receipt',amount:80,currency:'USD'})
  releasedWaiting.activatedAt=new Date('2026-12-04')
  await expect(readAdmissionFinance(db,{...scope,allowReleasedWaiting:true})).rejects.toThrow()
  releasedWaiting.activatedAt=null
  releasedWaiting.userId='other-student'
  await expect(readAdmissionFinance(db,{...scope,allowReleasedWaiting:true})).rejects.toThrow()
})
