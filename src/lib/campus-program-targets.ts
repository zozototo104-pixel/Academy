import {campusIsRefusal,campusRequestParts,campusRequestPlan,campusScholarshipScopes} from './campus-request-plan'
import type {CampusContext} from './campus-context'

type ProgramTarget = {id:string;title:string}
const normalize = (value:string) => value.normalize('NFKC').toLowerCase().replace(/[أإآٱ]/g,'ا')
  .replace(/[ً-ْـٰ]/g,'').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/[^\p{L}\p{N}]+/gu,' ').trim()
const escape = (value:string) => value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
const positive = (question:string) => campusRequestParts(question).filter(part=>!campusIsRefusal(part))

/** Exact title spans only, compared inside the authenticated server. If a
 * longer title contains a shorter one, the longest matching span wins. An
 * identical title can still refer to several IDs; never choose the first. */
export function namedCampusProgramGroups(question:string,targets:readonly ProgramTarget[]):ProgramTarget[][] {
  const wording=normalize(question),groups=new Map<string,ProgramTarget[]>()
  for(const target of targets){
    const label=normalize(target.title)
    if(label.length<3)continue
    const same=groups.get(label)??[]
    if(!same.some(p=>p.id===target.id))same.push(target)
    groups.set(label,same)
  }
  const matches:{start:number;end:number;targets:ProgramTarget[]}[]=[]
  for(const [label,records] of groups){
    const pattern=new RegExp('(?:^| )[وبل]?('+escape(label)+')(?= |$)','gu')
    for(const match of wording.matchAll(pattern)){
      const start=match.index+match[0].length-match[1].length
      matches.push({start,end:start+match[1].length,targets:records})
    }
  }
  const accepted:typeof matches=[]
  for(const match of matches.sort((a,b)=>(b.end-b.start)-(a.end-a.start)||a.start-b.start))
    if(!accepted.some(other=>other.start<match.end&&match.start<other.end))accepted.push(match)
  return accepted.sort((a,b)=>a.start-b.start).map(match=>match.targets)
}

function privateProgramPart(part:string):boolean {
  const clauses=campusRequestPlan(part).clauses.filter(c=>c.operation!=='excluded')
  if(clauses.some(c=>c.topic==='finance'||c.topic==='program'||c.topic==='lectures'||c.topic==='training'||c.topic==='academic-record'||
    (c.topic==='admissions'&&c.operation!=='application-guidance')||
    (c.topic==='scholarships'&&c.operation==='status')))return true
  // These personal record domains use the same verified programme selector;
  // general catalogue, public scholarship offers and account tickets do not.
  return /فاتورت|فواتيري|اقساطي|قسطي|تقسيطي|تقدمي|وحداتي|امتحان|اختبار|محاول|واجب|مشرفي|محاضرتي|محاضراتي|رسالتي|بحث التخرج|شهادتي|شهاداتي|باقي.*رسوم|رسوم.*علي/.test(part)
    && !/عروض المنح|المنح (?:المفتوحه|المتاحه)|شروط القبول|الرسوم المنشوره/.test(part)
}

function publishedProgramTargets(context:CampusContext):ProgramTarget[]{
  return (context.cards??[]).filter(c=>c.label==='فتح طلب الالتحاق'&&c.programId&&c.href.startsWith('/apply?program='))
    .map(c=>({id:c.programId!,title:c.title}))
}

/** The talk endpoint currently has one active private programme. Until a
 * multi-programme executor exists, never substitute that record for a
 * different explicitly named programme or merge two named programmes. */
export function privateCampusProgramConflict(question:string,context:CampusContext,selectedId?:string):boolean {
  if(context.role!=='STUDENT')return false
  const own=context.programs??[]
  const ownedIds=new Set(own.map(p=>p.id))
  const known=[...own,...publishedProgramTargets(context)]
  const groups=positive(question).filter(privateProgramPart).flatMap(part=>namedCampusProgramGroups(part,known))
  if(!groups.length)return false
  if(selectedId&&ownedIds.has(selectedId)&&groups.every(group=>group.some(p=>p.id===selectedId)))return false
  if(selectedId)return true
  return own.length>1 || groups.some(group=>!group.some(p=>ownedIds.has(p.id))) || new Set(groups.flat().map(p=>p.id)).size>1
}

export function publicGrantProgramTargets(question:string,context:CampusContext,selectedId?:string):ProgramTarget[] {
  // Names come from published programmes or verified enrolment titles,
  // not arbitrary private card text. An enrolled programme absent from
  // the public catalogue can be checked for current public availability.
  // A public question may compare independent named programmes even if
  // the person has one programme selected privately.
  const published=publishedProgramTargets(context)
  const parts=positive(question).filter(part=>campusScholarshipScopes(part).public)
  const named=parts.flatMap(part=>namedCampusProgramGroups(part,[...published,...(context.programs??[])])).flat()
  const result=named.length?named:published.filter(p=>p.id===selectedId)
  return result.filter((p,index)=>result.findIndex(other=>other.id===p.id)===index)
}
