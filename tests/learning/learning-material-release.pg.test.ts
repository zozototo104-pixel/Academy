import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { safeAuditProjection } from '@/lib/learning-overview-policy'

const databaseUrl = process.env.FLEXIBLE_LEARNING_TEST_DB
if (databaseUrl) {
  const url = new URL(databaseUrl)
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/flexible_ci') throw Error('Dedicated local flexible_ci database required')
}
const pgTest = databaseUrl ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: databaseUrl || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const prefix = 'release-' + crypto.randomUUID()
const pid = prefix + '-program', classic = prefix + '-classic'
const users = ['ADMIN', 'SUPERVISOR', 'STUDENT', 'STUDENT', 'STUDENT'].map((role, i) => ({ role, id: prefix+i, name: 'QA '+i, email: prefix+i+'@example.test', password: 'test-only' }))
const [admin, supervisor, first, second, outsider] = users
let actor = admin
let anonymous = false
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/bootstrap', () => ({ ensureCoreSeed: async () => {} }))
mock.module('@/lib/auth', () => ({ requireUser: async () => { if (anonymous) throw Error('UNAUTHORIZED'); return actor }, getCurrentUser: async () => anonymous ? null : actor }))
const plans = await import('../../src/app/api/learning-plans/route')
const materials = await import('../../src/app/api/learning-materials/route')
const { GET: overview } = await import('../../src/app/api/learning-shared-overview/route')
const catalog = await import('../../src/app/api/programs/route')
const file = await import('../../src/app/api/books/[id]/file/route')
const download = await import('../../src/app/api/books/[id]/download/route')
const legacyFiles = await import('../../src/app/api/files/[...key]/route')
const { createSignedStorageUrlForKey, getPublicStorageUrlForKey } = await import('../../src/lib/storage')
const bookId = pid+'-book', cohortId = pid+'-A'
const request = (path: string) => new NextRequest('https://example.test'+path)
const context = (id: string) => ({ params: Promise.resolve({ id }) })
const deferred = (programId: string, revision: number, enabled: boolean) => plans.PATCH(
  new NextRequest('https://example.test/api/learning-plans', {
    method: 'PATCH', body: JSON.stringify({ programId, revision, action: 'deferred', enabled }),
  }),
)
async function books(programId = pid) {
  const res = await catalog.GET(request('/api/programs?detail='+programId))
  expect(res.status).toBe(200)
  return (await res.json()).program.books.map((b: { id: string }) => b.id)
}
async function checkFile(id: string, expected: number) {
  const redirect = await file.GET(request('/api/books/'+id+'/file'), context(id))
  expect(redirect.status).toBe(307)
  const result = await download.GET(new NextRequest(redirect.headers.get('location')!), context(id))
  expect(result.status).toBe(expected)
  if (expected === 302) expect(result.headers.get('location')).toBe('https://example.test/reading')
  else expect(result.headers.get('location')).toBeNull()
}
beforeAll(async () => {
  if (!databaseUrl) return
  await db.user.createMany({ data: users })
  for (const id of [pid, classic]) {
    await db.program.create({ data: { id, slug:id, titleAr:id, description:'QA', category:'DIPLOMA', active:true } })
    await db.book.create({ data: { id:id+'-book', programId:id, title:'QA text', semester:1, link:'https://example.test/reading' } })
  }
  await db.programLearningPlan.create({ data: { programId:pid, supervisorId:supervisor.id, status:'APPROVED', approvedAt:new Date(), startPolicy:'MANUAL', teachingMode:'HUMAN_LED', contentPolicy:'PROGRESSIVE', deferredEnrollmentEnabled:true, progressiveMaterialsEnabled:true } })
  for (const [index, student] of [first, second].entries()) {
    const cohort = await db.learningCohort.create({data:{id:index===0?cohortId:pid+'-B',title:'QA '+index,programId:pid,planRevision:1,startPolicy:'MANUAL',scheduledStartAt:new Date(),status:'SCHEDULE_APPROVED',activatedAt:new Date()}})
    const enrollment = await db.enrollment.create({data:{userId:student.id,programId:pid,status:'ACTIVE'}})
    await db.learningCohortMember.create({data:{enrollmentId:enrollment.id,cohortId:cohort.id}})
  }
  await db.enrollment.create({data:{userId:first.id,programId:classic,status:'ACTIVE'}})
})
afterAll(async () => {
  if (databaseUrl) {
    await db.auditLog.deleteMany({where:{entityId:{in:[prefix,pid,classic]}}})
    await db.notification.deleteMany({where:{userId:{in:users.map(u=>u.id)}}})
    await db.learningMaterialMilestone.deleteMany({where:{programId:pid}})
    await db.enrollment.deleteMany({where:{programId:{in:[pid,classic]}}})
    await db.book.deleteMany({where:{programId:{in:[pid,classic]}}})
    await db.program.deleteMany({where:{id:{in:[pid,classic]}}})
    await db.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}})
  }
  await db.$disconnect()
})
pgTest('plan supervisor can review an unreleased book until reassigned, without a legacy assignment', async () => {
  const replacement = await db.user.create({data:{
    id:prefix+'-replacement', role:'SUPERVISOR', name:'QA replacement',
    email:prefix+'-replacement@example.test',password:'test-only',
  }})
  try {
    actor=supervisor
    await checkFile(bookId,302)
    await checkFile(classic+'-book',403)
    await db.programLearningPlan.update({where:{programId:pid},data:{supervisorId:replacement.id}})
    await checkFile(bookId,403)
    actor=replacement
    await checkFile(bookId,302)
  } finally {
    await db.programLearningPlan.update({where:{programId:pid},data:{supervisorId:supervisor.id}})
    await db.user.delete({where:{id:replacement.id}})
    actor=admin
  }
})
pgTest('old local URLs saved without keys still return the original file to entitled readers', async () => {
  const folder = path.join(process.cwd(), 'public', 'uploads', 'books', prefix)
  const key = 'books/'+prefix+'/reading.pdf', url = '/uploads/'+key
  const pdf = Buffer.from('%PDF-1.4 synthetic local QA')
  await mkdir(folder,{recursive:true})
  try {
    await writeFile(path.join(folder,'reading.pdf'),pdf)
    actor=first
    for (const field of ['fileUrl','link'] as const) {
      const id = prefix+'-old-'+field
      await db.book.create({data:{id, programId:classic, title:'QA', mimeType:'application/pdf', [field]:url}})
      try {
        const historic = await legacyFiles.GET(request('/api/files/'+key),{params:Promise.resolve({key:key.split('/')})})
        const current = await download.GET(request('/api/books/'+id+'/download'),context(id))
        for (const response of [historic, current]) {
          expect(response.status).toBe(200)
          expect(response.headers.get('location')).toBeNull()
          expect(response.headers.get('cache-control')).toContain('no-store')
          expect(Buffer.from(await response.arrayBuffer()).equals(pdf)).toBe(true)
        }
      } finally {
        await db.book.delete({where:{id}})
      }
    }
  } finally {
    await rm(folder,{recursive:true,force:true})
    actor=admin
  }
})
pgTest('receipt, confirmation and release have independent effects on catalog and both file URLs', async () => {
  await db.learningMaterialMilestone.create({data:{id:prefix,title:'QA material',programId:pid,semester:1,dueAt:new Date()}})
  function patch(action:string, revision:number, extra:Record<string,unknown>={}) {
    return materials.PATCH(new NextRequest('https://example.test/api/learning-materials',{method:'PATCH',body:JSON.stringify({action,materialId:prefix,revision,...extra})}))
  }
  actor=supervisor
  expect((await patch('receive',1,{bookId})).status).toBe(200)
  actor=first
  expect(await books()).toEqual([])
  await checkFile(bookId,404)
  actor=admin
  expect((await patch('confirm',2)).status).toBe(200)
  actor=first
  expect(await books()).toEqual([])
  await checkFile(bookId,404)
  actor=supervisor
  expect((await patch('release',3,{cohortId})).status).toBe(403)
  actor=admin
  expect((await patch('release',3,{cohortId:'missing'})).status).toBe(400)
  expect((await patch('release',3,{cohortId})).status).toBe(200)
  actor=first
  expect(await books()).toEqual([bookId])
  await checkFile(bookId,302)
  expect(await books(classic)).toEqual([classic+'-book'])
  await checkFile(classic+'-book',302)
  for (const other of [second,outsider]) {
    actor=other
    expect(await books()).toEqual([])
    await checkFile(bookId,other===second?404:403)
  }
  // Exercise actual PDF bytes through the existing storage fallback, not an external redirect.
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\nendstream',
  ]
  let document = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(document)
    document += (index+1)+' 0 obj\n'+object+'\nendobj\n'
    return offset
  })
  const xref = Buffer.byteLength(document)
  document += 'xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'
    + offsets.map(offset => String(offset).padStart(10,'0')+' 00000 n \n').join('')
    + 'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n'
  const pdf=Buffer.from(document)
  const storageKey='books/'+pid+'/legacy.pdf'
  const legacyRequest=()=>legacyFiles.GET(request('/api/files/'+storageKey+'?download=1&expires=9999999999999&signature=old-link'),{params:Promise.resolve({key:storageKey.split('/')})})
  expect(createSignedStorageUrlForKey(storageKey)).toBeNull()
  expect(getPublicStorageUrlForKey(storageKey)).toBeNull()
  await db.book.update({where:{id:bookId},data:{
    link:null,storageKey,data:pdf.toString('base64'),fileName:'QA-book.pdf',mimeType:'application/pdf',size:pdf.length,
  }})
  async function checkStoredPdf() {
    const redirect=await file.GET(request('/api/books/'+bookId+'/file'),context(bookId))
    expect(redirect.status).toBe(307)
    const response=await download.GET(new NextRequest(redirect.headers.get('location')!),context(bookId))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(response.headers.get('content-length')).toBe(String(pdf.length))
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('content-disposition')).toContain('QA-book.pdf')
    expect(Buffer.from(await response.arrayBuffer()).equals(pdf)).toBe(true)
  }
  actor=first
  await checkStoredPdf()
  const legacyResponse=await legacyRequest()
  expect(legacyResponse.status).toBe(200)
  expect(legacyResponse.headers.get('cache-control')).toContain('no-store')
  expect(legacyResponse.headers.get('location')).toBeNull()
  expect(Buffer.from(await legacyResponse.arrayBuffer()).equals(pdf)).toBe(true)
  actor=second
  expect((await legacyRequest()).status).toBe(404)
  actor=outsider
  expect((await legacyRequest()).status).toBe(403)
  anonymous=true
  try { expect((await legacyRequest()).status).toBe(401) } finally { anonymous=false }
  const updatePlan=(revision:number,action:string,extra:Record<string,unknown>={})=>plans.PATCH(new NextRequest('https://example.test/api/learning-plans',{method:'PATCH',body:JSON.stringify({programId:pid,revision,action,...extra})}))
  const beforeEnrollments=await db.enrollment.findMany({where:{programId:pid},orderBy:{id:'asc'}})
  actor=admin
  expect((await updatePlan(1,'reopen')).status).toBe(200)
  actor=first
  expect(await books()).toEqual([bookId])
  await checkStoredPdf()
  actor=second
  expect(await books()).toEqual([])
  await checkFile(bookId,404)
  actor=supervisor
  expect((await updatePlan(1,'outline',{outline:{outline:'Stale outline',assessmentPlan:'Existing rules'}})).status).toBe(409)
  expect((await updatePlan(2,'outline',{outline:{outline:'Updated teaching plan',assessmentPlan:'Existing academic assessment rules'}})).status).toBe(200)
  expect((await updatePlan(3,'submit')).status).toBe(200)
  expect((await updatePlan(4,'approve')).status).toBe(403)
  actor=first
  await checkStoredPdf()
  actor=admin
  expect((await updatePlan(4,'approve')).status).toBe(200)
  expect(await db.enrollment.findMany({where:{programId:pid},orderBy:{id:'asc'}})).toEqual(beforeEnrollments)
  expect((await db.programLearningPlan.findUniqueOrThrow({where:{programId:pid}})).revision).toBe(5)
  actor=first
  await checkStoredPdf()
  for(const other of [second,outsider]){
    actor=other
    await checkFile(bookId,other===second?404:403)
  }
  actor=admin
  expect((await patch('withdraw',4)).status).toBe(200)
  const audit = await db.auditLog.findMany({
    where:{entityId:prefix,entity:'LearningMaterialMilestone',action:'LEARNING_MATERIAL_UPDATED'},
    select:{details:true},
  })
  const events = audit.map(event=>JSON.parse(event.details ?? '{}'))
  const releaseEvent = events.find(event=>event.action==='release'&&event.previousRevision===3)
  const withdrawEvent = events.find(event=>event.action==='withdraw'&&event.previousRevision===4)
  expect(releaseEvent).toMatchObject({previousReleasedAt:null,previousReleaseCohortId:null,nextRevision:4,releaseCohortId:cohortId})
  expect(withdrawEvent).toMatchObject({previousReleasedAt:releaseEvent.releasedAt,previousReleaseCohortId:cohortId,nextRevision:5,releasedAt:null,releaseCohortId:null})
  expect(safeAuditProjection('LEARNING_MATERIAL_UPDATED',JSON.stringify(releaseEvent))).toMatchObject({
    previous:['الإصدار: 3','CONFIRMED','غير متاحة'],
    next:['الإصدار: 4','متاحة لدفعة محددة',releaseEvent.releasedAt],
    operation:'إتاحة المادة',
  })
  const projection=safeAuditProjection('LEARNING_MATERIAL_UPDATED',JSON.stringify(withdrawEvent))
  expect(projection).toMatchObject({
    previous:['الإصدار: 4','CONFIRMED','متاحة لدفعة محددة',releaseEvent.releasedAt],
    next:['الإصدار: 5','غير متاحة'],
    operation:'سحب الإتاحة',
  })
  expect(JSON.stringify(projection)).not.toContain(cohortId)
  actor=supervisor
  const auditView=await overview(request('/api/learning-shared-overview?programId='+pid+'&action=LEARNING_MATERIAL_UPDATED'))
  expect(auditView.status).toBe(200)
  const {audit:{events:shown}}=await auditView.json()
  const displayed=shown.find((event:{operation:string})=>event.operation==='سحب الإتاحة')
  expect(displayed).toMatchObject(projection)
  expect(JSON.stringify(displayed)).not.toContain(cohortId)



  actor=first
  expect(await books()).toEqual([])
  await checkFile(bookId,404)
  expect((await legacyRequest()).status).toBe(404)
  actor=admin
  // There is no current release, but the cohort has already started.
  expect((await deferred(pid,5,false)).status).toBe(200)
  expect(await db.programLearningPlan.findUniqueOrThrow({where:{programId:pid},select:{deferredEnrollmentEnabled:true,progressiveMaterialsEnabled:true}}))
    .toEqual({deferredEnrollmentEnabled:false,progressiveMaterialsEnabled:true})
  actor=first
  expect(await books()).toEqual([])
  await checkFile(bookId,404)
  actor=admin
  expect((await patch('release',5,{cohortId:null})).status).toBe(200)
  actor=second
  expect(await books()).toEqual([bookId])
  await checkStoredPdf()
  const scopedAudit=async (selected:string)=>{
    const response=await overview(request('/api/learning-shared-overview?programId='+pid+'&action=LEARNING_MATERIAL_UPDATED&cohortId='+selected))
    expect(response.status).toBe(200)
    return (await response.json()).audit.events
  }
  for(const staff of [supervisor,admin]){
    actor=staff
    const scoped=await scopedAudit(cohortId)
    expect(scoped.map((event:{operation:string})=>event.operation).sort()).toEqual(['إتاحة المادة','سحب الإتاحة'].sort())
    expect(scoped.find((event:{operation:string})=>event.operation==='سحب الإتاحة')).toMatchObject(projection)
    expect(JSON.stringify(scoped)).not.toContain(cohortId)
    expect(await scopedAudit(pid+'-B')).toEqual([])
  }

})

pgTest('AI catalogue and student context never disclose unreleased progressive book evidence', async () => {
  // Alphabetic canaries cannot be mistaken for phone numbers by the real
  // student context's contact-data scrubber; assert complete distinct tokens.
  const canary=prefix.replace(/[0-9]/g,d=>String.fromCharCode(97+Number(d))).replace(/-/g,'_')
  const hidden=prefix+'-hidden-book', marker='HIDDEN_CONTENT_'+canary
  const visibleMarker='RELEASED_MATERIAL_'+canary, legacyMarker='CLASSIC_MATERIAL_'+canary
  const unitId=hidden+'-unit', examId=hidden+'-exam'
  await db.book.create({data:{id:hidden,programId:pid,title:marker,description:marker,textContent:marker}})
  await db.book.update({where:{id:bookId},data:{description:visibleMarker,textContent:visibleMarker}})
  await db.book.update({where:{id:classic+'-book'},data:{description:legacyMarker}})
  await db.unit.create({data:{id:unitId,programId:pid,sourceBookId:hidden,order:1,title:marker,summary:marker,content:'[]',status:'APPROVED'}})
  await db.questionBankItem.create({data:{programId:pid,bookId:hidden,type:'SHORT',text:'Test question',sourceEvidence:marker,sourceBookTitle:marker,status:'APPROVED'}})
  await db.programStudyGuide.create({data:{programId:pid,unitId,title:marker,overview:marker}})
  await db.programExam.create({data:{id:examId,programId:pid,title:'QA exam',booksUsed:marker,questions:{create:{order:1,type:'SHORT',text:'Test question',sourceEvidence:marker,sourceBookTitle:marker}}}})
  const {buildScopedProgramCatalogSnapshot}=await import('../../src/lib/ai-context-builder')
  const {buildSupervisorContext}=await import('../../src/lib/supervisor-ai')
  for(const scope of ['PUBLIC_VISITOR','WHATSAPP_VISITOR','STUDENT_SUPERVISOR','HUMAN_SUPERVISOR'] as const){
    const context=await buildScopedProgramCatalogSnapshot({scope})
    expect(context).toContain(legacyMarker)
    expect(context).not.toContain(marker)
    expect(context).not.toContain(visibleMarker)
  }
  const adminContext=await buildScopedProgramCatalogSnapshot({scope:'ADMIN_ASSISTANT'})
  expect(adminContext).toContain(marker)
  const studentContext=await buildSupervisorContext(first.id)
  expect(studentContext).toContain(visibleMarker)
  expect(studentContext).toContain(legacyMarker)
  expect(studentContext).not.toContain(marker)
  const outsiderContext=await buildSupervisorContext(outsider.id)
  expect(outsiderContext).not.toContain(marker)
  expect(outsiderContext).not.toContain(visibleMarker)
  // The legacy student still has their existing academic context; we did
  // not delete or regenerate any curriculum, assessment or knowledge rows.
  expect(await db.questionBankItem.count({where:{programId:pid,bookId:hidden}})).toBe(1)
  expect(await db.programExam.count({where:{id:examId}})).toBe(1)
})

pgTest('changing to progressive releases preserves only the books the existing students could already read', async () => {
  await db.programLearningPlan.create({data:{
    programId:classic, supervisorId:supervisor.id, status:'APPROVED',
    approvedAt:new Date(), startPolicy:'MANUAL', teachingMode:'HUMAN_LED', contentPolicy:'PROGRESSIVE',
  }})
  const legacyUnit=await db.unit.create({data:{programId:classic,sourceBookId:classic+'-book',order:1,title:'LEGACY_UNIT_VISIBLE',summary:'LEGACY_UNIT_EVIDENCE',content:'[]',status:'APPROVED'}})
  const {buildSupervisorContext}=await import('../../src/lib/supervisor-ai')
  actor=first
  expect(await books(classic)).toEqual([classic+'-book'])
  expect(await buildSupervisorContext(first.id)).toContain('LEGACY_UNIT_VISIBLE')
  actor=admin
  expect((await deferred(classic,1,true)).status).toBe(200)
  actor=first
  const futureBook=await db.book.create({data:{programId:classic,title:'Future book',semester:1,link:'https://example.test/reading',textContent:'FUTURE_BOOK_HIDDEN'}})
  const futureUnit=await db.unit.create({data:{programId:classic,sourceBookId:futureBook.id,order:2,title:'FUTURE_UNIT_HIDDEN',content:'[]',status:'APPROVED'}})
  expect(await books(classic)).toEqual([classic+'-book'])
  const detail=(await (await catalog.GET(request('/api/programs?detail='+classic))).json()).program
  expect(detail.units.map((u:{id:string})=>u.id)).toEqual([legacyUnit.id])
  expect(detail.units.some((u:{id:string})=>u.id===futureUnit.id)).toBe(false)
  // A released-book restriction changes presentation, never the academic
  // requirements or the recorded grade. Check the real progress endpoint.
  const hiddenExam=await db.exam.create({data:{unitId:futureUnit.id,title:'FUTURE_EXAM_HIDDEN',status:'READY',passScore:60,questions:{create:{order:1,type:'MCQ',text:'Question',options:'["A","B"]',correctAnswer:'0',points:10}}}})
  const visibleExam=await db.exam.create({data:{unitId:legacyUnit.id,title:'LEGACY_EXAM_VISIBLE',status:'READY',passScore:60,questions:{create:{order:1,type:'MCQ',text:'Question',options:'["A","B"]',correctAnswer:'0',points:10}}}})
  const semesterExam=await db.programExam.create({data:{programId:classic,semester:1,title:'Semester fixture',status:'READY',totalPoints:10,questions:{create:{order:1,type:'MCQ',text:'Published question',options:'["A","B"]',correctAnswer:'0',points:10,status:'PUBLISHED'}}}})
  const progressRoute=await import('../../src/app/api/progress/route')
  const {calculateFinalGrade}=await import('../../src/lib/final-grade')
  const officialGrade=await calculateFinalGrade({userId:first.id,programId:classic})
  const progressResponse=await progressRoute.GET(request('/api/progress?programId='+classic))
  expect(progressResponse.status).toBe(200)
  const shown=await progressResponse.json()
  expect(shown.units.map((u:{id:string})=>u.id)).toEqual([legacyUnit.id])
  expect(shown.program.units.map((u:{id:string})=>u.id)).toEqual([legacyUnit.id])
  expect(JSON.stringify(shown)).not.toContain(futureUnit.id)
  expect(JSON.stringify(shown)).not.toContain(hiddenExam.id)
  expect(JSON.stringify(shown)).not.toContain('FUTURE_UNIT_HIDDEN')
  expect(JSON.stringify(shown)).not.toContain('FUTURE_EXAM_HIDDEN')
  const readiness=shown.semesterExams.find((exam:{id:string})=>exam.id===semesterExam.id)?.readiness
  expect(readiness).toBeDefined()
  expect(readiness.complete).toBe(false)
  expect(readiness.unitExamsCount).toBe(2)
  expect(readiness.missingUnitExams).toEqual([{id:visibleExam.id,title:'LEGACY_EXAM_VISIBLE'}])
  const ready=await progressRoute.POST(new NextRequest('https://example.test/api/progress',{method:'POST',body:JSON.stringify({programId:classic,semester:1,action:'READY_FOR_EXAM'})}))
  expect(ready.status).toBe(200)
  const marked=(await ready.json()).readiness
  expect(marked.readyMarked).toBe(true)
  expect(marked.complete).toBe(false)
  expect(marked.unitExamsCount).toBe(2)
  expect(marked.missingUnitExams).toEqual(readiness.missingUnitExams)
  expect(JSON.stringify(marked)).not.toContain(hiddenExam.id)
  expect(JSON.stringify(marked)).not.toContain('FUTURE_EXAM_HIDDEN')
  expect(shown.gradeProgress.score).toBe(officialGrade.score)
  expect(shown.gradeProgress.earned).toBe(officialGrade.progressScore)
  expect(shown.gradeProgress.components).toEqual(officialGrade.components)
  expect(await db.exam.count({where:{id:hiddenExam.id,status:'READY'}})).toBe(1)

  const contextAfter=await buildSupervisorContext(first.id)
  expect(contextAfter).toContain('LEGACY_UNIT_VISIBLE')
  expect(contextAfter).not.toContain('FUTURE_UNIT_HIDDEN')
  expect(contextAfter).not.toContain('FUTURE_BOOK_HIDDEN')
  await checkFile(classic+'-book',302)
  await checkFile(futureBook.id,404)
  actor=outsider
  expect(await books(classic)).toEqual([])
  await checkFile(classic+'-book',403)
  await db.enrollment.create({data:{userId:outsider.id,programId:classic,status:'ACTIVE'}})
  expect(await books(classic)).toEqual([])
  expect(await buildSupervisorContext(outsider.id)).not.toContain('LEGACY_UNIT_VISIBLE')
  expect(await buildSupervisorContext(outsider.id)).not.toContain('FUTURE_UNIT_HIDDEN')
  await checkFile(classic+'-book',404)
  await checkFile(futureBook.id,404)
  actor=admin
  expect((await deferred(classic,2,false)).status).toBe(200)
  expect(await db.programLearningPlan.findUniqueOrThrow({where:{programId:classic},select:{deferredEnrollmentEnabled:true,progressiveMaterialsEnabled:true}}))
    .toEqual({deferredEnrollmentEnabled:false,progressiveMaterialsEnabled:false})
  actor=first
  expect(await books(classic)).toEqual([classic+'-book',futureBook.id])
  await checkFile(classic+'-book',302)
  await checkFile(futureBook.id,302)
})
