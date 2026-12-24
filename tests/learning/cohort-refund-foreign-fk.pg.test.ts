import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw Error('Dedicated local flexible_ci database required')
const pg = url ? test : test.skip
const raw = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const prefix = 'refund-fk-' + crypto.randomUUID()
const admin = { id: prefix + '-admin', role: 'ADMIN', name: 'Admin', email: prefix + '-admin@aact.test' }
const student = { id: prefix + '-student', role: 'STUDENT', name: 'Student', email: prefix + '@example.test' }
const supervisor = { id: prefix + '-supervisor', role: 'SUPERVISOR', name: 'Supervisor', email: prefix + '-sup@example.test' }
const programId = prefix + '-program', cohortId = prefix + '-cohort'
const officialAdmissionId = prefix + '-official', foreignAdmissionId = prefix + '-foreign'
const enrollmentId = prefix + '-enrollment'

mock.module('@/lib/db', () => ({ db: raw }))
mock.module('@/lib/auth', () => ({ requireUser: async () => admin }))
const cohorts = await import('../../src/app/api/learning-cohorts/route')

afterAll(async () => {
  if (url) {
    await raw.learningCohortRefundRequest.deleteMany({ where: { cohortId } })
    await raw.learningCohortMember.deleteMany({ where: { cohortId } })
    await raw.learningWaitingRegistration.deleteMany({ where: { programId } })
    await raw.payment.deleteMany({ where: { admissionId: { in: [officialAdmissionId, foreignAdmissionId] } } })
    await raw.enrollment.deleteMany({ where: { programId } })
    await raw.admissionApplication.deleteMany({ where: { id: { in: [officialAdmissionId, foreignAdmissionId] } } })
    await raw.learningCohort.deleteMany({ where: { id: cohortId } })
    await raw.programLearningPlan.deleteMany({ where: { programId } })
    await raw.program.deleteMany({ where: { id: programId } })
    await raw.user.deleteMany({ where: { id: { in: [admin.id, student.id, supervisor.id] } } })
  }
  await raw.$disconnect()
})

pg('foreign FK: waiting member linked to another admission is refused before any refund', async () => {
  await raw.user.createMany({ data: [admin, student, supervisor].map(u => ({ ...u, password: 'test-only' })) })
  await raw.program.create({ data: { id: programId, slug: programId, titleAr: 'QA', description: 'QA', category: 'DIPLOMA', price: 500 } })
  await raw.programLearningPlan.create({ data: {
    programId, supervisorId: supervisor.id, status: 'APPROVED', approvedAt: new Date(),
    teachingMode: 'HUMAN_LED', contentPolicy: 'MIXED', startPolicy: 'MINIMUM', minimumStudents: 1,
    deferredEnrollmentEnabled: true,
  } })
  await raw.learningCohort.create({ data: {
    id: cohortId, programId, title: 'QA cohort', planRevision: 1, status: 'COLLECTING',
    startPolicy: 'MINIMUM', minimumStudents: 1, revision: 1,
  } })
  for (const id of [officialAdmissionId, foreignAdmissionId]) {
    await raw.admissionApplication.create({ data: {
      id, reference: id, userId: student.id, program: programId, programId,
      fullName: 'Student', email: student.email, status: 'AWAITING_TUITION',
      approvedAt: new Date(), education: 'HIGH_SCHOOL', phone: '000', country: 'TEST',
      studyModeChoice: 'HUMAN_LECTURER',
    } })
  }
  // Official waiting record belongs to officialAdmissionId; the enrollment
  // FK points at the OTHER admission. Circular self-matching would bless it.
  await raw.learningWaitingRegistration.create({ data: {
    admissionId: officialAdmissionId, userId: student.id, programId, cohortId,
  } })
  await raw.enrollment.create({ data: {
    id: enrollmentId, userId: student.id, programId,
    status: 'WAITING_HUMAN_COHORT', studyMode: 'HUMAN_LECTURER', admissionId: foreignAdmissionId,
  } })
  await raw.learningCohortMember.create({ data: { cohortId, enrollmentId } })
  await raw.payment.create({ data: {
    userId: student.id, admissionId: officialAdmissionId, purpose: 'TUITION',
    amount: 500, amountCents: 50000, status: 'PAID', description: 'tuition',
    invoiceNo: prefix + '-inv', receiptNo: prefix + '-rec', paidAt: new Date(), payerEmail: student.email,
  } })

  const response = await cohorts.PATCH(new NextRequest('http://localhost/api/learning-cohorts', {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cohortId, revision: 1, action: 'refund', enrollmentId, reason: 'طلب استرداد قبل الإطلاق' }),
  }))
  expect(response.status).toBe(409)
  expect(await raw.learningCohortRefundRequest.count({ where: { cohortId } })).toBe(0)
})

pg('released-not-activated waiting refunds the enrollment-linked amount alone, preserving currency/receipt/rights; activated waiting refuses', async () => {
  const p2 = prefix + '-rel'
  const student2 = { id: p2 + '-student', role: 'STUDENT', name: 'Student2', email: p2 + '@example.test' }
  const cohort2 = p2 + '-cohort', admission2 = p2 + '-admission', enrollment2 = p2 + '-enrollment'
  const releasedAt = new Date(Date.now()-2*86400000), launchedAt = new Date(Date.now()-86400000), createdAt=new Date(Date.now()-3*86400000)
  await raw.user.create({ data: { ...student2, password: 'test-only' } })
  await raw.learningCohort.create({ data: {
    id: cohort2, programId, title: 'QA cohort 2', planRevision: 1, status: 'SCHEDULE_APPROVED', scheduledStartAt: releasedAt,
    startPolicy: 'MINIMUM', minimumStudents: 1, revision: 1,
    // Launched for others after this seat was released: the released,
    // never-activated waiting refund must still succeed (seq2281).
    activatedAt: launchedAt,
  } })
  await raw.admissionApplication.create({ data: {
    id: admission2, reference: admission2, userId: student2.id, program: programId, programId,
    fullName: 'Student2', email: student2.email, status: 'AWAITING_TUITION',
    approvedAt: new Date(), education: 'HIGH_SCHOOL', phone: '000', country: 'TEST',
    studyModeChoice: 'HUMAN_LECTURER',
  } })
  await raw.learningWaitingRegistration.create({ data: {
    admissionId: admission2, userId: student2.id, programId, cohortId: null, releasedAt,
  } })
  await raw.learningCohortWaitingHistory.create({ data: { cohortId: cohort2, admissionId: admission2, releasedAt } })
  await raw.enrollment.create({ data: {
    id: enrollment2, userId: student2.id, programId,
    status: 'WAITING_HUMAN_COHORT', studyMode: 'HUMAN_LECTURER', admissionId: admission2, createdAt,
  } })
  await raw.learningCohortMember.create({ data: { cohortId: cohort2, enrollmentId: enrollment2, releasedAt } })
  // Documented recovery (seq2289): original ACTIVE -> WAITING audit with
  // full link identity, exactly as the recovery service writes it.
  await raw.auditLog.create({ data: {
    actorId: admin.id, actorName: 'Admin', action: 'LEARNING_HUMAN_WAITING_RECOVERED',
    entity: 'AdmissionApplication', entityId: admission2,
    details: JSON.stringify({
      admissionId: admission2, enrollmentId: enrollment2, programId, userId: student2.id,
      enrollmentCreatedAt: createdAt.toISOString(), admissionEnrollmentLink: 'Enrollment.admissionId', waitingRegistrationCreated: true,
      previousEnrollmentStatus: 'ACTIVE', previousAdmissionStatus: 'SUPERVISOR_ASSIGNED',
      linkIdentity: { admissionId: admission2, enrollmentId: enrollment2, userId: student2.id, programId },
      paymentsPreserved: [],
    }),
  } })
  // Amount linked to the enrollment alone (no admission payment rows).
  const payment = await raw.payment.create({ data: {
    userId: student2.id, enrollmentId: enrollment2, purpose: 'TUITION_INSTALLMENT',
    amount: 123.45, amountCents: 12345, currency: 'EUR', status: 'PAID', description: 'linked alone',
    invoiceNo: p2 + '-inv', receiptNo: p2 + '-rec', paidAt: new Date(), payerEmail: student2.email,
  } })
  const refund = (body: object) => cohorts.PATCH(new NextRequest('http://localhost/api/learning-cohorts', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  const view=await cohorts.GET(new NextRequest('http://localhost/api/learning-cohorts?programId='+programId+'&historyCohortId='+cohort2))
  expect(view.status).toBe(200)
  expect((await view.json()).cohorts[0].releasedWaiting).toContainEqual(expect.objectContaining({admissionId:admission2,canRequestRefund:true}))
  for(const action of ['cancel','reopen','defer','transfer']) {
    const extra=action==='transfer'?{enrollmentId:enrollment2,targetCohortId:cohortId}:action==='defer'?{enrollmentId:enrollment2}:{}
    const refused=await refund({cohortId:cohort2,revision:1,action,reason:'QA منع تغيير دفعة بدأت',...extra})
    expect([400,409]).toContain(refused.status)
  }
  const ok = await refund({ cohortId: cohort2, revision: 1, action: 'refund', enrollmentId: enrollment2, reason: 'استرداد انتظار محرر قبل الإطلاق' })
  expect(ok.status).toBe(200)
  const request = await raw.learningCohortRefundRequest.findFirstOrThrow({ where: { cohortId: cohort2 } })
  expect(request).toMatchObject({ dueCents: 12345, currency: 'EUR', admissionId: admission2, enrollmentId: enrollment2, status: 'REQUESTED' })
  const claim = await raw.learningCohortRefundPaymentClaim.findFirstOrThrow({ where: { refundRequestId: request.id } })
  expect(claim).toMatchObject({ paymentId: payment.id, amountCents: 12345, currency: 'EUR' })
  // Rights preserved: payment/receipt untouched, enrollment still waiting,
  // waiting row still released-not-activated (no launch/transfer authority).
  expect(await raw.payment.findUniqueOrThrow({ where: { id: payment.id } }))
    .toMatchObject({ status: 'PAID', receiptNo: p2 + '-rec', currency: 'EUR' })
  expect((await raw.enrollment.findUniqueOrThrow({ where: { id: enrollment2 } })).status).toBe('WAITING_HUMAN_COHORT')
  expect(await raw.learningWaitingRegistration.findUniqueOrThrow({ where: { admissionId: admission2 } }))
    .toMatchObject({ cohortId: null, activatedAt: null })

  // Activated waiting: refund refuses, no second request is created.
  await raw.learningWaitingRegistration.update({ where: { admissionId: admission2 }, data: { cohortId: cohort2, releasedAt: null, activatedAt: new Date() } })
  const refused = await refund({ cohortId: cohort2, revision: 1, action: 'refund', admissionId: admission2, reason: 'استرداد بعد التفعيل' })
  expect(refused.status).toBe(409)
  expect(await raw.learningCohortRefundRequest.count({ where: { cohortId: cohort2 } })).toBe(1)

  await raw.learningCohortRefundPaymentClaim.deleteMany({ where: { refundRequestId: request.id } })
  await raw.learningCohortRefundRequest.deleteMany({ where: { cohortId: cohort2 } })
  await raw.payment.deleteMany({ where: { id: payment.id } })
  await raw.learningCohortMember.deleteMany({ where: { cohortId: cohort2 } })
  await raw.learningCohortWaitingHistory.deleteMany({ where: { cohortId: cohort2 } })
  await raw.learningWaitingRegistration.deleteMany({ where: { admissionId: admission2 } })
  await raw.enrollment.deleteMany({ where: { id: enrollment2 } })
  await raw.admissionApplication.deleteMany({ where: { id: admission2 } })
  await raw.auditLog.deleteMany({ where: { entityId: admission2 } })
  await raw.learningCohort.deleteMany({ where: { id: cohort2 } })
  await raw.user.deleteMany({ where: { id: student2.id } })
})

pg('missing recovery audit: released WAITING with correct FK but no original audit refuses refund', async () => {
  const p3 = prefix + '-noaudit'
  const student3 = { id: p3 + '-student', role: 'STUDENT', name: 'Student3', email: p3 + '@example.test' }
  const cohort3 = p3 + '-cohort', admission3 = p3 + '-admission', enrollment3 = p3 + '-enrollment'
  const releasedAt = new Date(Date.now()-2*86400000), launchedAt = new Date(Date.now()-86400000)
  await raw.user.create({ data: { ...student3, password: 'test-only' } })
  await raw.learningCohort.create({ data: {
    id: cohort3, programId, title: 'QA cohort 3', planRevision: 1, status: 'SCHEDULE_APPROVED', scheduledStartAt: releasedAt,
    startPolicy: 'MINIMUM', minimumStudents: 1, revision: 1, activatedAt: launchedAt,
  } })
  await raw.admissionApplication.create({ data: {
    id: admission3, reference: admission3, userId: student3.id, program: programId, programId,
    fullName: 'Student3', email: student3.email, status: 'AWAITING_TUITION',
    approvedAt: new Date(), education: 'HIGH_SCHOOL', phone: '000', country: 'TEST',
    studyModeChoice: 'HUMAN_LECTURER',
  } })
  await raw.learningWaitingRegistration.create({ data: {
    admissionId: admission3, userId: student3.id, programId, cohortId: null, releasedAt,
  } })
  await raw.learningCohortWaitingHistory.create({ data: { cohortId: cohort3, admissionId: admission3, releasedAt } })
  await raw.enrollment.create({ data: {
    id: enrollment3, userId: student3.id, programId,
    status: 'WAITING_HUMAN_COHORT', studyMode: 'HUMAN_LECTURER', admissionId: admission3,
  } })
  await raw.learningCohortMember.create({ data: { cohortId: cohort3, enrollmentId: enrollment3, releasedAt } })
  await raw.payment.create({ data: {
    userId: student3.id, enrollmentId: enrollment3, purpose: 'TUITION_INSTALLMENT',
    amount: 10, amountCents: 1000, currency: 'USD', status: 'PAID', description: 'linked alone',
    invoiceNo: p3 + '-inv', receiptNo: p3 + '-rec', paidAt: new Date(), payerEmail: student3.email,
  } })
  const response = await cohorts.PATCH(new NextRequest('http://localhost/api/learning-cohorts', {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cohortId: cohort3, revision: 1, action: 'refund', enrollmentId: enrollment3, reason: 'استرداد بلا تدقيق استرداد أصلي' }),
  }))
  expect(response.status).toBe(409)
  expect((await response.json()).error).toContain('تعذر التحقق من طلب القبول')
  expect(await raw.learningCohortRefundRequest.count({ where: { cohortId: cohort3 } })).toBe(0)
  await raw.payment.deleteMany({ where: { enrollmentId: enrollment3 } })
  await raw.learningCohortMember.deleteMany({ where: { cohortId: cohort3 } })
  await raw.learningCohortWaitingHistory.deleteMany({ where: { cohortId: cohort3 } })
  await raw.learningWaitingRegistration.deleteMany({ where: { admissionId: admission3 } })
  await raw.enrollment.deleteMany({ where: { id: enrollment3 } })
  await raw.admissionApplication.deleteMany({ where: { id: admission3 } })
  await raw.learningCohort.deleteMany({ where: { id: cohort3 } })
  await raw.user.deleteMany({ where: { id: student3.id } })
})

pg('legacy PENDING_PAYMENT without FK and without origin proof refuses refund', async () => {
  const p4 = prefix + '-pending'
  const student4 = { id: p4 + '-student', role: 'STUDENT', name: 'Student4', email: p4 + '@example.test' }
  const cohort4 = p4 + '-cohort', admission4 = p4 + '-admission', enrollment4 = p4 + '-enrollment'
  await raw.user.create({ data: { ...student4, password: 'test-only' } })
  await raw.learningCohort.create({ data: {
    id: cohort4, programId, title: 'QA cohort 4', planRevision: 1, status: 'COLLECTING',
    startPolicy: 'MINIMUM', minimumStudents: 1, revision: 1,
  } })
  // Two admissions, no payment/waiting origin linking the PENDING row to
  // either: origin resolution cannot prove this waiting record owns it.
  for (const id of [admission4, p4 + '-other']) {
    await raw.admissionApplication.create({ data: {
      id, reference: id, userId: student4.id, program: programId, programId,
      fullName: 'Student4', email: student4.email, status: 'AWAITING_TUITION',
      approvedAt: new Date(), education: 'HIGH_SCHOOL', phone: '000', country: 'TEST',
      studyModeChoice: 'HUMAN_LECTURER',
    } })
  }
  await raw.learningWaitingRegistration.create({ data: {
    admissionId: admission4, userId: student4.id, programId, cohortId: cohort4,
  } })
  await raw.enrollment.create({ data: {
    id: enrollment4, userId: student4.id, programId, status: 'PENDING_PAYMENT',
  } })
  await raw.payment.create({ data: {
    userId: student4.id, admissionId: admission4, purpose: 'TUITION',
    amount: 500, amountCents: 50000, status: 'PAID', description: 'tuition',
    invoiceNo: p4 + '-inv', receiptNo: p4 + '-rec', paidAt: new Date(), payerEmail: student4.email,
  } })
  const response = await cohorts.PATCH(new NextRequest('http://localhost/api/learning-cohorts', {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cohortId: cohort4, revision: 1, action: 'refund', admissionId: admission4, reason: 'استرداد PENDING بلا إثبات أصل' }),
  }))
  expect(response.status).toBe(409)
  expect(await raw.learningCohortRefundRequest.count({ where: { cohortId: cohort4 } })).toBe(0)
  await raw.payment.deleteMany({ where: { admissionId: admission4 } })
  await raw.learningWaitingRegistration.deleteMany({ where: { admissionId: admission4 } })
  await raw.enrollment.deleteMany({ where: { id: enrollment4 } })
  await raw.admissionApplication.deleteMany({ where: { id: { in: [admission4, p4 + '-other'] } } })
  await raw.learningCohort.deleteMany({ where: { id: cohort4 } })
  await raw.user.deleteMany({ where: { id: student4.id } })
})

pg('released legacy and explicit PENDING preserve proven enrollment-only receipts after another student launches', async()=>{
  for(const explicit of [false,true]) {
    const label=prefix+'-pending-'+(explicit?'explicit':'legacy'), userId=label+'-user', adm=label+'-adm', enr=label+'-enr', coh=label+'-coh'
    const releasedAt=new Date(Date.now()-2*86400000), activatedAt=new Date(Date.now()-86400000)
    await raw.user.create({data:{id:userId,name:'QA PENDING',email:userId+'@aact.test',password:'test-only',role:'STUDENT',status:'ACTIVE'}})
    await raw.learningCohort.create({data:{id:coh,programId,title:label,planRevision:1,startPolicy:'MINIMUM',minimumStudents:1,status:'SCHEDULE_APPROVED',scheduledStartAt:releasedAt,activatedAt}})
    await raw.admissionApplication.create({data:{id:adm,reference:adm,userId,fullName:'QA pending',email:userId+'@aact.test',phone:'000',country:'TEST',education:'HIGH_SCHOOL',program:programId,programId,status:'AWAITING_TUITION',approvedAt:new Date(Date.now()-4*86400000),createdAt:new Date(Date.now()-4*86400000),studyModeChoice:'HUMAN_LECTURER'}})
    await raw.enrollment.create({data:{id:enr,userId,programId,status:'PENDING_PAYMENT',admissionId:explicit?adm:null,createdAt:new Date(Date.now()-3*86400000)}})
    await raw.learningWaitingRegistration.create({data:{admissionId:adm,userId,programId,releasedAt}})
    await raw.learningCohortWaitingHistory.create({data:{cohortId:coh,admissionId:adm,releasedAt}})
    await raw.learningCohortMember.create({data:{cohortId:coh,enrollmentId:enr,releasedAt}})
    const p=await raw.payment.create({data:{userId,enrollmentId:enr,purpose:'TUITION_INSTALLMENT',status:'PAID',amount:80,amountCents:8000,currency:'USD',description:'linked only',invoiceNo:label+'-invoice',receiptNo:label+'-receipt',paidAt:new Date()}})
    const res=await cohorts.PATCH(new NextRequest('http://localhost/api/learning-cohorts',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({cohortId:coh,revision:1,action:'refund',...(explicit?{admissionId:adm}:{enrollmentId:enr}),reason:'QA حق انتظار محرر قبل إطلاق غيره'})}))
    const body=await res.json();if(res.status!==200)throw Error(JSON.stringify(body));expect(body.refund).toMatchObject({dueCents:8000,currency:'USD',admissionId:adm,enrollmentId:enr,paymentIds:[p.id]})
    expect(await raw.enrollment.findUniqueOrThrow({where:{id:enr}})).toMatchObject({admissionId:explicit?adm:null,status:'PENDING_PAYMENT',academicStartedAt:null})
    expect(await raw.payment.findUniqueOrThrow({where:{id:p.id}})).toMatchObject({receiptNo:label+'-receipt',admissionId:null,status:'PAID'})
    const req=await raw.learningCohortRefundRequest.findFirstOrThrow({where:{cohortId:coh}})
    await raw.learningCohortRefundPaymentClaim.deleteMany({where:{refundRequestId:req.id}})
    await raw.learningCohortRefundRequest.delete({where:{id:req.id}})
    await raw.payment.delete({where:{id:p.id}})
    await raw.learningCohortMember.deleteMany({where:{cohortId:coh}})
    await raw.learningCohortWaitingHistory.deleteMany({where:{cohortId:coh}})
    await raw.learningWaitingRegistration.delete({where:{admissionId:adm}})
    await raw.enrollment.delete({where:{id:enr}})
    await raw.admissionApplication.delete({where:{id:adm}})
    await raw.learningCohort.delete({where:{id:coh}})
    await raw.user.delete({where:{id:userId}})
  }
},30000)
