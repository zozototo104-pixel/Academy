import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

// Opt-in integration test. Never connect to a deployed or unmarked database.
const url = process.env.ACADEMY_AUDIT_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || !parsed.pathname.startsWith('/academy_audit')) {
    throw new Error('ACADEMY_AUDIT_TEST_DB must name a dedicated local academy_audit database')
  }
}
const pgTest = url ? test : test.skip
const poolUrl = new URL(url || 'postgresql://unused@127.0.0.1:1/academy_audit')
// Two concurrent transactions must not request a third connection to allocate
// their invoice numbers. Keep real allocator queries and default timeouts.
poolUrl.searchParams.set('connection_limit', '2')
const raw = new PrismaClient({ datasources: { db: { url: poolUrl.toString() } } })
let failPayment = false
let failFinalizeAudit = false
let failFinalizeNotice = false
let collision = false
let disableDeferredAfterProgramRead = false
let closeAfterProgramRead = false
let pauseBeforeInvoice: (()=>Promise<void>)|null = null
let invoiceWrites = 0
let finalizeEmails = 0
let uploadSequence = 0
const removedUploads: string[] = []
const db = raw.$extends({ query: {
  program: { async findFirst({ args, query }) {
    const result = await query(args)
    if (closeAfterProgramRead && args?.where?.id === programId) {
      closeAfterProgramRead = false
      await raw.program.update({ where:{id:programId},data:{registrationStatus:'CLOSED'} })
    }
    if (disableDeferredAfterProgramRead && args?.where?.id === programId) {
      disableDeferredAfterProgramRead = false
      await raw.programLearningPlan.update({ where: { programId }, data: { deferredEnrollmentEnabled: false } })
    }
    return result
  } },
  notification: { async create({ args, query }) {
    if (failFinalizeNotice && args.data.type === 'ADMISSION') throw new Error('injected notification write failure')
    return query(args)
  } },
  auditLog: { async create({ args, query }) {
    if (failFinalizeAudit && args.data.action === 'SUBMIT_ADMISSION') throw new Error('injected submission audit failure')
    return query(args)
  } },
  payment: { async create({ args, query }) {
  invoiceWrites++
  if(pauseBeforeInvoice) await pauseBeforeInvoice()
  if (failPayment) throw new Error('injected invoice write failure')
  if (collision) {
    collision = false
    // Exercise a real PostgreSQL uniqueness error after the real allocator
    // has run, so the enclosing transaction must roll back and retry.
    return query({ ...args, data: { ...args.data, invoiceNo: 'AUDIT-INV-COLLISION' } })
  }
  return query(args)
} } } })
const student = { id: 'audit-route-student', name: 'طالب اختبار محلي', email: 'audit-route-student@example.test', role: 'STUDENT', emailVerifiedAt: new Date() }
const programId = 'audit-route-program'
const planSupervisorId = 'audit-route-plansup'
const otherProgramId = 'audit-route-other-program'
mock.module('@/lib/db', () => ({ db }))
let viewer = student
// Campus context imports several official read services. Preserve their real
// helper exports while replacing only the existing admission fixture boundaries.
const originalAuth = await import('@/lib/auth')
const originalStorage = await import('@/lib/storage')
const originalRateLimit = await import('@/lib/rate-limit')
const originalNotify = await import('@/lib/notify')
const originalMailer = await import('@/lib/mailer')
mock.module('@/lib/auth', () => ({
  ...originalAuth,
  getCurrentUser: async () => viewer,
  getSessionUserForStatus: async () => ({ ...viewer, status: 'ACTIVE' }),
}))
mock.module('@/lib/rate-limit', () => ({ ...originalRateLimit, enforceApiRateLimit: () => null, clientIpFromHeaders: () => '127.0.0.1' }))
mock.module('@/lib/notify', () => ({ ...originalNotify, notify: async () => {}, audit: async () => {} }))
mock.module('@/lib/mailer', () => ({
  ...originalMailer,
  emailAdminNewAdmissionRequest: async () => {}, emailAdmissionSubmitted: async () => { finalizeEmails++ }, emailServiceRequestSubmitted: async () => {},
}))
mock.module('@/lib/storage', () => ({
  ...originalStorage,
  getStorageDownloadPathForKey: () => '', storageErrorMessage: () => 'test storage error',
  storeFileBuffer: async ({ buffer, mimeType }: any) => ({ provider: 'local', key: `admissions/test-${++uploadSequence}.png`, url: '', size: buffer.length, mimeType }),
  deleteStoredFile: async (key: string) => { removedUploads.push(key); return true },
}))
const { POST: upload } = await import('../../src/app/api/admissions/files/route')
const { readCampusContext } = await import('../../src/lib/campus-context')
const { campusDoor, campusProgramLabel } = await import('../../src/lib/campus-door')

const { POST } = await import('../../src/app/api/admissions/route')
const { POST: finalize } = await import('../../src/app/api/admissions/finalize/route')

async function cleanup() {
  await raw.payment.deleteMany({ where: { OR: [
    { userId: student.id }, { invoiceNo: { startsWith: 'AUDIT-INV-' } },
  ] } })
  await raw.notification.deleteMany({ where: { userId: student.id } })
  await raw.auditLog.deleteMany({ where: { actorId: student.id, action: { in: ['DEFERRED_STUDY_ACKNOWLEDGED', 'SUBMIT_ADMISSION', 'SUBMIT_SERVICE_REQUEST', 'RESUBMIT_ADMISSION_DOCUMENTS'] } } })
  await raw.admissionApplication.deleteMany({ where: { userId: student.id } })
  await raw.programLearningPlan.deleteMany({ where: { programId } })
}
beforeAll(async () => {
  if (!url) return
  await raw.user.upsert({ where: { id: student.id }, update: {}, create: { ...student, password: 'unused-local-fixture', status: 'ACTIVE' } })
  for (const id of [programId, otherProgramId]) {
    await raw.program.upsert({ where: { id }, update: {}, create: {
      id, slug: id, titleAr: 'برنامج اختبار محلي', description: 'اختبار معزول', category: 'DIPLOMA',
      admissionRules: { requiredDocuments: ['PHOTO'], minAge: 16 },
    } })
  }
})
beforeEach(async () => { if (url) { await cleanup(); await raw.program.update({where:{id:programId},data:{registrationStatus:'OPEN',active:true}}) }; closeAfterProgramRead=false; pauseBeforeInvoice=null; failPayment = false; failFinalizeAudit = false; failFinalizeNotice = false; collision = false; invoiceWrites = 0; finalizeEmails = 0; uploadSequence = 0; removedUploads.length = 0 })
afterAll(async () => {
  if (url) {
    await cleanup()
    await raw.program.deleteMany({ where: { id: { in: [programId, otherProgramId] } } })
    await raw.user.deleteMany({ where: { id: { in: [student.id, planSupervisorId] } } })
  }
  await raw.$disconnect()
})

async function submit(staged = false, requestedProgramId = programId, deferredConsent = false) {
  const fields = {
    fullName: student.name, email: student.email, phone: '+970599000000', country: 'فلسطين',
    programId: requestedProgramId, program: 'برنامج اختبار محلي', nationalId: 'AUDIT-123456', birthDate: '1995-01-01',
    education: 'HIGH_SCHOOL', acknowledged: 'true', ...(staged ? { stagedUpload: 'true' } : {}),
    ...(deferredConsent ? { deferredStudyAcknowledged: 'true' } : {}),
  }
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0i8AAAAASUVORK5CYII=', 'base64')
  form.append('doc_PHOTO', new File([png], 'test.png', { type: 'image/png' }))
  const response = await POST(new NextRequest('http://localhost/api/admissions', { method: 'POST', body: form }))
  return { status: response.status, body: await response.json() }
}

function legacyData() {
  return {
    reference: 'AUDIT-LEGACY-REQUEST', fullName: student.name, email: student.email,
    phone: '+970599000000', country: 'فلسطين', education: 'HIGH_SCHOOL',
    program: 'برنامج اختبار محلي', programId, userId: student.id, status: 'AWAITING_FEE',
  }
}

pgTest('invoice failure rolls back the request; retry and duplicate reuse one invoice', async () => {
  failPayment = true
  expect((await submit()).status).toBe(500)
  expect(await raw.admissionApplication.count({ where: { userId: student.id } })).toBe(0)
  expect(removedUploads).toEqual(['admissions/test-1.png'])
  failPayment = false
  const first = await submit()
  expect(first.status).toBe(200)
  const again = await submit()
  expect(again.body.reference).toBe(first.body.reference)
  expect(again.body.invoice.invoiceNo).toBe(first.body.invoice.invoiceNo)
  expect(await raw.payment.count({ where: { userId: student.id, purpose: 'APPLICATION_FEE' } })).toBe(1)
  expect(removedUploads).toEqual(['admissions/test-1.png', 'admissions/test-3.png'])
})

pgTest('concurrent direct submissions use the real invoice allocator with only two connections', async () => {
  const [first, second] = await Promise.all([submit(), submit()])
  expect([first.status, second.status]).toEqual([200, 200])
  expect(first.body.reference).toBe(second.body.reference)
  expect(first.body.invoice.invoiceNo).toBe(second.body.invoice.invoiceNo)
  expect(await raw.admissionApplication.count({ where: { userId: student.id } })).toBe(1)
  expect(await raw.payment.count({ where: { userId: student.id, purpose: 'APPLICATION_FEE' } })).toBe(1)
}, 20000)

pgTest('concurrent repairs use the real invoice allocator with only two connections', async () => {
  const app = await raw.admissionApplication.create({ data: legacyData() })
  const [first, second] = await Promise.all([submit(), submit()])
  expect([first.status, second.status]).toEqual([200, 200])
  expect(first.body.reference).toBe(app.reference)
  expect(first.body.invoice.invoiceNo).toBe(second.body.invoice.invoiceNo)
  expect(await raw.payment.count({ where: { admissionId: app.id } })).toBe(1)
}, 20000)

pgTest('concurrent applications for different programs receive distinct real invoice numbers', async () => {
  const [first, second] = await Promise.all([submit(), submit(false, otherProgramId)])
  expect([first.status, second.status]).toEqual([200, 200])
  expect(first.body.reference).not.toBe(second.body.reference)
  expect(first.body.invoice.invoiceNo).not.toBe(second.body.invoice.invoiceNo)
  expect(await raw.admissionApplication.count({ where: { userId: student.id } })).toBe(2)
  expect(await raw.payment.count({ where: { userId: student.id, purpose: 'APPLICATION_FEE' } })).toBe(2)
}, 20000)

pgTest('a paid fee on an old AWAITING_FEE request is reused without a new charge', async () => {
  const app = await raw.admissionApplication.create({ data: legacyData() })
  await raw.payment.create({ data: { admissionId: app.id, userId: student.id, invoiceNo: 'AUDIT-INV-PAID', purpose: 'APPLICATION_FEE', amount: 30, description: 'test', status: 'PAID' } })
  const result = await submit()
  expect(result.body.invoice.invoiceNo).toBe('AUDIT-INV-PAID')
  expect(await raw.payment.count({ where: { admissionId: app.id } })).toBe(1)
})

pgTest('a real invoice uniqueness violation retries the whole transaction', async () => {
  await raw.payment.create({ data: { invoiceNo: 'AUDIT-INV-COLLISION', purpose: 'OTHER', amount: 1, description: 'test' } })
  collision = true
  const result = await submit()
  expect(result.status).toBe(200)
  expect(result.body.invoice.invoiceNo).not.toBe('AUDIT-INV-COLLISION')
  expect(invoiceWrites).toBe(2)
  expect(await raw.admissionApplication.count({ where: { userId: student.id } })).toBe(1)
})

pgTest('staged applications still wait for document finalization before billing', async () => {
  const result = await submit(true)
  expect(result.status).toBe(200)
  expect(result.body.staged).toBe(true)
  expect(await raw.payment.count({ where: { userId: student.id } })).toBe(0)
})

async function finish(applicationId: string, resume = true) {
  const response = await finalize(new NextRequest('http://localhost/api/admissions/finalize', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ applicationId, resume }),
  }))
  return { status: response.status, body: await response.json() }
}

for(const staged of [true,false]){
  pgTest(`program close after optimistic lookup rejects ${staged?'staged':'direct'} admission before any decision writes`,async()=>{
    closeAfterProgramRead=true
    const result=await submit(staged)
    expect(result.status).toBe(403)
    expect(result.body.code).toBe('REGISTRATION_CLOSED')
    expect(await raw.admissionApplication.count({where:{userId:student.id}})).toBe(0)
    expect(await raw.payment.count({where:{userId:student.id}})).toBe(0)
    expect(await raw.notification.count({where:{userId:student.id}})).toBe(0)
    expect(await raw.auditLog.count({where:{actorId:student.id,action:'SUBMIT_ADMISSION'}})).toBe(0)
  },20000)
}

pgTest('program close after optimistic lookup does not repair duplicate fee',async()=>{
  const app=await raw.admissionApplication.create({data:legacyData()})
  closeAfterProgramRead=true
  const result=await submit()
  expect(result.status).toBe(403)
  expect(result.body.code).toBe('REGISTRATION_CLOSED')
  expect(await raw.payment.count({where:{admissionId:app.id}})).toBe(0)
  expect(await raw.admissionApplication.count({where:{userId:student.id}})).toBe(1)
},20000)

// A separate observer of the dedicated local DB proves that the contender
// is actually waiting on a lock, rather than relying on a timed sleep.
async function waitForBlockedProgramQuery(observer:PrismaClient, sqlPattern:string){
  for(let i=0;i<45;i++){
    const rows=await observer.$queryRaw<{blocked:boolean}[]>`
      SELECT EXISTS(SELECT 1 FROM pg_stat_activity
      WHERE datname=current_database() AND pid<>pg_backend_pid()
      AND query ILIKE ${sqlPattern} AND cardinality(pg_blocking_pids(pid))>0) AS blocked`
    if(rows[0]?.blocked)return true
    await new Promise(resolve=>setTimeout(resolve,50))
  }
  return false
}
function deferred(){
  let resolve!:()=>void
  const promise=new Promise<void>(done=>{resolve=done})
  return {promise,resolve}
}

for(const staged of [true,false]){
  pgTest(`program close serializes with ${staged?'staged':'direct'} create under a concurrent administrative write lock`,async()=>{
    const observer=new PrismaClient({datasources:{db:{url:poolUrl.toString()}}})
    const ready=deferred(),release=deferred()
    const closing=raw.$transaction(async tx=>{
      await tx.program.update({where:{id:programId},data:{registrationStatus:'CLOSED'}})
      ready.resolve()
      await release.promise
    },{timeout:15000})
    let submission:Promise<Awaited<ReturnType<typeof submit>>>|undefined
    try{
      await Promise.race([ready.promise,closing.then(()=>{throw new Error('closure ended before barrier')})])
      submission=submit(staged)
      expect(await waitForBlockedProgramQuery(observer,'%FROM "Program"%FOR SHARE%')).toBe(true)
    }finally{
      release.resolve()
      await closing
      if(submission)await submission
      await observer.$disconnect()
    }
    const result=await submission!
    expect(result.status).toBe(403)
    expect(result.body.code).toBe('REGISTRATION_CLOSED')
    expect(await raw.admissionApplication.count({where:{userId:student.id}})).toBe(0)
    expect(await raw.payment.count({where:{userId:student.id}})).toBe(0)
  },20000)
}

pgTest('program close serializes with finalize on Program before AdmissionApplication',async()=>{
  const staged=await submit(true)
  expect(staged.status).toBe(200)
  const id=staged.body.applicationId
  const observer=new PrismaClient({datasources:{db:{url:poolUrl.toString()}}})
  const ready=deferred(),release=deferred()
  const closing=raw.$transaction(async tx=>{
    await tx.program.update({where:{id:programId},data:{registrationStatus:'CLOSED'}})
    ready.resolve()
    await release.promise
  },{timeout:15000})
  let completion:Promise<Awaited<ReturnType<typeof finish>>>|undefined
  try{
    await Promise.race([ready.promise,closing.then(()=>{throw new Error('closure transaction ended before barrier')})])
    completion=finish(id)
    expect(await waitForBlockedProgramQuery(observer,'%FROM "Program"%FOR SHARE%')).toBe(true)
  }finally{
    release.resolve()
    await closing
    if(completion)await completion
    await observer.$disconnect()
  }
  const result=await completion!
  expect(result.status).toBe(403)
  expect(result.body.code).toBe('REGISTRATION_CLOSED')
  expect((await raw.admissionApplication.findUniqueOrThrow({where:{id}})).status).toBe('UPLOADING_DOCUMENTS')
  expect(await raw.payment.count({where:{admissionId:id}})).toBe(0)
  expect(await raw.auditLog.count({where:{entityId:id,action:'SUBMIT_ADMISSION'}})).toBe(0)
  expect(await raw.notification.count({where:{userId:student.id,type:'ADMISSION'}})).toBe(0)
  const originalFiles=await raw.admissionDocument.findMany({where:{admissionId:id},select:{id:true},orderBy:{id:'asc'}})
  expect(originalFiles).toHaveLength(1)
  await raw.program.update({where:{id:programId},data:{registrationStatus:'OPEN'}})
  const reopened=await finish(id)
  const replay=await finish(id)
  expect([reopened.status,replay.status]).toEqual([200,200])
  expect(reopened.body.reference).toBe(staged.body.reference)
  expect(replay.body.reference).toBe(staged.body.reference)
  expect(reopened.body.invoice.invoiceNo).toBe(replay.body.invoice.invoiceNo)
  expect(await raw.admissionDocument.findMany({where:{admissionId:id},select:{id:true},orderBy:{id:'asc'}})).toEqual(originalFiles)
  expect(await raw.admissionApplication.count({where:{userId:student.id}})).toBe(1)
  expect(await raw.payment.count({where:{admissionId:id,purpose:'APPLICATION_FEE'}})).toBe(1)
},20000)

pgTest('administrative close waits for a finalization that has already acquired the programme lock',async()=>{
  const staged=await submit(true)
  const id=staged.body.applicationId
  const observer=new PrismaClient({datasources:{db:{url:poolUrl.toString()}}})
  const ready=deferred(),release=deferred()
  pauseBeforeInvoice=async()=>{ready.resolve();await release.promise}
  const completion=finish(id)
  let closing:Promise<unknown>|undefined
  try{
    await Promise.race([ready.promise,completion.then(()=>{throw new Error('finalize ended before invoice barrier')})])
    closing=raw.program.update({where:{id:programId},data:{registrationStatus:'CLOSED'}}).then(row=>row)
    expect(await waitForBlockedProgramQuery(observer,'%UPDATE%"Program"%')).toBe(true)
  }finally{
    release.resolve()
    await completion
    if(closing) await closing
    pauseBeforeInvoice=null
    await observer.$disconnect()
  }
  expect((await completion).status).toBe(200)
  expect((await raw.admissionApplication.findUniqueOrThrow({where:{id}})).status).toBe('AWAITING_FEE')
  expect(await raw.payment.count({where:{admissionId:id,purpose:'APPLICATION_FEE'}})).toBe(1)
  expect((await raw.program.findUniqueOrThrow({where:{id:programId}})).registrationStatus).toBe('CLOSED')
},20000)

for (const resume of [true, false]) {
  pgTest(`concurrent finalization with resume=${resume} commits one invoice and submission across two real connections`, async () => {
    const staged = await submit(true)
    expect(staged.status).toBe(200)
    const id = staged.body.applicationId
    const [first, second] = await Promise.all([finish(id, resume), finish(id, resume)])
    expect([first.status, second.status]).toEqual([200, 200])
    expect(first.body.invoice.invoiceNo).toBe(second.body.invoice.invoiceNo)
    expect([first.body.newStudySubmission, second.body.newStudySubmission].sort()).toEqual([false, true])
    expect(await raw.admissionApplication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'AWAITING_FEE' })
    expect(await raw.payment.count({ where: { admissionId: id, purpose: 'APPLICATION_FEE' } })).toBe(1)
    expect(await raw.auditLog.count({ where: { entityId: id, action: 'SUBMIT_ADMISSION' } })).toBe(1)
    expect(await raw.notification.count({ where: { userId: student.id, type: 'ADMISSION' } })).toBe(1)
    expect(finalizeEmails).toBe(1)
  }, 20000)
}

pgTest('failed invoice allocation rolls back finalization and leaves the same staged application retryable', async () => {
  const staged = await submit(true)
  expect(staged.status).toBe(200)
  const id = staged.body.applicationId
  failPayment = true
  expect((await finish(id)).status).toBe(500)
  expect(await raw.admissionApplication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'UPLOADING_DOCUMENTS' })
  expect(await raw.payment.count({ where: { admissionId: id } })).toBe(0)
  expect(await raw.auditLog.count({ where: { entityId: id, action: 'SUBMIT_ADMISSION' } })).toBe(0)
  expect(await raw.notification.count({ where: { userId: student.id, type: 'ADMISSION' } })).toBe(0)
  failPayment = false
  expect((await finish(id)).status).toBe(200)
  expect(await raw.payment.count({ where: { admissionId: id } })).toBe(1)
  expect(await raw.notification.count({ where: { userId: student.id, type: 'ADMISSION' } })).toBe(1)
})

pgTest('failed submission audit rolls back both invoice and application state', async () => {
  const staged = await submit(true)
  expect(staged.status).toBe(200)
  const id = staged.body.applicationId
  failFinalizeAudit = true
  expect((await finish(id)).status).toBe(500)
  expect(await raw.admissionApplication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'UPLOADING_DOCUMENTS' })
  expect(await raw.payment.count({ where: { admissionId: id } })).toBe(0)
  expect(await raw.notification.count({ where: { userId: student.id, type: 'ADMISSION' } })).toBe(0)
  failFinalizeAudit = false
  expect((await finish(id)).status).toBe(200)
  expect(await raw.auditLog.count({ where: { entityId: id, action: 'SUBMIT_ADMISSION' } })).toBe(1)
  expect(await raw.notification.count({ where: { userId: student.id, type: 'ADMISSION' } })).toBe(1)
})

pgTest('failed in-platform notification write rolls back the entire finalize decision', async () => {
  const staged = await submit(true)
  expect(staged.status).toBe(200)
  const id = staged.body.applicationId
  failFinalizeNotice = true
  expect((await finish(id)).status).toBe(500)
  expect(await raw.admissionApplication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'UPLOADING_DOCUMENTS' })
  expect(await raw.payment.count({ where: { admissionId: id } })).toBe(0)
  expect(await raw.auditLog.count({ where: { entityId: id, action: 'SUBMIT_ADMISSION' } })).toBe(0)
  expect(await raw.notification.count({ where: { userId: student.id, type: 'ADMISSION' } })).toBe(0)
  expect(finalizeEmails).toBe(0)
  failFinalizeNotice = false
  expect((await finish(id)).status).toBe(200)
  expect(await raw.notification.count({ where: { userId: student.id, type: 'ADMISSION' } })).toBe(1)
})

pgTest('finalization of distinct requests with two connections allocates distinct invoices', async () => {
  const first = await submit(true)
  const second = await submit(true, otherProgramId)
  expect([first.status, second.status]).toEqual([200, 200])
  const [a, b] = await Promise.all([finish(first.body.applicationId), finish(second.body.applicationId)])
  expect([a.status, b.status]).toEqual([200, 200])
  expect(a.body.invoice.invoiceNo).not.toBe(b.body.invoice.invoiceNo)
  expect(await raw.payment.count({ where: { userId: student.id, purpose: 'APPLICATION_FEE' } })).toBe(2)
  expect(await raw.notification.count({ where: { userId: student.id, type: 'ADMISSION' } })).toBe(2)
}, 20000)

pgTest('a switch after reading deferred terms cannot leave a signed application or invoice under stale terms', async () => {
  await raw.user.upsert({ where: { id: planSupervisorId }, update: {}, create: {
    id: planSupervisorId, role: 'SUPERVISOR', status: 'ACTIVE', name: 'QA Supervisor',
    email: 'qa-admission-plan-supervisor@example.test', password: 'unused-local-fixture',
  } })
  await raw.programLearningPlan.create({ data: {
    programId, supervisorId: planSupervisorId, status: 'APPROVED', approvedAt: new Date(),
    teachingMode: 'HUMAN_LED', contentPolicy: 'PROGRESSIVE', startPolicy: 'MANUAL', deferredEnrollmentEnabled: true,
  } })
  disableDeferredAfterProgramRead = true
  try {
    const rejected = await submit(false, programId, true)
    expect(rejected.status).toBe(409)
    expect(rejected.body.code).toBe('DEFERRED_STUDY_TERMS_CHANGED')
    expect(await raw.admissionApplication.count({ where: { userId: student.id } })).toBe(0)
    expect(await raw.payment.count({ where: { userId: student.id } })).toBe(0)
    expect(removedUploads).toEqual(['admissions/test-1.png'])
  } finally {
    disableDeferredAfterProgramRead = false
  }
  await raw.programLearningPlan.update({ where: { programId }, data: { deferredEnrollmentEnabled: true } })
  expect((await submit(false, programId, true)).status).toBe(200)
  const app = await raw.admissionApplication.findFirstOrThrow({ where: { userId: student.id } })
  expect(app.deferredStudyProgramId).toBe(programId)
  expect(await raw.auditLog.count({ where: { entityId: app.id, action: 'DEFERRED_STUDY_ACKNOWLEDGED' } })).toBe(1)
})

pgTest('partial application stays private and outside review until one final submission despite lost responses', async () => {
  const other = { ...student, id: 'audit-other-applicant', email: 'audit-other@example.test' }
  const where = { id: programId }
  const { admissionRules } = await raw.program.findUniqueOrThrow({ where })
  const uploadId = async (id: string) => {
    const body = new FormData()
    body.set('applicationId', id)
    body.set('docType', 'ID')
    body.set('file', new File(['synthetic fixture'], 'identity.txt', { type: 'text/plain' }))
    return upload(new NextRequest('http://localhost/api/admissions/files', { method: 'POST', body }))
  }
  await raw.user.create({ data: { ...other, status: 'ACTIVE', password: 'disabled' } })
  try {
    await raw.program.update({ where, data: { admissionRules: { requiredDocuments: ['PHOTO', 'ID'], minAge: 16 } } })
    const staged = await submit(true)
    expect(staged.status).toBe(200)
    const id = staged.body.applicationId
    const context = await readCampusContext()
    const program = context.programs.find(p => p.id === programId)!
    const card = context.cards.find(c => c.programId === programId && c.desk === 'admissions-officer' && c.label === 'تتبّع الطلب')
    expect(card?.detail).toContain('الوثائق الناقصة: الهوية')
    expect(card?.detail).not.toContain('صورة شخصية')
    expect(program).toMatchObject({ applicantOnly: true, supervisor: null })
    expect(campusProgramLabel(program)).toContain('رفع المستندات')
    expect(campusDoor('study-hall', context, program)).toMatchObject({
      access: 'door', message: expect.stringContaining('لم يكتمل'), href: '/apply?tab=track',
    })
    expect(campusDoor('meetings', context, program).access).toBe('hidden')
    expect((await finish(id)).status).toBe(400)
    viewer = other
    const unrelated = await readCampusContext()
    expect(unrelated.programs.some(p => p.id === programId)).toBe(false)
    expect(unrelated.cards.some(c => c.programId === programId && c.label === 'تتبّع الطلب')).toBe(false)
    expect((await uploadId(id)).status).toBe(403)
    expect((await finish(id)).status).toBe(403)
    viewer = student
    const application = () => raw.admissionApplication.findUniqueOrThrow({ where: { id }, include: { files: true, payments: true } })
    const submissions = () => raw.auditLog.count({ where: { entityId: id, action: 'SUBMIT_ADMISSION' } })
    expect(await application()).toMatchObject({ status: 'UPLOADING_DOCUMENTS', supervisorId: null, files: [{ docType: 'PHOTO' }], payments: [] })
    expect(await submissions()).toBe(0)
    expect((await uploadId(id)).status).toBe(200)
    expect((await uploadId(id)).status).toBe(200)
    expect((await application()).files.map(f => f.docType).sort()).toEqual(['ID', 'PHOTO'])
    expect((await finish(id)).status).toBe(200) // discard the receipt, then retry
    const retry = await finish(id)
    expect(retry.status).toBe(200)
    expect(retry.body.reference).toBe(staged.body.reference)
    expect(await application()).toMatchObject({
      status: 'AWAITING_FEE', supervisorId: null,
      payments: [{ purpose: 'APPLICATION_FEE', invoiceNo: retry.body.invoice.invoiceNo, status: 'UNPAID' }],
    })
    expect(await submissions()).toBe(1)
    expect(finalizeEmails).toBe(1)
    expect(await raw.enrollment.count({ where: { userId: student.id, programId } })).toBe(0)
  } finally {
    viewer = student
    await raw.program.update({ where, data: { admissionRules: admissionRules as object } })
    await raw.user.delete({ where: { id: other.id } })
  }
}, 20000)
