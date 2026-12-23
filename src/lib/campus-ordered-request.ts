import {isCampusLexicalWawWord} from './campus-semantic-language'
import {campusDirectorInquiry} from './campus-intents'
import {campusAccountInquiry} from './campus-account-inquiry'
import {campusStudentReviewTarget} from './campus-review-target'
import {campusSupervisorCountFields} from './campus-supervisor-fields'
import {campusStaffCountIntent,campusAdminCountFields} from './campus-admin-fields'
import {agendaUsesProgramme} from './campus-today-dialogue'
import {campusFinanceFocus} from './campus-intents'
import {createHash} from 'node:crypto'
import {campusRequestSegmentText,campusRequestSegments,type CampusRequestSegment} from './campus-request-plan'
import {campusProgramReferences} from './campus-program-targets'
import {CAMPUS_TOOL_NAMES,resolveCampusClauseTools,meetingKindForQuestion,type CampusToolCall,type CampusToolName} from './campus-agent'
import {createCampusReadRegistry,type CampusReadBinding} from './campus-read-binding'
import type {CampusContext} from './campus-context'
import {campusHasUnknownPublicTarget,projectCampusLanguage} from './campus-semantic-language'
import {answerCampusQuestion,type Question} from './campus-talk'
import type {CampusClauseRead,CampusSourceOperation} from './campus-clause-source'

const allowed=new Set<string>(CAMPUS_TOOL_NAMES)
// This is the initial source-bound migration, not a second staff or AI
// engine. Later reader groups join after implementing the same contract.
const boundPilot=new Set<CampusToolName>(['admissions.status','finance.invoices','finance.installments','scholarships.status',
  'scholarships.offers','programs.catalog','admissions.application_help','support.access_help','program.progress','program.units',
  'assignments.list','certificates.status','supervisor.notes','lectures.schedule','thesis.status','support.status','meetings.schedule','library.search','library.explain','today.tasks','admin.transactions','supervisor.students','reviews.status','academic-record.transcript','account.context','admissions.cohort_launch','director.case','training.plan','exams.list','exams.attempts','exams.appeal_eligibility'])
const publicTools=new Set<CampusToolName>(['scholarships.offers','programs.catalog','admissions.application_help','support.access_help'])
const localOperations:Record<string,CampusToolName>={
  'admissions:status':'admissions.status','admissions:cohort-launch':'admissions.cohort_launch',
  'admissions:application-guidance':'admissions.application_help','support:access-guidance':'support.access_help',
  'support:status':'support.status','finance:invoice':'finance.invoices','finance:installments':'finance.installments',
  'scholarships:status':'scholarships.status','scholarships:offers':'scholarships.offers','lectures:schedule':'lectures.schedule',
  'program:progress':'program.progress','program:units':'program.units','training:plan':'training.plan','academic-record:transcript':'academic-record.transcript',
}
export type CampusOrderedInvocation={operation:CampusSourceOperation;query:Question;operationText:string;tool:CampusToolCall;field?:string}
// `index` is the clause position after any merge/renumbering (answer
// order); `sourceIndex` is the original segment position that semantic
// index selections/fields are keyed by. They diverge when an unresolved
// run merges, so every index-keyed read must use sourceIndex.
type IndexedSegment=CampusRequestSegment&{sourceIndex:number}
const sourceKey=(segment:IndexedSegment)=>segment.sourceIndex+1
export function planCampusOrderedRequest(query:Question,context:CampusContext,binding:CampusReadBinding|undefined,deadlineMs:number,previous?:string,semantic?:{includeUnresolved?:boolean;selections?:ReadonlyMap<string,CampusToolName>;fields?:ReadonlyMap<string,string>;aiSelections?:ReadonlySet<string>;indexSelections?:ReadonlyMap<number,CampusToolName>;indexFields?:ReadonlyMap<number,string>;aiIndexSelections?:ReadonlySet<number>;indexBlocked?:ReadonlyMap<number,'excluded'|'clarify'>;indexSelectionLists?:ReadonlyMap<number,readonly CampusToolName[]>;indexToolFields?:ReadonlyMap<string,string>;indexToolScopes?:ReadonlyMap<string,'account'|'programme'|'public'>;alternatives?:ReadonlyMap<string,readonly CampusToolName[]>;verifiedSegments?:readonly (CampusRequestSegment&{sourceIndex?:number})[]}){
  if(!binding||context.role!==binding.role)return undefined
  const owned=context.programs??[]
  const published=context.cards.filter(c=>c.label==='فتح طلب الالتحاق'&&c.programId&&c.href.startsWith('/apply?program='))
    .map(c=>({id:c.programId!,title:c.title}))
  const staffPrograms=context.role==='SUPERVISOR'?binding.supervisorPrograms??[]:[]
  const names=[...new Set([...owned,...published,...staffPrograms].map(p=>p.title))]
  // A director follow-up may inherit the office, but no other operation
  // may adopt the prior turn. Only an explicit single-purpose follow-up
  // is eligible; facts and authorization are always read anew.
  const directorPrevious=previous&&campusDirectorInquiry(query.question,previous)&&!campusDirectorInquiry(query.question)?previous:undefined
  const directorKind=(text:string)=>campusDirectorInquiry(text,directorPrevious)
  const lookup=(text:string):CampusToolCall[]=>{
    if(context.role==='SUPERVISOR'&&(campusSupervisorCountFields(text).length||campusStaffCountIntent(text)))return [{name:'supervisor.students'}]
    if(context.role==='ADMIN'&&(campusAdminCountFields(text).length||campusStaffCountIntent(text)))return [{name:'admin.transactions'}]
    if(context.role==='STUDENT'&&campusStudentReviewTarget(text))return [{name:'reviews.status'}]
    if(directorKind(text))return [{name:'director.case'}]
    if(campusAccountInquiry(text))return [{name:'account.context'}]
    const localQuery={...query,question:text}
    const localReply=answerCampusQuestion(localQuery,context)
    let tools=resolveCampusClauseTools(localQuery,{desk:query.desk,intent:localReply?.intent==='library'?'library':'unknown',answer:'',actions:[]},context.role??null)

    // A named advisor is the participant of an appointment, not a
    // request for their supervision notes. An independent notes request
    // remains a separate operation (or unresolved if unsplittable).
    if(meetingKindForQuestion(text)==='advisor'&&!/رسائل|ملاحظات|اسم|من مشرفي/.test(text)){
      tools=tools.filter(t=>t.name!=='supervisor.notes')
      if(!tools.some(t=>t.name==='meetings.schedule'))tools.push({name:'meetings.schedule'})
    }
    const focus=context.role==='STUDENT'?campusFinanceFocus(text,undefined,false):undefined
    // Same official finance intent policy as the existing single query;
    // only a positively resolved finance focus can supply a missing tool.
    if(!tools.length&&focus&&focus!=='clarify'&&focus!=='invoice-and-plan')return [{name:focus==='installments'||focus==='plan'?'finance.installments':'finance.invoices'}]
    if(!tools.length){
      const chosen=semantic?.selections?.get(text)
      if(chosen&&boundPilot.has(chosen))return [{name:chosen}]
    }
    return tools
  }
  let segments:IndexedSegment[]=(semantic?.verifiedSegments?structuredClone([...semantic.verifiedSegments]):campusRequestSegments(query.question,undefined,{protectedNames:names,isLexicalWawWord:context.role==='ADMIN'?isCampusLexicalWawWord:undefined,resolveOperation:text=>{
    const tools=lookup(text)
    if(!tools.length||new Set(tools.map(tool=>tool.name)).size!==1)return undefined
    const name=tools[0].name
    return {topic:name.split('.')[0],operation:name,evidence:'server-operation'}
  }}).segments).map((segment:CampusRequestSegment&{sourceIndex?:number}):IndexedSegment=>({...segment,sourceIndex:segment.sourceIndex??segment.index}))
  // Apply the server-verified selection to the very same unresolved span.
  // Re-running the generic parser changes the operation code and can
  // discard accepted service names (for example the underscore in a
  // registered public procedure). Explicit exclusions and ambiguity
  // can never acquire a new operation at this stage.
  if(semantic?.verifiedSegments&&(semantic.selections||semantic.indexSelections||semantic.indexSelectionLists||semantic.alternatives||semantic.indexBlocked)){
    segments=segments.map(segment=>{
      const blocked=semantic.indexBlocked?.get(sourceKey(segment))
      if(blocked)return {...segment,state:blocked==='excluded'?'excluded' as const:'clarify' as const,topic:undefined,operation:undefined,evidence:['ai-'+blocked]}
      const plain=segment.state==='clarify'&&segment.evidence[0]==='unresolved'&&segment.evidence.every(e=>e==='unresolved'||e==='context-unit')
      const nominal=['GUEST','VISITOR'].includes(context.role??'GUEST')&&segment.state==='compound-clarify'&&segment.evidence.length===1&&segment.evidence[0]==='compound-unresolved'
      const aiCompound=segment.state==='compound-clarify'&&segment.evidence.length===1&&segment.evidence[0]==='compound-unresolved'
      const aiList=semantic.indexSelectionLists?.get(sourceKey(segment))?.filter(tool=>boundPilot.has(tool))
      const aiChosen=aiList?.[0]??semantic.indexSelections?.get(sourceKey(segment))
      // AI understanding runs first on the full question text. Its closed
      // service choice may therefore replace a deterministic resolved
      // operation, while excluded clauses and server scope/permission
      // checks below remain authoritative.
      if(aiChosen&&(segment.state==='resolved'||plain||nominal||aiCompound)&&boundPilot.has(aiChosen))
        return {...segment,state:'resolved' as const,topic:aiChosen.split('.')[0],operation:aiChosen}
      if(!plain&&!nominal)return segment
      const text=campusRequestSegmentText(query.question,segment,names)
      const candidates=semantic.alternatives?.get(text.operation)
      const chosen=aiChosen??semantic.selections?.get(text.operation)??(candidates?.length===2&&candidates.every(t=>publicTools.has(t))?candidates[0]:undefined)
      return chosen&&boundPilot.has(chosen)&&(!nominal||publicTools.has(chosen))?{...segment,state:'resolved' as const,topic:chosen.split('.')[0],operation:chosen}:segment
    })
  }
  // A subordinate condition/background and the one governing question
  // are not independent source requests. Only coalesce a wholly unresolved,
  // unprotected request with a single explicit interrogative; never merge
  // independent resolved/excluded, protected, or multi-question positions.
  const unresolved=(s:CampusRequestSegment)=>s.state==='clarify'&&s.evidence.length===1&&s.evidence[0]==='unresolved'
  const mergedSegments:IndexedSegment[]=[]
  for(let i=0;i<segments.length;){
    if(!unresolved(segments[i])){mergedSegments.push(segments[i++]);continue}
    let end=i+1
    while(end<segments.length&&unresolved(segments[end]))end++
    const run=segments.slice(i,end)
    if(run.length>1){
      const merged:IndexedSegment={index:0,sourceIndex:run[0].sourceIndex,start:run[0].start,end:run.at(-1)!.end,state:'clarify',evidence:['unresolved','context-unit']}
      const text=campusRequestSegmentText(query.question,merged,names)
      const interrogatives=text.operation.match(/(?:^|\s)(?:و)?(?:مين|وين|اين|فين|كيف|شلون|شو|ايش|ماذا|كم|قديش|كام|متى|امتى|ليش|ليه|لماذا|هل)(?=\s|[؟?,،;؛.!]|$)/g)??[]
      const independentImperative=run.some(s=>/^(?:و)?(?:بدي|اريد|عايز|اعرض|اشرح|افتح|قدم|ارسل)(?=\s|$)/.test(campusRequestSegmentText(query.question,s,names).operation))
      if(interrogatives.length===1&&!independentImperative&&(text.operation.match(/[؟?]/g)??[]).length<=1&&
        !/(?:^|\s)(?:و)?(?:ما بدي|مش بدي|لا اريد|ما بطلب|لا اطلب|بدون|بلا)(?=\s|$)/.test(text.operation)){
        const chosen=semantic?.indexSelectionLists?.get(sourceKey(run[0]))?.find(tool=>boundPilot.has(tool))??
          semantic?.indexSelections?.get(sourceKey(run[0]))??semantic?.selections?.get(text.operation)
        mergedSegments.push(chosen&&boundPilot.has(chosen)?{...merged,state:'resolved',topic:chosen.split('.')[0],operation:chosen}:merged)
        i=end;continue
      }
    }
    mergedSegments.push(...run);i=end
  }
  segments=mergedSegments.map((segment,index)=>({...segment,index}))
  if(!segments.length)return undefined
  // Bound all positions, including excluded ones, before any read.
  if(segments.length>12)return {overflow:true as const}
  const isAlternative=(operationText:string)=> {
    const candidates=semantic?.alternatives?.get(operationText)
    return ['GUEST','VISITOR'].includes(context.role??'GUEST')&&candidates?.length===2&&
      new Set(candidates).size===2&&candidates.every(t=>t==='admissions.application_help'||t==='programs.catalog')?candidates:undefined
  }
  const toolsFor=(segment:IndexedSegment,operationText:string):CampusToolCall[]=>{
    const aiList=semantic?.indexSelectionLists?.get(sourceKey(segment))?.filter(tool=>boundPilot.has(tool))
    if(aiList?.length&&segment.state==='resolved')return aiList.flatMap(name=>{const ordinalTools=lookup(operationText).filter(t=>t.name===name&&t.ordinal);return ordinalTools.length?ordinalTools:[{name}]})
    const candidates=isAlternative(operationText)
    if(candidates&&segment.state==='resolved'&&candidates.some(name=>name===segment.operation))return candidates.map(name=>({name}))
    if(segment.operation&&boundPilot.has(segment.operation as CampusToolName)&&(semantic?.indexSelections?.get(sourceKey(segment))??semantic?.selections?.get(operationText))===segment.operation&&(semantic?.verifiedSegments||segment.evidence.includes('context-unit')))return [{name:segment.operation as CampusToolName}]
    if(context.role==='SUPERVISOR'&&(campusSupervisorCountFields(operationText).length||campusStaffCountIntent(operationText)))return [{name:'supervisor.students'}]
    if(context.role==='ADMIN'&&(campusAdminCountFields(operationText).length||campusStaffCountIntent(operationText)))return [{name:'admin.transactions'}]
    if(context.role==='STUDENT'&&campusStudentReviewTarget(operationText))return [{name:'reviews.status'}]
    if(directorKind(operationText))return [{name:'director.case'}]
    if(campusAccountInquiry(operationText))return [{name:'account.context'}]
    const mapped=localOperations[segment.topic+':'+segment.operation]
    if(mapped)return [{name:mapped}]
    if(segment.operation&&allowed.has(segment.operation)){
      const resolved=lookup(operationText).filter(t=>t.name===segment.operation)
      return resolved.length?resolved:[{name:segment.operation as CampusToolName}]
    }
    return []
  }
  const work=segments.map(segment=>{
    const text=campusRequestSegmentText(query.question,segment,names)
    // The same exact typed field may be named in a cross-role domain
    // (e.g. staff lecture COUNT vs student lecture SCHEDULE). Override
    // only redundant domain evidence for one known field, not a real
    // ambiguity, refused segment, or unrelated extra domain.
    if(segment.state==='clarify'&&segment.evidence.includes('server-operation')){
      const fields=context.role==='SUPERVISOR'?campusSupervisorCountFields(text.operation):context.role==='ADMIN'?campusAdminCountFields(text.operation):[]
      const covered:Record<string,string>={
        upcomingLectures:'lectures',unpaidInvoices:'finance',pendingPaymentProofs:'finance',verifiedWaiversPendingApproval:'scholarships',
        pendingRefundRequests:'finance',pendingInstallmentAppeals:'finance',pendingAdmissions:'admissions',
        submittedApplicationsToday:'admissions',submittedAdmissionsToday:'admissions',submittedServicesToday:'admissions',
        resubmittedDocumentsToday:'admissions',admissionsReviewReadyAfterFeeToday:'admissions',
        documentsNeedReplacement:'admissions',unassignedHumanAdmissions:'admissions',collectingCohorts:'admissions',
        openCampusTickets:'support',submittedLearningPlans:'program',pendingUnitGradeReviews:'program',pendingFinalGradeReviews:'academic-record',
      }
      const coveredDomains=fields[0]==='admissionsReviewReadyAfterFeeToday'?['admissions','finance']:[covered[fields[0]]]
      const supportedAggregateDomains:Record<string,readonly string[]>={activeSupervisors:['supervisor'],pendingUnitGradeReviews:['exams'],pendingFinalGradeReviews:['exams'],pendingReopenAppeals:['exams'],activeDirectorBookings:['director'],pendingDirectorRecommendations:['director'],activeThesisSubmissions:['thesis']}
      const matchingEvidence=(item:string)=>coveredDomains.some(domain=>!!domain&&item==='extra-domain:'+domain)||
        (supportedAggregateDomains[fields[0]]??[]).some(domain=>item==='unsupported-domain:'+domain)
      if(fields.length===1&&segment.evidence.every(item=>item==='server-operation'||item==='protected-name'||matchingEvidence(item))&&
        segment.evidence.some(matchingEvidence))segment={...segment,state:'resolved'}
    }
    return {segment,text,tools:segment.state==='resolved'?toolsFor(segment,text.operation):[],alternative:segment.state==='resolved'&&!!isAlternative(text.operation)}
  })
  // Keep established routes intact until each official reader actually
  // intersects these frozen records. Never pretend that a new registry
  // alone makes an unmodified source bound.
  const hasPilot=work.some(w=>w.tools.some(t=>boundPilot.has(t.name)))
  const staffCountRequest=['ADMIN','SUPERVISOR'].includes(context.role??'')&&campusStaffCountIntent(query.question)
  const hasUnbound=work.some(w=>w.tools.some(t=>!boundPilot.has(t.name)))
  if(hasUnbound&&!hasPilot)return undefined
  if(!semantic?.includeUnresolved&&segments.length===1&&!hasPilot&&segments[0].state!=='excluded'&&!staffCountRequest&&!segments[0].evidence.includes('context-unit')&&!segments[0].evidence.includes('refusal-unresolved')&&
    !semantic?.indexSelectionLists?.size&&!semantic?.indexSelections?.size&&!semantic?.indexBlocked?.size)return undefined
  // Staff's aggregate finance is not the student's own invoice ledger.
  if((context.role==='ADMIN'||context.role==='SUPERVISOR')&&work.some(w=>w.tools.some(t=>t.name.startsWith('finance.'))))return undefined
  const registry=createCampusReadRegistry(binding,{deadlineMs})
  const invocations=new Map<string,CampusOrderedInvocation>()
  const immediate=new Map<number,'clarify'|'denied'|'unavailable'|'excluded'>()
  const clauses:CampusClauseRead[]=work.map(({segment,text,tools})=>{
    const index=segment.index+1
    const sourceIndex=sourceKey(segment)
    if(segment.state==='excluded'){immediate.set(index,'excluded');return {index,state:'excluded',operations:[]}}
    if(segment.state!=='resolved'||!tools.length){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
    if(tools.some(t=>!boundPilot.has(t.name))){
      immediate.set(index,'unavailable');return {index,state:'clarify',operations:[]}
    }
    // Guest supervisor/lecture naming only earns the public access
    // condition; no private operation is ever created for it.
    if(['GUEST','VISITOR','UNVERIFIED','DISABLED'].includes(binding.role)&&
      tools.some(t=>t.name==='supervisor.notes'||t.name==='lectures.schedule')){
      immediate.set(index,'denied');return {index,state:'clarify',operations:[]}
    }
    const allPrograms=[...owned,...published,...staffPrograms]
    const scopeSymbols=projectCampusLanguage(text.operation).parts.flatMap(p=>p.symbols)
    const aggregateProgramSubject=context.role==='ADMIN'&&tools.length===1&&tools[0].name==='admin.transactions'&&
      campusAdminCountFields(text.operation).length===1&&campusAdminCountFields(text.operation)[0]==='openPrograms'&&
      scopeSymbols.includes('PROGRAM')&&scopeSymbols.includes('OPEN')&&
      scopeSymbols.every(s=>['QUANTITY','WHAT','PROGRAM','OPEN','GATE','APPLICATION','NOW','GENERAL','PLURAL','DISCOURSE'].includes(s))
    const references=campusProgramReferences(text.original,allPrograms).filter(ref=>!aggregateProgramSubject||ref.kind==='resolved')
    const named=references.flatMap(r=>r.kind==='resolved'&&r.targets.length===1?r.targets:[])
    if(references.some(r=>r.kind==='unresolved'||r.targets.length!==1)||new Set(named.map(p=>p.id)).size>1){
      immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}
    }
    const operations:CampusSourceOperation[]=[]
    for(const tool of tools){
      const isLibrary=tool.name==='library.search'||tool.name==='library.explain'
      const libraryPublic=isLibrary&&(!binding.actorId||['GUEST','UNVERIFIED','DISABLED'].includes(binding.role))
      const identity=tool.name==='account.context'
      const directorProcedure=tool.name==='director.case'&&directorKind(text.operation)==='procedure'
      const publicIdentity=identity&&['GUEST','VISITOR','UNVERIFIED','DISABLED'].includes(binding.role)
      const isPublic=publicTools.has(tool.name)||libraryPublic||publicIdentity||directorProcedure
      if(publicTools.has(tool.name)&&!(semantic?.aiSelections?.has(text.operation)||semantic?.aiIndexSelections?.has(sourceIndex))&&campusHasUnknownPublicTarget(text.operation)){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      const meetingKind=tool.name==='meetings.schedule'?meetingKindForQuestion(text.operation):undefined
      const meetingsProgramme=Boolean(meetingKind&&(named.length||/(?:هالبرنامج|هذا البرنامج|البرنامج الحالي|البرنامج المحدد|برنامجي)/.test(text.operation)))
      // Personal tickets/invites are never narrowed by the UI's current
      // programme or another person's record. Library uses publication
      // programme as a filter, not a student's enrolment entitlement.
      const agenda=tool.name==='today.tasks'
      const semanticScope=semantic?.indexToolScopes?.get(sourceIndex+':'+tool.name)
      if(semanticScope==='public'&&!publicTools.has(tool.name)){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      if(semanticScope&&semanticScope!=='public'&&publicTools.has(tool.name)){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      // An explicitly other programme («برنامجي الثاني») is not the
      // selected programme and not the whole account: clarify, no reader.
      if(agenda&&!named.length&&/(?:برنامجي|هذا البرنامج|البرنامج)\s+(?:الثاني|الثانيه|الاخر)(?=\s|$)/.test(text.operation)){
        immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}
      }
      // AI already selected today.tasks for this clause. A this-programme
      // reference in it (including attached forms such as «بهذا البرنامج»,
      // which the standalone-agenda suffix grammar does not recognise)
      // scopes the reader to the explicitly selected programme: the
      // registry then denies an unowned programme instead of silently
      // falling back to the whole account agenda, and an owned programme
      // reader stays restricted to that programme.
      const programmeAgenda=agenda&&semanticScope!=='account'&&(semanticScope==='programme'||named.length>0||agendaUsesProgramme(text.operation)||agendaUsesProgramme(query.question,previous?[previous]:[])||
        /(?:^|\s)(?:في |ضمن |على |[بل])?(?:للبرنامج|هالبرنامج|هذا البرنامج|هادا البرنامج|البرنامج الحالي|البرنامج المحدد|البرنامج المختار|البرنامج|برنامجي)(?!\s+(?:الثاني|الثانيه|الاخر))(?=\s|$)/.test(text.operation))
      const transcriptAccount=tool.name==='academic-record.transcript'&&/كل برامجي|جميع برامجي|السجل بالكامل|سجلي الكامل|سجل كل البرامج/.test(text.operation)
      const identitySymbols=identity?projectCampusLanguage(text.operation).parts.flatMap(part=>part.symbols):[]
      const identityProgramme=identity&&(named.length>0||/(?:برنامجي|هذا البرنامج|البرنامج المحدد)/.test(text.operation)||identitySymbols.includes('DURATION')&&identitySymbols.includes('STUDY'))
      const accountOnly=semanticScope==='account'||directorProcedure||identity&&!identityProgramme||transcriptAccount||tool.name==='support.status'||tool.name==='admin.transactions'||meetingKind==='personal'||meetingKind==='all'&&!meetingsProgramme||agenda&&!programmeAgenda
      if(accountOnly&&(named.length||meetingKind==='personal'&&meetingsProgramme)){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      const staffScope=tool.name==='supervisor.students'
      if(tool.name==='reviews.status'&&context.role!=='STUDENT'){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      const explicitStaffProgram=staffScope&&(named.length>0||/برنامجي|لهذا البرنامج|بالبرنامج|في البرنامج/.test(text.operation)||!!query.programId)
      const priorDirectorReferences=tool.name==='director.case'&&!directorProcedure&&directorPrevious&&!named.length
        ?campusProgramReferences(directorPrevious,[...owned,...staffPrograms]):[]
      const priorDirectorTargets=priorDirectorReferences.flatMap(r=>r.kind==='resolved'?r.targets:[])
      if(priorDirectorReferences.some(r=>r.kind==='unresolved')||new Set(priorDirectorTargets.map(p=>p.id)).size>1){
        immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}
      }
      const target=staffScope
        ? explicitStaffProgram?named[0]?.id??query.programId??(staffPrograms.length===1?staffPrograms[0].id:undefined):undefined
        : accountOnly?undefined:named[0]?.id??priorDirectorTargets[0]?.id??query.programId??(!isPublic&&!isLibrary&&(!meetingKind||meetingsProgramme||meetingKind==='advisor')&&owned.length===1?owned[0].id:undefined)
      if(staffScope&&explicitStaffProgram&&(!target||campusSupervisorCountFields(text.operation).includes('pendingOfficeRequests'))){
        immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}
      }
      if(((programmeAgenda||meetingsProgramme||identityProgramme||semanticScope==='programme')&&!target)||!isPublic&&!accountOnly&&!isLibrary&&(!meetingKind||meetingKind==='advisor')&&!target&&owned.length>1){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      if(isLibrary&&target&&!binding.publicProgramIds.includes(target)&&!owned.some(p=>p.id===target)){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      if(publicIdentity&&target){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      if(isPublic&&!isLibrary&&target&&!binding.publicProgramIds.includes(target)){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      const scope=isLibrary
        ? registry.scope({kind:libraryPublic?'public':'account'})
        : isPublic
        ? registry.scope({kind:'public',...(target&&binding.publicProgramIds.includes(target)?{programId:target}:{})})
        : target?registry.scope({kind:'programme',programId:target}):registry.scope({kind:'account'})
      if(!scope||!isLibrary&&isPublic&&named.length>0&&!binding.publicProgramIds.includes(named[0].id)){
        immediate.set(index,isPublic?'clarify':'denied');return {index,state:'clarify',operations:[]}
      }
      // No collision across target wording/qualifiers, even inside one
      // programme and tool. Digest is request-local and never leaves server.
      const targetKey=createHash('sha256').update(text.original).digest('hex')
      const operation={tool:tool.name,scope,...(tool.ordinal?{ordinal:tool.ordinal}:{}),target:targetKey}
      const programId=isLibrary?target:registry.verified(scope)?.programId
      invocations.set(JSON.stringify(operation),{operation,query:{desk:query.desk,question:text.original,...(programId?{programId}:{})},
        operationText:text.operation,tool,...((semantic?.indexToolFields?.get(sourceIndex+':'+tool.name)??semantic?.indexFields?.get(sourceIndex)??semantic?.fields?.get(text.operation))?{field:semantic?.indexToolFields?.get(sourceIndex+':'+tool.name)??semantic?.indexFields?.get(sourceIndex)??semantic?.fields?.get(text.operation)}:{})})
      operations.push(operation)
    }
    return {index,state:'resolved',operations}
  })
  return {overflow:false as const,registry,clauses,invocations,immediate,work,allowed}
}
