import {NextRequest,NextResponse} from 'next/server'
import {getCurrentUser} from '@/lib/auth'
import {readCampusContext} from '@/lib/campus-context'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {readStudentTodayMeetings} from '@/lib/campus-today-meetings'
import {readStaffToday} from '@/lib/campus-today-staff'
import {orderTodayTasks} from '@/lib/campus-today'
import {isVerifiedStudent} from '@/lib/student-record-ownership'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(data:unknown,status=200)=>NextResponse.json(data,{status,headers})

export async function GET(request:NextRequest) {
  try {
    const actor=await getCurrentUser()
    if(!actor)return result({code:'SIGN_IN_REQUIRED'},401)
    const staffRole=actor.role==='ADMIN'||actor.role==='SUPERVISOR' ? actor.role : null
    if(actor.status!=='ACTIVE'||(!staffRole&&!isVerifiedStudent(actor)))return result({code:'CAMPUS_TODAY_SCOPE_REQUIRED'},403)
    const limited=await campusRateLimitResponse(request,'context',headers,'today:'+actor.id)
    if(limited)return limited
    const at=new Date()
    if(staffRole)return result({accountId:actor.id,tasks:await readStaffToday({id:actor.id,role:staffRole},at),checkedAt:at.toISOString()})
    const [context,meetings]=await Promise.all([
      readCampusContext(undefined,false,false,'',false,{userId:actor.id,at}),
      readStudentTodayMeetings(actor,at),
    ])
    if(context.role!=='STUDENT'||!context.todayTasks)return result({code:'TODAY_UNAVAILABLE'},503)
    return result({accountId:actor.id,tasks:orderTodayTasks([...context.todayTasks,...meetings],context.programs),checkedAt:at.toISOString()})
  } catch {
    return result({code:'TODAY_UNAVAILABLE'},503)
  }
}
