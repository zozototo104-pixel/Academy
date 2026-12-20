import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {AsyncLocalStorage} from 'node:async_hooks'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'

const opt=process.env.AACT_DIRECTOR_PG_PROOF==='1'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(opt){
  if(!url)throw Error('Disposably provisioned flexible_ci is required')
  const target=new URL(url)
  if(target.protocol!=='postgresql:'||target.hostname!=='127.0.0.1'||target.port!=='5432'||target.pathname!=='/flexible_ci')
    throw Error('This Director test accepts only loopback /flexible_ci')
}
const db=new PrismaClient({datasources:{db:{url:opt&&url?url:'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='director-proof-'+crypto.randomUUID()
const pid=tag+'-p'
const identity=(suffix:string,role:string)=>({id:tag+'-'+suffix,role,email:tag+'-'+suffix+'@example.test',status:'ACTIVE',emailVerifiedAt:new Date()})
const a=identity('a','STUDENT'),b=identity('b','STUDENT'),c=identity('c','STUDENT'),d=identity('d','STUDENT')
const author=identity('author','ADMIN'),approver=identity('approver','ADMIN'),other=identity('other','ADMIN')
const everyone=[a,b,c,d,author,approver,other]
const actors=everyone.map(user=>user.id)
const revision=new Date('2026-12-18T11:00:00Z')
const rid=(user:{id:string})=>user.id+'-appeal'
const session=new AsyncLocalStorage<typeof a>()
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({getCurrentUser:async()=>session.getStore()??null}))
mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
const booking=await import('../../src/app/api/campus/director/bookings/route')
const interview=await import('../../src/app/api/campus/director/interview/route')
const recommendation=await import('../../src/app/api/campus/director/recommendations/route')
const visits=await import('../../src/app/api/campus/director/reviewer-visits/route')
const keys=['VERCEL_ENV','AACT_CAMPUS_DIRECTOR_QA','AACT_CAMPUS_DIRECTOR_QA_SLOTS','AACT_CAMPUS_DIRECTOR_QA_REVIEWER_ID','AACT_CAMPUS_DIRECTOR_QA_APPROVER_ID']
const before=new Map(keys.map(k=>[k,process.env[k]]))
let verified=false

beforeAll(async()=>{
  if(!opt)return
  const [target]=await db.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
  if(target?.name!=='flexible_ci')throw Error('Wrong test database')
  verified=true
  Object.assign(process.env,{VERCEL_ENV:'preview',AACT_CAMPUS_DIRECTOR_QA:'true',
    AACT_CAMPUS_DIRECTOR_QA_REVIEWER_ID:author.id,AACT_CAMPUS_DIRECTOR_QA_APPROVER_ID:approver.id})
  await db.user.createMany({data:everyone.map(user=>({...user,name:'Director test fixture',password:'fixture-never-login'}))})
  await db.program.create({data:{id:pid,slug:pid,titleAr:'برنامج اصطناعي',category:'DIPLOMA',description:'Synthetic Director acceptance'}})
  for(const user of [a,b,c,d]){
    const enrollment=await db.enrollment.create({data:{userId:user.id,programId:pid,status:'ACTIVE'}})
    await db.reopenAppeal.create({data:{id:rid(user),userId:user.id,programId:pid,enrollmentId:enrollment.id,semester:1,
      reason:'Synthetic rejected case',status:'REJECTED',decidedAt:revision,decisionDeadline:revision}})
  }
})
afterAll(async()=>{
  if(verified){
    await db.campusDirectorRecommendation.deleteMany({where:{ownerId:{in:actors}}})
    await db.campusDirectorBooking.deleteMany({where:{ownerId:{in:actors}}})
    await db.notification.deleteMany({where:{userId:{in:actors}}})
    await db.reopenAppeal.deleteMany({where:{userId:{in:actors}}})
    await db.enrollment.deleteMany({where:{programId:pid}})
    await db.program.deleteMany({where:{id:pid}})
    await db.user.deleteMany({where:{id:{in:actors}}})
  }
  for(const [k,v] of before){if(v==null)delete process.env[k];else process.env[k]=v}
  await db.$disconnect()
})

async function call(actor:typeof a,fn:(req:NextRequest)=>Promise<Response>,path:string,body?:object){
  return session.run(actor,async()=>{
    const response=await fn(new NextRequest('http://localhost'+path,body?{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }:undefined))
    return {status:response.status,body:await response.json()}
  })
}
const proposed=(user:typeof a,startsAt:string)=>({action:'book',caseId:rid(user),caseType:'REOPEN_REJECTED',
  decidedAt:revision.toISOString(),startsAt,summary:'مراجعة القرار الاصطناعي'})
const bPath='/api/campus/director/bookings'
const rPath='/api/campus/director/recommendations'
const needed=opt?test:test.skip

needed('director concurrent bookings serialize the slot and the owner in disposable PostgreSQL',async()=>{
  const first=new Date(Date.now()+10*60_000).toISOString()
  const second=new Date(Date.now()+32*60_000).toISOString()
  const third=new Date(Date.now()+55*60_000).toISOString()
  process.env.AACT_CAMPUS_DIRECTOR_QA_SLOTS=JSON.stringify([first,second,third])
  const sameSlot=await Promise.all([call(a,booking.POST,bPath,proposed(a,first)),call(b,booking.POST,bPath,proposed(b,first))])
  expect(sameSlot.map(x=>x.status).sort()).toEqual([201,409])
  expect(await db.campusDirectorBooking.count({where:{startsAt:new Date(first),ownerId:{in:[a.id,b.id]}}})).toBe(1)
  const sameOwner=await Promise.all([call(c,booking.POST,bPath,proposed(c,second)),call(c,booking.POST,bPath,proposed(c,third))])
  expect(sameOwner.map(x=>x.status).sort()).toEqual([201,409])
  const owned=await db.campusDirectorBooking.findUniqueOrThrow({where:{activeOwnerId:c.id}})
  const again=await call(c,booking.POST,bPath,proposed(c,owned.startsAt.toISOString()))
  expect(again.status).toBe(200)
  expect(again.body.booking.id).toBe(owned.id)
  expect((await call(c,booking.POST,bPath,{action:'enter',bookingId:owned.id})).body.code).toBe('DIRECTOR_WAITING')
  process.env.AACT_CAMPUS_DIRECTOR_QA_SLOTS=JSON.stringify([new Date(+owned.startsAt+5*60_000).toISOString()])
  const overlap=await call(d,booking.POST,bPath,proposed(d,new Date(+owned.startsAt+5*60_000).toISOString()))
  expect(overlap.body.code).toBe('DIRECTOR_SLOT_TAKEN')
})

needed('director visited case keeps private text and produces exactly one scoped notification and decision',async()=>{
  const now=new Date(),start=new Date(+now-60_000),end=new Date(+now+10*60_000)
  const own=await db.campusDirectorBooking.create({data:{
    ownerId:d.id,caseId:rid(d),caseType:'REOPEN_REJECTED',caseDecidedAt:revision,summary:'Synthetic private summary',
    startsAt:start,endsAt:end,activeStartsAt:start,activeOwnerId:d.id,
  }})
  expect((await call(author,visits.GET,'/api/campus/director/reviewer-visits')).body.visits.some((v:{id:string})=>v.id===own.id)).toBe(false)
  expect((await call(d,booking.POST,bPath,{action:'enter',bookingId:own.id})).body.code).toBe('DIRECTOR_IN_SESSION')
  expect((await call(author,visits.GET,'/api/campus/director/reviewer-visits')).body.visits.some((v:{id:string})=>v.id===own.id)).toBe(true)
  const iPath='/api/campus/director/interview?booking='+own.id
  const text={body:'رسالة اختبار',messageKey:'fixture-replay-1234'}
  expect((await call(d,interview.POST,iPath,text)).status).toBe(200)
  expect((await call(d,interview.POST,iPath,text)).body.messages).toHaveLength(1)
  expect((await call(author,interview.POST,iPath,{...text,body:'رد المراجع'})).body.messages).toHaveLength(2)
  expect((await call(approver,interview.GET,iPath)).status).toBe(404)
  expect((await call(b,interview.GET,iPath)).status).toBe(404)
  expect((await call(d,booking.POST,bPath,{action:'end',bookingId:own.id})).status).toBe(200)
  expect((await call(d,interview.GET,iPath)).body.code).toBe('DIRECTOR_BOOKING_CLOSED')
  const make={action:'recommend',id:own.id,rationale:'مبررات اصطناعية لا تغيّر القرار الرسمي'}
  const raced=await Promise.all([call(author,recommendation.POST,rPath,make),call(author,recommendation.POST,rPath,make)])
  expect(raced.filter(x=>x.status===201)).toHaveLength(1)
  expect(raced.every(x=>[200,201,409].includes(x.status))).toBe(true)
  const saved=await db.campusDirectorRecommendation.findUniqueOrThrow({where:{bookingId:own.id}})
  expect(await db.notification.count({where:{userId:approver.id,link:'/campus/director/recommendations/'+saved.id}})).toBe(1)
  expect((await call(other,recommendation.POST,rPath,{action:'approve',id:saved.id})).status).toBe(403)
  const ownerView=await call(d,recommendation.GET,rPath+'?id='+saved.id)
  expect(ownerView.body.recommendations[0].rationale).toBeUndefined()
  expect((await call(b,recommendation.GET,rPath+'?id='+saved.id)).status).toBe(404)
  const decided=await Promise.all([
    call(approver,recommendation.POST,rPath,{action:'approve',id:saved.id}),
    call(approver,recommendation.POST,rPath,{action:'reject',id:saved.id}),
  ])
  expect(decided.map(x=>x.status).sort()).toEqual([200,409])
  expect((await db.reopenAppeal.findUniqueOrThrow({where:{id:rid(d)}})).status).toBe('REJECTED')
})
