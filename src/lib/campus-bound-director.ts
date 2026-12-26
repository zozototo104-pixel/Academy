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
   // Programme titles only for ids already proven to belong to this owner.
   const titles=async(ids:(string|null|undefined)[])=>{
     const wanted=[...new Set(ids.filter((id):id is string=>!!id))]
     if(!wanted.length)return new Map<string,string>()
     const rows=await db.program.findMany({where:{id:{in:wanted}},select:{id:true,titleAr:true}})
     return new Map(rows.map(r=>[r.id,r.titleAr]))
   }
   let facts:CampusTypedFact[]
   if(kind==='booking'||kind==='recommendation'){
     const read=await readCampusDirectorStatus(kind,scope.programId,scope)
     if(read.status==='not_accessible')return [denied]
     if(read.status!=='ok')return [unavailable]
     // Same programme before and after: a record outside the selected
     // programme is an integrity failure, except an other-file booking,
     // which is phrased as an existing booking on another file.
     if(read.record&&scope.programId&&read.record.programId!==scope.programId)return [unavailable]
     if(read.record?.programId){
       const title=(await titles([read.record.programId])).get(read.record.programId)
       if(title)read.record.programTitle=title
     }
     const answered=!!read.record||(read.kind==='booking'&&(!!read.otherFileBooking||!!read.activeBookingUnlinked))
     facts=directorStatusToTypedFacts(read).map(f=>({...f,outcome:answered?'answer':'empty'}))
   }else{
     const cases=await readDirectorCases(checked.actor,db,scope)
     if(scope.programId&&cases.some(c=>c.programId!==scope.programId))return [unavailable]
     const titleById=await titles(cases.map(c=>c.programId))
     facts=directorCaseToTypedFacts({status:'ok',
       // Both official readers cap at 25; hitting the cap may hide more.
       truncated:cases.length>=25,
       cases:cases.map(c=>({type:c.type,decidedAt:c.decidedAt,programId:c.programId??null,
         programTitle:('programTitle' in c&&c.programTitle)||(c.programId?titleById.get(c.programId)??null:null),
         ...('semester' in c&&c.semester?{semester:c.semester}:{})}))},plan)
   }
   const fresh=await owner(scope)
   if(fresh.status!=='allowed'||fresh.actor.id!==checked.actor.id)
     return [fresh.status==='denied'?denied:unavailable]
   return facts
 }catch{return [unavailable]}
}
