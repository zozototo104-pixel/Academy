import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const parsed=new URL(url);if(parsed.hostname!=='127.0.0.1'||parsed.pathname!=='/flexible_ci')throw Error('Dedicated local flexible_ci database required')}
const pgTest=url?test:test.skip
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='pub-'+crypto.randomUUID()
const pid=tag+'-new',legacyPid=tag+'-legacy',admin={id:tag+'-admin',role:'ADMIN',name:'Admin'},supervisor={id:tag+'-supervisor',role:'SUPERVISOR',name:'Supervisor'},student={id:tag+'-student',role:'STUDENT',name:'Student'}
const users=[admin,supervisor,student],ids=users.map(u=>u.id)
let actor:{id:string;role:string;name:string}=admin
mock.module('@/lib/db',()=>({db:raw}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
const publication=await import('../../src/app/api/learning-publication/route')
const plans=await import('../../src/app/api/learning-plans/route')
const monitor=await import('../../src/app/api/learning-academic-monitor/route')
const request=(path:string,method:string,body:unknown)=>new NextRequest('http://localhost/api/'+path,{method,body:JSON.stringify(body),headers:{'content-type':'application/json'}})
beforeAll(async()=>{
  if(!url)return
  await raw.user.createMany({data:users.map(u=>({...u,email:u.id+'@example.test',password:'test-only'}))})
  await raw.program.createMany({data:[pid,legacyPid].map(id=>({id,slug:id,titleAr:id,description:'A sufficiently detailed description for early publication testing.',category:'DIPLOMA',hours:90,price:350,semestersCount:2,admissionRules:{minEducation:'HIGH_SCHOOL'},active:false,registrationStatus:'CLOSED',academicApproved:false,academicReadinessStatus:'NEEDS_PREPARATION'}))})
  await raw.programLearningPlan.createMany({data:[pid,legacyPid].map(programId=>({programId,supervisorId:supervisor.id,teachingMode:'HUMAN_LED',contentPolicy:'PROGRESSIVE',startPolicy:'MINIMUM',minimumStudents:10,outline:'Academic plan and lecture hours',assessmentPlan:'Existing academic assessment rules',status:'APPROVED',approvedAt:new Date()}))})
  await raw.enrollment.create({data:{programId:legacyPid,userId:student.id,status:'ACTIVE'}})
})
afterAll(async()=>{
  if(url){
    await raw.auditLog.deleteMany({where:{actorId:{in:ids}}})
    await raw.notification.deleteMany({where:{userId:{in:ids}}})
    await raw.admissionApplication.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    await raw.enrollment.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    await raw.unit.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    await raw.book.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    await raw.programExam.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    await raw.programAssignment.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    await raw.programLearningPlan.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    await raw.program.deleteMany({where:{id:{in:[pid,legacyPid]}}})
    await raw.user.deleteMany({where:{id:{in:ids}}})
  }
  await raw.$disconnect()
})
pgTest('publish a new human-led programme for deferred admission without approving or starting its curriculum',async()=>{
  const publish=(programId:string,revision=1)=>publication.POST(request('learning-publication','POST',{programId,revision}))
  const old=await raw.program.findUniqueOrThrow({where:{id:legacyPid}})
  actor=supervisor
  expect((await publish(pid)).status).toBe(403)
  actor=admin
  expect((await publish(legacyPid)).status).toBe(409)
  expect(await raw.program.findUniqueOrThrow({where:{id:legacyPid}})).toEqual(old)
  expect((await publish(pid,2)).status).toBe(409)
  expect((await publish(pid)).status).toBe(200)
  const program=await raw.program.findUniqueOrThrow({where:{id:pid}})
  expect(program.active).toBe(true)
  expect(program.registrationStatus).toBe('OPEN')
  expect(program.academicApproved).toBe(false)
  expect(program.academicReadinessStatus).toBe('NEEDS_PREPARATION')
  const plan=await raw.programLearningPlan.findUniqueOrThrow({where:{programId:pid}})
  expect(plan.deferredEnrollmentEnabled).toBe(true)
  expect(plan.revision).toBe(2)
  expect((await publish(pid,2)).status).toBe(200)
  expect(await raw.auditLog.count({where:{entityId:pid,action:'LEARNING_REGISTRATION_PUBLISHED'}})).toBe(1)
  expect(await raw.book.count({where:{programId:pid}})).toBe(0)
  expect(await raw.unit.count({where:{programId:pid}})).toBe(0)
  expect(await raw.enrollment.count({where:{programId:pid}})).toBe(0)
  await raw.admissionApplication.create({data:{reference:tag+'-ref',program:pid,programId:pid,userId:student.id,fullName:student.name,email:student.id+'@example.test',phone:'000',country:'TEST',education:'HIGH_SCHOOL',status:'AWAITING_FEE'}})
  expect((await plans.PATCH(request('learning-plans','PATCH',{programId:pid,revision:2,action:'deferred',enabled:false}))).status).toBe(409)
})

pgTest('academic monitor reads actual records for assigned staff only and changes no academic approvals or assessment records',async()=>{
  const get=(programId:string)=>monitor.GET(new NextRequest('http://localhost/api/learning-academic-monitor?programId='+programId))
  actor=admin
  const before=await raw.program.findUniqueOrThrow({where:{id:pid}})
  const book=await raw.book.create({data:{programId:pid,title:'Reading in progress',semester:1,link:'https://example.test/private-source',textContent:'Extracted example text',linkReadStatus:'TEXT_EXTRACTED'}})
  const unit=await raw.unit.create({data:{programId:pid,title:'Draft unit',semester:1,order:1,status:'DRAFT',content:'[]',objectives:'[]'}})
  const exam=await raw.programExam.create({data:{programId:pid,title:'Exam under review',semester:1,status:'REVIEW'}})
  const assignment=await raw.programAssignment.create({data:{programId:pid,title:'Case study',description:'Review the case',semester:1,status:'PUBLISHED',points:10}})
  actor=supervisor
  const response=await get(pid)
  expect(response.status).toBe(200)
  const data=await response.json()
  expect(data.officialApproval).toBe(false)
  expect(data.semesters[0].counts.books).toBe(1)
  expect(data.semesters[0].counts.analyzedBooks).toBe(0)
  expect(data.semesters[0].counts.approvedUnitsWithObjectives).toBe(0)
  expect(data.semesters[0].counts.readySemesterExams).toBe(0)
  expect(data.semesters[0].counts.publishedAssignments).toBe(1)
  expect(data.semesters[0].issues).toContain('sourceAnalysis')
  expect(data.semesters[0].issues).toContain('unitReview')
  expect(data.semesters[0].issues).toContain('semesterExams')
  expect(data.semesters[0].issues).toContain('assignmentRubric')
  expect(data.semesters[0].books[0].link).toBeUndefined()
  expect(data.semesters[0].books[0].textContent).toBeUndefined()
  actor=student
  expect((await get(pid)).status).toBe(403)
  actor={...supervisor,id:'unassigned-supervisor'}
  expect((await get(pid)).status).toBe(404)
  actor=admin
  expect(await raw.program.findUniqueOrThrow({where:{id:pid}})).toEqual(before)
  expect(await raw.book.findUniqueOrThrow({where:{id:book.id}})).toEqual(book)
  expect(await raw.unit.findUniqueOrThrow({where:{id:unit.id}})).toEqual(unit)
  expect(await raw.programExam.findUniqueOrThrow({where:{id:exam.id}})).toEqual(exam)
  expect(await raw.programAssignment.findUniqueOrThrow({where:{id:assignment.id}})).toEqual(assignment)
})
