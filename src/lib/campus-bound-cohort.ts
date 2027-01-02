import {db} from './db'
import {getCurrentUser} from './auth'
import {campusStudentScopeAllows} from './campus-record-scope'
import {studentAdmissionOwnershipWhere} from './student-record-ownership'
import {campusOwnWaitingReservation} from './campus-account-program-state'
import {confirmedWaitingStart} from './campus-cohort-reservation'
import {isPrePlanHumanWaitingStatus} from './learning-waiting-registration'
import {OPEN_ENROLLMENT_STATUSES} from './enrollment-status'
import type {CampusBoundScope} from './campus-read-binding'
export type CohortLaunchRead={status:'approved';startsAt:string}|{status:'none'|'ambiguous'|'not_accessible'|'unavailable'}
/** Current owner-bound reservation (never catalogue, capacity or another
 * cohort). Reuse the exact approved-date policy of the waiting-room card. */
export async function readBoundCohortLaunch(scope:CampusBoundScope):Promise<CohortLaunchRead>{
  try{
    const actor=await getCurrentUser(),programId=scope.programId
    if(!actor||scope.role!=='STUDENT'||scope.kind!=='programme'||!programId||!campusStudentScopeAllows(scope,actor,programId))return {status:'not_accessible'}
    const enrollment=await db.enrollment.findFirst({where:{userId:actor.id,programId,status:{in:[...OPEN_ENROLLMENT_STATUSES,'EXPIRED','PENDING_PAYMENT']}},select:{id:true}})
    if(enrollment)return {status:'none'}
        const owned=await db.admissionApplication.findMany({where:{...studentAdmissionOwnershipWhere(actor),programId},
      select:{id:true,programId:true,status:true,studyModeChoice:true,
        learningWaitingRegistration:{select:{userId:true,programId:true,activatedAt:true,releasedAt:true,
          plan:{select:{revision:true,status:true,teachingMode:true,program:{select:{active:true}},supervisor:{select:{role:true,status:true}}}},
          cohort:{select:{programId:true,planRevision:true,status:true,scheduledStartAt:true,activatedAt:true}},
        }},
      }})
    if(JSON.stringify(owned.map(app=>app.id).sort())!==JSON.stringify([...scope.admissionIds].sort()))return {status:'unavailable'}
    const candidates=owned.flatMap(app=>{
      const w=app.learningWaitingRegistration
      const reserved=campusOwnWaitingReservation(app,actor.id)
      const waiting=app.studyModeChoice!=='AI_SELF_STUDY'&&(reserved||app.studyModeChoice==='HUMAN_LECTURER'&&isPrePlanHumanWaitingStatus(app.status))
      return waiting?[{date:reserved&&app.studyModeChoice!=='AI_SELF_STUDY'?confirmedWaitingStart(w,programId):null}]:[]
    })
    const fresh=await getCurrentUser()
    if(!fresh||!campusStudentScopeAllows(scope,fresh,programId))return {status:'not_accessible'}
    if(candidates.length>1)return {status:'ambiguous'}
    const date=candidates[0]?.date
    return date&&Number.isFinite(date.getTime())?{status:'approved',startsAt:date.toISOString()}:{status:'none'}
  }catch{return {status:'unavailable'}}
}

import type {CampusTypedFact} from './campus-agent'
export function boundCohortLaunchToFacts(read:CohortLaunchRead):CampusTypedFact[]{
 const fact=(value:string,outcome:CampusTypedFact['outcome']):CampusTypedFact=>({type:'admission_cohort_launch',source:'official-cohort-reservation',tool:{name:'admissions.cohort_launch'},value,outcome})
 if(read.status==='not_accessible')return [fact('موعد الدفعة الشخصية غير متاح من جلستك الحالية.','denied')]
 if(read.status==='unavailable')return [fact('تعذّر التحقق من موعد إطلاق دفعتك من السجل الرسمي.','unavailable')]
 if(read.status==='ambiguous')return [fact('يظهر أكثر من طلب انتظار لهذا البرنامج؛ حدّد الطلب من السجل.','clarify')]
 if(read.status==='none')return [fact('لا يظهر موعد إطلاق معتمد في طلبك الحالي.','empty')]
 if(read.status!=='approved')return [fact('تعذّر التحقق من الموعد.','unavailable')]
 const date=new Date(read.startsAt)
 return Number.isFinite(date.getTime())?[fact('موعد إطلاق دفعتك المعتمد في حجزك الحالي: '+new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Gaza'}).format(date)+' بتوقيت غزة.','answer')]:[fact('تعذّر التحقق من الموعد.','unavailable')]
}
