import { db } from '@/lib/db'
import { supervisorAppealScope } from '@/lib/supervisor-appeal-scope'
import { campusBoundActorMatches, campusSupervisorRosterDigest, type CampusBoundScope } from './campus-read-binding'
import { exactSupervisorTarget, supervisorServiceHref, type SupervisorServiceTarget, type CampusSupervisorNavigationField } from './supervisor-service-target'

async function roster(actor: {id:string;role:string}) {
  const scope = await supervisorAppealScope(actor)
  return scope && 'OR' in scope && Array.isArray(scope.OR) ? scope.OR : []
}
/** Current latest assignment, not an old admission with the same supervisor. */
export async function verifySupervisorServiceTarget(actor: {id:string;role:string}, target: SupervisorServiceTarget) {
  if (actor.role !== 'SUPERVISOR') return false
  const latest = await db.admissionApplication.findFirst({
    where:{userId:target.studentId,programId:target.programId},
    orderBy:[{supervisorAt:{sort:'desc',nulls:'last'}},{createdAt:'desc'},{id:'desc'}],
    select:{id:true,supervisorId:true},
  })
  return latest?.id === target.admissionId && latest.supervisorId === actor.id
}
export async function readBoundSupervisorServiceTarget(scope: CampusBoundScope, question: string, field: CampusSupervisorNavigationField) {
  try {
    const {getSessionUserForStatus}=await import('@/lib/auth')
    const actor = await getSessionUserForStatus({propagateLookupFailure:true})
    if (!actor || scope.kind==='public' || scope.role!=='SUPERVISOR' || !campusBoundActorMatches(scope,actor)) return {status:'denied' as const}
    const pairs = await roster(actor)
    const digest = campusSupervisorRosterDigest(pairs)
    if (!scope.supervisorRosterDigest || digest !== scope.supervisorRosterDigest) return {status:'unavailable' as const}
    const allowed = scope.kind==='programme' ? pairs.filter(p=>p.programId===scope.programId) : pairs
    if (!allowed.length) return {status:'clarify' as const}
    const rows = await db.admissionApplication.findMany({
      where:{OR:allowed}, orderBy:[{supervisorAt:{sort:'desc',nulls:'last'}},{createdAt:'desc'},{id:'desc'}],
      select:{id:true,userId:true,programId:true,supervisorId:true,fullName:true,reference:true,program:true,programRef:{select:{titleAr:true}}},
    })
    const seen = new Set<string>()
    const candidates = rows.flatMap(row=>{
      if (!row.userId || !row.programId) return []
      const key=JSON.stringify([row.userId,row.programId]); if(seen.has(key))return [];seen.add(key)
      return row.supervisorId===actor.id?[{admissionId:row.id,studentId:row.userId,programId:row.programId,fullName:row.fullName,reference:row.reference,programTitle:row.programRef?.titleAr||row.program}]:[]
    })
    const target=exactSupervisorTarget(question,candidates,scope.programId)
    if(!target)return {status:'clarify' as const}
    const fresh=await getSessionUserForStatus({propagateLookupFailure:true})
    if(!fresh||!campusBoundActorMatches(scope,fresh))return {status:'denied' as const}
    if(campusSupervisorRosterDigest(await roster(fresh))!==digest||!await verifySupervisorServiceTarget(fresh,target))return {status:'unavailable' as const}
    const section=field==='openStudentAppeals'?'review':'students'
    return {status:'ok' as const, href:supervisorServiceHref(target,section), label:section==='review'?'فتح مراجعة والتماس الطالب المحدد':'فتح بطاقة الطالب المحدد', fact:`الطالب المعيّن لك: «${target.fullName}»؛ البرنامج «${target.programTitle}». الزر يفتح الخدمة الرسمية لهذا الطالب والبرنامج فقط؛ لم يُنفذ قرار أو تعديل.`}
  } catch { return {status:'unavailable' as const} }
}
