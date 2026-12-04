'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { useToast } from '@/hooks/use-toast'
import { AdminPager } from '@/components/aact/AdminListTools'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

export type ThesisDeadlineInfo = {
  original: string | null
  effective: string | null
  expired: boolean
  remainingDays: number | null
}

export type ThesisExtensionItem = {
  id: string
  status: string
  requestedDays: number
  reason: string
  grantedDays?: number | null
  validUntil?: string | null
  adminNote?: string | null
  createdAt: string
  decidedAt?: string | null
}

function formatDate(value?: string | null) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('ar-EG', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Gaza',
  })
}

const statusLabel: Record<string, string> = {
  PENDING: 'قيد الدراسة', APPROVED: 'معتمد', REJECTED: 'مرفوض',
}

export function StudentThesisExtensionPanel({ admissionId, deadline, requests, canRequest, onDone }: {
  admissionId: string
  deadline: ThesisDeadlineInfo
  requests: ThesisExtensionItem[]
  canRequest: boolean
  onDone: () => void
}) {
  const { toast } = useToast()
  const [days, setDays] = useState('30')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = requests.some(item => item.status === 'PENDING')
  const valid = Number.isInteger(Number(days)) && Number(days) >= 1 && Number(days) <= 365 && reason.trim().length >= 10 && reason.trim().length <= 2000

  async function submit() {
    if (!valid || busy || pending || !canRequest) return
    setBusy(true)
    try {
      await api('/api/thesis/extensions', { method: 'POST', body: JSON.stringify({
        admissionId, requestedDays: Number(days), reason: reason.trim(),
      }) })
      setReason('')
      toast({ title: 'تم تسجيل طلب التمديد', description: 'يبقى معلقًا حتى اعتماد الإدارة، ولا يغيّر مهلة الدراسة.' })
      onDone()
    } catch (error) {
      toast({ title: 'تعذر تقديم الطلب', description: error instanceof Error ? error.message : 'أعد المحاولة', variant: 'destructive' })
    } finally { setBusy(false) }
  }

  if (!deadline.effective) return null
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm" dir="rtl">
      <h4 className="font-black text-[#0f2b46]">مهلة البحث والتمديدات</h4>
      <p>المهلة الأصلية: {formatDate(deadline.original)}</p>
      <p className="font-bold">المهلة النافذة: {formatDate(deadline.effective)}</p>
      <p className={deadline.expired ? 'font-bold text-red-700' : 'font-bold text-emerald-700'} role="status">
        {deadline.expired ? 'انتهت مهلة التسليم النهائي. يلزم اعتماد تمديد لاستكمال التسليم عند الحاجة.' : 'المدة المتبقية: ' + deadline.remainingDays + ' يومًا (تقريبًا).'}
      </p>
      <p className="text-xs text-slate-600">التمديد يخص بحث هذا التسجيل فقط؛ لا يغيّر مدة البرنامج أو الفصول أو الدرجات.</p>
      {requests.length > 0 && (
        <div className="space-y-2">
          <h5 className="text-xs font-bold">آخر طلبات التمديد وقراراتها</h5>
          {requests.map(item => (
            <div key={item.id} className="space-y-1 rounded-lg border bg-white p-2 text-xs">
              <p className="font-bold">{item.requestedDays} يومًا · {statusLabel[item.status] || item.status} · {formatDate(item.createdAt)}</p>
              <p className="whitespace-pre-wrap break-words">السبب: {item.reason}</p>
              {item.grantedDays != null && <p>الممنوح: {item.grantedDays} يومًا — حتى {formatDate(item.validUntil)}</p>}
              {item.adminNote && <p className="whitespace-pre-wrap break-words">قرار الإدارة: {item.adminNote}</p>}
              {item.decidedAt && <p>تاريخ القرار: {formatDate(item.decidedAt)}</p>}
            </div>
          ))}
        </div>
      )}
      {canRequest && (pending ? <p className="text-xs font-bold text-amber-700">يوجد طلب قيد الدراسة. لا يمكن تكرار الطلب قبل صدور القرار.</p> : (
        <div className="space-y-2 border-t pt-3">
          <Label htmlFor="thesis-extension-days">عدد أيام التمديد المطلوبة (1–365)</Label>
          <Input id="thesis-extension-days" type="number" min={1} max={365} step={1} value={days} onChange={e => setDays(e.target.value)} disabled={busy} />
          <Label htmlFor="thesis-extension-reason">سبب طلب التمديد (10 أحرف على الأقل)</Label>
          <Textarea id="thesis-extension-reason" value={reason} maxLength={2000} onChange={e => setReason(e.target.value)} disabled={busy} />
          <Button type="button" size="sm" onClick={() => void submit()} disabled={busy || !valid}>إرسال طلب تمديد البحث</Button>
        </div>
      ))}
    </div>
  )
}

type AdminExtensionItem = ThesisExtensionItem & {
  originalDeadline: string
  admission: { reference: string; fullName: string; program: string; thesisDeadline: string | null }
}
type AdminExtensionList = { requests: AdminExtensionItem[]; total: number; page: number; pageSize: number }

export function AdminThesisExtensions() {
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState('PENDING')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [data, setData] = useState<AdminExtensionList | null>(null)
  const [loadedKey, setLoadedKey] = useState('')
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<AdminExtensionItem | null>(null)
  const [action, setAction] = useState<'APPROVE' | 'REJECT'>('APPROVE')
  const [days, setDays] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const key = status + ':' + page + ':' + reload
  const loading = loadedKey !== key

  useEffect(() => {
    if (!open) return
    let cancelled = false
    api<AdminExtensionList>('/api/admin/thesis/extensions?' + new URLSearchParams({ status, page: String(page) }))
      .then(result => { if (!cancelled) { setData(result); setError('') } })
      .catch(err => { if (!cancelled) { setData(null); setError(err instanceof Error ? err.message : 'تعذر تحميل الطلبات') } })
      .finally(() => { if (!cancelled) setLoadedKey(key) })
    return () => { cancelled = true }
  }, [open, status, page, key])

  function choose(item: AdminExtensionItem, decision: 'APPROVE' | 'REJECT') {
    setSelected(item)
    setAction(decision)
    setDays(String(item.requestedDays))
    setNote('')
  }

  const valid = note.trim().length >= 3 && note.trim().length <= 2000 &&
    (action === 'REJECT' || (Number.isInteger(Number(days)) && Number(days) >= 1 && Number(days) <= 365))

  async function decide() {
    if (!selected || busy || !valid) return
    setBusy(true)
    try {
      await api('/api/admin/thesis/extensions', {
        method: 'PATCH',
        body: JSON.stringify({ requestId: selected.id, action, grantedDays: Number(days), adminNote: note.trim() }),
      })
      toast({ title: 'تم تسجيل قرار التمديد', description: 'حُفظ القرار وأُدرج إشعار الطالب دون تعديل مدة الدراسة.' })
      setSelected(null)
      setReload(value => value + 1)
    } catch (err) {
      toast({ title: 'تعذر تسجيل القرار', description: err instanceof Error ? err.message : 'أعد المحاولة', variant: 'destructive' })
    } finally { setBusy(false) }
  }

  return (
    <Card className="border-[#0f2b46]/10" dir="rtl">
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-black text-[#0f2b46]">طلبات تمديد بحث التخرج</h3>
            <p className="text-xs text-slate-600">طلبات مستقلة عن تجديد البرنامج والفصل، حتى قبل تسليم البحث.</p>
          </div>
          <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => {
            setOpen(!open)
            if (!open) setReload(value => value + 1)
          }} disabled={busy}>{open ? 'إغلاق الطلبات' : 'عرض الطلبات'}</Button>
        </div>
        {open && (
          <>
            <div className="flex flex-wrap gap-2">
              <Label htmlFor="thesis-extension-filter" className="self-center">الحالة</Label>
              <select id="thesis-extension-filter" className="rounded border p-2 text-sm" value={status}
                disabled={busy} onChange={e => { setStatus(e.target.value); setPage(1); setSelected(null) }}>
                <option value="PENDING">قيد الدراسة</option>
                <option value="APPROVED">المعتمدة</option>
                <option value="REJECTED">المرفوضة</option>
                <option value="ALL">الجميع</option>
              </select>
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { setSelected(null); setReload(v => v + 1) }}>تحديث الطلبات</Button>
            </div>
            {loading ? <p role="status">جارٍ تحميل الطلبات...</p> : error ? <p role="alert" className="text-red-700">{error}</p> : (
              <>
                {data?.requests.length === 0 && <p className="text-sm text-slate-500">لا توجد طلبات مطابقة.</p>}
                {data?.requests.map(item => (
                  <div key={item.id} className="space-y-2 rounded-xl border p-3 text-sm">
                    <p className="font-bold">{item.admission.fullName} — {item.admission.program}</p>
                    <p className="text-xs text-slate-600">طلب الالتحاق: {item.admission.reference} · {statusLabel[item.status] || item.status}</p>
                    <p>المهلة الأصلية عند تقديم الطلب: {formatDate(item.originalDeadline)}</p>
                    <p>مدة التمديد المطلوبة: {item.requestedDays} يومًا · {formatDate(item.createdAt)}</p>
                    <p className="whitespace-pre-wrap break-words">السبب: {item.reason}</p>
                    {item.validUntil && <p>المهلة المعتمدة حتى: {formatDate(item.validUntil)}</p>}
                    {item.adminNote && <p className="whitespace-pre-wrap break-words">قرار الإدارة: {item.adminNote}</p>}
                    {item.decidedAt && <p>تاريخ القرار: {formatDate(item.decidedAt)}</p>}
                    {item.status === 'PENDING' && (
                      <div className="flex gap-2">
                        <Button type="button" size="sm" disabled={busy} onClick={() => choose(item, 'APPROVE')}>اعتماد تمديد</Button>
                        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => choose(item, 'REJECT')}>رفض مسبب</Button>
                      </div>
                    )}
                    {selected?.id === item.id && (
                      <div className="space-y-2 rounded-lg bg-slate-50 p-3">
                        <p className="font-bold">{action === 'APPROVE' ? 'اعتماد تمديد البحث' : 'رفض طلب التمديد'}</p>
                        {action === 'APPROVE' && <>
                          <Label htmlFor="thesis-granted-days">الأيام الممنوحة</Label>
                          <Input id="thesis-granted-days" type="number" min={1} max={365} value={days} onChange={e => setDays(e.target.value)} disabled={busy} />
                          <p className="text-xs text-slate-600">تُضاف إلى نهاية المهلة النافذة إن كانت مستمرة، أو من تاريخ القرار إن انتهت.</p>
                        </>}
                        <Label htmlFor="thesis-extension-note">سبب القرار (إلزامي)</Label>
                        <Textarea id="thesis-extension-note" value={note} maxLength={2000} onChange={e => setNote(e.target.value)} disabled={busy} />
                        <div className="flex gap-2">
                          <Button type="button" size="sm" disabled={busy || !valid} onClick={() => void decide()}>تأكيد القرار</Button>
                          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setSelected(null)}>إلغاء</Button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                {data && <AdminPager page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={value => { if (!busy) { setSelected(null); setPage(value) } }} label="طلب تمديد" />}
              </>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
