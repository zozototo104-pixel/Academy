/// <reference types="bun-types" />
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'

const url = process.env.FEE_TRANSITION_TEST_DB
const parsed = url ? new URL(url) : null
if (url && (url !== process.env.DATABASE_URL || url !== process.env.DIRECT_URL ||
    parsed?.protocol !== 'postgresql:' || parsed.hostname !== '127.0.0.1' ||
    parsed.port !== '55489' || parsed.pathname !== '/academy_fee_transition' || parsed.search || parsed.hash)) {
  throw Error('Dedicated local fee transition fixture required')
}
if (process.env.FEE_TRANSITION_TEST_REQUIRED === '1' && !url) throw Error('Required fee transition fixture missing')
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_fee_transition' } } })
const competing = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_fee_transition' } } })
const tag = 'fee-transition-' + crypto.randomUUID()
const student = tag + '-student', admin = tag + '-admin', program = tag + '-program'
const admission = tag + '-admission', fee = tag + '-fee', tuition = tag + '-tuition'
const email = (id: string) => id + '@example.invalid'
let ready = false

mock.module('@/lib/db', () => ({ db }))
// Use the actual database notification writer; only external mail is isolated.
const mailer = await import('@/lib/mailer')
mock.module('@/lib/mailer', () => ({
  ...mailer,
  emailPaymentReceipt: async () => true,
  emailFinalRegistration: async () => true,
  emailCertificateIssued: async () => true,
}))
const { finalizeAdmissionAfterSettlement } = await import('@/lib/settle-payment')

beforeAll(async () => {
  if (!url) return
  const [identity] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (identity?.name !== 'academy_fee_transition' || await db.user.count()) throw Error('Expected empty disposable database')
  await db.user.createMany({ data: [student, admin].map(id => ({
    id, email: email(id), password: 'synthetic-only', name: 'QA', status: 'ACTIVE',
    role: id === admin ? 'ADMIN' : 'STUDENT',
  })) })
  await db.program.create({ data: {
    id: program, slug: program, titleAr: 'QA programme', description: 'Synthetic', category: 'DIPLOMA', price: 350,
  } })
  await db.admissionApplication.create({ data: {
    id: admission, reference: admission, fullName: 'QA', email: email(student), phone: '0000', country: 'TEST',
    education: 'HIGH_SCHOOL', program: 'QA programme', programId: program, userId: student, status: 'AWAITING_FEE',
  } })
  await db.payment.createMany({ data: [
    { id: fee, invoiceNo: fee, userId: student, admissionId: admission, purpose: 'APPLICATION_FEE',
      description: 'Synthetic application fee', amount: 30, amountCents: 3000, status: 'PAID', receiptNo: tag + '-receipt', paidAt: new Date() },
    { id: tuition, invoiceNo: tuition, userId: student, admissionId: admission, purpose: 'TUITION',
      description: 'Synthetic tuition', amount: 350, amountCents: 35000, status: 'UNPAID' },
  ] })
  ready = true
})
beforeEach(async () => {
  if (!ready) return
  await db.admissionApplication.update({ where: { id: admission }, data: { status: 'AWAITING_FEE' } })
  await db.payment.update({ where: { id: fee }, data: { status: 'PAID', waiverType: null, waiverStatus: null } })
  await db.notification.deleteMany({ where: { userId: { in: [student, admin] } } })
})
afterAll(async () => {
  if (!url) return
  try {
    if (ready) {
      await db.notification.deleteMany({ where: { userId: { in: [student, admin] } } })
      await db.payment.deleteMany({ where: { id: { in: [fee, tuition] } } })
      await db.admissionApplication.deleteMany({ where: { id: admission } })
      await db.program.deleteMany({ where: { id: program } })
      await db.user.deleteMany({ where: { id: { in: [student, admin] } } })
    }
  } finally { await Promise.all([db.$disconnect(), competing.$disconnect()]) }
})

for (const source of ['PAYMENT', 'WAIVER'] as const) {
  for (const newer of ['DOCUMENTS_NEED_REPLACEMENT', 'REJECTED', null] as const) {
    pg(`${source}: preserves ${newer ?? 'normal transition and idempotency'}`, async () => {
      if (source === 'WAIVER') await db.payment.update({ where: { id: fee }, data: {
        status: 'WAIVED', waiverType: 'APPLICATION_FEE', waiverStatus: 'APPROVED',
      } })
      const before = await db.payment.findUniqueOrThrow({ where: { id: fee } })
      let intercepted = false
      const delegate = new Proxy(db.admissionApplication, {
        get(target, key, receiver) {
          if (key === 'findUnique') return async (args: Parameters<typeof target.findUnique>[0]) => {
            const snapshot = await target.findUnique(args)
            if (newer && !intercepted && args.where.id === admission) {
              intercepted = true
              expect(snapshot?.status).toBe('AWAITING_FEE')
              // Independent committed PostgreSQL write, deterministically
              // between the settlement's snapshot and its status write.
              await competing.admissionApplication.update({ where: { id: admission }, data: { status: newer } })
            }
            return snapshot
          }
          const value = Reflect.get(target, key, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      const client = new Proxy(db, {
        get(target, key, receiver) {
          if (key === 'admissionApplication') return delegate
          const value = Reflect.get(target, key, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      const result = await finalizeAdmissionAfterSettlement(client, admission, { source })
      expect(result?.feeSettled).toBe(true)
      expect(intercepted).toBe(Boolean(newer))
      const expected = newer ?? (source === 'PAYMENT' ? 'UNDER_REVIEW' : 'AWAITING_TUITION')
      const check = async () => {
        expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: admission } })).status).toBe(expected)
        expect(await db.notification.count({ where: { userId: admin, type: 'ADMISSION' } })).toBe(!newer && source === 'PAYMENT' ? 1 : 0)
        expect(await db.payment.findUniqueOrThrow({ where: { id: fee } })).toEqual(before)
        expect(await db.enrollment.count({ where: { userId: student, programId: program } })).toBe(0)
      }
      await check()
      await finalizeAdmissionAfterSettlement(client, admission, { source })
      await check()
    })
  }
}

// The competing enrollment belongs to another explicit admission for the
// same user and program. This is distinct from the legacy null-FK policy.
const foreignAdmission = tag + '-foreign-admission'
const foreignEnrollment = tag + '-foreign-enrollment'
for(const source of ['PAYMENT','WAIVER'] as const) for(const scenario of ['ACTIVE','PENDING_PAYMENT','P2002_WINNER'] as const) {
  pg(`${source}: preserves a ${scenario} enrollment with a different explicit admission FK`,async()=>{
    await db.admissionApplication.update({where:{id:admission},data:{status:'AWAITING_TUITION',studyModeChoice:'AI_SELF_STUDY'}})
    await db.payment.update({where:{id:tuition},data:{
      status:source==='WAIVER'?'WAIVED':'PAID', receiptNo:tag+'-settled-tuition', paidAt:new Date(),
      ...(source==='WAIVER'?{amount:0,amountCents:0,originalAmount:350,originalAmountCents:35000,waivedAmount:350,waivedAmountCents:35000,waiverType:'FULL_SCHOLARSHIP',waiverStatus:'APPROVED'}:{amount:350,amountCents:35000,originalAmount:null,originalAmountCents:null,waivedAmount:0,waivedAmountCents:0,waiverType:null,waiverStatus:null}),
    }})
    await db.admissionApplication.create({data:{id:foreignAdmission,reference:foreignAdmission,fullName:'QA',email:email(student),phone:'0000',country:'TEST',education:'HIGH_SCHOOL',program:'QA programme',programId:program,userId:student,status:'SUPERVISOR_ASSIGNED',studyModeChoice:'AI_SELF_STUDY'}})
    const foreignStatus=scenario==='ACTIVE'?'ACTIVE':'PENDING_PAYMENT'
    const insertWinner=()=>competing.enrollment.create({data:{id:foreignEnrollment,userId:student,programId:program,admissionId:foreignAdmission,status:foreignStatus,studyMode:'AI_SELF_STUDY'}})
    try {
      if(scenario!=='P2002_WINNER') await insertWinner()
      const before=await db.payment.findUniqueOrThrow({where:{id:tuition}})
      let intercepted=false
      const delegate=new Proxy(db.enrollment,{get(target,key,receiver){
        if(key==='create')return async(args:Parameters<typeof target.create>[0])=>{
          if(scenario==='P2002_WINNER'&&!intercepted){intercepted=true;await insertWinner()}
          return target.create(args)
        }
        const value=Reflect.get(target,key,receiver);return typeof value==='function'?value.bind(target):value
      }})
      const client=new Proxy(db,{get(target,key,receiver){if(key==='enrollment')return delegate;const value=Reflect.get(target,key,receiver);return typeof value==='function'?value.bind(target):value}})
      for(let attempt=0;attempt<2;attempt++){
        await finalizeAdmissionAfterSettlement(client,admission,{source,resume:true})
        expect((await db.admissionApplication.findUniqueOrThrow({where:{id:admission}})).status).toBe('AWAITING_TUITION')
        expect(await db.enrollment.findUniqueOrThrow({where:{id:foreignEnrollment}})).toMatchObject({admissionId:foreignAdmission,status:foreignStatus,academicStartedAt:null})
        expect(await db.enrollmentRulesSnapshot.count({where:{enrollmentId:foreignEnrollment}})).toBe(0)
        expect(await db.enrollmentSemesterState.count({where:{enrollmentId:foreignEnrollment}})).toBe(0)
        expect(await db.notification.count({where:{userId:student,type:'ADMISSION'}})).toBe(0)
        expect(await db.payment.findUniqueOrThrow({where:{id:tuition}})).toEqual(before)
      }
      expect(intercepted).toBe(scenario==='P2002_WINNER')
    } finally {
      await db.enrollment.deleteMany({where:{id:foreignEnrollment}})
      await db.admissionApplication.deleteMany({where:{id:foreignAdmission}})
    }
  })
}
