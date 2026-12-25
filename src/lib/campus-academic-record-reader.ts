import type {CampusBoundScope} from './campus-read-binding'
import type {CampusTypedFact} from './campus-agent'
import {campusStudentScopeAllows} from './campus-record-scope'
import {academicTranscriptToFacts,type TranscriptSummary} from './campus-academic-activity-facts'
import type { CampusTranscriptFocus } from './campus-dialogue-academic-parameters'
import {getCurrentUser} from './auth'
import {db} from './db'
import {NextRequest} from 'next/server'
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
    const rows=await db.enrollment.findMany({where:{id:{in:[...scope.enrollmentIds]},userId:actor.id,...(scope.programId?{programId:scope.programId}:{})},select:{id:true,programId:true}})
    return matchesCaptured(scope,rows)?'allowed':'unavailable'
  }catch{return 'unavailable'}
}
/** The same official JSON route as the dashboard; pass BOTH frozen
 * enrollment ID and its current programme, never read a replacement. */
export async function readBoundAcademicRecord(scope:CampusBoundScope,requestUrl:string,focus?:CampusTranscriptFocus):Promise<BoundAcademicRecordRead>{
  const fail=(outcome:'denied'|'empty'|'unavailable',value:string):BoundAcademicRecordRead=>({facts:[fact(value,outcome)],actions:[]})
  try{
    const actor=await getCurrentUser()
    if(!actor||scope.role!=='STUDENT'||!campusStudentScopeAllows(scope,actor,scope.programId))return fail('denied','السجل الأكاديمي غير متاح ضمن هذه الجلسة.')
    const readRows=()=>db.enrollment.findMany({where:{id:{in:[...scope.enrollmentIds]},userId:actor.id,...(scope.programId?{programId:scope.programId}:{})},
      select:{id:true,programId:true},orderBy:{id:'asc'}})
    const rows=await readRows()
    if(!rows.length)return fail('empty','لا يظهر تسجيل مملوك في السجل الأكاديمي للنطاق المحدد.')
    if(!matchesCaptured(scope,rows))return fail('unavailable','تغيّر ارتباط التسجيل بالبرنامج؛ حدّد السجل مجددًا.')
    const {GET}=await import('@/app/api/transcript/route')
    const groups=await Promise.all(rows.slice(0,8).map(async row=>{
      const url=new URL('/api/transcript',requestUrl);url.searchParams.set('programId',row.programId);url.searchParams.set('enrollmentId',row.id)
      const res=await GET(new NextRequest(url))
      if(!res.ok)return fail(res.status===401||res.status===403?'denied':res.status===404?'empty':'unavailable','تعذّر فتح سجل التسجيل المحدد.')
      const data=await res.json() as TranscriptSummary
      if(!Array.isArray(data?.programs)||data.programs.length!==1||data.programs[0].programId!==row.programId||data.programs[0].enrollmentId!==row.id)
        return fail('unavailable','لم يتطابق السجل مع التسجيل المحدد.')
      const facts=academicTranscriptToFacts(data,row.programId,focus)
      const actions=facts.some(f=>!f.outcome||f.outcome==='answer')?[{label:'فتح السجل الأكاديمي · '+data.programs[0].title,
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
