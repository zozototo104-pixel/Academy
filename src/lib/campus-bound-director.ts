import {getCurrentUser} from './auth'
import {db} from './db'
import {directorMayOwnCase,readDirectorCases} from './campus-director-read'
import {readCampusDirectorStatus} from './campus-director-status'
import {campusBoundActorMatches,type CampusBoundScope} from './campus-read-binding'
import {studentAdmissionOwnershipWhere} from './student-record-ownership'
import {campusSupervisorRosterMatches} from './campus-supervisor-facts'
import {canAccessProgram} from './supervisor-scope'
import {directorCaseToTypedFacts,directorStatusToTypedFacts,type CampusSemanticPlan,type CampusTypedFact} from './campus-agent'
import type {CampusDirectorInquiry} from './campus-intents'
const denied:CampusTypedFact={type:'director_case',source:'official-director-record',outcome:'denied',value:'سجل مكتب الدكتور محمد غير متاح من جلستك الحالية.'}
const unavailable:CampusTypedFact={type:'director_case',source:'official-director-record',outcome:'unavailable',value:'تعذّر التحقق من سجل مكتب الدكتور محمد؛ أعد السؤال.'}
const exact=(a:readonly string[],b:readonly string[])=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort())
async function owner(scope:CampusBoundScope){
 const actor=await getCurrentUser()
 if(!actor||scope.kind==='public'||!campusBoundActorMatches(scope,actor)||!directorMayOwnCase(actor))return {status:'denied' as const}
 if(actor.role==='SUPERVISOR'){
   if(!await campusSupervisorRosterMatches(scope,actor))return {status:'unavailable' as const}
   if(scope.programId&&!await canAccessProgram(actor,scope.programId))return {status:'denied' as const}
 }else{
   const program=scope.programId?{programId:scope.programId}:{}
   const [enrollments,admissions]=await Promise.all([
     db.enrollment.findMany({where:{userId:actor.id,...program},select:{id:true,programId:true}}),
     db.admissionApplication.findMany({where:{...studentAdmissionOwnershipWhere(actor),...program},select:{id:true}}),
   ])
   if(!scope.enrollmentPairs||!exact(enrollments.map(e=>JSON.stringify([e.id,e.programId])),scope.enrollmentPairs.map(e=>JSON.stringify([e.enrollmentId,e.programId])))||
      !exact(admissions.map(a=>a.id),scope.admissionIds))return {status:'unavailable' as const}
 }
 return {status:'allowed' as const,actor}
}
/** Uses the exact director services, with no case text, summary or rationale. */
export async function readBoundDirectorFacts(scope:CampusBoundScope,kind:CampusDirectorInquiry,plan:CampusSemanticPlan):Promise<CampusTypedFact[]>{
 if(kind==='procedure')return directorCaseToTypedFacts({status:'procedure'},plan)
 try{
   const checked=await owner(scope)
   if(checked.status!=='allowed')return [checked.status==='denied'?denied:unavailable]
   let facts:CampusTypedFact[]
   if(kind==='booking'||kind==='recommendation'){
     const read=await readCampusDirectorStatus(kind,scope.programId,scope)
     if(read.status==='not_accessible')return [denied]
     if(read.status!=='ok')return [unavailable]
     facts=directorStatusToTypedFacts(read).map(f=>({...f,outcome:read.record?'answer':'empty'}))
   }else{
     const cases=await readDirectorCases(checked.actor,db,scope)
     facts=directorCaseToTypedFacts({status:'ok',cases:cases.filter(c=>!scope.programId||c.programId===scope.programId).map(c=>({type:c.type,decidedAt:c.decidedAt,...('semester' in c&&c.semester?{semester:c.semester}:{})}))},plan)
   }
   const fresh=await owner(scope)
   if(fresh.status!=='allowed')return [fresh.status==='denied'?denied:unavailable]
   return facts
 }catch{return [unavailable]}
}
