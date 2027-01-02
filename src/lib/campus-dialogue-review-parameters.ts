import type { CampusStudentReviewFamily, CampusStudentReviewTarget } from './campus-review-target'
import type { CampusBoundScope } from './campus-read-binding'

type ReviewPurpose = 'status'|'list'|'count'
type ProgrammeRef = 'selected'|'named'|'prior'|'only'
type ReviewSemester = 'any'|1|2|3|null
type ReviewState = NonNullable<CampusStudentReviewTarget['state']>
export type CampusReviewParameters = Readonly<{
  scope:'account'|'programme'
  programmeRef?:ProgrammeRef
  /** Server-only arguments for the existing canonical reader. */
  target:CampusStudentReviewTarget
}>

const states = {
  reopen:['PENDING','APPROVED','REJECTED','ARCHIVED'],
  extension:['PENDING','APPROVED','REJECTED'],
  'unit-grade':['PENDING','REVIEWED'],
  'final-grade':['PENDING','REVIEWED'],
  proof:['PENDING','ACCEPTED','REJECTED'],
} as const satisfies Record<CampusStudentReviewFamily,readonly ReviewState[]>
const semesters = {
  reopen:['any',1,2],
  extension:['any',1,2,null],
  'unit-grade':['any',1,2],
  'final-grade':['any',1,2,3],
  proof:['any'],
} as const satisfies Record<CampusStudentReviewFamily,readonly ReviewSemester[]>

export const CAMPUS_REVIEW_PARAMETER_GUIDE = {
  family:Object.keys(states),
  purpose:['status','list','count'],
  target:{status:'unique',list:'family',count:'family'},
  semester:semesters,
  state:states,
  programmeRef:['selected','named','prior','only'],
  constraints:'status only means unique matching request; no state filter for status. Explicit record, unit, attempt, invoice or proof identifier requires a dedicated official source or clarification. Semester 3 means comprehensive final-programme exam only; null means whole-programme extension and requires programme scope. No action or arbitrary ID.',
} as const

const isRecord=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&
  (Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null)
const isProgrammeRef=(value:unknown):value is ProgrammeRef=>['selected','named','prior','only'].includes(value as string)

/** Closed understanding-stage decoder. No database or session data is read
 * here. The model may choose a family, scope, purpose and supported semester,
 * never an ID, grade, decision, record state mutation or guessed target.
 * Missing/unsupported parameters require model repair/clarification, never a
 * broader fallback. Current owner authorization follows in the canonical
 * registry and readCampusStudentReviewTarget. */
export function parseCampusReviewParameters(role:string,scope:unknown,value:unknown):CampusReviewParameters|undefined{
  if(role!=='STUDENT'||scope!=='account'&&scope!=='programme'||!isRecord(value))return undefined
  const required=['family','purpose','target','semester',...(scope==='programme'?['programmeRef']:[])]
  if(!required.every(k=>Object.hasOwn(value,k))||Object.keys(value).some(k=>!required.includes(k)&&k!=='state'))return undefined
  if(typeof value.family!=='string'||!Object.hasOwn(states,value.family))return undefined
  const family=value.family as CampusStudentReviewFamily
  const purpose=value.purpose as ReviewPurpose
  if(!['status','list','count'].includes(purpose)||value.target!==(purpose==='status'?'unique':'family'))return undefined
  if(!(semesters[family] as readonly unknown[]).includes(value.semester)||
      value.semester===null&&scope!=='programme')return undefined
  if(scope==='programme'&&!isProgrammeRef(value.programmeRef))return undefined
  if(Object.hasOwn(value,'state')&&(purpose==='status'||!(states[family] as readonly unknown[]).includes(value.state)))return undefined
  const semester=value.semester as ReviewSemester
  const target:CampusStudentReviewTarget={
    family,
    ...(semester!=='any'?{semester}:{}),
    ...(purpose==='count'?{count:true}:{}),
    ...(purpose!=='status'?{collection:true}:{}),
    ...(Object.hasOwn(value,'state')?{state:value.state as ReviewState}:{}),
  }
  return {scope,...(scope==='programme'?{programmeRef:value.programmeRef as ProgrammeRef}:{}),target}
}

/** Called only after the same server programme-reference resolver and
 * request registry used for the other official reads. The programmeId
 * must be the resolved server ID, not any model/client assertion. Scope
 * must come from registry.verified(), never from model JSON. Even after
 * this check the official reader revalidates current actor and the
 * enrollment/payment predicates and source snapshot. */
export function bindCampusReviewTarget(parameters:CampusReviewParameters,scope:CampusBoundScope,programmeId?:string):
  {status:'allowed';target:CampusStudentReviewTarget}|{status:'denied'|'clarify'} {
  if(scope.role!=='STUDENT'||!scope.actorId||scope.kind==='public')return {status:'denied'}
  if(scope.kind!==parameters.scope)return {status:'clarify'}
  if(scope.kind==='programme'){
    if(!programmeId||programmeId!==scope.programId)return {status:'clarify'}
    if(parameters.target.family==='proof'?!scope.enrollmentIds.length&&!scope.admissionIds.length:!scope.enrollmentIds.length)return {status:'denied'}
  }else if(programmeId!==undefined||scope.programId!==undefined)return {status:'clarify'}
  return {status:'allowed',target:parameters.target}
}
