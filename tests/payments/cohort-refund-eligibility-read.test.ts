import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const programId='qa-program',student='qa-student',other='qa-waiter'
const actor={id:'qa-admin',role:'ADMIN',name:'QA'}
let requests:Array<{programId:string;userId:string;status:string}>=[]
let queries:unknown[]=[]
let pageTwoHistory=false
let historyQueries:unknown[]=[]
const now=new Date('2026-12-01T09:00:00Z')
const enrollment={id:'qa-enrollment',userId:student,programId,status:'PENDING_PAYMENT',admissionId:null,academicStartedAt:null,user:{name:'QA'}}
const waiting={admissionId:'qa-admission', userId:other,programId,user:{name:'QA waiting'},cohortId:'new',activatedAt:null,releasedAt:null}
const row=(id:string,history=false)=>({
  id,programId,planRevision:1,activatedAt:null,amendments:[],status:'COLLECTING',
  members:[{enrollmentId:enrollment.id,enrollment:history&&pageTwoHistory?{...enrollment,status:'WAITING_HUMAN_COHORT',admissionId:'qa-exact-admission'}:enrollment,releasedAt:history?now:null}],
  waitingRegistrations:history?[]:[waiting],
  waitingHistory:history?[{admissionId:waiting.admissionId,releasedAt:now,waiting}]:[],
  refundRequests:[], _count:{refundRequests:90,waitingHistory:history?52:0},
})
const db={
  programLearningPlan:{findFirst:async()=>({revision:1,status:'APPROVED',deferredEnrollmentEnabled:true})},
  learningCohort:{findMany:async()=>[row('new'),row('old',true)]},
  enrollment:{findMany:async()=>[]},
  learningCohortWaitingHistory:{findMany:async(args:unknown)=>{
    historyQueries.push(args)
    return [{cohortId:'old',admissionId:'qa-exact-admission',releasedAt:now,
      waiting:{userId:student,programId,activatedAt:null,cohortId:null}}]
  }},
  learningCohortRefundRequest:{findMany:async({where}:{where:{programId:string;userId:{in:string[]};status:{in:string[]}}})=>{
    queries.push(where)
    return requests.filter(x=>x.programId===where.programId&&where.userId.in.includes(x.userId)&&where.status.in.includes(x.status)).map(x=>({userId:x.userId}))
  }},
}
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
const waitingLib=await import('@/lib/learning-waiting-registration')
mock.module('@/lib/learning-waiting-registration',()=>({...waitingLib,eligibleWaitingAdmissions:async()=>new Set([waiting.admissionId])}))
const financeLib=await import('@/lib/learning-cohort-finance-rules')
mock.module('@/lib/learning-cohort-finance-rules',()=>({...financeLib,cohortPaidRefundBlockedEnrollments:async()=>new Set()}))
const {GET}=await import('@/app/api/learning-cohorts/route')
const read=async()=>{
  const res=await GET(new NextRequest('https://example.invalid/api/learning-cohorts?programId='+programId))
  expect(res.status).toBe(200)
  const {cohorts}=await res.json()
  return cohorts
}
beforeEach(()=>{requests=[];queries=[];historyQueries=[];pageTwoHistory=false;actor.role='ADMIN'})
for(const status of ['REQUESTED','APPROVED']){
  test(`a ${status} request hides refund eligibility on all four official views`,async()=>{
    requests=[{programId,userId:student,status},{programId,userId:other,status}]
    const [current,history]=await read()
    expect(current.members[0].canRequestRefund).toBe(false)
    expect(current.waiting[0].canRequestRefund).toBe(false)
    expect(history.releasedMembers[0].canRequestRefund).toBe(false)
    expect(history.releasedWaiting[0].canRequestRefund).toBe(false)
    expect(queries).toHaveLength(1)
  })
}
test('rejection or unrelated program preserves otherwise eligible rows and does not expose finance to supervisor',async()=>{
  requests=[{programId,userId:student,status:'REJECTED'},{programId,userId:other,status:'REJECTED'},{programId:'other',userId:student,status:'REQUESTED'}]
  const [current,history]=await read()
  expect(current.members[0].canRequestRefund).toBe(true)
  expect(current.waiting[0].canRequestRefund).toBe(true)
  expect(history.releasedMembers[0].canRequestRefund).toBe(true)
  expect(history.releasedWaiting[0].canRequestRefund).toBe(true)
  actor.role='SUPERVISOR';queries=[]
  const [supervised,old]=await read()
  expect(supervised.members[0].canRequestRefund).toBeUndefined()
  expect(supervised.waiting[0].canRequestRefund).toBeUndefined()
  expect(old.releasedMembers).toBeUndefined()
  expect(old.releasedWaiting).toBeUndefined()
  expect(queries).toHaveLength(1)
  expect((queries[0] as {userId:{in:string[]}}).userId.in).toEqual([student])
})

test('released WAITING enrollment uses exact historical evidence even outside the visible waiting page',async()=>{
  pageTwoHistory=true
  const [,history]=await read()
  expect(history.releasedWaiting.map((x:{admissionId:string})=>x.admissionId)).not.toContain('qa-exact-admission')
  expect(history.releasedMembers[0].canRequestRefund).toBe(true)
  expect(historyQueries).toHaveLength(1)
  requests=[{programId,userId:student,status:'REQUESTED'}]
  const [,blocked]=await read()
  expect(blocked.releasedMembers[0].canRequestRefund).toBe(false)
})
