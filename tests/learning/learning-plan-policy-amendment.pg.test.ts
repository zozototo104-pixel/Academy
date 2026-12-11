import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const u=new URL(url);if(u.hostname!=='127.0.0.1'||u.pathname!=='/flexible_ci')throw Error('Dedicated local flexible_ci database required')}
const pg=url?test:test.skip
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='policy-'+crypto.randomUUID(),programId=tag+'-p'
const actorFor=(name:string,role:string)=>({id:tag+'-'+name,name,role})
const admin=actorFor('admin','ADMIN'),supervisor=actorFor('supervisor','SUPERVISOR'),other=actorFor('other','SUPERVISOR'),student=actorFor('student','STUDENT')
const staff=[admin,supervisor,other,student];let actor=admin
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
const {GET,PATCH}=await import('../../src/app/api/learning-plans/route')
const request=(body?:object)=>new NextRequest('http://localhost/api/learning-plans?programId='+programId,body?{method:'PATCH',body:JSON.stringify(body)}:{})
const propose=(revision:number,teachingMode='HYBRID',contentPolicy='PROGRESSIVE')=>PATCH(request({action:'proposePolicy',programId,revision,teachingMode,contentPolicy,reason:'Teaching schedule and gradual delivery'}))
const decide=(revision:number,proposalId:string,decision:string,reason='Rationale for this decision')=>PATCH(request({action:'decidePolicy',programId,revision,proposalId,decision,reason}))
const plan=()=>db.programLearningPlan.findUniqueOrThrow({where:{programId}})
beforeAll(async()=>{
  if(!url)return
  await db.user.createMany({data:staff.map(s=>({...s,email:s.id+'@example.test',password:'test-only'}))})
  await db.program.create({data:{id:programId,slug:programId,titleAr:'سياسة تدريس تجريبية',category:'DIPLOMA',description:'test'}})
  await db.programLearningPlan.create({data:{programId,supervisorId:supervisor.id,status:'APPROVED',approvedAt:new Date(),outline:'outline',assessmentPlan:'existing method'}})
})
afterAll(async()=>{
  if(url){
    await db.learningPlanPolicyAmendment.deleteMany({where:{programId}})
    await db.learningCohort.deleteMany({where:{programId}})
    await db.program.deleteMany({where:{id:programId}})
    await db.auditLog.deleteMany({where:{entityId:programId}})
    await db.notification.deleteMany({where:{userId:{in:staff.map(s=>s.id)}}})
    await db.user.deleteMany({where:{id:{in:staff.map(s=>s.id)}}})
  }
  await db.$disconnect()
})
pg('policy proposals keep effective data intact until a versioned administrative decision and protect existing cohorts',async()=>{
  const original=await plan()
  actor=admin;expect((await propose(1)).status).toBe(403)
  actor=other;expect((await propose(1)).status).toBe(404)
  actor=student;expect((await propose(1)).status).toBe(403)
  actor=supervisor
  expect((await propose(1,'SELF_STUDY','PRELOADED')).status).toBe(400)
  const pair=await Promise.all([propose(1),propose(1)])
  expect(pair.map(r=>r.status).sort()).toEqual([200,409])
  const first=(await pair.find(r=>r.ok)!.json()).proposal
  expect(await plan()).toEqual(original)
  expect((await (await GET(request())).json()).plans[0].policyAmendments[0]).toMatchObject({id:first.id,status:'PENDING',baseRevision:1})
  expect((await decide(1,first.id,'APPROVED')).status).toBe(403)
  actor=admin
  expect((await decide(1,first.id,'RETURNED','   ')).status).toBe(400)
  const returned=(await (await decide(1,first.id,'RETURNED')).json()).proposal
  expect(returned.status).toBe('RETURNED');expect(returned.decisionReason).toBe('Rationale for this decision')
  expect((await decide(1,first.id,'APPROVED')).status).toBe(409)
  expect(await plan()).toEqual(original)
  actor=supervisor;const revised=(await (await propose(1)).json()).proposal
  await db.programLearningPlan.update({where:{programId},data:{revision:{increment:1}}})
  actor=admin
  expect((await decide(1,revised.id,'APPROVED')).status).toBe(409)
  expect((await decide(2,revised.id,'APPROVED')).status).toBe(409)
  expect((await decide(2,revised.id,'REJECTED')).status).toBe(200)
  expect((await plan()).teachingMode).toBe('SELF_STUDY')
  actor=supervisor;const clean=(await (await propose(2)).json()).proposal
  actor=admin
  expect((await (await GET(request())).json()).plans[0].policyApprovalBlockedByUse).toBe(false)
  const choices=await Promise.all([decide(2,clean.id,'APPROVED'),decide(2,clean.id,'APPROVED')])
  expect(choices.map(r=>r.status).sort()).toEqual([200,409])
  expect(await plan()).toMatchObject({revision:3,status:'APPROVED',teachingMode:'HYBRID',contentPolicy:'PROGRESSIVE',outline:original.outline,assessmentPlan:original.assessmentPlan})
  expect(await db.auditLog.count({where:{entityId:programId,action:'LEARNING_PLAN_POLICY_APPROVED'}})).toBe(1)
  expect(await db.notification.count({where:{userId:supervisor.id,title:'اعتُمد اقتراح سياسة التدريس'}})).toBe(1)
  actor=supervisor;const operational=(await (await propose(3,'HUMAN_LED','MIXED')).json()).proposal
  await db.learningCohort.create({data:{programId,title:'Existing cohort',planRevision:3,startPolicy:'MANUAL'}})
  actor=admin
  expect((await (await GET(request())).json()).plans[0].policyApprovalBlockedByUse).toBe(true)
  expect((await decide(3,operational.id,'APPROVED')).status).toBe(409)
  expect(await plan()).toMatchObject({revision:3,teachingMode:'HYBRID',contentPolicy:'PROGRESSIVE'})
  expect((await db.learningPlanPolicyAmendment.findUniqueOrThrow({where:{id:operational.id}})).status).toBe('PENDING')
  actor=other;expect((await (await GET(request())).json()).plans).toEqual([])
})
