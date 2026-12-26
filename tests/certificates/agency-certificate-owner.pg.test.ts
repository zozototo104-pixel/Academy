import {afterAll,beforeAll,beforeEach,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
const url=process.env.CAMPUS_CERTIFICATE_ACCEPTANCE_DB
const u=url?new URL(url):null
if(url&&(u?.protocol!=='postgresql:'||u.hostname!=='127.0.0.1'||u.port!=='55490'||u.pathname!=='/academy_campus_certificate'||u.search||u.hash||url!==process.env.DATABASE_URL||url!==process.env.DIRECT_URL))throw Error('Synthetic dedicated PG only')
if(process.env.CAMPUS_CERTIFICATE_ACCEPTANCE_REQUIRED==='1'&&!url)throw Error('Required dedicated PG missing')
const pgTest=url?test:test.skip
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_campus_certificate'}}})
let afterAgencyRead:(()=>Promise<unknown>)|undefined
const db=raw.$extends({query:{agentApplication:{async findUnique({args,query}){const row=await query(args);if(afterAgencyRead){const run=afterAgencyRead;afterAgencyRead=undefined;await run()}return row}}}})
const tag='agency-cert-'+crypto.randomUUID(), owner=tag+'-owner', foreign=tag+'-foreign', admin=tag+'-admin', prog=tag+'-program', serial=tag+'-serial', token=crypto.randomUUID().replace(/-/g,''), certId=tag+'-cert', agentId=tag+'-agent'
let enrollmentId:string,admissionId:string
let actorId:string|null=owner, duringRender:(()=>Promise<unknown>)|undefined,captured:unknown
mock.module('@/lib/db',()=>({db}))
const auth=await import('@/lib/auth')
mock.module('@/lib/auth',()=>({...auth,getCurrentUser:async()=>actorId?db.user.findUnique({where:{id:actorId}}):null}))
const rate=await import('@/lib/rate-limit')
mock.module('@/lib/rate-limit',()=>({...rate,enforceDatabaseApiRateLimit:async()=>null,enforceApiRateLimit:()=>null}))
const pdf=await import('@/lib/pdf/official')
const synthetic='%PDF-1.4 SYNTHETIC PRIVATE AGENCY'
mock.module('@/lib/pdf/official',()=>({...pdf,renderOfficialPdf:async(args:unknown)=>{captured=args;if(duringRender){const run=duringRender;duringRender=undefined;await run()}return Buffer.from(synthetic)}}))
const verify=await import('@/app/api/certificates/verify/route')
const pdfRoute=await import('@/app/api/pdf/certificates/[id]/route')
const list=await import('@/app/api/certificates/route')
const req=(path:string)=>new NextRequest('https://academy.invalid'+path)
const email=(id:string)=>id+'@example.invalid'
const phone=(id:string)=>id===owner?'1234':id===foreign?'5678':'9999'
const details=(emailAddr:string,last4:string)=>verify.POST(new NextRequest('https://academy.invalid/api/certificates/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({serial,email:emailAddr,phoneLast4:last4})}))
const download=(id:string)=>pdfRoute.GET(req('/api/pdf/certificates/'+id),{params:Promise.resolve({id})})
const cert=(data:Parameters<typeof db.certificate.update>[0]['data'])=>db.certificate.update({where:{id:certId},data})
const agent=(data:Parameters<typeof db.agentApplication.update>[0]['data'])=>db.agentApplication.update({where:{id:agentId},data})
beforeAll(async()=>{
 if(!url)return
 expect((await db.$queryRaw<{name:string}[]>`SELECT current_database() AS name`)[0]?.name).toBe('academy_campus_certificate')
 if(await db.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic accounts only')
 for(const id of [owner,foreign,admin])await db.user.create({data:{id,email:email(id),phone:'000'+phone(id),name:'QA '+id,password:'fixture-only',role:id===admin?'ADMIN':'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}})
 await db.program.create({data:{id:prog,slug:prog,titleAr:'SYNTHETIC FOREIGN PROGRAM',description:'QA',category:'DIPLOMA',active:true,price:0,semestersCount:1,maxStudyDays:90,academicApproved:true}})
 const a=await db.admissionApplication.create({data:{id:foreign+'-admission',reference:'SYNTHETIC FOREIGN ADMISSION',userId:foreign,programId:prog,fullName:'Synthetic foreign name',email:email(foreign),phone:'0005678',country:'SYNTHETIC FOREIGN COUNTRY',education:'BACHELOR',program:'SYNTHETIC FOREIGN PROGRAM',status:'CERTIFIED'}})
 const e=await db.enrollment.create({data:{userId:foreign,programId:prog,admissionId:a.id,status:'COMPLETED',certificateNo:tag+'foreign-serial',finalScore:92}})
 admissionId=a.id;enrollmentId=e.id
 await db.agentApplication.create({data:{id:agentId,userId:owner,kind:'AGENCY',status:'APPROVED',orgName:'Synthetic agency',repName:'Synthetic agency owner',email:email(owner),phone:'0001234',country:'Synthetic agency country',territory:'Synthetic agency territory'}})
 await db.certificate.create({data:{id:certId,serial,qrToken:token,type:'AGENCY',holderName:'Synthetic agency',program:'Synthetic agency contract',grade:'SYNTHETIC AGENCY PRIVATE GRADE',agentId,valid:true}})
})
beforeEach(async()=>{
 if(!url)return
 actorId=owner;duringRender=undefined;captured=undefined;afterAgencyRead=undefined
 await agent({userId:owner,email:email(owner),phone:'0001234',kind:'AGENCY',status:'APPROVED',revokedAt:null})
 await cert({agentId,userId:null,admissionId:null,enrollmentId:null,valid:true,revokedAt:null,revokedReason:null})
})
afterAll(async()=>{
 if(url){await db.certificate.deleteMany({where:{id:certId}});await db.agentApplication.deleteMany({where:{id:agentId}});await db.enrollment.deleteMany({where:{programId:prog}});await db.admissionApplication.deleteMany({where:{programId:prog}});await db.program.deleteMany({where:{id:prog}});await db.user.deleteMany({where:{id:{in:[owner,foreign,admin]}}})}
 await raw.$disconnect()
})
pgTest('agency owner and QR-authorized public PDF retain existing access, stranger denied by serial',async()=>{
 const d=await details(email(owner),phone(owner));expect(d.status).toBe(200);expect((await d.json()).certificate.grade).toBe('SYNTHETIC AGENCY PRIVATE GRADE')
 expect((await details(email(foreign),phone(foreign))).status).toBe(403)
 expect((await download(serial)).status).toBe(200)
 actorId=foreign;expect((await download(serial)).status).toBe(403)
 actorId=null;expect((await download(token)).status).toBe(200);expect((await download(serial)).status).toBe(403)
})
pgTest('contradictory direct user link does not allow unrelated owner to unlock agency details or list',async()=>{
 await cert({userId:foreign})
 actorId=foreign;const r=await details(email(foreign),phone(foreign));expect(r.status).toBe(403)
 const l=await list.GET();expect((await l.json()).certificates.map((c:{id:string})=>c.id)).not.toContain(certId)
 expect((await download(serial)).status).toBe(403)
})
pgTest('unrelated academic admission credentials cannot unlock agency details',async()=>{
 await cert({admissionId,enrollmentId})
 const r=await details(email(foreign),phone(foreign));expect(r.status).toBe(403)
 actorId=foreign;expect((await download(serial)).status).toBe(403)
})
pgTest('agency owner cannot see another person academic record via a mislinked certificate',async()=>{
 await cert({admissionId,enrollmentId})
 const r=await details(email(owner),phone(owner));expect(r.status).toBe(200);const b=await r.json()
 expect(b.certificate.academicProfile).toBeNull();expect(b.certificate.academicRecord).toBeNull()
 const p=await download(serial);expect(p.status).toBe(200);expect(JSON.stringify(captured)).not.toContain('SYNTHETIC FOREIGN ADMISSION')
})
pgTest('foreign direct account and true agency holder cannot combine contact credentials',async()=>{
 await cert({userId:foreign})
 const r=await details(email(foreign),phone(owner));expect(r.status).toBe(403)
})
pgTest('agency reassigned during PDF rendering denies stale private download',async()=>{
 duringRender=()=>agent({userId:foreign,email:email(foreign),phone:'0005678'})
 const p=await download(serial);expect(p.status).toBe(503);expect(await p.text()).not.toContain(synthetic)
 expect((await download(serial)).status).toBe(403)
})
pgTest('unregistered agent application may verify only with its own recorded contacts',async()=>{
 await agent({userId:null})
 expect((await details(email(owner),phone(owner))).status).toBe(200)
 expect((await details(email(foreign),phone(foreign))).status).toBe(403)
 actorId=null;expect((await download(token)).status).toBe(200)
})
pgTest('revoked owner verification keeps existing revoked status and access rules',async()=>{
 await cert({valid:false,revokedAt:new Date(),revokedReason:'synthetic revoke'})
 const r=await details(email(owner),phone(owner));expect(r.status).toBe(200);expect((await r.json()).valid).toBe(false)
 expect((await details(email(foreign),phone(foreign))).status).toBe(403)
})

pgTest('official agency account list is scoped and excludes foreign academic identifiers',async()=>{
 await cert({userId:foreign,admissionId,enrollmentId})
 const r=await list.GET();expect(r.status).toBe(200)
 const certificate=(await r.json()).certificates.find((x:{id:string})=>x.id===certId)
 expect(certificate.id).toBe(certId);expect(certificate.userId).toBe(owner);expect(certificate.admissionId).toBeNull();expect(certificate.enrollmentId).toBeNull()
})
pgTest('agency account transfer after initial contact lookup denies old private details',async()=>{
 afterAgencyRead=()=>agent({userId:foreign,email:email(foreign),phone:'0005678'})
 const r=await details(email(owner),phone(owner));expect(r.status).toBe(503);expect(await r.text()).not.toContain('SYNTHETIC AGENCY PRIVATE GRADE')
 expect((await details(email(owner),phone(owner))).status).toBe(403)
})
pgTest('unlinked historical agency certificate uses its direct owner, not another academic record',async()=>{
 await cert({agentId:null,userId:owner,admissionId,enrollmentId})
 const ownerReply=await details(email(owner),phone(owner));expect(ownerReply.status).toBe(200)
 const r=await details(email(foreign),phone(foreign));expect(r.status).toBe(403)
 actorId=foreign;expect((await download(serial)).status).toBe(403)
 actorId=null;expect((await download(token)).status).toBe(200)
})
