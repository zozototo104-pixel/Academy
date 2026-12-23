import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'

// Never execute fixture writes against a hosted database.
const url = process.env.ACADEMY_ADMIN_DAILY_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/academy_audit_daily_admissions') {
    throw new Error('Expected a dedicated local academy_audit database')
  }
}
const pgTest = url ? test : test.skip
const raw = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_audit' } } })
let actor: any = { id: 'qa-daily-admin', role: 'ADMIN', status: 'ACTIVE', email: 'qa.admin@aact.test' }
mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor }))
mock.module('@/lib/db', () => ({ db: raw }))
const { readCampusAdminFields } = await import('@/lib/campus-admin-facts')

const prefix = 'qa-admin-daily-'
const study = prefix+'study'
const service = prefix+'service'
const now = new Date('2026-12-23T18:00:00.000Z')
const yesterday = new Date('2026-12-22T21:59:59.999Z')
const start = new Date('2026-12-22T22:00:00.000Z')
const daytime = new Date('2026-12-23T10:00:00.000Z')
const end = new Date('2026-12-23T22:00:00.000Z')
const scope = { kind:'account' as const, actorId:actor.id, role:'ADMIN', enrollmentIds:[],admissionIds:[] }
const fields = ['submittedApplicationsToday','submittedAdmissionsToday','submittedServicesToday','resubmittedDocumentsToday','admissionsReviewReadyAfterFeeToday'] as const

async function cleanup() {
  await raw.auditLog.deleteMany({ where: { entity: 'AdmissionApplication', entityId: { startsWith: prefix } } })
  await raw.payment.deleteMany({ where: { admissionId: { startsWith: prefix } } })
  await raw.admissionApplication.deleteMany({ where: { id: { startsWith: prefix } } })
  await raw.program.deleteMany({ where: { id: { in: [study, service] } } })
}
async function app(suffix: string, status: string, date: Date, opts: { service?:boolean; complete?:boolean } = {}) {
  const id = prefix+suffix
  return raw.admissionApplication.create({ data: {
    id, reference:id, fullName: 'طالب QA اصطناعي', email:id+'@aact.test', phone:'000',
    country:'PS', education:'BACHELOR', program:'QA فقط', programId:opts.service?service:study,
    status, createdAt:date,
    ...(opts.complete ? { files:{create:[{docType:'ID',fileName:'qa.pdf',mimeType:'application/pdf',size:100}]} } : {}),
  } })
}
async function event(id: string, action: string, createdAt: Date) {
  return raw.auditLog.create({ data:{actorName:'QA only',entity:'AdmissionApplication',entityId:id,action,createdAt} })
}
async function pay(id: string, status: string, paidAt: Date | null, waiverApprovedAt?: Date) {
  return raw.payment.create({data:{admissionId:id,invoiceNo:id+'-fee',purpose:'APPLICATION_FEE',
    description:'QA only',amount:30,status,paidAt,waiverApprovedAt}})
}
beforeAll(async () => {
  if (!url) return
  await cleanup()
  for (const [id,cat] of [[study,'DIPLOMA'],[service,'SERVICE']]) await raw.program.create({data:{
    id,slug:id,titleAr:'QA فقط',description:'اختبار معزول',category:cat,admissionRules:{requiredDocuments:['ID']},
  }})
  // Yesterday's draft first officially submitted at today's exact Gaza midnight.
  const oldDraft=await app('draft-yesterday','AWAITING_FEE',yesterday,{complete:true})
  await event(oldDraft.id,'SUBMIT_ADMISSION',start)
  // A draft created today is not a submitted application.
  await app('draft-today','UPLOADING_DOCUMENTS',daytime)
  // A replacement after yesterday's submission does not create a new request.
  const replacement=await app('replacement','UNDER_REVIEW',yesterday,{complete:true})
  await event(replacement.id,'SUBMIT_ADMISSION',yesterday)
  await event(replacement.id,'RESUBMIT_ADMISSION_DOCUMENTS',daytime)
  await event(replacement.id,'RESUBMIT_ADMISSION_DOCUMENTS',daytime)
  await pay(replacement.id,'PAID',yesterday)
  const serviceNew=await app('service-new','UNDER_REVIEW',daytime,{service:true,complete:true})
  await event(serviceNew.id,'SUBMIT_SERVICE_REQUEST',daytime)
  // Old application paid today counts as ready after its fee, not as new.
  const oldPaid=await app('old-paid-today','UNDER_REVIEW',yesterday,{complete:true})
  await event(oldPaid.id,'SUBMIT_ADMISSION',yesterday)
  await pay(oldPaid.id,'PAID',daytime)
  const oldDuplicate=await app('old-duplicate','AWAITING_FEE',yesterday,{complete:true})
  await event(oldDuplicate.id,'SUBMIT_ADMISSION',yesterday)
  await event(oldDuplicate.id,'SUBMIT_ADMISSION',daytime)
  const newDuplicate=await app('new-duplicate','AWAITING_FEE',daytime,{complete:true})
  await event(newDuplicate.id,'SUBMIT_ADMISSION',daytime)
  await event(newDuplicate.id,'SUBMIT_ADMISSION',daytime)
  // A settled waiver, incomplete file, and already advanced application.
  const waived=await app('waived','UNDER_REVIEW',yesterday,{complete:true})
  await event(waived.id,'SUBMIT_ADMISSION',yesterday)
  await pay(waived.id,'WAIVED',null,daytime)
  const incomplete=await app('paid-incomplete','UNDER_REVIEW',yesterday)
  await event(incomplete.id,'SUBMIT_ADMISSION',yesterday)
  await pay(incomplete.id,'PAID',daytime)
  const processed=await app('paid-processed','AWAITING_TUITION',yesterday,{complete:true})
  await event(processed.id,'SUBMIT_ADMISSION',yesterday)
  await pay(processed.id,'PAID',daytime)
  const later=await app('next-midnight','AWAITING_FEE',end,{complete:true})
  await event(later.id,'SUBMIT_ADMISSION',end)
  // Orphan events and administrative edits are not submitted applications.
  await event(prefix+'missing','SUBMIT_ADMISSION',daytime)
  const edit=await app('admin-edited','PENDING',daytime)
  await event(edit.id,'UPDATE_ADMISSION_STATUS',daytime)
})
afterAll(async () => {
  if (url) await cleanup()
  await raw.$disconnect()
})
pgTest('daily administrative admission facts use official first events, Gaza dates, distinct requests and settled fee eligibility', async () => {
  expect(await readCampusAdminFields(fields,scope,now)).toEqual({status:'ok', counts:{
    submittedApplicationsToday:3,submittedAdmissionsToday:2,submittedServicesToday:1,
    resubmittedDocumentsToday:1,admissionsReviewReadyAfterFeeToday:2,
  }})
  expect(await readCampusAdminFields(['submittedApplicationsToday'],scope,now)).toEqual({status:'ok',counts:{submittedApplicationsToday:3}})
  const previous = await readCampusAdminFields(['submittedAdmissionsToday'],scope,yesterday)
  expect(previous.status).toBe('ok')
  if(previous.status==='ok')expect(previous.counts.submittedAdmissionsToday).toBe(6)
})
pgTest('daily counts deny different actor, non-admin, and non-account scope',async()=>{
  expect(await readCampusAdminFields(fields,{...scope,actorId:'other'},now)).toEqual({status:'not_accessible'})
  expect(await readCampusAdminFields(fields,{...scope,kind:'programme',programId:study},now)).toEqual({status:'not_accessible'})
  const saved=actor
  try { actor={ id:'qa-student',role:'STUDENT',status:'ACTIVE',email:'qa.student@aact.test' }
    expect(await readCampusAdminFields(fields,undefined,now)).toEqual({status:'not_accessible'})
  } finally { actor=saved }
})
