export const overviewActions = {
  LEARNING_COHORT_SUPERVISION_CHANGED:'تغيير تكليف مشرف الدفعة',
  LEARNING_PLAN_POLICY_PROPOSED:'اقتراح سياسة التدريس',LEARNING_PLAN_POLICY_APPROVED:'اعتماد سياسة التدريس',LEARNING_PLAN_POLICY_RETURNED:'إعادة اقتراح السياسة',LEARNING_PLAN_POLICY_REJECTED:'رفض اقتراح السياسة',
  LEARNING_COHORT_LECTURER_PROPOSAL_PROPOSED:'اقتراح محاضر للدفعة', LEARNING_COHORT_LECTURER_PROPOSAL_APPROVED:'اعتماد محاضر للدفعة', LEARNING_COHORT_LECTURER_PROPOSAL_RETURNED:'إعادة اقتراح المحاضر', LEARNING_COHORT_LECTURER_PROPOSAL_REJECTED:'رفض اقتراح المحاضر',
  LEARNING_PLAN_CREATED:'إنشاء الخطة', LEARNING_PLAN_UPDATED:'تعديل الخطة', LEARNING_REGISTRATION_PUBLISHED:'نشر التسجيل',
  LEARNING_PLAN_APPROVED:'اعتماد إصدار الخطة', LEARNING_PLAN_RETURNED:'إعادة إصدار الخطة للتعديل', LEARNING_PLAN_REJECTED:'رفض إصدار الخطة',
  LEARNING_DEFERRED_ENROLLMENT_CHANGED:'تغيير التسجيل المؤجل', LEARNING_LECTURER_ASSIGNED:'تكليف محاضر', LEARNING_LECTURER_REVOKED:'إلغاء تكليف محاضر',
  LEARNING_COHORT_CREATED:'إنشاء الدفعة', LEARNING_COHORT_UPDATED:'تحديث الدفعة', LEARNING_COHORT_ACTIVATED:'إطلاق الدراسة',
  LEARNING_COHORT_START_RECOMMENDED:'التوصية بموعد بدء الدفعة', LEARNING_COHORT_START_APPROVED:'اعتماد موعد بدء الدفعة',
  LEARNING_COHORT_AMENDMENT_PROPOSED:'اقتراح تعديل الدفعة', LEARNING_COHORT_AMENDMENT_APPROVED:'اعتماد الاقتراح', LEARNING_COHORT_AMENDMENT_REJECTED:'رفض الاقتراح', LEARNING_COHORT_AMENDMENT_RETURNED:'إعادة الاقتراح',
  LEARNING_TEACHING_RECOMMEND:'التوصية بجاهزية اللقاء', LEARNING_TEACHING_APPROVE:'اعتماد جاهزية اللقاء',
  LEARNING_MATERIAL_CREATED:'إنشاء متطلب مادة', LEARNING_MATERIAL_UPDATED:'تعديل المادة',
  LECTURE_SESSION_CREATED:'جدولة اللقاء', LECTURE_SESSION_POSTPONED:'تأجيل اللقاء', LECTURE_SESSION_CANCELLED:'إلغاء اللقاء', LECTURE_SESSION_UPDATED:'تعديل اللقاء', LECTURE_SESSION_LECTURER_CHANGED:'تغيير محاضر اللقاء',
} as const
export type OverviewAction = keyof typeof overviewActions
export const decisionActions = [
  'LEARNING_PLAN_APPROVED','LEARNING_PLAN_RETURNED','LEARNING_PLAN_REJECTED',
  'LEARNING_PLAN_POLICY_PROPOSED','LEARNING_PLAN_POLICY_APPROVED','LEARNING_PLAN_POLICY_RETURNED','LEARNING_PLAN_POLICY_REJECTED',
  'LEARNING_COHORT_AMENDMENT_PROPOSED','LEARNING_COHORT_AMENDMENT_APPROVED','LEARNING_COHORT_AMENDMENT_REJECTED','LEARNING_COHORT_AMENDMENT_RETURNED',
  'LEARNING_COHORT_LECTURER_PROPOSAL_PROPOSED','LEARNING_COHORT_LECTURER_PROPOSAL_APPROVED','LEARNING_COHORT_LECTURER_PROPOSAL_RETURNED','LEARNING_COHORT_LECTURER_PROPOSAL_REJECTED',
  'LEARNING_COHORT_START_RECOMMENDED','LEARNING_COHORT_START_APPROVED',
  'LEARNING_TEACHING_RECOMMEND','LEARNING_TEACHING_APPROVE','LEARNING_COHORT_ACTIVATED',
] as const satisfies readonly OverviewAction[]
export function isOverviewAction(value:string):value is OverviewAction {return Object.hasOwn(overviewActions,value)}
export function overviewPlanScope(actor:{id:string;role:string},programId:string) {
  if(actor.role==='ADMIN')return {programId}
  if(actor.role==='SUPERVISOR')return {programId,supervisorId:actor.id}
  return null
}
const dayMs=86400000
function utcDay(s:string|null) {
  if(s===null||s==='')return null
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw Error('FILTER')
  const d=new Date(s+'T00:00:00.000Z')
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==s||d.getUTCFullYear()<2000||d.getUTCFullYear()>9998)throw Error('FILTER')
  return d
}
export function overviewQuery(params:URLSearchParams){
  const programId=params.get('programId')?.trim()||'',cohortId=params.get('cohortId')?.trim()||null
  const action=params.get('action')||null
  const kind=params.get('kind')
  if(kind!==null&&kind!=='decisions')throw Error('FILTER')
  if(kind==='decisions'&&action&&!(decisionActions as readonly string[]).includes(action))throw Error('FILTER')
  const from=utcDay(params.get('from')),until=utcDay(params.get('until'))
  const stamp=params.get('beforeTime'),id=params.get('beforeId')
  if(!programId||programId.length>100||(cohortId&&cohortId.length>100)||(action&&!isOverviewAction(action))||(from&&until&&from>until)||((stamp===null)!==(id===null))||(id!==null&&(!id||id.length>100)))throw Error('FILTER')
  let before:null|{at:Date;id:string}=null
  if(stamp!==null){
    const at=new Date(stamp)
    if(!Number.isFinite(at.getTime())||at.toISOString()!==stamp||!id)throw Error('FILTER')
    before={at,id}
  }
  return {programId,cohortId,action,kind,from,until:until&&new Date(until.getTime()+dayMs),before}
}
const statuses=new Set(['DRAFT','SUBMITTED','APPROVED','COLLECTING','RECOMMENDED','SCHEDULE_APPROVED','CANCELLED','EXPECTED','RECEIVED','CONFIRMED','SCHEDULED','ENDED','RESCHEDULED','LIVE','OPEN','CLOSED'])
const changes:Record<string,string>={settings:'الإعدادات',outline:'نص الخطة',submit:'رفع للاعتماد',approve:'اعتماد',reopen:'إعادة للمراجعة',recommend:'توصية',cancel:'إلغاء',postpone:'تأجيل',refresh:'تحديث الشروط',add:'إضافة عضو',remove:'سحب عضو',addWaiting:'ضم منتظر',removeWaiting:'سحب منتظر',assignIntake:'تكليف بتسليم المادة',clearIntake:'سحب تكليف تسليم المادة',receive:'استلام المادة',confirm:'تأكيد الاستلام',release:'إتاحة المادة',withdraw:'سحب الإتاحة',reschedule:'تعديل الموعد'}
function record(v:unknown):Record<string,unknown>{return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{}}
function safeTime(v:unknown){return typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)?v:null}
function safeReason(v:unknown){
  if(typeof v!=='string'||!v.trim()||v.length>1000)return null
  // Defensive display of staff-authored reasons: withhold credential-like content rather than echo it.
  return /https?:|www\.|@|sk[-_]|gh[pousr]_|bearer\s|token\s*[:=]|pass(word|code)\s*[:=]|secret\s*[:=]|[A-Za-z0-9_\-]{30,}/i.test(v)?null:v.trim()
}
export function safeAuditProjection(action:OverviewAction,raw:string|null){
  let r:Record<string,unknown>={}
  try{r=record(JSON.parse(raw||'{}'))}catch{/* Malformed historical event: never surface raw text. */}
  const previous:string[]=[],next:string[]=[]
  const add=(target:string[],name:string,value:unknown)=>{if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)target.push(name+': '+value)}
  add(previous,'الإصدار',r.previousRevision); add(next,'الإصدار',r.nextRevision??r.revision)
  if(typeof r.previousStatus==='string'&&statuses.has(r.previousStatus))previous.push(r.previousStatus)
  const returnedPlan=action==='LEARNING_PLAN_RETURNED'
  const rejectedPlan=action==='LEARNING_PLAN_REJECTED'
  const planDecision=returnedPlan||rejectedPlan||action==='LEARNING_PLAN_APPROVED'||
    (action==='LEARNING_PLAN_UPDATED'&&r.action==='approve')
  const nextStatus=planDecision?(r.nextStatus??r.status):r.status
  if(typeof nextStatus==='string'&&statuses.has(nextStatus))next.push(nextStatus)
  const scheduledStartStamp=(
    action==='LEARNING_COHORT_START_RECOMMENDED'||action==='LEARNING_COHORT_START_APPROVED'||
    (action==='LEARNING_COHORT_UPDATED'&&(r.action==='recommend'||r.action==='approve'))
  )?r.scheduledStartAt:null
  for(const [target,date] of [[previous,safeTime(r.from)],[next,safeTime(r.to??r.activatedAt??scheduledStartStamp)]] as const){if(date)target.push(date)}
  if(action.startsWith('LEARNING_COHORT_AMENDMENT_')){
    for(const [target,obj] of [[previous,record(r.before)],[next,record(r.proposed)]] as const){
      add(target,'الحد الأدنى',obj.minimumStudents);add(target,'الحد الأقصى',obj.maximumStudents)
      if(safeTime(obj.plannedStartAt))target.push(String(obj.plannedStartAt))
    }
  }
  if(action.startsWith('LEARNING_COHORT_LECTURER_PROPOSAL_')){
    if(r.previous==='PENDING')previous.push('اقتراح معلق')
    const labels={PENDING:'اقتراح معلق',APPROVED:'اعتماد التكليف',RETURNED:'إعادة للتعديل',REJECTED:'رفض الاقتراح'}
    if(typeof r.next==='string'&&Object.hasOwn(labels,r.next))next.push(labels[r.next as keyof typeof labels])
  }
  if(action.startsWith('LEARNING_PLAN_POLICY_')){
    const allowed=new Set(['SELF_STUDY','HUMAN_LED','HYBRID','PRELOADED','PROGRESSIVE','LECTURER_MATERIALS','MIXED'])
    for(const [target,obj] of [[previous,record(r.before)],[next,record(r.proposed)]] as const)
      for(const key of ['teachingMode','contentPolicy']){const v=obj[key];if(typeof v==='string'&&allowed.has(v))target.push(v)}
  }
  if(action==='LEARNING_MATERIAL_UPDATED'&&(r.action==='release'||r.action==='withdraw')){
    const addAvailability=(target:string[],released:unknown,cohortId:unknown)=>{
      if(released===null){target.push('غير متاحة');return}
      const at=safeTime(released)
      if(!at)return
      // Present the scope, never its identifier. Missing history stays unknown.
      target.push(cohortId===null?'متاحة للبرنامج':typeof cohortId==='string'&&cohortId.length?'متاحة لدفعة محددة':'متاحة',at)
    }
    addAvailability(previous,r.previousReleasedAt,r.previousReleaseCohortId)
    addAvailability(next,r.releasedAt,r.releaseCohortId)
  }
  const supervision=action==='LEARNING_COHORT_SUPERVISION_CHANGED'
  if(supervision){
    for(const [target,name] of [[previous,r.previousName],[next,r.nextName]] as const) {
      if(name===null)target.push('غير معيّن')
      else {const display=safeReason(name);if(display)target.push('المشرف: '+display)}
    }
  }
  const directCohortLifecycle=action==='LEARNING_COHORT_UPDATED'&&(r.action==='reopen'||r.action==='cancel')
  const materialIntake=action==='LEARNING_MATERIAL_UPDATED'&&(r.action==='assignIntake'||r.action==='clearIntake')
  const operation=returnedPlan?'إعادة للتعديل':rejectedPlan?'رفض الإصدار':
    typeof r.action==='string'&&Object.hasOwn(changes,r.action)?changes[r.action]:null
  return {operation,previous,next,
    reason:(returnedPlan||rejectedPlan||supervision||materialIntake||directCohortLifecycle||action.startsWith('LEARNING_COHORT_LECTURER_PROPOSAL_')||action.startsWith('LEARNING_COHORT_AMENDMENT_')||action.startsWith('LEARNING_PLAN_POLICY_'))?safeReason(r.reason):null}
}
