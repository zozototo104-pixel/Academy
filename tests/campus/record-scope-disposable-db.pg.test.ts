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
      const {createCampusReadRegistry}=await import('@/lib/campus-read-binding')
      await tx.user.createMany({data:[{...actor,password:'synthetic',name:'QA owner'},{...actor,id:id('other'),email:id('other')+'@example.test',password:'synthetic',name:'QA other'}]})
      await tx.program.createMany({data:['a','b','c'].map(p=>({id:id(p),slug:id(p),titleAr:'QA '+p,description:'Synthetic scope',category:'MASTERS',price:500}))})
      await tx.enrollment.createMany({data:[{id:id('ea'),userId:actor.id,programId:id('a'),status:'CERTIFIED'},{id:id('eb'),userId:actor.id,programId:id('b'),status:'LEGACY_ARCHIVED_UNKNOWN'}]})
      const admission=(a:string,p:string)=>({id:id(a),reference:id(a),fullName:'QA',email,phone:'000',country:'QA',education:'BACHELOR',program:'QA '+p,programId:id(p),userId:actor.id,status:'CERTIFIED'})
      await tx.admissionApplication.createMany({data:[admission('aa','a'),admission('ab','b')]})
      const registry=createCampusReadRegistry({actorId:actor.id,role:actor.role,publicProgramIds:[],
        enrolled:[{programId:id('a'),enrollmentId:id('ea')},{programId:id('b'),enrollmentId:id('eb')}],
        admissions:[{programId:id('a'),admissionId:id('aa')},{programId:id('b'),admissionId:id('ab')}]})
      const account=registry.verified(registry.scope({kind:'account'})!)!
      const a=registry.verified(registry.scope({kind:'programme',programId:id('a')})!)!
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
