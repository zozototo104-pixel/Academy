/// <reference types="bun-types" />
import {afterAll,beforeAll,beforeEach,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
import {mkdtemp,writeFile,unlink,readdir,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
const url=process.env.PROOF_UPLOAD_TEST_DB,u=url?new URL(url):null
if(url&&(u?.protocol!=='postgresql:'||u.hostname!=='127.0.0.1'||u.port!=='55488'||u.pathname!=='/academy_installment_lock'||u.search||u.hash||url!==process.env.DATABASE_URL||url!==process.env.DIRECT_URL))throw Error('Dedicated local fixture database only')
if(process.env.PROOF_UPLOAD_TEST_REQUIRED==='1'&&!url)throw Error('Required test database missing')
const pgTest=url?test:test.skip
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_installment_lock'}}})
const rival=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_installment_lock'}}})
const tag='proof-upload-'+crypto.randomUUID(),a=tag+'-a',b=tag+'-b',admin=tag+'-admin',supervisor=tag+'-supervisor',program=tag+'-program',app=tag+'-app',agent=tag+'-agent',payment=tag+'-payment'
const email=(id:string)=>id+'@example.invalid'
let actor=a,root='',afterStore:(()=>Promise<unknown>)|undefined,barrier:(()=>Promise<void>)|undefined,notices=0,uploads=0
let sequence=0,loseCommit=false,failDelete=false
let beforeLock:(()=>Promise<unknown>)|undefined
let atCreate:(()=>Promise<unknown>)|undefined
const db=new Proxy(raw,{get(target,key,receiver){
 if(key==='$transaction')return async(...args:any[])=>{
  if(beforeLock){const hook=beforeLock;beforeLock=undefined;await hook()}
  const [work,options]=args
  const result=await target.$transaction(async tx=>work(new Proxy(tx,{get(t,k,r){
   if(k==='paymentProof')return new Proxy(t.paymentProof,{get(d,m,receiver){
    if(m==='create')return async (input:any)=>{if(atCreate){const hook=atCreate;atCreate=undefined;await hook()}return d.create(input)}
    const v=Reflect.get(d,m,receiver);return typeof v==='function'?v.bind(d):v
   }})
   const v=Reflect.get(t,k,r);return typeof v==='function'?v.bind(t):v
  }})),options)
  if(loseCommit&&result?.storageKey){loseCommit=false;throw Error('QA lost commit response')}
  return result
 }
 const v=Reflect.get(target,key,receiver);return typeof v==='function'?v.bind(target):v
}})
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>raw.user.findUniqueOrThrow({where:{id:actor}})}))
mock.module('@/lib/notify',()=>({notify:async()=>{notices++;return true},audit:async()=>{}}))
// Local filesystem only; no R2, provider, real payment or notification.
mock.module('@/lib/storage',()=>({
 storeFileBuffer:async({buffer,beforeWrite}:any)=>{
  const name='proof-'+(++sequence)+'.png',key='payment-proofs/'+tag+'/'+name
  await beforeWrite?.(key);await writeFile(join(root,name),buffer);uploads++
  if(afterStore){const hook=afterStore;afterStore=undefined;await hook()}
  if(barrier)await barrier()
  return {key,provider:'LOCAL',url:'/qa/'+name}
 },
 deleteStoredFile:async(key:string)=>{if(failDelete)return false;await unlink(join(root,key.split('/').pop()!)).catch(()=>{});return true},
 storageErrorMessage:(error:any)=>String(error?.message||error),
}))
const {POST}=await import('@/app/api/payments/proofs/route')
function request(amount='100'){
 const form=new FormData();form.set('paymentId',payment);form.set('amount',amount)
 form.set('file',new File([new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3,4,5,6,7,8])],'synthetic.png',{type:'image/png'}))
 return POST(new NextRequest('https://example.invalid/api/payments/proofs',{method:'POST',body:form}))
}
const count=()=>raw.paymentProof.count({where:{paymentId:payment}})
const markers=()=>raw.setting.count({where:{key:{startsWith:'payment-proof-upload:payment-proofs/'+tag+'/'}}})
const ownerChange=()=>raw.payment.update({where:{id:payment},data:{userId:b,payerEmail:email(b)}})
const paidChange=()=>raw.payment.update({where:{id:payment},data:{status:'PAID',receiptNo:tag+'-receipt',paidAt:new Date()}})
beforeAll(async()=>{
 if(!url)return
 if((await raw.$queryRaw<{name:string}[]>`SELECT current_database() AS name`)[0]?.name!=='academy_installment_lock'||await raw.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic database only')
 root=await mkdtemp(join(tmpdir(),'proof-upload-fixture-'))
 await raw.user.createMany({data:[a,b,admin,supervisor].map(id=>({id,email:email(id),name:'QA',password:'fixture-only',role:id===admin?'ADMIN':id===supervisor?'SUPERVISOR':'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}))})
 await raw.program.create({data:{id:program,slug:program,titleAr:'QA programme',description:'Synthetic only',category:'DIPLOMA',active:true,price:100,maxStudyDays:365}})
 await raw.admissionApplication.create({data:{id:app,reference:app,fullName:'QA account',email:email(a),phone:'0000',country:'TEST',education:'HIGH_SCHOOL',program:'QA programme',programId:program,userId:a,supervisorId:supervisor,status:'SUPERVISOR_ASSIGNED'}})
 await raw.agentApplication.create({data:{id:agent,userId:a,email:email(a),kind:'ACCREDITATION',accreditationType:'TRAINER',status:'APPROVED',repName:'QA',orgName:'QA',phone:'000',country:'TEST'}})
 await raw.payment.create({data:{id:payment,invoiceNo:payment,userId:a,payerEmail:email(a),purpose:'OTHER',description:'Synthetic only',amount:100,amountCents:100,status:'UNPAID',currency:'USD',method:'BANK_TRANSFER'}})
})
beforeEach(async()=>{
 if(!url)return
 actor=a;afterStore=undefined;barrier=undefined;beforeLock=undefined;atCreate=undefined;loseCommit=false;failDelete=false;notices=uploads=0
 await raw.user.updateMany({where:{id:{in:[a,b,admin,supervisor]}},data:{status:'ACTIVE',emailVerifiedAt:new Date()}})
 await raw.user.update({where:{id:admin},data:{role:'ADMIN'}})
 await raw.academicResearcherProfile.deleteMany({where:{userId:a}})
 await raw.paymentProof.deleteMany({where:{paymentId:payment}})
 await raw.setting.deleteMany({where:{key:{startsWith:'payment-proof-upload:payment-proofs/'+tag+'/'}}})
 await raw.payment.update({where:{id:payment},data:{userId:a,payerEmail:email(a),admissionId:null,agentId:null,purpose:'OTHER',status:'UNPAID',receiptNo:null,paidAt:null}})
 await raw.admissionApplication.update({where:{id:app},data:{userId:a,email:email(a),supervisorId:supervisor}})
 await raw.agentApplication.update({where:{id:agent},data:{userId:a,email:email(a),status:'APPROVED'}})
 for(const name of await readdir(root))await unlink(join(root,name))
})
afterAll(async()=>{
 if(url){await raw.academicResearcherProfile.deleteMany({where:{userId:a}});await raw.paymentProof.deleteMany({where:{paymentId:payment}});await raw.payment.deleteMany({where:{id:payment}});await raw.setting.deleteMany({where:{key:{startsWith:'payment-proof-upload:payment-proofs/'+tag+'/'}}});await raw.agentApplication.deleteMany({where:{id:agent}});await raw.admissionApplication.deleteMany({where:{id:app}});await raw.program.deleteMany({where:{id:program}});await raw.user.deleteMany({where:{id:{in:[a,b,admin,supervisor]}}});if(root)await rm(root,{recursive:true,force:true})}
 await Promise.all([raw.$disconnect(),rival.$disconnect()])
})
pgTest('owner uploads once; repeated same file after lost response returns same row',async()=>{
 const first=await request();expect(first.status).toBe(200);const id=(await first.json()).proof.id
 const second=await request();expect(second.status).toBe(200);expect(await second.json()).toMatchObject({duplicate:true,proof:{id}})
 expect(await count()).toBe(1);expect(await readdir(root)).toHaveLength(1);expect(uploads).toBe(1);expect(notices).toBe(1)
})
pgTest('owner changed after storage: deny and remove newly stored unlinked bytes',async()=>{
 afterStore=ownerChange;const result=await request();expect(result.status).toBe(404);expect(await count()).toBe(0);expect(await readdir(root)).toHaveLength(0);expect(await markers()).toBe(0);expect(notices).toBe(0)
})
pgTest('invoice paid after storage: no new proof and no unlinked bytes or notice',async()=>{
 afterStore=paidChange;const result=await request();expect(result.status).toBe(400);expect(await count()).toBe(0);expect(await readdir(root)).toHaveLength(0);expect(await markers()).toBe(0);expect(notices).toBe(0)
})
pgTest('two concurrent identical files create one row and one retained file',async()=>{
 let n=0,release!:()=>void;const gate=new Promise<void>(r=>{release=r});barrier=async()=>{if(++n===2)release();await gate}
 const [x,y]=await Promise.all([request(),request()]);expect(x.status).toBe(200);expect(y.status).toBe(200)
 expect((await x.json()).proof.id).toBe((await y.json()).proof.id);expect(await count()).toBe(1);expect(await readdir(root)).toHaveLength(1);expect(notices).toBe(1)
})

pgTest('lost database commit reply recovers the committed row and preserves its only file',async()=>{
 loseCommit=true;const first=await request();expect(first.status).toBe(200);const body=await first.json();expect(body.duplicate).toBe(true)
 const second=await request();expect(second.status).toBe(200);expect(await second.json()).toMatchObject({duplicate:true,proof:{id:body.proof.id}})
 expect(await count()).toBe(1);expect(await readdir(root)).toHaveLength(1);expect(await markers()).toBe(0);expect(uploads).toBe(1);expect(notices).toBeLessThanOrEqual(1)
})
pgTest('stale duplicate authorization never returns the old proof to former owner',async()=>{
 expect((await request()).status).toBe(200);beforeLock=ownerChange
 const r=await request();expect(r.status).toBe(404);expect((await r.json()).proof).toBeUndefined();expect(await count()).toBe(1);expect(await readdir(root)).toHaveLength(1);expect(uploads).toBe(1)
})
pgTest('failed cleanup preserves the durable marker for the unlinked file',async()=>{
 afterStore=ownerChange;failDelete=true;const r=await request();expect(r.status).toBe(404);expect(await count()).toBe(0);expect(await markers()).toBe(1);expect(await readdir(root)).toHaveLength(1);expect(notices).toBe(0)
})
pgTest('rightful new owner may upload fresh proof after stale request was denied',async()=>{
 afterStore=ownerChange;expect((await request()).status).toBe(404);expect(await count()).toBe(0)
 actor=b;const r=await request();expect(r.status).toBe(200);expect(await count()).toBe(1);expect((await raw.paymentProof.findFirstOrThrow({where:{paymentId:payment}})).uploadedById).toBe(b);expect(await readdir(root)).toHaveLength(1);expect(notices).toBe(1)
})

pgTest('changed admission ownership under same direct payment cannot use stale linked evidence',async()=>{
 await raw.payment.update({where:{id:payment},data:{admissionId:app}})
 afterStore=()=>raw.admissionApplication.update({where:{id:app},data:{userId:b,email:email(b)}})
 expect((await request()).status).toBe(409);expect(await count()).toBe(0);expect(await readdir(root)).toHaveLength(0);expect(await markers()).toBe(0);expect(notices).toBe(0)
})
pgTest('supervisor loses assigned student while file is stored: deny and clean the unlinked file',async()=>{
 actor=supervisor;await raw.payment.update({where:{id:payment},data:{admissionId:app}})
 afterStore=()=>raw.admissionApplication.update({where:{id:app},data:{supervisorId:null}})
 expect((await request()).status).toBe(404);expect(await count()).toBe(0);expect(await readdir(root)).toHaveLength(0);expect(await markers()).toBe(0);expect(notices).toBe(0)
})

pgTest('trainer application owner changes after storage: no proof or retained orphan',async()=>{
 await raw.payment.update({where:{id:payment},data:{userId:null,payerEmail:null,agentId:agent,purpose:'ACCREDITATION'}})
 afterStore=()=>raw.agentApplication.update({where:{id:agent},data:{userId:b,email:email(b)}})
 expect((await request()).status).toBe(404);expect(await count()).toBe(0);expect(await readdir(root)).toHaveLength(0);expect(await markers()).toBe(0)
})
pgTest('trainer application closes after storage: existing payability policy refuses the upload',async()=>{
 await raw.payment.update({where:{id:payment},data:{userId:null,payerEmail:null,agentId:agent,purpose:'ACCREDITATION'}})
 afterStore=()=>raw.agentApplication.update({where:{id:agent},data:{status:'REVOKED'}})
 expect((await request()).status).toBe(409);expect(await count()).toBe(0);expect(await readdir(root)).toHaveLength(0);expect(await markers()).toBe(0)
})

async function expectRefusalAfterStore() {
 const result=await request();expect(result.status).toBe(404);expect((await result.json()).proof).toBeUndefined()
 expect(await count()).toBe(0);expect(await readdir(root)).toHaveLength(0);expect(await markers()).toBe(0);expect(notices).toBe(0)
}
pgTest('administrator role revoked after storage cannot bind bytes under old privileged scope',async()=>{
 actor=admin;afterStore=()=>raw.user.update({where:{id:admin},data:{role:'STUDENT'}})
 await expectRefusalAfterStore()
})
pgTest('owner account disabled after storage cannot bind proof',async()=>{
 afterStore=()=>raw.user.update({where:{id:a},data:{status:'DISABLED'}})
 await expectRefusalAfterStore()
})
pgTest('trainer verification withdrawn after storage cannot bind proof',async()=>{
 await raw.payment.update({where:{id:payment},data:{userId:null,payerEmail:null,agentId:agent,purpose:'ACCREDITATION'}})
 afterStore=()=>raw.user.update({where:{id:a},data:{emailVerifiedAt:null}})
 await expectRefusalAfterStore()
})
// Prisma raw queries return lazy PrismaPromise thenables. Await the actual
// rival query before asserting its PostgreSQL lock error, so the test proves
// the DB conflict rather than Bun's Promise matcher accepting the wrapper.
async function expectLocked(probe:()=>PromiseLike<unknown>) {
 let failure: unknown
 try { await probe() } catch(error) { failure=error }
 expect(failure).toMatchObject({code:'P2010',meta:{code:'55P03'}})
}
pgTest('independent assigned admission and actor are locked through the actual proof insert',async()=>{
 actor=supervisor // Invoice has no admission FK; the separate assignment authorizes it.
 atCreate=async()=>{
  await expectLocked(()=>rival.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id=${app} FOR UPDATE NOWAIT`)
  await expectLocked(()=>rival.$queryRaw`SELECT id FROM "User" WHERE id=${supervisor} FOR UPDATE NOWAIT`)
 }
 expect((await request()).status).toBe(200);expect(await count()).toBe(1)
 await raw.admissionApplication.update({where:{id:app},data:{supervisorId:null}})
 const refused=await request();expect(refused.status).toBe(404);expect((await refused.json()).proof).toBeUndefined();expect(await count()).toBe(1)
})
async function renewalFixture(){
 await raw.academicResearcherProfile.create({data:{userId:a,admissionId:app,slug:tag+'-researcher',fullName:'QA researcher',status:'EXPIRED',expiresAt:new Date(Date.now()-1000)}})
 await raw.payment.update({where:{id:payment},data:{admissionId:app,purpose:'RESEARCHER_RENEWAL'}})
}
pgTest('renewal profile remains locked until proof binding commits',async()=>{
 await renewalFixture();atCreate=async()=>{
  await expectLocked(()=>rival.$queryRaw`SELECT id FROM "AcademicResearcherProfile" WHERE "userId"=${a} FOR UPDATE NOWAIT`)
 }
 expect((await request()).status).toBe(200);expect(await count()).toBe(1)
})
pgTest('researcher revoked after storage is refused and unlinked bytes removed',async()=>{
 await renewalFixture();afterStore=()=>raw.academicResearcherProfile.update({where:{userId:a},data:{status:'REVOKED',revokedAt:new Date()}})
 expect((await request()).status).toBe(409);expect(await count()).toBe(0);expect(await readdir(root)).toHaveLength(0);expect(await markers()).toBe(0);expect(notices).toBe(0)
})
