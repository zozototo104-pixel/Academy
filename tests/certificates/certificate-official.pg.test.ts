import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
const url=process.env.CAMPUS_CERTIFICATE_ACCEPTANCE_DB
const parsed=url?new URL(url):null
if(url&&(parsed?.protocol!=='postgresql:'||parsed.hostname!=='127.0.0.1'||parsed.port!=='55490'||parsed.pathname!=='/academy_campus_certificate'||parsed.search||parsed.hash||process.env.DATABASE_URL!==url||process.env.DIRECT_URL!==url))throw Error('Disposable campus certificate PostgreSQL only')
if(process.env.CAMPUS_CERTIFICATE_ACCEPTANCE_REQUIRED==='1'&&!url)throw Error('Dedicated certificate acceptance database required')
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_campus_certificate'}}})
const pgTest=url?test:test.skip
let afterCertRead:(()=>Promise<unknown>)|undefined
let delayMissingGraduation=false
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_campus_certificate'}}}).$extends({query:{certificate:{
 async findMany({args,query}:any){const rows=await query(args);if(afterCertRead){const hook=afterCertRead;afterCertRead=undefined;await hook()}return rows},
},graduationRequest:{
 async findUnique({args,query}:any){const row=await query(args);if(delayMissingGraduation&&!row)await Bun.sleep(45);return row},
}}})
let actorId=''
const tag='cert-qa-'+crypto.randomUUID()
const student=tag+'-student',foreign=tag+'-foreign',admin=tag+'-admin'
const current=async()=>{const user=await raw.user.findUnique({where:{id:actorId}});return user?.status==='ACTIVE'?user:null}
mock.module('@/lib/db',()=>({db}))
const originalAuth=await import('@/lib/auth')
mock.module('@/lib/auth',()=>({...originalAuth,getCurrentUser:current,requireAdmin:async()=>{const user=await current();if(user?.role!=='ADMIN')throw Error('UNAUTHORIZED');return user}}))
mock.module('next/headers',()=>({headers:async()=>new Headers({'x-forwarded-for':'192.0.2.7'}),cookies:async()=>({get:()=>undefined})}))
const rate=await import('@/lib/rate-limit')
mock.module('@/lib/rate-limit',()=>({...rate,enforceApiRateLimit:()=>null,enforceDatabaseApiRateLimit:async()=>null}))
const pdf=await import('@/lib/pdf/official')
mock.module('@/lib/pdf/official',()=>({...pdf,renderOfficialPdf:async()=>Buffer.from('%PDF-1.4 synthetic only')}))
const mailer=await import('@/lib/mailer')
mock.module('@/lib/mailer',()=>({...mailer,sendEmail:async()=>false,sendEmailDetailed:async()=> 'SKIPPED'}))
const myCertificates=await import('@/app/api/certificates/route')
const verify=await import('@/app/api/certificates/verify/route')
const w3c=await import('@/app/api/verify/certificates/[token]/route')
const pdfRoute=await import('@/app/api/pdf/certificates/[id]/route')
const page=(await import('@/app/verify/certificates/[token]/page')).default
const graduation=await import('@/app/api/admin/graduation-requests/route')
type Scope={programId:string;enrollmentId:string;admissionId:string;owner:string;serial:string;token:string}
let a:Scope,b:Scope,other:Scope,invalid:Scope,enrollmentOnly:Scope,reg:Scope,conflict:Scope,stale:Scope,old:Scope
const phone=(id:string)=>id===student?'1234':id===foreign?'5678':'9999'
async function scope(suffix:string,owner:string,title:string,status='COMPLETED',score=82):Promise<Scope>{
 const programId=tag+'-'+suffix,admissionId=programId+'-admission',serial=programId+'-serial',token=crypto.randomUUID().replace(/-/g,'')
 await raw.program.create({data:{id:programId,slug:programId,titleAr:title,description:'QA only',category:'DIPLOMA',active:true,price:0,semestersCount:1,maxStudyDays:90,academicApproved:true,academicReadinessStatus:'APPROVED'}})
 await raw.admissionApplication.create({data:{id:admissionId,reference:admissionId,userId:owner,programId,fullName:'QA '+owner,email:owner+'@example.invalid',phone:'000'+phone(owner),country:'TEST',education:'BACHELOR',program:title,status:status==='COMPLETED'?'CERTIFIED':'SUPERVISOR_ASSIGNED'}})
 const e=await raw.enrollment.create({data:{userId:owner,programId,admissionId,status,certificateNo:status==='COMPLETED'?serial:null,finalScore:score,createdAt:new Date(Date.now()-60*86400000)}})
 return {programId,enrollmentId:e.id,admissionId,owner,serial,token}
}
async function cert(s:Scope,extra:object={}){
 const program=await raw.program.findUniqueOrThrow({where:{id:s.programId}})
 return raw.certificate.create({data:{serial:s.serial,qrToken:s.token,type:'PROGRAM_COMPLETION',holderName:'QA '+s.owner,program:program.titleAr,grade:'QA CERTIFICATE GRADE 82',country:'TEST',userId:s.owner,enrollmentId:s.enrollmentId,admissionId:s.admissionId,legacy:true,valid:true,...extra}})
}
beforeAll(async()=>{
 if(!url)return
 expect((await raw.$queryRaw<{name:string}[]>`SELECT current_database() AS name`)[0]?.name).toBe('academy_campus_certificate')
 if(await raw.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic records only')
 await raw.user.createMany({data:[student,foreign,admin].map(id=>({id,email:id+'@example.invalid',phone:'000'+phone(id),name:'QA '+id,password:'fixture-only',role:id===admin?'ADMIN':'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}))})
 a=await scope('a',student,'برنامج مكرر الاسم');b=await scope('b',student,'برنامج مكرر الاسم')
 other=await scope('foreign',foreign,'برنامج حساب آخر')
 invalid=await scope('invalid',student,'برنامج غير مستوفى','COMPLETED',30)
 enrollmentOnly=await scope('enrollment-only',student,'برنامج مرتبط بالتسجيل فقط')
 reg=await scope('register',student,'برنامج طلب تخرج','ACTIVE',null as any)
 conflict=await scope('conflict',student,'برنامج تعارض الروابط')
 stale=await scope('stale',student,'برنامج إلغاء الشهادة')
 old=await scope('old',student,'برنامج قديم')
 await cert(a);await cert(b);await cert(other);await cert(invalid,{legacy:false})
 await cert(enrollmentOnly,{userId:null,admissionId:null})
 await cert(conflict,{admissionId:other.admissionId})
 await cert(stale)
 await cert(old,{legacy:true,admissionId:null,enrollmentId:null})
})
afterAll(async()=>{
 if(url){
  await raw.graduationRequest.deleteMany({where:{userId:{in:[student,foreign,admin]}}})
  await raw.notification.deleteMany({where:{userId:{in:[student,foreign,admin]}}})
  await raw.auditLog.deleteMany({where:{actorId:{in:[student,foreign,admin]}}})
  await raw.certificate.deleteMany({where:{serial:{startsWith:tag}}})
  await raw.enrollment.deleteMany({where:{programId:{startsWith:tag}}})
  await raw.admissionApplication.deleteMany({where:{programId:{startsWith:tag}}})
  await raw.program.deleteMany({where:{id:{startsWith:tag}}})
  await raw.user.deleteMany({where:{id:{in:[student,foreign,admin]}}})
 }
 await raw.$disconnect();await db.$disconnect()
})
const req=(path:string)=>new NextRequest('https://academy.invalid'+path)
const get=(s:Scope)=>verify.GET(req('/api/certificates/verify?serial='+encodeURIComponent(s.serial)))
const credential=(s:Scope)=>w3c.GET(req('/api/verify/certificates/'+s.token),{params:Promise.resolve({token:s.token})})
const details=(s:Scope,user:string)=>verify.POST(new NextRequest('https://academy.invalid/api/certificates/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({serial:s.serial,email:user+'@example.invalid',phoneLast4:phone(user)})}))
const download=(id:string)=>pdfRoute.GET(req('/api/pdf/certificates/'+id),{params:Promise.resolve({id})})
const ids=(body:any)=>body.certificates?.map((c:any)=>c.serial)||[]
const register=(body:object)=>graduation.POST(new NextRequest('https://academy.invalid/api/admin/graduation-requests',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'REGISTER',...body})}))

pgTest('guest serial verification preserves public minimum and QR capability, including comprehensive award page redaction',async()=>{
 actorId=''
 const response=await get(a);expect(response.status).toBe(200)
 const body=await response.json();expect(body.valid).toBe(true);expect(body.certificate.grade).toBeNull();expect(body.certificate.qrToken).toBeNull();expect(body.certificate.academicRecord).toBeNull()
 const serial=tag+'-comprehensive-serial',token=crypto.randomUUID().replace(/-/g,'')
 await raw.certificate.create({data:{serial,qrToken:token,type:'COMPREHENSIVE_EXAM',holderName:'QA exam award',program:'QA comprehensive',grade:'SECRET SYNTHETIC MARK',valid:true}})
 const tree=JSON.stringify(await page({params:Promise.resolve({token:serial})}))
 expect(tree).not.toContain('SECRET SYNTHETIC MARK');expect(tree).not.toContain(token)
 const tokenTree=JSON.stringify(await page({params:Promise.resolve({token})}))
 expect(tokenTree).toContain('SECRET SYNTHETIC MARK')
})
pgTest('public W3C and linked verification page agree with official eligibility even if stored valid flag is stale',async()=>{
 const publicResult=await get(invalid);expect((await publicResult.json()).valid).toBe(false)
 const cred=await credential(invalid);expect(cred.status).toBe(200);expect((await cred.json()).valid).toBe(false)
 const tree=JSON.stringify(await page({params:Promise.resolve({token:invalid.token})}))
 expect(tree).not.toContain('الشهادة صالحة ومسجلة')
})
pgTest('student list, public verification details and PDF deny a contradictory ownership record',async()=>{
 actorId=student
 const list=await myCertificates.GET();expect(list.status).toBe(200);const serials=ids(await list.json());expect(serials).toContain(a.serial);expect(serials).not.toContain(conflict.serial);expect(serials).not.toContain(other.serial)
 actorId=foreign
 const wrong=await details(conflict,foreign);expect(wrong.status).toBe(403)
 actorId=''
 expect((await (await get(conflict)).json()).valid).toBe(false)
 expect((await download(conflict.token)).status).toBe(403)
})
pgTest('enrollment-only historical certificate appears to its owner and not guest by serial; QR retains permitted PDF capability',async()=>{
 actorId=student;expect(ids(await (await myCertificates.GET()).json())).toContain(enrollmentOnly.serial)
 expect((await download(enrollmentOnly.serial)).status).toBe(200)
 actorId=foreign;expect((await download(enrollmentOnly.serial)).status).toBe(403)
 actorId='';expect((await download(enrollmentOnly.serial)).status).toBe(403)
 expect((await download(enrollmentOnly.token)).status).toBe(200)
})
pgTest('authenticated verification details bind the exact linked programme despite duplicate names',async()=>{
 actorId=''
 const result=await details(b,student);expect(result.status).toBe(200)
 const body=await result.json()
 expect(body.certificate.academicRecord.program.id).toBe(b.programId)
 expect(body.certificate.academicRecord.enrollment.id).toBe(b.enrollmentId)
 expect((await details(b,foreign)).status).toBe(403)
 const historical=await details(old,student);expect(historical.status).toBe(200)
 expect((await historical.json()).certificate.academicRecord).toBeNull()
})
pgTest('student list rejects a revocation committed during the original read without showing the stale certificate',async()=>{
 actorId=student
 const before=await myCertificates.GET();expect(before.status).toBe(200);expect(ids(await before.json())).toContain(stale.serial)
 afterCertRead=()=>raw.certificate.update({where:{serial:stale.serial},data:{valid:false,revokedAt:new Date()}})
 const response=await myCertificates.GET();expect(response.status).toBe(503);expect(ids(await response.json())).toEqual([])
 const fresh=await myCertificates.GET();expect(fresh.status).toBe(200);expect(ids(await fresh.json())).not.toContain(stale.serial)
})
pgTest('administrative registration refuses conflicting supplied enrollment/account/program or admission and does not issue a certificate',async()=>{
 actorId=foreign
 expect((await register({enrollmentId:reg.enrollmentId})).status).toBe(401)
 actorId=admin
 expect((await register({enrollmentId:reg.enrollmentId,userId:foreign,programId:other.programId})).status).toBe(422)
 expect(await raw.graduationRequest.count({where:{enrollmentId:reg.enrollmentId}})).toBe(0)
 expect((await register({enrollmentId:reg.enrollmentId,admissionId:other.admissionId})).status).toBe(422)
 expect(await raw.certificate.count({where:{enrollmentId:reg.enrollmentId}})).toBe(0)
})
pgTest('registration retries on the same official enrollment return one request, and a current record cannot adopt a conflicting historical admission',async()=>{
 const s=await scope('register-retry',student,'طلب تخرج جديد','ACTIVE',null as any)
 actorId=admin
 const older=await raw.admissionApplication.create({data:{id:s.admissionId+'-another',reference:s.admissionId+'-another',userId:student,programId:s.programId,fullName:'QA other application',email:student+'@example.invalid',phone:'0001234',country:'TEST',education:'BACHELOR',program:'طلب تخرج جديد',status:'SUPERVISOR_ASSIGNED'}})
 const wrong=await register({enrollmentId:s.enrollmentId,admissionId:older.id})
 expect(wrong.status).toBe(422)
 const responses=await Promise.all([1,2,3,4].map(()=>register({enrollmentId:s.enrollmentId,userId:student,programId:s.programId,admissionId:s.admissionId})))
 expect(responses.map(r=>r.status)).toEqual([200,200,200,200])
 const records=await Promise.all(responses.map(async r=>(await r.json()).result.requestId))
 expect(new Set(records).size).toBe(1)
 expect(await raw.graduationRequest.count({where:{enrollmentId:s.enrollmentId}})).toBe(1)
 expect(await raw.graduationRequest.findUniqueOrThrow({where:{enrollmentId:s.enrollmentId}})).toMatchObject({userId:student,programId:s.programId,admissionId:s.admissionId,status:'PENDING'})
 expect(await raw.certificate.count({where:{enrollmentId:s.enrollmentId}})).toBe(0)
})


pgTest('concurrent valid REGISTER retries return one durable request without an issuance',async()=>{
 const s=await scope('registration-race',student,'طلب تخرج متزامن','ACTIVE',null as any)
 actorId=admin;delayMissingGraduation=true
 let responses:Response[]
 try{responses=await Promise.all([1,2,3,4].map(()=>register({enrollmentId:s.enrollmentId,userId:student,programId:s.programId,admissionId:s.admissionId})))}finally{delayMissingGraduation=false}
 expect(responses.map(r=>r.status)).toEqual([200,200,200,200])
 const ids=await Promise.all(responses.map(async r=>(await r.json()).result.requestId))
 expect(new Set(ids).size).toBe(1)
 expect(await raw.graduationRequest.count({where:{enrollmentId:s.enrollmentId}})).toBe(1)
 expect(await raw.certificate.count({where:{enrollmentId:s.enrollmentId}})).toBe(0)
})

pgTest('wrong stored graduation-request identity is not silently rewritten or approved by an administrative refresh',async()=>{
 const s=await scope('wrong-stored-request',student,'طلب تخرج متعارض','ACTIVE',null as any)
 const wrong=await raw.graduationRequest.create({data:{enrollmentId:s.enrollmentId,userId:foreign,programId:other.programId,admissionId:other.admissionId,status:'PENDING',ready:false}})
 actorId=admin
 const response=await register({enrollmentId:s.enrollmentId,userId:student,programId:s.programId,admissionId:s.admissionId})
 expect(response.status).toBe(422)
 const preserved=await raw.graduationRequest.findUniqueOrThrow({where:{id:wrong.id}})
 expect(preserved).toMatchObject({userId:foreign,programId:other.programId,admissionId:other.admissionId,status:'PENDING'})
 expect(await raw.certificate.count({where:{enrollmentId:s.enrollmentId}})).toBe(0)
})
