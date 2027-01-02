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
function matchCampusProgramGroups(question:string,targets:readonly ProgramTarget[]) {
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
  return {wording,labels:groups,matches:accepted.sort((a,b)=>a.start-b.start)}
}

type ProgramReference = {kind:'resolved';targets:ProgramTarget[]} | {kind:'unresolved'}

/** Resolve explicit references, not just substrings. A named target is a
 * complete label. A current-selection reference may use the selector;
 * an unresolved explicit name or ordinal may not. */
export function campusProgramReferences(question:string,targets:readonly ProgramTarget[]):ProgramReference[]{
  const {wording,labels,matches}=matchCampusProgramGroups(question,targets)
  const resolved: {start:number;end:number;reference:ProgramReference}[]=[]
  // A syntactic boundary separates a record request/qualifier from its
  // programme label. A word which extends a title is not that boundary.
  const boundary=/(?:^| )(?:اليوم|حاليا|الان|امس|غدا|لو|اذا|بعد|قبل|حسب|من دون|بدون|فقط|لحاله|كم|قديش|شو|ايش|هل|متي|امتي|كيف|وين|بدي)(?: |$)/u
  // Only after a complete known title: a relational predicate is not part
  // of the name. Do not treat arbitrary remaining words as delimiters.
  const knownTailBoundary=/^ (?:من (?:مده الدراسه|مده البرنامج|المده|الرسوم|الخطة|الخطه)|(?:هل )?(?:مده الدراسه|مده البرنامج|رسوم الدراسه|موعد البدء)(?= |$)|(?:بتنحسب|بتحسب|تحسب|تحتسب|محسوبه|يشمل|تشمل|ينتهي|يبدا|يبدأ)(?= |$))/u
  // An explicit deadline follow-up after a complete known title is a
  // request modifier, not another word in the title. Limit this boundary to
  // a scheduling relation tied to the requested range and a complete tail
  // (or an independently introduced next request), never arbitrary "with".
  const knownDeadlineFollowupBoundary=/^ (?:مع |و ?)(?:اقرب موعد(?: (?:تسليم|للتسليم))?|الموعد (?:التالي|اللاحق)) بعد (?:هذا |هذه )?(?:النطاق|الفتره|المده|التاريخ)(?: عند (?:خلوه|خلوها|عدم وجود (?:موعد|مواعيد)(?: فيه| فيها)?))?(?:$| (?=و?(?:افتح|كم|قديش|شو|ايش|هل|بدي)(?: |$)))/u
  const coordinated=/(?:^| )و(?=(?:برنامج|البرنامج|في |لبرنامج |ببرنامج |كم |شو |ايش |قديش |هل |بدي |عروض |منح |فاتور|قسط|تقدم|وحدات))/gu
  function endOfSpan(start:number):number{
    // Do not split an exact known multiword label on a word which
    // happens to be grammatical outside that label.
    const known=matches.find(match=>match.start===start)
    const scan=known?.end??start
    const tail=wording.slice(scan)
    const deadlineRequest=known&&/(?:واجب|تكليف|موعد تسليم)/u.test(wording.slice(0,known.start))
    const qualifier=known&&(knownTailBoundary.test(tail)||deadlineRequest&&knownDeadlineFollowupBoundary.test(tail))?0:tail.search(boundary)
    const conjunction=tail.search(coordinated)
    const nextKnown=matches.find(match=>match.start>scan&&wording.slice(scan,match.start).trim()==='و')
    const nextBoundary=nextKnown?nextKnown.start-1-scan:tail.length
    return scan+Math.min(qualifier<0?tail.length:qualifier,conjunction<0?tail.length:conjunction,nextBoundary)
  }
  const markers=/(?:^| )[ولب]?(?:برنامجي|برنامج|البرنامج)(?: |$)/gu
  for(const marker of wording.matchAll(markers)){
    const afterMarker=marker.index+marker[0].length
    const withMarker=matches.find(match=>match.start>=marker.index&&match.start<afterMarker&&match.end>afterMarker)
    const start=withMarker?.start??afterMarker
    // Keep an explicit current-programme marker separate from a read-only
    // schedule fallback. A complete known title still wins.
    const current = !matches.some(m=>m.start===start) && marker[0].includes('البرنامج') && /(?:محاضر|جدول)/u.test(wording.slice(0,marker.index))
      ? /^(الحالي|المختار|المحدد|تبعي|الخاص بي) (?:و?ف?اذا (?:ما|لم|مش|لا) (?:في|فيه|يوجد) (?:شو|ايش|ما|متي|امتي)? ?(?:اقرب محاضر(?:ه|ات)?(?: قادمه| جايه)?|المحاضره (?:القادمه|التاليه)))(?:$| (?=و?(?:افتح|كم|قديش|شو|ايش|هل|بدي)(?: |$)))/u.exec(wording.slice(start))
      : null
    const end=current ? start+current[1].length : endOfSpan(start)
    const label=wording.slice(start,end).trim()
    // A definite current programme may carry a whole-scope quantifier,
    // not an explicit programme title. Exact names still win; an unknown
    // longer title remains unresolved and a multi-programme session still
    // requires selection at the ownership boundary.
    if((!label&&(marker[0].includes('البرنامج')||marker[0].includes('برنامجي')))||/^(?:الحالي|المختار|المحدد|تبعي|الخاص بي)$/.test(label)||
      marker[0].includes('البرنامج')&&!labels.has(label)&&/^(?:كله|بالكامل|كاملا|كامل)$/.test(label))continue
    const group=labels.get(label)
    resolved.push({start:marker.index,end,reference:group?{kind:'resolved',targets:group}:{kind:'unresolved'}})
  }
  for(const match of matches){
    if(resolved.some(span=>span.start<match.end&&match.start<span.end))continue
    const prefix=wording.slice(0,match.start)
    // A known name introduced as a target can be the beginning of a
    // different, longer unknown name. Do not silently use the shorter.
    if(/(?:^| )(?:في |ل|ب|و)$/u.test(prefix)){
      const end=endOfSpan(match.start)
      const label=wording.slice(match.start,end).trim()
      if(label!==wording.slice(match.start,match.end)&&!labels.has(label)){
        resolved.push({start:match.start,end,reference:{kind:'unresolved'}})
        continue
      }
    }
    resolved.push({start:match.start,end:match.end,reference:{kind:'resolved',targets:match.targets}})
  }
  return resolved.sort((a,b)=>a.start-b.start).map(item=>item.reference)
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
  const references=positive(question).filter(privateProgramPart).flatMap(part=>campusProgramReferences(part,known))
  if(references.some(reference=>reference.kind==='unresolved'))return true
  const groups=references.flatMap(reference=>reference.kind==='resolved'?[reference.targets]:[])
  if(!groups.length)return false
  if(selectedId&&ownedIds.has(selectedId)&&groups.every(group=>group.some(p=>p.id===selectedId)))return false
  if(selectedId)return true
  return own.length>1 || groups.some(group=>!group.some(p=>ownedIds.has(p.id))) || new Set(groups.flat().map(p=>p.id)).size>1
}

export function publicGrantProgramTargets(question:string,context:CampusContext,selectedId?:string):{targets:ProgramTarget[];unresolved:boolean} {
  // Names come from published programmes or verified enrolment titles,
  // not arbitrary private card text. An enrolled programme absent from
  // the public catalogue can be checked for current public availability.
  // A public question may compare independent named programmes even if
  // the person has one programme selected privately.
  const published=publishedProgramTargets(context)
  const allParts=positive(question)
  const publicParts=allParts.filter(part=>campusScholarshipScopes(part).public)
  // The model may have identified a public offering in wording the old
  // classifier does not recognize; still check explicit references.
  const parts=publicParts.length?publicParts:allParts
  const references=parts.flatMap(part=>campusProgramReferences(part,[...published,...(context.programs??[])]))
  const named=references.flatMap(reference=>reference.kind==='resolved'&&reference.targets.length===1?reference.targets:[])
  const unresolved=references.some(reference=>reference.kind==='unresolved'||reference.targets.length!==1)
  const asksCurrent=parts.some(part=>/(?:^| )[وبل]?(?:هالبرنامج|برنامجي|هذا البرنامج|هادا البرنامج|البرنامج الحالي|البرنامج المحدد|البرنامج المختار|البرنامج تبعي)(?: |$)/u.test(normalize(part)))
  const result=references.length?named:asksCurrent?published.filter(p=>p.id===selectedId):[]
  return {targets:result.filter((p,index)=>result.findIndex(other=>other.id===p.id)===index),unresolved}
}
