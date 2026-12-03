'use client'

import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type Draft = {
  id: string; version: number; planVersion: number; title: string; fileName: string; downloadUrl: string; size: number;
  createdAt: string; current: boolean; status: string; studentNote?: string | null; reviewNote?: string | null;
  reviewerName?: string | null; reviewedAt?: string | null;
}
type Workspace = { planVersion: number; titleRevision: number; page: number; pageSize: number; total: number; canUpload: boolean; canReview: boolean; drafts: Draft[] }
const labels: Record<string, string> = { PENDING: 'بانتظار المراجعة', REVIEWED: 'تمت المراجعة', NEEDS_REVISION: 'تحتاج تعديلًا' }
const chunkSize = 4 * 1024 * 1024
const maxSize = 20 * 1024 * 1024

export function ThesisDrafts({ thesisId, updatedAt }: { thesisId: string; updatedAt?: string | null }) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [data, setData] = useState<Workspace | null>(null)
  const [loadedKey, setLoadedKey] = useState('')
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [studentNote, setStudentNote] = useState('')
  const [reviewId, setReviewId] = useState('')
  const [reviewNote, setReviewNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const key = thesisId + ':' + (updatedAt || '') + ':' + page + ':' + reload
  const workspace = loadedKey === key ? data : null
  useEffect(() => {
    if (!open) return
    let cancelled = false
    api<Workspace>('/api/thesis/drafts?' + new URLSearchParams({ thesisId, page: String(page) }))
      .then(value => { if (!cancelled) { setData(value); setError('') } })
      .catch(err => { if (!cancelled) { setData(null); setError(err instanceof Error ? err.message : 'تعذر تحميل المسودات') } })
      .finally(() => { if (!cancelled) setLoadedKey(key) })
    return () => { cancelled = true }
  }, [open, thesisId, page, key])

  async function uploadDraft() {
    if (!workspace?.canUpload || !file || busy) return
    if (!/\.(pdf|docx)$/i.test(file.name) || file.size <= 0 || file.size > maxSize) {
      setActionError('اختر ملف PDF أو DOCX بحجم لا يتجاوز 20MB'); return
    }
    const uploadId = crypto.randomUUID()
    const total = Math.ceil(file.size / chunkSize)
    const form = () => {
      const fd = new FormData()
      Object.entries({ thesisId, uploadId, total: String(total), planVersion: String(workspace.planVersion),
        titleRevision: String(workspace.titleRevision), fileName: file.name, studentNote: studentNote.trim() }).forEach(([k, v]) => fd.set(k, v))
      return fd
    }
    setBusy(true); setProgress(0); setActionError('')
    try {
      for (let index = 0; index < total; index++) {
        const fd = form()
        fd.set('index', String(index))
        fd.set('chunk', new File([file.slice(index * chunkSize, (index + 1) * chunkSize)], file.name, { type: file.type }))
        await api('/api/thesis/drafts/upload-chunk', { method: 'POST', body: fd })
        setProgress(Math.round((index + 1) / total * 100))
      }
      const done = form()
      done.set('complete', '1')
      await api('/api/thesis/drafts/upload-chunk', { method: 'POST', body: done })
      setFile(null); setStudentNote(''); if (fileInput.current) fileInput.current.value = ''
      setPage(1); setReload(value => value + 1)
    } catch (err) {
      const cancel = form(); cancel.set('cancel', '1')
      await api('/api/thesis/drafts/upload-chunk', { method: 'POST', body: cancel }).catch(() => {})
      setActionError(err instanceof Error ? err.message : 'تعذر رفع المسودة')
      setReload(value => value + 1)
    } finally { setBusy(false); setProgress(null) }
  }

  async function decide(draft: Draft, status: string) {
    if (!workspace?.canReview || !draft.current || draft.status !== 'PENDING' || reviewId !== draft.id || reviewNote.trim().length < 10 || busy) return
    setBusy(true); setActionError('')
    try {
      await api('/api/thesis/drafts', { method: 'PATCH', body: JSON.stringify({
        thesisId, draftId: draft.id, version: draft.version, status, note: reviewNote.trim(),
      }) })
      setReviewId(''); setReviewNote(''); setReload(value => value + 1)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر حفظ المراجعة')
      setReload(value => value + 1)
    } finally { setBusy(false) }
  }

  return <div className="w-full min-w-0 max-w-full space-y-3 rounded-lg border border-slate-200 bg-white p-3 text-xs [overflow-wrap:anywhere]" dir="rtl">
    <Button type="button" size="sm" variant="outline" aria-expanded={open} disabled={busy} onClick={() => { setOpen(!open); if (!open) setReload(value => value + 1) }}>
      {open ? 'إغلاق المسودات' : 'المسودات البحثية ومراجعاتها'}
    </Button>
    {open && <>
      <p className="text-slate-600">مسار اختياري للمراجعة قبل التسليم النهائي. لا تُعد المسودة تسليمًا نهائيًا، ولا تؤثر على الدرجات أو تحليل الملف النهائي أو جاهزية المناقشة.</p>
      {loadedKey !== key ? <p role="status">جارٍ تحميل المسودات...</p> : error ? <p role="alert" className="text-red-700">{error}</p> : workspace && <>
        {workspace.canUpload && <div className="space-y-2 rounded border border-slate-200 p-3">
          <p className="font-bold">إرسال مسودة للمراجعة — الخطة {workspace.planVersion}</p>
          <Input ref={fileInput} aria-label="ملف المسودة البحثية" type="file" accept=".pdf,.docx" disabled={busy} onChange={event => setFile(event.target.files?.[0] || null)} />
          <Textarea aria-label="ملاحظة الطالب على المسودة" placeholder="ما الذي ترغب في مراجعته؟ (اختياري)" value={studentNote} maxLength={3000} disabled={busy} onChange={event => setStudentNote(event.target.value)} />
          <Button type="button" size="sm" disabled={!file || busy} onClick={() => void uploadDraft()}>إرسال المسودة</Button>
          {progress !== null && <p role="status">{progress === 100 ? 'جارٍ حفظ المسودة...' : 'رفع المسودة ' + progress + '%'}</p>}
        </div>}
        <p className="font-bold">المسودات المحفوظة: {workspace.total}</p>
        {!workspace.total && <p>لا توجد مسودات حتى الآن.</p>}
        {workspace.drafts.map(draft => <div key={draft.id} className="min-w-0 max-w-full space-y-2 rounded-lg border bg-slate-50 p-3">
          <p className="font-bold">مسودة {draft.version} — {labels[draft.status] || draft.status}</p>
          <p>{draft.title} — الخطة {draft.planVersion}</p>
          <p>{new Date(draft.createdAt).toLocaleString('ar-EG')} · {(draft.size / 1024 / 1024).toFixed(2)} MB</p>
          {!draft.current && <p className="font-bold text-amber-800">مسودة محفوظة لخطة أو عنوان سابق؛ لا تُراجع كنسخة حالية.</p>}
          <a className="block min-w-0 max-w-full whitespace-normal font-bold underline [overflow-wrap:anywhere]" dir="auto" href={draft.downloadUrl} target="_blank" rel="noreferrer">{draft.fileName}</a>
          {draft.studentNote && <p className="whitespace-pre-wrap break-words">ملاحظة الطالب: {draft.studentNote}</p>}
          {draft.reviewNote && <div className="rounded bg-white p-2">
            <p className="font-bold">{draft.reviewerName || 'المراجع'} — {draft.reviewedAt ? new Date(draft.reviewedAt).toLocaleString('ar-EG') : ''}</p>
            <p className="whitespace-pre-wrap break-words">{draft.reviewNote}</p>
          </div>}
          {workspace.canReview && draft.current && draft.status === 'PENDING' && (reviewId === draft.id ? <div className="space-y-2">
            <Textarea aria-label={'مراجعة المسودة ' + draft.version} placeholder="ملاحظات علمية واضحة (10 أحرف على الأقل)" value={reviewNote} maxLength={5000} disabled={busy} onChange={event => setReviewNote(event.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" disabled={busy || reviewNote.trim().length < 10} onClick={() => void decide(draft, 'REVIEWED')}>حفظ المراجعة</Button>
              <Button type="button" size="sm" variant="outline" disabled={busy || reviewNote.trim().length < 10} onClick={() => void decide(draft, 'NEEDS_REVISION')}>طلب مسودة معدلة</Button>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setReviewId(''); setReviewNote('') }}>إلغاء</Button>
            </div>
          </div> : <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setReviewId(draft.id); setReviewNote(''); setActionError('') }}>مراجعة المسودة</Button>)}
        </div>)}
        {workspace.total > workspace.pageSize && <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" type="button" disabled={busy || workspace.page <= 1} onClick={() => setPage(workspace.page - 1)}>السابق</Button>
          <span>{workspace.page} / {Math.ceil(workspace.total / workspace.pageSize)}</span>
          <Button size="sm" variant="outline" type="button" disabled={busy || workspace.page * workspace.pageSize >= workspace.total} onClick={() => setPage(workspace.page + 1)}>التالي</Button>
        </div>}
      </>}
      {actionError && <p role="alert" className="text-red-700">{actionError}</p>}
    </>}
  </div>
}
