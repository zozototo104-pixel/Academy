import {NextRequest,NextResponse} from 'next/server'
import {accountMeetings} from '@/lib/account-meetings'
import {getCurrentUser} from '@/lib/auth'
import {readCampusContext} from '@/lib/campus-context'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {readStudentTodayMeetings} from '@/lib/campus-today-meetings'
import {readStaffToday} from '@/lib/campus-today-staff'
import {orderTodayTasks} from '@/lib/campus-today'
import {isVerifiedStudent,studentAdmissionOwnershipWhere} from '@/lib/student-record-ownership'
import {campusBoundActorMatches,type CampusBoundScope} from '@/lib/campus-read-binding'
import {db} from '@/lib/db'
import {campusTodayLimit,type CampusTodayInternalReadAllowance} from '@/lib/campus-today-read-allowance'
export {createCampusTodayInternalReadAllowance} from '@/lib/campus-today-read-allowance'

const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(data:unknown,status=200)=>NextResponse.json(data,{status,headers})

/** The badge and dialogue call one official service; the latter may supply
 * an internal server-bound scope which can only narrow current ownership. */
export async function campusTodayResponse(request:NextRequest,bound?:CampusBoundScope,
  internalAllowance?:CampusTodayInternalReadAllowance) {
  try {
    const actor=await getCurrentUser()
    if(!actor)return result({code:'SIGN_IN_REQUIRED'},401)
    if(bound&&(bound.kind==='public'||!campusBoundActorMatches(bound,actor)))
      return result({code:'CAMPUS_TODAY_SCOPE_REQUIRED'},403)
    const programId=bound?.kind==='programme'?bound.programId:undefined
    const staffRole=actor.role==='ADMIN'||actor.role==='SUPERVISOR' ? actor.role : null
    if(actor.status!=='ACTIVE'||(!staffRole&&!isVerifiedStudent(actor)))return result({code:'CAMPUS_TODAY_SCOPE_REQUIRED'},403)
    const limited=await campusTodayLimit(request,actor.id,bound,internalAllowance,()=>campusRateLimitResponse(request,'context',headers,'today:'+actor.id))
    if(limited)return limited
    let initialRecordState:string|undefined
    async function stillBound(){
      // The public badge endpoint is just as private as the bound dialogue
      // reader. Recheck the session even when no internal scope was supplied.
      const fresh=await getCurrentUser()
      if(!fresh||fresh.id!==actor!.id||fresh.status!=='ACTIVE'||fresh.role!==actor!.role||
          fresh.email.trim().toLowerCase()!==actor!.email.trim().toLowerCase()||
          (!staffRole&&!isVerifiedStudent(fresh))||
          (bound&&!campusBoundActorMatches(bound,fresh)))return false
      if(staffRole)return !bound||bound.kind==='account'
      const where=programId?{programId}:{}
      const [enrollments,admissions]=await Promise.all([
        db.enrollment.findMany({where:{userId:actor!.id,...where},select:{id:true,programId:true,status:true,studyMode:true,
          renewedUntil:true,extensionDays:true,program:{select:{active:true,academicApproved:true}}}}),
        db.admissionApplication.findMany({where:{...studentAdmissionOwnershipWhere(actor!),...where},select:{id:true,programId:true,status:true,
          supervisionMode:true,supervisorId:true,supervisor:{select:{status:true,role:true}}}}),
      ])
      const same=(rows:{id:string}[],captured:readonly string[])=>rows.length===captured.length&&rows.every(row=>captured.includes(row.id))
      if(bound&&(!same(enrollments,bound.enrollmentIds)||!same(admissions,bound.admissionIds)))return false
      const sorted=<T extends {id:string}>(rows:T[])=>[...rows].sort((a,b)=>a.id.localeCompare(b.id))
      const state=JSON.stringify([sorted(enrollments),sorted(admissions)])
      if(initialRecordState===undefined)initialRecordState=state
      return initialRecordState===state
    }
    if(!await stillBound())return result({code:'TODAY_SCOPE_CHANGED'},503)
    const at=new Date()
    const invitationHorizon=new Date(+at+30*60_000)
    if(staffRole){
      const tasks=await readStaffToday({id:actor.id,role:staffRole},at)
      if(!await stillBound())return result({code:'TODAY_SCOPE_CHANGED'},503)
      return result({accountId:actor.id,tasks,checkedAt:at.toISOString()})
    }
    const [context,meetings,invitations]=await Promise.all([
      readCampusContext(programId,false,false,'',false,{userId:actor.id,at}),
      readStudentTodayMeetings(actor,at,programId),
      programId?[]:accountMeetings(actor.id,at,invitationHorizon),
    ])
    if(!await stillBound())return result({code:'TODAY_SCOPE_CHANGED'},503)
    if(context.role!=='STUDENT'||!context.todayTasks)return result({code:'TODAY_UNAVAILABLE'},503)
    const personal=invitations.flatMap(({inviteId,meeting})=>
      ['LIVE','SCHEDULED'].includes(meeting.effectiveStatus) && +meeting.endsAt>+at && +meeting.startsAt<=+invitationHorizon
        ? [{kind:'meeting',scope:'general',title:meeting.title,programName:'دعوة شخصية',resourceId:inviteId,
            dueAt:meeting.startsAt.toISOString(),endsAt:meeting.endsAt.toISOString()}] : [])
    return result({accountId:actor.id,tasks:[...orderTodayTasks([...context.todayTasks,...meetings].filter(task=>!programId||task.programId===programId),context.programs),...personal],checkedAt:at.toISOString()})
  } catch {
    return result({code:'TODAY_UNAVAILABLE'},503)
  }
}
