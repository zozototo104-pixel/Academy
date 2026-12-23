import {campusFinanceFocus} from './campus-intents'
import {createHash} from 'node:crypto'
import {campusRequestSegmentText,campusRequestSegments,type CampusRequestSegment} from './campus-request-plan'
import {campusProgramReferences} from './campus-program-targets'
import {CAMPUS_TOOL_NAMES,resolveCampusClauseTools,type CampusToolCall,type CampusToolName} from './campus-agent'
import {createCampusReadRegistry,type CampusReadBinding} from './campus-read-binding'
import type {CampusContext} from './campus-context'
import type {Question} from './campus-talk'
import type {CampusClauseRead,CampusSourceOperation} from './campus-clause-source'

const allowed=new Set<string>(CAMPUS_TOOL_NAMES)
// This is the initial source-bound migration, not a second staff or AI
// engine. Later reader groups join after implementing the same contract.
const boundPilot=new Set<CampusToolName>(['admissions.status','finance.invoices','finance.installments','scholarships.status',
  'scholarships.offers','programs.catalog','admissions.application_help','support.access_help','program.progress','program.units',
  'assignments.list','certificates.status','supervisor.notes','lectures.schedule','thesis.status'])
const publicTools=new Set<CampusToolName>(['scholarships.offers','programs.catalog','admissions.application_help','support.access_help'])
const localOperations:Record<string,CampusToolName>={
  'admissions:status':'admissions.status','admissions:cohort-launch':'admissions.cohort_launch',
  'admissions:application-guidance':'admissions.application_help','support:access-guidance':'support.access_help',
  'support:status':'support.status','finance:invoice':'finance.invoices','finance:installments':'finance.installments',
  'scholarships:status':'scholarships.status','scholarships:offers':'scholarships.offers','lectures:schedule':'lectures.schedule',
  'program:progress':'program.progress','program:units':'program.units','training:plan':'training.plan','academic-record:transcript':'academic-record.transcript',
}
export type CampusOrderedInvocation={operation:CampusSourceOperation;query:Question;operationText:string;tool:CampusToolCall}
export function planCampusOrderedRequest(query:Question,context:CampusContext,binding:CampusReadBinding|undefined,deadlineMs:number){
  if(!binding||context.role!==binding.role)return undefined
  const owned=context.programs??[]
  const published=context.cards.filter(c=>c.label==='فتح طلب الالتحاق'&&c.programId&&c.href.startsWith('/apply?program='))
    .map(c=>({id:c.programId!,title:c.title}))
  const names=[...new Set([...owned,...published].map(p=>p.title))]
  const lookup=(text:string):CampusToolCall[]=>{
    const tools=resolveCampusClauseTools({...query,question:text},{desk:query.desk,intent:'unknown',answer:'',actions:[]},context.role??null)
    const focus=context.role==='STUDENT'?campusFinanceFocus(text,undefined,false):undefined
    // Same official finance intent policy as the existing single query;
    // only a positively resolved finance focus can supply a missing tool.
    if(!tools.length&&focus&&focus!=='clarify')return [{name:focus==='installments'?'finance.installments':'finance.invoices'}]
    return tools
  }
  const segments=campusRequestSegments(query.question,undefined,{protectedNames:names,resolveOperation:text=>{
    const tools=lookup(text)
    if(tools.length!==1)return undefined
    const name=tools[0].name
    return {topic:name.split('.')[0],operation:name,evidence:'server-operation'}
  }}).segments
  if(!segments.length)return undefined
  // Bound all positions, including excluded ones, before any read.
  if(segments.length>12)return {overflow:true as const}
  const toolsFor=(segment:CampusRequestSegment,operationText:string):CampusToolCall[]=>{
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
    return {segment,text,tools:segment.state==='resolved'?toolsFor(segment,text.operation):[]}
  })
  // Keep established routes intact until each official reader actually
  // intersects these frozen records. Never pretend that a new registry
  // alone makes an unmodified source bound.
  const hasPilot=work.some(w=>w.tools.some(t=>boundPilot.has(t.name)))
  const hasUnbound=work.some(w=>w.tools.some(t=>!boundPilot.has(t.name)))
  if(hasUnbound&&!hasPilot)return undefined
  if(segments.length===1&&!hasPilot&&segments[0].state!=='excluded')return undefined
  // Staff's aggregate finance is not the student's own invoice ledger.
  if((context.role==='ADMIN'||context.role==='SUPERVISOR')&&work.some(w=>w.tools.some(t=>t.name.startsWith('finance.'))))return undefined
  const registry=createCampusReadRegistry(binding,{deadlineMs})
  const invocations=new Map<string,CampusOrderedInvocation>()
  const immediate=new Map<number,'clarify'|'denied'|'unavailable'|'excluded'>()
  const clauses:CampusClauseRead[]=work.map(({segment,text,tools})=>{
    const index=segment.index+1
    if(segment.state==='excluded'){immediate.set(index,'excluded');return {index,state:'excluded',operations:[]}}
    if(segment.state!=='resolved'||!tools.length){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
    if(tools.some(t=>!boundPilot.has(t.name))){
      immediate.set(index,'unavailable');return {index,state:'clarify',operations:[]}
    }
    const references=campusProgramReferences(text.original,[...owned,...published])
    const named=references.flatMap(r=>r.kind==='resolved'&&r.targets.length===1?r.targets:[])
    if(references.some(r=>r.kind==='unresolved'||r.targets.length!==1)||new Set(named.map(p=>p.id)).size>1){
      immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}
    }
    const operations:CampusSourceOperation[]=[]
    for(const tool of tools){
      const isPublic=publicTools.has(tool.name)
      const target=named[0]?.id??query.programId??(!isPublic&&owned.length===1?owned[0].id:undefined)
      if(!isPublic&&!target&&owned.length>1){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      if(isPublic&&target&&!binding.publicProgramIds.includes(target)){immediate.set(index,'clarify');return {index,state:'clarify',operations:[]}}
      const scope=isPublic
        ? registry.scope({kind:'public',...(target&&binding.publicProgramIds.includes(target)?{programId:target}:{})})
        : target?registry.scope({kind:'programme',programId:target}):registry.scope({kind:'account'})
      if(!scope||isPublic&&named.length>0&&!binding.publicProgramIds.includes(named[0].id)){
        immediate.set(index,isPublic?'clarify':'denied');return {index,state:'clarify',operations:[]}
      }
      // No collision across target wording/qualifiers, even inside one
      // programme and tool. Digest is request-local and never leaves server.
      const targetKey=createHash('sha256').update(text.original).digest('hex')
      const operation={tool:tool.name,scope,...(tool.ordinal?{ordinal:tool.ordinal}:{}),target:targetKey}
      const programId=registry.verified(scope)?.programId
      invocations.set(JSON.stringify(operation),{operation,query:{desk:query.desk,question:text.original,...(programId?{programId}:{})},
        operationText:text.operation,tool})
      operations.push(operation)
    }
    return {index,state:'resolved',operations}
  })
  return {overflow:false as const,registry,clauses,invocations,immediate,work,allowed}
}
