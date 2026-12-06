import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const u=new URL(url);if(u.hostname!=='127.0.0.1'||u.pathname!=='/flexible_ci')throw Error('isolated flexible_ci required')}
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const prefix='intake-'+crypto.randomUUID(),id=(s:string)=>prefix+'-'+s
const user=(s:string,role='SUPERVISOR')=>({id:id(s),name:s,email:id(s)+'@example.test',role,password:'fixture-only'})
const admin=user('admin','ADMIN'),sup=user('sup'),lee=user('lee'),sibling=user('sibling'),student=user('student','STUDENT')
let actor=admin
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
const api=await import('../../src/app/api/learning-materials/route')
const get=(q:string)=>api.GET(new NextRequest('http://localhost/api/learning-materials?'+q))
const patch=(m:string,r:number,action:string,extra:Record<string,unknown>={})=>api.PATCH(new NextRequest('http://localhost/api/learning-materials',{method:'PATCH',body:JSON.stringify({action,materialId:id(m),revision:r,...extra})}))
const assign=(m:string,r:number,extra:Record<string,unknown>={})=>patch(m,r,'assignIntake',{cohortId:id('c'),lecturerId:lee.id,assignmentRevision:1,bookId:id('book'),reason:'تسليم المصدر المحدد',...extra})
const receive=(m:string,r:number,book='book')=>patch(m,r,'receive',{bookId:id(book)})
const own=async()=>await (await get('view=assigned')).json()
beforeAll(async()=>{
  if(!url)return
  await db.user.createMany({data:[admin,sup,lee,sibling,student]})
  for(const p of ['p','q']){
    await db.program.create({data:{id:id(p),slug:id(p),titleAr:p,description:'fixture',category:'DIPLOMA'}})
    await db.programLearningPlan.create({data:{programId:id(p),supervisorId:sup.id,teachingMode:'HUMAN_LED',startPolicy:'MANUAL',contentPolicy:'PROGRESSIVE',outline:'test',assessmentPlan:'existing',status:'APPROVED',approvedAt:new Date()}})
  }
  for(const [c,p,actor] of [['c','p',lee.id],['d','p',sibling.id],['x','q',lee.id]]){
    await db.learningCohort.create({data:{id:id(c),programId:id(p),title:c,planRevision:1,startPolicy:'MANUAL'}})
    await db.learningCohortLecturerAssignment.create({data:{cohortId:id(c),lecturerId:actor}})
  }
  for(const [m,p] of [['m','p'],['secret','p'],['x','q']])await db.learningMaterialMilestone.create({data:{id:id(m),programId:id(p),title:m,semester:1,dueAt:new Date()}})
  for(const [b,p,semester] of [['book','p',1],['other','p',1],['wrong','p',2],['cross','q',1]] as const)await db.book.create({data:{id:id(b),programId:id(p),title:b,semester,storageKey:'private-test-key',textContent:'private-test-text'}})
})
afterAll(async()=>{
  if(url){
    const users=[admin,sup,lee,sibling,student].map(a=>a.id)
    await db.auditLog.deleteMany({where:{actorId:{in:users}}});await db.notification.deleteMany({where:{userId:{in:users}}})
    await db.learningMaterialMilestone.deleteMany({where:{id:{startsWith:prefix}}});await db.learningCohortLecturerAssignment.deleteMany({where:{cohortId:{startsWith:prefix}}});await db.learningCohort.deleteMany({where:{id:{startsWith:prefix}}})
    await db.programLearningPlan.deleteMany({where:{programId:{in:[id('p'),id('q')]}}});await db.book.deleteMany({where:{id:{startsWith:prefix}}});await db.program.deleteMany({where:{id:{in:[id('p'),id('q')]}}});await db.user.deleteMany({where:{id:{in:users}}})
  }
  await db.$disconnect()
})
;(url?test:test.skip)('nominated cohort lecturer receives exactly one assigned source without publication or program access',async()=>{
  actor=sup;expect((await assign('m',1)).status).toBe(403)
  actor=admin;expect((await assign('m',1,{cohortId:id('x')})).status).toBe(409)
  expect((await assign('m',1,{bookId:id('wrong')})).status).toBe(400);expect((await assign('m',1,{bookId:id('cross')})).status).toBe(400)
  expect((await assign('m',1)).status).toBe(200);expect((await assign('m',1)).status).toBe(409)
  expect(await db.learningMaterialMilestone.findUnique({where:{id:id('m')}})).toMatchObject({status:'EXPECTED',bookId:null,releasedAt:null,revision:2})
  actor=sibling;expect((await own()).materials).toEqual([]);expect((await receive('m',2)).status).toBe(404)
  actor=student;expect((await get('view=assigned')).status).toBe(403)
  actor=lee;expect((await get('programId='+id('p'))).status).toBe(404)
  expect((await get('view=assigned')).headers.get('cache-control')).toContain('no-store')
  const list=await own();expect(list.materials).toHaveLength(1)
  expect(list.materials[0]).toMatchObject({id:id('m'),revision:2,cohortTitle:'c',book:{id:id('book'),title:'book'}})
  for(const text of ['private-test-key','private-test-text',id('secret'),id('other'),sibling.id])expect(JSON.stringify(list)).not.toContain(text)
  expect((await receive('m',2,'other')).status).toBe(404);expect((await receive('secret',1)).status).toBe(404)
  expect((await patch('m',2,'release',{cohortId:id('c')})).status).toBe(404)
  // Revoked and then reactivated appointments must not resurrect the earlier handoff.
  await db.learningCohortLecturerAssignment.update({where:{cohortId_lecturerId:{cohortId:id('c'),lecturerId:lee.id}},data:{active:false,revision:2}})
  expect((await own()).materials).toEqual([]);expect((await receive('m',2)).status).toBe(404)
  await db.learningCohortLecturerAssignment.update({where:{cohortId_lecturerId:{cohortId:id('c'),lecturerId:lee.id}},data:{active:true,revision:3}})
  expect((await own()).materials).toEqual([]);expect((await receive('m',2)).status).toBe(404)
  actor=admin;expect((await assign('m',2)).status).toBe(409)
  expect((await assign('m',2,{assignmentRevision:3})).status).toBe(200)
  expect((await patch('m',3,'clearIntake',{reason:'تحديث التكليف'})).status).toBe(200)
  actor=lee;expect((await own()).materials).toEqual([]);actor=admin
  expect((await assign('m',4,{assignmentRevision:3})).status).toBe(200)
  actor=lee;const race=await Promise.all([receive('m',5),receive('m',5)]);expect(race.map(x=>x.status).sort()).toEqual([200,409])
  expect(await race.find(x=>x.status===200)!.json()).toEqual({material:{id:id('m'),revision:6,status:'RECEIVED'}})
  expect((await own()).materials).toEqual([]);expect((await patch('m',6,'confirm')).status).toBe(404)
  expect(await db.learningMaterialMilestone.findUnique({where:{id:id('m')}})).toMatchObject({bookId:id('book'),status:'RECEIVED',releasedAt:null,releaseCohortId:null})
  expect(await db.learningLecturerAssignment.count({where:{lecturerId:lee.id}})).toBe(0)
  expect(await db.auditLog.count({where:{actorId:lee.id,action:'LEARNING_MATERIAL_UPDATED',entityId:id('m')}})).toBe(1)
  actor=admin;expect((await patch('m',6,'reopen')).status).toBe(200)
  actor=lee;expect((await own()).materials).toEqual([]);expect((await receive('m',7)).status).toBe(404)
})
