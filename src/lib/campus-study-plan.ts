import type {CampusBoundScope,CampusReadBinding} from './campus-read-binding'
import {campusStudentScopeAllows} from './campus-record-scope'
import {canModifyEnrollmentStudy,studyPeriodFields} from './enrollment-status'
import type { CampusContext } from './campus-context'

export type Reading = { title:string; href?:string; reason?:string }

export function studyPlan(context:CampusContext, programId:string) {
  const program = context.programs.find(p=>p.id===programId)
  if (context.role!=='STUDENT' || program?.state!=='active' || !program.study) return null
  const own = context.cards.filter(c=>c.programId===programId)
  const progress = own.find(c=>c.label==='تقدّمي في الوحدات')
  const assignment = own.find(c=>c.label==='واجبات البرنامج')
  const exams = own.filter(c=>c.label==='امتحانات البرنامج')
  return {
    title:program.title, progress:progress?.detail, reading:progress?.reading,
    unitsHref:progress?.href, assignmentsHref:assignment?.href, examsHref:exams.length?exams[0].href:undefined,
    assignments:assignment?.work ?? (assignment ? [assignment.detail] : null),
    exams:exams.filter(c=>!c.passed).map(c=>c.title+' · '+c.detail),
    passed:exams.filter(c=>c.passed).length,
  }
}
export type StudyPlan = NonNullable<ReturnType<typeof studyPlan>>

/** The training hall and employee read exactly the same scoped plan. */
export type StudyPlanRead={status:'ok';plan:StudyPlan}|{status:'denied'|'empty'|'clarify'|'unavailable'}
/** Current enrollment gate, shared with the ordinary student portal rule.
 * A request may not silently substitute a second registration. */
export async function verifyBoundTrainingScope(scope:CampusBoundScope,programId:string):Promise<'allowed'|'denied'|'empty'|'clarify'|'unavailable'>{
  try{
    const [{getCurrentUser},{db}]=await Promise.all([import('./auth'),import('./db')])
    const actor=await getCurrentUser()
    if(!actor||scope.role!=='STUDENT'||scope.kind!=='programme'||!campusStudentScopeAllows(scope,actor,programId))return 'denied'
    if(!scope.enrollmentPairs)return 'unavailable'
    const rows=await db.enrollment.findMany({where:{userId:actor.id,programId},select:{id:true,programId:true,status:true,certificateNo:true,
      createdAt:true,academicStartedAt:true,renewedUntil:true,extensionDays:true,program:{select:studyPeriodFields}}})
    const pairs=(values:readonly {id:string;programId:string}[])=>JSON.stringify(values.map(r=>JSON.stringify([r.id,r.programId])).sort())
    if(pairs(rows)!==pairs(scope.enrollmentPairs.map(r=>({id:r.enrollmentId,programId:r.programId}))))return 'unavailable'
    if(!rows.length)return 'empty'
    if(rows.length!==1)return 'clarify'
    return canModifyEnrollmentStudy(rows[0])?'allowed':'empty'
  }catch{return 'unavailable'}
}
export async function readCampusStudyPlanResult(programId:string,bound?:CampusBoundScope):Promise<StudyPlanRead>{
  const {readCampusContext}=await import('./campus-context')
  if(bound){
    const gate=await verifyBoundTrainingScope(bound,programId)
    if(gate!=='allowed')return {status:gate}
  }
  let actual:CampusReadBinding|undefined
  const context=bound?await readCampusContext(programId,true,true,'',true,undefined,undefined,b=>actual=b):
    await readCampusContext(programId,true,true,'',true)
  if(context.role!=='STUDENT'||!context.programs.some(program=>program.id===programId))return {status:'denied'}
  if(bound){
    const captured=actual as CampusReadBinding|undefined
    if(!captured||captured.actorId!==bound.actorId||captured.role!==bound.role||
      bound.actorEmailDigest&&captured.actorEmailDigest!==bound.actorEmailDigest)return {status:'denied'}
    const ids=captured.enrolled.filter(r=>r.programId===programId).map(r=>r.enrollmentId)
    if(ids.length!==1||ids[0]!==bound.enrollmentIds[0])return {status:'unavailable'}
    const gate=await verifyBoundTrainingScope(bound,programId)
    if(gate!=='allowed')return {status:gate}
  }
  const plan=studyPlan(context,programId)
  return plan?{status:'ok',plan}:{status:'empty'}
}
// Existing hall endpoint preserves its public null/403 contract.
export async function readCampusStudyPlan(programId:string):Promise<StudyPlan|null>{
  const result=await readCampusStudyPlanResult(programId)
  return result.status==='ok'?result.plan:null
}
