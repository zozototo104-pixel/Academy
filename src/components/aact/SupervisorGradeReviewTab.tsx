'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, useAppStore } from '@/lib/store'
import { useAdminActionDialog } from '@/components/aact/AdminActionDialog'
import { runAdminSensitiveAction } from '@/lib/admin-sensitive-actions'
import { supervisorTargetQuery, type SupervisorServiceTarget } from '@/lib/supervisor-service-target'
import { createSupervisorReviewRevision, supervisorAppealKey, supervisorAppealFingerprint, supervisorAppealDecision, sendSupervisorAppealOnce, supervisorAdjustmentFingerprint, supervisorAdjustmentDecision, sendSupervisorAdjustmentOnce } from '@/lib/supervisor-appeal-confirmation'
import { useToast } from '@/hooks/use-toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ClipboardCheck, DoorOpen, Gavel, Loader2, RefreshCw } from 'lucide-react'

// مراجعة الدرجات والالتماسات عند المشرف: النتيجة تصل الطالب فور
// تصحيح الذكاء كما هي اليوم — وهنا يراجع المشرف طلابه متى شاء:
// يرى تصحيح الذكاء سؤالًا سؤالًا (المقالي خاصة)، يعدّل الدرجات
// فتتحدث نتيجة الطالب، ويبتّ في التماسات المراجعة الموجهة إليه.

function aiFeedbackText(raw: string | null): string {
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') {
      return String(parsed.feedback || parsed.summary || parsed.rationale || '').trim()
    }
  } catch { /* نص خام */ }
  return raw
}

function dateAr(value: string | null | undefined) {
  if (!value) return '—'
  try { return new Date(value).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }) } catch { return '—' }
}

function reopenAppealLabel(status: string) {
  if (status === 'PENDING') return 'بانتظار قرار الإدارة'
  if (status === 'APPROVED') return 'وافقت الإدارة'
  if (status === 'REJECTED') return 'رفضت الإدارة'
  if (status === 'ARCHIVED') return 'مؤرشف'
  return 'حالة غير معروفة'
}

function isApprovable(a: any): boolean {
  // UI is a preview only; the server rechecks assigned programme,
  // complete points, finality, appeal state and stored grade on every item.
  return a.status === 'GRADED' && typeof a.score === 'number' &&
    Number.isFinite(a.score) && a.appealStatus !== 'PENDING' && a.approvalState !== 'APPROVED'
}

function CohortResultRecommendation({ userId, programId, semester }: { userId: string; programId: string; semester: number }) {
  type Version = { eligible: boolean; version?: string; average?: number; reason?: string; current?: { id: string } | null; components?: { key: string; label: string; score: number | null; weight: number }[] }
  const [result, setResult] = useState<Version | null>(null)
  const [note, setNote] = useState('')
  const [message, setMessage] = useState('')
  const [working, setWorking] = useState(false)
  async function load() {
    setWorking(true); setMessage('')
    try {
      const params = new URLSearchParams({ userId, programId, semester: String(semester) })
      setResult(await api<Version>('/api/supervisor/flexible-semester-recommendation?' + params))
    } catch (e) {
      setResult(null); setMessage(e instanceof Error ? e.message : 'تعذر التحقق من التوصية')
    } finally { setWorking(false) }
  }
  async function recommend(version: string) {
    setWorking(true); setMessage('')
    try {
      const saved = await api<{ current: { id: string } }>('/api/supervisor/flexible-semester-recommendation', {
        method: 'POST', body: JSON.stringify({ userId, programId, semester, version, note }),
      })
      setResult(current => current ? { ...current, current: saved.current } : null)
    } catch (e) {
      setResult(null); setMessage(e instanceof Error ? e.message : 'تعذر حفظ التوصية')
    } finally { setWorking(false) }
  }
  return <section className="space-y-2 rounded-lg border p-3 text-xs">
    <div className="flex flex-wrap items-center gap-2"><strong>توصية بنتيجة الفصل {semester} للدفعات</strong><Button variant="outline" size="sm" disabled={working} onClick={() => void load()}>فحص نسخة النتيجة</Button></div>
    {message && <p role="alert">{message}</p>}
    {result && <>
      {result.average != null && <p>المعدل الرسمي: {result.average} / 100</p>}
      <ul>{result.components?.map(c => <li key={c.key}>{c.label}: {c.score ?? '—'} (الوزن الرسمي {c.weight})</li>)}</ul>
      {result.current ? <p role="status">التوصية محفوظة على هذه النسخة؛ القرار بيد الإدارة.</p> :
        result.eligible && result.version ? <div className="flex flex-wrap items-center gap-2"><Input maxLength={400} aria-label="ملاحظة التوصية" placeholder="ملاحظة اختيارية" value={note} onChange={e => setNote(e.target.value)} /><Button type="button" size="sm" disabled={working} onClick={() => { if (result.version) void recommend(result.version) }}>إرسال توصية للإدارة</Button></div> :
        <p>{result.reason || 'النتيجة غير جاهزة للتوصية'}</p>}
    </>}
  </section>
}

export function SupervisorGradeReviewTab({ focus, target }: { focus?: { type: 'PROGRAM' | 'UNIT'; id: string; nonce: number } | null; target?:SupervisorServiceTarget }) {
  const { toast } = useToast()
  const { confirmAction, dialog: appealDialog } = useAdminActionDialog()
  const targetQuery=target?supervisorTargetQuery(target):''
  const appealLock=useRef(false)
  const loadRevision=useRef(createSupervisorReviewRevision())
  const [appealActorId,setAppealActorId]=useState<string|null>(null)
  const [loadedRevision,setLoadedRevision]=useState(-1)
  const openDetailRef = useRef<(type: string, id: string) => void>(() => {})
  const [appeals, setAppeals] = useState<any[]>([])
  const [reopenAppeals, setReopenAppeals] = useState<any[]>([])
  const [attempts, setAttempts] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [detail, setDetail] = useState<any>(null)
  const [detailActorId,setDetailActorId]=useState<string|null>(null)
  const [detailRevision,setDetailRevision]=useState(-1)
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [appealDrafts, setAppealDrafts] = useState<Record<string, { response: string; finalScore: string }>>({})
  const [expandedStudents, setExpandedStudents] = useState<Record<string, boolean>>({})
  const [bulkConfirmKey, setBulkConfirmKey] = useState<string | null>(null)
  const [bulkBusy, setBulkBusy] = useState<string | null>(null)
  const [bulkReport, setBulkReport] = useState<string | null>(null)

  const load = useCallback(async () => {
    const revision=loadRevision.current.advance()
    setAppealActorId(null)
    try {
      // Keep the successful list visible if the other endpoint fails.
      // An API error must never be reported as "no appeals/attempts".
      const [a, t, r] = await Promise.allSettled([
        api<{ appeals: any[]; actorId?:string }>('/api/supervisor/appeals'+(targetQuery?'?'+targetQuery:'')),
        api<{ attempts: any[] }>('/api/supervisor/grade-review'+(targetQuery?'?'+targetQuery:'')),
        api<{ appeals: any[] }>('/api/supervisor/appeals?view=reopen'+(targetQuery?'&'+targetQuery:'')),
      ])
      if(revision!==loadRevision.current.snapshot())return
      if (a.status === 'fulfilled') { setAppeals(a.value.appeals || []); setAppealActorId(a.value.actorId||null); setLoadedRevision(revision) }
      if (t.status === 'fulfilled') setAttempts(t.value.attempts || [])
      if (r.status === 'fulfilled') setReopenAppeals(r.value.appeals || [])
      const failures = [
        a.status === 'rejected' ? `الالتماسات: ${a.reason instanceof Error ? a.reason.message : 'تعذر التحميل'}` : null,
        t.status === 'rejected' ? `المحاولات: ${t.reason instanceof Error ? t.reason.message : 'تعذر التحميل'}` : null,
        r.status === 'rejected' ? `إعادة الفتح: ${r.reason instanceof Error ? r.reason.message : 'تعذر التحميل'}` : null,
      ].filter(Boolean)
      setLoadError(failures.length ? failures.join(' — ') : null)
    } finally { if(revision===loadRevision.current.snapshot())setLoading(false) }
  }, [targetQuery])

  useEffect(() => {
    const revisionScope=loadRevision.current
    setDetail(null);setAppeals([]);setAttempts([]);setReopenAppeals([]);setLoading(true);void load()
    return revisionScope.invalidate
  }, [load])

  const openDetail = async (type: string, id: string) => {
    const revision=loadRevision.current.snapshot()
    try {
      const d = await api<{ attempt: any;actorId?:string }>(`/api/supervisor/grade-review?type=${type}&id=${encodeURIComponent(id)}${targetQuery?'&'+targetQuery:''}`)
      if(revision!==loadRevision.current.snapshot() || (target&&(d.attempt?.student?.id!==target.studentId||d.attempt?.exam?.programId!==target.programId)))return
      setDetail(d.attempt)
      setDetailActorId(d.actorId??null)
      setDetailRevision(revision)
      setEdits({})
    } catch (e: any) {
      toast({ title: 'تعذر فتح المحاولة', description: e?.message || '', variant: 'destructive' })
    }
  }

  // وصول مباشر من بطاقة الطالب (تبويب الاختبارات): افتح نفس المحاولة فورًا.
  useEffect(() => { openDetailRef.current = openDetail })
  useEffect(() => {
    if (!focus?.id) return
    const timer = window.setTimeout(() => openDetailRef.current(focus.type, focus.id), 80)
    return () => window.clearTimeout(timer)
  }, [focus?.nonce]) // eslint-disable-line react-hooks/exhaustive-deps

  const adjustmentScope=useRef<{detail:any;edits:typeof edits;actorId:string|null;revision:number;targetQuery:string}|null>(null)
  useEffect(()=>{
    adjustmentScope.current={detail,edits,actorId:detailActorId,revision:detailRevision,targetQuery}
    return ()=>{adjustmentScope.current=null}
  },[detail,edits,detailActorId,detailRevision,targetQuery])
  const saveAdjustments = async () => {
    if(!detail||appealLock.current||saving||bulkBusy!==null)return
    const decision=supervisorAdjustmentDecision(detail,edits)
    if(!decision){toast({title:'لا توجد درجات معدّلة صالحة',description:'تحقق من القيم وأعد المحاولة.'});return}
    const opening=adjustmentScope.current
    const fingerprint=supervisorAdjustmentFingerprint(detail)
    const initialStoreId=useAppStore.getState().user?.id??null
    const isCurrent=()=>{
      const scope=adjustmentScope.current,storeId=useAppStore.getState().user?.id??null
      return !!scope&&scope===opening&&!!scope.actorId&&scope.revision===loadRevision.current.snapshot()&&scope.targetQuery===targetQuery&&storeId===initialStoreId&&(!storeId||storeId===scope.actorId)&&
        !!scope.detail&&supervisorAdjustmentFingerprint(scope.detail)===fingerprint&&JSON.stringify(scope.edits)===JSON.stringify(edits)&&
        (!target||(scope.detail.student.id===target.studentId&&scope.detail.exam.programId===target.programId))
    }
    const stale=()=>toast({title:'تغيّرت المحاولة أو الدرجات أو جلسة المشرف',description:'لم تُرسل المراجعة. أعد فتح المحاولة وأكّد مجددًا.',variant:'destructive'})
    let sent=false
    try{
      const result=await runAdminSensitiveAction(appealLock,{
        isCurrent,
        confirm:()=>confirmAction({title:'تأكيد مراجعة الدرجات وأثرها على الالتماس',description:decision.description,confirmLabel:'اعتماد المراجعة',tone:'warning'}),
        execute:async()=>{
          setSaving(true)
          const fresh=await api<{attempt:any;actorId?:string}>(`/api/supervisor/grade-review?type=${detail.type}&id=${encodeURIComponent(detail.id)}${targetQuery?'&'+targetQuery:''}`)
          if(!isCurrent()||fresh.actorId!==opening?.actorId||!fresh.attempt||supervisorAdjustmentFingerprint(fresh.attempt)!==fingerprint){stale();setDetail(null);await load();return}
          sent=true
          const r=await sendSupervisorAdjustmentOnce(fetch,decision.payload)
          toast({title:`اعتُمدت المراجعة — النتيجة الجديدة ${r.score}%`,description:r.passed?'الطالب ناجح بهذه النتيجة':'النتيجة دون حد النجاح'})
          setDetail(null)
          await load()
        },
      })
      if(result==='stale')stale()
    }catch(e:any){
      if(!sent)toast({title:'تعذر التحقق من المحاولة',description:'لم تُرسل المراجعة.',variant:'destructive'})
      else if(!e?.status||e.status>=500)toast({title:'نتيجة المراجعة غير مؤكدة',description:'حدّث السجل الرسمي قبل أي إعادة؛ لن تُرسل المراجعة تلقائيًا مرة أخرى.',variant:'destructive'})
      else toast({title:'تعذر اعتماد المراجعة',description:e?.message||'',variant:'destructive'})
      setDetail(null);await load()
    }finally{setSaving(false)}
  }

  // مصادقة الدرجة رسميًا (المرحلة 2): سجل اعتماد محفوظ مستقل عن مراجعة
  // التصحيح أعلاه. الخادم هو الحكم — درجة غير نهائية أو طالب غير طلابي
  // يُرفض من المسار نفسه وتظهر رسالته.
  const approveOfficialGrade = async () => {
    if (!detail || appealLock.current || saving || bulkBusy!==null) return
    // Do not certify a previously stored score while edited answer marks
    // are still sitting only in the supervisor's browser.
    const unsaved = Object.entries(edits).some(([answerId, value]) => {
      if (value.trim() === '') return false
      const answer = detail.answers.find((item: any) => item.answerId === answerId)
      return answer && Number(value) !== answer.points
    })
    if (unsaved) {
      toast({ title: 'هناك درجات معدّلة لم تُحفظ', description: 'اعتمد التعديلات وتحديث النتيجة أولًا، ثم افتح المحاولة للمصادقة الرسمية.', variant: 'destructive' })
      return
    }
    setSaving(true)
    try {
      await api('/api/supervisor/grade-approvals', {
        method: 'POST',
        body: JSON.stringify({
          targetType: detail.type === 'PROGRAM' ? 'PROGRAM_EXAM' : 'UNIT_EXAM',
          attemptId: detail.id,
        }),
      })
      toast({ title: 'تمت مصادقة الدرجة رسميًا', description: 'الاعتماد محفوظ بسجلّه (مَن ومتى والقيمة)، وأي تعديل لاحق على الدرجة يُبطله تلقائيًا.' })
      setDetail(null)
      await load()
    } catch (e: any) {
      toast({ title: 'تعذرت مصادقة الدرجة', description: e?.message || '', variant: 'destructive' })
    } finally { setSaving(false) }
  }

  const runBulk = async (key: string, items: any[]) => {
    if (bulkBusy || saving || appealLock.current) return
    const eligible = items.filter(isApprovable)
    if (!eligible.length) return
    if (bulkConfirmKey !== key) { setBulkConfirmKey(key); return }
    setBulkConfirmKey(null)
    setBulkBusy(key)
    try {
      const response = await api<{ report: {
        approved: number; alreadyApproved: number; rejected: number
        results: { ok: boolean; code?: string }[]
      } }>('/api/supervisor/grade-approvals', {
        method: 'POST',
        body: JSON.stringify({
          bulk: true,
          items: eligible.map((a) => ({
            targetType: a.type === 'PROGRAM' ? 'PROGRAM_EXAM' : 'UNIT_EXAM',
            attemptId: a.id,
          })),
        }),
      })
      const report = response.report
      const infrastructure = report.results.filter((item) => item.code === 'INTERNAL_ERROR').length
      const ruledOut = report.rejected - infrastructure
      setBulkReport(`صودقت ${report.approved} درجة جديدة · ${report.alreadyApproved} مصادقة سابقًا · ${ruledOut} مرفوضة بشروط المصادقة · ${infrastructure} أخطاء خادم.`)
      toast({
        title: infrastructure ? 'اكتملت المصادقة مع أخطاء خادم' : 'اكتملت المصادقة الجماعية',
        description: `جديدة: ${report.approved} · مرفوضة: ${ruledOut} · أخطاء خادم: ${infrastructure}`,
        ...(infrastructure ? { variant: 'destructive' as const } : {}),
      })
      await load()
    } catch (error: any) {
      toast({ title: 'تعذرت المصادقة الجماعية', description: error?.message || '', variant: 'destructive' })
    } finally { setBulkBusy(null) }
  }

  const appealScope=useRef<{actorId:string|null; revision:number; targetQuery:string; appeals:any[]; drafts:typeof appealDrafts}|null>(null)
  useEffect(()=>{
    appealScope.current={actorId:appealActorId,revision:loadedRevision,targetQuery,appeals,drafts:appealDrafts}
    return ()=>{appealScope.current=null}
  },[appealActorId,loadedRevision,targetQuery,appeals,appealDrafts])

  const resolveAppeal = async (appeal: any, action: 'APPROVE' | 'REJECT') => {
    const key=supervisorAppealKey(appeal)
    const draft = appealDrafts[key] || { response: '', finalScore: '' }
    const decision=supervisorAppealDecision(appeal,draft,action)
    if(!decision){toast({title:'تعذر تأكيد القرار',description:'تحقق من الطالب والبرنامج والدرجة النهائية (0–100 عند القبول).',variant:'destructive'});return}
    if(appealLock.current||saving||bulkBusy!==null)return
    const opening=appealScope.current
    const fingerprint=supervisorAppealFingerprint(appeal)
    const initialStoreId=useAppStore.getState().user?.id??null
    const isCurrent=()=>{
      const scope=appealScope.current,storeId=useAppStore.getState().user?.id??null
      if(!scope||scope!==opening||!scope.actorId||scope.revision!==loadRevision.current.snapshot()||scope.targetQuery!==targetQuery||storeId!==initialStoreId||storeId&&storeId!==scope.actorId)return false
      const row=scope.appeals.find(a=>supervisorAppealKey(a)===key)
      const currentDraft=scope.drafts[key]||{response:'',finalScore:''}
      return !!row && supervisorAppealFingerprint(row)===fingerprint && JSON.stringify(currentDraft)===JSON.stringify(draft)
        && (!target||(row.student.id===target.studentId&&row.exam.programId===target.programId))
    }
    const stale=()=>toast({title:'تغيّر الطالب أو الالتماس أو جلسة المشرف',description:'لم يُرسل القرار. حدّث القائمة وأعد التأكيد.',variant:'destructive'})
    let sent=false
    try{
      const result=await runAdminSensitiveAction(appealLock,{
        isCurrent,
        confirm:()=>confirmAction({title:action==='APPROVE'?'تأكيد قبول الالتماس واعتماد الدرجة':'تأكيد رفض الالتماس',description:decision.description,confirmLabel:action==='APPROVE'?'قبول واعتماد الدرجة':'رفض الالتماس',tone:action==='APPROVE'?'warning':'danger'}),
        execute:async()=>{
          setSaving(true)
          const fresh=await api<{appeals:any[];actorId?:string}>('/api/supervisor/appeals'+(targetQuery?'?'+targetQuery:''))
          const row=fresh.appeals?.find(a=>supervisorAppealKey(a)===key)
          if(!isCurrent()||fresh.actorId!==opening?.actorId||!row||supervisorAppealFingerprint(row)!==fingerprint){stale();await load();return}
          sent=true
          await sendSupervisorAppealOnce(fetch,decision.payload)
          toast({ title: action === 'APPROVE' ? 'قُبل الالتماس واعتُمدت الدرجة' : 'رُفض الالتماس وبقيت النتيجة' })
          await load()
        },
      })
      if(result==='stale')stale()
    }catch(e:any){
      if(!sent)toast({title:'تعذر التحقق من الالتماس',description:'لم يُرسل القرار. أعد تحميل القائمة.',variant:'destructive'})
      else if(!e?.status||e.status>=500)toast({title:'نتيجة القرار غير مؤكدة',description:'حدّث السجل الرسمي قبل أي إعادة؛ لن يُعاد إرسال القرار تلقائيًا.',variant:'destructive'})
      else toast({title:'تعذر البت في الالتماس',description:e?.message||'',variant:'destructive'})
      await load()
    }finally{setSaving(false)}
  }

  if (loading) return <div className="flex h-40 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-[#c9a227]" /></div>

  // تجميع المحاولات حسب الطالب: كل طالب باسمه، وكل محاولة باسم امتحانها.
  const attemptsByStudent: { key: string; name: string; items: any[] }[] = []
  {
    const byStudent = new Map<string, { key: string; name: string; items: any[] }>()
    for (const a of attempts) {
      const key = a.student?.id || a.student?.name || '—'
      if (!byStudent.has(key)) byStudent.set(key, { key, name: a.student?.name || 'طالب', items: [] })
      byStudent.get(key)!.items.push(a)
    }
    attemptsByStudent.push(...byStudent.values())
  }

  return (
    <div className="w-full min-w-0 max-w-full space-y-5 overflow-x-hidden" dir="rtl">
      {appealDialog}
      {loadError && <div role="alert" className="break-words rounded-xl border border-red-300 bg-red-50 p-3 text-xs font-bold text-red-800">تعذر تحميل بعض بيانات المشرف: {loadError} <button type="button" onClick={() => void load()} className="mr-2 underline">إعادة المحاولة</button></div>}
      <Card className="w-full min-w-0 overflow-hidden"><CardContent className="min-w-0 space-y-3 p-3 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-base font-black text-[#0f2b46]"><DoorOpen className="h-5 w-5 text-[#a8841a]" /> التماسات إعادة فتح طلابي ({reopenAppeals.length})</h3>
          <Button size="sm" variant="outline" onClick={() => void load()}><RefreshCw className="ml-1 h-4 w-4" /> تحديث</Button>
        </div>
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-900">هذه القائمة للاطلاع والمتابعة فقط. قرار إعادة فتح الفصل أو الوحدة أو الواجب من صلاحية الإدارة وحدها؛ مراجعة درجات الامتحانات مستقلة أدناه.</p>
        {!reopenAppeals.length && !loadError && <p className="text-xs font-bold text-slate-500">لا توجد التماسات إعادة فتح لطلابك حاليًا.</p>}
        {reopenAppeals.map((a) => (
          <article key={a.id} className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs font-bold leading-6 text-slate-700 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-black text-[#0f2b46]">{a.studentName}</p>
                <p>{a.programTitle} · الفصل {a.semester} · {a.unitId ? `وحدة: ${a.unitTitle || 'غير محددة'}` : 'التماس فصلي للواجبات غير المرتبطة بوحدة'}</p>
              </div>
              <Badge variant="outline" className={a.status === 'PENDING' ? 'border-amber-300 text-amber-800' : a.status === 'APPROVED' ? 'border-emerald-300 text-emerald-800' : 'border-slate-300 text-slate-600'}>
                {reopenAppealLabel(a.status)}
              </Badge>
            </div>
            <p className="rounded-lg bg-slate-50 p-2">سبب الطالب: {a.reason}</p>
            <p className="text-slate-500">قُدّم: {dateAr(a.createdAt)} · {a.status === 'PENDING' ? `مهلة قرار الإدارة: ${dateAr(a.decisionDeadline)}` : a.decidedAt ? `صدر القرار: ${dateAr(a.decidedAt)}` : 'لا يوجد قرار مسجل'}</p>
            {a.decisionNote && <p className="rounded-lg bg-blue-50 p-2">ملاحظة الإدارة: {a.decisionNote}</p>}
          </article>
        ))}
      </CardContent></Card>
      <Card className={`w-full min-w-0 overflow-hidden ${appeals.length ? 'border-red-200' : ''}`}><CardContent className="min-w-0 space-y-3 p-3 sm:p-5">
        <h3 className="flex items-center gap-2 text-base font-black text-[#0f2b46]"><Gavel className="h-5 w-5 text-[#a8841a]" /> التماسات مراجعة بانتظار بتّك ({appeals.length})</h3>
        {!appeals.length && <p className="text-xs font-bold text-slate-500">لا التماسات معلّقة من طلابك. الالتماس يصلك فقط من طالب معيّن عليك أنت.</p>}
        {appeals.map((a) => {
          const draft = appealDrafts[supervisorAppealKey(a)] || { response: '', finalScore: '' }
          return (
            <div key={`${a.type}-${a.id}`} className="space-y-2 rounded-2xl border border-red-100 bg-red-50/50 p-4 text-xs font-bold leading-6 text-slate-600">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-black text-[#0f2b46]">{a.student.name}</span>
                <Badge variant="outline" className="text-[10px]">{a.type === 'UNIT' ? `امتحان وحدة: ${a.exam.unitTitle || ''}` : 'امتحان فصلي'}</Badge>
                <span>{a.exam.title} — {a.exam.programTitle}</span>
                <Badge className="bg-white text-slate-700 hover:bg-white">النتيجة الحالية: {a.finalScore ?? a.score ?? '—'}%</Badge>
                <span className="text-slate-400">{dateAr(a.appealedAt)}</span>
              </div>
              <p className="rounded-xl bg-white p-3">سبب الالتماس: {a.appealReason}</p>
              <div className="flex flex-wrap items-end gap-2">
                <Button size="sm" variant="outline" className="text-[11px] font-bold" onClick={() => void openDetail(a.type, a.id)}>مراجعة الإجابات أولًا</Button>
                <label className="space-y-1 text-[11px] font-black text-slate-500">درجة نهائية عند القبول
                  <Input type="number" min={0} max={100} value={draft.finalScore} onChange={(e) => setAppealDrafts((s) => ({ ...s, [supervisorAppealKey(a)]: { ...draft, finalScore: e.target.value } }))} className="w-28 bg-white" />
                </label>
                <label className="min-w-52 flex-1 space-y-1 text-[11px] font-black text-slate-500">ردّك للطالب
                  <Input maxLength={2000} value={draft.response} onChange={(e) => setAppealDrafts((s) => ({ ...s, [supervisorAppealKey(a)]: { ...draft, response: e.target.value } }))} className="bg-white" placeholder="اختياري — يصل الطالب مع القرار" />
                </label>
                <Button size="sm" disabled={saving||!appealActorId} className="bg-emerald-600 text-[11px] font-black hover:bg-emerald-700" onClick={() => void resolveAppeal(a, 'APPROVE')}>قبول واعتماد الدرجة</Button>
                <Button size="sm" disabled={saving||!appealActorId} variant="outline" className="text-[11px] font-black text-red-600" onClick={() => void resolveAppeal(a, 'REJECT')}>رفض الالتماس</Button>
              </div>
            </div>
          )
        })}
      </CardContent></Card>

      <Card className="w-full min-w-0 overflow-hidden"><CardContent className="min-w-0 space-y-3 p-3 sm:p-5">
        <h3 className="flex flex-wrap items-center gap-2 break-words text-base font-black text-[#0f2b46]"><ClipboardCheck className="h-5 w-5 shrink-0 text-[#a8841a]" /> محاولات طلابي المصححة — مراجعة وتعديل ({attempts.length})</h3>
        <p className="break-words text-[11px] font-bold leading-6 text-slate-500">النتيجة وصلت الطالب فور تصحيح الذكاء. مراجعتك هنا لاحقة: افتح محاولة الطالب لتراجع الإجابات وتعدّل درجاتها، ثم صادق على الدرجة رسميًا إذا كانت نهائية.</p>
        {attempts.some(isApprovable) && (
          <Button size="sm" disabled={bulkBusy !== null || saving} className="w-full whitespace-normal bg-emerald-600 py-3 text-xs font-black text-white hover:bg-emerald-700" onClick={() => void runBulk('ALL', attempts)}>
            {bulkBusy === 'ALL' ? 'جارٍ تنفيذ المصادقة...' : bulkConfirmKey === 'ALL'
              ? 'اضغط مرة ثانية لتأكيد مصادقة جميع الدرجات النهائية غير المصادقة (' + attempts.filter(isApprovable).length + ')'
              : 'مصادقة كل الدرجات النهائية غير المصادقة (' + attempts.filter(isApprovable).length + ')'}
          </Button>
        )}
        {bulkReport && <p role="status" className="break-words rounded-xl bg-emerald-50 p-3 text-xs font-bold leading-6 text-emerald-800">{bulkReport}</p>}
        {!attempts.length && !loadError && <p className="text-xs font-bold text-slate-500">لا محاولات مصححة بعد لطلابك.</p>}
        <div className="space-y-2">
          {attemptsByStudent.map((group) => {
            const pending = group.items.filter(isApprovable).length
            const expanded = expandedStudents[group.key] === true
            return (
              <div key={group.key} className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <div className="flex min-w-0 flex-col gap-2 p-3 sm:flex-row sm:items-center">
                  <button type="button" aria-expanded={expanded} onClick={() => setExpandedStudents((previous) => ({ ...previous, [group.key]: !expanded }))} className="min-w-0 flex-1 break-words text-right text-sm font-black text-[#0f2b46]">
                    {expanded ? '▾ ' : '▸ '}{group.name}
                    <span className="mr-2 text-[11px] font-bold text-slate-500">({group.items.length} محاولة · {pending} بانتظار المصادقة)</span>
                  </button>
                  {pending > 0 && (
                    <Button size="sm" disabled={bulkBusy !== null || saving} className="w-full shrink-0 bg-emerald-600 text-xs font-black text-white hover:bg-emerald-700 sm:w-auto" onClick={() => void runBulk(group.key, group.items)}>
                      {bulkBusy === group.key ? 'جارٍ التنفيذ...' : bulkConfirmKey === group.key ? 'تأكيد مصادقة ' + pending + ' درجة؟' : 'مصادقة الكل (' + pending + ')'}
                    </Button>
                  )}
                </div>
                {expanded && <div className="space-y-2 border-t bg-slate-50/70 p-2 sm:p-3">
                  {group.items.map((a) => (
                    <div key={[a.type,a.id].join(':')} className="min-w-0 break-words rounded-xl border border-slate-100 bg-white p-3 text-xs font-bold text-slate-600 [overflow-wrap:anywhere]">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="min-w-0 break-words text-sm font-black text-[#0f2b46]">{a.exam.title}</span>
                        <Badge variant="outline" className="text-[10px]">{a.type === 'UNIT' ? 'وحدة: ' + (a.exam.unitTitle || '') : 'امتحان فصلي'}</Badge>
                        <Badge variant="outline">{a.score ?? '—'}%</Badge>
                        {a.approvalState === 'APPROVED' ? <Badge className="bg-emerald-100 text-emerald-800">مصادقة رسميًا</Badge> :
                         a.approvalState === 'STALE' ? <Badge className="bg-amber-100 text-amber-800">مصادقة قديمة — الدرجة تغيّرت</Badge> :
                         a.status === 'GRADED' ? <Badge className="bg-red-100 text-red-700">غير مصادقة</Badge> : null}
                        {a.status === 'NEEDS_REVIEW' && <Badge className="bg-red-100 text-red-700">تحتاج مراجعة</Badge>}
                        {a.appealStatus === 'PENDING' && <Badge className="bg-red-600 text-white">عليها التماس</Badge>}
                        {a.reviewedAt && <Badge variant="outline">رُوجعت بشريًا</Badge>}
                        <Button size="sm" className="w-full bg-[#0f2b46] text-[11px] font-bold hover:bg-[#12365c] sm:mr-auto sm:w-auto" onClick={() => void openDetail(a.type, a.id)}>مراجعة التصحيح والمصادقة</Button>
                      </div>
                      <p className="mt-2 break-words text-[11px] text-slate-400">{a.exam.programTitle} — سُلّمت {dateAr(a.submittedAt)}</p>
                    </div>
                  ))}
                </div>}
              </div>
            )
          })}
        </div>
      </CardContent></Card>

      <Dialog open={!!detail} onOpenChange={(open) => { if (!open) setDetail(null) }}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto rounded-3xl" dir="rtl">
          {detail && (
            <div className="space-y-4">
              <DialogHeader>
                <DialogTitle className="font-black text-[#0f2b46]">مراجعة تصحيح — {detail.student.name}</DialogTitle>
                <DialogDescription className="font-bold leading-6">
                  {detail.exam.title} ({detail.exam.programTitle}) — النتيجة الحالية: {detail.finalScore ?? detail.score ?? '—'}% — حد النجاح {detail.exam.passScore}%
                  {detail.appealStatus === 'PENDING' && <span className="text-red-600"> — على هذه المحاولة التماس معلّق: «{detail.appealReason}» (اعتماد تعديلك يقفله تلقائيًا)</span>}
                </DialogDescription>
              </DialogHeader>
              {detail.exam.programId && detail.exam.semester && <CohortResultRecommendation key={detail.id} userId={detail.student.id} programId={detail.exam.programId} semester={detail.exam.semester} />}
              <div className="space-y-3">
                {detail.answers.map((a: any) => (
                  <div key={a.answerId} className="space-y-2 rounded-2xl border border-slate-100 bg-slate-50/70 p-4 text-xs font-bold leading-6 text-slate-600">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="text-[10px]">{a.order}. {a.questionType}</Badge>
                      {a.questionType === 'MCQ' || a.questionType === 'TF' ? (
                        a.isCorrect ? <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">صحيحة</Badge> : <Badge className="bg-red-100 text-red-700 hover:bg-red-100">خاطئة</Badge>
                      ) : null}
                      <span className="mr-auto flex items-center gap-1.5">
                        <span className="text-slate-500">درجة الذكاء: {a.points ?? '—'} / {a.maxPoints}</span>
                        <Input
                          type="number" min={0} max={a.maxPoints} step="0.5"
                          placeholder={a.points == null ? '' : String(a.points)}
                          value={edits[a.answerId] ?? ''}
                          onChange={(e) => setEdits((s) => ({ ...s, [a.answerId]: e.target.value }))}
                          className="w-24 bg-white text-center"
                        />
                      </span>
                    </div>
                    <p className="text-slate-800">{a.question}</p>
                    {a.studentAnswer ? <p className="rounded-xl bg-white p-2.5">إجابة الطالب: {a.studentAnswer}</p> : a.selectedOption != null ? <p>اختار الطالب الخيار رقم {a.selectedOption + 1}</p> : <p className="text-slate-400">لا إجابة مكتوبة.</p>}
                    {a.modelAnswer && <p className="text-slate-500">الإجابة النموذجية: {a.modelAnswer}</p>}
                    {a.correctAnswer != null && <p className="text-emerald-700">الإجابة الصحيحة: خيار رقم {Number(a.correctAnswer) + 1}</p>}
                    {aiFeedbackText(a.aiFeedback) && <p className="rounded-xl bg-[#fffaf0] p-2.5 text-[#7a5b13]">تعليل الذكاء: {aiFeedbackText(a.aiFeedback)}</p>}
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void saveAdjustments()} disabled={saving} className="bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]">
                  {saving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null} اعتماد التعديلات وتحديث النتيجة
                </Button>
                <Button onClick={() => void approveOfficialGrade()} disabled={saving} className="bg-emerald-600 font-black text-white hover:bg-emerald-700">
                  مصادقة الدرجة رسميًا
                </Button>
                <p className="text-[11px] font-bold text-slate-400">اترك خانة الدرجة فارغة لما لا تريد تغييره.</p>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
