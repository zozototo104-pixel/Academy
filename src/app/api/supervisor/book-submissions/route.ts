import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { requireSupervisor, type SupervisorActor } from '@/lib/supervisor-scope'
import { validateAdmissionFileSignature } from '@/lib/file-signature'
import { isAactTestEmail } from '@/lib/prod-safety'

export const runtime='nodejs'
export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store'}
const MAX_BYTES=10*1024*1024
const CHUNK_BYTES=384*1024
const MAX_BASE64=CHUNK_BYTES*4/3
const id=z.string().min(1).max(128)
const str=(n:number)=>z.string().trim().max(n)
const uploadId=z.string().uuid()
const input=z.discriminatedUnion('action',[
  z.object({action:z.literal('start'),submissionId:uploadId,programId:id,title:str(220).min(1),author:str(180).optional(),semester:z.number().int().min(1).max(12).nullable().optional(),note:str(2000).optional(),fileName:str(180).min(1),mimeType:str(120),size:z.number().int().min(1).max(MAX_BYTES)}),
  z.object({action:z.literal('chunk'),submissionId:uploadId,index:z.number().int().min(0).max(Math.ceil(MAX_BYTES/CHUNK_BYTES)-1),chunk:z.string().min(4).max(MAX_BASE64)}),
  z.object({action:z.literal('complete'),submissionId:uploadId}),
  z.object({action:z.literal('abort'),submissionId:uploadId}),
  z.object({action:z.literal('review'),submissionId:uploadId,status:z.enum(['RECEIVED','RETURNED']),adminNote:str(2000)}),
])
class SubmissionError extends Error{constructor(message:string,readonly status=409){super(message)}}
const fail=(error:string,status:number)=>NextResponse.json({error},{status,headers})
function handle(error:unknown){
  if(error instanceof SubmissionError)return fail(error.message,error.status)
  const e=error as {message?:string;code?:string;meta?:{code?:string}}
  if(e?.message==='UNAUTHORIZED')return fail('صلاحيات المشرف أو الإدارة مطلوبة',403)
  if(e?.code==='P2034'||e?.code==='P2002'||(e?.code==='P2010'&&['40001','40P01'].includes(String(e.meta?.code))))return fail('تغيّرت حالة التسليم أثناء العمل؛ أعد المحاولة.',409)
  console.error('book submission error',error)
  return fail('تعذر تنفيذ تسليم الكتاب',500)
}
async function activeActor(tx:Prisma.TransactionClient,actor:SupervisorActor){
  if(!await tx.user.findFirst({where:{id:actor.id,role:actor.role,status:'ACTIVE'},select:{id:true}}))throw new SubmissionError('الحساب غير مخول',403)
}
// A private handoff to administration grants no curriculum, student, or grading
// access. Cohort-only staff may submit a proposed resource, not publish a book.
function submissionPrograms(actor:SupervisorActor):Prisma.ProgramWhereInput{
  return {category:{not:'SERVICE'},...(actor.role==='ADMIN'?{}:{OR:[
    {admissions:{some:{supervisorId:actor.id}}},
    {learningPlan:{is:{supervisorId:actor.id}}},
    {learningPlan:{is:{lecturers:{some:{lecturerId:actor.id,active:true}}}}},
    {learningPlan:{is:{cohorts:{some:{status:{not:'CANCELLED'},OR:[
      {academicSupervision:{is:{supervisorId:actor.id}}},
      {lecturerAssignments:{some:{lecturerId:actor.id,active:true}}},
    ]}}}}},
  ]})}
}
async function assertProgram(tx:Prisma.TransactionClient,actor:SupervisorActor,programId:string){
  const p=await tx.program.findFirst({where:{id:programId,...submissionPrograms(actor)},select:{id:true,titleAr:true,semestersCount:true}})
  if(!p)throw new SubmissionError('البرنامج خارج نطاق تكليفك',403)
  return p
}
const submissionSelect={id:true,programId:true,supervisorId:true,title:true,author:true,semester:true,note:true,fileName:true,mimeType:true,size:true,status:true,adminNote:true,createdAt:true,updatedAt:true,resolvedAt:true} satisfies Prisma.SupervisorBookSubmissionSelect
function assemble(row:{size:number;chunks:{index:number;chunk:Uint8Array}[]}){
  const count=Math.ceil(row.size/CHUNK_BYTES)
  if(row.chunks.length!==count)throw new SubmissionError('لم يكتمل رفع جميع أجزاء الكتاب')
  for(let i=0;i<count;i++){
    const c=row.chunks[i]
    if(c.index!==i||c.chunk.byteLength!==Math.min(CHUNK_BYTES,row.size-i*CHUNK_BYTES))throw new SubmissionError('أجزاء الملف ناقصة أو تالفة')
  }
  return Buffer.concat(row.chunks.map(c=>Buffer.from(c.chunk)),row.size)
}
async function audit(tx:Prisma.TransactionClient,actor:SupervisorActor,submissionId:string,action:string,details:unknown){
  await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,entity:'SupervisorBookSubmission',entityId:submissionId,action,details:JSON.stringify(details)}})
}
export async function GET(req:NextRequest){
  try{
    const actor=await requireSupervisor()
    await activeActor(db,actor)
    const receiptId=req.nextUrl.searchParams.get('receipt')
    if(receiptId!==null){
      // Recovery reads only the authenticated uploader's own receipt,
      // independently of the current teaching assignment or list limit.
      if(actor.role!=='SUPERVISOR')return fail('الإيصال خاص بصاحب التسليم',403)
      if(!uploadId.safeParse(receiptId).success)return fail('معرّف الإيصال غير صالح',400)
      const receipt=await db.supervisorBookSubmission.findFirst({
        where:{id:receiptId,supervisorId:actor.id,status:{in:['UPLOADING','SUBMITTED','RECEIVED','RETURNED']}},
        select:{id:true,title:true,status:true},
      })
      if(!receipt)return fail('إيصال التسليم غير موجود',404)
      return NextResponse.json({receipt},{headers})
    }
    const download=req.nextUrl.searchParams.get('download')
    if(download){
      if(actor.role!=='ADMIN')return fail('تنزيل الملف المسلم من صلاحية الإدارة',403)
      const row=await db.supervisorBookSubmission.findFirst({where:{id:download,status:{in:['SUBMITTED','RECEIVED','RETURNED']}},select:{id:true,size:true,mimeType:true,fileName:true}})
      if(!row)return fail('الملف المسلم غير موجود',404)
      const requested=req.nextUrl.searchParams.get('index')
      let bytes:Buffer
      if(requested!==null){
        const index=Number(requested)
        if(!/^[0-9]+$/.test(requested)||!Number.isSafeInteger(index)||index>=Math.ceil(row.size/CHUNK_BYTES))return fail('رقم جزء التنزيل غير صالح',400)
        const chunk=await db.supervisorBookSubmissionChunk.findUnique({where:{submissionId_index:{submissionId:row.id,index}}})
        if(!chunk||chunk.chunk.byteLength!==Math.min(CHUNK_BYTES,row.size-index*CHUNK_BYTES))return fail('جزء من الملف مفقود أو تالف',409)
        bytes=Buffer.from(chunk.chunk)
      }else{
        // Never exceed the platform's buffered response limit. Large books
        // use individually authenticated immutable chunks.
        if(row.size>4*1024*1024)return fail('استخدم التنزيل المجزأ للملف الكبير',409)
        const chunks=await db.supervisorBookSubmissionChunk.findMany({where:{submissionId:row.id},orderBy:{index:'asc'}})
        bytes=assemble({...row,chunks})
      }
      return new NextResponse(new Uint8Array(bytes),{headers:{...headers,'Content-Type':requested===null?row.mimeType:'application/octet-stream','Content-Length':String(bytes.length),'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(row.fileName).replace(/'/g,'%27'),'X-Content-Type-Options':'nosniff'}})
    }
    const [programs,submissions,pendingUploads]=await Promise.all([
      actor.role==='ADMIN'?Promise.resolve([]):db.program.findMany({where:submissionPrograms(actor),select:{id:true,titleAr:true,semestersCount:true},orderBy:{titleAr:'asc'}}),
      db.$transaction(async tx=>{
        // An old unreviewed handoff must not disappear behind newer resolved
        // history. Show the oldest awaiting review first, then recent history.
        // Both reads share a snapshot so a concurrent review cannot duplicate a row.
        const scope=actor.role==='ADMIN'?{}:{supervisorId:actor.id}
        const awaiting=await tx.supervisorBookSubmission.findMany({
          where:{...scope,status:'SUBMITTED'},select:submissionSelect,
          orderBy:[{createdAt:'asc'},{id:'asc'}],take:200,
        })
        if(awaiting.length===200)return awaiting
        const history=await tx.supervisorBookSubmission.findMany({
          where:{...scope,status:{notIn:['UPLOADING','SUBMITTED']}},select:submissionSelect,
          orderBy:[{createdAt:'desc'},{id:'desc'}],take:200-awaiting.length,
        })
        return [...awaiting,...history]
      },{isolationLevel:'RepeatableRead'}),
      // The owner can abandon an incomplete upload even after a page reload
      // or removal of their assignment. Never expose pending bytes to anyone.
      actor.role==='ADMIN'?Promise.resolve([]):db.supervisorBookSubmission.findMany({
        where:{supervisorId:actor.id,status:'UPLOADING'},
        select:{id:true,title:true,fileName:true,size:true},
        orderBy:[{updatedAt:'desc'},{id:'desc'}],take:3,
      }),
    ])
    const [names,staff]=await Promise.all([
      db.program.findMany({where:{id:{in:[...new Set(submissions.map(s=>s.programId))]}},select:{id:true,titleAr:true}}),
      actor.role==='ADMIN'?db.user.findMany({where:{id:{in:[...new Set(submissions.map(s=>s.supervisorId))]}},select:{id:true,name:true}}):Promise.resolve([]),
    ])
    const titles=new Map<string,string>(names.map(p=>[p.id,p.titleAr] as const)),people=new Map<string,string>(staff.map(u=>[u.id,u.name] as const))
    return NextResponse.json({programs,pendingUploads,submissions:submissions.map(s=>({...s,programTitle:titles.get(s.programId)||'برنامج سابق',supervisorName:people.get(s.supervisorId)||null}))},{headers})
  }catch(e){return handle(e)}
}
export async function POST(req:NextRequest){
  try{
    const actor=await requireSupervisor()
    const raw=await req.text()
    if(raw.length>MAX_BASE64+8192)return fail('حجم طلب التسليم كبير',413)
    let value:unknown
    try{value=JSON.parse(raw)}catch{return fail('طلب غير صالح',400)}
    const parsed=input.safeParse(value)
    if(!parsed.success)return fail('بيانات التسليم غير صالحة',400)
    const p=parsed.data
    if(p.action==='review'?actor.role!=='ADMIN':actor.role!=='SUPERVISOR')return fail('الإجراء خارج صلاحياتك',403)
    const result=await db.$transaction(async tx=>{
      // Serialize each uploader's quota and retries. Review also locks the
      // submission row before changing its terminal state.
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${actor.id} FOR UPDATE`
      await activeActor(tx,actor)
      await tx.$queryRaw`SELECT "id" FROM "SupervisorBookSubmission" WHERE "id" = ${p.submissionId} FOR UPDATE`
      const row=await tx.supervisorBookSubmission.findUnique({where:{id:p.submissionId},select:submissionSelect})
      if(p.action==='start'){
        const program=await assertProgram(tx,actor,p.programId)
        if(p.semester&&(p.semester>(program.semestersCount||12)))throw new SubmissionError('الفصل خارج البرنامج',400)
        if(/[\\/\u0000-\u001f\u007f]/u.test(p.fileName)||!/\.(pdf|docx?|txt)$/i.test(p.fileName))throw new SubmissionError('اختر ملف PDF أو Word أو TXT صالحًا',400)
        const data={programId:p.programId,supervisorId:actor.id,title:p.title,author:p.author||null,semester:p.semester??null,note:p.note||null,fileName:p.fileName,mimeType:p.mimeType||'application/octet-stream',size:p.size}
        if(row){
          if(row.supervisorId!==actor.id)throw new SubmissionError('التسليم غير موجود',404)
          if(Object.entries(data).some(([k,v])=>(k!=='mimeType'||row.status==='UPLOADING')&&row[k as keyof typeof row]!==v))throw new SubmissionError('معرّف رفع مستخدم لبيانات مختلفة')
          return {ok:true,submissionId:row.id,status:row.status}
        }
        await tx.supervisorBookSubmission.deleteMany({where:{supervisorId:actor.id,status:'UPLOADING',updatedAt:{lt:new Date(Date.now()-24*3600000)}}})
        if(await tx.supervisorBookSubmission.count({where:{supervisorId:actor.id,status:'UPLOADING'}})>=3)throw new SubmissionError('أكمل أو ألغِ عمليات الرفع المعلقة أولًا',429)
        if(await tx.supervisorBookSubmission.count({where:{supervisorId:actor.id,status:'SUBMITTED'}})>=20)throw new SubmissionError('لديك تسليمات كثيرة تنتظر الإدارة؛ راجعها أولًا',429)
        await tx.supervisorBookSubmission.create({data:{id:p.submissionId,...data}})
        return {ok:true,submissionId:p.submissionId,status:'UPLOADING'}
      }
      if(!row||(actor.role!=='ADMIN'&&row.supervisorId!==actor.id))throw new SubmissionError('التسليم غير موجود',404)
      if(p.action==='review'){
        if(row.status===p.status)return {ok:true,status:row.status}
        if(row.status!=='SUBMITTED')throw new SubmissionError('التسليم ليس بانتظار المراجعة')
        if(p.status==='RETURNED'&&!p.adminNote)throw new SubmissionError('اكتب سبب الإعادة',400)
        await tx.supervisorBookSubmission.update({where:{id:row.id},data:{status:p.status,adminNote:p.adminNote||null,resolvedById:actor.id,resolvedAt:new Date()}})
        await audit(tx,actor,row.id,'BOOK_SUBMISSION_'+p.status,{programId:row.programId,adminNote:p.adminNote})
        const staff=await tx.user.findUnique({where:{id:row.supervisorId},select:{email:true,status:true}})
        if(staff?.status==='ACTIVE'&&!isAactTestEmail(staff.email))await tx.notification.create({data:{userId:row.supervisorId,type:'GENERAL',title:p.status==='RECEIVED'?'استلمت الإدارة الكتاب':'أعيد تسليم الكتاب للمراجعة',body:row.title+(p.adminNote?' — '+p.adminNote:''),link:'supervisor'}})
        return {ok:true,status:p.status}
      }
      if(p.action==='abort'){
        if(row.status!=='UPLOADING')throw new SubmissionError('لا يمكن إلغاء كتاب تم تسليمه')
        await tx.supervisorBookSubmission.delete({where:{id:row.id}})
        return {ok:true}
      }
      await assertProgram(tx,actor,row.programId)
      if(p.action==='complete'&&['SUBMITTED','RECEIVED','RETURNED'].includes(row.status))return {ok:true,status:row.status}
      if(row.status!=='UPLOADING')throw new SubmissionError('تم إغلاق رفع هذا الملف')
      if(p.action==='chunk'){
        const bytes=Buffer.from(p.chunk,'base64')
        if(bytes.toString('base64')!==p.chunk||p.index>=Math.ceil(row.size/CHUNK_BYTES)||bytes.length!==Math.min(CHUNK_BYTES,row.size-p.index*CHUNK_BYTES))throw new SubmissionError('ترقيم الجزء أو حجمه غير صحيح',400)
        const existing=await tx.supervisorBookSubmissionChunk.findUnique({where:{submissionId_index:{submissionId:row.id,index:p.index}}})
        if(existing&&!Buffer.from(existing.chunk).equals(bytes))throw new SubmissionError('هذا الجزء محفوظ بمحتوى مختلف')
        if(!existing)await tx.supervisorBookSubmissionChunk.create({data:{submissionId:row.id,index:p.index,chunk:bytes}})
        await tx.supervisorBookSubmission.update({where:{id:row.id},data:{updatedAt:new Date()}})
        return {ok:true,index:p.index}
      }
      const chunks=await tx.supervisorBookSubmissionChunk.findMany({where:{submissionId:row.id},orderBy:{index:'asc'}})
      const bytes=assemble({...row,chunks})
      const signature=validateAdmissionFileSignature({buffer:bytes,fileName:row.fileName,mimeType:row.mimeType})
      if(!signature.ok)throw new SubmissionError(signature.error,400)
      if(!['pdf','doc','docx','txt'].includes(signature.kind))throw new SubmissionError('صيغة الكتاب غير مدعومة',400)
      // Keep the validated bytes in the dedicated private database table. No
      // public storage URL, Book, generation job, or knowledge item is created.
      await tx.supervisorBookSubmission.update({where:{id:row.id},data:{status:'SUBMITTED',mimeType:signature.mimeType,storageProvider:'db-chunks'}})
      await audit(tx,actor,row.id,'BOOK_SUBMISSION_DELIVERED',{programId:row.programId,title:row.title,size:row.size})
      const admins=await tx.user.findMany({where:{role:'ADMIN',status:'ACTIVE'},select:{id:true,email:true}})
      const targets=admins.filter(a=>!isAactTestEmail(a.email))
      if(targets.length)await tx.notification.createMany({data:targets.map(a=>({userId:a.id,type:'GENERAL',title:'كتاب جديد بانتظار استلام الإدارة',body:row.title+' — '+actor.name,link:'/?view=admin&tab=supervisors'}))})
      return {ok:true,status:'SUBMITTED'}
    },{isolationLevel:'Serializable',timeout:30000})
    return NextResponse.json(result,{headers})
  }catch(e){return handle(e)}
}
