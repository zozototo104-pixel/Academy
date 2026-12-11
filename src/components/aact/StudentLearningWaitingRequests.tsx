'use client'

import { useId, useRef, useState, type FormEvent } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import {
  learningWaitingRequestLabels,
  waitingRequestAttempt,
  waitingReviewLabels,
  type WaitingRequestAttempt,
  type LearningWaitingRequestKind,
  type LearningWaitingRequestReceipt,
} from '@/lib/learning-waiting-request-types'

export function StudentLearningWaitingRequests({ admissionId, readOnly = false }: { admissionId: string; readOnly?: boolean }) {
  const formId = useId()
  const attempt = useRef<WaitingRequestAttempt | null>(null)
  const inFlight = useRef(false)
  const [expanded, setExpanded] = useState(false)
  const [kind, setKind] = useState<LearningWaitingRequestKind>('DEFER')
  const [reason, setReason] = useState('')
  const [destinationProgramName, setDestinationProgramName] = useState('')
  const [requests, setRequests] = useState<LearningWaitingRequestReceipt[]>([])
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const route = '/api/my/learning-waiting-requests'

  async function refresh() {
    setError('')
    setLoading(true)
    try {
      const { requests } = await api<{ requests: LearningWaitingRequestReceipt[] }>(
        route + '?admissionId=' + encodeURIComponent(admissionId),
      )
      setRequests(requests)
    } catch {
      setError('تعذر تحميل حالة الطلبات. أعد المحاولة.')
    } finally {
      setLoading(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmedReason = reason.trim()
    const destination = kind === 'TRANSFER_PROGRAM' ? destinationProgramName.trim() : undefined
    if (readOnly || inFlight.current || loading || !trimmedReason || destination === '') return
    inFlight.current = true
    setSuccess(false)
    setError('')
    setSending(true)
    try {
      attempt.current = waitingRequestAttempt(attempt.current, admissionId, kind, trimmedReason, () => crypto.randomUUID(), destination)
      const { request } = await api<{ request: LearningWaitingRequestReceipt }>(route, {
        method: 'POST', body: JSON.stringify({ admissionId, kind, reason: trimmedReason, requestKey: attempt.current.key, ...(destination ? { destinationProgramName: destination } : {}) }),
      })
      setRequests(prev => [request, ...prev.filter(item => item.id !== request.id)])
      attempt.current = null
      setSuccess(true)
      setReason('')
      setDestinationProgramName('')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'تعذر إرسال الطلب')
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }

  return <div className="space-y-3 border-t border-slate-200 pt-3">
    <Button type="button" size="sm" variant="outline" aria-expanded={expanded} aria-controls={expanded ? formId : undefined} disabled={sending} onClick={() => {
      if (inFlight.current) return
      setExpanded(!expanded)
      if (!expanded) void refresh()
    }}>
      {expanded ? 'إخفاء طلبات الانتظار' : readOnly ? 'عرض الطلبات السابقة' : 'طلب تأجيل أو انتقال أو إلغاء'}
    </Button>
    {expanded && <div id={formId} className="space-y-3">
      <p className="text-xs leading-6">{readOnly
        ? 'انتهى حجز الانتظار. يمكنك متابعة الطلبات السابقة، ولا يمكنك إرسال طلب جديد من هذا الحجز.'
        : 'ترسل الطلب للإدارة للمراجعة فقط. لن يُغيّر تسجيلك أو يُسترد أي مبلغ عند إرسال الطلب أو تعليم الرسالة كمعالجة.'}</p>
      {requests.length > 0 && <ul className="space-y-1 text-sm">
        {requests.map(row => <li key={row.id}>
          {learningWaitingRequestLabels[row.kind]}: {row.review ? waitingReviewLabels[row.review.outcome] : row.status === 'HANDLED' ? 'عولجت الرسالة (ليست موافقة)' : 'بانتظار المعالجة'}
          {row.destinationProgramName && <p className="break-words text-xs">البرنامج المطلوب: {row.destinationProgramName}</p>}
          {row.review && <p className="break-words text-xs">السبب: {row.review.reason}</p>}
        </li>)}
      </ul>}
      <Button type="button" size="sm" variant="ghost" disabled={loading || sending} onClick={refresh}>تحديث حالة الطلب</Button>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {!readOnly && success && <p role="status" className="text-sm">وصل طلبك إلى صندوق الإدارة.</p>}
      {!readOnly && !requests.some(item => item.status === 'SUBMITTED') && <form className="space-y-2" onSubmit={submit}>
        <label className="block text-sm" htmlFor={formId + '-kind'}>نوع الطلب</label>
        <select id={formId + '-kind'} className="max-w-full rounded border bg-white p-2 text-sm" value={kind} disabled={sending}
          onChange={e => setKind(e.target.value as LearningWaitingRequestKind)}>
          {Object.entries(learningWaitingRequestLabels).map(([value, label]) => <option key={value} value={value}>{value === 'TRANSFER' ? 'انتقال إلى دفعة أخرى في البرنامج نفسه' : label}</option>)}
        </select>
        {kind === 'TRANSFER_PROGRAM' && <div className="space-y-1">
          <label className="block text-sm" htmlFor={formId + '-destination'}>اسم البرنامج المطلوب</label>
          <input id={formId + '-destination'} className="w-full min-w-0 rounded border bg-white p-2 text-sm"
            required maxLength={160} value={destinationProgramName} disabled={sending} onChange={e => setDestinationProgramName(e.target.value)} />
        </div>}
        <label className="block text-sm" htmlFor={formId + '-reason'}>سبب الطلب</label>
        <textarea id={formId + '-reason'} className="w-full min-w-0 rounded border bg-white p-2 text-sm" rows={3}
          required maxLength={1200} value={reason} disabled={sending} onChange={e => setReason(e.target.value)} />
        <Button type="submit" size="sm" disabled={sending || loading || !reason.trim() || (kind === 'TRANSFER_PROGRAM' && !destinationProgramName.trim())}>إرسال للمراجعة</Button>
      </form>}
    </div>}
  </div>
}
