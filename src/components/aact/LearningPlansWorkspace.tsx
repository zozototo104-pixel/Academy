'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import type { TeachingMode, ContentPolicy, StartPolicy, PlanStatus, PlanAdministrativeDecision } from '@/lib/learning-plan-policy'
import { LearningPlanPolicyProposal, teachingModes as modes, contentPolicies as policies, type PlanPolicyProposal } from './LearningPlanPolicyProposal'
import { LearningSharedOverview } from './LearningSharedOverview'
import { LearningCohortsWorkspace, PreCohortRefundsPanel } from './LearningCohortsWorkspace'
import { LearningMaterialsWorkspace } from './LearningMaterialsWorkspace'
import { LearningLecturersWorkspace, OwnLecturerWorkspace } from './LearningLecturersWorkspace'
import { ManageCohortSupervision, OwnCohortSupervision } from './LearningCohortSupervisionWorkspace'
import { LearningAcademicWorkspace } from './LearningAcademicWorkspace'
import { LearningPermissionsTable } from './LearningPermissionsTable'

type Option = { id: string; name: string }
type Program = { id: string; titleAr: string }
type Settings = { supervisorId: string; teachingMode: TeachingMode; contentPolicy: ContentPolicy; startPolicy: StartPolicy; minimumStudents: number | null; maximumStudents: number | null; plannedStartAt: string | null }
type Plan = Settings & { policyApprovalBlockedByUse?: boolean; policyAmendments?: PlanPolicyProposal[]; lastAdministrativeDecision?: PlanAdministrativeDecision|null; deferredEnrollmentEnabled: boolean; programId: string; revision: number; status: PlanStatus; outline: string; assessmentPlan: string; program: { titleAr: string; active:boolean; registrationStatus:string; academicApproved:boolean; academicReadinessStatus:string; _count:{admissions:number;enrollments:number} }; supervisor: Option }
type Data = { plans: Plan[]; programs?: Program[]; supervisors?: Option[] }
const starts: Record<StartPolicy,string> = { IMMEDIATE: 'فوري وفق الشروط الحالية', DATE: 'بتاريخ محدد', MINIMUM: 'عند اكتمال العدد واعتماد الإدارة', MANUAL: 'بقرار الإدارة' }
const statuses: Record<PlanStatus,string> = { DRAFT: 'مسودة', SUBMITTED: 'بانتظار اعتماد الإدارة', APPROVED: 'خطة معتمدة' }
const selectClass = 'h-10 w-full min-w-0 rounded-md border border-slate-200 bg-white px-3 text-sm'
function dateInput(value: string | null | undefined) {
  if (!value) return ''
  const d = new Date(value)
  return Number.isFinite(d.getTime()) ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0,16) : ''
}

function SettingsEditor({ plan, programs, supervisors, busy, save }: { plan?: Plan; programs: Program[]; supervisors: Option[]; busy: boolean; save: (id: string, settings: Settings) => Promise<void> }) {
  const [programId,setProgramId] = useState(plan?.programId || '')
  const [supervisorId,setSupervisorId] = useState(plan?.supervisorId || '')
  const [mode,setMode] = useState<TeachingMode>(plan?.teachingMode || 'SELF_STUDY')
  const [policy,setPolicy] = useState<ContentPolicy>(plan?.contentPolicy || 'PRELOADED')
  const [start,setStart] = useState<StartPolicy>(plan?.startPolicy || 'IMMEDIATE')
  const [min,setMin] = useState(String(plan?.minimumStudents ?? ''))
  const [max,setMax] = useState(String(plan?.maximumStudents ?? ''))
  const [date,setDate] = useState(dateInput(plan?.plannedStartAt))
  const [error,setError] = useState('')
  const options = plan && !supervisors.some(s => s.id === plan.supervisorId) ? [plan.supervisor,...supervisors] : supervisors
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError('')
    const minimumStudents = start === 'MINIMUM' ? Number(min) : null
    const maximumStudents = max === '' ? null : Number(max)
    if ((minimumStudents !== null && (!Number.isInteger(minimumStudents) || minimumStudents < 1 || minimumStudents > 10000)) || (maximumStudents !== null && (!Number.isInteger(maximumStudents) || maximumStudents < 1 || maximumStudents > 10000)) || (minimumStudents !== null && maximumStudents !== null && minimumStudents > maximumStudents)) {
      setError('تحقق من أعداد الطلاب.'); return
    }
    const d = start === 'DATE' ? new Date(date) : null
    if (d && !Number.isFinite(d.getTime())) { setError('حدد تاريخًا صالحًا.'); return }
    await save(programId,{ supervisorId, teachingMode:mode, contentPolicy:policy, startPolicy:start, minimumStudents, maximumStudents, plannedStartAt:d?.toISOString() ?? null })
  }
  return <form onSubmit={submit} className="space-y-3">
    <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
      {!plan && <label className="space-y-1 text-xs font-bold">البرنامج<select required className={selectClass} value={programId} onChange={e=>setProgramId(e.target.value)}><option value="">اختر البرنامج</option>{programs.map(p=><option key={p.id} value={p.id}>{p.titleAr}</option>)}</select></label>}
      <label className="space-y-1 text-xs font-bold">المشرف<select required className={selectClass} value={supervisorId} onChange={e=>setSupervisorId(e.target.value)}><option value="">اختر المشرف</option>{options.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label className="space-y-1 text-xs font-bold">نمط التدريس<select className={selectClass} value={mode} onChange={e=>setMode(e.target.value as TeachingMode)}>{Object.entries(modes).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label className="space-y-1 text-xs font-bold">سياسة المحتوى<select className={selectClass} value={policy} onChange={e=>setPolicy(e.target.value as ContentPolicy)}>{Object.entries(policies).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label className="space-y-1 text-xs font-bold">بدء الدراسة (تخطيطي)<select className={selectClass} value={start} onChange={e=>setStart(e.target.value as StartPolicy)}>{Object.entries(starts).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      {start==='MINIMUM' && <label className="space-y-1 text-xs font-bold">الحد الأدنى<Input required type="number" min={1} max={10000} value={min} onChange={e=>setMin(e.target.value)}/></label>}
      <label className="space-y-1 text-xs font-bold">الحد الأقصى (اختياري)<Input type="number" min={1} max={10000} value={max} onChange={e=>setMax(e.target.value)}/></label>
      {start==='DATE' && <label className="space-y-1 text-xs font-bold">تاريخ البدء المتوقع (توقيت جهازك)<Input required type="datetime-local" value={date} onChange={e=>setDate(e.target.value)}/></label>}
    </fieldset>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <Button type="submit" disabled={busy || !programId || !supervisorId}>{plan?'حفظ الإعدادات':'إنشاء خطة اختيارية'}</Button>
  </form>
}
function PlanEditor({plan,admin,supervisors,busy,save,publish}: {plan:Plan;admin:boolean;supervisors:Option[];busy:boolean;save:(body:Record<string,unknown>)=>Promise<void>;publish:()=>Promise<boolean>}) {
  const [outline,setOutline]=useState(plan.outline)
  const [assessment,setAssessment]=useState(plan.assessmentPlan)
  const [settings,setSettings]=useState(false)
  const [confirmDeferred,setConfirmDeferred]=useState(false)
  const [confirmPublication,setConfirmPublication]=useState(false)
  const [administrativeAction,setAdministrativeAction]=useState<'return'|'reject'|null>(null)
  const [reason,setReason]=useState('')
  const eligiblePublication=plan.status==='APPROVED'&&plan.teachingMode!=='SELF_STUDY'&&plan.contentPolicy!=='PRELOADED'&&plan.startPolicy!=='IMMEDIATE'&&(!plan.program.active||plan.program.registrationStatus!=='OPEN')&&!plan.program._count.admissions&&!plan.program._count.enrollments
  const draft=plan.status==='DRAFT'
  const dirty=outline!==plan.outline || assessment!==plan.assessmentPlan
  const action=(action:string,body:Record<string,unknown>={})=>save({programId:plan.programId,revision:plan.revision,action,...body})
  return <div className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="break-words font-black">{plan.program.titleAr}</h3><Badge variant="outline">{statuses[plan.status]}</Badge></div>
    <div className="grid gap-2 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-2"><span>المشرف: {plan.supervisor.name}</span><span>{modes[plan.teachingMode]}</span><span>{policies[plan.contentPolicy]}</span><span>{starts[plan.startPolicy]}</span><span>العدد: {plan.minimumStudents??'—'} / {plan.maximumStudents??'—'}</span><span>الإصدار: {plan.revision}</span>{plan.plannedStartAt&&<span>{new Date(plan.plannedStartAt).toLocaleString('ar-EG')}</span>}</div>
    {plan.lastAdministrativeDecision&&<aside className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
      <p className="font-bold">آخر قرار على إصدار سابق: {plan.lastAdministrativeDecision.action==='return'?'أعيد للتعديل':'رُفض'} (إصدار {plan.lastAdministrativeDecision.previousRevision})</p>
      <p className="whitespace-pre-wrap break-words">{plan.lastAdministrativeDecision.reason}</p>
      <p className="break-words text-xs">{plan.lastAdministrativeDecision.actorName} · {new Date(plan.lastAdministrativeDecision.decidedAt).toLocaleDateString('ar-EG')}</p>
    </aside>}
    <LearningPlanPolicyProposal key={plan.policyAmendments?.[0]?.id+':'+plan.policyAmendments?.[0]?.status} admin={admin} busy={busy||dirty} revision={plan.revision} status={plan.status}
      teachingMode={plan.teachingMode} contentPolicy={plan.contentPolicy} blockedByUse={Boolean(plan.policyApprovalBlockedByUse)} proposals={plan.policyAmendments??[]} save={action}/>
    {admin&&draft&&<div><Button type="button" variant="outline" disabled={busy||dirty} onClick={()=>setSettings(v=>!v)}>{settings?'إخفاء الإعدادات':'تعديل الإعدادات'}</Button>{settings&&<div className="mt-3"><SettingsEditor plan={plan} programs={[]} supervisors={supervisors} busy={busy||dirty} save={(_,settings)=>action('settings',{settings})}/></div>}</div>}
    <label className="block space-y-1 text-sm font-bold">الخطة التدريسية والأهداف والساعات<Textarea rows={5} maxLength={20000} value={outline} disabled={!draft||busy} onChange={e=>setOutline(e.target.value)}/></label>
    <label className="block space-y-1 text-sm font-bold">خطة التقييم وفق القواعد الحالية<Textarea rows={4} maxLength={10000} value={assessment} disabled={!draft||busy} onChange={e=>setAssessment(e.target.value)}/></label>
    <div className="flex flex-wrap gap-2">
      {draft&&<Button type="button" disabled={busy||!dirty} onClick={()=>action('outline',{outline:{outline,assessmentPlan:assessment}})}>حفظ الخطة</Button>}
      {draft&&!admin&&<Button type="button" variant="outline" disabled={busy||dirty||!outline.trim()||!assessment.trim()} onClick={()=>action('submit')}>رفع للاعتماد</Button>}
      {admin&&plan.status==='SUBMITTED'&&<>
        <Button type="button" disabled={busy||!!administrativeAction} onClick={()=>action('approve')}>اعتماد الخطة التنظيمية</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={()=>{setAdministrativeAction('return');setReason('')}}>إعادة للتعديل</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={()=>{setAdministrativeAction('reject');setReason('')}}>رفض الإصدار</Button>
      </>}
      {admin&&plan.status==='APPROVED'&&<Button type="button" variant="outline" disabled={busy} onClick={()=>action('reopen')}>إعادة للمراجعة</Button>}
    </div>
    {admin&&plan.status==='SUBMITTED'&&administrativeAction&&<form className="space-y-2 rounded-lg border p-3" onSubmit={e=>{e.preventDefault();if(reason.trim()&&!busy)void action(administrativeAction,{reason:reason.trim()})}}>
      <label className="block space-y-1 text-sm font-bold">{administrativeAction==='return'?'ما التعديل المطلوب؟':'ما سبب رفض الإصدار؟'}<Textarea required maxLength={500} rows={3} disabled={busy} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <p className="text-xs">القرار يخص الإصدار {plan.revision}. تُحفظ مسودة قابلة للتعديل دون حذف الخطة أو تغيير التسجيل أو اعتماد المنهج.</p>
      <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy||!reason.trim()}>{administrativeAction==='return'?'تأكيد الإعادة':'تأكيد الرفض'}</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>{setAdministrativeAction(null);setReason('')}}>إلغاء</Button></div>
    </form>}
    <div className="space-y-2 rounded-xl border p-3">
      <p className="text-sm font-bold">التسجيل المؤجل: {plan.deferredEnrollmentEnabled?'مفعّل للتسجيلات الجديدة':'غير مفعّل — الآلية الحالية'}</p>
      <p className="text-xs leading-6 text-slate-600">اختيار إضافي للبرامج ذات البدء غير الفوري. الطالب المستوفي للرسوم ينتظر إطلاق دفعة معتمدة، دون احتساب فترة الانتظار من مدة الدراسة. التسجيلات القائمة لا تتغير.</p>
      {admin&&(plan.deferredEnrollmentEnabled||(plan.status==='APPROVED'&&plan.startPolicy!=='IMMEDIATE'))&&<div className="flex flex-wrap items-center gap-2">
        {confirmDeferred?<><Button type="button" disabled={busy} onClick={async()=>{await action('deferred',{enabled:!plan.deferredEnrollmentEnabled});setConfirmDeferred(false)}}>تأكيد {plan.deferredEnrollmentEnabled?'التعطيل':'التفعيل'}</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setConfirmDeferred(false)}>تراجع</Button></>:<Button type="button" variant="outline" disabled={busy||dirty} onClick={()=>setConfirmDeferred(true)}>{plan.deferredEnrollmentEnabled?'تعطيل التسجيل المؤجل':'تفعيل التسجيل المؤجل'}</Button>}
      </div>}
    </div>
    <div className="space-y-2 rounded-xl border p-3">
      <h4 className="font-bold text-sm">النشر والتسجيل المبكر</h4>
      <div className="grid gap-2 text-xs sm:grid-cols-2"><span>ظهور البرنامج: {plan.program.active?'منشور':'غير منشور'}</span><span>التسجيل: {plan.program.registrationStatus==='OPEN'?'مفتوح':'مغلق'}</span><span>اعتماد المنهج: {plan.program.academicApproved&&plan.program.academicReadinessStatus==='APPROVED'?'معتمد':'قيد التجهيز أو المراجعة'}</span><span>الخطة: {statuses[plan.status]}</span></div>
      <p className="text-xs leading-6 text-slate-600">يمكن نشر البرنامج الجديد ذي الخطة البشرية أو المدمجة للتقديم قبل استكمال كتبه، بشرط اعتماد الخطة واستيفاء الوصف والساعات والرسوم وقواعد القبول. يبقى اعتماد المنهج وإطلاق الدراسة إجراءين منفصلين.</p>
      {admin&&eligiblePublication&&<div className="flex flex-wrap gap-2">
        {confirmPublication?<><Button type="button" disabled={busy} onClick={async()=>{if(await publish())setConfirmPublication(false)}}>تأكيد النشر للتسجيل فقط</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setConfirmPublication(false)}>تراجع</Button></>:<Button type="button" disabled={busy||dirty} onClick={()=>setConfirmPublication(true)}>نشر البرنامج للتسجيل المبكر</Button>}
      </div>}
      {admin&&!eligiblePublication&&(!plan.program.active||plan.program.registrationStatus!=='OPEN')&&<p className="text-xs text-slate-600">يتطلب هذا الخيار خطة معتمدة ببدء مؤجل ومحتوى تدريجي، لبرنامج لم تُنشأ له طلبات أو تسجيلات سابقة.</p>}
    </div>
    <p className="text-xs leading-6 text-slate-500">الخطة التنظيمية مستقلة عن اعتماد المنهج. لا تغير آلية الذكاء أو الدرجات.</p>
  </div>
}
export function LearningPlansWorkspace({surface}:{surface:'admin'|'supervisor'}) {
  const admin=surface==='admin'
  const [data,setData]=useState<Data>({plans:[]})
  const [selected,setSelected]=useState('')
  const [creating,setCreating]=useState(false)
  const [busy,setBusy]=useState(false)
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const endpoint='/api/learning-plans'+(admin?'?options=1':'')
  const load=useCallback(async()=>{
    setLoading(true)
    try {setData(await api<Data>(endpoint));setError('')}
    catch(e){setError(e instanceof Error?e.message:'تعذر تحميل الخطط')}
    finally{setLoading(false)}
  },[endpoint])
  useEffect(()=>{
    const timer=window.setTimeout(()=>{void load()},0)
    return ()=>window.clearTimeout(timer)
  },[load])
  const [prePlanRefundProgramId, setPrePlanRefundProgramId] = useState('')
  const plan=data.plans.find(p=>p.programId===selected)
  async function save(method:'POST'|'PATCH',body:Record<string,unknown>){
    setBusy(true);setError('');setNotice('')
    try{
      await api('/api/learning-plans',{method,body:JSON.stringify(body)})
      if(method==='POST'){setSelected(String(body.programId));setCreating(false)}
      setNotice('تم الحفظ.');await load()
    }catch(e){setError(e instanceof Error?e.message:'تعذر الحفظ')}
    finally{setBusy(false)}
  }
  async function publish(){
    if(!plan)return false
    setBusy(true);setError('');setNotice('')
    try{
      await api('/api/learning-publication',{method:'POST',body:JSON.stringify({programId:plan.programId,revision:plan.revision})})
      setNotice('تم فتح التسجيل المبكر. لم يُعتمد المنهج أو تُطلق الدراسة.');await load();return true
    }catch(e){setError(e instanceof Error?e.message:'تعذر فتح التسجيل');return false}
    finally{setBusy(false)}
  }
  return <section dir="rtl" className="w-full min-w-0 space-y-4">
    <Card><CardContent className="space-y-3 p-4">
      <div className="flex flex-wrap justify-between gap-2"><div><h2 className="text-lg font-black">الخطط والدفعات الدراسية</h2><p className="text-xs leading-6 text-slate-600">تنظيم اختياري مشترك بين الإدارة والمشرف، دون استبدال العمل الحالي.</p></div><Button type="button" variant="outline" disabled={busy||loading} onClick={load}>تحديث</Button></div>
      {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {notice&&<p role="status" className="text-sm text-emerald-700">{notice}</p>}
      {loading?<p role="status">جارٍ تحميل الخطط…</p>:<div className="flex flex-wrap gap-2">
        {admin&&<Button type="button" disabled={busy} onClick={()=>{setCreating(true);setSelected('')}}>إضافة خطة لبرنامج</Button>}
        {data.plans.map(p=><Button key={p.programId} type="button" variant={selected===p.programId?'default':'outline'} disabled={busy} className="h-auto max-w-full whitespace-normal" onClick={()=>{setSelected(p.programId);setCreating(false)}}>{p.program.titleAr} — {statuses[p.status]}</Button>)}
        {!data.plans.length&&!creating&&<p className="text-sm text-slate-600">لا توجد خطط مفعّلة أو مسندة حاليًا.</p>}
      </div>}
    </CardContent></Card>
    {creating&&admin&&!loading&&<Card><CardContent className="space-y-3 p-4"><SettingsEditor programs={data.programs??[]} supervisors={data.supervisors??[]} busy={busy} save={(programId,settings)=>save('POST',{programId,settings})}/><Button type="button" variant="ghost" disabled={busy} onClick={()=>setCreating(false)}>إلغاء</Button></CardContent></Card>}
    {admin&&!plan&&!loading&&(data.programs?.length??0)>0&&<Card><CardContent className="space-y-3 p-4">
      <label className="block space-y-1 text-xs font-bold">استردادات طلاب الانتظار قبل إنشاء خطة للبرنامج
        <select className="h-10 w-full min-w-0 rounded-md border bg-white px-2 text-xs" value={prePlanRefundProgramId} onChange={e=>setPrePlanRefundProgramId(e.target.value)}>
          <option value="">اختر برنامجاً بلا خطة لمراجعة طلبات الاسترداد قبل التجهيز</option>
          {(data.programs??[]).map(p=><option key={p.id} value={p.id}>{p.titleAr}</option>)}
        </select>
      </label>
      {prePlanRefundProgramId&&<PreCohortRefundsPanel key={'preplan:'+prePlanRefundProgramId} programId={prePlanRefundProgramId}/>}
    </CardContent></Card>}
    {plan&&!creating&&<LearningSharedOverview key={'overview:'+plan.programId} programId={plan.programId} planRevision={plan.revision} sections={{
      plan:<Card><CardContent className="p-4"><PlanEditor key={plan.programId+':'+plan.revision} plan={plan} admin={admin} supervisors={data.supervisors??[]} busy={busy} save={body=>save('PATCH',body)} publish={publish}/></CardContent></Card>,
      roster:!loading&&<>
        <LearningCohortsWorkspace key={plan.programId+':'+plan.revision} programId={plan.programId} planApproved={plan.status==='APPROVED'} admin={admin}/>
        {admin&&<ManageCohortSupervision key={'supervision:'+plan.programId} programId={plan.programId} options={(data.supervisors??[]).filter(s=>s.id!==plan.supervisorId)}/>}
        <LearningLecturersWorkspace key={'lecturers:'+plan.programId} programId={plan.programId} admin={admin}/>
      </>,
      materials:!loading&&<LearningMaterialsWorkspace key={'materials:'+plan.programId+':'+plan.revision} programId={plan.programId} admin={admin}/>,
      academic:!loading&&<LearningAcademicWorkspace key={'academic:'+plan.programId+':'+plan.revision} programId={plan.programId}/>,
    }}/>}
    {!admin&&<><OwnCohortSupervision/><OwnLecturerWorkspace/></>}
    <LearningPermissionsTable />
  </section>
}
