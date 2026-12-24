import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const p = new URL(url)
  if (p.hostname !== '127.0.0.1' || p.pathname !== '/flexible_ci') throw Error('Local disposable flexible_ci database required')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const tag = 'tuition-reference-race-' + crypto.randomUUID()
const student = { id: tag + '-student', name: 'QA', email: tag + '@example.test', role: 'STUDENT', emailVerifiedAt: new Date() }
const pid = tag + '-program'
const app = tag + '-admission'
const orig = tag + '-orig'
const secondApp = tag + '-other-admission'
const linkedApp = tag + '-linked-admission'
const linkedEnrollment = tag + '-linked-enrollment'
const waitingUser = tag + '-waiting-user'
const waitingApp = tag + '-waiting-app'
const otherWaitingApp = tag + '-waiting-other-app'
const waitingEnrollment = tag + '-waiting-enrollment'
const releasePid = tag + '-release-program'
const releaseSupervisor = tag + '-release-supervisor'
const releaseUser = tag + '-release-user'
const releaseApp = tag + '-release-app'
const releaseEnrollment = tag + '-release-enrollment'
const fixtureInvoice = (id: string, purpose: string, amount: number, status = 'UNPAID', admissionId = app) => ({
  id, invoiceNo: id, admissionId, userId: student.id, purpose, amount, amountCents: amount * 100,
  status, currency: 'USD', description: 'Synthetic QA',
  ...(status === 'PAID' ? { receiptNo: id + '-receipt', paidAt: new Date() } : {}),
})
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => student, getCurrentUser: async () => student }))
mock.module('@/lib/notify', () => ({ notify: async () => {}, audit: async () => {} }))
const realMailer = await import('@/lib/mailer')
mock.module('@/lib/mailer', () => ({ ...realMailer, emailCertificateIssued: async () => true, emailPaymentReceipt: async () => true, emailFinalRegistration: async () => true }))
const { markInvoicePaid } = await import('@/lib/settle-payment')
const { POST } = await import('@/app/api/payments/installment/route')
const { readTuitionCollectionBalance } = await import('@/lib/tuition-collection')
const { eligibleWaitingAdmissions } = await import('@/lib/learning-waiting-registration')
const { readAdmissionFinance } = await import('@/lib/learning-cohort-finance-rules')
beforeAll(async () => {
  if (!url) return
  await db.user.create({ data: { ...student, password: 'test-only', status: 'ACTIVE' } })
  await db.program.create({ data: { id: pid, slug: pid, titleAr: 'QA', description: 'QA', category: 'DIPLOMA', active: true, price: 320, maxStudyDays: 365 } })
  await db.admissionApplication.create({ data: { id: app, reference: app, fullName: student.name, email: student.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: pid, programId: pid, userId: student.id, status: 'SUPERVISOR_ASSIGNED', studyModeChoice: 'AI_SELF_STUDY' } })
  await db.admissionApplication.create({ data: { id: secondApp, reference: secondApp, fullName: student.name, email: student.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: pid, programId: pid, userId: student.id, status: 'SUPERVISOR_ASSIGNED', studyModeChoice: 'AI_SELF_STUDY' } })
  await db.tuitionInstallmentAppeal.create({ data: { id: tag+'-appeal', admissionId: app, userId: student.id, programId: pid, status: 'APPROVED', requestedInitialAmount: 80, approvedInitialAmount: 80 } })
  await db.payment.createMany({ data: [fixtureInvoice(orig, 'TUITION', 320), fixtureInvoice(tag+'-fee','APPLICATION_FEE',30,'PAID'), fixtureInvoice(tag+'-other-orig','TUITION',320,'UNPAID',secondApp), fixtureInvoice(tag+'-other-paid','TUITION_INSTALLMENT',80,'PAID',secondApp)] })
})
afterAll(async () => {
  if (url) {
    await db.learningWaitingRegistration.deleteMany({ where: { programId: releasePid } })
    await db.auditLog.deleteMany({ where: { entity: 'AdmissionApplication', entityId: releaseApp } })
    await db.payment.deleteMany({ where: { OR: [{ admissionId: { in: [app,secondApp,linkedApp,waitingApp,otherWaitingApp,releaseApp] } }, { enrollmentId: { in: [linkedEnrollment,waitingEnrollment,releaseEnrollment] } }] } })
    await db.enrollment.deleteMany({ where: { id: { in: [linkedEnrollment,waitingEnrollment,releaseEnrollment] } } })
    await db.tuitionInstallmentAppeal.deleteMany({ where: { admissionId: { in: [app,waitingApp] } } })
    await db.admissionApplication.deleteMany({ where: { id: { in: [app,secondApp,linkedApp,waitingApp,otherWaitingApp,releaseApp] } } })
    await db.programLearningPlan.deleteMany({ where: { programId: releasePid } })
    await db.program.deleteMany({ where: { id: { in: [pid,releasePid] } } })
    await db.user.deleteMany({ where: { id: { in: [student.id, waitingUser, releaseUser, releaseSupervisor] } } })
    await db.$disconnect()
  }
})
test.skipIf(!url)('two actual concurrent transaction clients: original versus installment creation then collection', async () => {
  const request = new NextRequest('http://localhost/api/payments/installment', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ admissionId: app, amount: 80 }),
  })
  const [full, created] = await Promise.all([markInvoicePaid(orig, 'DIRECT_PAYMENT'), POST(request)])
  expect(full).toMatchObject({ ok: false, code: 'TUITION_REFERENCE_ONLY' })
  expect(created.status).toBe(200)
  const installment = (await created.json()).payment
  const [fullReplay, partial] = await Promise.all([markInvoicePaid(orig, 'DIRECT_PAYMENT'), markInvoicePaid(installment.invoiceNo, 'DIRECT_PAYMENT')])
  expect(fullReplay).toMatchObject({ ok: false, code: 'TUITION_REFERENCE_ONLY' })
  expect(partial.ok).toBe(true)
  const original = await db.payment.findUniqueOrThrow({ where: { id: orig } })
  expect(original).toMatchObject({ status: 'UNPAID', receiptNo: null, amountCents: 32000 })
  expect(await readTuitionCollectionBalance(app)).toEqual({ total: 320, paid: 80, remaining: 240 })
  expect(await db.payment.count({ where: { admissionId: app, purpose: 'TUITION_INSTALLMENT', status: 'PAID' } })).toBe(1)
}, 20000)
test.skipIf(!url)('two preexisting competing installment records cannot both consume the same balance', async () => {
  const a = tag+'-stale-a', b = tag+'-stale-b'
  await db.payment.createMany({ data: [fixtureInvoice(a, 'TUITION_INSTALLMENT', 240,'UNPAID',secondApp), fixtureInvoice(b,'TUITION_INSTALLMENT',240,'UNPAID',secondApp)] })
  const result = await Promise.all([markInvoicePaid(a, 'DIRECT_PAYMENT'), markInvoicePaid(b, 'DIRECT_PAYMENT')])
  expect(result.filter(r=>r.ok)).toHaveLength(1)
  expect(result.find(r=>!r.ok)?.code).toBe('TUITION_INSTALLMENT_BALANCE_CHANGED')
  expect(await readTuitionCollectionBalance(secondApp)).toEqual({ total: 320, paid: 320, remaining: 0 })
  const rows = await db.payment.findMany({ where: { id: { in: [a,b] } } })
  expect(rows.filter(row=>row.status==='PAID' && row.receiptNo)).toHaveLength(1)
  expect(rows.filter(row=>row.status==='UNPAID' && !row.receiptNo)).toHaveLength(1)
}, 20000)

test.skipIf(!url)('admission-first recovery lock cannot deadlock a payment-first settlement', async () => {
  let ready!: () => void
  const admitted = new Promise<void>(resolve => { ready = resolve })
  const recovery = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${app} FOR UPDATE`
    ready()
    // Give the settlement transaction a turn to take the Payment lock.
    // NOWAIT must release it rather than hold it waiting for this admission.
    await new Promise(resolve => setTimeout(resolve, 75))
    await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${orig} FOR UPDATE`
  })
  await admitted
  const [_, result] = await Promise.all([recovery, markInvoicePaid(orig, 'DIRECT_PAYMENT')])
  expect(result).toMatchObject({ ok: false, code: 'TUITION_REFERENCE_ONLY' })
  expect(await db.payment.findUniqueOrThrow({ where: { id: orig } })).toMatchObject({ status: 'UNPAID', receiptNo: null })
}, 20000)

test.skipIf(!url)('explicit admission FK serializes enrollment-only and admission-only installments on the same balance', async () => {
  await db.admissionApplication.create({ data: { id: linkedApp, reference: linkedApp, fullName: student.name, email: student.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: pid, programId: pid, userId: student.id, status: 'SUPERVISOR_ASSIGNED', studyModeChoice: 'AI_SELF_STUDY' } })
  await db.enrollment.create({ data: { id: linkedEnrollment, userId: student.id, programId: pid, admissionId: linkedApp, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY' } })
  const original = tag+'-linked-orig', both = tag+'-both', a = tag+'-linked-a', b = tag+'-linked-b'
  await db.payment.createMany({ data: [
    fixtureInvoice(original, 'TUITION', 320,'UNPAID',linkedApp),
    { ...fixtureInvoice(both,'TUITION_INSTALLMENT',80,'PAID',linkedApp), enrollmentId: linkedEnrollment },
    fixtureInvoice(a,'TUITION_INSTALLMENT',240,'UNPAID',linkedApp),
    { ...fixtureInvoice(b,'TUITION_INSTALLMENT',240,'UNPAID',linkedApp), admissionId: null, enrollmentId: linkedEnrollment },
  ] })
  expect(await readTuitionCollectionBalance(linkedApp)).toEqual({ total: 320, paid: 80, remaining: 240 })
  const settled = await Promise.all([markInvoicePaid(a,'DIRECT_PAYMENT'), markInvoicePaid(b,'DIRECT_PAYMENT')])
  expect(settled.filter(r=>r.ok)).toHaveLength(1)
  expect(settled.find(r=>!r.ok)?.code).toBe('TUITION_INSTALLMENT_BALANCE_CHANGED')
  expect(await readTuitionCollectionBalance(linkedApp)).toEqual({ total: 320, paid: 320, remaining: 0 })
  expect(await db.payment.findUniqueOrThrow({ where: { id: b } })).toMatchObject({ admissionId: null, enrollmentId: linkedEnrollment })
  expect(await db.payment.findUniqueOrThrow({ where: { id: both } })).toMatchObject({ receiptNo: both+'-receipt' })
}, 20000)

test.skipIf(!url)('actual waiting eligibility uses shared FK ledger, never doubles a receipt or guesses different link', async () => {
  await db.user.create({ data: { id: waitingUser, name: 'QA waiting', email: waitingUser+'@example.test', role: 'STUDENT', status: 'ACTIVE', password: 'test-only' } })
  const application = (id:string) => ({ id, reference:id, fullName:'QA waiting', email: waitingUser+'@example.test', phone:'000', country:'TEST', education:'HIGH_SCHOOL', program:pid, programId:pid, userId:waitingUser, status:'AWAITING_TUITION', approvedAt:new Date(), studyModeChoice:'HUMAN_LECTURER' })
  await db.admissionApplication.createMany({ data: [application(waitingApp), application(otherWaitingApp)] })
  await db.enrollment.create({ data: { id: waitingEnrollment, userId: waitingUser, programId: pid, admissionId:waitingApp, status:'WAITING_HUMAN_COHORT', studyMode:'HUMAN_LECTURER' } })
  const appeal = tag+'-waiting-appeal', installment = tag+'-waiting-linked-only'
  await db.tuitionInstallmentAppeal.create({ data:{ id:appeal, admissionId:waitingApp, userId:waitingUser, programId:pid, status:'APPROVED', requestedInitialAmount:80, approvedInitialAmount:80 } })
  await db.payment.createMany({ data:[
    { ...fixtureInvoice(tag+'-waiting-fee','APPLICATION_FEE',30,'PAID',waitingApp),userId:waitingUser },
    { ...fixtureInvoice(tag+'-waiting-original','TUITION',320,'UNPAID',waitingApp),userId:waitingUser },
    { ...fixtureInvoice(installment,'TUITION_INSTALLMENT',80,'PAID',waitingApp),userId:waitingUser,admissionId:null,enrollmentId:waitingEnrollment },
  ] })
  const reservation = [{ admissionId:waitingApp,userId:waitingUser,programId:pid }]
  const eligible = () => db.$transaction(tx=>eligibleWaitingAdmissions(tx,pid,reservation))
  expect((await eligible()).has(waitingApp)).toBe(true)
  await db.payment.update({ where:{id:installment}, data:{admissionId:waitingApp} })
  await db.tuitionInstallmentAppeal.update({ where:{id:appeal},data:{approvedInitialAmount:160} })
  expect((await eligible()).has(waitingApp)).toBe(false)
  await db.tuitionInstallmentAppeal.update({ where:{id:appeal},data:{approvedInitialAmount:80} })
  await db.payment.update({ where:{id:installment},data:{admissionId:otherWaitingApp} })
  expect((await eligible()).has(waitingApp)).toBe(false)
}, 20000)

test.skipIf(!url)('actual refund reader preserves linked-only receipt after release, but rejects foreign FK and activated wait', async () => {
  await db.user.createMany({ data:[
    { id:releaseUser,email:releaseUser+'@example.test',name:'QA release',password:'test-only',role:'STUDENT',status:'ACTIVE' },
    { id:releaseSupervisor,email:releaseSupervisor+'@example.test',name:'QA supervisor',password:'test-only',role:'SUPERVISOR',status:'ACTIVE' },
  ] })
  await db.program.create({ data:{ id:releasePid,slug:releasePid,titleAr:'QA release',description:'QA',category:'DIPLOMA',price:320,active:true,maxStudyDays:365 } })
  await db.programLearningPlan.create({ data:{ programId:releasePid,supervisorId:releaseSupervisor,teachingMode:'HUMAN_LED',startPolicy:'MINIMUM',minimumStudents:2,deferredEnrollmentEnabled:true,status:'APPROVED',approvedAt:new Date() } })
  await db.admissionApplication.create({ data:{ id:releaseApp,reference:releaseApp,fullName:'QA release',email:releaseUser+'@example.test',phone:'000',country:'TEST',education:'HIGH_SCHOOL',program:releasePid,programId:releasePid,userId:releaseUser,status:'AWAITING_TUITION',studyModeChoice:'HUMAN_LECTURER' } })
  const createdAt=new Date('2026-12-01T10:00:00Z')
  await db.enrollment.create({ data:{ id:releaseEnrollment,admissionId:releaseApp,userId:releaseUser,programId:releasePid,status:'WAITING_HUMAN_COHORT',studyMode:'HUMAN_LECTURER',createdAt } })
  await db.learningWaitingRegistration.create({ data:{ admissionId:releaseApp,userId:releaseUser,programId:releasePid,activatedAt:null,releasedAt:new Date() } })
  await db.auditLog.create({ data:{ actorName:'QA',action:'LEARNING_HUMAN_WAITING_RECOVERED',entity:'AdmissionApplication',entityId:releaseApp,details:JSON.stringify({
    enrollmentId:releaseEnrollment,enrollmentCreatedAt:createdAt.toISOString(),programId:releasePid,userId:releaseUser,admissionId:releaseApp,
    admissionEnrollmentLink:'Enrollment.admissionId',previousEnrollmentStatus:'ACTIVE',linkIdentity:{admissionId:releaseApp,enrollmentId:releaseEnrollment,userId:releaseUser,programId:releasePid},waitingRegistrationCreated:true,
  }) } })
  const paidId=tag+'-refund-linked-only'
  await db.payment.create({ data:{...fixtureInvoice(paidId,'TUITION_INSTALLMENT',80,'PAID',releaseApp),admissionId:null,enrollmentId:releaseEnrollment,userId:releaseUser} })
  const scope={admissionId:releaseApp,userId:releaseUser,programId:releasePid,expectedEnrollmentId:releaseEnrollment}
  const read=(input:typeof scope & {allowReleasedWaiting?:boolean})=>db.$transaction(tx=>readAdmissionFinance(tx,input))
  await expect(read(scope)).rejects.toThrow()
  const result=await read({...scope,allowReleasedWaiting:true})
  expect(result?.availablePayments).toHaveLength(1)
  expect(result?.availablePayments[0]).toMatchObject({id:paidId,receiptNo:paidId+'-receipt',amountCents:8000,currency:'USD'})
  await expect(read({...scope,expectedEnrollmentId:'wrong',allowReleasedWaiting:true})).rejects.toThrow()
  // An activated waiting record must reference a real scheduled cohort
  // and obey the original activation constraint; do not forge an impossible row.
  const activationTime=new Date()
  const activatedCohort=await db.learningCohort.create({data:{programId:releasePid,title:'QA activated control',planRevision:1,startPolicy:'MINIMUM',minimumStudents:2,status:'SCHEDULE_APPROVED',scheduledStartAt:activationTime,activatedAt:activationTime}})
  await db.learningWaitingRegistration.update({ where:{admissionId:releaseApp},data:{cohortId:activatedCohort.id,releasedAt:null,activatedAt:activationTime} })
  await expect(read({...scope,allowReleasedWaiting:true})).rejects.toThrow()
},20000)
