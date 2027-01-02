import { expect, test, type Page, type APIResponse } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomBytes } from 'node:crypto'

const required = process.env.CAMPUS_RESEARCH_E2E_REQUIRED === '1'
const dbUrl = process.env.CAMPUS_RESEARCH_TEST_DB || ''
const parsed = (() => { try { return new URL(dbUrl) } catch { return null } })()
const dbName = 'academy_campus_research'
const safe = parsed?.protocol === 'postgresql:' && parsed.hostname === '127.0.0.1' &&
  parsed.port === '55496' && parsed.pathname === '/'+dbName && !parsed.search && !parsed.hash
const db = new PrismaClient({datasources:{db:{url:safe ? dbUrl : 'postgresql://unused@127.0.0.1:1/academy_campus_research'}}})
test.skip(!required, 'Dedicated local campus research browser job')
const tag = 'research-qa-'+randomBytes(5).toString('hex')
const sha = (s:string) => createHash('sha256').update(s).digest('hex')
type Actor = { id:string; email:string; token:string; name:string }
let student:Actor, other:Actor, supervisor:Actor, replacement:Actor, admin:Actor, visitor:Actor
let valid:{programId:string; admissionId:string; enrollmentId:string}
let invalid:{programId:string; admissionId:string; enrollmentId:string}
let waiting:{programId:string; admissionId:string; enrollmentId:string}
let legacy:{programId:string; admissionId:string; enrollmentId:string}
let race:{programId:string; admissionId:string; enrollmentId:string}
let draftRace:{programId:string; admissionId:string; enrollmentId:string}
let appointmentRace:{programId:string; admissionId:string; enrollmentId:string}
async function actor(suffix:string, role:string):Promise<Actor>{
  const id=tag+'-'+suffix, email=id+'@example.invalid', token=randomBytes(24).toString('base64url'), name='QA '+suffix
  await db.user.create({data:{id,email,name,password:'fixture-only',role,status:'ACTIVE',emailVerifiedAt:new Date()}})
  await db.session.create({data:{token:sha(token),userId:id,expiresAt:new Date(Date.now()+3600000)}})
  return {id,email,token,name}
}
async function registration(suffix:string, owner:Actor, linkedOwner:Actor=owner, status='ACTIVE'){
  const programId=tag+'-'+suffix+'-program', admissionId=tag+'-'+suffix+'-admission'
  await db.program.create({data:{id:programId,slug:programId,titleAr:'برنامج البحث التجريبي '+suffix,category:'DIPLOMA',description:'QA',price:0,maxStudyDays:180,semestersCount:1,active:true,academicApproved:true,academicReadinessStatus:'APPROVED'}})
  const createAdmission=(id:string, payer:Actor)=>db.admissionApplication.create({data:{id,reference:id,fullName:payer.name,email:payer.email,userId:payer.id,phone:'000',country:'TEST',education:'BACHELOR',program:'برنامج البحث التجريبي '+suffix,programId,status:'THESIS',supervisorId:supervisor.id,approvedAt:new Date(),thesisDeadline:new Date(Date.now()+86400000*30)}})
  await createAdmission(admissionId,owner)
  const linkId=linkedOwner.id===owner.id ? admissionId : (await createAdmission(admissionId+'-foreign',linkedOwner)).id
  const enrollment=await db.enrollment.create({data:{userId:owner.id,programId,status,admissionId:linkId,studyMode:'AI_SELF_STUDY'}})
  if(status==='ACTIVE'){
    await db.enrollmentRulesSnapshot.create({data:{enrollmentId:enrollment.id,userId:owner.id,programId,weightsJson:JSON.stringify({final_exam:80,thesis:20}),weightSource:'academic_profile',requirementsJson:JSON.stringify({semestersCount:1,requiredComponents:['final_exam','thesis']})}})
    await db.enrollmentSemesterState.create({data:{enrollmentId:enrollment.id,semester:1,status:'CLOSED',openedAt:new Date(Date.now()-86400000),closedAt:new Date(),result:'PASSED',approvedScore:85}})
    await db.semesterResultApproval.create({data:{enrollmentId:enrollment.id,semester:1,status:'APPROVED',score:85,decidedById:admin.id,decidedAt:new Date()}})
    const exam=await db.programExam.create({data:{programId,title:'QA exam fixture',semester:1,status:'READY',totalPoints:100}})
    await db.programExamAttempt.create({data:{examId:exam.id,userId:owner.id,status:'GRADED',score:85,passed:true,submittedAt:new Date()}})
  }
  return {programId,admissionId,enrollmentId:enrollment.id}
}
test.beforeAll(async({baseURL})=>{
  if(!safe||process.env.DATABASE_URL!==dbUrl||process.env.DIRECT_URL!==dbUrl||baseURL!=='http://127.0.0.1:3481')throw Error('Disposable loopback campus research DB/HTTP only')
  const [row]=await db.$queryRaw<{name:string;port:number}[]>`SELECT current_database() AS name, inet_server_port() AS port`
  expect(row?.name).toBe(dbName)
  expect([55496,5432]).toContain(row?.port)
  if(await db.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic records only')
  student=await actor('student','STUDENT');other=await actor('other','STUDENT');supervisor=await actor('supervisor','SUPERVISOR');replacement=await actor('replacement','SUPERVISOR');admin=await actor('admin','ADMIN');visitor=await actor('visitor','VISITOR')
  valid=await registration('valid',student)
  invalid=await registration('invalid',student,other)
  waiting=await registration('waiting',student,student,'WAITING_HUMAN_COHORT')
  legacy=await registration('legacy',student)
  await db.enrollment.update({where:{id:legacy.enrollmentId},data:{admissionId:null}})
  race=await registration('race',student)
  draftRace=await registration('draft-race',student)
  appointmentRace=await registration('appointment-race',student)
})
test.afterAll(async()=>db.$disconnect())
async function session(page:Page, actor:Actor){
  await page.context().clearCookies()
  await page.context().addCookies([{name:'aact_session',value:actor.token,domain:'127.0.0.1',path:'/',httpOnly:true,sameSite:'Lax'}])
  await page.route('**/*',r=>new URL(r.request().url()).origin==='http://127.0.0.1:3481'?r.continue():r.abort())
}
function thesisPage(programId:string){return '/campus/counter/thesis?'+new URLSearchParams({programId})}
test('canonical enrollment FK mismatch is rejected by real official HTTP reads and writes',async({page})=>{
  await session(page,student)
  const correct=await page.request.get('/api/thesis?admissionId='+valid.admissionId)
  expect(correct.status()).toBe(200)
  expect((await correct.json()).thesisGate.open).toBe(true)
  const mismatch=await page.request.get('/api/thesis?admissionId='+invalid.admissionId)
  expect(mismatch.status()).toBe(404)
  const title=await page.request.post('/api/thesis/topics',{data:{admissionId:invalid.admissionId,programId:invalid.programId,proposedTitle:'عنوان غير صحيح',rationale:'رابط تسجيل متعارض'}})
  expect(title.status()).toBe(403)
  expect(await db.thesisTopicRequest.count({where:{admissionId:invalid.admissionId}})).toBe(0)
  const deniedPlan=await page.request.post('/api/thesis',{data:{admissionId:invalid.admissionId,stage:'PLAN',planVersion:0,title:'QA wrong plan',abstract:'Synthetic text for a plan that must not create any research record on the wrong enrollment.'}})
  expect(deniedPlan.status()).toBe(403)
  expect(await db.thesisSubmission.count({where:{admissionId:invalid.admissionId}})).toBe(0)
  expect((await page.request.get('/api/thesis/topics?'+new URLSearchParams({admissionId:invalid.admissionId,programId:invalid.programId}))).status()).toBe(403)
  // A prior inconsistent record does not authorize an administrative decision.
  const oldTopic=await db.thesisTopicRequest.create({data:{admissionId:invalid.admissionId,userId:student.id,programId:invalid.programId,proposedTitle:'QA conflicting link',rationale:'Synthetic historical title',status:'PENDING'}})
  await session(page,admin)
  const deny=await page.request.patch('/api/admin/thesis-topics',{data:{requestId:oldTopic.id,status:'APPROVED'}})
  expect(deny.status()).toBe(409)
  expect((await db.thesisTopicRequest.findUniqueOrThrow({where:{id:oldTopic.id}})).status).toBe('PENDING')
  const oldThesis=await db.thesisSubmission.create({data:{admissionId:invalid.admissionId,userId:student.id,title:'QA historical conflict',abstract:'QA content not linked to the official enrollment',planVersion:1,status:'PLAN_SUBMITTED'}})
  const denyPlan=await page.request.patch('/api/admin/thesis',{data:{id:oldThesis.id,action:'APPROVE_PLAN',planVersion:1}})
  expect(denyPlan.status()).toBe(409)
  expect((await db.thesisSubmission.findUniqueOrThrow({where:{id:oldThesis.id}})).status).toBe('PLAN_SUBMITTED')
  await session(page,supervisor)
  const staff=await page.request.get('/api/supervisor/thesis-titles?admissionId='+invalid.admissionId)
  expect(staff.status()).toBe(200)
  expect((await staff.json()).canInitiateResearch).toBe(false)
  const suggest=await page.request.post('/api/supervisor/thesis-titles',{data:{action:'SUGGEST',admissionId:invalid.admissionId,title:'QA disallowed suggestion',rationale:'This route must reject the official link conflict.'}})
  expect(suggest.status()).toBe(409)
  expect(await db.thesisTitleSuggestion.count({where:{admissionId:invalid.admissionId}})).toBe(0)
  await session(page,other)
  expect((await page.request.get('/api/thesis?admissionId='+valid.admissionId)).status()).toBe(404)
})

test('correct linked and unambiguous legacy enrollment keep the same official title and plan workflow; supervisor transfer revokes old access',async({page})=>{
  for (const scope of [valid,legacy]){
    await session(page,student)
    const read=await page.request.get('/api/thesis?admissionId='+scope.admissionId)
    expect(read.status()).toBe(200)
    expect((await read.json()).thesisGate.open).toBe(true)
    const title='QA title '+scope.admissionId
    const proposed=await page.request.post('/api/thesis/topics',{data:{admissionId:scope.admissionId,programId:scope.programId,proposedTitle:title,rationale:'Synthetic academic justification'}})
    expect(proposed.status()).toBe(200)
    const topic=(await proposed.json()).request
    await session(page,admin)
    const accepted=await page.request.patch('/api/admin/thesis-topics',{data:{requestId:topic.id,status:'APPROVED'}})
    expect(accepted.status()).toBe(200)
    await session(page,student)
    const body={admissionId:scope.admissionId,topicRequestId:topic.id,stage:'PLAN',title,planVersion:0,abstract:'Synthetic plan to verify the official research workflow with no external AI or privileged records.'}
    const [first,second]=await Promise.all([page.request.post('/api/thesis',{data:body}),page.request.post('/api/thesis',{data:body})])
    expect([first.status(),second.status()].sort()).toEqual([200,409])
    const stored=await db.thesisSubmission.findMany({where:{admissionId:scope.admissionId}})
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({title,status:'PLAN_SUBMITTED',planVersion:1,userId:student.id})
    await session(page,supervisor)
    expect((await page.request.get('/api/supervisor/thesis-titles?admissionId='+scope.admissionId)).status()).toBe(200)
    await db.admissionApplication.update({where:{id:scope.admissionId},data:{supervisorId:replacement.id,supervisorAt:new Date()}})
    expect((await page.request.get('/api/supervisor/thesis-titles?admissionId='+scope.admissionId)).status()).toBe(404)
    expect((await page.request.post('/api/supervisor/thesis-titles',{data:{action:'SUGGEST',admissionId:scope.admissionId,title:'Old supervisor',rationale:'Not assigned after transfer'}})).status()).toBe(403)
    await session(page,replacement)
    expect((await page.request.get('/api/supervisor/thesis-titles?admissionId='+scope.admissionId)).status()).toBe(200)
    await session(page,admin)
    const approved=await page.request.patch('/api/admin/thesis',{data:{id:stored[0].id,action:'APPROVE_PLAN',planVersion:1}})
    expect(approved.status()).toBe(200)
    await session(page,student)
    const official=await page.request.get('/api/thesis?admissionId='+scope.admissionId)
    expect((await official.json()).thesis).toMatchObject({id:stored[0].id,status:'PLAN_APPROVED'})
  }
})

test('official title POST rechecks the explicit enrollment link after waiting for the admission lock',async({page})=>{
  await session(page,student)
  const alien=await db.admissionApplication.create({data:{reference:tag+'-race-other',fullName:other.name,email:other.email,userId:other.id,phone:'000',country:'TEST',education:'BACHELOR',program:'QA race',programId:race.programId,status:'THESIS'}})
  let pending: ReturnType<typeof page.request.post> | undefined
  await db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${race.admissionId} FOR UPDATE`
    pending=page.request.post('/api/thesis/topics',{data:{admissionId:race.admissionId,programId:race.programId,proposedTitle:'QA racing title',rationale:'Must recheck the official link under its lock.'}})
    await expect.poll(async()=>{
      const [row]=await db.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%AdmissionApplication%FOR UPDATE%'`
      return Number(row.n)>0
    },{timeout:10000}).toBe(true)
    await tx.enrollment.update({where:{id:race.enrollmentId},data:{admissionId:alien.id}})
  },{timeout:18000})
  expect(pending).toBeDefined()
  expect((await pending!).status()).toBe(409)
  expect(await db.thesisTopicRequest.count({where:{admissionId:race.admissionId}})).toBe(0)
})

async function alienAdmission(scope:typeof draftRace, suffix:string){
  return db.admissionApplication.create({data:{reference:tag+'-'+suffix,fullName:other.name,email:other.email,userId:other.id,phone:'000',country:'TEST',education:'BACHELOR',program:'QA race',programId:scope.programId,status:'THESIS'}})
}

async function verifyEnrollmentMutationRace(scope:typeof draftRace,alienId:string,read:()=>Promise<unknown>,write:()=>Promise<APIResponse>){
  let result: Promise<APIResponse> | undefined
  let early=false
  await db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${scope.enrollmentId} FOR UPDATE`
    // Read-only availability must remain responsive while this row is locked.
    await read()
    result=write()
    void result.then(()=>{early=true})
    await expect.poll(async()=>{
      if(early)return 'wrote-before-lock'
      const [row]=await db.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%Enrollment%FOR UPDATE%'`
      return Number(row.n)>0?'waiting-enrollment-lock':'not-yet'
    },{timeout:10000}).toBe('waiting-enrollment-lock')
    await tx.enrollment.update({where:{id:scope.enrollmentId},data:{admissionId:alienId}})
  },{timeout:20000})
  expect(result).toBeDefined()
  expect((await result!).status()).toBe(409)
}

test('draft review waits for the Enrollment lock and rejects a concurrent explicit link change while GET remains read-only',async({page})=>{
  await session(page,admin)
  const alien=await alienAdmission(draftRace,'draft-race-alien')
  const thesis=await db.thesisSubmission.create({data:{admissionId:draftRace.admissionId,userId:student.id,title:'QA draft race',abstract:'Synthetic planned research',status:'PLAN_APPROVED',planVersion:1}})
  const draft=await db.thesisDraft.create({data:{thesisId:thesis.id,uploadId:tag+'-upload',version:1,planVersion:1,titleRevision:0,title:'QA draft',storageKey:'fixture/draft.pdf',fileName:'draft.pdf',mimeType:'application/pdf',size:100,status:'PENDING'}})
  await verifyEnrollmentMutationRace(draftRace,alien.id,async()=>{
    const read=await page.request.get('/api/thesis/drafts?thesisId='+thesis.id)
    expect(read.status()).toBe(200)
    expect((await read.json()).canReview).toBe(true)
  },()=>page.request.patch('/api/thesis/drafts',{data:{thesisId:thesis.id,draftId:draft.id,version:1,status:'REVIEWED',note:'QA review must not be written during an identity change.'}}))
  expect((await db.thesisDraft.findUniqueOrThrow({where:{id:draft.id}}))).toMatchObject({status:'PENDING',reviewNote:null})
  expect(await db.auditLog.count({where:{entityId:draft.id,action:'REVIEW_THESIS_DRAFT'}})).toBe(0)
})

test('legacy defense adoption waits for the Enrollment lock and rejects concurrent reassignment while GET remains read-only',async({page})=>{
  await session(page,admin)
  const alien=await alienAdmission(appointmentRace,'appointment-race-alien')
  await db.admissionApplication.update({where:{id:appointmentRace.admissionId},data:{status:'SCHEDULED'}})
  const thesis=await db.thesisSubmission.create({data:{admissionId:appointmentRace.admissionId,userId:student.id,title:'QA legacy appointment',abstract:'Synthetic previously scheduled research',status:'SCHEDULED',planVersion:1,fileVersion:1,fileStorageKey:'fixture/legacy.pdf',extractionStatus:'READY',supervisorReadyVersion:1,defenseDate:new Date(Date.now()+86400000),defenseMode:'ACADEMY'}})
  let revision=''
  await verifyEnrollmentMutationRace(appointmentRace,alien.id,async()=>{
    const read=await page.request.get('/api/defense/sessions?thesisId='+thesis.id)
    expect(read.status()).toBe(200)
    const preview=(await read.json()).legacyAdoption
    expect(preview.eligible).toBe(true)
    revision=preview.revision
  },()=>page.request.post('/api/defense/sessions',{data:{action:'ADOPT_LEGACY_APPOINTMENT',thesisId:thesis.id,revision,confirmed:true,reason:'QA identity must stay authoritative during appointment adoption.'}}))
  expect(await db.defenseSession.count({where:{thesisId:thesis.id}})).toBe(0)
  expect(await db.revenueShareTransaction.count({where:{defenseThesisId:thesis.id}})).toBe(0)
})

test('campus counter refuses conflicting, waiting, foreign and visitor targets',async({page})=>{
  await session(page,student)
  const denied=await page.goto(thesisPage(invalid.programId))
  expect(denied?.status()).toBe(200)
  await expect(page.getByText(/لا توجد مساحة تسليم متاحة|تعذّر فتح بحث هذا التسجيل|لم نتمكن من تحديد طلب/)).toBeVisible()
  await expect(page.getByRole('button',{name:'إرسال العنوان للاعتماد'})).toHaveCount(0)
  await page.goto(thesisPage(waiting.programId))
  await expect(page.getByRole('button',{name:'إرسال العنوان للاعتماد'})).toHaveCount(0)
  const permitted=await page.goto(thesisPage(valid.programId))
  expect(permitted?.status()).toBe(200)
  await expect(page.getByRole('heading',{name:/بحث التخرج والمناقشة/})).toBeVisible()
  await expect(page.getByText('رحلة بحث التخرج',{exact:true})).toBeVisible()
  await session(page,other)
  await page.goto(thesisPage(valid.programId))
  await expect(page.getByRole('button',{name:'إرسال العنوان للاعتماد'})).toHaveCount(0)
  await session(page,visitor)
  await page.goto(thesisPage(valid.programId))
  await expect(page.getByText('هذه معاملة طلابية.',{exact:false})).toBeVisible()
})
