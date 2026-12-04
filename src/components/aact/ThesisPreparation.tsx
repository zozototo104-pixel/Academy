'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ThesisEvidence } from '@/components/aact/ThesisScientificReport'
import type { ScientificEvidence } from '@/lib/thesis-scientific-report'

type Progress = {
  phase: string | null; error: string | null; unit: string; pagesDone: number | null; totalPages: number | null;
  blankPages: number[]; missingPages: { page: number; attempts: number | null }[]; totalChunks: number; analyzedChunks: number; failedChunks: number;
  synthesisDone: number; synthesisTotal: number | null; scientificGroupsDone: number; scientificGroupsTotal: number | null;
  questionGroupsDone: number; unavailableQuestionGroups: number; discardedQuestions: number; reportAvailable: boolean; locked: boolean;
}
type Question = { id: string; current: boolean; origin: string; question: string; focus: string; expectedDiscussion?: string | null;
  evidence?: ScientificEvidence[] | null; status: string; authorName?: string | null; reviewedByName?: string | null; reviewedAt?: string | null; reviewNote?: string | null }
type Attempt = { id: string; trigger: string; state: string; beforePhase: string | null; afterPhase: string | null; startedAt: string; finishedAt: string | null; failureCode?: string | null }
type Workspace = { fileVersion: number; currentVersion: number; versions: number[]; canEdit: boolean; progress: Progress | null;
  questions: Question[]; questionCount: number; questionPage: number; questionPageSize: number;
  attempts: Attempt[]; attemptCount: number; attemptPage: number; attemptPageSize: number }
const phases: Record<string, string> = { UPLOADED: 'بانتظار القراءة', EXTRACTING: 'قراءة واستخراج', ANALYZING: 'تحليل علمي', READY: 'اكتملت المعالجة', FAILED: 'تحتاج استئنافاً' }
const states: Record<string, string> = { STARTED: 'جارية', COMPLETED: 'انتهت الخطوة', FAILED: 'فشلت', INTERRUPTED: 'انقطعت',
  DRAFT: 'مسودة سؤال', APPROVED: 'معتمد للتحضير', RETIRED: 'مستبعد' }
const errors: Record<string, string> = { STEP_FAILED: 'تعذر إكمال الخطوة', PARTIAL_SOURCE: 'مصدر غير مكتمل', LEASE_OR_VERSION_LOST: 'انتهت صلاحية المعالجة أو تغيرت النسخة', LEASE_REPLACED: 'استؤنفت بمحاولة جديدة' }
const phase = (value: string | null) => value ? phases[value] || value : 'غير مرفوع'
const count = (done: number | null, total: number | null) => total == null ? String(done ?? 0) + ' / غير محدد' : (done ?? 0) + ' / ' + total

export function ThesisPreparation({ thesisId, updatedAt }: { thesisId: string; updatedAt?: string | null }) {
  const [open, setOpen] = useState(false)
  const [version, setVersion] = useState('')
  const [questionPage, setQuestionPage] = useState(1)
  const [attemptPage, setAttemptPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [data, setData] = useState<Workspace | null>(null)
  const [loadedKey, setLoadedKey] = useState('')
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [question, setQuestion] = useState('')
  const [focus, setFocus] = useState('')
  const [discussion, setDiscussion] = useState('')
  const [retiring, setRetiring] = useState('')
  const [reason, setReason] = useState('')
  const key = [thesisId, updatedAt || '', version, questionPage, attemptPage].join(':')
  const workspace = loadedKey === key ? data : null
  useEffect(() => {
    if (!open) return
    let cancelled = false
    let loading = false
    async function load() {
      if (loading) return
      loading = true
      const params = new URLSearchParams({ thesisId, questionPage: String(questionPage), attemptPage: String(attemptPage) })
      if (version !== '') params.set('fileVersion', version)
      try {
        const result = await api<Workspace>('/api/supervisor/thesis-preparation?' + params)
        if (!cancelled) { setData(result); setError('') }
      } catch (err) {
        if (!cancelled) { setData(null); setError(err instanceof Error ? err.message : 'تعذر تحميل سجل التحضير') }
      } finally {
        loading = false
        if (!cancelled) setLoadedKey(key)
      }
    }
    void load()
    const interval = setInterval(() => { void load() }, 15_000)
    return () => { cancelled = true; clearInterval(interval) }
  }, [open, key, thesisId, version, questionPage, attemptPage, reload])
  async function act(fields: Record<string, unknown>) {
    if (!workspace?.canEdit || busy) return
    setBusy(true); setActionError('')
    try {
      await api('/api/supervisor/thesis-preparation', { method: 'POST', body: JSON.stringify({
        thesisId, fileVersion: workspace.fileVersion, ...fields,
      }) })
      setQuestion(''); setFocus(''); setDiscussion(''); setRetiring(''); setReason(''); setReload(v => v + 1)
    } catch (err) { setActionError(err instanceof Error ? err.message : 'تعذر حفظ الإجراء'); setReload(v => v + 1) }
    finally { setBusy(false) }
  }
  const progress = workspace?.progress
  return <div className="space-y-3 rounded-lg border bg-white p-3 text-xs" dir="rtl">
    <Button type="button" size="sm" variant="outline" aria-expanded={open} disabled={busy} onClick={() => { setOpen(!open); if (!open) setReload(v => v + 1) }}>
      {open ? 'إغلاق سجل التحضير' : 'تقدم المعالجة وبنك أسئلة اللجنة السري'}
    </Button>
    {open && <>
      <p className="font-normal text-slate-600">متاح للإدارة والمشرف البشري المعيّن لهذا التسجيل. الأسئلة وإجاباتها المتوقعة لا تظهر للطالب، ولا تُستخدم آلياً لاحتساب الدرجة.</p>
      {loadedKey !== key ? <p role="status">جارٍ التحميل...</p> : error ? <p role="alert" className="text-red-700">{error}</p> : workspace && <>
        <div className="flex flex-wrap items-center gap-2">
          <label>نسخة البحث <select className="rounded border p-1" value={version} disabled={busy} onChange={e => { setVersion(e.target.value); setQuestionPage(1); setAttemptPage(1); setRetiring(''); setReason('') }}>
            <option value="">الحالية ({workspace.currentVersion})</option>
            {workspace.versions.filter(v => v !== workspace.currentVersion).map(v => <option key={v} value={String(v)}>النسخة السابقة {v}</option>)}
            {version === String(workspace.currentVersion) && <option value={version}>النسخة {version}</option>}
          </select></label>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setReload(v => v + 1)}>تحديث</Button>
        </div>
        {progress && <div className="space-y-1 rounded border p-2">
          <p className="font-bold">التقدم الفعلي: {phase(progress.phase)}{progress.locked ? ' — خطوة قيد المعالجة' : ''}</p>
          <p>{progress.unit === 'PDF_PAGES' ? 'الصفحات' : 'وحدات الاستخراج'}: {count(progress.pagesDone, progress.totalPages)}</p>
          {progress.totalPages != null && progress.totalPages > 0 && <progress className="w-full" value={progress.pagesDone ?? 0} max={progress.totalPages} />}
          {progress.blankPages.length > 0 && <p>صفحات فارغة مؤكدة: {progress.blankPages.join('، ')}</p>}
          {progress.missingPages.length > 0 && <p className="text-red-700">صفحات متعذرة: {progress.missingPages.map(row => row.page + ' (' + row.attempts + ' محاولة)').join('، ')}</p>}
          <p>تلخيص المقاطع: {count(progress.analyzedChunks, progress.totalChunks)} · المقاطع الفاشلة: {progress.failedChunks}</p>
          <p>توليف الملخصات: {count(progress.synthesisDone, progress.synthesisTotal)}</p>
          <p>التقييم العلمي: {count(progress.scientificGroupsDone, progress.scientificGroupsTotal)}</p>
          <p>إعداد الأسئلة الاختياري: {count(progress.questionGroupsDone, progress.scientificGroupsTotal)} · مجموعات لم تتوفر: {progress.unavailableQuestionGroups} · استشهادات أسئلة غير صالحة: {progress.discardedQuestions}</p>
          {progress.error && <p className="text-red-700">{progress.error}</p>}
          {progress.phase === 'READY' && !progress.reportAvailable && <p>معالجة تاريخية — التقرير الموسع غير متوفر لهذه النسخة.</p>}
          {progress.phase === 'READY' && <p className="text-slate-600">اكتمال المعالجة لا يعني اعتماد الجاهزية الأكاديمية.</p>}
        </div>}
        <details className="space-y-2 rounded border p-2">
          <summary className="font-bold">سجل محاولات المعالجة ({workspace.attemptCount})</summary>
          {!workspace.attemptCount && <p>لا توجد محاولات مسجلة لهذه النسخة.</p>}
          {workspace.attempts.map(item => <div key={item.id} className="border-t pt-2">
            <p className="font-bold">{item.trigger === 'RETRY' ? 'استئناف' : 'معالجة'} — {states[item.state] || item.state}</p>
            <p>{phase(item.beforePhase)} ← {phase(item.afterPhase)}</p>
            <p>{new Date(item.startedAt).toLocaleString('ar-EG')}{item.finishedAt && ' · ' + new Date(item.finishedAt).toLocaleString('ar-EG')}</p>
            {item.failureCode && <p className="text-amber-800">{errors[item.failureCode] || 'تعذر إكمال الخطوة'}</p>}
          </div>)}
          {workspace.attemptCount > workspace.attemptPageSize && <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" disabled={workspace.attemptPage <= 1} onClick={() => setAttemptPage(workspace.attemptPage - 1)}>السابق</Button>
            <span>{workspace.attemptPage}/{Math.ceil(workspace.attemptCount / workspace.attemptPageSize)}</span>
            <Button type="button" size="sm" variant="outline" disabled={workspace.attemptPage * workspace.attemptPageSize >= workspace.attemptCount} onClick={() => setAttemptPage(workspace.attemptPage + 1)}>التالي</Button>
          </div>}
        </details>
        <p className="font-bold">بنك الأسئلة السري للنسخة {workspace.fileVersion} ({workspace.questionCount})</p>
        {workspace.canEdit && <div className="space-y-2 rounded border p-2">
          <p className="font-bold">إضافة سؤال بشري — لا تتطلب الذكاء الاصطناعي</p>
          <Input aria-label="محور السؤال" placeholder="محور السؤال" value={focus} onChange={e => setFocus(e.target.value)} maxLength={120} disabled={busy} />
          <Textarea aria-label="السؤال العلمي" placeholder="السؤال العلمي" value={question} onChange={e => setQuestion(e.target.value)} maxLength={600} disabled={busy} />
          <Textarea aria-label="محاور النقاش المتوقعة" placeholder="محاور النقاش المتوقعة (اختياري وسري)" value={discussion} onChange={e => setDiscussion(e.target.value)} maxLength={1000} disabled={busy} />
          <Button type="button" size="sm" disabled={busy || focus.trim().length < 2 || question.trim().length < 10} onClick={() => void act({ action: 'ADD', focus, question, expectedDiscussion: discussion })}>حفظ مسودة السؤال</Button>
        </div>}
        {!workspace.questionCount && <p>لا توجد أسئلة محفوظة؛ يمكن للمراجع إضافة أسئلة بشرية.</p>}
        {workspace.questions.map(item => <div key={item.id} className="space-y-2 rounded border p-2">
          <p className="font-bold">{item.focus} · {item.origin === 'AI' ? 'اقتراح آلي' : 'سؤال بشري'} · {states[item.status] || item.status}</p>
          {!item.current && <p className="text-amber-800">سؤال تاريخي لنسخة أو معالجة سابقة؛ لا يعتمد للنسخة الحالية.</p>}
          <p className="whitespace-pre-wrap break-words">{item.question}</p>
          {item.expectedDiscussion && <details><summary>محاور النقاش السرية</summary><p className="whitespace-pre-wrap break-words">{item.expectedDiscussion}</p></details>}
          {Array.isArray(item.evidence) && <ThesisEvidence evidence={item.evidence} />}
          {item.authorName && <p>المؤلف: {item.authorName}</p>}
          {item.reviewedByName && <p>المراجع: {item.reviewedByName}{item.reviewedAt ? ' · ' + new Date(item.reviewedAt).toLocaleString('ar-EG') : ''}</p>}
          {item.reviewNote && <p>{item.reviewNote}</p>}
          {workspace.canEdit && item.current && item.status !== 'RETIRED' && <div className="space-y-2">
            {item.status === 'DRAFT' && <Button type="button" size="sm" disabled={busy} onClick={() => void act({ action: 'REVIEW', questionId: item.id, status: 'APPROVED' })}>اعتماد السؤال للتحضير</Button>}
            {retiring === item.id ? <>
              <Textarea aria-label="سبب استبعاد السؤال" value={reason} onChange={e => setReason(e.target.value)} maxLength={1500} disabled={busy} />
              <Button type="button" size="sm" variant="outline" disabled={busy || reason.trim().length < 10} onClick={() => void act({ action: 'REVIEW', questionId: item.id, status: 'RETIRED', note: reason })}>تأكيد الاستبعاد</Button>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setRetiring(''); setReason('') }}>إلغاء</Button>
            </> : <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setRetiring(item.id); setReason('') }}>استبعاد السؤال</Button>}
          </div>}
        </div>)}
        {workspace.questionCount > workspace.questionPageSize && <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" disabled={workspace.questionPage <= 1 || busy} onClick={() => setQuestionPage(workspace.questionPage - 1)}>السابق</Button>
          <span>{workspace.questionPage}/{Math.ceil(workspace.questionCount / workspace.questionPageSize)}</span>
          <Button type="button" size="sm" variant="outline" disabled={workspace.questionPage * workspace.questionPageSize >= workspace.questionCount || busy} onClick={() => setQuestionPage(workspace.questionPage + 1)}>التالي</Button>
        </div>}
      </>}
      {actionError && <p role="alert" className="text-red-700">{actionError}</p>}
    </>}
  </div>
}
