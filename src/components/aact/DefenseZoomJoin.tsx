'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api } from '@/lib/store'
import { createZoomEmbedRunner, ZOOM_EMBED_STAGE_LABELS, type ZoomEmbedMeeting, type ZoomEmbedStage } from '@/components/aact/StudentLectures'

// Reuse the tested Meeting SDK runner from student meetings, including its
// readiness gate, watchdog, safe retry, secret-free diagnostics and teardown.
type Access = { meetingUrl: string; zoomSdk: ZoomEmbedMeeting | null; meetingPasscode: string | null }

export function DefenseZoomJoin({ sessionId, title }: { sessionId: string; title: string }) {
  const [open, setOpen] = useState(false)
  const [access, setAccess] = useState<Access | null>(null)
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [error, setError] = useState('')
  const [stage, setStage] = useState<ZoomEmbedStage | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const runner = useRef<ReturnType<typeof createZoomEmbedRunner> | null>(null)
  const cleanup = useRef<Promise<boolean>>(Promise.resolve(true))
  const generation = useRef(0)
  const pending = useRef(false)
  const closingRef = useRef(false)
  useEffect(() => () => {
    generation.current++
    pending.current = false
    if (runner.current) cleanup.current = runner.current.cancel()
  }, [sessionId])

  async function enter() {
    if (pending.current || closingRef.current || blocked) return
    pending.current = true
    const version = ++generation.current
    const current = () => generation.current === version
    setBusy(true); setError(''); setStage('preparing'); setAccess(null); setOpen(true)
    try {
      if (runner.current) cleanup.current = runner.current.cancel()
      if (!(await cleanup.current)) {
        if (current()) { setBlocked(true); setStage(null); setError('تعذر إغلاق اتصال Zoom السابق بأمان. حدّث الصفحة قبل إعادة الدخول.') }
        return
      }
      if (!current()) return
      const data = await api<Access>('/api/defense/zoom', {
        method: 'POST', body: JSON.stringify({ sessionId }),
      })
      if (!current()) return
      setAccess(data)
      if (!data.zoomSdk) {
        setStage(null)
        setError('تعذر تجهيز Zoom داخل المنصة. راجع الإدارة أو استخدم الرابط الاحتياطي.')
        return
      }
      const active = createZoomEmbedRunner({
        meeting: data.zoomSdk, getRoot: () => root.current,
        onStatus: value => { if (current()) setStage(value) },
        onError: (_value, message) => { if (current()) { setError(message); setStage(null) } },
      })
      runner.current = active
      await active.start()
    } catch (err) {
      if (current()) {
        setStage(null)
        setError(err instanceof Error ? err.message : 'تعذر تجهيز قاعة المناقشة')
      }
    } finally {
      if (current()) { pending.current = false; setBusy(false) }
    }
  }

  async function close() {
    if (closingRef.current) return
    closingRef.current = true
    generation.current++
    pending.current = false
    setClosing(true)
    try {
      if (runner.current) cleanup.current = runner.current.cancel()
      if (!(await cleanup.current)) setBlocked(true)
    } catch { setBlocked(true) }
    finally {
      setOpen(false); setAccess(null); setStage(null); setError(''); setBusy(false)
      setClosing(false); closingRef.current = false
    }
  }

  return <>
    <Button type="button" size="sm" variant="outline" disabled={busy || closing || blocked || open} onClick={() => void enter()}>
      دخول مناقشة Zoom داخل المنصة
    </Button>
    {blocked && !open && <p role="alert" className="text-sm">حدّث الصفحة قبل دخول Zoom مجدداً لضمان إغلاق الاتصال السابق.</p>}
    <Dialog open={open} onOpenChange={value => { if (!value) void close() }}>
      <DialogContent className="flex h-[90dvh] w-[calc(100vw-1rem)] max-w-[96vw] flex-col overflow-hidden p-3 sm:p-6" dir="rtl">
        <DialogHeader>
          <DialogTitle className="break-words">{title || 'قاعة مناقشة البحث'}</DialogTitle>
          <DialogDescription>المناقشة داخل المنصة. توثيق الحضور والبدء والإنهاء من صلاحية اللجنة، وليس من زر الدخول إلى Zoom.</DialogDescription>
        </DialogHeader>
        {closing ? <p role="status">جارٍ الخروج من القاعة وإغلاق الاتصال…</p> : stage && stage !== 'joined' ? <p role="status">{ZOOM_EMBED_STAGE_LABELS[stage]}</p> : null}
        {!closing && stage === 'joined' && <p role="status">تم الانضمام إلى Zoom. اضغط الانضمام للصوت داخل القاعة عند الحاجة.</p>}
        {!closing && error && <div className="space-y-2 rounded bg-amber-50 p-3 text-sm text-amber-900">
          <p role="alert">{error}</p>
          {!busy && !blocked && <Button type="button" variant="outline" size="sm" onClick={() => void enter()}>إعادة المحاولة داخل المنصة</Button>}
          {access && <div>
            <a className="underline" href={access.meetingUrl} target="_blank" rel="noopener noreferrer">فتح الرابط الخارجي في Zoom</a>
            {access.meetingPasscode && <p>رمز المرور: <span dir="ltr">{access.meetingPasscode}</span></p>}
          </div>}
        </div>}
        <div ref={root} className="min-h-0 flex-1 overflow-auto" dir="ltr" />
      </DialogContent>
    </Dialog>
  </>
}
