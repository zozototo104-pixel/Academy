/// <reference types="bun-types" />
import {afterAll,beforeAll,beforeEach,expect,mock,test} from 'bun:test'
import {PrismaClient,type Prisma} from '@prisma/client'
import {NextRequest} from 'next/server'

const url=process.env.PROOF_REVIEW_TEST_DB
const local=url?new URL(url):null
if(url&&(url!==process.env.DATABASE_URL||url!==process.env.DIRECT_URL||local?.protocol!=='postgresql:'||local.hostname!=='127.0.0.1'||local.pathname!=='/academy_installment_lock'||local.port!=='55488'||local.search||local.hash))throw Error('isolated synthetic database required')
if(process.env.PROOF_REVIEW_TEST_REQUIRED==='1'&&!url)throw Error('required proof review database missing')
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_installment_lock'}}})
const pgTest=url?test:test.skip
const tag='proof-review-'+crypto.randomUUID(),a=tag+'-a',b=tag+'-b',admin=tag+'-admin',p=tag+'-program',q=tag+'-other',app=tag+'-app',payment=tag+'-invoice',first=tag+'-first',second=tag+'-second',alienPayment=tag+'-alien-invoice'
let afterRead:(()=>Promise<unknown>)|undefined
let initialReadBarrier:(()=>Promise<void>)|undefined
let failPaymentWrite=false
let notices:string[]=[],audits:string[]=[]
const delegates=new Proxy(raw.paymentProof,{get(target,key,receiver){
 const v=Reflect.get(target,key,receiver)
 if(key==='findUnique')return async(args:any)=>{const row=await target.findUnique(args);if(afterRead&&args.include){const hook=afterRead;afterRead=undefined;await hook()}if(args.include&&initialReadBarrier)await initialReadBarrier();return row}
 return typeof v==='function'?v.bind(target):v
}})
const db=new Proxy(raw,{get(target,key,receiver){if(key==='paymentProof')return delegates;
 if(key==='$transaction')return async(work:any,...args:any[])=>{if(typeof work!=='function')return (target.$transaction as any)(work,...args);return (target.$transaction as any)(async (tx: Prisma.TransactionClient)=>work(new Proxy(tx,{get(t,k,r){const value=Reflect.get(t,k,r);if(k==='payment'&&failPaymentWrite)return new Proxy(value,{get(d,dk,dr){const method=Reflect.get(d,dk,dr);if(dk==='updateMany')return async(input:any)=>{const written=await method.call(d,input);if(input.data?.status==='PAID'){failPaymentWrite=false;throw Error('QA abort after payment write')}return written};return typeof method==='function'?method.bind(d):method}});return typeof value==='function'?value.bind(t):value}})),...args)}
 const v=Reflect.get(target,key,receiver);return typeof v==='function'?v.bind(target):v}})
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireAdmin:async()=>({id:admin,name:'QA admin',role:'ADMIN'})}))
mock.module('@/lib/notify',()=>({notify:async(id:string)=>{notices.push(id);return true},audit:async(_actor:any,action:string)=>{audits.push(action)}}))
// Official settlement + database writes are real. Only external notices are isolated.
const mail=await import('@/lib/mailer')
mock.module('@/lib/mailer',()=>({...mail,emailPaymentReceipt:async()=>true,emailFinalRegistration:async()=>true,emailCertificateIssued:async()=>true}))
const {PATCH}=await import('@/app/api/admin/payments/proofs/[id]/route')
const review=(id:string,action='ACCEPT')=>PATCH(new NextRequest('https://example.invalid/api/admin/payments/proofs/'+id,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({action,reason:'Synthetic QA reason'})}),{params:Promise.resolve({id})})
const ownerChange=()=>raw.$transaction([raw.admissionApplication.update({where:{id:app},data:{userId:b,email:b+'@example.invalid'}}),raw.payment.update({where:{id:payment},data:{userId:b}})])
const programChange=()=>raw.admissionApplication.update({where:{id:app},data:{programId:q,program:'Test program B'}})
const proofStatus=async(id=first)=>(await raw.paymentProof.findUniqueOrThrow({where:{id}})).status
beforeAll(async()=>{
 if(!url)return
 if((await raw.$queryRaw<{name:string}[]>`SELECT current_database() AS name`)[0]?.name!=='academy_installment_lock'||await raw.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic database only')
 await raw.user.createMany({data:[a,b,admin].map(id=>({id,email:id+'@example.invalid',name:'QA',password:'fixture-only',role:id===admin?'ADMIN':'STUDENT',status:'ACTIVE'}))})
 for(const id of [p,q])await raw.program.create({data:{id,slug:id,titleAr:'QA program',description:'QA only',category:'DIPLOMA',active:true,price:320,maxStudyDays:365}})
 await raw.admissionApplication.create({data:{id:app,reference:app,fullName:'QA A',email:a+'@example.invalid',phone:'0000',country:'TEST',education:'HIGH_SCHOOL',program:'Test program A',programId:p,userId:a,status:'AWAITING_FEE'}})
 await raw.payment.create({data:{id:payment,invoiceNo:payment,userId:a,admissionId:app,purpose:'APPLICATION_FEE',description:'SYNTHETIC ONLY',amount:100,amountCents:100,status:'UNPAID',currency:'USD',method:'BANK_TRANSFER'}})
 for(const id of [first,second])await raw.paymentProof.create({data:{id,paymentId:payment,uploadedById:a,status:'PENDING',declaredAmount:100,fileName:'qa.pdf',mimeType:'application/pdf',fileSize:10,checksum:id,storageProvider:'LOCAL',storageKey:id}})
})
beforeEach(async()=>{
 if(!url)return
 afterRead=undefined;initialReadBarrier=undefined;failPaymentWrite=false;notices=[];audits=[]
 await raw.admissionApplication.update({where:{id:app},data:{userId:a,email:a+'@example.invalid',programId:p,program:'Test program A',status:'AWAITING_FEE'}})
 await raw.payment.deleteMany({where:{id:alienPayment}})
 await raw.payment.update({where:{id:payment},data:{invoiceNo:payment,userId:a,status:'UNPAID',receiptNo:null,paidAt:null}})
 await raw.paymentProof.deleteMany({where:{paymentId:payment,id:{notIn:[first,second]}}})
 await raw.paymentProof.updateMany({where:{paymentId:payment},data:{status:'PENDING',reviewedById:null,reviewedAt:null,adminNote:null}})
})
afterAll(async()=>{if(url){await raw.paymentProof.deleteMany({where:{paymentId:payment}});await raw.payment.deleteMany({where:{id:{in:[payment,alienPayment]}}});await raw.admissionApplication.deleteMany({where:{id:app}});await raw.program.deleteMany({where:{id:{in:[p,q]}}});await raw.user.deleteMany({where:{id:{in:[a,b,admin]}}});await raw.$disconnect()}})
pgTest('control: same proof concurrent ACCEPT/REJECT records only one winner',async()=>{const responses=await Promise.all([review(first),review(first,'REJECT')]);expect(responses.map(r=>r.status).sort()).toEqual([200,409]);expect(audits.filter(a=>['ACCEPT_PAYMENT_PROOF','REJECT_PAYMENT_PROOF'].includes(a)).length).toBe(1)})
pgTest('control: repeat rejection after lost response does not notify twice',async()=>{expect((await review(first,'REJECT')).status).toBe(200);expect((await review(first,'REJECT')).status).toBe(409);expect(notices).toEqual([a]);expect(await proofStatus()).toBe('REJECTED')})
pgTest('owner changes after read: reject must not write or notify old owner',async()=>{afterRead=ownerChange;const r=await review(first,'REJECT');expect(r.status).toBe(409);expect(await proofStatus()).toBe('PENDING');expect(notices).toEqual([])})
pgTest('owner changes after read: accept must not settle new owner invoice',async()=>{afterRead=ownerChange;const r=await review(first);expect(r.status).toBe(409);expect(await proofStatus()).toBe('PENDING');expect((await raw.payment.findUniqueOrThrow({where:{id:payment}})).status).toBe('UNPAID')})
pgTest('program changes after read: accept must not settle changed program',async()=>{afterRead=programChange;const r=await review(first);expect(r.status).toBe(409);expect(await proofStatus()).toBe('PENDING');expect((await raw.payment.findUniqueOrThrow({where:{id:payment}})).status).toBe('UNPAID')})
pgTest('two distinct pending proofs race on same invoice: only one acceptance',async()=>{let n=0,release!:()=>void;const ready=new Promise<void>(r=>{release=r});initialReadBarrier=async()=>{if(++n===2)release();await ready};const out=await Promise.all([review(first),review(second)]);expect(out.map(r=>r.status).sort()).toEqual([200,409]);expect(await raw.paymentProof.count({where:{paymentId:payment,status:'ACCEPTED'}})).toBe(1);expect((await raw.payment.findUniqueOrThrow({where:{id:payment}})).status).toBe('PAID');expect(audits.filter(a=>a==='ACCEPT_PAYMENT_PROOF').length).toBe(1)})
pgTest('invoice paid after initial read: rejection must not modify reviewed proof',async()=>{afterRead=()=>raw.payment.update({where:{id:payment},data:{status:'PAID',receiptNo:tag+'-unrelated-receipt',paidAt:new Date()}});expect((await review(first,'REJECT')).status).toBe(409);expect(await proofStatus()).toBe('PENDING');expect(notices).toEqual([])})

pgTest('successful acceptance persists one receipt; retry cannot accept next proof or duplicate effects',async()=>{
 const r=await review(first);expect(r.status).toBe(200);expect(await proofStatus()).toBe('ACCEPTED')
 const paid=await raw.payment.findUniqueOrThrow({where:{id:payment}});expect(paid.status).toBe('PAID');expect(paid.receiptNo).toBeTruthy()
 const before=[...audits];expect((await review(first)).status).toBe(409);expect((await review(second)).status).toBe(409)
 expect((await raw.payment.findUniqueOrThrow({where:{id:payment}})).receiptNo).toBe(paid.receiptNo);expect(audits).toEqual(before);expect(await proofStatus(second)).toBe('PENDING')
})

pgTest('fault after actual payment write rolls accepted proof and receipt back together, then one retry works',async()=>{
 failPaymentWrite=true;expect((await review(first)).status).toBe(500)
 expect(await proofStatus()).toBe('PENDING');expect(await raw.payment.findUniqueOrThrow({where:{id:payment}})).toMatchObject({status:'UNPAID',receiptNo:null});expect(audits).toEqual([])
 expect((await review(first)).status).toBe(200);expect(await proofStatus()).toBe('ACCEPTED');expect((await raw.payment.findUniqueOrThrow({where:{id:payment}})).status).toBe('PAID')
})

pgTest('after stale rejection rightful new owner can provide a fresh proof and get exactly one receipt',async()=>{
 afterRead=ownerChange;expect((await review(first,'REJECT')).status).toBe(409);expect(notices).toEqual([]);expect(await proofStatus()).toBe('PENDING')
 const newProof=tag+'-new-owner';await raw.paymentProof.create({data:{id:newProof,paymentId:payment,uploadedById:b,status:'PENDING',declaredAmount:100,fileName:'new-qa.pdf',mimeType:'application/pdf',fileSize:10,checksum:newProof,storageProvider:'LOCAL',storageKey:newProof}})
 expect((await review(newProof)).status).toBe(200);expect(await proofStatus(newProof)).toBe('ACCEPTED')
 const paid=await raw.payment.findUniqueOrThrow({where:{id:payment}});expect(paid).toMatchObject({status:'PAID',userId:b});expect(paid.receiptNo).toBeTruthy();expect(await raw.paymentProof.count({where:{paymentId:payment,status:'ACCEPTED'}})).toBe(1)
 expect((await review(first)).status).toBe(409)
})
pgTest('contradictory stored payment owner and admission owner fail closed for both decisions',async()=>{
 await raw.admissionApplication.update({where:{id:app},data:{userId:b,email:b+'@example.invalid'}})
 expect((await review(first,'REJECT')).status).toBe(409);expect((await review(first)).status).toBe(409)
 expect(await proofStatus()).toBe('PENDING');expect(notices).toEqual([]);expect((await raw.payment.findUniqueOrThrow({where:{id:payment}})).status).toBe('UNPAID')
})


pgTest('invoice number reassignment cannot settle a different locked payment than the proof belongs to',async()=>{
 afterRead=()=>raw.$transaction([
  raw.payment.update({where:{id:payment},data:{invoiceNo:tag+'-renamed'}}),
  raw.payment.create({data:{id:alienPayment,invoiceNo:payment,userId:b,purpose:'APPLICATION_FEE',description:'SYNTHETIC OTHER INVOICE',amount:100,amountCents:100,status:'UNPAID',currency:'USD',method:'BANK_TRANSFER'}})
 ])
 const response=await review(first)
 expect(response.status).toBe(409)
 expect(await proofStatus()).toBe('PENDING')
 expect((await raw.payment.findUniqueOrThrow({where:{id:payment}})).status).toBe('UNPAID')
 expect((await raw.payment.findUniqueOrThrow({where:{id:alienPayment}})).status).toBe('UNPAID')
})
