import {Prisma} from '@prisma/client'
import {NextRequest,NextResponse} from 'next/server'
import {getCurrentUser} from '@/lib/auth'
import {db} from '@/lib/db'
import {isVerifiedStudent} from '@/lib/student-record-ownership'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {directorRecommendationConfig,directorRecommendationId} from '@/lib/campus-director-recommendations'
import {readDirectorCases} from '@/lib/campus-director-read'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const send=(data:unknown,status=200)=>NextResponse.json(data,{headers,status})
type Tx=Prisma.TransactionClient
type Actor=NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>
const projection={id:true,senderRole:true,body:true,createdAt:true} as const

async function interview(tx:Tx,actor:Actor,author:string,id:string,now:Date):Promise<{bookingId:string;senderRole:'REVIEWER'|'STUDENT'}|'CLOSED'|'CHANGED'|null>{
  const reviewer=actor.role==='ADMIN'&&actor.id===author
  if (actor.status!=='ACTIVE'||(!reviewer&&!isVerifiedStudent(actor)))return null
  const booking=await tx.campusDirectorBooking.findFirst({
    where:{id,...(reviewer?{}:{ownerId:actor.id})},select:{
      id:true,ownerId:true,caseId:true,caseType:true,caseDecidedAt:true,
      state:true,startsAt:true,endsAt:true,enteredAt:true,
    },
  })
  if(!booking)return null
  if(booking.state!=='IN_SESSION'||!booking.enteredAt||booking.startsAt>now||booking.endsAt<=now)return 'CLOSED'
  const student=reviewer?await tx.user.findFirst({where:{id:booking.ownerId,status:'ACTIVE'},
    select:{id:true,email:true,role:true,emailVerifiedAt:true,status:true}}):actor
  if(!student||!isVerifiedStudent(student))return null
  const fresh=await readDirectorCases(student,tx)
  if(!fresh.some(row=>row.caseId===booking.caseId&&row.type===booking.caseType&&row.decidedAt===booking.caseDecidedAt.toISOString()))
    return 'CHANGED'
  return {bookingId:booking.id,senderRole:reviewer?'REVIEWER':'STUDENT'}
}

async function handle(req:NextRequest,write:boolean){
  const config=directorRecommendationConfig(process.env)
  if(!config)return send({code:'DIRECTOR_DISABLED'},404)
  try{
    const actor=await getCurrentUser()
    if(!actor)return send({code:'SIGN_IN_REQUIRED'},401)
    const id=req.nextUrl.searchParams.get('booking')
    if(!id||!directorRecommendationId.test(id))return send({code:'DIRECTOR_INVALID_REQUEST'},400)
    const limited=await campusRateLimitResponse(req,'office',headers,'director-interview:'+actor.id)
    if(limited)return limited
    let body='',messageKey=''
    if(write){
      if(!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')??''))return send({code:'DIRECTOR_JSON_REQUIRED'},415)
      const value=await req.json().catch(()=>null)
      body=typeof value?.body==='string'?value.body.trim():''
      messageKey=typeof value?.messageKey==='string'?value.messageKey:''
      if(!body||body.length>900||!/^[a-zA-Z0-9_-]{12,80}$/.test(messageKey))return send({code:'DIRECTOR_INVALID_MESSAGE'},400)
    }
    const outcome=await db.$transaction(async tx=>{
      const visit=await interview(tx,actor,config.author,id,new Date())
      if(!visit)return {status:404,code:'DIRECTOR_BOOKING_NOT_FOUND'}
      if(visit==='CLOSED'||visit==='CHANGED')return {status:409,code:visit==='CLOSED'?'DIRECTOR_BOOKING_CLOSED':'DIRECTOR_CASE_CHANGED'}
      if(write){
        const identity={bookingId:visit.bookingId,senderRole:visit.senderRole,messageKey}
        const old=await tx.campusDirectorInterviewMessage.findUnique({
          where:{bookingId_senderRole_messageKey:identity},select:projection,
        })
        if(old&&old.body!==body)return {status:409,code:'DIRECTOR_MESSAGE_KEY_CONFLICT'}
        if(!old){
          if(await tx.campusDirectorInterviewMessage.count({where:{bookingId:visit.bookingId}})>=80)
            return {status:409,code:'DIRECTOR_TEXT_LIMIT'}
          await tx.campusDirectorInterviewMessage.create({data:{...identity,body},select:{id:true}})
        }
      }
      const messages=await tx.campusDirectorInterviewMessage.findMany({
        where:{bookingId:visit.bookingId},select:projection,orderBy:[{createdAt:'asc'},{id:'asc'}],take:80,
      })
      return {status:200,code:'DIRECTOR_TEXT_READY',messages,viewer:visit.senderRole}
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable})
    return send(outcome,outcome.status)
  }catch(error){
    if(error instanceof Prisma.PrismaClientKnownRequestError&&['P2002','P2034'].includes(error.code))
      return send({code:'DIRECTOR_TEXT_RETRY'},409)
    return send({code:'DIRECTOR_CHECK_UNAVAILABLE'},503)
  }
}
export async function GET(req:NextRequest){return handle(req,false)}
export async function POST(req:NextRequest){return handle(req,true)}
