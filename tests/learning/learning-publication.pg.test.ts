import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {readFileSync} from 'node:fs'
import {NextRequest} from 'next/server'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const parsed=new URL(url);if(parsed.hostname!=='127.0.0.1'||parsed.pathname!=='/flexible_ci')throw Error('Dedicated local flexible_ci database required')}
const pgTest=url?test:test.skip
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='pub-'+crypto.randomUUID()
const pid=tag+'-new',legacyPid=tag+'-legacy',admin={id:tag+'-admin',role:'ADMIN',name:'Admin'},supervisor={id:tag+'-supervisor',role:'SUPERVISOR',name:'Supervisor'},student={id:tag+'-student',role:'STUDENT',name:'Student'}
const otherSupervisor={id:tag+'-other-supervisor',role:'SUPERVISOR',name:'Other supervisor'}
const users=[admin,supervisor,student,otherSupervisor],ids=users.map(u=>u.id)
let actor:{id:string;role:string;name:string}=admin
mock.module('@/lib/db',()=>({db:raw}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor,getCurrentUser:async()=>({...actor,email:actor.id+'@example.test',emailVerifiedAt:new Date()})}))
// Real admission transaction and notices; only external boundaries are replaced.
const admissionEmails:string[]=[]
const removedUploads:string[]=[]
let uploadSequence=0
mock.module('@/lib/rate-limit',()=>({enforceApiRateLimit:()=>null,clientIpFromHeaders:()=>'127.0.0.1'}))
mock.module('@/lib/mailer',()=>({
  emailAdminNewAdmissionRequest:async()=>{},
  emailAdmissionSubmitted:async(email:string)=>{admissionEmails.push(email)},
  emailServiceRequestSubmitted:async()=>{},
}))
mock.module('@/lib/storage',()=>({
  getStorageDownloadPathForKey:()=>'',storageErrorMessage:()=> 'isolated storage error',
  storeFileBuffer:async({buffer,mimeType}:{buffer:Buffer;mimeType:string})=>({provider:'local',key:tag+'/photo-'+(++uploadSequence)+'.png',url:'',size:buffer.length,mimeType}),
  deleteStoredFile:async(key:string)=>{removedUploads.push(key);return true},
}))
mock.module('@/lib/admission-ai',()=>({resolveRules:()=>({requiredDocuments:['PHOTO'],minAge:16})}))
const admissions=await import('../../src/app/api/admissions/route')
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
    await raw.auditLog.deleteMany({where:{OR:[{actorId:{in:ids}},{entity:'LearningAcademicMonitorSnapshot',entityId:{in:[pid,legacyPid]}}]}})
    const reportKeys=[pid,legacyPid].map(id=>({idempotencyKey:{startsWith:`learning-monitor-report:${id}:`}}))
    const reportRecipients=await raw.notificationOutbox.findMany({where:{OR:reportKeys},select:{recipientUserId:true,title:true}})
    for(const row of reportRecipients){
      if(row.recipientUserId)await raw.notification.deleteMany({where:{userId:row.recipientUserId,type:'LEARNING_ACADEMIC_MONITOR_REPORT',title:row.title}})
    }
    await raw.notificationOutbox.deleteMany({where:{OR:reportKeys}})
    await raw.notification.deleteMany({where:{userId:{in:ids}}})
    await raw.payment.deleteMany({where:{userId:{in:ids}}})
    await raw.admissionApplication.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    await raw.enrollmentRulesSnapshot.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    await raw.enrollment.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    // Only remove attempts belonging to the isolated fixture users and programs.
    await raw.examAttempt.deleteMany({where:{userId:{in:ids},exam:{unit:{programId:{in:[pid,legacyPid]}}}}})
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
  // Submit through the real student API, rather than inserting an admission.
  actor=student
  const submit=async(consent?:string)=>{
    const fields:Record<string,string>={fullName:'طالب اختبار تجريبي',email:student.id+'@example.test',phone:'+12025550100',country:'أخرى',nationalId:'QA-TEST-12345',birthDate:'1995-01-01',education:'HIGH_SCHOOL',program:pid,programId:pid,acknowledged:'true'}
    if(consent!==undefined)fields.deferredStudyAcknowledged=consent
    const form=new FormData()
    for(const [k,v] of Object.entries(fields))form.append(k,v)
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0i8AAAAASUVORK5CYII=','base64')
    form.append('doc_PHOTO',new File([png],'test.png',{type:'image/png'}))
    const response=await admissions.POST(new NextRequest('http://localhost/api/admissions',{method:'POST',body:form}))
    return {status:response.status,body:await response.json()}
  }
  for(const consent of [undefined,'false']){
    const rejected=await submit(consent)
    expect(rejected.status).toBe(400)
    expect(rejected.body.code).toBe('DEFERRED_STUDY_CONSENT_REQUIRED')
  }
  expect(await raw.admissionApplication.count({where:{programId:pid}})).toBe(0)
  expect(await raw.payment.count({where:{userId:student.id}})).toBe(0)
  expect(admissionEmails).toHaveLength(0)
  expect(removedUploads).toHaveLength(2)
  const accepted=await submit('true')
  expect(accepted.status).toBe(200)
  const app=await raw.admissionApplication.findFirstOrThrow({where:{programId:pid,userId:student.id}})
  expect(app.status).toBe('AWAITING_FEE')
  expect(app.reference).toBe(accepted.body.reference)
  expect(app.deferredStudyProgramId).toBe(pid)
  const receipt=await raw.auditLog.findFirstOrThrow({where:{entityId:app.id,action:'DEFERRED_STUDY_ACKNOWLEDGED'}})
  expect(JSON.parse(receipt.details||'{}').programId).toBe(pid)
  expect(JSON.parse(receipt.details||'{}').notice).toContain('لا تبدأ الدراسة')
  const repeated=await submit('true')
  expect(repeated.status).toBe(200)
  expect(repeated.body.reference).toBe(app.reference)
  expect(repeated.body.invoice.invoiceNo).toBe(accepted.body.invoice.invoiceNo)
  expect(await raw.admissionApplication.count({where:{programId:pid}})).toBe(1)
  expect(await raw.payment.count({where:{admissionId:app.id,purpose:'APPLICATION_FEE'}})).toBe(1)
  expect(await raw.auditLog.count({where:{entityId:app.id,action:'DEFERRED_STUDY_ACKNOWLEDGED'}})).toBe(1)
  expect(await raw.learningWaitingRegistration.count({where:{programId:pid}})).toBe(0)
  expect(await raw.enrollment.count({where:{programId:pid}})).toBe(0)
  expect(admissionEmails).toEqual([student.id+'@example.test'])
  expect(removedUploads).toHaveLength(3)

  // A settled deferred admission is still AWAITING_TUITION in the workflow.
  // Its student-facing instructions must follow the actual reservation.
  const track = async () => {
    const response = await admissions.GET(new NextRequest('http://localhost/api/admissions?ref=' + app.reference))
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result.verified).toBe(true)
    return result.application
  }
  await raw.admissionApplication.update({where:{id:app.id},data:{status:'AWAITING_TUITION'}})
  expect((await track()).nextAction).toContain('إطلاق الدفعة')
  await raw.learningWaitingRegistration.create({data:{admissionId:app.id,programId:pid,userId:student.id}})
  try {
    await raw.payment.create({data:{invoiceNo:tag+'-grant',userId:student.id,admissionId:app.id,purpose:'TUITION',description:'QA scholarship',status:'WAIVED',amount:0,originalAmount:350,waivedAmount:350,waiverType:'FULL_SCHOLARSHIP',waiverStatus:'APPROVED'}})
    const reserved = await track()
    expect(reserved.status).toBe('AWAITING_TUITION')
    expect(reserved.cohortRegistration).toBe('RESERVED')
    expect(reserved.statusLabel).toContain('بانتظار إطلاق الدفعة')
    expect(reserved.tuitionPlan).toMatchObject({totalTuition:350,paidTuition:350,remainingTuition:0})
    const cohort = await raw.learningCohort.create({data:{programId:pid,title:'QA tracking cohort',planRevision:plan.revision,startPolicy:'MINIMUM',minimumStudents:plan.minimumStudents}})
    await raw.learningWaitingRegistration.update({where:{admissionId:app.id},data:{cohortId:cohort.id,activatedAt:new Date()}})
    await raw.admissionApplication.update({where:{id:app.id},data:{status:'SUPERVISOR_ASSIGNED'}})
    expect((await track()).nextAction).toContain('تم تفعيل قيدك الدراسي')
  } finally {
    await raw.learningWaitingRegistration.delete({where:{admissionId:app.id}})
    await raw.learningCohort.deleteMany({where:{programId:pid}})
    await raw.admissionApplication.update({where:{id:app.id},data:{status:app.status}})
  }

  expect(await raw.notification.count({where:{userId:student.id,type:'ADMISSION'}})).toBe(1)
  actor=admin
  expect((await plans.PATCH(request('learning-plans','PATCH',{programId:pid,revision:2,action:'deferred',enabled:false}))).status).toBe(409)
})

pgTest('academic monitor reads actual records for assigned staff only and changes no academic approvals or assessment records',async()=>{
  const get=(programId:string)=>monitor.GET(new NextRequest('http://localhost/api/learning-academic-monitor?programId='+programId))
  actor=admin
  const before=await raw.program.findUniqueOrThrow({where:{id:pid}})
  const book=await raw.book.create({data:{programId:pid,title:'Reading in progress',semester:1,link:'https://example.test/private-source',textContent:'Extracted example text',linkReadStatus:'TEXT_EXTRACTED'}})
  const unit=await raw.unit.create({data:{programId:pid,title:'Draft unit',semester:1,order:1,status:'DRAFT',content:'[]',objectives:'[]'}})
  const unitExam=await raw.exam.create({data:{unitId:unit.id,title:'Marked unit exam',status:'READY'}})
  await raw.question.create({data:{examId:unitExam.id,order:0,type:'ESSAY',text:'【يحتاج مراجعة】 PRIVATE_CONTENT',points:10}})
  const job=await raw.questionBankGenerationJob.create({data:{programId:pid,status:'PAUSED'}})
  const exam=await raw.programExam.create({data:{programId:pid,title:'Incomplete exam marked ready',semester:1,status:'READY'}})
  await raw.programQuestion.create({data:{examId:exam.id,order:0,type:'SHORT',text:'PRIVATE_Q',modelAnswer:'PRIVATE_ANSWER',status:'PUBLISHED',points:2}})
  await raw.bookReadJob.create({data:{programId:pid,bookId:book.id,totalPages:3,pagesDone:3,lastError:'BOOK_PAGE_ISSUES:'+JSON.stringify([{page:1,kind:'UNREADABLE',reason:'PRIVATE_ERROR'}])}})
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
  expect(data.semesters[0].exams[0].publishedQuestions).toBe(1)
  expect(data.semesters[0].books[0].pages).toEqual({total:3,processed:3,failedOrPartial:1})
  expect(data.semesters[0].issues).toContain('partialBookPages')
  expect(data.semesters[0].counts.readyUnitExams).toBe(0)
  expect(data.semesters[0].units[0].exam.needsReview).toBe(true)
  expect(data.questionGeneration.PAUSED).toBe(1)
  expect(JSON.stringify(data)).not.toContain('PRIVATE_CONTENT')
  const { captureLearningMonitorSnapshot }=await import('../../src/lib/learning-monitor-report-scan')
  const capture=(programId:string,time:string)=>captureLearningMonitorSnapshot(raw,programId,new Date(time))
  const saved=await Promise.all([capture(pid,'2026-12-05T00:05:00.000Z'),capture(pid,'2026-12-05T00:05:00.000Z')])
  expect(saved.filter(Boolean)).toHaveLength(1)
  expect(await capture(pid,'2026-12-05T22:00:00.000Z')).toBe(false)
  expect(await capture(legacyPid,'2026-12-05T22:00:00.000Z')).toBe(false)
  expect(await capture(pid,'2026-12-06T00:05:00.000Z')).toBe(true)
  expect(await capture(pid,'2026-12-05T23:00:00.000Z')).toBe(false)
  const verified=await (await get(pid)).json()
  expect(verified.snapshot.capturedAt).toBe('2026-12-06T00:05:00.000Z')
  expect(verified.snapshot.summary).toBeTruthy()
  const reportKind='LEARNING_ACADEMIC_MONITOR_REPORT'
  const reportOutbox=await raw.notificationOutbox.findMany({where:{kind:reportKind,idempotencyKey:{startsWith:`learning-monitor-report:${pid}:`},recipientUserId:{in:ids}}})
  expect(reportOutbox).toHaveLength(4)
  for(const recipient of [admin,supervisor]){
    const notices=await raw.notification.findMany({where:{userId:recipient.id,type:reportKind,title:{endsWith:pid}}})
    expect(notices).toHaveLength(2)
    expect(notices.some(n=>n.body===verified.snapshot.summary)).toBe(true)
    expect(notices.every(n=>!['PRIVATE_Q','PRIVATE_ANSWER','PRIVATE_ERROR','Reading in progress'].some(value=>n.body.includes(value)))).toBe(true)
    expect(reportOutbox.filter(n=>n.recipientUserId===recipient.id)).toHaveLength(2)
  }
  expect(reportOutbox.every(n=>n.status==='SENT'&&n.emailStatus==='SKIPPED')).toBe(true)
  expect(await raw.notification.count({where:{userId:{in:[student.id,otherSupervisor.id]},type:reportKind}})).toBe(0)
  expect(await raw.notificationOutbox.count({where:{idempotencyKey:{startsWith:`learning-monitor-report:${legacyPid}:`}}})).toBe(0)
  for(const value of ['PRIVATE_Q','PRIVATE_ANSWER','PRIVATE_ERROR','Reading in progress'])expect(JSON.stringify(verified.snapshot)).not.toContain(value)
  const plan=await raw.programLearningPlan.findUniqueOrThrow({where:{programId:pid}})
  await raw.programLearningPlan.update({where:{programId:pid},data:{revision:{increment:1}}})
  try {
    expect((await (await get(pid)).json()).snapshot).toBeNull()
  } finally {
    await raw.programLearningPlan.update({where:{programId:pid},data:{revision:plan.revision}})
  }
  await raw.questionBankGenerationJob.delete({where:{id:job.id}})
  for(const privateValue of ['PRIVATE_Q','PRIVATE_ANSWER','PRIVATE_ERROR'])expect(JSON.stringify(data)).not.toContain(privateValue)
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

pgTest('traditional assessment results and readiness stay identical in self, human and hybrid teaching plans',async()=>{
  const {calculateFinalGrade}=await import('../../src/lib/final-grade')
  const {calculateSemesterReadiness}=await import('../../src/lib/semester-readiness')
  const unit=await raw.unit.create({data:{programId:legacyPid,order:1,semester:1,title:'QA graded unit',status:'APPROVED',content:'[]',objectives:'["Explain the topic"]'}})
  const quiz=await raw.exam.create({data:{unitId:unit.id,title:'QA quiz',status:'READY'}})
  await raw.question.create({data:{examId:quiz.id,order:1,type:'MCQ',text:'QA question',points:10,options:'["A","B"]',correctAnswer:'0'}})
  await raw.examAttempt.create({data:{examId:quiz.id,userId:student.id,status:'GRADED',score:80,passed:true,aiGraded:true}})
  for(const [index,generatedBy] of ['AI','HUMAN'].entries()){
    const exam=await raw.programExam.create({data:{programId:legacyPid,semester:1,title:'QA '+generatedBy,status:'READY',generatedBy,totalPoints:100}})
    await raw.programQuestion.create({data:{examId:exam.id,order:1,type:'ESSAY',text:'QA question',points:100,status:'PUBLISHED'}})
    await raw.programExamAttempt.create({data:{examId:exam.id,userId:student.id,status:'GRADED',score:75+10*index,passed:true,...(generatedBy==='HUMAN'?{reviewedById:supervisor.id,reviewedAt:new Date(),appealStatus:'REVIEWED',finalScore:85}:{})}})
  }
  const assignment=await raw.programAssignment.create({data:{programId:legacyPid,title:'QA assessed case',description:'Case',semester:1,status:'PUBLISHED',points:10,weight:20,rubric:'Assess evidence'}})
  await raw.assignmentSubmission.create({data:{assignmentId:assignment.id,userId:student.id,status:'GRADED',score:8,gradedBy:supervisor.id}})
  await raw.programLearningPlan.delete({where:{programId:legacyPid}})
  const grade=()=>calculateFinalGrade({userId:student.id,programId:legacyPid,client:raw})
  const readiness=()=>calculateSemesterReadiness(student.id,legacyPid,1)
  const baseline=await grade()
  const beforeReadiness=await readiness()
  expect(baseline.components.find(c=>c.key==='quizzes')?.score).toBe(80)
  expect(baseline.components.find(c=>c.key==='assignments')?.score).toBe(80)
  expect(baseline.components.find(c=>c.key==='final_exam')?.score).toBe(80)
  expect(beforeReadiness.complete).toBe(true)
  const snapshot=await raw.enrollmentRulesSnapshot.findFirstOrThrow({where:{programId:legacyPid,userId:student.id}})
  const program=await raw.program.findUniqueOrThrow({where:{id:legacyPid}})
  const apply=(revision:number,action:string,extra:Record<string,unknown>={})=>plans.PATCH(request('learning-plans','PATCH',{programId:legacyPid,revision,action,...extra}))
  let revision=0
  for(const teachingMode of ['SELF_STUDY','HUMAN_LED','HYBRID']){
    actor=admin
    const settings={supervisorId:supervisor.id,teachingMode,contentPolicy:teachingMode==='SELF_STUDY'?'PRELOADED':'PROGRESSIVE',startPolicy:'IMMEDIATE',minimumStudents:null,maximumStudents:null,plannedStartAt:null}
    if(revision===0){
      const created=await plans.POST(request('learning-plans','POST',{programId:legacyPid,settings}))
      expect(created.status).toBe(201)
      revision=1
    }else{
      expect((await apply(revision,'reopen')).status).toBe(200)
      revision++
      expect((await apply(revision,'settings',{settings})).status).toBe(200)
      revision++
    }
    actor=supervisor
    expect((await apply(revision,'outline',{outline:{outline:'QA '+teachingMode,assessmentPlan:'Existing assessment rules, human and AI review'}})).status).toBe(200)
    revision++
    expect((await apply(revision,'submit')).status).toBe(200)
    revision++
    actor=admin
    expect((await apply(revision,'approve')).status).toBe(200)
    revision++
    expect(await grade()).toEqual(baseline)
    expect(await readiness()).toEqual(beforeReadiness)
    expect(await raw.enrollmentRulesSnapshot.findUniqueOrThrow({where:{enrollmentId:snapshot.enrollmentId}})).toEqual(snapshot)
    expect(await raw.program.findUniqueOrThrow({where:{id:legacyPid}})).toEqual(program)
  }
})

pgTest('the migration restores only documented consent and pre-existing library access',async()=>{
  const sql=readFileSync('prisma/migrations/20261206131500_preserve_learning_registration_terms/migration.sql','utf8')
  await raw.$transaction(async tx=>{
    // Shadow the application tables for just this connection and transaction.
    await tx.$executeRaw`CREATE TEMP TABLE "AdmissionApplication" (id text, "programId" text) ON COMMIT DROP`
    await tx.$executeRaw`SET LOCAL search_path = pg_temp`
    await tx.$executeRaw`CREATE TEMP TABLE "Book" (id text, "programId" text, "createdAt" timestamp) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE "Enrollment" (LIKE "Book") ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE "ProgramLearningPlan" ("programId" text, "progressiveMaterialsEnabled" boolean) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE "AuditLog" (entity text, "entityId" text, action text, details text, "createdAt" timestamp) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO "AdmissionApplication" VALUES ('signed','classic'),('ordinary','classic'),('changed','other')`
    await tx.$executeRaw`INSERT INTO "ProgramLearningPlan" VALUES ('classic',true),('new',true)`
    await tx.$executeRaw`INSERT INTO "AuditLog" VALUES
      ('AdmissionApplication','signed','DEFERRED_STUDY_ACKNOWLEDGED','{"programId":"classic","notice":"accepted"}','2026-01-01'),
      ('AdmissionApplication','changed','DEFERRED_STUDY_ACKNOWLEDGED','{"programId":"classic","notice":"accepted"}','2026-01-01'),
      ('ProgramLearningPlan','classic','LEARNING_DEFERRED_ENROLLMENT_CHANGED','{"enabled":true,"revision":2}','2026-02-01'),
      ('Program','new','LEARNING_REGISTRATION_PUBLISHED','{}','2026-01-01'),
      ('ProgramLearningPlan','new','LEARNING_DEFERRED_ENROLLMENT_CHANGED','{"enabled":true,"revision":5}','2026-02-01')`
    await tx.$executeRaw`INSERT INTO "Book" VALUES ('old','classic','2026-01-15'),('future','classic','2026-03-01'),('unreleased','new','2026-01-15')`
    await tx.$executeRaw`INSERT INTO "Enrollment" SELECT * FROM "Book"`

    // Prisma sends each statement separately. Its transaction owns BEGIN and COMMIT.
    for(const statement of sql.split(';').map(s=>s.trim()).filter(s=>s && s!=='BEGIN' && s!=='COMMIT')){
      await tx.$executeRawUnsafe(statement)
    }

    expect(await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "AdmissionApplication" WHERE "deferredStudyProgramId" = "programId"`).toEqual([{id:'signed'}])
    expect(await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Book" WHERE "availableToLegacyStudents"`).toEqual([{id:'old'}])
    expect(await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Enrollment" WHERE "legacyBookAccess"`).toEqual([{id:'old'}])
  })
})

pgTest('a second switch to progressive restores proven ordinary books and enrollments without widening a retained scope',async()=>{
  const oldSql=readFileSync('prisma/migrations/20261206131500_preserve_learning_registration_terms/migration.sql','utf8')
  const repair=readFileSync('prisma/migrations/20261206144500_restore_legacy_book_access_after_reenable/migration.sql','utf8')
  await raw.$transaction(async tx=>{
    await tx.$executeRaw`CREATE TEMP TABLE "AdmissionApplication" (id text, "programId" text) ON COMMIT DROP`
    await tx.$executeRaw`SET LOCAL search_path = pg_temp`
    await tx.$executeRaw`CREATE TEMP TABLE "Book" (id text, "programId" text, "createdAt" timestamp) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE "Enrollment" (LIKE "Book") ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE "ProgramLearningPlan" ("programId" text, "progressiveMaterialsEnabled" boolean) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE "AuditLog" (id bigint GENERATED ALWAYS AS IDENTITY, entity text, "entityId" text, action text, details text, "createdAt" timestamp) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE "LearningCohort" (id text, "programId" text, "activatedAt" timestamp) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE "LearningMaterialMilestone" (id text, "programId" text, "releasedAt" timestamp) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO "ProgramLearningPlan" VALUES ('ordinary',true),('started',true),('old-release',true),('early',true),('unproven',true)`
    await tx.$executeRaw`INSERT INTO "AuditLog" (entity,"entityId",action,details,"createdAt")
      SELECT 'ProgramLearningPlan', p."programId", 'LEARNING_DEFERRED_ENROLLMENT_CHANGED', e.details, e.ts
      FROM "ProgramLearningPlan" p CROSS JOIN (VALUES
        ('{"enabled":true,"revision":1}',TIMESTAMP '2026-02-01'),
        ('{"enabled":false,"revision":2}',TIMESTAMP '2026-02-02'),
        ('{"enabled":true,"revision":3}',TIMESTAMP '2026-02-04')
      ) e(details,ts)
      WHERE p."programId" <> 'unproven' OR e.ts <> TIMESTAMP '2026-02-02'`
    await tx.$executeRaw`INSERT INTO "AuditLog" (entity,"entityId",action,details,"createdAt") VALUES
      ('Program','early','LEARNING_REGISTRATION_PUBLISHED','{}','2026-01-31'),
      ('LearningMaterialMilestone','previous-release','LEARNING_MATERIAL_CREATED','{"programId":"old-release","title":"QA"}','2026-02-01 08:00:00'),
      ('LearningMaterialMilestone','previous-release','LEARNING_MATERIAL_UPDATED','{"action":"release","releasedAt":"2026-02-01T10:00:00Z"}','2026-02-01 10:00:00')`
    await tx.$executeRaw`INSERT INTO "LearningCohort" VALUES ('started-one','started','2026-02-01 12:00:00')`
    await tx.$executeRaw`INSERT INTO "LearningMaterialMilestone" VALUES ('previous-release','old-release',NULL)`
    await tx.$executeRaw`INSERT INTO "Book" VALUES
      ('covered-before-first','ordinary','2026-01-15'),
      ('ordinary-period','ordinary','2026-02-03'),('future','ordinary','2026-02-05'),
      ('retained-cohort','started','2026-02-03'),('withdrawn-material','old-release','2026-02-03'),
      ('early-registration','early','2026-02-03'),('missing-opt-out','unproven','2026-02-03')`
    await tx.$executeRaw`INSERT INTO "Enrollment" SELECT * FROM "Book"`
    const apply=async (sql:string)=>{
      for(const statement of sql.split(';').map(s=>s.trim()).filter(s=>s && s!=='BEGIN' && s!=='COMMIT')){
        await tx.$executeRawUnsafe(statement)
      }
    }
    const bookFlags=()=>tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "Book" WHERE "availableToLegacyStudents" ORDER BY id`
    const enrollmentFlags=()=>tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "Enrollment" WHERE "legacyBookAccess" ORDER BY id`
    await apply(oldSql)
    expect(await bookFlags()).toEqual([{id:'covered-before-first'}])
    expect(await enrollmentFlags()).toEqual([{id:'covered-before-first'}])
    await apply(repair)
    const proven=[{id:'covered-before-first'},{id:'ordinary-period'}]
    expect(await bookFlags()).toEqual(proven)
    expect(await enrollmentFlags()).toEqual(proven)
  })
})
