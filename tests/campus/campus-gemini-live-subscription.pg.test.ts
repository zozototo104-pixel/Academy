/// <reference types="bun-types" />
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { encryptSecret } from '@/lib/secret-crypto'

const url=process.env.CAMPUS_LIVE_SUBSCRIPTION_TEST_DB
const exact='postgresql://campus_live_fixture:campus_live_fixture_only@127.0.0.1:55498/academy_campus_live_fixture'
if (url && (url!==exact||process.env.DATABASE_URL!==exact||process.env.DIRECT_URL!==exact)) throw Error('Disposable campus Live database only')
if (process.env.CAMPUS_LIVE_SUBSCRIPTION_REQUIRED==='1'&&!url) throw Error('Required disposable database not configured')
const pgTest=url?test:test.skip
const database=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_campus_live_fixture'}}})
mock.module('@/lib/db',()=>({db:database}))
const {campusLiveAccessForUser,campusPaidKeyFingerprint,reserveCampusLiveSession,releaseUnissuedCampusLiveSession,CAMPUS_LIVE_ENABLED,CAMPUS_LIVE_PAID_KEY,CAMPUS_LIVE_PAID_ATTESTATION}=await import('@/lib/campus-gemini-live-access')
const {invoicePrefix,hash,voiceKey,save}=await import('@/lib/campus-access')
const oldEncryption=process.env.AACT_SECRETS_KEY
let admin:Awaited<ReturnType<typeof database.user.create>>,student:typeof admin,other:typeof admin
let paidInvoice:string,encrypted:string
async function createActor(role:'ADMIN'|'STUDENT'){
 const id='campus-live-qa-'+randomUUID()
 return database.user.create({data:{id,name:'اصطناعي',email:id+'@example.invalid',role,status:'ACTIVE',password:'fixture-only',emailVerifiedAt:new Date()}})
}
beforeAll(async()=>{
 if(!url)return
 const [identity]=await database.$queryRaw<{name:string;username:string}[]>`SELECT current_database() AS name,current_user AS username`
 expect(identity).toEqual({name:'academy_campus_live_fixture',username:'campus_live_fixture'})
 if(await database.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic fixture only')
 process.env.AACT_SECRETS_KEY=Buffer.alloc(32,8).toString('base64')
 encrypted=encryptSecret('synthetic-nonfunctional-provider-key')
 await save(CAMPUS_LIVE_PAID_KEY,encrypted);await save(CAMPUS_LIVE_PAID_ATTESTATION,campusPaidKeyFingerprint(encrypted));await save(CAMPUS_LIVE_ENABLED,'true')
 admin=await createActor('ADMIN');student=await createActor('STUDENT');other=await createActor('STUDENT')
 const p=await database.program.create({data:{slug:'campus-live-'+randomUUID(),titleAr:'برنامج اصطناعي',description:'QA',category:'DIPLOMA',active:true,maxStudyDays:90,semestersCount:1,academicApproved:true,academicReadinessStatus:'APPROVED'}})
 await database.enrollment.create({data:{userId:student.id,programId:p.id,status:'ACTIVE',studyMode:'AI_SELF_STUDY',academicStartedAt:new Date()}})
 paidInvoice=invoicePrefix(student.id,'voice')+'30-'+randomUUID()
 await database.payment.create({data:{invoiceNo:paidInvoice,userId:student.id,payerEmail:student.email,description:'Synthetic campus voice subscription',purpose:'CAMPUS_VOICE',amount:10,amountCents:1000,currency:'USD',status:'UNPAID',method:'DIRECT_PAYMENT'}})
})
afterAll(async()=>{await database.$disconnect();if(oldEncryption===undefined)delete process.env.AACT_SECRETS_KEY;else process.env.AACT_SECRETS_KEY=oldEncryption})
pgTest('active admin bypasses student subscription; student invoice pending does not',async()=>{
 expect((await campusLiveAccessForUser(admin))?.entitlement.permission).toBe('admin')
 expect(await campusLiveAccessForUser(student)).toBeNull()
 expect(await campusLiveAccessForUser(other)).toBeNull()
})
pgTest('only paid approved current owner subscription opens Live; manual, paused and expired are not paid eligibility',async()=>{
 await database.payment.update({where:{invoiceNo:paidInvoice},data:{status:'PAID',paidAt:new Date(),receiptNo:'synthetic-receipt-'+randomUUID()}})
 expect(await campusLiveAccessForUser(student)).toBeNull()
 await save(voiceKey(student.id),'manual');expect(await campusLiveAccessForUser(student)).toBeNull()
 await save(voiceKey(student.id),hash(paidInvoice)+':'+Date.now()+':paused');expect(await campusLiveAccessForUser(student)).toBeNull()
 await save(voiceKey(student.id),hash(paidInvoice)+':'+(Date.now()-31*86400000));expect(await campusLiveAccessForUser(student)).toBeNull()
 await save(voiceKey(student.id),hash(paidInvoice)+':'+Date.now())
 const access=await campusLiveAccessForUser(student);expect(access?.entitlement.permission).toBe('subscriber');expect(access?.entitlement.until).toBeGreaterThan(Date.now())
 expect(await campusLiveAccessForUser(other)).toBeNull()
 expect(await campusLiveAccessForUser({...student,status:'SUSPENDED'})).toBeNull()
})
pgTest('real concurrent campus leases serialize per actor without using academic credits or invoices',async()=>{
 const end=Date.now()+120000
 const [a,b]=await Promise.all([reserveCampusLiveSession(student,end),reserveCampusLiveSession(student,end)])
 expect([a,b].filter(Boolean)).toHaveLength(1)
 const lease=(a||b)!
 expect(await database.aiLiveSession.findUnique({where:{sessionId:lease.sessionId}})).toMatchObject({userId:student.id,purpose:'CAMPUS',status:'RESERVED',reservedMinutes:0,paidReserved:0,freeReserved:0})
 expect(await database.aiLiveCredit.count()).toBe(0);expect(await database.aiLiveUsage.count()).toBe(0)
 expect(await database.payment.count({where:{userId:student.id}})).toBe(1)
 await releaseUnissuedCampusLiveSession(other.id,lease.sessionId)
 expect((await database.aiLiveSession.findUnique({where:{sessionId:lease.sessionId}}))?.status).toBe('RESERVED')
 await releaseUnissuedCampusLiveSession(student.id,lease.sessionId)
 expect((await database.aiLiveSession.findUnique({where:{sessionId:lease.sessionId}}))?.status).toBe('SETTLED')
 expect(await reserveCampusLiveSession(student,end)).not.toBeNull()
})
pgTest('provider key rotation invalidates old attestation even for admin',async()=>{
 await save(CAMPUS_LIVE_PAID_KEY,encryptSecret('another-synthetic-key'));expect(await campusLiveAccessForUser(admin)).toBeNull()
 await save(CAMPUS_LIVE_PAID_KEY,encrypted);expect((await campusLiveAccessForUser(admin))?.entitlement.permission).toBe('admin')
 await save(CAMPUS_LIVE_ENABLED,'false');expect(await campusLiveAccessForUser(admin)).toBeNull()
})
