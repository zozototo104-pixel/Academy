import { isCampusProgrammeRef, type CampusProgrammeRef } from './campus-dialogue-programme-scope'

export type CampusAssignmentState = 'all' | 'unsubmitted' | 'needs_revision'
export type CampusAssignmentParameters =
  | { service: 'assignments.list'; focus: 'list' | 'next_due'; state: CampusAssignmentState; programmeRef?: CampusProgrammeRef }
  | { service: 'assignments.list'; focus: 'due_range'; state: CampusAssignmentState; fromDay: string; toDay: string; nearestAfter: boolean; programmeRef?: CampusProgrammeRef }

export const CAMPUS_ASSIGNMENT_PARAMETER_GUIDE = {
  optional: {
    focus: ['list', 'next_due', 'due_range'],
    state: ['all', 'unsubmitted', 'needs_revision'],
    fromDay: 'YYYY-MM-DD, due_range only',
    toDay: 'YYYY-MM-DD, due_range only',
    nearestAfter: [true, false],
    programmeRef: ['selected', 'named', 'prior', 'only'],
  },
  constraints: 'Omit parameters for an ordinary list. If parameters are supplied, focus and state are required; list requires state all; programmeRef is required only for scope programme, forbidden for account. due_range requires fromDay, toDay and nearestAfter, with explicit dates in the current text. Set nearestAfter only if requested. No date fields with list/next_due.',
} as const

const states = new Set(['all','unsubmitted','needs_revision'])
function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(value + 'T00:00:00Z')
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === value
}

function normalizeDateText(s: string) {
  return s.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) - (c.charCodeAt(0) >= 0x6f0 ? 0x6f0 : 0x660)))
    .replace(/[\u064B-\u065F\u0670]/g,'').replace(/[أإآ]/g,'ا').replace(/ـ/g,'')
}
const months: Record<string,number> = {
  'يناير':1,'كانون الثاني':1,'فبراير':2,'شباط':2,'مارس':3,'اذار':3,'ابريل':4,'نيسان':4,'مايو':5,'ايار':5,
  'يونيو':6,'حزيران':6,'يوليو':7,'تموز':7,'اغسطس':8,'اب':8,'سبتمبر':9,'ايلول':9,'اكتوبر':10,'تشرين الاول':10,
  'نوفمبر':11,'تشرين الثاني':11,'ديسمبر':12,'كانون الاول':12,
}
function iso(y: string, m: string|number, d: string) {
  const value = y + '-' + String(m).padStart(2,'0') + '-' + String(d).padStart(2,'0')
  return validDay(value) ? value : undefined
}

// Only an explicit date window is taken from prose. Relative or ambiguous
// requests stay with the existing general list / clarification path.
export function explicitAssignmentWindow(text: string): {fromDay:string;toDay:string}|undefined {
  const t=normalizeDateText(text)
  const range = /(?<!\d)(?:من\s+)?(\d{1,2})(?!\d)\s*(?:الى|لغاية|حتى|[-–]|ل)\s*(\d{1,2})(?!\d)\s+([\p{L}]+(?:\s+[\p{L}]+)?)\s+(\d{4})(?!\d)/gu
  const candidates:{fromDay:string;toDay:string}[]=[]
  for(const m of t.matchAll(range)){
    const month=months[m[3].trim()]
    const fromDay=month?iso(m[4],month,m[1]):undefined, toDay=month?iso(m[4],month,m[2]):undefined
    if(fromDay&&toDay&&fromDay<=toDay)candidates.push({fromDay,toDay})
  }
  const explicit=/(?<!\d)(\d{4}-\d{2}-\d{2})\s*(?:الى|لغاية|حتى|[-–]|ل)\s*(\d{4}-\d{2}-\d{2})(?!\d)/g
  for(const m of t.matchAll(explicit)) if(validDay(m[1])&&validDay(m[2])&&m[1]<=m[2]) candidates.push({fromDay:m[1],toDay:m[2]})
  const separate=/(?<!\d)(\d{1,2})\/(\d{1,2})\/(\d{4})\s*(?:الى|لغاية|حتى|[-–]|ل)\s*(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/g
  for(const m of t.matchAll(separate)){
    const fromDay=iso(m[3],m[2],m[1]),toDay=iso(m[6],m[5],m[4])
    if(fromDay&&toDay&&fromDay<=toDay)candidates.push({fromDay,toDay})
  }
  const unique=[...new Map(candidates.map(c=>[JSON.stringify(c),c])).values()]
  return unique.length===1?unique[0]:undefined
}

function requestsNearestAfter(text:string){
  const normalized=normalizeDateText(text)
  return /(?:اقرب|التالي|القادم|اللاحق|next|nearest)/iu.test(normalized) &&
    /(?:بعد|after)/iu.test(normalized)
}

// An omitted model projection for an explicit, unambiguous date window must
// not expand into the ordinary raw list. The reader already has the bound
// account/programme, and only actual stated dates govern this projection.
export function assignmentWindowFromText(text:string):CampusAssignmentParameters|undefined{
  const normalized=normalizeDateText(text)
  if(!/(?:واجب|تكليف|assignment)/iu.test(normalized))return undefined
  const stated=explicitAssignmentWindow(text)
  if(!stated)return undefined
  const state:CampusAssignmentState=/(?:لم اسلم|ما سلمت|غير المسل(?:مه|مة)|لم تسلم|unsubmitted)/iu.test(normalized)
    ?'unsubmitted':/(?:طلب تعديل|يحتاج تعديل|needs revision)/iu.test(normalized)?'needs_revision':'all'
  return {service:'assignments.list',focus:'due_range',state,...stated,nearestAfter:requestsNearestAfter(text)}
}

export function parseCampusAssignmentParameters(role:string,scope:unknown,value:unknown,operationText:string):CampusAssignmentParameters|undefined{
  if(role!=='STUDENT'||(scope!=='account'&&scope!=='programme')||!value||typeof value!=='object'||Array.isArray(value))return undefined
  if(Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)return undefined
  const v=value as Record<string,unknown>
  const withRef=scope==='programme'
  if(withRef&&!isCampusProgrammeRef(v.programmeRef))return undefined
  const ref=withRef?{programmeRef:v.programmeRef as CampusProgrammeRef}:{}
  const keys=['focus','state',...(withRef?['programmeRef']:[])]
  if(typeof v.state!=='string'||!states.has(v.state))return undefined
  const state=v.state as CampusAssignmentState
  if(v.focus==='list'||v.focus==='next_due'){
    if(Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k))||(v.focus==='list'&&state!=='all'))return undefined
    const explicit=assignmentWindowFromText(operationText)
    if(explicit?.focus==='due_range')return {...explicit,state:explicit.state!=='all'?explicit.state:state,...ref}
    return {service:'assignments.list',focus:v.focus,state,...ref}
  }
  if(v.focus!=='due_range')return undefined
  const all=[...keys,'fromDay','toDay','nearestAfter']
  if(Object.keys(v).length!==all.length||!all.every(k=>Object.hasOwn(v,k))||
    !validDay(v.fromDay)||!validDay(v.toDay)||v.fromDay>v.toDay||typeof v.nearestAfter!=='boolean')return undefined
  const stated=explicitAssignmentWindow(operationText)
  if(!stated||stated.fromDay!==v.fromDay||stated.toDay!==v.toDay)return undefined
  const grounded=assignmentWindowFromText(operationText)
  const resolvedState=grounded?.state&&grounded.state!=='all'?grounded.state:state
  return {service:'assignments.list',focus:'due_range',state:resolvedState,fromDay:v.fromDay,toDay:v.toDay,nearestAfter:requestsNearestAfter(operationText),...ref}
}
export type AssignmentProjectionRow=Readonly<{
  programTitle:string;title:string|null;semester:number;opensAt:string|null;dueAt:string|null;
  submissionStatus:'NO_SUBMISSION'|'SUBMITTED'|'GRADED'|'NEEDS_REVISION'|'UNKNOWN'
}>
export type AssignmentProjection=Readonly<{
  focus:'next_due'|'due_range';state:CampusAssignmentState;fromDay:string;toDay:string|null;referenceAt:string;
  complete:boolean;matchCount:number;matches:readonly AssignmentProjectionRow[];matchesTruncated:boolean;
  nearest:readonly AssignmentProjectionRow[];nearestTruncated:boolean;nearestAfter:boolean
}>
const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Gaza',year:'numeric',month:'2-digit',day:'2-digit'})
export function gazaDay(instant:Date):string|undefined{
  if(!Number.isFinite(instant.getTime()))return undefined
  const p=Object.fromEntries(dayFormat.formatToParts(instant).map(v=>[v.type,v.value]))
  const day=p.year+'-'+p.month+'-'+p.day
  return validDay(day)?day:undefined
}
function matchesState(row:AssignmentProjectionRow,state:CampusAssignmentState) {
  if(state==='all')return true
  if(row.submissionStatus==='UNKNOWN')return undefined
  return row.submissionStatus===(state==='unsubmitted'?'NO_SUBMISSION':'NEEDS_REVISION')
}
export function projectAssignments(rows:readonly AssignmentProjectionRow[],parameters:CampusAssignmentParameters,referenceAt:string,limit=20):AssignmentProjection|undefined{
  const reference=new Date(referenceAt), referenceDay=gazaDay(reference)
  if(parameters.focus==='list'||!referenceDay)return undefined
  const fromDay=parameters.focus==='due_range'?parameters.fromDay:referenceDay
  const toDay=parameters.focus==='due_range'?parameters.toDay:null
  const nearestAfter=parameters.focus==='due_range'&&parameters.nearestAfter
  let complete=true
  const eligible:{row:AssignmentProjectionRow;day:string;time:number}[]=[]
  for(const row of rows){
    const match=matchesState(row,parameters.state)
    if(match===false)continue
    if(match===undefined||!row.title||!row.dueAt){complete=false;continue}
    const instant=new Date(row.dueAt),day=gazaDay(instant)
    if(!day){complete=false;continue}
    eligible.push({row,day,time:instant.getTime()})
  }
  eligible.sort((a,b)=>a.time-b.time||a.row.programTitle.localeCompare(b.row.programTitle)||String(a.row.title).localeCompare(String(b.row.title)))
  const included=eligible.filter(x=>x.day>=fromDay&&(!toDay||x.day<=toDay)&&
    (parameters.focus!=='next_due'||x.time>=reference.getTime()))
  const matched=parameters.focus==='next_due'?included.filter(x=>x.time===included[0]?.time):included
  // For an incomplete source don't claim a global absence or closest date. The
  // visible result may still help, but the rendering must label it as visible.
  const later=nearestAfter&&toDay&&!matched.length?eligible.filter(x=>x.day>toDay):[]
  const nearest=later.filter(x=>x.time===later[0]?.time)
  return {focus:parameters.focus,state:parameters.state,fromDay,toDay,referenceAt:reference.toISOString(),complete,matchCount:matched.length,matches:matched.slice(0,limit).map(x=>x.row),matchesTruncated:matched.length>limit,nearest:nearest.slice(0,limit).map(x=>x.row),nearestTruncated:nearest.length>limit,nearestAfter}
}
