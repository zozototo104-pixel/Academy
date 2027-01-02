import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
import {manualUnitInclude,unitPackageRevision} from '../../src/lib/manual-unit-package'
import {deleteUnusedUnitPackage,lockUnitDeletion} from '../../src/lib/unit-deletion-protection'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const p=new URL(url);if(p.hostname!=='127.0.0.1'||p.pathname!=='/flexible_ci')throw Error('Dedicated local flexible_ci database required')}
const pgTest=url?test:test.skip
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='unit-race-'+crypto.randomUUID(),pid=tag+'-program',other=tag+'-other'
const users=['ADMIN','SUPERVISOR','SUPERVISOR','STUDENT'].map((role,i)=>({id:tag+'-'+i,email:tag+'-'+i+'@example.test',name:'QA '+i,password:'test-only',role}))
const [admin,supervisor,individual,student]=users
let actor=supervisor
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor,requireAdmin:async()=>{if(actor.role!=='ADMIN')throw Error('UNAUTHORIZED');return actor}}))
mock.module('@/lib/notify',()=>({notifyProgramNeedsQualityApproval:async()=>{},audit:async()=>{}}))
mock.module('@/lib/exam-attempt-notifications',()=>({notifyAttemptNeedsReview:async()=>{}}))
const manual=await import('../../src/app/api/supervisor/manual-units/route')
const adminUnits=await import('../../src/app/api/admin/program-units/route')
const detail=await import('../../src/app/api/exam/detail/route')
const request=(method:string,path:string,body?:unknown)=>new NextRequest('http://localhost'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})})
beforeAll(async()=>{
  if(!url)return
  await db.user.createMany({data:users})
  await db.program.createMany({data:[pid,other].map(id=>({id,slug:id,titleAr:id,description:'Isolated deletion race fixture',category:'DIPLOMA',semestersCount:2,maxStudyDays:365}))})
  await db.programLearningPlan.create({data:{programId:pid,supervisorId:supervisor.id,teachingMode:'HUMAN_LED',status:'APPROVED',approvedAt:new Date()}})
  await db.enrollment.create({data:{userId:student.id,programId:pid,status:'ACTIVE'}})
  await db.admissionApplication.create({data:{id:tag+'-individual',reference:tag+'-individual',fullName:student.name,email:student.email,phone:'123',country:'PS',education:'HIGH_SCHOOL',program:other,programId:other,userId:student.id,supervisorId:individual.id}})
})
afterAll(async()=>{
  if(url){
    await db.auditLog.deleteMany({where:{actorId:{in:users.map(u=>u.id)}}})
    await db.examAttempt.deleteMany({where:{userId:student.id,exam:{unit:{programId:pid}}}})
    await db.admissionApplication.deleteMany({where:{id:tag+'-individual',programId:other,userId:student.id}})
    await db.enrollment.deleteMany({where:{programId:pid,userId:student.id}})
    await db.program.deleteMany({where:{id:{in:[pid,other]}}})
    await db.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}})
  }
  await db.$disconnect()
})
const createUnit=async(title:string)=>{
  const unit=await db.unit.create({data:{programId:pid,order:1,semester:1,status:'APPROVED',title,content:'[]',exam:{create:{title:'Test',status:'READY',passScore:60,questions:{create:[{type:'MCQ',text:'Question',order:1,options:'["A","B"]',correctAnswer:'0',points:10}]}}}},include:manualUnitInclude})
  return {...unit,revision:unitPackageRevision(unit)}
}
type Fixture=Awaited<ReturnType<typeof createUnit>>
const start=(u:Fixture)=>{actor=student;return detail.POST(request('POST','/api/exam/detail',{examId:u.exam!.id}))}
const remove=(u:Fixture,adminPath:boolean)=>{
  actor=adminPath?admin:supervisor
  return adminPath
    ?adminUnits.DELETE(request('DELETE','/api/admin/program-units?programId='+pid+'&unitId='+u.id+'&force=true'))
    :manual.DELETE(request('DELETE','/api/supervisor/manual-units',{programId:pid,unitId:u.id,expectedRevision:u.revision,confirmCascade:true}))
}
pgTest('individual student supervision cannot read the shared authoring workspace',async()=>{
  actor=individual
  expect((await manual.GET(request('GET','/api/supervisor/manual-units?programId='+other))).status).toBe(403)
  const response=await manual.GET(request('GET','/api/supervisor/manual-units'))
  expect(response.status).toBe(200)
  expect((await response.json()).programs).toEqual([])
})
pgTest('started attempt survives both application deletion routes and direct cascading deletion',async()=>{
  for(const adminPath of [false,true]){
    const unit=await createUnit('Started guard '+adminPath)
    expect((await start(unit)).status).toBe(200)
    expect((await remove(unit,adminPath)).status).toBe(409)
    await expect((async()=>{await db.unit.delete({where:{id:unit.id}})})()).rejects.toMatchObject({code:'P2003'})
    expect(await db.examAttempt.count({where:{examId:unit.exam!.id,userId:student.id,status:'STARTED'}})).toBe(1)
  }
})
pgTest('start and delete requests racing on both paths cannot both succeed',async()=>{
  for(const adminPath of [false,true]){
    const unit=await createUnit('Concurrent guard '+adminPath)
    const [started,deleted]=await Promise.all([start(unit),remove(unit,adminPath)])
    expect(Number(started.status===200)+Number(deleted.status===200)).toBe(1)
    if(started.status===200){
      expect(deleted.status).toBe(409)
      expect(await db.examAttempt.count({where:{examId:unit.exam!.id,userId:student.id,status:'STARTED'}})).toBe(1)
      expect(await db.unit.count({where:{id:unit.id}})).toBe(1)
    }else{
      expect([404,409]).toContain(started.status)
      expect(deleted.status).toBe(200)
      expect(await db.examAttempt.count({where:{examId:unit.exam!.id}})).toBe(0)
      expect(await db.unit.count({where:{id:unit.id}})).toBe(0)
    }
  }
})
// Isolate the unrelated post-completion graduation and semester notices;
// completion itself and both deletion routes use the real PostgreSQL database.
mock.module('@/lib/enrollment-completion',()=>({registerGraduationRequest:async()=>null}))
mock.module('@/lib/semester-raise-hooks',()=>({matureSemesterRaisesAfterGrading:async()=>{}}))
const progress=await import('../../src/app/api/progress/route')
const complete=(u:Fixture)=>{actor=student;return progress.POST(request('POST','/api/progress',{programId:pid,unitId:u.id}))}
const savedCompletions=async()=>JSON.parse((await db.enrollment.findUniqueOrThrow({where:{userId_programId:{userId:student.id,programId:pid}}})).completedUnits||'[]') as string[]

pgTest('recorded reading prevents deletion and deleted units cannot be marked read',async()=>{
  for(const adminPath of [false,true]){
    const read=await createUnit('Read before deletion '+adminPath)
    expect((await complete(read)).status).toBe(200)
    expect((await remove(read,adminPath)).status).toBe(409)
    expect(await savedCompletions()).toContain(read.id)
    expect(await db.unit.count({where:{id:read.id}})).toBe(1)
    const deleted=await createUnit('Deleted before reading '+adminPath)
    expect((await remove(deleted,adminPath)).status).toBe(200)
    expect((await complete(deleted)).status).toBe(400)
    expect(await savedCompletions()).not.toContain(deleted.id)
  }
})
pgTest('reading and deletion cannot both succeed on either authorized path',async()=>{
  for(const adminPath of [false,true]){
    const unit=await createUnit('Read delete race '+adminPath)
    const [read,deleted]=await Promise.all([complete(unit),remove(unit,adminPath)])
    expect(Number(read.status===200)+Number(deleted.status===200)).toBe(1)
    if(read.status===200){
      expect(deleted.status).toBe(409)
      expect(await savedCompletions()).toContain(unit.id)
      expect(await db.unit.count({where:{id:unit.id}})).toBe(1)
    }else{
      expect(read.status).toBe(400)
      expect(deleted.status).toBe(200)
      expect(await savedCompletions()).not.toContain(unit.id)
      expect(await db.unit.count({where:{id:unit.id}})).toBe(0)
    }
  }
})
pgTest('concurrent unit completions preserve both progress records',async()=>{
  const a=await createUnit('Read concurrently A'),b=await createUnit('Read concurrently B')
  const responses=await Promise.all([complete(a),complete(b),complete(a)])
  expect(responses.map(r=>r.status)).toEqual([200,200,200])
  const saved=await savedCompletions()
  expect(saved).toContain(a.id)
  expect(saved).toContain(b.id)
  expect(saved.filter(id=>id===a.id)).toHaveLength(1)
})

pgTest('protected replacement failure rolls back earlier unused-unit deletion',async()=>{
  const unused=await createUnit('Unused replacement fixture')
  const used=await createUnit('Protected replacement fixture')
  expect((await start(used)).status).toBe(200)
  await expect(db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT "id" FROM "Program" WHERE "id" = ${pid} FOR UPDATE`
    await deleteUnusedUnitPackage(tx,pid,await lockUnitDeletion(tx,pid,unused.id))
    await deleteUnusedUnitPackage(tx,pid,await lockUnitDeletion(tx,pid,used.id))
  })).rejects.toThrow()
  expect(await db.unit.count({where:{id:unused.id}})).toBe(1)
  expect(await db.exam.count({where:{id:unused.exam!.id}})).toBe(1)
  expect(await db.examAttempt.count({where:{examId:used.exam!.id,status:'STARTED'}})).toBe(1)
  expect((await remove(unused,true)).status).toBe(200)
  expect(await db.unit.count({where:{id:unused.id}})).toBe(0)
})
