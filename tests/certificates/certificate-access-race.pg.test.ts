import {afterAll,beforeAll,beforeEach,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
const url=process.env.CAMPUS_CERTIFICATE_ACCEPTANCE_DB
const u=url?new URL(url):null
if(url&&(u?.protocol!=='postgresql:'||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/academy_campus_certificate'||u.search||u.hash||url!==process.env.DATABASE_URL||url!==process.env.DIRECT_URL))throw Error('Synthetic dedicated PG only')
if(process.env.CAMPUS_CERTIFICATE_ACCEPTANCE_REQUIRED==='1'&&!url)throw Error('Required dedicated PG missing')
const pgTest=url?test:test.skip
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_campus_certificate'}}})
const tag='race-cert-'+crypto.randomUUID(), owner=tag+'-owner', foreign=tag+'-foreign', prog=tag+'-program', serial=tag+'-serial', token=crypto.randomUUID().replace(/-/g,''), certId=tag+'-certificate', agentId=tag+'-agent'
let enrollmentId:string, admissionId:string, foreignEnrollmentId:string, foreignAdmissionId:string
let actorId:string|null=owner
let afterRead:(()=>Promise<unknown>)|undefined, duringRender:(()=>Promise<unknown>)|undefined
let capturedRender:unknown
const db=raw.$extends({query:{certificate:{async findFirst({args,query}){const row=await query(args);if(afterRead){const run=afterRead;afterRead=undefined;await run()}return row}}}})
mock.module('@/lib/db',()=>({db}))
const auth=await import('@/lib/auth')
mock.module('@/lib/auth',()=>({...auth,getCurrentUser:async()=>actorId?raw.user.findUnique({where:{id:actorId}}):null}))
mock.module('next/headers',()=>({headers:async()=>new Headers({'x-forwarded-for':'192.0.2.8'}),cookies:async()=>({get:()=>undefined})}))
const rate=await import('@/lib/rate-limit')
mock.module('@/lib/rate-limit',()=>({...rate,enforceApiRateLimit:()=>null,enforceDatabaseApiRateLimit:async()=>null}))
const pdf=await import('@/lib/pdf/official')
const synthetic='%PDF-1.4 SYNTHETIC PRIVATE CERTIFICATE'
mock.module('@/lib/pdf/official',()=>({...pdf,renderOfficialPdf:async(args:unknown)=>{capturedRender=args;if(duringRender){const run=duringRender;duringRender=undefined;await run()}return Buffer.from(synthetic)}}))
const verify=await import('@/app/api/certificates/verify/route')
const w3c=await import('@/app/api/verify/certificates/[token]/route')
const pdfRoute=await import('@/app/api/pdf/certificates/[id]/route')
const page=(await import('@/app/verify/certificates/[token]/page')).default
const request=(path:string)=>new NextRequest('https://academy.invalid'+path)
const email=(id:string)=>id+'@example.invalid'
const phone=(id:string)=>id===owner?'1234':'5678'
const details=(id:string)=>verify.POST(new NextRequest('https://academy.invalid/api/certificates/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({serial,email:email(id),phoneLast4:phone(id)})}))
const credential=()=>w3c.GET(request('/api/verify/certificates/'+token),{params:Promise.resolve({token})})
const download=(id:string)=>pdfRoute.GET(request('/api/pdf/certificates/'+id),{params:Promise.resolve({id})})
const update=(data:Parameters<typeof raw.certificate.update>[0]['data'])=>raw.certificate.update({where:{id:certId},data})
const revoke=()=>update({valid:false,revokedAt:new Date(),revokedReason:'synthetic revoked'})
beforeAll(async()=>{
 if(!url)return
 expect((await raw.$queryRaw<{name:string}[]>`SELECT current_database() AS name`)[0]?.name).toBe('academy_campus_certificate')
 if(await raw.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic accounts only')
 for(const id of [owner,foreign])await raw.user.create({data:{id,email:email(id),phone:'000'+phone(id),name:'QA '+id,password:'fixture-only',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}})
 await raw.program.create({data:{id:prog,slug:prog,titleAr:'QA study',description:'QA only',category:'DIPLOMA',active:true,price:0,semestersCount:1,maxStudyDays:90,academicApproved:true}})
 for(const id of [owner,foreign]){
  const a=await raw.admissionApplication.create({data:{id:id+'-admission',reference:id+'-ref',userId:id,programId:prog,fullName:'QA '+id,email:email(id),phone:'000'+phone(id),country:'SYNTHETIC',education:'BACHELOR',program:'QA study',status:'CERTIFIED'}})
  const e=await raw.enrollment.create({data:{userId:id,programId:prog,admissionId:a.id,status:'COMPLETED',certificateNo:id===owner?serial:tag+'-other-serial',finalScore:82}})
  if(id===owner){enrollmentId=e.id;admissionId=a.id}else{foreignEnrollmentId=e.id;foreignAdmissionId=a.id}
 }
 await raw.agentApplication.create({data:{id:agentId,userId:foreign,kind:'AGENCY',orgName:'Synthetic foreign agency',repName:'QA foreign representative',email:email(foreign),phone:'0005678',country:'SYNTHETIC FOREIGN COUNTRY',territory:'SYNTHETIC FOREIGN TERRITORY'}})
 await raw.certificate.create({data:{id:certId,serial,qrToken:token,type:'PROGRAM_COMPLETION',holderName:'QA owner',program:'QA study',grade:'SYNTHETIC PRIVATE GRADE',legacy:true,valid:true,userId:owner,admissionId,enrollmentId}})
})
beforeEach(async()=>{
 if(!url)return
 afterRead=undefined;duringRender=undefined;capturedRender=undefined;actorId=owner
 await update({valid:true,revokedAt:null,revokedReason:null,qrToken:token,userId:owner,enrollmentId,admissionId,agentId:null})
})
afterAll(async()=>{
 if(url){await raw.certificate.deleteMany({where:{id:certId}});await raw.agentApplication.deleteMany({where:{id:agentId}});await raw.enrollment.deleteMany({where:{programId:prog}});await raw.admissionApplication.deleteMany({where:{programId:prog}});await raw.program.deleteMany({where:{id:prog}});await raw.user.deleteMany({where:{id:{in:[owner,foreign]}}})}await raw.$disconnect()
})
pgTest('positive control: owner details and authorized PDF, ordinary foreign credentials denied',async()=>{
 const r=await details(owner);expect(r.status).toBe(200);const b=await r.json();expect(b.valid).toBe(true);expect(b.certificate.academicRecord.enrollment.id).toBe(enrollmentId)
 expect((await details(foreign)).status).toBe(403)
 const pdf=await download(serial);expect(pdf.status).toBe(200);expect(await pdf.text()).toBe(synthetic)
})
pgTest('conflicting agency association must not unlock another owner private academic record',async()=>{
 await update({agentId})
 const r=await details(foreign)
 const body=await r.json();expect(body.certificate?.academicRecord).toBeUndefined();expect(r.status).toBe(403)
})
pgTest('withdrawal after detail lookup cannot return the stale valid certificate',async()=>{
 afterRead=revoke
 const r=await details(owner);expect(r.status).toBe(503);expect(await r.text()).not.toContain('SYNTHETIC PRIVATE GRADE')
 const current=await details(owner);expect(current.status).toBe(200);expect((await current.json()).valid).toBe(false)
})
pgTest('owner reassignment after lookup cannot return old QR or academic record',async()=>{
 afterRead=()=>update({userId:foreign,enrollmentId:foreignEnrollmentId,admissionId:foreignAdmissionId})
 const r=await details(owner);expect(r.status).toBe(503);expect(await r.text()).not.toContain(token)
 expect((await details(owner)).status).toBe(403)
})
pgTest('revocation during PDF rendering cannot produce a stale valid PDF',async()=>{
 duringRender=revoke
 const r=await download(serial);expect(r.status).toBe(503);expect(await r.text()).not.toContain(synthetic)
 // Current revoked-state display policy is not modified.
 expect((await download(serial)).status).toBe(200)
})
pgTest('owner reassignment during PDF rendering must not return old private PDF',async()=>{
 duringRender=()=>update({userId:foreign,enrollmentId:foreignEnrollmentId,admissionId:foreignAdmissionId})
 const r=await download(serial);expect(r.status).toBe(503);expect(await r.text()).not.toContain(synthetic)
 expect((await download(serial)).status).toBe(403)
})
pgTest('public credential lookup must not claim stale validity after revocation',async()=>{
 afterRead=revoke
 const r=await credential();expect(r.status).toBe(503)
 const r2=await credential();expect((await r2.json()).valid).toBe(false)
})
pgTest('public verification page must not render stale valid state or QR after reassignment',async()=>{
 afterRead=()=>update({userId:foreign,enrollmentId:foreignEnrollmentId,admissionId:foreignAdmissionId,qrToken:crypto.randomUUID().replace(/-/g,'')})
 const tree=JSON.stringify(await page({params:Promise.resolve({token})}))
 expect(tree).not.toContain('الشهادة صالحة ومسجلة');expect(tree).not.toContain(token)
})

pgTest('programme certificate with unrelated agency link retains owner access without agency metadata',async()=>{
 await update({agentId})
 const d=await details(owner);expect(d.status).toBe(200);expect((await d.json()).certificate.academicRecord.enrollment.id).toBe(enrollmentId)
 const r=await download(serial);expect(r.status).toBe(200);expect(await r.text()).toBe(synthetic)
 expect(JSON.stringify(capturedRender)).not.toContain('SYNTHETIC FOREIGN TERRITORY')
 expect(JSON.stringify(capturedRender)).not.toContain('SYNTHETIC FOREIGN COUNTRY')
 actorId=foreign;expect((await download(serial)).status).toBe(403)
})
