import type {CampusBoundScope} from './campus-read-binding'
import type {CampusTypedFact} from './campus-agent'
import {campusStudentScopeAllows} from './campus-record-scope'
import {academicTranscriptToFacts} from './campus-academic-activity-facts'
import type { CampusTranscriptFocus } from './campus-dialogue-academic-parameters'
import {getCurrentUser} from './auth'
import {db} from './db'
import {readTranscriptFocusedRecord} from './transcript-focused-source'
const tool={name:'academic-record.transcript' as const}
const fact=(value:string,outcome:CampusTypedFact['outcome']):CampusTypedFact=>({type:'academic_transcript',source:'official-transcript',tool,value,outcome})
export type BoundAcademicRecordRead={facts:CampusTypedFact[];actions:{label:string;href:string}[]}
const pairKey=(items:readonly {id:string;programId:string}[])=>JSON.stringify(items.map(row=>[row.id,row.programId]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))
function matchesCaptured(scope:CampusBoundScope,rows:readonly {id:string;programId:string}[]){
  if(!scope.enrollmentPairs)return !scope.enrollmentIds.length&&!rows.length
  return pairKey(rows)===pairKey(scope.enrollmentPairs.map(row=>({id:row.enrollmentId,programId:row.programId})))
}
export async function verifyBoundAcademicRecordScope(scope:CampusBoundScope):Promise<'allowed'|'denied'|'unavailable'>{
  try{
    const actor=await getCurrentUser()
    if(!actor||scope.role!=='STUDENT'||!campusStudentScopeAllows(scope,actor,scope.programId))return 'denied'
    const rows=await db.enrollment.findMany({where:{userId:actor.id,...(scope.programId?{programId:scope.programId}:{})},select:{id:true,programId:true}})
    return matchesCaptured(scope,rows)?'allowed':'unavailable'
  }catch{return 'unavailable'}
}
/** Shared official grade policy with a narrow source projection; pass BOTH
 * frozen enrollment ID and programme, never read a replacement. */
export async function readBoundAcademicRecord(scope:CampusBoundScope,_requestUrl:string,focus?:CampusTranscriptFocus):Promise<BoundAcademicRecordRead>{
  const fail=(outcome:'denied'|'empty'|'unavailable',value:string):BoundAcademicRecordRead=>({facts:[fact(value,outcome)],actions:[]})
  try{
    const actor=await getCurrentUser()
    if(!actor||scope.role!=='STUDENT'||!campusStudentScopeAllows(scope,actor,scope.programId))return fail('denied','السجل الأكاديمي غير متاح ضمن هذه الجلسة.')
    // Re-read only the actor's current pair identities for this scope;
    // never read any transcript whose pair wasn't in the captured registry.
    const readRows=()=>db.enrollment.findMany({where:{userId:actor.id,...(scope.programId?{programId:scope.programId}:{})},
      select:{id:true,programId:true},orderBy:{id:'asc'}})
    const rows=await readRows()
    if(!matchesCaptured(scope,rows))return fail('unavailable','تغيّر ارتباط التسجيل بالبرنامج؛ حدّد السجل مجددًا.')
    if(!rows.length)return fail('empty','لا يظهر تسجيل مملوك في السجل الأكاديمي للنطاق المحدد.')
    const groups=await Promise.all(rows.slice(0,8).map(async row=>{
      const read=await readTranscriptFocusedRecord(actor,row.programId,row.id,focus)
      if(read.status!=='ok')return fail(read.status,'تعذّر فتح سجل التسجيل المحدد.')
      if(read.record.programId!==row.programId||read.record.enrollmentId!==row.id)return fail('unavailable','لم يتطابق السجل مع التسجيل المحدد.')
      const facts=academicTranscriptToFacts({programs:[read.record]},row.programId,focus)
      const actions=facts.some(f=>!f.outcome||f.outcome==='answer')?[{label:'فتح السجل الأكاديمي · '+read.record.title,
        href:'/dashboard?tab=transcript&programId='+encodeURIComponent(row.programId)+'&enrollmentId='+encodeURIComponent(row.id)}]:[]
      return {facts,actions}
    }))
    const fresh=await getCurrentUser()
    if(!fresh||!campusStudentScopeAllows(scope,fresh,scope.programId))return fail('denied','لم تعد صلاحية السجل متاحة.')
    if(!matchesCaptured(scope,await readRows()))return fail('unavailable','تغيّر التسجيل أثناء القراءة؛ حدّده مجددًا.')
    return {facts:[...groups.flatMap(g=>g.facts),...(rows.length>8?[fact('هذه بعض التسجيلات؛ حدّد برنامجًا لعرض سجله مستقلاً.','answer')]:[])],
      actions:groups.flatMap(g=>g.actions)}
  }catch{return fail('unavailable','تعذّرت قراءة السجل الأكاديمي المحدد الآن.')}
}


// Verify the actual official transcript facts selected by the original focus,
// not just the owner/programme pair. A grade may change while the student's
// identity and enrollment are unchanged.
export async function verifyBoundAcademicRecordRead(
  scope:CampusBoundScope,requestUrl:string,snapshot:string,focus?:CampusTranscriptFocus,
):Promise<'ok'|'denied'|'changed'|'unavailable'>{
  const fresh=await readBoundAcademicRecord(scope,requestUrl,focus)
  if(fresh.facts.some(f=>f.outcome==='denied'))return 'denied'
  if(fresh.facts.some(f=>f.outcome==='unavailable'))return 'unavailable'
  return JSON.stringify(fresh.facts)===snapshot?'ok':'changed'
}
