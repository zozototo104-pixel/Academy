import { db } from '@/lib/db'
import {extractExplicitAdmissionReferences} from './campus-explicit-references'
import { supervisorAppealScope } from '@/lib/supervisor-appeal-scope'
import { campusBoundActorMatches, campusSupervisorRosterDigest, type CampusBoundScope } from './campus-read-binding'
import { exactSupervisorTarget, normalizeSupervisorTargetText, supervisorServiceHref, type SupervisorServiceTarget, type CampusSupervisorNavigationField } from './supervisor-service-target'

async function roster(actor: {id:string;role:string}) {
  const scope = await supervisorAppealScope(actor)
  return scope && 'OR' in scope && Array.isArray(scope.OR) ? scope.OR : []
}
/** For an explicit code, never retrieve names/references of unrelated
 * assigned students. The database checks whether another current authorized
 * row's complete name/reference occurs in the question and returns a boolean
 * only. It uses the same accent/word-boundary normalization as the resolver;
 * any lookup failure is unavailable (not absence of conflict). */
async function conflictingExplicitTarget(question:string,allowed:readonly {userId:string;programId:string}[],actorId:string,targetId:string,targetName:string){
  const text=' '+normalizeSupervisorTargetText(question)+' '
  const result=await db.$queryRaw<{conflict:boolean}[]>`
    WITH allowed AS (
      SELECT DISTINCT "userId", "programId"
      FROM jsonb_to_recordset(${JSON.stringify(allowed)}::jsonb) AS p("userId" text,"programId" text)
    ), latest AS (
      SELECT DISTINCT ON(a."userId",a."programId") a."id",a."supervisorId",a."fullName",a."reference"
      FROM "AdmissionApplication" a JOIN allowed p ON a."userId"=p."userId" AND a."programId"=p."programId"
      ORDER BY a."userId",a."programId",a."supervisorAt" DESC NULLS LAST,a."createdAt" DESC,a."id" DESC
    ), normalized AS (
      SELECT
      trim(regexp_replace(lower(regexp_replace(translate(normalize("fullName",NFKC),'أإآٱةى','ااااهي'),'[ً-ْـٰ]','','g')),'[^[:alnum:]ء-ي٠-٩۰-۹]+',' ','g')) AS name,
      trim(regexp_replace(lower(regexp_replace(translate(normalize("reference",NFKC),'أإآٱةى','ااااهي'),'[ً-ْـٰ]','','g')),'[^[:alnum:]ء-ي٠-٩۰-۹]+',' ','g')) AS ref
      FROM latest WHERE "id"<>${targetId} AND "supervisorId"=${actorId}
    ) SELECT EXISTS(
      SELECT 1 FROM normalized WHERE (name<>${normalizeSupervisorTargetText(targetName)} AND strpos(name,' ')>0 AND (strpos(${text},' '||name||' ')>0 OR strpos(${text},' و'||name||' ')>0))
      OR (length(ref)>=3 AND (strpos(${text},' '||ref||' ')>0 OR strpos(${text},' و'||ref||' ')>0))
    ) AS conflict`
  if(result.length!==1||typeof result[0].conflict!=='boolean')throw Error('UNVERIFIED_TARGET_CONFLICT')
  return result[0].conflict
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
    const references=extractExplicitAdmissionReferences(question)
    if(references.length>1)return {status:'clarify' as const}
    const rows = await db.admissionApplication.findMany({
      where:{OR:allowed,...(references.length===1?{reference:{equals:references[0],mode:'insensitive' as const}}:{})},
      ...(references.length===1?{take:2}:{}),orderBy:[{supervisorAt:{sort:'desc',nulls:'last'}},{createdAt:'desc'},{id:'desc'}],
      select:{id:true,userId:true,programId:true,supervisorId:true,fullName:true,reference:true,program:true,programRef:{select:{titleAr:true}}},
    })
    if(references.length===1&&rows.length!==1)return {status:'clarify' as const}
    const seen = new Set<string>()
    const candidates = rows.flatMap(row=>{
      if (!row.userId || !row.programId) return []
      const key=JSON.stringify([row.userId,row.programId]); if(seen.has(key))return [];seen.add(key)
      return row.supervisorId===actor.id?[{admissionId:row.id,studentId:row.userId,programId:row.programId,fullName:row.fullName,reference:row.reference,programTitle:row.programRef?.titleAr||row.program}]:[]
    })
    const target=exactSupervisorTarget(question,candidates,scope.programId)
    if(!target)return {status:'clarify' as const}
    if(references.length===1&&await conflictingExplicitTarget(question,allowed,actor.id,target.admissionId,target.fullName))return {status:'clarify' as const}
    const fresh=await getSessionUserForStatus({propagateLookupFailure:true})
    if(!fresh||!campusBoundActorMatches(scope,fresh))return {status:'denied' as const}
    if(campusSupervisorRosterDigest(await roster(fresh))!==digest||!await verifySupervisorServiceTarget(fresh,target))return {status:'unavailable' as const}
    const section=field==='openStudentAppeals'?'review':'students'
    return {status:'ok' as const, href:supervisorServiceHref(target,section), label:section==='review'?'فتح مراجعة والتماس الطالب المحدد':'فتح بطاقة الطالب المحدد', fact:`الطالب المعيّن لك: «${target.fullName}»؛ البرنامج «${target.programTitle}». الزر يفتح الخدمة الرسمية لهذا الطالب والبرنامج فقط؛ لم يُنفذ قرار أو تعديل.`}
  } catch { return {status:'unavailable' as const} }
}
