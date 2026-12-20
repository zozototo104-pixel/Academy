import {NextRequest,NextResponse} from 'next/server'
import {getCurrentUser} from '@/lib/auth'
import {readCampusContext} from '@/lib/campus-context'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {orderTodayTasks} from '@/lib/campus-today'
import {isVerifiedStudent} from '@/lib/student-record-ownership'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(data:unknown,status=200)=>NextResponse.json(data,{status,headers})

export async function GET(request:NextRequest) {
  try {
    const actor=await getCurrentUser()
    if(!actor)return result({code:'SIGN_IN_REQUIRED'},401)
    if(actor.status!=='ACTIVE'||!isVerifiedStudent(actor))return result({code:'STUDENT_REQUIRED'},403)
    const limited=await campusRateLimitResponse(request,'context',headers,'today:'+actor.id)
    if(limited)return limited
    const at=new Date()
    const context=await readCampusContext(undefined,false,false,'',false,{userId:actor.id,at})
    if(context.role!=='STUDENT'||!context.todayTasks)return result({code:'TODAY_UNAVAILABLE'},503)
    return result({accountId:actor.id,tasks:orderTodayTasks(context.todayTasks,context.programs),checkedAt:at.toISOString()})
  } catch {
    return result({code:'TODAY_UNAVAILABLE'},503)
  }
}
