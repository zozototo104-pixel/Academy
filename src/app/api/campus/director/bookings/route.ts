import {Prisma} from '@prisma/client'
import {NextRequest,NextResponse} from 'next/server'
import {getCurrentUser} from '@/lib/auth'
import {db} from '@/lib/db'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {directorPreviewEnabled} from '@/lib/campus-director-eligibility'
import {directorOfferedSlots,directorBookingProposal,directorInterviewStage,type DirectorSlot} from '@/lib/campus-director-booking'
import {directorMayOwnCase,readDirectorCases} from '@/lib/campus-director-read'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(data:unknown,status=200)=>NextResponse.json(data,{headers,status})
const clock=(row:{startsAt:Date;endsAt:Date}):DirectorSlot=>({startsAt:row.startsAt.toISOString(),endsAt:row.endsAt.toISOString()})
const details={id:true,caseId:true,caseType:true,caseDecidedAt:true,startsAt:true,endsAt:true,state:true} as const
const live=['BOOKED','IN_SESSION']

function enabled() {
  return directorPreviewEnabled({VERCEL_ENV:process.env.VERCEL_ENV,AACT_CAMPUS_DIRECTOR_QA:process.env.AACT_CAMPUS_DIRECTOR_QA})
}
function slots(now:Date) {return directorOfferedSlots(process.env.AACT_CAMPUS_DIRECTOR_QA_SLOTS,now)}

export async function GET(request:NextRequest) {
  if(!enabled())return result({code:'DIRECTOR_DISABLED'},404)
  try {
    const actor=await getCurrentUser()
    if(!actor)return result({code:'SIGN_IN_REQUIRED'},401)
    if(!directorMayOwnCase(actor))return result({code:'DIRECTOR_SCOPE_UNAVAILABLE'},403)
    const limited=await campusRateLimitResponse(request,'office',headers,'director-booking:'+actor.id)
    if(limited)return limited
    const now=new Date()
    const [cases,own]=await Promise.all([
      readDirectorCases(actor),
      db.campusDirectorBooking.findFirst({where:{activeOwnerId:actor.id,endsAt:{gt:now}},select:details}),
    ])
    const offered=cases.length&&!own?slots(now):[]
    const busy=offered.length?await db.campusDirectorBooking.findMany({
      where:{state:{in:live},endsAt:{gt:new Date(offered[0].startsAt)},startsAt:{lt:new Date(offered[offered.length-1].endsAt)}},
      select:{startsAt:true,endsAt:true},
    }):[]
    const caseChanged=own&&!cases.some(item=>item.caseId===own.caseId&&item.type===own.caseType&&item.decidedAt===own.caseDecidedAt.toISOString())
    // Two eligible decisions may have the same semester and timestamp.
    // Only resolve titles for cases already verified for this account.
    const programIds=[...new Set(cases.flatMap(item=>item.programId?[item.programId]:[]))]
    const programs=programIds.length?await db.program.findMany({
      where:{id:{in:programIds}},select:{id:true,titleAr:true},
    }):[]
    const titles=new Map(programs.map(program=>[program.id,program.titleAr]))
    const labelled=cases.map(item=>item.programId?{...item,programTitle:titles.get(item.programId)}:item)
    return result({cases:labelled,booking:own?{...own,caseChanged:Boolean(caseChanged),stage:caseChanged?'closed':directorInterviewStage(clock(own),now)}:null,
      slots:offered.filter(slot=>!busy.some(b=>b.startsAt.getTime()<Date.parse(slot.endsAt)&&b.endsAt.getTime()>Date.parse(slot.startsAt)))})
  }catch{return result({code:'DIRECTOR_CHECK_UNAVAILABLE'},503)}
}

export async function POST(request:NextRequest) {
  if(!enabled())return result({code:'DIRECTOR_DISABLED'},404)
  try {
    const actor=await getCurrentUser()
    if(!actor)return result({code:'SIGN_IN_REQUIRED'},401)
    if(!directorMayOwnCase(actor))return result({code:'DIRECTOR_SCOPE_UNAVAILABLE'},403)
    const limited=await campusRateLimitResponse(request,'office',headers,'director-booking:'+actor.id)
    if(limited)return limited
    if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')??''))
      return result({code:'DIRECTOR_JSON_REQUIRED'},415)
    const body:unknown=await request.json().catch(()=>null)
    if(!body||typeof body!=='object')return result({code:'DIRECTOR_INVALID_REQUEST'},400)
    const row=body as Record<string,unknown>
    const action=row.action
    if(action!=='book'&&action!=='enter'&&action!=='cancel'&&action!=='end')return result({code:'DIRECTOR_INVALID_REQUEST'},400)
    if(action!=='book'&&(typeof row.bookingId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(row.bookingId)))
      return result({code:'DIRECTOR_INVALID_REQUEST'},400)
    const outcome=await db.$transaction(async tx=>{
      const now=new Date()
      if(action==='book'){
        const cases=await readDirectorCases(actor,tx)
        const own=await tx.campusDirectorBooking.findUnique({where:{activeOwnerId:actor.id},select:{...details,summary:true}})
        if(own && own.endsAt>now){
          // A lost response may be retried even after the existing slot stops being offered.
          const retry=directorBookingProposal(row,cases,[clock(own)])
          // Never acknowledge another tab's different draft as an exact replay.
          const {summary,...booking}=own
          if(retry&&summary===retry.summary&&own.caseId===retry.caseId&&own.caseType===retry.caseType&&own.caseDecidedAt.toISOString()===retry.decidedAt)
            return {status:200,code:'DIRECTOR_BOOKED',booking}
          return {status:409,code:'DIRECTOR_ALREADY_BOOKED'}
        }
        const offered=slots(now)
        const proposal=directorBookingProposal(row,cases,offered)
        if(!proposal)return {status:409,code:'DIRECTOR_CASE_OR_SLOT_CHANGED'}
        const start=new Date(proposal.startsAt)
        const selected=offered.find(slot=>slot.startsAt===proposal.startsAt)
        if(!selected)return {status:409,code:'DIRECTOR_CASE_OR_SLOT_CHANGED'}
        const end=new Date(selected.endsAt)
        if(own)await tx.campusDirectorBooking.update({
          where:{id:own.id},
          data:{state:'ENDED',activeOwnerId:null,activeStartsAt:null,closedAt:now},
        })
        // Serializable isolation guards both overlap and exact-slot conflicts, including a reconfigured calendar.
        const conflict=await tx.campusDirectorBooking.findFirst({
          where:{state:{in:live},startsAt:{lt:end},endsAt:{gt:start}},
          select:{id:true},
        })
        if(conflict)return {status:409,code:'DIRECTOR_SLOT_TAKEN'}
        const booking=await tx.campusDirectorBooking.create({data:{
          ownerId:actor.id,activeOwnerId:actor.id,activeStartsAt:start,caseId:proposal.caseId,caseType:proposal.caseType,
          caseDecidedAt:new Date(proposal.decidedAt),summary:proposal.summary,startsAt:start,endsAt:end,
        },select:details})
        return {status:201,code:'DIRECTOR_BOOKED',booking}
      }
      const booking=await tx.campusDirectorBooking.findFirst({
        where:{id:String(row.bookingId),ownerId:actor.id},select:details,
      })
      if(!booking)return {status:404,code:'DIRECTOR_BOOKING_NOT_FOUND'}
      if(action==='enter'){
        const stage=directorInterviewStage(clock(booking),now)
        if(!live.includes(booking.state)||stage==='closed')return {status:409,code:'DIRECTOR_BOOKING_CLOSED'}
        if(stage==='waiting')return {status:200,code:'DIRECTOR_WAITING',booking}
        const cases=await readDirectorCases(actor,tx)
        if(!cases.some(item=>item.caseId===booking.caseId&&item.type===booking.caseType&&item.decidedAt===booking.caseDecidedAt.toISOString()))
          return {status:409,code:'DIRECTOR_CASE_CHANGED'}
        const entered=booking.state==='IN_SESSION'?booking:await tx.campusDirectorBooking.update({
          where:{id:booking.id},data:{state:'IN_SESSION',enteredAt:now},select:details,
        })
        return {status:200,code:'DIRECTOR_IN_SESSION',booking:entered}
      }
      const state=action==='cancel'?'CANCELLED':'ENDED'
      if(booking.state===state)return {status:200,code:'DIRECTOR_BOOKING_CLOSED',booking}
      if((action==='cancel'&&booking.state!=='BOOKED')||(action==='end'&&booking.state!=='IN_SESSION'))
        return {status:409,code:'DIRECTOR_STATE_CHANGED'}
      const closed=await tx.campusDirectorBooking.update({
        where:{id:booking.id},data:{state,activeOwnerId:null,activeStartsAt:null,closedAt:now},select:details,
      })
      return {status:200,code:'DIRECTOR_BOOKING_CLOSED',booking:closed}
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable})
    return result(outcome,outcome.status)
  } catch(error) {
    if(error instanceof Prisma.PrismaClientKnownRequestError&&['P2034','P2002'].includes(error.code))
      return result({code:'DIRECTOR_SLOT_CHANGED_RETRY'},409)
    return result({code:'DIRECTOR_CHECK_UNAVAILABLE'},503)
  }
}
