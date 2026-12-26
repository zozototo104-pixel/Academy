'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { api } from '@/lib/store'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import type { CohortStatus } from '@/lib/learning-cohort-policy'
import type { StartPolicy } from '@/lib/learning-plan-policy'
import { CohortFinanceStatus } from './CohortFinanceStatus'
import { CohortTeachingReadiness } from './CohortTeachingReadiness'

type Candidate = { enrollmentId: string; name: string }
type WaitingCandidate = { admissionId: string; name: string }
type ReleasedMember = { enrollmentId: string; name: string; releasedAt: string; canRequestRefund?: boolean }
type ReleasedWaiting = { admissionId: string; name: string; releasedAt: string; canRequestRefund?: boolean }
type RefundRequestRow = {
  id: string; cohortId: string; enrollmentId: string | null; admissionId: string | null
  studentName?: string | null; admissionReference?: string | null; payoutReference?: string | null
  dueCents: number; currency: string; dueBy: string | null; status: string; reason: string; createdAt: string
}
type LifecycleChange = 'POSTPONE'|'CANCEL'
const lifecycleLabels: Record<LifecycleChange,string> = { POSTPONE:'تأجيل الدفعة', CANCEL:'إلغاء الدفعة' }
const refundStatusLabels: Record<string,string> = { REQUESTED:'مسجّل بانتظار التسوية', APPROVED:'معتمد للتسوية', PAID:'تم الصرف', REJECTED:'مرفوض' }
type Amendment = { lifecycleChange?:LifecycleChange|null; previousCohortStatus?:CohortStatus|null; previousScheduledStartAt?:string|null; id:string;status:'PENDING'|'APPROVED'|'RETURNED'|'REJECTED';title:string;previousTitle:string;minimumStudents:number|null;maximumStudents:number|null;previousMinimum:number|null;previousMaximum:number|null;reason:string;proposedByName:string;createdAt:string;decidedByName:string|null;decisionReason:string|null;decidedAt:string|null;baseCohortRevision:number;basePlanRevision:number }
type HistoryPage = { page: number; pageSize: number; total: number }
type HistorySelection = { cohortId: string; refundPage: number; waitingPage: number }
type Cohort = {
  pendingLecturerProposal?:boolean; amendments?:Amendment[]
  id: string; title: string; revision: number; planRevision: number; status: CohortStatus
  startPolicy: StartPolicy; minimumStudents: number | null; maximumStudents: number | null
  plannedStartAt: string | null; scheduledStartAt: string | null; stalePlan: boolean; eligibleCount: number
  members: (Candidate & { eligible: boolean; canRequestRefund?: boolean })[]
  waiting: (WaitingCandidate & { eligible: boolean; canRequestRefund?: boolean })[]; activatedAt:string|null
  releasedMembers?: ReleasedMember[]
  releasedWaiting?: ReleasedWaiting[]
  refundRequests?: RefundRequestRow[]
  refundHistory?: HistoryPage
  waitingHistoryPage?: HistoryPage
}
type CohortData = { cohorts: Cohort[]; candidates?: Candidate[]; candidatesLimited?: boolean; waitingCandidates?: WaitingCandidate[]; deferredEnrollmentEnabled?:boolean }
type MutateResult = {
  cohort?: { id: string }
  transfer?: { targetCohortId: string; feeCents: number; feeCurrency: string; feePaymentId: string; feeInvoiceNo: string }
  deferral?: { feeCents: number; feeCurrency: string; feePaymentId: string | null; feeInvoiceNo: string | null }
  refund?: { id: string; dueCents: number; dueBy?: string; currency: string; status: string }
}
type FinanceFormState =
  | { kind: 'refund'; source:'member'|'waiting'|'releasedMember'|'releasedWaiting'; enrollmentId?: string; admissionId?: string; label: string }
  | { kind: 'transfer'; enrollmentId?: string; admissionId?: string; label: string }
  | { kind: 'defer'; enrollmentId?: string; admissionId?: string; label: string }
  | null
const statuses: Record<CohortStatus,string> = { COLLECTING: 'تجميع الطلاب', RECOMMENDED: 'موعد مقترح للاعتماد', SCHEDULE_APPROVED: 'موعد معتمد (تنظيميًا)', CANCELLED: 'ملغاة' }
const issues: Record<string,string> = { planRevision: 'مرجع الخطة غير معتمد أو قديم', inactive: 'البرنامج أو المشرف غير نشط', ineligibleRegistration: 'توجد تسجيلات غير مؤهلة', minimumStudents: 'لم يكتمل الحد الأدنى', maximumStudents: 'تم تجاوز الحد الأعلى', scheduledStartAt: 'موعد البدء غير صالح أو سابق للموعد المحدد', teachingReadiness: 'يلزم أن يوصي المشرف بجاهزية اللقاء الأول الحالي وتعتمدها الإدارة قبل إطلاق الدراسة' }
function message(e: unknown) {
  if (!(e instanceof Error)) return 'تعذر تنفيذ العملية'
  const details=(e as Error & { data?: { issues?: unknown[] } }).data?.issues
  return [e.message,...(Array.isArray(details)?details.filter((s):s is string=>typeof s==='string').map(s=>issues[s]||s):[])].join(' — ')
}

function CohortAmendments({cohort,admin,enabled,busy,act}:{cohort:Cohort;admin:boolean;enabled:boolean;busy:boolean;act:(action:string,body:Record<string,unknown>)=>Promise<boolean>}) {
  const [title,setTitle]=useState(cohort.title)
  const [min,setMin]=useState(String(cohort.minimumStudents??''))
  const [max,setMax]=useState(String(cohort.maximumStudents??''))
  const [reason,setReason]=useState('')
  const [lifecycle,setLifecycle]=useState<LifecycleChange>('CANCEL')
  const [lifecycleReason,setLifecycleReason]=useState('')
  const rows=cohort.amendments??[]
  const pending=rows.find(r=>r.status==='PENDING')
  const labels={PENDING:'بانتظار الإدارة',APPROVED:'معتمد',RETURNED:'مُعاد للتعديل',REJECTED:'مرفوض'}
  const activeBeforeLaunch=enabled&&!cohort.activatedAt&&cohort.status!=='CANCELLED'
  const canPostpone=activeBeforeLaunch&&(cohort.status==='RECOMMENDED'||cohort.status==='SCHEDULE_APPROVED')&&!!cohort.scheduledStartAt
  const usable=activeBeforeLaunch&&cohort.status==='COLLECTING'
  const canPropose=!admin&&!pending&&!cohort.pendingLecturerProposal
  const reset=async (operation:Promise<boolean>)=>{if(await operation)setReason('')}
  return <details className="min-w-0 rounded-lg border p-2 text-sm">
    <summary className="cursor-pointer font-bold">اقتراحات إدارة الدفعة{pending?' · بانتظار القرار':''}</summary>
    {cohort.pendingLecturerProposal&&<p>يوجد اقتراح قيد المراجعة في «محاضرو الدفعات».</p>}
    {canPropose&&usable&&<form className="mt-3 grid gap-2 sm:grid-cols-2" onSubmit={e=>{e.preventDefault();void reset(act('proposeAmendment',{title:title.trim(),minimumStudents:min?Number(min):null,maximumStudents:max?Number(max):null,reason:reason.trim()}))}}>
      <label>الاسم المقترح<Input required maxLength={160} disabled={busy} value={title} onChange={e=>setTitle(e.target.value)}/></label>
      <label>الحد الأدنى المقترح<Input type="number" min="1" max={10000} required={cohort.startPolicy==='MINIMUM'} disabled={busy||cohort.startPolicy!=='MINIMUM'} value={min} onChange={e=>setMin(e.target.value)}/></label>
      <label>الحد الأعلى المقترح<Input type="number" min={min||1} max={10000} disabled={busy} value={max} onChange={e=>setMax(e.target.value)}/></label>
      <label>سبب الاقتراح<Input required maxLength={500} disabled={busy} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <Button type="submit" disabled={busy||!reason.trim()||!title.trim()}>إرسال الاقتراح للإدارة</Button>
    </form>}
    {canPropose&&activeBeforeLaunch&&<form className="mt-3 grid min-w-0 gap-2 border-t pt-3 sm:grid-cols-2" onSubmit={async e=>{
      e.preventDefault()
      if(!lifecycleReason.trim()||(lifecycle==='POSTPONE'&&!canPostpone))return
      if(await act('proposeLifecycle',{change:lifecycle,reason:lifecycleReason.trim()}))setLifecycleReason('')
    }}>
      <label className="min-w-0">إجراء مقترح للدفعة<select aria-label="إجراء مقترح للدفعة" className="h-10 w-full min-w-0 rounded-md border bg-white px-2" value={lifecycle} disabled={busy} onChange={e=>setLifecycle(e.target.value==='POSTPONE'?'POSTPONE':'CANCEL')}>
        <option value="CANCEL">{lifecycleLabels.CANCEL}</option>
        <option value="POSTPONE" disabled={!canPostpone}>{lifecycleLabels.POSTPONE}</option>
      </select></label>
      <label className="min-w-0">سبب اقتراح التأجيل أو الإلغاء<Input required maxLength={500} disabled={busy} value={lifecycleReason} onChange={e=>setLifecycleReason(e.target.value)}/></label>
      {lifecycle==='POSTPONE'&&<p className="sm:col-span-2">إذا وافقت الإدارة، يلغى الموعد الحالي ويُقترح موعد جديد من المسار المعتاد. تبقى التسجيلات والحجوزات محفوظة.</p>}
      <Button type="submit" variant="outline" disabled={busy||!lifecycleReason.trim()||(lifecycle==='POSTPONE'&&!canPostpone)}>إرسال طلب التأجيل أو الإلغاء</Button>
    </form>}
    {rows.length===0&&<p className="mt-2">لا توجد اقتراحات لهذه الدفعة.</p>}
    {rows.map(row=><div key={row.id} className="my-2 space-y-1 break-words rounded bg-slate-50 p-2">
      <strong>{labels[row.status]}</strong> · {row.proposedByName} · {new Date(row.createdAt).toLocaleString('ar-EG')}
      {row.lifecycleChange?<><p>الإجراء المقترح: {lifecycleLabels[row.lifecycleChange]}</p>
      {row.previousCohortStatus&&<p>وقت التقديم: {statuses[row.previousCohortStatus]}{row.previousScheduledStartAt?' · '+new Date(row.previousScheduledStartAt).toLocaleString('ar-EG'):''}</p>}</>:<>
      <p>قبل الاقتراح: {row.previousTitle} · الحد الأدنى: {row.previousMinimum??'غير محدد'}، الأعلى: {row.previousMaximum??'غير محدد'}</p>
      <p>المقترح: {row.title} · الحد الأدنى: {row.minimumStudents??'غير محدد'}، الأعلى: {row.maximumStudents??'غير محدد'}</p></>}
      <p>سبب الاقتراح: {row.reason}</p>
      {row.decidedAt&&<p>قرار {row.decidedByName} في {new Date(row.decidedAt).toLocaleString('ar-EG')}: {row.decisionReason}</p>}
      {admin&&row.status==='PENDING'&&<div className="space-y-2">
        <label>سبب القرار<Input required maxLength={500} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
        <div className="flex flex-wrap gap-2">{(['APPROVED','RETURNED','REJECTED'] as const).map(decision=><Button key={decision} type="button" variant="outline" disabled={busy||!reason.trim()||(decision==='APPROVED'&&(!(row.lifecycleChange==='CANCEL'?activeBeforeLaunch:row.lifecycleChange==='POSTPONE'?canPostpone:usable)||row.baseCohortRevision!==cohort.revision||row.basePlanRevision!==cohort.planRevision))} onClick={()=>void reset(act('decideAmendment',{amendmentId:row.id,decision,reason:reason.trim()}))}>{({APPROVED:'اعتماد التعديل',RETURNED:'إعادة للتعديل',REJECTED:'رفض الاقتراح'})[decision]}</Button>)}</div>
      </div>}
    </div>)}
  </details>
}

function HistoryPagination({page,busy,onPage}:{page:HistoryPage;busy:boolean;onPage:(next:number)=>void}) {
  const pages=Math.max(1,Math.ceil(page.total/page.pageSize))
  if(pages===1&&page.page===1)return null
  return <div className="flex flex-wrap items-center gap-2 pt-2">
    <Button type="button" size="sm" variant="outline" disabled={busy||page.page<=1} onClick={()=>onPage(page.page-1)}>السابق</Button>
    <span>صفحة {page.page} من {pages} · الإجمالي {page.total}</span>
    <Button type="button" size="sm" variant="outline" disabled={busy||page.page>=pages} onClick={()=>onPage(page.page+1)}>التالي</Button>
  </div>
}

function RefundSettlement({request,busy,act}:{request:RefundRequestRow;busy:boolean;act:(action:string,body:Record<string,unknown>)=>Promise<boolean>}) {
  const [decision,setDecision]=useState<'APPROVED'|'REJECTED'|'PAID'|null>(null)
  const [reason,setReason]=useState('')
  const [reference,setReference]=useState('')
  const [confirmed,setConfirmed]=useState(false)
  const decisionAllowed=decision==='APPROVED'?request.status==='REQUESTED':decision==='PAID'?request.status==='APPROVED':decision==='REJECTED'&&['REQUESTED','APPROVED'].includes(request.status)
  // A decision incompatible with the newly read row is no longer a draft.
  if(decision&&!decisionAllowed&&!busy){setDecision(null);setReason('');setReference('');setConfirmed(false)}
  if(!['REQUESTED','APPROVED'].includes(request.status))return null
  const reset=()=>{setDecision(null);setReason('');setReference('');setConfirmed(false)}
  return <div className="mt-2 space-y-2">
    {!decision?<div className="flex flex-wrap gap-2">
      {request.status==='REQUESTED'&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>setDecision('APPROVED')}>اعتماد طلب الاسترداد</Button>}
      {request.status==='APPROVED'&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>setDecision('PAID')}>توثيق الصرف الفعلي</Button>}
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>setDecision('REJECTED')}>رفض طلب الاسترداد</Button>
    </div>:<form className="space-y-2 rounded border p-2" onSubmit={async e=>{
      e.preventDefault()
      if(busy||!decisionAllowed||!reason.trim()||(decision==='PAID'&&(!reference.trim()||!confirmed)))return
      if(await act('settleRefund',{refundId:request.id,decision,reason:reason.trim(),...(decision==='PAID'?{payoutReference:reference.trim(),paidCents:request.dueCents,currency:request.currency}:{})}))reset()
    }}>
      <p className="font-bold">{decision==='PAID'?'توثيق صرف '+(request.dueCents/100).toFixed(2)+' '+request.currency+' (لا ينفذ تحويلًا ماليًا)':decision==='APPROVED'?'اعتماد طلب الاسترداد':'رفض طلب الاسترداد'}</p>
      <label className="block space-y-1">سبب القرار<Input required maxLength={500} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
      {decision==='PAID'&&<>
        <label className="block space-y-1">مرجع إثبات الصرف<Input required maxLength={160} value={reference} disabled={busy} onChange={e=>setReference(e.target.value)}/></label>
        <label className="flex items-start gap-2"><input type="checkbox" required checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>أؤكد أن المبلغ صُرف فعليًا خارج المنصة، أو أن الاستحقاق صفر.</label>
      </>}
      <div className="flex flex-wrap gap-2"><Button type="submit" size="sm" disabled={busy||!decisionAllowed||!reason.trim()||(decision==='PAID'&&(!reference.trim()||!confirmed))}>تأكيد القرار</Button><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={reset}>تراجع</Button></div>
    </form>}
  </div>
}

export function CohortEditor({programId,cohort,otherMemberCohorts,otherWaitingCohorts,admin,planApproved,candidates,waitingCandidates,deferred,busy,save,launch,onHistoryPage,financeSummaryEpoch=0,preserveFinanceSummary=false}: {
  programId:string;cohort:Cohort;otherMemberCohorts:Array<{id:string;title:string}>;otherWaitingCohorts:Array<{id:string;title:string}>;admin:boolean;planApproved:boolean;candidates:Candidate[];waitingCandidates:WaitingCandidate[];deferred:boolean;busy:boolean
  launch:(curriculumVersionId?:string)=>Promise<boolean>
  save:(body:Record<string,unknown>,pages?:HistorySelection)=>Promise<boolean>
  onHistoryPage?:(pages:HistorySelection)=>Promise<void>
  financeSummaryEpoch?:number
  preserveFinanceSummary?:boolean
}) {
  const [student,setStudent]=useState('')
  const [waiting,setWaiting]=useState('')
  const [confirmLaunch,setConfirmLaunch]=useState(false)
  const [launchEdition,setLaunchEdition]=useState('')
  const [editionOptions,setEditionOptions]=useState<{
    requiresEdition:boolean; versions:Array<{id:string;revision:number;planRevision:number}>
  }|null>(null)
  const [editionError,setEditionError]=useState('')
  useEffect(()=>{
    if(!confirmLaunch)return
    let current=true
    api<{requiresEdition:boolean;versions:Array<{id:string;revision:number;planRevision:number}>}>(
      '/api/admin/cohort-curriculum/publish?'+new URLSearchParams({cohortId:cohort.id}),
    ).then(result=>{
      if(typeof result.requiresEdition!=='boolean'||!Array.isArray(result.versions))throw new Error('تعذر تأكيد إصدارات المنهج')
      if(current)setEditionOptions(result)
    }).catch(e=>{if(current)setEditionError(e instanceof Error?e.message:'تعذر تحميل إصدارات المنهج')})
    return()=>{current=false}
  },[confirmLaunch,cohort.id])
  function openLaunch(){
    setLaunchEdition('');setEditionOptions(null);setEditionError('');setConfirmLaunch(true)
  }
  const [date,setDate]=useState('')
  const [directAction,setDirectAction]=useState<'reopen'|'cancel'|null>(null)
  const [directReason,setDirectReason]=useState('')
  const [financeForm,setFinanceForm]=useState<FinanceFormState>(null)
  const [financeReason,setFinanceReason]=useState('')
  const [transferTargetId,setTransferTargetId]=useState('')
  const [editorRevision,setEditorRevision]=useState(cohort.revision)
  // Keep only the financial refund draft across a fresh revision. Other
  // operational decisions must be opened again against the new cohort.
  if(editorRevision!==cohort.revision){
    setEditorRevision(cohort.revision);setStudent('');setWaiting('');setDate('')
    setConfirmLaunch(false);setLaunchEdition('');setEditionOptions(null);setEditionError('')
    setDirectAction(null);setDirectReason('')
    if(financeForm&&financeForm.kind!=='refund'){setFinanceForm(null);setFinanceReason('');setTransferTargetId('')}
  }
  const collecting=cohort.status==='COLLECTING'
  const cancelled=cohort.status==='CANCELLED'
  const preLaunch=admin&&!cancelled&&!cohort.activatedAt
  const preLaunchRefundable=admin&&!cohort.activatedAt
  const total=cohort.members.length+cohort.waiting.length
  // Waiting registrations are rechecked by the server before approval and launch.
  const eligibleWaiting=cohort.waiting.filter(row=>row.eligible).length
  const eligible=cohort.eligibleCount+eligibleWaiting
  const complete=eligible>=Math.max(1,cohort.minimumStudents??1) && eligible===total
  const full=cohort.maximumStudents!==null && total>=cohort.maximumStudents
  const validPlan=planApproved&&!cohort.stalePlan
  const act=async(action:string,body:Record<string,unknown>={})=>{
    if(busy)return false
    const pages=action==='refund'||action==='settleRefund'
      ?{cohortId:cohort.id,refundPage:refundHistory.page,waitingPage:waitingHistory.page}:undefined
    return save({cohortId:cohort.id,revision:cohort.revision,action,...body},pages)
  }
  const closeFinanceForm=()=>{setFinanceForm(null);setFinanceReason('');setTransferTargetId('')}
  const transferTargets=financeForm?.kind==='transfer'
    ? (financeForm.admissionId ? otherWaitingCohorts : otherMemberCohorts)
    : []
  async function recommend(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const parsed=new Date(date)
    if(!Number.isFinite(parsed.getTime()))return
    await act('recommend',{scheduledStartAt:parsed.toISOString()})
  }
  async function submitFinanceForm(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if(busy||!financeForm||!financeTargetAllowed||!financeReason.trim())return
    const targetRef=financeForm.enrollmentId?{enrollmentId:financeForm.enrollmentId}:{admissionId:financeForm.admissionId}
    let ok=false
    if(financeForm.kind==='refund'){
      ok=await act('refund',{...targetRef,reason:financeReason.trim()})
    }else if(financeForm.kind==='transfer'){
      if(!transferTargets.some(t=>t.id===transferTargetId))return
      ok=await act('transfer',{...targetRef,targetCohortId:transferTargetId,reason:financeReason.trim()})
    }else if(financeForm.kind==='defer'){
      ok=await act('defer',{...targetRef,reason:financeReason.trim()})
    }
    if(ok)closeFinanceForm()
  }
  const releasedMembers=admin?(cohort.releasedMembers??[]):[]
  const releasedWaiting=admin?(cohort.releasedWaiting??[]):[]
  const refundRequests=admin?(cohort.refundRequests??[]):[]
  const refundHistory=cohort.refundHistory??{page:1,pageSize:50,total:refundRequests.length}
  const waitingHistory=cohort.waitingHistoryPage??{page:1,pageSize:50,total:releasedWaiting.length}
  const financeTargetAllowed=!!financeForm&&admin&&(financeForm.kind==='refund'?
    financeForm.source==='member'?preLaunchRefundable&&cohort.members.some(m=>m.enrollmentId===financeForm.enrollmentId&&m.canRequestRefund):
    financeForm.source==='waiting'?preLaunchRefundable&&cohort.waiting.some(w=>w.admissionId===financeForm.admissionId&&w.canRequestRefund):
    financeForm.source==='releasedMember'?releasedMembers.some(r=>r.enrollmentId===financeForm.enrollmentId&&r.canRequestRefund):
    releasedWaiting.some(r=>r.admissionId===financeForm.admissionId&&r.canRequestRefund):
    preLaunch&&collecting&&(financeForm.enrollmentId?cohort.members.some(m=>m.enrollmentId===financeForm.enrollmentId):cohort.waiting.some(w=>w.admissionId===financeForm.admissionId)))
  // Reconcile a draft during render; controls also check the current row at submit.
  const displacedWaitingDraft=financeForm?.kind==='refund'&&financeForm.source==='releasedWaiting'&&waitingHistory.total>waitingHistory.pageSize&&!releasedWaiting.some(r=>r.admissionId===financeForm.admissionId)
  if(financeForm&&!financeTargetAllowed&&!displacedWaitingDraft&&!busy){
    setFinanceForm(null);setFinanceReason('');setTransferTargetId('')
  }
  function loadHistory(kind:'refund'|'waiting',page:number){
    if(!admin||busy||!onHistoryPage)return
    return onHistoryPage({cohortId:cohort.id,refundPage:kind==='refund'?page:refundHistory.page,waitingPage:kind==='waiting'?page:waitingHistory.page})
  }
  return <article className="min-w-0 space-y-3 rounded-xl border border-slate-200 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="break-words text-sm font-black">{cohort.title}</h4><Badge variant="outline">{cohort.activatedAt?'بدأت الدراسة':statuses[cohort.status]}</Badge></div>
    <div className="grid gap-2 rounded-lg bg-slate-50 p-3 text-xs font-bold sm:grid-cols-2">
      <span>تسجيلات نشطة مؤهلة: {cohort.eligibleCount} · منتظرون مؤهلون حاليًا: {eligibleWaiting} من {cohort.waiting.length}</span>
      <span>الحد الأدنى: {cohort.minimumStudents??'غير محدد'} · الأعلى: {cohort.maximumStudents??'غير محدد'}</span>
      {cohort.plannedStartAt&&<span>التاريخ المخطط: {new Date(cohort.plannedStartAt).toLocaleString('ar-EG')}</span>}
      {cohort.scheduledStartAt&&<span>الموعد {cohort.status==='RECOMMENDED'?'المقترح':'المسجل'}: {new Date(cohort.scheduledStartAt).toLocaleString('ar-EG')}</span>}
    </div>
    {cohort.minimumStudents!==null&&!cancelled&&<div><progress className="h-2 w-full" max={cohort.minimumStudents} value={Math.min(eligible,cohort.minimumStudents)} aria-label="اكتمال الحد الأدنى"/><p className="text-xs text-slate-600">{complete?'اكتمل العدد المطلوب':'المتبقي لاستكمال الحد الأدنى: '+Math.max(0,cohort.minimumStudents-eligible)}</p></div>}
    <CohortAmendments key={cohort.revision} cohort={cohort} admin={admin} enabled={validPlan} busy={busy} act={act}/>
    {!validPlan&&!cancelled&&<p role="status" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">تغيرت الخطة أو لم تعد معتمدة؛ يلزم تحديث مرجع الدفعة قبل اعتماد الموعد.</p>}
    <div className="space-y-1">
      <h5 className="text-xs font-black">طلاب الدفعة</h5>
      {total===0&&<p className="text-xs text-slate-500">لا توجد تسجيلات حاليًا.</p>}
      {cohort.members.map(m=><div key={m.enrollmentId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-2">
        <span className="min-w-0 break-words text-xs">{m.name} · {m.eligible?'مؤهل':'غير مؤهل حاليًا'}</span>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {(!busy||preserveFinanceSummary)&&<CohortFinanceStatus disabled={busy} key={financeSummaryEpoch} cohortId={cohort.id} enrollmentId={m.enrollmentId}/>}
          {admin&&collecting&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>act('remove',{enrollmentId:m.enrollmentId})}>إزالة من الدفعة</Button>}
          {preLaunch&&collecting&&otherMemberCohorts.length>0&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setFinanceForm({kind:'transfer',enrollmentId:m.enrollmentId,label:m.name});setTransferTargetId(otherMemberCohorts[0]?.id??'');setFinanceReason('')}}>نقل دفعة (30$)</Button>}
          {preLaunch&&collecting&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setFinanceForm({kind:'defer',enrollmentId:m.enrollmentId,label:m.name});setFinanceReason('')}}>تأجيل</Button>}
          {preLaunchRefundable&&m.canRequestRefund&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setFinanceForm({kind:'refund',source:'member',enrollmentId:m.enrollmentId,label:m.name});setFinanceReason('')}}>طلب استرداد</Button>}
        </div>
      </div>)}
    </div>
    {cohort.waiting.map(w=><div key={w.admissionId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 p-2 text-xs">
      <span className="min-w-0 break-words">{w.name} — {w.eligible?'انتظار بدء الدراسة':'غير مؤهل حاليًا'}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {(!busy||preserveFinanceSummary)&&<CohortFinanceStatus disabled={busy} key={financeSummaryEpoch} cohortId={cohort.id} admissionId={w.admissionId}/>}
        {admin&&collecting&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>act('removeWaiting',{admissionId:w.admissionId})}>إزالة من الدفعة</Button>}
        {preLaunch&&collecting&&otherWaitingCohorts.length>0&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setFinanceForm({kind:'transfer',admissionId:w.admissionId,label:w.name});setTransferTargetId(otherWaitingCohorts[0]?.id??'');setFinanceReason('')}}>نقل دفعة (30$)</Button>}
        {preLaunch&&collecting&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setFinanceForm({kind:'defer',admissionId:w.admissionId,label:w.name});setFinanceReason('')}}>تأجيل</Button>}
        {preLaunchRefundable&&w.canRequestRefund&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setFinanceForm({kind:'refund',source:'waiting',admissionId:w.admissionId,label:w.name});setFinanceReason('')}}>طلب استرداد</Button>}
      </div>
    </div>)}
    {admin&&(releasedMembers.length>0||waitingHistory.total>0||waitingHistory.page>1)&&<details className="min-w-0 rounded-lg border border-slate-200 p-2 text-xs">
      <summary className="cursor-pointer font-bold">أعضاء وحجوزات أُزيلت أو أُجّلت أو أُلغيت من الدفعة ({releasedMembers.length+waitingHistory.total})</summary>
      <div className="mt-2 space-y-1.5">
        {releasedMembers.map(r=><div key={r.enrollmentId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded bg-slate-50 p-2">
          <span className="min-w-0 break-words">{r.name} · أُزيل في {new Date(r.releasedAt).toLocaleDateString('ar-EG')}</span>
          {r.canRequestRefund&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setFinanceForm({kind:'refund',source:'releasedMember',enrollmentId:r.enrollmentId,label:r.name});setFinanceReason('')}}>طلب استرداد</Button>}
        </div>)}
        {releasedWaiting.map(r=><div key={r.admissionId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded bg-amber-50/70 p-2">
          <span className="min-w-0 break-words">{r.name} (حجز انتظار) · فُكّ في {new Date(r.releasedAt).toLocaleDateString('ar-EG')}</span>
          {r.canRequestRefund&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setFinanceForm({kind:'refund',source:'releasedWaiting',admissionId:r.admissionId,label:r.name});setFinanceReason('')}}>طلب استرداد</Button>}
        </div>)}
        <HistoryPagination page={waitingHistory} busy={busy} onPage={page=>void loadHistory('waiting',page)}/>
      </div>
    </details>}
    {admin&&financeForm&&<form className="min-w-0 space-y-2 rounded-lg border border-amber-300 bg-amber-50/70 p-3 text-xs" onSubmit={submitFinanceForm}>
      <p className="font-bold">
        {financeForm.kind==='refund'&&`تسجيل طلب استرداد مستقل للطالب: ${financeForm.label} (لا يُصرف المبلغ تلقائيًا؛ المدة النظامية خلال 30 يومًا)`}
        {financeForm.kind==='transfer'&&`نقل الطالب ${financeForm.label} إلى دفعة أخرى مع إصدار فاتورة رسوم نقل بقيمة 30$`}
        {financeForm.kind==='defer'&&`تأجيل الطالب ${financeForm.label}؛ أول تأجيل أو انتقال بين برنامجين مجاني، وبعد المرة الأولى رسوم قدرها 30 دولارًا`}
      </p>
      {financeForm.kind==='transfer'&&<label className="block min-w-0 space-y-1 font-bold">الدفعة المستهدفة
        <select aria-label="الدفعة المستهدفة" required className="h-10 w-full min-w-0 rounded-md border bg-white px-2" value={transferTargetId} disabled={busy} onChange={e=>setTransferTargetId(e.target.value)}>
          {transferTargets.map(o=><option key={o.id} value={o.id}>{o.title}</option>)}
        </select>
      </label>}
      {displacedWaitingDraft&&<p role="status">راجع صفحة سجل الانتظار التي يظهر فيها الطالب قبل تأكيد الطلب.</p>}
      <label className="block min-w-0 space-y-1 font-bold">السبب (إلزامي)<Input required maxLength={500} value={financeReason} disabled={busy} onChange={e=>setFinanceReason(e.target.value)}/></label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy||!financeTargetAllowed||!financeReason.trim()||(financeForm.kind==='transfer'&&!transferTargets.some(t=>t.id===transferTargetId))}>
          {financeForm.kind==='refund'?'تأكيد تسجيل طلب الاسترداد':financeForm.kind==='transfer'?'تأكيد النقل وإصدار الفاتورة':'تأكيد التأجيل وإصدار الفاتورة'}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={closeFinanceForm}>تراجع</Button>
      </div>
    </form>}
    {admin&&(refundHistory.total>0||refundHistory.page>1)&&<details className="min-w-0 rounded-lg border border-emerald-200 bg-emerald-50/40 p-2 text-xs">
      <summary className="cursor-pointer font-bold">طلبات الاسترداد المسجّلة لهذه الدفعة ({refundHistory.total})</summary>
      <div className="mt-2 space-y-1.5">
        {refundRequests.map(req=><div key={req.id} className="min-w-0 space-y-0.5 break-words rounded bg-white p-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>{(req.dueCents/100).toFixed(2)} {req.currency}</strong>
            <Badge variant="outline">{refundStatusLabels[req.status]??req.status}</Badge>
          </div>
          <p className="font-bold text-slate-800">الطالب: {req.studentName || 'غير متوفر'}</p>
          {(req.admissionReference || req.admissionId || req.enrollmentId) && <p className="break-all text-slate-600">
            {req.admissionReference ? `مرجع القبول: ${req.admissionReference}` : req.admissionId ? `معرف القبول: ${req.admissionId}` : ''}
            {(req.admissionReference || req.admissionId) && req.enrollmentId ? ' · ' : ''}
            {req.enrollmentId ? `مرجع التسجيل: ${req.enrollmentId}` : ''}
          </p>}
          <p className="text-slate-600">السبب: {req.reason}</p>
          <p className="break-all text-slate-500">مرجع الطلب: {req.id}</p>
          {req.status==='PAID'&&req.payoutReference&&<p className="break-all font-bold text-emerald-800">مرجع الصرف الموثّق: {req.payoutReference}</p>}
          <p className="text-slate-500">تاريخ الطلب: {new Date(req.createdAt).toLocaleDateString('ar-EG')}{req.dueBy?` · الاستحقاق خلال 30 يومًا حتى ${new Date(req.dueBy).toLocaleDateString('ar-EG')}`:''}</p>
          <RefundSettlement key={req.id+':'+req.dueCents+':'+req.currency} request={req} busy={busy} act={act}/>
        </div>)}
        <HistoryPagination page={refundHistory} busy={busy} onPage={page=>void loadHistory('refund',page)}/>
      </div>
    </details>}
    {admin&&collecting&&deferred&&!cohort.members.length&&<form className="flex flex-wrap items-end gap-2" onSubmit={async e=>{e.preventDefault();if(waiting&&await act('addWaiting',{admissionId:waiting}))setWaiting('')}}><label className="min-w-0 flex-1 space-y-1 text-xs font-bold">إضافة طالب من قائمة الانتظار<select className="h-10 w-full min-w-0 rounded-md border bg-white px-2" required value={waiting} disabled={busy||full||!validPlan} onChange={e=>setWaiting(e.target.value)}><option value="">اختر طالبًا</option>{waitingCandidates.map(w=><option key={w.admissionId} value={w.admissionId}>{w.name}</option>)}</select></label><Button type="submit" disabled={busy||full||!validPlan||!waiting}>إضافة للدفعة</Button></form>}
    {admin&&collecting&&!cohort.waiting.length&&<form className="flex flex-wrap items-end gap-2" onSubmit={async e=>{e.preventDefault();if(student&&await act('add',{enrollmentId:student}))setStudent('')}}>
      <label className="min-w-0 flex-1 space-y-1 text-xs font-bold">إضافة تسجيل مؤهل<select className="h-10 w-full min-w-0 rounded-md border border-slate-200 bg-white px-2" required value={student} onChange={e=>setStudent(e.target.value)} disabled={busy||full||!validPlan}><option value="">اختر طالبًا</option>{candidates.map(c=><option key={c.enrollmentId} value={c.enrollmentId}>{c.name}</option>)}</select></label>
      <Button type="submit" disabled={busy||full||!validPlan||!student}>إضافة</Button>
    </form>}
    {!admin&&collecting&&!cancelled&&<form className="flex flex-wrap items-end gap-2" onSubmit={recommend}>
      <label className="min-w-0 flex-1 space-y-1 text-xs font-bold">موعد البدء المقترح (توقيت جهازك)<Input required type="datetime-local" value={date} onChange={e=>setDate(e.target.value)} disabled={busy||!validPlan||!complete}/></label>
      <Button type="submit" variant="outline" disabled={busy||!validPlan||!complete||!date}>رفع الموعد للاعتماد</Button>
    </form>}
    {deferred&&cohort.status==='SCHEDULE_APPROVED'&&!cohort.activatedAt&&cohort.waiting.length>0&&<CohortTeachingReadiness key={cohort.id+':'+cohort.revision} cohortId={cohort.id} cohortRevision={cohort.revision} admin={admin}/>}
    {!cancelled&&admin&&!cohort.activatedAt&&<div className="flex flex-wrap gap-2">
      {collecting&&cohort.stalePlan&&planApproved&&<Button type="button" variant="outline" disabled={busy} onClick={()=>act('refresh')}>تحديث مرجع الخطة</Button>}
      {cohort.status==='RECOMMENDED'&&<Button type="button" disabled={busy||!validPlan||!complete} onClick={()=>act('approve')}>اعتماد موعد الدفعة</Button>}
      {deferred&&cohort.status==='SCHEDULE_APPROVED'&&cohort.waiting.length>0&&<>{confirmLaunch?<>{editionError?<p role="alert" className="text-xs text-red-700">{editionError}</p>:!editionOptions?<p role="status" className="text-xs">جارٍ التحقق من إصدار المنهج…</p>:editionOptions.requiresEdition&&<label className="space-y-1 text-xs font-bold">إصدار المنهج المنشور للدفعة
      <select className="block h-9 max-w-full rounded-md border bg-white px-2" disabled={busy} value={launchEdition} onChange={event=>setLaunchEdition(event.target.value)}>
        <option value="">اختر إصدار الخطة الحالية</option>{editionOptions.versions.map(v=><option key={v.id} value={v.id}>الإصدار {v.revision}، الخطة {v.planRevision}</option>)}
      </select>{editionOptions.versions.length===0&&<span>لا يوجد إصدار منشور للخطة الحالية.</span>}
    </label>}<Button type="button" disabled={busy||!editionOptions||!!editionError||(editionOptions.requiresEdition&&!editionOptions.versions.some(v=>v.id===launchEdition))} onClick={async()=>{if(await launch(launchEdition||undefined))setConfirmLaunch(false)}}>تأكيد بدء الدراسة وإنشاء التسجيلات</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setConfirmLaunch(false)}>تراجع</Button></>:<Button type="button" disabled={busy||!validPlan||!complete||!cohort.scheduledStartAt||new Date(cohort.scheduledStartAt)>new Date()} onClick={openLaunch}>إطلاق الدراسة</Button>}</>}
      {!directAction&&<>{!collecting&&<Button type="button" variant="outline" disabled={busy} onClick={()=>setDirectAction('reopen')}>إعادة إلى التجميع</Button>}
        <Button type="button" variant="outline" disabled={busy} onClick={()=>setDirectAction('cancel')}>إلغاء الدفعة</Button></>}
      {directAction&&<form className="flex min-w-0 flex-wrap items-end gap-2" onSubmit={async e=>{
        e.preventDefault()
        if(directReason.trim()&&await act(directAction,{reason:directReason.trim()})){setDirectAction(null);setDirectReason('')}
      }}>
        <p className="w-full text-xs">{directAction==='cancel'?'إلغاء الدفعة التنظيمية يحرر تسجيلاتها ولا يلغي تسجيل الطالب بالبرنامج.':'عودة الدفعة إلى التجميع تلغي الموعد الحالي ولا تلغي التسجيلات أو الحجوزات.'}</p>
        <label className="min-w-0">سبب {directAction==='cancel'?'الإلغاء':'الإعادة إلى التجميع'}<Input required maxLength={500} value={directReason} disabled={busy} onChange={e=>setDirectReason(e.target.value)}/></label>
        <Button type="submit" variant={directAction==='cancel'?'destructive':'default'} disabled={busy||!directReason.trim()}>{directAction==='cancel'?'تأكيد إلغاء الدفعة':'تأكيد الإعادة إلى التجميع'}</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={()=>{setDirectAction(null);setDirectReason('')}}>تراجع</Button>
      </form>}
    </div>}
  </article>
}

export function LearningCohortsWorkspace({programId,planApproved,admin}:{programId:string;planApproved:boolean;admin:boolean}) {
  const [data,setData]=useState<CohortData>({cohorts:[]})
  const [search,setSearch]=useState('')
  const [title,setTitle]=useState('')
  const [loading,setLoading]=useState(true)
  const [readValid,setReadValid]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [freshCohortId,setFreshCohortId]=useState<string|null>(null)
  // Remount only the read-only summaries. The cohort editor and its drafts
  // retain their keys and revisions; closing a summary makes no API call.
  const [financeSummaryEpoch,setFinanceSummaryEpoch]=useState(0)
  const invalidateFinanceSummaries=useCallback(()=>setFinanceSummaryEpoch(n=>n+1),[])
  const readSequence=useRef(0)
  // One local lease spans a write and its official readbacks. The server
  // remains the authority for concurrent users and tabs.
  const operation=useRef<'parent'|'panel'|null>(null)
  const [operationOwner,setOperationOwner]=useState<'parent'|'panel'|null>(null)
  const beginOperation=useCallback((owner:'parent'|'panel')=>{
    if(operation.current!==null)return false
    operation.current=owner;setOperationOwner(owner);return true
  },[])
  const finishOperation=useCallback((owner:'parent'|'panel')=>{
    if(operation.current===owner){operation.current=null;setOperationOwner(null)}
  },[])
  const panelControls=useRef<{refresh:()=>Promise<void>;revoke:()=>void;invalidate:()=>void}|null>(null)
  const registerPanelControls=useCallback((controls:{refresh:()=>Promise<void>;revoke:()=>void;invalidate:()=>void}|null)=>{panelControls.current=controls},[])
  const invalidateRead=useCallback(()=>{readSequence.current++},[])
  const clearAccess=useCallback(()=>{
    setReadValid(false);setFreshCohortId(null);setData({cohorts:[]});setNotice('');setSearch('');setTitle('');panelControls.current?.revoke()
  },[])
  const load=useCallback(async(q='',preserveError='',keepMounted=false,pages?:HistorySelection,afterMutation=false,restorePages:HistorySelection[]=[])=>{
    const seq=++readSequence.current
    if(!keepMounted)setLoading(true)
    setReadValid(false)
    try {
      const read=async(selection?:HistorySelection)=>{
        const query=new URLSearchParams({programId})
        if(admin){query.set('candidates','1');query.set('q',q)}
        if(selection){query.set('historyCohortId',selection.cohortId);query.set('refundPage',String(selection.refundPage));query.set('waitingPage',String(selection.waitingPage))}
        const result=await api<CohortData>('/api/learning-cohorts?'+query.toString(),keepMounted?{retry:false}:undefined)
        if(!Array.isArray(result.cohorts))throw new Error('تعذر تأكيد سجل الدفعات')
        if(selection){
          const row=result.cohorts[0]
          if(result.cohorts.length!==1||row?.id!==selection.cohortId||row.refundHistory?.page!==selection.refundPage||row.waitingHistoryPage?.page!==selection.waitingPage)throw new Error('تعذر تأكيد صفحة سجل الدفعة')
        }
        return result
      }
      const clamp=(page:HistoryPage)=>Math.min(page.page,Math.max(1,Math.ceil(page.total/page.pageSize)))
      const readHistory=async(selection:HistorySelection)=>{
        let snapshot=await read(selection)
        const row=snapshot.cohorts[0]
        const next={cohortId:selection.cohortId,refundPage:clamp(row.refundHistory!),waitingPage:clamp(row.waitingHistoryPage!)}
        if(seq===readSequence.current&&(next.refundPage!==selection.refundPage||next.waitingPage!==selection.waitingPage))snapshot=await read(next)
        return snapshot
      }
      let result=pages?await readHistory(pages):await read()
      if(seq!==readSequence.current)return
      if(pages){
        const fresh=result.cohorts[0]
        setData(previous=>({...previous,...result,cohorts:previous.cohorts.map(c=>c.id===fresh.id?fresh:c)}))
        // A scoped read after a financial write cannot refresh all other cohorts.
        if(afterMutation)setFreshCohortId(fresh.id)
      }else{
        // Do not commit page-one rows before restoring every currently open
        // history page. A failed read leaves the old cards disabled.
        for(const selection of restorePages){
          if(!result.cohorts.some(c=>c.id===selection.cohortId))continue
          const snapshot=await readHistory(selection)
          if(seq!==readSequence.current)return
          const fresh=snapshot.cohorts[0]
          result={...result,cohorts:result.cohorts.map(c=>c.id===fresh.id?fresh:c)}
        }
        setData(result);setFreshCohortId(null)
      }
      setReadValid(true)
      setError(preserveError)
      return true
    }catch(e){
      if(seq!==readSequence.current)return
      const status=(e as {status?:number}|null)?.status
      if(status===401||status===403){clearAccess();setError(message(e))}
      else setError([preserveError,'تعذر تحديث السجل: '+message(e)].filter(Boolean).join(' — '))
    }
    finally{if(seq===readSequence.current)setLoading(false)}
  },[admin,programId,clearAccess])
  useEffect(()=>{
    const timer=window.setTimeout(()=>{void load()},0)
    return ()=>{window.clearTimeout(timer);invalidateRead()}
  },[load,invalidateRead])
  const currentHistoryPages=()=>data.cohorts.map(c=>({cohortId:c.id,refundPage:c.refundHistory?.page??1,waitingPage:c.waitingHistoryPage?.page??1})).filter(p=>p.refundPage>1||p.waitingPage>1)
  const reconcilePreCohortFinance=async()=>{await load(search,'',true,undefined,false,currentHistoryPages())}
  const invalidatePreCohortFinance=()=>{invalidateRead();invalidateFinanceSummaries();setReadValid(false)}
  const revokePreCohortFinance=(errorMessage:string)=>{invalidateRead();clearAccess();setError(errorMessage);setLoading(false)}
  const panelOperating=operationOwner==='panel'
  const workspaceOperating=operationOwner!==null
  const beginPanelOperation=()=>!busy&&!loading&&beginOperation('panel')
  const endPanelOperation=()=>finishOperation('panel')
  async function refreshWorkspace(q=search){
    if(busy||loading||!beginOperation('parent'))return
    try{await (readValid?load(q):load(q,'',true,undefined,false,currentHistoryPages()))}finally{finishOperation('parent')}
  }
  async function mutate(method:'POST'|'PATCH',body:Record<string,unknown>,pages?:HistorySelection){
    if(busy||loading||!readValid||(freshCohortId!==null&&freshCohortId!==body.cohortId)||!beginOperation('parent'))return false
    const financial=method==='PATCH'&&['refund','settleRefund','transfer','defer'].includes(String(body.action))
    setBusy(true);setError('');setNotice('')
    try{
      const result=await api<MutateResult>('/api/learning-cohorts',{method,...(financial?{retry:false}:{}),body:JSON.stringify(body)})
      if(financial){
        const valid=result?.cohort?.id===body.cohortId&&(
          body.action==='refund'?!!result.refund?.id&&Number.isSafeInteger(result.refund.dueCents)&&result.refund.dueCents>=0&&!!result.refund.currency&&result.refund.status==='REQUESTED':
          body.action==='transfer'?!!result.transfer?.feeInvoiceNo&&Number.isSafeInteger(result.transfer.feeCents):
          body.action==='defer'?!!result.deferral&&Number.isSafeInteger(result.deferral.feeCents):true)
        if(!valid)throw new Error('تعذر تأكيد بيانات نتيجة الحفظ')
      }
      if(result?.transfer){
        setNotice(`تم نقل الطالب وإصدار فاتورة رسوم النقل (${result.transfer.feeInvoiceNo}) بقيمة ${(result.transfer.feeCents/100).toFixed(2)} ${result.transfer.feeCurrency}.`)
      }else if(result?.deferral){
        setNotice(result.deferral.feeCents === 0 ? 'تم تأجيل الطالب دون رسوم؛ لم تصدر فاتورة.' : `تم تأجيل الطالب وإصدار فاتورة رسوم التأجيل (${result.deferral.feeInvoiceNo}) بقيمة ${(result.deferral.feeCents/100).toFixed(2)} ${result.deferral.feeCurrency}.`)
      }else if(result?.refund){
        setNotice(`تم تسجيل طلب الاسترداد بقيمة ${(result.refund.dueCents/100).toFixed(2)} ${result.refund.currency}${result.refund.dueBy?` (الاستحقاق حتى ${new Date(result.refund.dueBy).toLocaleDateString('ar-EG')})`:''}.`)
      }else if(body.action==='settleRefund'){
        setNotice('تم حفظ قرار تسوية الاسترداد في السجل المالي.')
      }else{
        setNotice('تم حفظ بيانات الدفعة.')
      }
      const selected=pages&&body.action==='refund'?{...pages,refundPage:1}:pages
      const scoped=selected&&(selected.refundPage>1||selected.waitingPage>1)?selected:undefined
      if(financial)panelControls.current?.invalidate()
      const refreshed=await load(search,'',financial,scoped,!!scoped)
      if(financial&&refreshed)await panelControls.current?.refresh()
      return true
    }catch(e){
      const status=(e as {status?:number}|null)?.status
      if(status===401||status===403){clearAccess();setError(message(e))}
      else if(financial&&(status===400||status===404||status===409||!status||status>=500)){
        // A changed payout amount/currency is a 400 in the official writer;
        // a request removed or changed since the last read may be a 404/409.
        const scoped=pages&&(pages.refundPage>1||pages.waitingPage>1)?pages:undefined
        const knownRejection=status===400||status===404||status===409
        if(status!==400)panelControls.current?.invalidate()
        const refreshed=await load(search,knownRejection?message(e):'تعذر تأكيد نتيجة العملية؛ راجع السجل قبل إعادة المحاولة. '+message(e),true,scoped,!!scoped)
        if(status!==400&&refreshed)await panelControls.current?.refresh()
      }
      else setError(message(e))
      return false
    }
    finally{setBusy(false);finishOperation('parent')}
  }
  async function launch(cohort:Cohort,curriculumVersionId?:string){
    if(busy||loading||!readValid||(freshCohortId!==null&&freshCohortId!==cohort.id)||!beginOperation('parent'))return false
    setBusy(true);setError('');setNotice('')
    try{
      const result=await api<{count:number}>('/api/learning-cohorts/launch',{method:'POST',body:JSON.stringify({cohortId:cohort.id,revision:cohort.revision,curriculumVersionId})})
      setNotice('تم بدء الدراسة في الدفعة: '+result.count+' تسجيل.');panelControls.current?.invalidate();if(await load(search))await panelControls.current?.refresh();return true
    }catch(e){setError(message(e));return false}
    finally{setBusy(false);finishOperation('parent')}
  }
  return <Card><CardContent className="min-w-0 space-y-4 p-4">
    <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-black">الدفعات الدراسية للبرنامج</h3><p className="text-xs leading-6 text-slate-600">تجميع الطلاب واعتماد المواعيد. الدفعة التنظيمية لا تفعّل أو توقف دراسة أي طالب؛ أما التسجيلات المؤجلة فتبدأ بإطلاق منفصل من الإدارة.</p></div><Button type="button" variant="outline" disabled={busy||loading||workspaceOperating} onClick={()=>refreshWorkspace()}>تحديث الدفعات</Button></div>
    {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {!readValid&&!loading&&data.cohorts.length>0&&<p className="text-xs text-amber-800">حالة الأهلية المعروضة تحتاج إلى تحديث؛ الإجراءات متوقفة حتى تأكيد السجل.</p>}
    {freshCohortId!==null&&<p className="text-xs text-slate-600">حدّث الدفعات قبل إجراء عملية على دفعة أخرى أو إنشاء دفعة.</p>}
    {notice&&<p role="status" className="text-xs text-emerald-800">{notice}</p>}
    {!planApproved&&<p className="text-xs text-amber-800">اعتماد الخطة التنظيمية مطلوب لإنشاء دفعات جديدة.</p>}
    {admin&&planApproved&&<form className="flex flex-wrap items-end gap-2" onSubmit={async e=>{e.preventDefault();if(title.trim()&&await mutate('POST',{programId,title:title.trim()}))setTitle('')}}><label className="min-w-0 flex-1 space-y-1 text-xs font-bold">اسم الدفعة<Input required maxLength={160} placeholder="مثال: دفعة يناير" value={title} onChange={e=>setTitle(e.target.value)} disabled={busy||loading||workspaceOperating}/></label><Button type="submit" disabled={busy||loading||workspaceOperating||!readValid||freshCohortId!==null||!title.trim()}>إنشاء دفعة</Button></form>}
    {admin&&<form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void refreshWorkspace(search)}}><label className="min-w-0 flex-1 space-y-1 text-xs font-bold">بحث عن تسجيل مؤهل<Input value={search} onChange={e=>setSearch(e.target.value)} maxLength={100} placeholder="اسم الطالب" disabled={busy||loading||workspaceOperating}/></label><Button type="submit" variant="outline" disabled={busy||loading||workspaceOperating}>بحث</Button></form>}
    {admin&&data.candidatesLimited&&<p className="text-xs text-slate-600">نتائج البحث محدودة إلى 100 تسجيل. استخدم اسم الطالب لتضييق البحث.</p>}
    {loading?<p role="status" className="text-sm">جارٍ تحميل الدفعات…</p>:data.cohorts.length===0?<p className="text-xs text-slate-600">لا توجد دفعات لهذا البرنامج.</p>:data.cohorts.map(c=><CohortEditor key={c.id} programId={programId} cohort={c} otherMemberCohorts={freshCohortId!==null?[]:data.cohorts.filter(o=>o.id!==c.id&&!o.activatedAt&&o.status!=='CANCELLED'&&!o.waiting.length).map(o=>({id:o.id,title:o.title}))} otherWaitingCohorts={freshCohortId!==null?[]:data.cohorts.filter(o=>o.id!==c.id&&!o.activatedAt&&o.status!=='CANCELLED'&&!o.members.length).map(o=>({id:o.id,title:o.title}))} admin={admin} planApproved={planApproved} candidates={data.candidates??[]} waitingCandidates={data.waitingCandidates??[]} deferred={!!data.deferredEnrollmentEnabled} financeSummaryEpoch={financeSummaryEpoch} preserveFinanceSummary={panelOperating&&!busy&&!loading} busy={busy||panelOperating||loading||!readValid||(freshCohortId!==null&&freshCohortId!==c.id)} save={(body,pages)=>mutate('PATCH',body,pages)} launch={versionId=>launch(c,versionId)} onHistoryPage={async pages=>{if(busy||loading||!readValid||(freshCohortId!==null&&freshCohortId!==pages.cohortId)||!beginOperation('parent'))return;setBusy(true);try{await load(search,'',true,pages)}finally{setBusy(false);finishOperation('parent')}}}/>)}
    {admin && <PreCohortRefundsPanel programId={programId} onFinancialChange={invalidatePreCohortFinance} onFinancialReconciled={reconcilePreCohortFinance} onAccessLost={revokePreCohortFinance} externalBusy={busy||loading||operationOwner==='parent'} beginOperation={beginPanelOperation} endOperation={endPanelOperation} registerControls={registerPanelControls} />}
  </CardContent></Card>
}

type PreCohortCandidate = {
  admissionId: string
  reference: string
  studentName: string
  status: string
  refundableCents: number
  currency: string
  hasPaidRefund: boolean
  refundBlocked: boolean
  canRequestRefund: boolean
}

type PreCohortRefundRow = {
  id: string
  admissionId: string | null
  studentName: string | null
  admissionReference: string | null
  dueCents: number
  currency: string
  dueBy: string | null
  status: string
  reason: string
  payoutReference?: string | null
  createdAt: string
}

export function PreCohortRefundsPanel({ programId, onFinancialChange, onFinancialReconciled, onAccessLost, externalBusy=false, beginOperation, endOperation, registerControls }: { programId: string; onFinancialChange?: () => void; onFinancialReconciled?: () => Promise<void>; onAccessLost?: (errorMessage:string) => void; externalBusy?:boolean; beginOperation?:()=>boolean; endOperation?:()=>void; registerControls?:(controls:{refresh:()=>Promise<void>;revoke:()=>void;invalidate:()=>void}|null)=>void }) {
  const [candidates, setCandidates] = useState<PreCohortCandidate[]>([])
  const [refunds, setRefunds] = useState<PreCohortRefundRow[]>([])
  const [loading, setLoading] = useState(true)
  const [readValid, setReadValid] = useState(false)
  const [invalidated, setInvalidated] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selectedAdmissionId, setSelectedAdmissionId] = useState('')
  const [reason, setReason] = useState('')
  const [settlingId, setSettlingId] = useState<string | null>(null)
  const [settleDecision, setSettleDecision] = useState<'APPROVED' | 'REJECTED' | 'PAID'>('APPROVED')
  const [settleReason, setSettleReason] = useState('')
  const [payoutRef, setPayoutRef] = useState('')

  const readSequence=useRef(0)
  const localOperation=useRef(false)
  const invalidatePanelRead=useCallback(()=>{readSequence.current++},[])
  const acquire=()=>{if(externalBusy||localOperation.current||(beginOperation&&!beginOperation()))return false;localOperation.current=true;return true}
  const release=()=>{localOperation.current=false;endOperation?.()}
  const clearAccess = useCallback(() => {
    readSequence.current++
    setReadValid(false);setInvalidated(false)
    setCandidates([]); setRefunds([])
    setSelectedAdmissionId(''); setReason('')
    setSettlingId(null); setSettleReason(''); setPayoutRef('')
    setNotice('')
  }, [])
  const load = useCallback(async (preserveError = '') => {
    const seq=++readSequence.current
    setLoading(true)
    try {
      const res = await api<{ waitingCandidates: PreCohortCandidate[]; refundRequests: PreCohortRefundRow[] }>(
        `/api/learning-cohorts/pre-cohort-refunds?programId=${encodeURIComponent(programId)}`,
      )
      if(seq!==readSequence.current)return
      setCandidates(res.waitingCandidates || [])
      setRefunds(res.refundRequests || [])
      setReadValid(true);setInvalidated(false)
      setError(preserveError)
    } catch (e) {
      if(seq!==readSequence.current)return
      setReadValid(false)
      const status = (e as { status?: number } | null)?.status
      if (status === 401 || status === 403) {
        clearAccess();setLoading(false)
        setError(message(e))
      } else {
        setError([preserveError, 'تعذر تحديث السجل: ' + message(e)].filter(Boolean).join(' — '))
      }
    } finally {
      if(seq===readSequence.current)setLoading(false)
    }
  }, [programId, clearAccess])

  useEffect(() => {
    const t = window.setTimeout(() => { void load() }, 0)
    return () => {window.clearTimeout(t);invalidatePanelRead()}
  }, [load,invalidatePanelRead])

  useEffect(()=>{registerControls?.({refresh:()=>load(),revoke:()=>{clearAccess();setLoading(false);setError('')},invalidate:()=>{readSequence.current++;setLoading(false);setReadValid(false);setInvalidated(true)}});return()=>registerControls?.(null)},[registerControls,load,clearAccess])
  const manualRefresh=async()=>{if(busy||loading||!acquire())return;try{await load()}finally{release()}}

  const handleMutationError = async (err: unknown) => {
    const status = (err as { status?: number } | null)?.status
    if (status === 401 || status === 403) {
      onFinancialChange?.()
      onAccessLost?.(message(err))
      clearAccess()
      setError(onAccessLost?'':message(err))
      return
    }
    if (status === 409) {
      onFinancialChange?.()
      await load(message(err))
      await onFinancialReconciled?.()
      return
    }
    if (!status || status >= 500) {
      // A lost response does not establish a successful or failed write.
      // Read the official record and never retry the financial mutation silently.
      onFinancialChange?.()
      await load('تعذر تأكيد نتيجة العملية؛ راجع السجل قبل إعادة المحاولة. ' + message(err))
      await onFinancialReconciled?.()
      return
    }
    setError(message(err))
  }
  const requestable = candidates.filter((c) => c.canRequestRefund)
  const selectedRequestable = requestable.some(c => c.admissionId === selectedAdmissionId)
  const actionsDisabled = busy || loading || externalBusy || !readValid
  const canSettle = (req: PreCohortRefundRow) =>
    (req.status === 'REQUESTED' && settleDecision === 'APPROVED') ||
    (req.status === 'APPROVED' && settleDecision === 'PAID') ||
    (['REQUESTED', 'APPROVED'].includes(req.status) && settleDecision === 'REJECTED')
  const submitRefund = async (e: React.FormEvent) => {
    e.preventDefault()
    if (actionsDisabled || !selectedRequestable || !reason.trim() || !acquire()) return
    setBusy(true); setError(''); setNotice('')
    try {
      const res = await api<{ refund: { dueCents: number; currency: string } }>('/api/learning-cohorts/pre-cohort-refunds', {
        method: 'POST',
        retry: false,
        body: JSON.stringify({ action: 'refund', programId, admissionId: selectedAdmissionId, reason: reason.trim() }),
      })
      setNotice(`تم تسجيل طلب استرداد ما قبل الدفعة بقيمة ${(res.refund.dueCents / 100).toFixed(2)} ${res.refund.currency}.`)
      onFinancialChange?.()
      setSelectedAdmissionId('')
      setReason('')
      await load()
      await onFinancialReconciled?.()
    } catch (err) {
      await handleMutationError(err)
    } finally {
      setBusy(false);release()
    }
  }

  const submitSettle = async (req: PreCohortRefundRow) => {
    if (actionsDisabled || !canSettle(req) || !settleReason.trim() || (settleDecision === 'PAID' && !payoutRef.trim()) || !acquire()) return
    setBusy(true); setError(''); setNotice('')
    try {
      await api('/api/learning-cohorts/pre-cohort-refunds', {
        method: 'POST',
        retry: false,
        body: JSON.stringify({
          action: 'settleRefund',
          programId,
          refundId: req.id,
          decision: settleDecision,
          reason: settleReason.trim(),
          ...(settleDecision === 'PAID' ? { payoutReference: payoutRef.trim(), paidCents: req.dueCents, currency: req.currency } : {}),
        }),
      })
      onFinancialChange?.()
      setNotice('تم تحديث قرار تسوية استرداد ما قبل الدفعة.')
      setSettlingId(null); setSettleReason(''); setPayoutRef('')
      await load()
      await onFinancialReconciled?.()
    } catch (err) {
      await handleMutationError(err)
    } finally {
      setBusy(false);release()
    }
  }

  if (!loading && !error && !notice && !invalidated && candidates.length === 0 && refunds.length === 0) return null

  return (
    <section className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/40 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-black text-[#0f2b46]">استرداد طلاب الانتظار قبل تشكيل الدفعة (للإدارة فقط)</h4>
          <p className="text-[11px] text-slate-600">لطلاب المسار البشري المنتظرين قبل إنشاء/إطلاق دفعة، بنفس سجل المطالبات الفريد ومنع الاسترداد بعد تفعيل الدراسة.</p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={loading || busy || externalBusy} onClick={() => void manualRefresh()}>تحديث</Button>
      </div>
      {error && <p role="alert" className="rounded bg-red-50 p-2 text-red-700">{error}</p>}
      {invalidated&&!error&&<p aria-live="polite" className="rounded bg-amber-50 p-2 text-amber-800">سجل الاستردادات يحتاج إلى تحديث قبل أي إجراء.</p>}
      {notice && <p role="status" className="rounded bg-emerald-50 p-2 text-emerald-800">{notice}</p>}
      {requestable.length > 0 && (
        <form onSubmit={submitRefund} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <label className="min-w-0 space-y-1 font-bold">
            طالب انتظار قبل الدفعة
            <select
              className="h-9 w-full min-w-0 rounded-md border bg-white px-2 text-xs"
              value={selectedAdmissionId}
              disabled={actionsDisabled}
              onChange={(e) => setSelectedAdmissionId(e.target.value)}
              required
            >
              <option value="">اختر طالباً</option>
              {requestable.map((c) => (
                <option key={c.admissionId} value={c.admissionId}>
                  {c.studentName} ({c.reference}) — {(c.refundableCents / 100).toFixed(2)} {c.currency}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-0 space-y-1 font-bold">
            سبب الاسترداد
            <Input required maxLength={500} value={reason} disabled={actionsDisabled} onChange={(e) => setReason(e.target.value)} placeholder="سبب طلب الاسترداد قبل الدفعة" />
          </label>
          <Button type="submit" size="sm" disabled={actionsDisabled || !selectedRequestable || !reason.trim()}>تسجيل طلب استرداد</Button>
        </form>
      )}
      {refunds.length > 0 && (
        <div className="space-y-2">
          {refunds.map((req) => (
            <div key={req.id} className="space-y-1.5 rounded-lg border bg-white p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-black text-[#0f2b46]">
                  {req.studentName || 'طالب'} {req.admissionReference ? `(${req.admissionReference})` : ''} — {(req.dueCents / 100).toFixed(2)} {req.currency}
                </span>
                <Badge variant="outline">{refundStatusLabels[req.status] ?? req.status}</Badge>
              </div>
              <p className="text-[11px] text-slate-600">{req.reason}</p>
              {req.status === 'PAID' && req.payoutReference && <p className="text-[11px] font-bold text-emerald-700">مرجع الصرف: {req.payoutReference}</p>}
              {(req.status === 'REQUESTED' || req.status === 'APPROVED') && (settlingId !== req.id || !canSettle(req)) && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {req.status === 'REQUESTED' && (
                    <Button type="button" size="sm" variant="outline" disabled={actionsDisabled} onClick={() => { setSettlingId(req.id); setSettleDecision('APPROVED'); setSettleReason(''); setPayoutRef('') }}>اعتماد</Button>
                  )}
                  {req.status === 'APPROVED' && (
                    <Button type="button" size="sm" disabled={actionsDisabled} onClick={() => { setSettlingId(req.id); setSettleDecision('PAID'); setSettleReason(''); setPayoutRef('') }}>توثيق الصرف (PAID)</Button>
                  )}
                  <Button type="button" size="sm" variant="destructive" disabled={actionsDisabled} onClick={() => { setSettlingId(req.id); setSettleDecision('REJECTED'); setSettleReason(''); setPayoutRef('') }}>رفض</Button>
                </div>
              )}
              {settlingId === req.id && canSettle(req) && (
                <div className="space-y-2 rounded bg-slate-50 p-2">
                  <Input required maxLength={500} value={settleReason} disabled={actionsDisabled} onChange={(e) => setSettleReason(e.target.value)} placeholder="سبب القرار" />
                  {settleDecision === 'PAID' && (
                    <Input required maxLength={160} value={payoutRef} disabled={actionsDisabled} onChange={(e) => setPayoutRef(e.target.value)} placeholder="مرجع الصرف الفعلي (مطلوب)" />
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" disabled={actionsDisabled || !settleReason.trim() || (settleDecision === 'PAID' && !payoutRef.trim())} onClick={() => void submitSettle(req)}>حفظ القرار</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={actionsDisabled} onClick={() => setSettlingId(null)}>تراجع</Button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
