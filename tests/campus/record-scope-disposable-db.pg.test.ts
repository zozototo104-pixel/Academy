import {expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {randomUUID} from 'node:crypto'

const integration=process.env.AACT_CAMPUS_RECORD_SCOPE_PG_PROOF==='1'?test:test.skip
integration('actual finance, admission and plan SQL restrict both linked records and preserve historical ownership after capture',async()=>{
  const url=new URL(process.env.FLEXIBLE_LEARNING_TEST_DB||'about:blank')
  if(url.protocol!=='postgresql:'||url.hostname!=='127.0.0.1'||url.port!=='5432'||url.pathname!=='/flexible_ci')
    throw Error('Campus scope proof requires loopback flexible_ci')
  const db=new PrismaClient({datasources:{db:{url:url.toString()}}})
  const tag='campus-bound-'+randomUUID()
  const id=(suffix:string)=>tag+'-'+suffix
  const email=tag+'@example.test'
  let actor={id:id('owner'),email,role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}
  try{
    await db.$transaction(async tx=>{
      mock.module('@/lib/db',()=>({db:tx}))
      mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
      const {readCampusFinanceFacts}=await import('@/lib/campus-finance-facts')
      const {readCampusAdmissionFacts}=await import('@/lib/campus-admission-facts')
      const {getAdmissionTuitionPlan}=await import('@/lib/tuition-installments')
      const {readCampusCertificateFacts}=await import('@/lib/campus-certificate-facts')
      const {readCampusSupportFacts}=await import('@/lib/campus-support-facts')
      const {readCampusSupportTicketFacts}=await import('@/lib/campus-support-ticket-facts')
      const {readCampusStudentReviewTarget}=await import('@/lib/campus-review-facts')
      const {createCampusReadRegistry}=await import('@/lib/campus-read-binding')
      await tx.user.createMany({data:[{...actor,password:'synthetic',name:'QA owner'},{...actor,id:id('other'),email:id('other')+'@example.test',password:'synthetic',name:'QA other'}]})
      await tx.program.createMany({data:['a','b','c'].map(p=>({id:id(p),slug:id(p),titleAr:'QA '+p,description:'Synthetic scope',category:'MASTERS',price:500}))})
      await tx.enrollment.createMany({data:[{id:id('ea'),userId:actor.id,programId:id('a'),status:'CERTIFIED'},{id:id('eb'),userId:actor.id,programId:id('b'),status:'LEGACY_ARCHIVED_UNKNOWN'}]})
      const admission=(a:string,p:string)=>({id:id(a),reference:id(a),fullName:'QA',email,phone:'000',country:'QA',education:'BACHELOR',program:'QA '+p,programId:id(p),userId:actor.id,status:'CERTIFIED'})
      await tx.admissionApplication.createMany({data:[admission('aa','a'),admission('ab','b')]})
      // Legacy owned admission with no programme can rely on its exact
      // original enrollment; a different nonnull link cannot.
      await tx.admissionApplication.create({data:{...admission('legacy-null','a'),programId:null}})
      const certificate=(suffix:string,fields:Record<string,any>)=>({id:id(suffix),serial:id('serial-'+suffix),
        qrToken:id('qr-'+suffix),type:'PROGRAM_COMPLETION',holderName:'QA',program:'QA '+suffix,
        userId:actor.id,legacy:true,...fields})
      await tx.certificate.createMany({data:[
        certificate('legacy-valid',{admissionId:id('legacy-null'),enrollmentId:id('ea')}),
        certificate('legacy-no-program',{admissionId:id('legacy-null'),enrollmentId:null}),
        certificate('wrong-link',{type:'ACCREDITATION',admissionId:id('ab'),enrollmentId:id('ea')}),
        certificate('foreign-cert',{type:'AGENCY',admissionId:id('legacy-null'),enrollmentId:id('ea'),userId:id('other')}),
      ]})
      const ticket=()=> 'c'+randomUUID().replaceAll('-','').slice(0,24)
      const complaint=ticket(),request=ticket(),foreign=ticket(),notCampus=ticket()
      await tx.humanHandoffRequest.createMany({data:[
        {id:complaint,requesterId:actor.id,source:'CAMPUS',name:'QA',subject:'شكوى · QA',message:'PRIVATE COMPLAINT',status:'NEW'},
        {id:request,requesterId:actor.id,source:'CAMPUS',name:'QA',subject:'QA request',message:'PRIVATE REQUEST',status:'CONTACTED'},
        {id:foreign,requesterId:id('other'),source:'CAMPUS',name:'QA',subject:'شكوى · QA',message:'PRIVATE FOREIGN',status:'NEW'},
        {id:notCampus,requesterId:actor.id,source:'CHAT',name:'QA',subject:'شكوى · QA',message:'PRIVATE OTHER SOURCE',status:'NEW'},
      ]})
      await tx.campusTicketReply.create({data:{ticketId:request,body:'PRIVATE REPLY',authorId:id('other')}})
      const registry=createCampusReadRegistry({actorId:actor.id,role:actor.role,publicProgramIds:[],
        enrolled:[{programId:id('a'),enrollmentId:id('ea')},{programId:id('b'),enrollmentId:id('eb')}],
        admissions:[{programId:id('a'),admissionId:id('aa')},{programId:id('b'),admissionId:id('ab')}],
        certificates:[{programId:id('a'),certificateId:id('legacy-valid')},{programId:null,certificateId:id('legacy-no-program')},
          {programId:id('a'),certificateId:id('wrong-link')},{programId:id('a'),certificateId:id('foreign-cert')}]})
      const account=registry.verified(registry.scope({kind:'account'})!)!
      const a=registry.verified(registry.scope({kind:'programme',programId:id('a')})!)!
      const certs=await readCampusCertificateFacts(id('a'),a)
      expect(certs.status).toBe('ok')
      if(certs.status==='ok')expect(certs.certificates.map(c=>c.programTitle)).toEqual(['QA legacy-valid'])
      const complaints=await readCampusSupportFacts(account,'complaints')
      expect(complaints.status).toBe('ok')
      if(complaints.status==='ok'){
        expect(complaints.facts.complaints.new).toBe(1)
        expect(complaints.facts.requests.contacted).toBe(0)
      }
      const requests=await readCampusSupportFacts(account,'requests')
      if(requests.status==='ok'){
        expect(requests.facts.complaints.new).toBe(0)
        expect(requests.facts.requests.contacted).toBe(1)
        expect(requests.facts.requests.writtenReplies).toBe(1)
      }else throw Error('support request SQL failed')
      const specific=await readCampusSupportTicketFacts({kind:'specific',references:[request,foreign,notCampus]},account)
      expect(specific.status).toBe('ok')
      if(specific.status==='ok')expect(specific.rows.map(r=>r.id)).toEqual([request])
      expect(JSON.stringify(specific)).not.toContain('PRIVATE')
      const typedComplaint=await readCampusSupportTicketFacts({kind:'specific',references:[],category:'complaints'},account)
      expect(typedComplaint.status).toBe('ok')
      if(typedComplaint.status==='ok')expect(typedComplaint.rows.map(row=>row.id)).toEqual([complaint])
      expect(await readCampusSupportTicketFacts({kind:'specific',references:[request],category:'complaints'},account)).toEqual({status:'clarify'})

      const payment=(suffix:string,fields:Record<string,unknown>)=>({id:id(suffix),invoiceNo:id(suffix),purpose:'OTHER',
        description:'Synthetic',amount:50,amountCents:5000,currency:'USD',status:'PAID',payerEmail:email,userId:actor.id,...fields})
      await tx.payment.createMany({data:[
        payment('ok-a',{admissionId:id('aa'),enrollmentId:id('ea')}),
        payment('ok-old',{admissionId:null,enrollmentId:id('eb')}),
        payment('foreign-user',{admissionId:id('aa'),enrollmentId:id('ea'),userId:id('other')}),
        payment('cross-program',{admissionId:id('aa'),enrollmentId:id('eb')}),
      ]})
      // Records created after capture must not expand either bound read.
      await tx.admissionApplication.create({data:admission('later-a','a')})
      await tx.enrollment.create({data:{id:id('ec'),userId:actor.id,programId:id('c'),status:'ACTIVE'}})
      await tx.payment.createMany({data:[
        payment('later-admission',{admissionId:id('later-a'),enrollmentId:id('ea')}),
        payment('later-enrollment',{admissionId:id('aa'),enrollmentId:id('ec')}),
      ]})
      const extension=(suffix:string,fields:Record<string,unknown>)=>({id:id(suffix),enrollmentId:id('ea'),programId:id('a'),
        userId:actor.id,semester:2,requestedDays:7,reason:'PRIVATE JUSTIFICATION',status:'REJECTED',...fields})
      await tx.programExtensionRequest.createMany({data:[
        extension('review-own',{}),
        extension('review-cross',{programId:id('b')}),
        extension('review-foreign',{userId:id('other')}),
        extension('review-later',{enrollmentId:id('ec'),programId:id('c')}),
        extension('review-first',{semester:1}),
        extension('review-approved',{status:'APPROVED'}),
      ]})
      const extensionCount=await readCampusStudentReviewTarget({family:'extension',semester:2,count:true,collection:true,state:'REJECTED'},a)
      expect(extensionCount).toEqual({status:'ok',facts:['طلبات التمديد بحالة مرفوض: 1']})
      const proof=(suffix:string,paymentId:string)=>({id:id(suffix),paymentId:id(paymentId),fileName:'synthetic.pdf',mimeType:'application/pdf',
        fileSize:1,checksum:id(suffix),storageProvider:'SYNTHETIC',storageKey:id(suffix),status:'REJECTED',note:'PRIVATE PROOF'})
      await tx.paymentProof.createMany({data:[
        proof('proof-own','ok-a'),proof('proof-other-program','ok-old'),proof('proof-foreign','foreign-user'),
        proof('proof-cross','cross-program'),proof('proof-later-a','later-admission'),proof('proof-later-c','later-enrollment'),
      ]})
      const scopedProof=await readCampusStudentReviewTarget({family:'proof',count:true,collection:true,state:'REJECTED'},a)
      expect(scopedProof.status).toBe('ok')
      if(scopedProof.status==='ok')expect(scopedProof.facts[0]).toContain('1 مرفوضة')
      const accountProof=await readCampusStudentReviewTarget({family:'proof',count:true,collection:true,state:'REJECTED'},account)
      expect(accountProof.status).toBe('ok')
      if(accountProof.status==='ok')expect(accountProof.facts[0]).toContain('2 مرفوضة')
      expect(JSON.stringify([scopedProof,accountProof,extensionCount])).not.toContain('PRIVATE')
      const scoped=await readCampusFinanceFacts(id('a'),a)
      expect(scoped.status).toBe('ok')
      if(scoped.status==='ok')expect(scoped.invoices.map(i=>i.invoiceNo)).toEqual([id('ok-a')])
      const all=await readCampusFinanceFacts(undefined,account)
      expect(all.status).toBe('ok')
      if(all.status==='ok')expect(all.invoices.map(i=>i.invoiceNo).sort()).toEqual([id('ok-a'),id('ok-old')].sort())
      const admitted=await readCampusAdmissionFacts(id('a'),a)
      expect(admitted.status).toBe('ok')
      if(admitted.status==='ok')expect(admitted.applications.length).toBe(1)
      // Cross-linked or another person's payment must not induce a partial
      // tuition balance, nor create a scoped action from a partial plan.
      expect(await getAdmissionTuitionPlan(id('aa'),{scope:a,email})).toBeNull()
      await tx.admissionApplication.update({where:{id:id('aa')},data:{userId:id('other')}})
      const after=await readCampusFinanceFacts(id('a'),a)
      expect(after.status==='ok'&&after.invoices.length===0||after.status==='not_accessible').toBe(true)
      expect(await readCampusAdmissionFacts(id('a'),a)).toEqual({status:'not_accessible'})
      registry.dispose()
      actor={...actor,status:'DISABLED'}
      expect(await readCampusFinanceFacts(undefined,account)).toEqual({status:'not_accessible'})
      // Always roll back our synthetic fixtures, even after success.
      throw new Error('CAMPUS_SCOPE_FIXTURE_ROLLBACK')
    },{timeout:30000})
  }catch(error){if(!(error instanceof Error)||error.message!=='CAMPUS_SCOPE_FIXTURE_ROLLBACK')throw error}
  finally{await db.$disconnect()}
})
