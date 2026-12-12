import {afterAll,expect,mock,test} from 'bun:test'
import {createHash} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
import {PDFDocument,StandardFonts} from 'pdf-lib'
const sourceUrl=process.env.ACADEMY_CARD_RECOVERY_SOURCE_URL
const targetUrl=process.env.ACADEMY_CARD_RECOVERY_TARGET_URL

if(!sourceUrl&&!targetUrl){
  test.skip('card recovery requires two disposable loopback PostgreSQL databases',()=>{})
}else{
  function isolated(name:string,raw?:string){
    const url=new URL(raw??'')
    if(url.hostname!=='127.0.0.1'||url.pathname!=='/'+name)throw new Error('Disposable loopback database required')
    return new PrismaClient({datasourceUrl:url.toString()})
  }
  const source=isolated('academy_card_source_ci',sourceUrl), target=isolated('academy_card_target_ci',targetUrl)
  let selected=source
  let viewerId='qa-recovery-owner'
  const admin={id:'qa-recovery-admin',name:'Synthetic admin',email:'qa-recovery-admin@example.test',role:'ADMIN'}
  const owner={id:'qa-recovery-owner',name:'Synthetic owner',email:'qa-recovery-owner@example.test',role:'STUDENT'}
  const certId='qa-recovery-card', appId='qa-recovery-application'
  const active=new Proxy({} as PrismaClient,{get(_proxy,prop){
    const val=Reflect.get(selected,prop,selected)
    return typeof val==='function'?val.bind(selected):val
  }})
  mock.module('@/lib/db',()=>({db:active}))
  mock.module('@/lib/auth',()=>({requireAdmin:async()=>admin,getCurrentUser:async()=>owner,requireUser:async()=>({id:viewerId})}))
  mock.module('@/lib/notify',()=>({audit:async()=>{}}))
  const {createDatabaseBackup,inspectStoredDatabaseBackup,restoreStoredDatabaseBackup}=await import('../../src/lib/backups')
  const {storeFileBufferAtKey}=await import('../../src/lib/storage')
  const {readLegacyCertificateStoredFile}=await import('../../src/lib/legacy-certificate-files')
  const {POST:replace}=await import('../../src/app/api/admin/certificates/[certificateId]/consultant-card/route')
  const {GET:download}=await import('../../src/app/api/agent-portal/consultant-card/route')
  const {GET:studySchedule}=await import('../../src/app/api/study-schedule/route')
  afterAll(async()=>{await source.$disconnect();await target.$disconnect()})
  const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
  async function testPDF(text:string){
    const pdf=await PDFDocument.create()
    const font=await pdf.embedFont(StandardFonts.Helvetica)
    pdf.addPage().drawText(text,{x:54,y:60,size:18,font})
    return Buffer.from(await pdf.save())
  }
  const request=()=>new NextRequest('http://localhost/api/agent-portal/consultant-card?certificateId='+certId+'&download=1')
  async function save(bytes:Buffer,name:string,expected:string|null){
    const form=new FormData()
    form.set('expectedCardFileKey',expected??'')
    form.set('file',new File([new Uint8Array(bytes)],name,{type:'application/pdf'}))
    const res=await replace(new NextRequest('http://localhost/api/admin/certificates/'+certId+'/consultant-card',{method:'POST',body:form}),{params:Promise.resolve({certificateId:certId})})
    expect(res.status).toBe(200)
    return (await res.json()).certificate.consultantCardFileKey as string
  }
  async function downloadDigest(){
    const response=await download(request())
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    return digest(Buffer.from(await response.arrayBuffer()))
  }
  const programme='qa-combined-program'
  const stamp=new Date('2026-01-01T12:00:00.000Z')
  async function seedLearningAndFinance(){
    await source.user.createMany({data:['A','B','waiting'].map(n=>({id:'qa-'+n,email:'qa-'+n+'@example.test',name:'Synthetic learner',password:'fixture-password'}))})
    await source.program.create({data:{id:programme,slug:programme,titleAr:'برنامج اختبار',description:'Synthetic programme',category:'DIPLOMA'}})
    await source.programLearningPlan.create({data:{programId:programme,supervisorId:admin.id,teachingMode:'HUMAN_LED',progressiveMaterialsEnabled:true,contentPolicy:'PROGRESSIVE',status:'APPROVED',approvedAt:stamp}})
    await source.book.create({data:{id:'qa-shared',programId:programme,title:'Synthetic shared book',progressiveSourceRevision:'qa-source-new',progressiveSourceKind:'LINK'}})
    await source.bookSourceTextArchive.create({data:{bookId:'qa-shared',previousRevision:'qa-source-old',previousSourceKind:'FILE',
      replacedByRevision:'qa-source-new',textContent:'Historical extracted QA text, not an active source.'}})
    await source.learningMaterialMilestone.create({data:{programId:programme,bookId:'qa-shared',title:'Shared book',semester:1,status:'CONFIRMED',dueAt:stamp,releasedAt:stamp}})
    for(const s of ['A','B']){
      await source.learningCohort.create({data:{id:'qa-cohort-'+s,programId:programme,title:'Cohort '+s,planRevision:1,startPolicy:'MANUAL',status:'SCHEDULE_APPROVED',activatedAt:stamp,scheduledStartAt:stamp}})
      await source.cohortCurriculumVersion.create({data:{id:'qa-version-'+s,cohortId:'qa-cohort-'+s,planRevision:1,revision:1,createdById:admin.id,manifest:[],activatedAt:stamp}})
      const enrollment=await source.enrollment.create({data:{userId:'qa-'+s,programId:programme,status:'ACTIVE',createdAt:stamp,studyMode:'HUMAN_LECTURER',cohortCurriculumVersionId:'qa-version-'+s}})
      await source.learningCohortMember.create({data:{enrollmentId:enrollment.id,cohortId:'qa-cohort-'+s}})
      await source.unit.create({data:{id:'qa-unit-'+s,programId:programme,sourceBookId:'qa-shared',cohortCurriculumVersionId:'qa-version-'+s,title:'Exclusive unit '+s,content:'[]',semester:1,order:1,status:'APPROVED'}})
      await source.studyScheduleItem.create({data:{id:'qa-schedule-'+s,programId:programme,title:'Exclusive item '+s,semester:1,week:1,type:'UNIT',unitId:'qa-unit-'+s,status:'PUBLISHED'}})
    }
    await source.learningIndividualChangeUsage.create({data:{userId:'qa-waiting',basis:'FIRST_INDIVIDUAL_DEFERRAL',createdAt:stamp}})
    await source.payment.create({data:{id:'qa-paid-tuition',userId:'qa-waiting',invoiceNo:'QA-SNAPSHOT-PAYMENT',receiptNo:'QA-SNAPSHOT-RECEIPT',amount:40,amountCents:4000,purpose:'TUITION',description:'Synthetic',status:'PAID',paidAt:stamp}})
    await source.learningCohortRefundRequest.create({data:{id:'qa-refund',programId:programme,userId:'qa-waiting',dueCents:4000,currency:'USD',status:'PAID',reason:'Synthetic',requestedById:admin.id,payoutReference:'qa-snapshot-payout'}})
    await source.learningCohortRefundPaymentClaim.create({data:{refundRequestId:'qa-refund',paymentId:'qa-paid-tuition',amountCents:4000}})
  }
  const lecturerIds=Array.from({length:51},(_,i)=>`qa-backup-lecturer-${String(i).padStart(2,'0')}`)
  const programAssignments=lecturerIds.map((lecturerId,i)=>({programId:programme,lecturerId,active:i%2===0}))
  const cohortAssignments=lecturerIds.map((lecturerId,i)=>({cohortId:'qa-cohort-A',lecturerId,active:i%2===0,revision:i+1}))
  async function seedLecturerAssignments(){
    // Deliberately insert out of order with the same leading compound key.
    await source.user.createMany({data:lecturerIds.map(id=>({id,name:'Synthetic lecturer',email:id+'@example.test',password:'synthetic-not-a-credential',role:'SUPERVISOR'}))})
    await source.learningLecturerAssignment.createMany({data:[...programAssignments].reverse()})
    await source.learningCohortLecturerAssignment.createMany({data:[...cohortAssignments].reverse()})
  }
  async function assertScheduleScope(){
    for(const s of ['A','B']){
      viewerId='qa-'+s
      const r=await studySchedule(new NextRequest('http://localhost/api/study-schedule?programId='+programme))
      expect(r.status).toBe(200)
      expect((await r.json()).items.map((row:{id:string})=>row.id)).toEqual(['qa-schedule-'+s])
    }
  }

  test('one encrypted snapshot preserves cohort access, payment restrictions, and exact card recovery',async()=>{
    for(const key of ['AACT_S3_ENDPOINT','AACT_S3_BUCKET','AACT_S3_ACCESS_KEY_ID','AACT_S3_SECRET_ACCESS_KEY']){
      if(process.env[key])throw new Error('Only local object storage is allowed for this contract')
    }
    const cwd=process.cwd()
    const oldBatchSize=process.env.AACT_BACKUP_BATCH_SIZE
    const localStorage=await mkdtemp(join(tmpdir(),'academy-card-recovery-'))
    try{
      process.chdir(localStorage)
      // Never export even a named test source unless both databases are fresh.
      expect(await source.user.count()).toBe(0)
      expect(await target.user.count()).toBe(0)
      await source.user.createMany({data:[admin,owner].map(a=>({...a,password:'synthetic-not-a-credential'}))})
      await source.agentApplication.create({data:{id:appId,userId:owner.id,kind:'ACCREDITATION',accreditationType:'CONSULTANT',orgName:'Synthetic',repName:'Synthetic owner',email:owner.email,phone:'0000',country:'QA',status:'APPROVED'}})
      await source.certificate.create({data:{id:certId,agentId:appId,userId:owner.id,type:'ACCREDITATION',holderName:owner.name,serial:'QA-RECOVERY-SERIAL',qrToken:'qa-recovery-qr',program:'Synthetic certification'}})
      const original=await testPDF('Synthetic original card'), replacement=await testPDF('Synthetic replacement card')
      expect(digest(original)).not.toBe(digest(replacement))
      const originalKey=await save(original,'original.pdf',null)
      expect(await downloadDigest()).toBe(digest(original))
      const objectSnapshot=await readLegacyCertificateStoredFile(originalKey,'application/pdf')
      expect(digest(objectSnapshot!.buffer)).toBe(digest(original))
      await seedLearningAndFinance()
      await seedLecturerAssignments()
      process.env.AACT_BACKUP_BATCH_SIZE='50'
      await assertScheduleScope()
      const snapshot=await createDatabaseBackup('manual-admin')
      expect(snapshot.storage.provider).toBe('local')
      expect(snapshot.encrypted).toBe(true)
      expect(snapshot.counts.LearningLecturerAssignment).toBe(51)
      expect(snapshot.counts.LearningCohortLecturerAssignment).toBe(51)
      const inspect=await inspectStoredDatabaseBackup(snapshot.storage)
      expect(inspect.integrity.valid).toBe(true)

      const newKey=await save(replacement,'replacement.pdf',originalKey)
      expect(newKey).not.toBe(originalKey)
      expect(await downloadDigest()).toBe(digest(replacement))
      expect(await readLegacyCertificateStoredFile(originalKey,'application/pdf')).toBeNull()
      expect(await source.auditLog.count({where:{entityId:certId,action:'UPLOAD_CONSULTANT_CARD'}})).toBe(2)

      selected=target
      const restored=await restoreStoredDatabaseBackup({...snapshot.storage,confirm:'RESTORE'})
      expect(restored.ok).toBe(true)
      expect(await target.learningLecturerAssignment.findMany({orderBy:[{programId:'asc'},{lecturerId:'asc'}],select:{programId:true,lecturerId:true,active:true}})).toEqual(programAssignments)
      expect(await target.learningCohortLecturerAssignment.findMany({orderBy:[{cohortId:'asc'},{lecturerId:'asc'}],select:{cohortId:true,lecturerId:true,active:true,revision:true}})).toEqual(cohortAssignments)
      await assertScheduleScope()
      expect(await target.bookSourceTextArchive.findUnique({where:{replacedByRevision:'qa-source-new'}})).toMatchObject({
        bookId:'qa-shared',previousRevision:'qa-source-old',textContent:'Historical extracted QA text, not an active source.',
      })
      expect(await target.book.findUnique({where:{id:'qa-shared'}})).toMatchObject({progressiveSourceRevision:'qa-source-new',textContent:null})
      expect(await target.learningIndividualChangeUsage.findUnique({where:{userId:'qa-waiting'}})).toMatchObject({basis:'FIRST_INDIVIDUAL_DEFERRAL'})
      expect(await target.learningCohortRefundRequest.findUnique({where:{payoutReference:'qa-snapshot-payout'},include:{claims:true}})).toMatchObject({status:'PAID',claims:[{amountCents:4000,paymentId:'qa-paid-tuition'}]})
      expect(await target.payment.findUnique({where:{id:'qa-paid-tuition'}})).toMatchObject({status:'PAID',receiptNo:'QA-SNAPSHOT-RECEIPT',amountCents:4000})
      await expect((async()=>target.learningCohortRefundRequest.create({data:{programId:programme,userId:'qa-waiting',dueCents:4000,currency:'USD',status:'PAID',reason:'Synthetic duplicate',requestedById:admin.id,payoutReference:'qa-snapshot-payout'}}))()).rejects.toHaveProperty('code','P2002')
      await expect((async()=>target.learningIndividualChangeUsage.create({data:{userId:'qa-waiting',basis:'FIRST_INDIVIDUAL_DEFERRAL'}}))()).rejects.toHaveProperty('code','P2002')
      expect(await target.certificate.findUnique({where:{id:certId}})).toMatchObject({valid:true,serial:'QA-RECOVERY-SERIAL',qrToken:'qa-recovery-qr',consultantCardFileKey:originalKey})
      expect(await target.auditLog.count({where:{entityId:certId,action:'UPLOAD_CONSULTANT_CARD'}})).toBe(1)
      expect((await download(request())).status).toBe(404)
      const recoveredObject=await storeFileBufferAtKey({key:originalKey,fileName:'original.pdf',mimeType:'application/pdf',buffer:objectSnapshot!.buffer})
      expect(recoveredObject.provider).toBe('local')
      expect(await downloadDigest()).toBe(digest(original))
      expect(await target.certificate.findUnique({where:{id:certId}})).toMatchObject({serial:'QA-RECOVERY-SERIAL',qrToken:'qa-recovery-qr'})
    }finally{
      if(oldBatchSize===undefined)delete process.env.AACT_BACKUP_BATCH_SIZE
      else process.env.AACT_BACKUP_BATCH_SIZE=oldBatchSize
      process.chdir(cwd)
      await rm(localStorage,{recursive:true,force:true})
    }
  })
}
