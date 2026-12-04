'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ThesisPlanHistory } from '@/components/aact/ThesisPlanHistory'
import { ThesisDrafts } from '@/components/aact/ThesisDrafts'
import { ThesisFileReport, type ArchivedThesisFile } from '@/components/aact/ThesisFileReport'
import { ThesisPreparation } from '@/components/aact/ThesisPreparation'
import { defenseModes } from '@/lib/thesis-meeting'
import type { ThesisDigest } from '@/lib/thesis-digest'

type Candidate = { id: string; name: string }
type Research = { id: string; title: string; abstract: string; status: string; planVersion: number; fileVersion: number;
  updatedAt: string; extractionStatus?: string | null; extractionError?: string | null; digest?: Partial<ThesisDigest> | null;
  versions?: ArchivedThesisFile[]; supervisorReadyVersion?: number | null; downloadUrl?: string | null }
type Entry = { id: string; planVersion: number; fileVersion: number; stage: string; kind: string; note: string; authorName: string; authorRole: string; visibleToStudent: boolean;
  proposedScore?: number | null; recommendation?: string | null; proposedDate?: string | null; proposedMode?: string | null; proposedCommittee?: string[] | null; createdAt: string }
type Workspace = { id: string; title: string; status: string; planVersion: number; fileVersion: number; total: number; page: number; pageSize: number; entries: Entry[];
  isStudent: boolean; canMessage: boolean; canPlan: boolean; canRecommend: boolean; canPropose: boolean; canAssign: boolean; canDelegate: boolean;
  hasReviewerGrant: boolean; hasPlanGrant: boolean; scopeRevision?: string | null; candidates: Candidate[]; assignedReviewer?: Candidate | null; delegated: boolean; staffResearch?: Research | null }
const labels: Record<string, string> = { MESSAGE: 'مراسلة بحثية', INTERNAL_NOTE: 'ملاحظة داخلية سرية', WRITTEN_RECOMMENDATION: 'توصية ودرجة مكتوبة مقترحة', DEFENSE_PROPOSAL: 'مقترح موعد ولجنة',
  PLAN: 'الخطة', FINAL: 'البحث النهائي', DEFENSE: 'المناقشة', RESULT: 'النتيجة', READY: 'يوصى بالجاهزية', NEEDS_REVISION: 'يحتاج تعديلاً', NOT_READY: 'غير جاهز' }
const modes = Object.entries(defenseModes)
type EntryKind = 'MESSAGE' | 'INTERNAL_NOTE' | 'WRITTEN_RECOMMENDATION' | 'DEFENSE_PROPOSAL'
const emptyDrafts = (): Record<EntryKind, string> => ({ MESSAGE: '', INTERNAL_NOTE: '', WRITTEN_RECOMMENDATION: '', DEFENSE_PROPOSAL: '' })
const draftLabels: Record<EntryKind, string> = {
  MESSAGE: 'نص المراسلة الظاهر للطالب',
  INTERNAL_NOTE: 'نص الملاحظة الداخلية السرية',
  WRITTEN_RECOMMENDATION: 'نص التوصية العلمية السرية',
  DEFENSE_PROPOSAL: 'نص مقترح المناقشة السري',
}
type SupervisionProps = { thesisId: string; updatedAt?: string | null; reviewerWorkspace?: boolean }
export function ThesisSupervision(props: SupervisionProps) {
  // Never carry unsent notes, reviewer selection, grades or proposals across research IDs.
  return <ThesisSupervisionWorkspace key={props.thesisId} {...props} />
}
function ThesisSupervisionWorkspace({ thesisId, updatedAt, reviewerWorkspace = false }: SupervisionProps) {
  const [open, setOpen] = useState(reviewerWorkspace)
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [data, setData] = useState<Workspace | null>(null)
  const [loadedKey, setLoadedKey] = useState('')
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  // Private drafts never become public messages or review decisions, even
  // when the user changes the selected action before saving.
  const [drafts, setDrafts] = useState(emptyDrafts)
  const [grantReason, setGrantReason] = useState('')
  const [planDecisionNote, setPlanDecisionNote] = useState('')
  const [finalDecisionNote, setFinalDecisionNote] = useState('')
  const [kind, setKind] = useState<EntryKind>('MESSAGE')
  const note = drafts[kind]
  const [reviewerId, setReviewerId] = useState('')
  const [candidateSearch, setCandidateSearch] = useState('')
  const [candidateQuery, setCandidateQuery] = useState('')
  const [score, setScore] = useState('')
  const [recommendation, setRecommendation] = useState('READY')
  const [date, setDate] = useState('')
  const [mode, setMode] = useState('ACADEMY')
  const [committee, setCommittee] = useState('')
  const key = [thesisId, updatedAt || '', page, reload, candidateQuery].join(':')
  const workspace = loadedKey === key ? data : null
  useEffect(() => {
    if (!open) return
    let cancelled = false
    api<Workspace>('/api/thesis/supervision?' + new URLSearchParams({ thesisId, page: String(page), reviewerQuery: candidateQuery }))
      .then(value => { if (!cancelled) { setData(value); setError('') } })
      .catch(err => { if (!cancelled) { setData(null); setError(err instanceof Error ? err.message : 'تعذر تحميل مساحة البحث') } })
      .finally(() => { if (!cancelled) setLoadedKey(key) })
    return () => { cancelled = true }
  }, [open, thesisId, page, key, candidateQuery])
  async function act(action: string, submittedNote: string, fields: Record<string, unknown> = {}) {
    if (!workspace || busy) return
    setBusy(true); setActionError(''); setNotice('')
    try {
      if (action === 'READY' || action === 'REQUEST_FINAL_REVISION') {
        await api('/api/supervisor/thesis-decision', { method: 'POST', body: JSON.stringify({ id: thesisId, fileVersion: workspace.fileVersion, action, note: submittedNote.trim() }) })
      } else {
        await api('/api/thesis/supervision', { method: 'POST', body: JSON.stringify({
          thesisId, action, planVersion: workspace.planVersion, fileVersion: workspace.fileVersion, scopeRevision: workspace.scopeRevision, ...fields, note: submittedNote.trim(),
        }) })
      }
      setDrafts(emptyDrafts()); setGrantReason(''); setPlanDecisionNote(''); setFinalDecisionNote(''); setReviewerId(''); setScore(''); setDate(''); setCommittee(''); setKind('MESSAGE'); setPage(1); setReload(value => value + 1); setNotice('تم حفظ الإجراء')
    } catch (err) { setActionError(err instanceof Error ? err.message : 'تعذر حفظ الإجراء'); setReload(value => value + 1) }
    finally { setBusy(false) }
  }
  const research = workspace?.staffResearch
  const canSubmitEntry = workspace && (kind === 'MESSAGE' ? workspace.canMessage : kind === 'INTERNAL_NOTE' ? workspace.canMessage && !workspace.isStudent : kind === 'WRITTEN_RECOMMENDATION' ? workspace.canRecommend && score !== '' && Number.isFinite(Number(score)) && Number(score) >= 0 && Number(score) <= 100 : kind === 'DEFENSE_PROPOSAL' && workspace.canPropose && !!date && !!committee.trim())
  const selectKind = (value: string) => { if (Object.hasOwn(draftLabels, value)) setKind(value as EntryKind); setActionError('') }
  return <div className="space-y-3 rounded-lg border bg-white p-3 text-xs" dir="rtl">
    <Button type="button" variant="outline" size="sm" aria-expanded={open} disabled={busy} onClick={() => { setOpen(!open); if (!open) setReload(value => value + 1) }}>{open ? 'إغلاق مساحة الإشراف البحثي' : 'مساحة الإشراف البحثي والمراسلات'}</Button>
    {open && (loadedKey !== key ? <p role="status">جارٍ التحميل...</p> : error ? <p role="alert" className="text-red-700">{error}</p> : workspace && <>
      <p className="font-bold">{workspace.title} — الخطة {workspace.planVersion} · الملف {workspace.fileVersion}</p>
      {workspace.assignedReviewer && <p>المراجع البشري الخاص بالبحث: {workspace.assignedReviewer.name}</p>}
      {research && reviewerWorkspace && <div className="space-y-2 rounded border p-2">
        <p className="font-bold">نطاق المراجعة البحثية فقط</p>
        <p className="whitespace-pre-wrap break-words">{research.abstract}</p>
        {research.downloadUrl && <a className="underline" href={research.downloadUrl}>الملف الحالي</a>}
        <ThesisPlanHistory thesisId={thesisId} updatedAt={research.updatedAt} />
        <ThesisDrafts thesisId={thesisId} updatedAt={research.updatedAt} />
        <ThesisFileReport {...research} />
        <ThesisPreparation thesisId={thesisId} updatedAt={research.updatedAt} />
      </div>}
      {(workspace.canAssign || workspace.hasReviewerGrant || workspace.canDelegate || workspace.hasPlanGrant) && <div className="space-y-2 rounded border p-2">
        <p className="font-bold">صلاحيات التعيين والتفويض — الإدارة فقط</p>
        <p>تعيين مراجع للبحث لا يغيّر نمط الإشراف الأكاديمي العام. تفويض اعتماد الخطة مستقل عن تفويض العنوان.</p>
        {workspace.canAssign && <>
          <Input aria-label="بحث عن المراجع" placeholder="ابحث عن مشرف بشري نشط" value={candidateSearch} onChange={e => setCandidateSearch(e.target.value)} disabled={busy} />
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setCandidateQuery(candidateSearch.trim()); setReviewerId('') }}>بحث</Button>
          <select aria-label="المراجع البشري" className="w-full rounded border p-2" value={reviewerId} onChange={e => setReviewerId(e.target.value)} disabled={busy}>
            <option value="">اختر المراجع</option>{workspace.candidates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <Button type="button" size="sm" disabled={busy || !reviewerId || grantReason.trim().length < 10} onClick={() => void act('ASSIGN_REVIEWER', grantReason, { reviewerId })}>تعيين مراجع بشري</Button>
        </>}
        {workspace.hasReviewerGrant && <Button type="button" variant="outline" size="sm" disabled={busy || grantReason.trim().length < 10} onClick={() => void act('REVOKE_REVIEWER', grantReason)}>إلغاء تعيين المراجع</Button>}
        {workspace.canDelegate && !workspace.delegated && <Button type="button" size="sm" disabled={busy || grantReason.trim().length < 10} onClick={() => void act('GRANT_PLAN', grantReason)}>تفويض اعتماد الخطة للمشرف المعيّن</Button>}
        {workspace.hasPlanGrant && <Button type="button" variant="outline" size="sm" disabled={busy || grantReason.trim().length < 10} onClick={() => void act('REVOKE_PLAN', grantReason)}>سحب تفويض الخطة</Button>}
        <Textarea aria-label="سبب التعيين أو التفويض الإداري" placeholder="سبب القرار الإداري (10 أحرف على الأقل)" value={grantReason} maxLength={5000} onChange={e => setGrantReason(e.target.value)} disabled={busy} />
        <p>هذا السبب منفصل عن مراسلات الطالب ويدخل في سجل القرار الإداري.</p>
      </div>}
      {workspace.canPlan && research && ['PLAN_SUBMITTED','PLAN_APPROVED','PLAN_NEEDS_REVISION','NEEDS_REVISION'].includes(workspace.status) && <div className="space-y-2 rounded border p-2">
        <p className="font-bold">مراجعة الخطة الحالية</p>
        <p className="whitespace-pre-wrap break-words">{research.abstract}</p>
        <Textarea aria-label="ملاحظة قرار الخطة الظاهرة للطالب" placeholder="ملاحظة قرار الخطة (تظهر للطالب)" value={planDecisionNote} maxLength={5000} onChange={e => setPlanDecisionNote(e.target.value)} disabled={busy} />
        {workspace.status === 'PLAN_SUBMITTED' && <Button type="button" size="sm" disabled={busy} onClick={() => void act('APPROVE_PLAN', planDecisionNote)}>اعتماد الخطة {workspace.planVersion}</Button>}
        <Button type="button" size="sm" variant="outline" disabled={busy || !planDecisionNote.trim()} onClick={() => void act('REQUEST_PLAN_REVISION', planDecisionNote)}>طلب تعديل الخطة</Button>
      </div>}
      {reviewerWorkspace && research?.status === 'SUBMITTED' && research.downloadUrl && <div className="flex flex-wrap gap-2">
        <Textarea aria-label="ملاحظة قرار النسخة النهائية الظاهرة للطالب" placeholder="ملاحظة قرار النسخة النهائية (تظهر للطالب)" value={finalDecisionNote} maxLength={2000} onChange={e => setFinalDecisionNote(e.target.value)} disabled={busy} />
        <Button type="button" size="sm" disabled={busy || research.extractionStatus !== 'READY' || research.supervisorReadyVersion === research.fileVersion} onClick={() => void act('READY', finalDecisionNote)}>اعتماد جاهزية النسخة</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy || !finalDecisionNote.trim()} onClick={() => void act('REQUEST_FINAL_REVISION', finalDecisionNote)}>طلب تعديل النسخة النهائية</Button>
      </div>}
      {workspace.canMessage && <div className="space-y-2 rounded border p-2">
        <p className="font-bold">رسالة أو ملاحظة للمرحلة والنسخة الحالية</p>
        {workspace.canMessage && <select aria-label="نوع السجل" className="w-full rounded border p-2" value={kind} onChange={e => selectKind(e.target.value)} disabled={busy}>
          <option value="MESSAGE">مراسلة تظهر للطالب والمراجعين</option>
          {!workspace.isStudent && <option value="INTERNAL_NOTE">ملاحظة داخلية لا تظهر للطالب</option>}
          {workspace.canRecommend && <option value="WRITTEN_RECOMMENDATION">تقييم مكتوب استشاري سري</option>}
          {workspace.canPropose && <option value="DEFENSE_PROPOSAL">مقترح موعد ولجنة سري</option>}
        </select>}
        {kind === 'WRITTEN_RECOMMENDATION' && <div className="space-y-2">
          <Input type="number" min="0" max="100" step="0.1" value={score} onChange={e => setScore(e.target.value)} aria-label="الدرجة المقترحة" placeholder="درجة مقترحة من 100" disabled={busy} />
          <select className="w-full rounded border p-2" aria-label="التوصية العلمية" value={recommendation} onChange={e => setRecommendation(e.target.value)}>{['READY','NEEDS_REVISION','NOT_READY'].map(value => <option key={value} value={value}>{labels[value]}</option>)}</select>
          <p>الدرجة والتوصية مقترحتان فقط، ولا تدخلان في المعدل أو النتيجة الرسمية.</p>
        </div>}
        {kind === 'DEFENSE_PROPOSAL' && <div className="space-y-2">
          <Input aria-label="الموعد المقترح" type="datetime-local" value={date} onChange={e => setDate(e.target.value)} disabled={busy} />
          <select className="w-full rounded border p-2" aria-label="طريقة المناقشة المقترحة" value={mode} onChange={e => setMode(e.target.value)}>{modes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <Textarea aria-label="أعضاء اللجنة المقترحون" placeholder="اسم كل عضو مقترح في سطر" value={committee} onChange={e => setCommittee(e.target.value)} disabled={busy} maxLength={750} />
          <p>هذا مقترح للإدارة وليس حجزاً فعلياً ولا ينشئ رسوم لجنة.</p>
        </div>}
        <Textarea key={kind} aria-label={draftLabels[kind]} placeholder={draftLabels[kind]} value={note} maxLength={5000} onChange={e => {
          const value = e.target.value
          setDrafts(previous => ({ ...previous, [kind]: value }))
        }} disabled={busy} />
        {workspace.canMessage && <Button type="button" size="sm" disabled={busy || !canSubmitEntry || note.trim().length < 5} onClick={() => {
          if (kind === 'WRITTEN_RECOMMENDATION') void act(kind, drafts.WRITTEN_RECOMMENDATION, { score: Number(score), recommendation })
          else if (kind === 'DEFENSE_PROPOSAL') { const when = new Date(date); if (Number.isFinite(when.getTime())) void act(kind, drafts.DEFENSE_PROPOSAL, { date: when.toISOString(), mode, committee: committee.split('\n').map(v => v.trim()).filter(Boolean) }) }
          else if (kind === 'MESSAGE') void act('MESSAGE', drafts.MESSAGE)
          else if (kind === 'INTERNAL_NOTE') void act('INTERNAL_NOTE', drafts.INTERNAL_NOTE)
        }}>حفظ {labels[kind] || 'السجل'}</Button>}
      </div>}
      <p className="font-bold">سجل الإشراف ({workspace.total})</p>
      {!workspace.entries.length && <p>لا توجد مراسلات أو ملاحظات محفوظة بعد.</p>}
      {workspace.entries.map(entry => <div key={entry.id} className="space-y-1 rounded border bg-slate-50 p-2">
        <p className="font-bold">{labels[entry.kind] || entry.kind} · {labels[entry.stage] || entry.stage}{!entry.visibleToStudent && ' · سري'}</p>
        <p>{entry.authorName} — {new Date(entry.createdAt).toLocaleString('ar-EG')} · الخطة {entry.planVersion} · الملف {entry.fileVersion}</p>
        {(entry.fileVersion !== workspace.fileVersion || entry.planVersion !== workspace.planVersion) && <p className="text-amber-800">سجل تاريخي لنسخة سابقة.</p>}
        <p className="whitespace-pre-wrap break-words">{entry.note}</p>
        {entry.proposedScore != null && <p>الدرجة المقترحة: {entry.proposedScore}/100 — {labels[entry.recommendation || '']}</p>}
        {entry.proposedDate && <p>مقترح: {new Date(entry.proposedDate).toLocaleString('ar-EG')} · {modes.find(([key]) => key === entry.proposedMode)?.[1]} · {entry.proposedCommittee?.join('، ')}</p>}
      </div>)}
      {workspace.total > workspace.pageSize && <div className="flex gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy || workspace.page <= 1} onClick={() => setPage(workspace.page - 1)}>السابق</Button>
        <span>{workspace.page}/{Math.ceil(workspace.total / workspace.pageSize)}</span>
        <Button type="button" size="sm" variant="outline" disabled={busy || workspace.page * workspace.pageSize >= workspace.total} onClick={() => setPage(workspace.page + 1)}>التالي</Button>
      </div>}
    </>)}
    {actionError && <p role="alert" className="text-red-700">{actionError}</p>}
    {notice && <p role="status" className="text-emerald-700">{notice}</p>}
  </div>
}
type Assignment = { id: string; title: string; status: string; reference: string; program: string; name: string }
type Queue = { total: number; page: number; pageSize: number; assignments: Assignment[] }
export function AssignedResearchReviews() {
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [queue, setQueue] = useState<Queue | null>(null)
  const [loadedKey, setLoadedKey] = useState('')
  const [error, setError] = useState('')
  const [selected, setSelected] = useState('')
  const key = page + ':' + reload
  useEffect(() => {
    let cancelled = false
    api<Queue>('/api/thesis/supervision?page=' + page)
      .then(value => { if (!cancelled) { setQueue(value); setError('') } })
      .catch(err => { if (!cancelled) { setQueue(null); setError(err instanceof Error ? err.message : 'تعذر تحميل التعيينات') } })
      .finally(() => { if (!cancelled) setLoadedKey(key) })
    return () => { cancelled = true }
  }, [page, key])
  const current = loadedKey === key ? queue : null
  return <div className="mb-5 space-y-2 rounded-xl border bg-white p-3 text-sm" dir="rtl">
    <div className="flex items-center justify-between gap-2"><p className="font-bold">أبحاث مكلّف بمراجعتها مستقلاً عن الإشراف العام</p><Button type="button" size="sm" variant="outline" onClick={() => setReload(value => value + 1)}>تحديث</Button></div>
    {loadedKey !== key ? <p>جارٍ تحميل التعيينات...</p> : error ? <p role="alert">{error}</p> : current && <>
      {!current.total && <p>لا توجد أبحاث معيّنة لك للمراجعة الخاصة.</p>}
      {current.assignments.map(item => <div key={item.id} className="rounded border p-2">
        <Button type="button" variant="outline" size="sm" aria-expanded={selected === item.id} onClick={() => setSelected(selected === item.id ? '' : item.id)}>{item.name} · {item.reference}</Button>
        <p>{item.program} — {item.title}</p>
        {selected === item.id && <ThesisSupervision key={item.id} thesisId={item.id} reviewerWorkspace />}
      </div>)}
      {current.total > current.pageSize && <div className="flex gap-2">
        <Button type="button" size="sm" variant="outline" disabled={current.page <= 1} onClick={() => { setPage(current.page - 1); setSelected('') }}>السابق</Button>
        <Button type="button" size="sm" variant="outline" disabled={current.page * current.pageSize >= current.total} onClick={() => { setPage(current.page + 1); setSelected('') }}>التالي</Button>
      </div>}
    </>}
  </div>
}
