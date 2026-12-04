'use client'

import { useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

type LinkCandidate = { id: string; reference: string; status: string; createdAt: string }
export function LegacyThesisTitleScope({ requestId, candidates, onLinked, disabled }: {
  requestId: string
  candidates: LinkCandidate[]
  onLinked: () => void | Promise<void>
  disabled?: boolean
}) {
  const [admissionId, setAdmissionId] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit() {
    if (!admissionId || reason.trim().length < 10 || busy || disabled) return
    setBusy(true); setError('')
    try {
      await api('/api/admin/thesis-topics', { method: 'PATCH', body: JSON.stringify({
        action: 'LINK_ADMISSION', requestId, admissionId, reason: reason.trim(),
      }) })
      await onLinked()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر الربط')
    } finally { setBusy(false) }
  }
  return (
    <div className="w-full space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs" dir="rtl">
      <p className="font-bold text-amber-900">طلب تاريخي غير مربوط — تحقق من التسجيل الصحيح قبل اتخاذ قرار أكاديمي.</p>
      {candidates.length ? <>
        <label className="block font-bold" htmlFor={'legacy-topic-' + requestId}>التسجيل المطابق للطالب والبرنامج</label>
        <select id={'legacy-topic-' + requestId} className="w-full rounded border bg-white p-2" value={admissionId} onChange={e => setAdmissionId(e.target.value)} disabled={busy || disabled}>
          <option value="">اختر بعد مراجعة السجل</option>
          {candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.reference} — {candidate.status} — {new Date(candidate.createdAt).toLocaleDateString('ar-EG')}</option>)}
        </select>
        <Textarea aria-label="سبب ربط طلب العنوان التاريخي" value={reason} maxLength={1500} onChange={e => setReason(e.target.value)} placeholder="وثّق سبب اختيار هذا التسجيل (10 أحرف على الأقل)" disabled={busy || disabled} />
        <Button size="sm" type="button" disabled={busy || disabled || !admissionId || reason.trim().length < 10} onClick={() => void submit()}>توثيق ربط التسجيل</Button>
      </> : <p>لا توجد سجلات مطابقة. يلزم تدقيق البيانات من الإدارة؛ لم يُحذف الطلب.</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </div>
  )
}
