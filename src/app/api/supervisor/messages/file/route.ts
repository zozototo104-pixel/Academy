import {createHash} from 'node:crypto'
import type {Prisma} from '@prisma/client'
import {NextRequest, NextResponse} from 'next/server'
import {getCurrentUser} from '@/lib/auth'
import {db} from '@/lib/db'
import {isVerifiedStudent} from '@/lib/student-record-ownership'
import {humanRecipientAvailable} from '@/lib/campus-meeting'
import {OPEN_ENROLLMENT_STATUSES,enrollmentArchiveMode,studyPeriodFields} from '@/lib/enrollment-status'
import {readStoredFile,storeFileBufferAtKey} from '@/lib/storage'
import {validateAdmissionFileSignature} from '@/lib/file-signature'
import {readPdfBytes} from '@/lib/campus-lecture-pdf'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {notify} from '@/lib/notify'

const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}
const result=(error:string,status:number)=>NextResponse.json({error},{status,headers})
const denied=()=>result('تعذّر التحقق من إتاحة الملف لطرفي الإشراف الحالي. حدّث المحادثة.',403)
const limit=3*1024*1024
const key=(id:string)=>'supervision-private/'+id+'.pdf'
const mimeType='application/pdf'

type Actor={id:string;role:string}
async function parties(client:Prisma.TransactionClient,actor:Actor,admissionId:string){
  if(!admissionId||admissionId.length>128)return null
  const app=await client.admissionApplication.findUnique({where:{id:admissionId},select:{
    userId:true,programId:true,supervisorId:true,status:true,supervisionMode:true,
    supervisor:{select:{id:true,role:true,status:true}},
    user:{select:{id:true,role:true,status:true,emailVerifiedAt:true,email:true}},
  }})
  if(!app?.userId||!app.programId||!app.supervisorId||app.user?.status!=='ACTIVE'||!isVerifiedStudent(app.user)||
    !humanRecipientAvailable(app,app.supervisorId))return null
  const student=actor.role==='STUDENT'&&actor.id===app.userId
  if(!student&&!(actor.role==='SUPERVISOR'&&actor.id===app.supervisorId))return null
  const enrollment=await client.enrollment.findUnique({
    where:{userId_programId:{userId:app.userId,programId:app.programId}},
    select:{status:true,certificateNo:true,createdAt:true,academicStartedAt:true,extensionDays:true,renewedUntil:true,program:{select:studyPeriodFields}},
  })
  if(!enrollment||!OPEN_ENROLLMENT_STATUSES.some(s=>s===enrollment.status)||enrollmentArchiveMode(enrollment))return null
  return {studentId:app.userId,supervisorId:app.supervisorId,programId:app.programId,peer:student?app.supervisorId:app.userId}
}

export async function GET(req:NextRequest){
  const actor=await getCurrentUser()
  const id=req.nextUrl.searchParams.get('id')||''
  if(!actor||!/^sf_[a-f0-9]{64}$/.test(id))return denied()
  const message=await db.supervisorChannelMessage.findUnique({where:{id},
    select:{admissionId:true,studentId:true,supervisorId:true,mode:true,scope:true}})
  if(!message?.admissionId||message.scope!=='SUPERVISION'||!['FILE_LOCAL','FILE_S3'].includes(message.mode))return denied()
  const current=await parties(db,actor,message.admissionId)
  if(!current||message.studentId!==current.studentId||message.supervisorId!==current.supervisorId)return denied()
  const stored=await readStoredFile({provider:message.mode==='FILE_S3'?'s3':'local',key:key(id),mimeType,maxBytes:limit})
  if(!stored)return result('تعذّر استعادة المرفق. أعد المحاولة أو راجع المشرف.',404)
  return new NextResponse(new Uint8Array(stored.buffer),{headers:{...headers,'Content-Type':mimeType,
    'Content-Disposition':'attachment; filename="supervision.pdf"','Content-Security-Policy':"default-src 'none'"}})
}

export async function POST(req:NextRequest){
  const actor=await getCurrentUser()
  if(!actor||req.headers.get('sec-fetch-site')!=='same-origin')return denied()
  const admissionId=req.headers.get('x-admission')||''
  const peer=req.headers.get('x-recipient')
  const requestId=req.headers.get('x-request-id')||''
  if(!peer||!/^[-a-f0-9]{36}$/.test(requestId))return denied()
  const limited=await campusRateLimitResponse(req,'office',headers,actor.id)
  if(limited)return limited
  const target=await parties(db,actor,admissionId)
  if(!target||target.peer!==peer)return denied()
  let buffer:Buffer
  try {
    buffer=Buffer.from(await readPdfBytes(new Response(req.body,{headers:req.headers}),limit))
  } catch {return result('اختر ملف PDF حتى ٣ ميغابايت.',400)}
  const file={buffer,fileName:'supervision.pdf',mimeType}
  if(!validateAdmissionFileSignature(file).ok)return result('محتوى الملف لا يطابق صيغة PDF.',400)
  // The channel row is the receipt. Retrying a lost acknowledgement reuses
  // the same private object and message even across two requests in flight.
  const id='sf_'+createHash('sha256').update(JSON.stringify([admissionId,actor.id,target,requestId])).update(buffer).digest('hex')
  const content='ملف PDF في محادثة الإشراف'
  try{
    const status=await db.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id=${admissionId} FOR UPDATE`
      const current=await parties(tx,actor,admissionId)
      if(!current||current.peer!==peer||current.programId!==target.programId)return 'denied'
      if(await tx.supervisorChannelMessage.findUnique({where:{id},select:{id:true}}))return 'saved'
      const stored=await storeFileBufferAtKey({...file,key:key(id)})
      await tx.supervisorChannelMessage.create({data:{id,admissionId,studentId:current.studentId,
        supervisorId:current.supervisorId,senderId:actor.id,senderRole:actor.role,scope:'SUPERVISION',
        audience:'HUMAN',mode:stored.provider==='s3'?'FILE_S3':'FILE_LOCAL',content}})
      return 'created'
    },{timeout:15000})
    if(status==='denied')return denied()
    if(status==='created')await notify(peer,'SUPERVISION','مرفق جديد',content,actor.role==='STUDENT'?'supervisor':'dashboard')
    return NextResponse.json({ok:true,id},{headers})
  }catch{return result('لم يتأكد حفظ المرفق. أعد المحاولة بنفس الملف.',503)}
}
