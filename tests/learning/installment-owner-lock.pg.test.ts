/// <reference types="bun-types" />
import {afterAll,beforeAll,beforeEach,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
const url=process.env.CAMPUS_INSTALLMENT_LOCK_DB,u=url?new URL(url):null
if(url&&(u?.protocol!=='postgresql:'||u.hostname!=='127.0.0.1'||u.port!=='55488'||u.pathname!=='/academy_installment_lock'||u.search||u.hash||url!==process.env.DATABASE_URL||url!==process.env.DIRECT_URL))throw Error('Dedicated local fixture database only')
if(process.env.CAMPUS_INSTALLMENT_LOCK_REQUIRED==='1'&&!url)throw Error('Required local fixture database missing')
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_installment_lock'}}})
const pgTest=url?test:test.skip
const tag='install-lock-'+crypto.randomUUID(),a=tag+'-a',b=tag+'-b',p=tag+'-program',q=tag+'-otherprogram',admin=tag+'-admin',installId=tag+'-install',appealId=tag+'-appeal'
const email=(id:string)=>id+'@example.invalid'
let actor=a, beforeLock:(()=>Promise<unknown>)|undefined, notifications=0
// Execute an actual independent database mutation immediately before the
// production route starts its transaction and locks the admission row.
const db=new Proxy(raw,{get(target,key,receiver){if(key==='$transaction')return async(...args:any[])=>{if(beforeLock){const hook=beforeLock;beforeLock=undefined;await hook()}return (target.$transaction as any)(...args)};const v=Reflect.get(target,key,receiver);return typeof v==='function'?v.bind(target):v}})
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>{const user=await raw.user.findUnique({where:{id:actor}});if(user?.status!=='ACTIVE')throw Error('UNAUTHORIZED');return user}}))
mock.module('@/lib/notify',()=>({notify:async()=>{notifications++},audit:async()=>{}}))
const installment=await import('@/app/api/payments/installment/route')
const appeal=await import('@/app/api/tuition-appeals/route')
const payment=(id:string,admissionId:string,purpose:string,amount:number,status='UNPAID')=>({id,invoiceNo:id,admissionId,userId:a,payerEmail:email(a),payerName:'QA account A',purpose,amount,amountCents:amount*100,status,currency:'USD',description:'SYNTHETIC ONLY',...(status==='PAID'?{receiptNo:id+'-receipt',paidAt:new Date()}: {})})
const request=(path:string,body:object)=>new NextRequest('https://example.invalid'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
const createInstallment=(amount=80)=>installment.POST(request('/api/payments/installment',{admissionId:installId,amount}))
const createAppeal=()=>appeal.POST(request('/api/tuition-appeals',{admissionId:appealId,requestedInitialAmount:80,reason:'SYNTHETIC plan',proposedSchedule:'SYNTHETIC schedule'}))
const countInvoice=()=>raw.payment.count({where:{admissionId:installId,purpose:'TUITION_INSTALLMENT'}})
const countAppeal=()=>raw.tuitionInstallmentAppeal.count({where:{admissionId:appealId}})
const mutateOwner=(id:string)=>raw.$transaction([raw.admissionApplication.update({where:{id},data:{userId:b,email:email(b),fullName:'QA account B'}}),raw.payment.updateMany({where:{admissionId:id},data:{userId:b,payerEmail:email(b),payerName:'QA account B'}}),raw.tuitionInstallmentAppeal.updateMany({where:{admissionId:id},data:{userId:b}})])
const mutateProgram=(id:string)=>raw.$transaction([raw.admissionApplication.update({where:{id},data:{programId:q,program:'QA program B'}}),raw.tuitionInstallmentAppeal.updateMany({where:{admissionId:id},data:{programId:q}})])
beforeAll(async()=>{
 if(!url)return
 expect((await raw.$queryRaw<{name:string}[]>`SELECT current_database() AS name`)[0]?.name).toBe('academy_installment_lock')
 if(await raw.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic accounts only')
 await raw.user.createMany({data:[a,b,admin].map(id=>({id,name:'QA '+id,email:email(id),password:'fixture-only',role:id===admin?'ADMIN':'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}))})
 for(const id of [p,q])await raw.program.create({data:{id,slug:id,titleAr:id===p?'QA program A':'QA program B',description:'QA only',category:'DIPLOMA',active:true,price:320,maxStudyDays:365}})
 for(const id of [installId,appealId]){
  await raw.admissionApplication.create({data:{id,reference:id,fullName:'QA account A',email:email(a),phone:'0000',country:'TEST',education:'HIGH_SCHOOL',program:'QA program A',programId:p,userId:a,status:'SUPERVISOR_ASSIGNED',studyModeChoice:'AI_SELF_STUDY'}})
  await raw.payment.createMany({data:[payment(id+'-tuition',id,'TUITION',320),payment(id+'-fee',id,'APPLICATION_FEE',30,'PAID')]})
 }
 await raw.tuitionInstallmentAppeal.create({data:{id:tag+'-approved',admissionId:installId,userId:a,programId:p,status:'APPROVED',requestedInitialAmount:80,approvedInitialAmount:80}})
})
beforeEach(async()=>{
 if(!url)return
 actor=a;beforeLock=undefined;notifications=0
 await raw.payment.deleteMany({where:{admissionId:installId,purpose:'TUITION_INSTALLMENT'}})
 await raw.tuitionInstallmentAppeal.deleteMany({where:{admissionId:appealId}})
 for(const id of [installId,appealId]){
  await raw.admissionApplication.update({where:{id},data:{userId:a,email:email(a),fullName:'QA account A',programId:p,program:'QA program A'}})
  await raw.payment.updateMany({where:{admissionId:id},data:{userId:a,payerEmail:email(a),payerName:'QA account A'}})
  await raw.tuitionInstallmentAppeal.updateMany({where:{admissionId:id},data:{userId:a,programId:p}})
 }
})
afterAll(async()=>{
 if(url){await raw.payment.deleteMany({where:{admissionId:{in:[installId,appealId]}}});await raw.tuitionInstallmentAppeal.deleteMany({where:{admissionId:{in:[installId,appealId]}}});await raw.admissionApplication.deleteMany({where:{id:{in:[installId,appealId]}}});await raw.program.deleteMany({where:{id:{in:[p,q]}}});await raw.user.deleteMany({where:{id:{in:[a,b,admin]}}});await raw.$disconnect()}
})
pgTest('unchanged admission creates one unpaid invoice and one pending appeal for correct account/program',async()=>{
 let r:Response=await createInstallment();expect(r.status).toBe(200);const x=(await r.json()).payment;expect(x).toMatchObject({admissionId:installId,userId:a,amount:80,status:'UNPAID'});expect(await countInvoice()).toBe(1)
 expect((await createInstallment()).status).toBe(400);expect(await countInvoice()).toBe(1)
 r=await createAppeal();expect(r.status).toBe(200);expect((await r.json()).appeal).toMatchObject({admissionId:appealId,userId:a,programId:p,status:'PENDING',requestedInitialAmount:80});expect(await countAppeal()).toBe(1)
 expect((await createAppeal()).status).toBe(400);expect(await countAppeal()).toBe(1)
})
pgTest('foreign account initially denied both official actions',async()=>{actor=b;expect((await createInstallment()).status).toBe(403);expect((await createAppeal()).status).toBe(403);expect(await countInvoice()).toBe(0);expect(await countAppeal()).toBe(0)})
pgTest('installment owner changes after eligibility read before lock, no invoice',async()=>{beforeLock=()=>mutateOwner(installId);let r=await createInstallment();expect(r.status).toBe(409);expect(await countInvoice()).toBe(0);expect((await raw.admissionApplication.findUniqueOrThrow({where:{id:installId}})).userId).toBe(b)})
pgTest('installment program changes after eligibility read before lock, no invoice',async()=>{beforeLock=()=>mutateProgram(installId);let r=await createInstallment();expect(r.status).toBe(409);expect(await countInvoice()).toBe(0);expect((await raw.admissionApplication.findUniqueOrThrow({where:{id:installId}})).programId).toBe(q)})
pgTest('appeal owner changes after eligibility read before lock, no appeal or notification',async()=>{beforeLock=()=>mutateOwner(appealId);const r=await createAppeal();expect(r.status).toBe(409);expect(await countAppeal()).toBe(0);expect(notifications).toBe(0)})
pgTest('appeal program changes after eligibility read before lock, no appeal or notification',async()=>{beforeLock=()=>mutateProgram(appealId);const r=await createAppeal();expect(r.status).toBe(409);expect(await countAppeal()).toBe(0);expect(notifications).toBe(0)})
pgTest('rightful new owner can create its own invoice after the stale attempt was rejected',async()=>{
 beforeLock=()=>mutateOwner(installId);expect((await createInstallment()).status).toBe(409)
 actor=b;const r=await createInstallment();expect(r.status).toBe(200);expect((await r.json()).payment).toMatchObject({userId:b,payerEmail:email(b),amount:80,status:'UNPAID'});expect(await countInvoice()).toBe(1)
})
pgTest('rightful new owner can submit its own appeal after stale attempt without duplicate notices',async()=>{
 beforeLock=()=>mutateOwner(appealId);expect((await createAppeal()).status).toBe(409);expect(notifications).toBe(0)
 actor=b;const r=await createAppeal();expect(r.status).toBe(200);expect((await r.json()).appeal).toMatchObject({userId:b,programId:p,requestedInitialAmount:80,status:'PENDING'});expect(await countAppeal()).toBe(1);expect(notifications).toBe(1)
})
