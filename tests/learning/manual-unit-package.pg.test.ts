import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
import {manualUnitPackage} from '../../src/lib/manual-unit-package'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const p=new URL(url);if(p.hostname!=='127.0.0.1'||p.pathname!=='/flexible_ci')throw Error('Dedicated local flexible_ci database required')}
const pgTest=url?test:test.skip
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='manual-unit-'+crypto.randomUUID(),pid=tag+'-p',other=tag+'-other'
const users=['ADMIN','SUPERVISOR','SUPERVISOR','SUPERVISOR','SUPERVISOR','STUDENT'].map((role,i)=>({id:tag+'-'+i,email:tag+'-'+i+'@example.test',name:'QA '+i,password:'test-only',role}))
const [admin,supervisor,lecturer,cohortOnly,stranger,student]=users
let actor=supervisor
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor,requireAdmin:async()=>{if(actor.role!=='ADMIN')throw Error('UNAUTHORIZED');return actor}}))
mock.module('@/lib/notify',()=>({notifyProgramNeedsQualityApproval:async()=>{},audit:async()=>{}}))
const route=await import('../../src/app/api/supervisor/manual-units/route')
const guides=await import('../../src/app/api/admin/study-guides/route')
const req=(method:string,body?:unknown,path='/api/supervisor/manual-units')=>new NextRequest('http://localhost'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})})
const bundle=()=>({programId:pid,title:'Human unit',summary:'Written summary',semester:1,sourceBookId:null,objectives:['Explain principle'],content:[{heading:'Principle',body:'Human written explanation.'}],guide:{title:'Study guide',overview:'Human written overview',objectives:['Explain principle'],keyTerms:['Principle'],sections:[{title:'Principle',summary:'Explanation',outcomes:['Explain it']}],activities:['Practice it'],discussionQuestions:['Why does it work?'],sourceKnowledgeIds:[]},exam:{title:'Unit test',passScore:60,questions:[
  {type:'MCQ',text:'Choose the first answer',options:['First','Second'],correctAnswer:'0',points:10},
  {type:'TF',text:'A principle is applicable',options:['True','False'],correctAnswer:'0',points:10},
  {type:'ESSAY',text:'Explain the principle',options:[],modelAnswer:'Explain applicability',rubric:'Accuracy and reasoning',points:10}
]},reviewedExam:true,acknowledgeShared:true})
test('manual package requires complete unit, guide, exam and explicit review',()=>{
  const valid=bundle()
  expect(manualUnitPackage.safeParse(valid).success).toBe(true)
  expect(manualUnitPackage.safeParse({...valid,objectives:[]}).success).toBe(false)
  expect(manualUnitPackage.safeParse({...valid,guide:{...valid.guide,activities:[]}}).success).toBe(false)
  expect(manualUnitPackage.safeParse({...valid,exam:{...valid.exam,questions:[]}}).success).toBe(false)
  expect(manualUnitPackage.safeParse({...valid,reviewedExam:false}).success).toBe(false)
  expect(manualUnitPackage.safeParse({...valid,exam:{...valid.exam,questions:valid.exam.questions.map((q,i)=>i===0?{...q,correctAnswer:'1.5'}:q)}}).success).toBe(false)
})
beforeAll(async()=>{
  if(!url)return
  await db.user.createMany({data:users})
  await db.program.createMany({data:[pid,other].map(id=>({id,slug:id,titleAr:id,description:'Synthetic manual unit',category:'DIPLOMA',semestersCount:2}))})
  await db.programLearningPlan.create({data:{programId:pid,supervisorId:supervisor.id,teachingMode:'HUMAN_LED',status:'APPROVED',approvedAt:new Date()}})
  await db.learningLecturerAssignment.create({data:{programId:pid,lecturerId:lecturer.id}})
  await db.learningCohort.create({data:{id:tag+'-cohort',title:'Cohort',programId:pid,planRevision:1,startPolicy:'MANUAL'}})
  await db.learningCohortLecturerAssignment.create({data:{cohortId:tag+'-cohort',lecturerId:cohortOnly.id}})
})
afterAll(async()=>{
  if(url){
    await db.auditLog.deleteMany({where:{actorId:{in:users.map(u=>u.id)}}})
    await db.learningCohortLecturerAssignment.deleteMany({where:{cohortId:tag+'-cohort'}})
    await db.learningCohort.deleteMany({where:{programId:pid}})
    await db.enrollment.deleteMany({where:{programId:{in:[pid,other]}}})
    await db.program.deleteMany({where:{id:{in:[pid,other]}}})
    await db.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}})
  }
  await db.$disconnect()
})
pgTest('manual authoring scope, atomic package, admin publication, stale review and protected cascade',async()=>{
  for(const a of [cohortOnly,stranger,student]){
    actor=a
    expect((await route.POST(req('POST',bundle()))).status).toBe(403)
  }
  actor=supervisor
  expect((await route.POST(req('POST',{...bundle(),programId:other}))).status).toBe(403)
  expect((await route.POST(req('POST',{...bundle(),reviewedExam:false}))).status).toBe(400)
  expect(await db.unit.count({where:{programId:pid}})).toBe(0)
  const created=await route.POST(req('POST',bundle()))
  expect(created.status).toBe(200)
  const u=(await created.json()).unit
  expect(u.exam.questions).toHaveLength(3)
  expect(u.studyGuides).toHaveLength(1)
  expect(u.order).toBe(1)
  expect(u.studyGuides[0].status).toBe('DRAFT')
  actor=admin
  expect((await guides.PATCH(req('PATCH',{id:u.studyGuides[0].id,status:'PUBLISHED'},'/api/admin/study-guides'))).status).toBe(200)
  actor=lecturer
  const current=(await (await route.GET(req('GET',undefined,'/api/supervisor/manual-units?programId='+pid))).json()).units[0]
  const patch={...bundle(),unitId:u.id,expectedRevision:current.revision,summary:'Revised human summary',exam:{...bundle().exam,questions:bundle().exam.questions.map((q,i)=>({...q,id:current.exam.questions[i].id}))}}
  expect((await route.POST(req('POST',{...patch,reviewedExam:false}))).status).toBe(400)
  const edited=await route.POST(req('POST',patch))
  expect(edited.status).toBe(200)
  const updated=(await edited.json()).unit
  expect(updated.summary).toBe('Revised human summary')
  expect(updated.exam.questions.map((q:any)=>q.id)).toEqual(current.exam.questions.map((q:any)=>q.id))
  expect((await route.POST(req('POST',patch))).status).toBe(409)
  await db.examAttempt.create({data:{userId:student.id,examId:updated.exam.id,status:'GRADED',score:80,passed:true}})
  const used=(await (await route.GET(req('GET',undefined,'/api/supervisor/manual-units?programId='+pid))).json()).units[0]
  const remove=(revision:string)=>route.DELETE(req('DELETE',{programId:pid,unitId:u.id,expectedRevision:revision,confirmCascade:true}))
  expect((await remove(used.revision)).status).toBe(409)
  expect(await db.examAttempt.count({where:{examId:updated.exam.id}})).toBe(1)
  await db.examAttempt.deleteMany({where:{examId:updated.exam.id}})
  await db.questionBankItem.create({data:{programId:pid,unitId:u.id,type:'MCQ',text:'Unit bank question'}})
  await db.programAssignment.create({data:{programId:pid,unitId:u.id,title:'Unit task',description:'Task'}})
  const fresh=(await (await route.GET(req('GET',undefined,'/api/supervisor/manual-units?programId='+pid))).json()).units[0]
  expect((await remove(fresh.revision)).status).toBe(200)
  expect(await db.unit.count({where:{id:u.id}})).toBe(0)
  expect(await db.exam.count({where:{id:updated.exam.id}})).toBe(0)
  expect(await db.question.count({where:{examId:updated.exam.id}})).toBe(0)
  expect(await db.programStudyGuide.count({where:{unitId:u.id}})).toBe(0)
  expect(await db.questionBankItem.count({where:{unitId:u.id}})).toBe(0)
  expect(await db.programAssignment.count({where:{unitId:u.id}})).toBe(0)
})
