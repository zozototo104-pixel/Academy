'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/store'
import { toast } from '@/hooks/use-toast'
import { getSharedAudio, playOnSharedAudio } from '@/lib/audioPlayer'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Volume2, VolumeX, Loader2, Clock, AlertTriangle } from 'lucide-react'

// شريط التذكير اليومي للطالب: أحمر نابض، ثابت في أعلى لوحته حتى يُنجز المطلوب.
// زر الصوت بجانبه مباشرة. عند تحميل اللوحة تُحاوَل قراءة التذكير صوتيًا مرة
// واحدة في الجلسة (القناة الصوتية المشتركة مفتوحة عادةً بعد أول لمسة، فعند
// هاريس يظهر الصوت لوحده؛ وإن منعه المتصفح يبقى الزر للتشغيل/إعادة التشغيل).
interface ReminderItem {
  enrollmentId: string
  programId: string
  programTitle: string
  status: string
  maxDays: number | null
  deadlineAt: string | null
  daysLeft: number | null
  pending: { kind: string; title: string; detail: string }[]
  renewableSemesters?: number[]
  canRenewProgram?: boolean
  finalScore?: number | null
}

interface ExtensionRequest {
  semester: number | null
  id: string
  enrollmentId: string
  status: string
  requestedDays: number
  validUntil?: string | null
  grantedDays?: number | null
  adminNote?: string | null
}

function fmtDate(value: string): string {
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('ar-EG')
}

export default function StudentReminderBanner({ enrollmentId, archiveMode, onRefreshStudy }: { enrollmentId: string; archiveMode?: 'GRADUATED' | 'EXPIRED' | null; onRefreshStudy?: () => void }) {
  const [reminders, setReminders] = useState<ReminderItem[]>([])
  const [requests, setRequests] = useState<ExtensionRequest[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [formOpen, setFormOpen] = useState<string | null>(null)
  const [formDays, setFormDays] = useState('')
  const [formReason, setFormReason] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const autoPlayedRef = useRef(false)
  const readTracker = useRef({ sequence: 0 })
  const previousSnapshot = useRef<string | null>(null)
  const refreshRef = useRef(onRefreshStudy)
  const archiveRef = useRef(archiveMode)

  useEffect(() => {
    refreshRef.current = onRefreshStudy
    archiveRef.current = archiveMode
  }, [onRefreshStudy, archiveMode])

  const load = useCallback(async (forceRefreshStudy = false) => {
    const tracker = readTracker.current
    const sequence = ++tracker.sequence
    try {
      const data = await api<{ reminders: ReminderItem[]; requests: ExtensionRequest[] }>('/api/student/reminders?enrollmentId=' + encodeURIComponent(enrollmentId))
      if (sequence !== tracker.sequence) return
      const nextReminders = (data.reminders || []).filter(r => r.enrollmentId === enrollmentId)
      const nextRequests = (data.requests || []).filter(r => r.enrollmentId === enrollmentId)
      const selected = nextReminders[0]
      const snapshot = JSON.stringify({
        status: selected?.status,
        eligible: selected?.renewableSemesters,
        canRenewProgram: selected?.canRenewProgram,
        deadline: selected?.deadlineAt,
        requests: nextRequests.map(r => [r.id, r.status, r.validUntil, !!r.validUntil && new Date(r.validUntil).getTime() > Date.now()]),
      })
      const changed = previousSnapshot.current !== null && previousSnapshot.current !== snapshot
      const archiveMismatch = !!selected && archiveRef.current !== undefined &&
        (selected.status === 'EXPIRED') !== (archiveRef.current === 'EXPIRED')
      previousSnapshot.current = snapshot
      setReminders(nextReminders)
      setRequests(nextRequests)
      setLoadError(false)
      if (!forceRefreshStudy && (changed || archiveMismatch)) refreshRef.current?.()
      return nextRequests
    } catch {
      if (sequence === tracker.sequence) setLoadError(true)
      return null
    } finally {
      if (sequence === tracker.sequence) {
        setLoaded(true)
        if (forceRefreshStudy) refreshRef.current?.()
      }
    }
  }, [enrollmentId])

  useEffect(() => {
    const tracker = readTracker.current
    const refresh = () => { if (document.visibilityState === 'visible') void load() }
    const initial = setTimeout(() => void load(), 0)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearTimeout(initial)
      ++tracker.sequence
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [load])

  const watchRenewal = requests.some(r => r.status === 'PENDING' || (r.status === 'APPROVED' && !!r.validUntil && new Date(r.validUntil).getTime() > Date.now())) ||
    reminders.some(r => r.status === 'EXPIRED' || !!r.renewableSemesters?.length || (r.daysLeft != null && r.daysLeft <= 1))
  useEffect(() => {
    if (!watchRenewal) return
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 60_000)
    return () => clearInterval(timer)
  }, [load, watchRenewal])

  const speakText = useCallback(async (text: string) => {
    if (speaking && audioRef.current) {
      audioRef.current.pause()
      setSpeaking(false)
      return
    }
    try {
      setSpeaking(true)
      const res = await fetch('/api/ai/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 950) }),
      })
      if (!res.ok) throw new Error('تعذر توليد الصوت')
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const audio = getSharedAudio()
      audio.onended = () => setSpeaking(false)
      audioRef.current = audio
      const ok = await playOnSharedAudio(url)
      if (!ok) throw new Error('autoplay blocked')
    } catch {
      setSpeaking(false)
      toast({ title: 'تنبيه', description: 'تعذر تشغيل الصوت الآن — اضغط زر الصوت مرة أخرى', variant: 'destructive' })
    }
  }, [speaking])

  const needsReminder = (r: ReminderItem) => r.status === 'EXPIRED' || !!r.renewableSemesters?.length || r.pending.length > 0 || (r.daysLeft != null && r.daysLeft <= 10)
  const visible = reminders.filter((r) => r.enrollmentId === enrollmentId && (needsReminder(r) || requests.some(q => q.enrollmentId === r.enrollmentId)))
  // Early extension is a routine action, not a reason to display a reminder.
  const earlyExtension = reminders.find(r => r.enrollmentId === enrollmentId && r.status !== 'EXPIRED' && r.canRenewProgram)
  const voiceText = visible
    .map((r) => {
      if (r.status === 'EXPIRED') return ''
      const items = r.pending.slice(0, 3).map((p) => `${p.title}`).join('، ')
      const deadline = r.daysLeft != null && r.daysLeft <= 10 ? ` باقي ${r.daysLeft} أيام على انتهاء برنامج ${r.programTitle}.` : ''
      return `${items ? `تذكير: ${items}.` : ''}${deadline}`
    })
    .join(' ')
    .trim()

  // محاولة تشغيل صوتي تلقائية مرة واحدة في الجلسة عند وجود تذكير عاجل.
  useEffect(() => {
    if (!loaded || autoPlayedRef.current || !voiceText) return
    autoPlayedRef.current = true
    try {
      if (sessionStorage.getItem('reminder-voice-played') === new Date().toISOString().slice(0, 10)) return
      sessionStorage.setItem('reminder-voice-played', new Date().toISOString().slice(0, 10))
    } catch { /* بلا تخزين = بلا منع تكرار، المحاولة نفسها آمنة */ }
    // مؤجَّلة لتفادي setState متزامن داخل الـ effect (قاعدة react-hooks).
    const timer = setTimeout(() => { void speakText(voiceText) }, 0)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, voiceText])

  if (!loaded) return <p role="status" className="mb-3 text-xs text-slate-500">جاري التحقق من حالة الدراسة والالتماسات...</p>
  if (loadError) return <div role="alert" className="mb-4 rounded-xl border border-amber-200 p-3 text-xs text-amber-800">تعذر تحميل حالة الالتماسات. <Button type="button" size="sm" variant="outline" onClick={() => void load()}>إعادة المحاولة</Button></div>
  if (!visible.length && !earlyExtension) return null

  const expired = visible[0]?.status === 'EXPIRED'
  const urgent = !expired && visible.some(needsReminder)

  const submitRequest = async (enrollmentId: string, semester: number | null) => {
    if (submitting) return
    const days = Number(formDays)
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      toast({ title: 'عدد أيام التمديد يجب أن يكون بين 1 و 365', variant: 'destructive' })
      return
    }
    if (formReason.trim().length < 10 || formReason.trim().length > 2000) {
      toast({ title: 'اكتب سببًا مقنعًا من 10 إلى 2000 حرف', variant: 'destructive' })
      return
    }
    setSubmitting(true)
    try {
      const result = await api<{ request: ExtensionRequest }>('/api/student/extension-requests', {
        method: 'POST',
        body: JSON.stringify({ enrollmentId, semester, requestedDays: days, reason: formReason.trim() }),
      })
      setRequests(prev => [result.request, ...prev.filter(r => r.id !== result.request.id)])
      toast({ title: 'تم إرسال الالتماس — بانتظار قرار الإدارة' })
      setFormOpen(null)
      setFormDays('')
      setFormReason('')
      await load()
    } catch (e: any) {
      const refreshed = await load()
      const saved = refreshed?.some(q => q.enrollmentId === enrollmentId && q.semester === semester && q.status === 'PENDING')
      if (saved) {
        setFormOpen(null)
        setFormDays('')
        setFormReason('')
        toast({ title: 'طلب التمديد محفوظ في السجل الرسمي', description: 'تبيّن بعد التحقق من السجل أن الطلب مسجل بالفعل وبانتظار قرار الإدارة؛ لم يُكرَّر الإرسال.' })
      } else {
        toast({ title: e?.message || 'تعذر إرسال طلب التمديد', variant: 'destructive' })
      }
    } finally {
      setSubmitting(false)
    }
  }

  const renderRenewalScope = (r: ReminderItem, scope: number | null, compact = false) => {
    const key = r.enrollmentId + '-' + (scope ?? 'program')
    const pendingRequest = requests.find(q => q.enrollmentId === r.enrollmentId && q.semester === scope && q.status === 'PENDING')
    const label = scope === null ? (r.status === 'EXPIRED' ? 'تجديد البرنامج' : 'تمديد البرنامج') : `تجديد الفصل ${scope}`
    return <div key={key}>{pendingRequest ? (
    <p className="mt-2 text-xs font-black text-amber-700">طلب {label} ({pendingRequest.requestedDays} يومًا) معلق بانتظار قرار الأدمن.</p>
  ) : formOpen === key ? (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Input type="number" min={1} max={365} className="h-9 w-32 text-xs" placeholder="أيام التمديد" value={formDays} onChange={(e) => setFormDays(e.target.value)} />
        <Input className="h-9 min-w-[min(220px,100%)] flex-1 text-xs" placeholder="سبب مقنع للتمديد..." maxLength={2000} disabled={submitting} value={formReason} onChange={(e) => setFormReason(e.target.value)} />
      </div>
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={submitting} onClick={() => submitRequest(r.enrollmentId, scope)} className={`h-9 text-xs font-black ${compact ? 'bg-[#0f2b46] text-white hover:bg-[#12365c]' : 'bg-red-600 hover:bg-red-700'}`}>
          {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'إرسال الالتماس'}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={() => setFormOpen(null)} className="h-9 text-xs font-black">إلغاء</Button>
      </div>
    </div>
  ) : (
    <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={() => { setFormOpen(key); setFormDays(''); setFormReason('') }} className={compact ? 'h-auto min-h-8 max-w-full whitespace-normal border-slate-200 py-1.5 text-start text-xs font-bold leading-5 text-[#0f2b46] hover:bg-slate-50' : 'mt-2 h-auto min-h-9 max-w-full whitespace-normal border-red-300 py-1.5 text-start text-xs font-black leading-5 text-red-700 hover:bg-red-50'}>
      {compact ? 'طلب تمديد البرنامج' : <><AlertTriangle className="ml-1 h-3.5 w-3.5 shrink-0" /> تقديم التماس {label}</>}
    </Button>
  )}</div>
  }

  if (!visible.length && earlyExtension) {
    return (
      <div className="mb-3" role="region" aria-label="طلب تمديد البرنامج">
        {renderRenewalScope(earlyExtension, null, true)}
      </div>
    )
  }

  return (
    <div className={`mb-6 rounded-[2rem] border-2 p-4 shadow-sm ${urgent ? 'border-red-500 bg-red-50' : 'border-slate-200 bg-slate-50'}`} role={urgent ? 'alert' : 'region'} aria-label={urgent ? 'تذكير دراسي' : 'تمديد أو تجديد البرنامج'}>
      <div className="flex flex-wrap items-start gap-3">
        {urgent && <span className="relative mt-1 flex h-4 w-4 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
          <span className="relative inline-flex h-4 w-4 rounded-full bg-red-600" />
        </span>}
        <div className="min-w-0 flex-1 basis-[calc(100%-1.75rem)] sm:basis-0">
          <p className="text-sm font-black leading-6 text-red-700">{expired ? 'تجديد البرنامج' : urgent ? 'تذكير دراسي' : 'تمديد مدة البرنامج'}</p>
          <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={() => void load(true)} className="mt-2 h-auto min-h-9 max-w-full whitespace-normal text-start leading-5">تحديث حالة البرنامج والالتماسات</Button>
          <div className="mt-2 space-y-3">
            {visible.map((r) => {
              const scopes: (number | null)[] = [
                ...((r.canRenewProgram ?? (r.status === 'EXPIRED')) ? [null] : []),
                ...(r.status === 'EXPIRED' ? [] : r.renewableSemesters ?? []),
              ]
              return (
                <div key={r.enrollmentId} className="rounded-2xl border border-red-200 bg-white p-3">
                  <p className="text-xs font-black leading-6 text-[#0f2b46]">{r.programTitle}</p>
                  {r.status === 'EXPIRED' ? (
                    <p className="mt-1 text-xs font-bold leading-6 text-red-700">
                      أُغلق البرنامج لانتهاء مدته{r.finalScore != null ? ` — درجتك المرصودة: ${r.finalScore}` : ''}. اطلب تمديدًا بأسباب مقنعة وسيقرر الأدمن.
                    </p>
                  ) : (
                    <>
                      {r.deadlineAt && r.daysLeft != null && (
                        <p className="mt-1 flex items-center gap-1 text-xs font-bold leading-6 text-red-700">
                          <Clock className="h-3.5 w-3.5" />
                          {r.daysLeft <= 10 ? `تنبيه: باقي ${r.daysLeft} أيام على انتهاء المدة (${fmtDate(r.deadlineAt)})` : `آخر موعد للبرنامج: ${fmtDate(r.deadlineAt)} — باقي ${r.daysLeft} يومًا`}
                        </p>
                      )}
                      <ul className="mt-1 space-y-1">
                        {r.pending.slice(0, 5).map((p, i) => (
                          <li key={i} className="text-xs font-bold leading-6 text-slate-600">• {p.title} — {p.detail}</li>
                        ))}
                        {r.pending.length > 5 && <li className="text-xs font-bold text-slate-500">و{r.pending.length - 5} مهام أخرى بانتظارك.</li>}
                      </ul>
                    </>
                  )}
                  {requests.filter(q => q.enrollmentId === r.enrollmentId).filter((q, i, rows) => rows.findIndex(x => x.semester === q.semester) === i).filter(q => q.status !== 'PENDING' || !scopes.includes(q.semester)).map(q => (
                    <p key={q.id} className="mt-2 text-xs font-bold text-slate-700">
                      {q.semester === null ? 'التماس البرنامج' : `التماس الفصل ${q.semester}`} — {q.status === 'PENDING' ? 'بانتظار القرار' : q.status === 'REJECTED' ? 'مرفوض' : q.status === 'SUPERSEDED' ? 'استُبدل بتجديد البرنامج' : q.status === 'APPROVED' ? (q.validUntil ? `مقبول حتى ${new Date(q.validUntil).toLocaleString('ar-EG', { timeZone: 'Asia/Gaza' })}` : 'مقبول') : q.status}{q.adminNote ? ` — ملاحظة الإدارة: ${q.adminNote}` : ''}
                    </p>
                  ))}
                  {scopes.map(scope => renderRenewalScope(r, scope))}
                </div>
              )
            })}
          </div>
        </div>
        {voiceText && <Button
          type="button"
          variant="outline"
          onClick={() => speakText(voiceText)}
          className="h-11 w-full shrink-0 rounded-2xl border-red-300 bg-white px-3 text-xs font-black text-red-700 hover:bg-red-100 sm:w-auto"
          title="استمع للتذكير"
        >
          {speaking ? <VolumeX className="ml-1.5 h-4 w-4" /> : <Volume2 className="ml-1.5 h-4 w-4" />}
          {speaking ? 'إيقاف الصوت' : 'استمع للتذكير'}
        </Button>}
      </div>
    </div>
  )
}
