'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, useAppStore } from '@/lib/store'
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
  decidedById?: string | null
  grantedDays?: number | null
  validUntil?: string | null
  adminNote?: string | null
  createdAt: string
  user: { name: string; email: string }
  program: { titleAr: string }
  enrollment: { status: string; extensionDays: number }
}

type Session = { controller: AbortController; owner?: string; locked: boolean }

function forbidden(error: unknown) {
  const status = (error as { status?: number } | null)?.status
  return status === 401 || status === 403
}

type Decision = 'APPROVED' | 'REJECTED'

function describeRecord(record: ExtensionRequestRow | undefined, expected: Decision, owner: string, days: number, note: string) {
  if (!record) return 'النتيجة غير مؤكدة. راجع السجل قبل إعادة المحاولة.'
  const { decidedById, grantedDays, validUntil, adminNote } = record
  const approved = record.status === 'APPROVED'
  const until = validUntil && Number.isFinite(Date.parse(validUntil)) ? validUntil : null
  const hasDays = typeof grantedDays === 'number' && Number.isInteger(grantedDays) && grantedDays > 0
  const other = decidedById && decidedById !== owner
  const conflict = record.status !== expected || other ||
    (approved && hasDays && grantedDays !== days) ||
    (adminNote !== undefined && (adminNote ?? '') !== note)
  const complete = decidedById === owner && (!approved || (hasDays && until)) &&
    adminNote !== undefined && (adminNote ?? '') === note
  const outcome = conflict ? 'تعارض مع المحاولة' : complete ? 'السجل يطابق محاولتك' : 'نسبة القرار للمحاولة غير مؤكدة'
  return [
    outcome, approved ? 'الاعتماد مسجّل في السجل الرسمي' : 'الرفض مسجّل في السجل الرسمي',
    other && 'مسؤول آخر',
    approved && hasDays && `${grantedDays} يومًا`, approved && until && `صالح حتى ${until}`,
  ].filter(Boolean).join(' — ')
}

export default function AdminExtensionRequests() {
  const [requests, setRequests] = useState<ExtensionRequestRow[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [granted, setGranted] = useState<Record<string, string>>({})
  const [note, setNote] = useState<Record<string, string>>({})
  const [result, setResult] = useState("")
  const [busy, setBusy] = useState<string | null>(null)

  const session = useRef<Session | null>(null)
  const [blocked, setBlocked] = useState(false)
  const [checking, setChecking] = useState(false)

  const invalidate = useCallback((current: Session) => {
    if (session.current !== current) return
    session.current = null
    current.controller.abort()
    setResult('')
    setRequests([])
    setGranted({})
    setNote({})
    setBusy(null)
    setBlocked(true)
  }, [])

  // The campus counter can mount without a hydrated app store.
  const verify = useCallback(async (current: Session) => {
    if (session.current !== current) return false
    try {
      const { user } = await api<{ user: { id: string; role: string } | null }>('/api/auth/me', {
        signal: current.controller.signal, retry: false, clearUserOnUnauthorized: false,
      })
      if (session.current !== current) return false
      const local = useAppStore.getState().user
      if (user?.role === 'ADMIN' && user.id && (!current.owner || current.owner === user.id) &&
          (!local || (local.id === user.id && local.role === 'ADMIN'))) {
        current.owner = user.id
        return true
      }
    } catch { /* Cannot establish the current session. */ }
    invalidate(current)
    return false
  }, [invalidate])

  const load = useCallback(async (current: Session, message = '') => {
    if (session.current !== current) return
    current.locked = true
    setRequests([])
    setResult('')
    setLoading(true)
    try {
      if (!await verify(current)) return
      const data = await api<{ requests: ExtensionRequestRow[] }>('/api/admin/extension-requests?status=PENDING', {
        signal: current.controller.signal, retry: false, clearUserOnUnauthorized: false,
      })
      if (!await verify(current)) return
      setRequests(data.requests.filter(item => item.status === 'PENDING'))
      setResult(message)
      setLoadError(false)
    } catch (error) {
      if (forbidden(error)) invalidate(current)
      else if (await verify(current)) {
        // A queue failure does not undo a verified decision. Keep the queue empty.
        setResult(message)
        setLoadError(true)
      }
    } finally {
      if (session.current === current) {
        current.locked = false
        setBusy(null)
        setLoading(false)
      }
    }
  }, [invalidate, verify])

  useEffect(() => {
    const current: Session = { controller: new AbortController(), locked: true }
    session.current = current
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (state.user?.id !== previous.user?.id || state.user?.role !== previous.user?.role) invalidate(current)
    })
    let sequence = 0
    const check = () => {
      const id = ++sequence
      setChecking(true)
      if (!document.hidden) void verify(current).then(ok => {
        if (ok && id === sequence) setChecking(false)
      })
    }
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    queueMicrotask(() => { void load(current) })
    return () => {
      unsubscribe()
      current.controller.abort()
      session.current = null
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [invalidate, load, verify])

  const decide = async (row: ExtensionRequestRow, action: 'APPROVE' | 'REJECT') => {
    const requestId = row.id
    const days = Number(granted[requestId] ?? row.requestedDays)
    if (action === 'APPROVE' && (!Number.isInteger(days) || days < 1 || days > 365)) {
      toast({ title: 'اكتب عدد الأيام الممنوحة (1–365) قبل الاعتماد', variant: 'destructive' })
      return
    }
    const scope = row.semester === null ? 'البرنامج كاملًا' : `الفصل ${row.semester}`
    const context = `${row.user.name} — ${row.program.titleAr} · ${scope}`
    const choice = action === 'APPROVE' ? `اعتماد التمديد لمدة ${days} يومًا` : 'رفض طلب التمديد'
    const current = session.current
    if (!current?.owner || current.locked || !requests.includes(row)) return
    if (!window.confirm(`${choice}؟\n${context}`)) return
    current.locked = true
    setResult('')
    setBusy(requestId)
    const options = { signal: current.controller.signal, retry: false, clearUserOnUnauthorized: false }
    const adminNote = (note[requestId] || '').slice(0, 2000)
    if (!await verify(current)) return
    let message: string
    try {
      const decision = await api<{ ok: boolean; validUntil: string | null }>('/api/admin/extension-requests', {
        ...options, method: 'POST',
        body: JSON.stringify({ requestId, action, grantedDays: days, adminNote }),
      })
      const until = decision.validUntil
      if (decision.ok !== true || (action === 'APPROVE'
        ? typeof until !== 'string' || !Number.isFinite(Date.parse(until))
        : until !== null)) throw new Error('Unconfirmed response')
      // The route persists the submitted grantedDays unchanged and returns validUntil.
      message = action === 'APPROVE'
        ? `اعتُمد التمديد لمدة ${days} يومًا — صالح حتى ${until}`
        : 'رُفض الطلب'
    } catch (error) {
      if (forbidden(error)) return invalidate(current)
      if (!await verify(current)) return
      // ALL can contain only pending items. Check the opposite outcome if the first list misses.
      const expected: Decision = action === 'APPROVE' ? 'APPROVED' : 'REJECTED'
      const opposite: Decision = expected === 'APPROVED' ? 'REJECTED' : 'APPROVED'
      let record: ExtensionRequestRow | undefined
      for (const status of [expected, opposite]) {
        if (status === opposite && !await verify(current)) return
        try {
          const history = await api<{ requests: ExtensionRequestRow[] }>(
            `/api/admin/extension-requests?status=${status}`, options
          )
          record = history.requests.find(item => item.id === requestId && item.status === status)
          if (record) break
        } catch (failure) {
          if (forbidden(failure)) return invalidate(current)
        }
      }
      message = describeRecord(record, expected, current.owner, days, adminNote)
    }
    await load(current, `${context} — ${message}`)
  }

  if (blocked) return <p role="alert">تعذر التحقق من حساب الإدارة. أعد فتح الصفحة.</p>
  if (checking || loading) return <p role="status" className="p-3 text-xs">جاري تحميل الالتماسات...</p>
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3">
      <p className="flex items-center gap-1.5 text-xs font-black text-[#0f2b46]">
        <Clock className="h-4 w-4" /> طلبات تمديد البرامج {loadError ? '— تعذر التحقق من القائمة' : requests.length ? `(${requests.length} معلق)` : '— لا طلبات معلقة'}
      </p>
      <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => { const current = session.current; if (current && !current.locked) void load(current, result) }} className="mt-2">تحديث الالتماسات</Button>
      {result && <p role="status" className="mt-2 text-sm">{result}</p>}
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
                <Input disabled={busy !== null}
                  type="number"
                  min={1}
                  max={365}
                  className="h-9 w-28 text-xs"
                  placeholder="أيام ممنوحة"
                  value={granted[r.id] ?? String(r.requestedDays)}
                  onChange={(e) => setGranted((prev) => ({ ...prev, [r.id]: e.target.value }))}
                />
                <Input disabled={busy !== null}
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
