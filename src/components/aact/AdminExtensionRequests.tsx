'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { toast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Loader2, Clock } from 'lucide-react'

// طلبات تمديد البرامج (الأدمن): اعتماد بأيام يختارها الأدمن كل مرة بلا سقف
// ثابت، أو رفض مع ملاحظة. الاعتماد يعيد فتح البرنامج المغلق تلقائيًا.
interface ExtensionRequestRow {
  id: string
  semester: number | null
  requestedDays: number
  reason: string
  status: string
  createdAt: string
  user: { name: string; email: string }
  program: { titleAr: string }
  enrollment: { status: string; extensionDays: number }
}

export default function AdminExtensionRequests() {
  const [requests, setRequests] = useState<ExtensionRequestRow[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [granted, setGranted] = useState<Record<string, string>>({})
  const [note, setNote] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const data = await api<{ requests: ExtensionRequestRow[] }>('/api/admin/extension-requests?status=PENDING')
      setRequests(data.requests || [])
      setLoadError(false)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    api<{ requests: ExtensionRequestRow[] }>('/api/admin/extension-requests?status=PENDING')
      .then((data) => { if (!cancelled) { setRequests(data.requests || []); setLoadError(false) } })
      .catch(() => { if (!cancelled) setLoadError(true) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const decide = async (row: ExtensionRequestRow, action: 'APPROVE' | 'REJECT') => {
    const requestId = row.id
    const days = Number(granted[requestId] ?? row.requestedDays)
    if (action === 'APPROVE' && (!Number.isInteger(days) || days < 1 || days > 365)) {
      toast({ title: 'اكتب عدد الأيام الممنوحة (1–365) قبل الاعتماد', variant: 'destructive' })
      return
    }
    setBusy(requestId)
    try {
      const decision = await api<{ validUntil: string | null }>('/api/admin/extension-requests', {
        method: 'POST',
        body: JSON.stringify({ requestId, action, grantedDays: days, adminNote: note[requestId] || '' }),
      })
      toast({ title: decision.validUntil ? `اعتُمد التجديد حتى ${new Date(decision.validUntil).toLocaleString('ar-EG')}` : 'تم رفض طلب التمديد' })
      setRequests(prev => prev.filter(r => r.id !== requestId))
      await load()
    } catch (e: any) {
      toast({ title: e?.message || 'تعذر تنفيذ القرار', variant: 'destructive' })
    } finally {
      setBusy(null)
    }
  }

  if (loading) return <p role="status" className="p-3 text-xs">جاري تحميل الالتماسات...</p>
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3">
      <p className="flex items-center gap-1.5 text-xs font-black text-[#0f2b46]">
        <Clock className="h-4 w-4" /> طلبات تمديد البرامج {loadError ? '— تعذر التحقق من القائمة' : requests.length ? `(${requests.length} معلق)` : '— لا طلبات معلقة'}
      </p>
      <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void load()} className="mt-2">تحديث الالتماسات</Button>
      {loadError && <p role="alert" className="mt-2 text-xs font-bold text-red-700">تعذر تحميل الالتماسات. اضغط تحديث الالتماسات لإعادة المحاولة.</p>}
      {!loadError && requests.length > 0 && (
        <div className="mt-3 space-y-3">
          {requests.map((r) => (
            <div key={r.id} className="rounded-xl border bg-white p-3">
              <p className="text-xs font-black text-[#0f2b46]">{r.user.name} — {r.program.titleAr} · {r.semester === null ? 'البرنامج كاملًا' : `الفصل ${r.semester}`}</p>
              <p className="mt-1 text-xs font-bold leading-6 text-slate-600">
                يطلب {r.requestedDays} يومًا — السبب: {r.reason}
                {r.enrollment.status === 'EXPIRED' ? (r.semester === null ? ' (البرنامج مغلق حاليًا — الاعتماد يعيد فتحه)' : ' (انتهت مدة البرنامج — يلزم التماس تجديد البرنامج بدل الفصل)') : ''}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Input
                  type="number"
                  min={1}
                  max={365}
                  className="h-9 w-28 text-xs"
                  placeholder="أيام ممنوحة"
                  value={granted[r.id] ?? String(r.requestedDays)}
                  onChange={(e) => setGranted((prev) => ({ ...prev, [r.id]: e.target.value }))}
                />
                <Input
                  className="h-9 min-w-[180px] flex-1 text-xs"
                  placeholder="ملاحظة للأدمن (اختياري)"
                  value={note[r.id] || ''}
                  onChange={(e) => setNote((prev) => ({ ...prev, [r.id]: e.target.value }))}
                />
                <Button type="button" size="sm" disabled={busy !== null} onClick={() => decide(r, 'APPROVE')} className="h-9 bg-emerald-600 text-xs font-black hover:bg-emerald-700">
                  {busy === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'اعتماد'}
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => decide(r, 'REJECT')} className="h-9 text-xs font-black text-red-700">
                  رفض
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
