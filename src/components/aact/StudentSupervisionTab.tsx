'use client'

import { SupervisionUpload, SupervisionAttachment } from './SupervisionFile'

import { useEffect, useMemo, useRef, useState } from 'react'
import { mergeSupervisionMessages, reconcileLatestSupervisionPage } from '@/lib/supervision-message-order'
import {
  channelMessageAttempt,
  fileConversationAvailable,
  isCampusMeeting,
  MEETING_REQUEST_ACTION,
  retryChannelMessageAttempt,
  type ChannelMessageAttemptInput,
  studentSupervisionView,
  SUPERVISION_MESSAGE_ACTION,
  type MeetingRequestAttempt,
} from '@/lib/campus-meeting'
import { api } from '@/lib/store'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Label } from '@/components/ui/label'
import { Loader2, MessageCircle, Send, Mic, Square, ClipboardCheck, Bot, UserCheck, BookOpen, CheckCircle2 } from 'lucide-react'
import { SupervisorLiveVoiceCall } from '@/components/aact/SupervisorLiveVoiceCall'

interface Message {
  id: string
  senderRole: string
  audience?: string
  content: string
  mode: string
  audioData?: string | null
  audioMime?: string | null
  createdAt: string
}

interface SupervisionRow {
  admission: {
    id: string
    reference: string
    program: string
    programId?: string | null
    status: string
    supervisionMode: string
    supervisor?: { id: string; name: string; email?: string; phone?: string | null } | null
    books: { id: string; title: string; semester?: number | null }[]
    theses: any[]
  }
  messages: Message[]
  olderMessagesBefore?: string | null
  assessments: any[]
}

function dateAr(value?: string | null) {
  if (!value) return '—'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' })
}

function audioSrc(m?: Message) {
  if (!m?.audioData) return ''
  return `data:${m.audioMime || 'audio/webm'};base64,${m.audioData}`
}

function blobToBase64(blob: Blob): Promise<{ data: string; mime: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const raw = String(reader.result || '')
      resolve({ data: raw.includes(',') ? raw.split(',')[1] : raw, mime: blob.type || 'audio/webm' })
    }
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

export function StudentSupervisionTab() {
  const { toast } = useToast()
  // فتح تبويب الإشراف = قراءة رسائل المشرف: تُعلَّم إشعاراتها مقروءة حتى
  // يختفي تنبيه «الخبر العاجل» (رسائل الإدارة تعلّم نفسها عند فتح محادثتها).
  useEffect(() => {
    // A campus meeting opens one conversation, not every programme's inbox.
    if (isCampusMeeting(window.location)) return
    api('/api/student/urgent-messages', { method: 'POST', body: JSON.stringify({ kind: 'SUPERVISION' }) }).catch(() => {})
  }, [])
  const [meeting, setMeeting] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const olderBusy = useRef(false)
  const threadRef = useRef<HTMLDivElement>(null)
  const [rows, setRows] = useState<SupervisionRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messageText, setMessageText] = useState('')
  // Recipient selector (student-side only, shown only when a human supervisor is
  // assigned — this card renders only then). Default ALL. It never filters the
  // thread: all supervision messages stay visible to everyone.
  const [audience, setAudience] = useState('ALL')
  const [sending, setSending] = useState(false)
  const [submitting, setSubmitting] = useState<string | null>(null)
  const [starting, setStarting] = useState<string | null>(null)
  const [answers, setAnswers] = useState<Record<string, Record<string, any>>>({})
  const [tick, setTick] = useState(() => Date.now())
  const autoSubmittedRef = useRef<Set<string>>(new Set())
  const [recording, setRecording] = useState(false)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])

  const active = useMemo(() => rows.find((r) => r.admission.id === activeId) || rows[0] || null, [rows, activeId])
  const threadId = active?.admission.id
  const latestMessageId = active?.messages.at(-1)?.id
  useEffect(() => {
    const thread = threadRef.current
    if (thread && !loading) thread.scrollTop = thread.scrollHeight
  }, [loading, threadId, latestMessageId])

  const hasHumanSupervisor = useMemo(() => {
    const mode = String(active?.admission.supervisionMode || 'AI').toUpperCase()
    return !!active?.admission.supervisor?.id && (mode === 'HUMAN' || mode === 'HYBRID')
  }, [active])

  const load = async () => {
    setLoading(true)
    try {
      const d = await api<{ supervision: SupervisionRow[]; active: SupervisionRow | null }>('/api/my/supervision')
      const { meeting: meetingMode, rows: list } = studentSupervisionView(d.supervision || [], window.location)
      setMeeting(meetingMode)
      if (meetingMode) setAudience('HUMAN')
      setRows((previous) => list.map((row) => {
        const saved = previous.find((item) => item.admission.id === row.admission.id)
        return saved ? { ...row, ...reconcileLatestSupervisionPage(saved, row) } : row
      }))
      setActiveId((prev) => prev && list.some((r) => r.admission.id === prev) ? prev : list[0]?.admission.id || null)
    } catch (e: any) {
      toast({ title: 'تعذر تحميل الإشراف', description: e.message, variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const loadOlder = async () => {
    const before = active?.olderMessagesBefore
    if (!active || !before || olderBusy.current) return
    const admissionId = active.admission.id
    olderBusy.current = true
    setLoadingOlder(true)
    try {
      const query = new URLSearchParams({ admissionId, scope: 'SUPERVISION', before })
      const page = await api<Pick<SupervisionRow, 'messages' | 'olderMessagesBefore'>>('/api/supervisor/messages?' + query)
      setRows((list) => list.map((row) => row.admission.id === admissionId && row.olderMessagesBefore === before
        ? { ...row, messages: mergeSupervisionMessages(page.messages, row.messages), olderMessagesBefore: page.olderMessagesBefore }
        : row))
    } catch {
      toast({ title: 'تعذر تحميل الرسائل الأقدم', variant: 'destructive' })
    } finally {
      olderBusy.current = false
      setLoadingOlder(false)
    }
  }

  const sendingRef = useRef(false)
  const attemptRef = useRef<MeetingRequestAttempt | null>(null)
  const [pendingVoice, setPendingVoice] = useState<{ audioData: string; audioMime?: string; content: string; retryAttempt: MeetingRequestAttempt } | null>(null)
  const send = async (payload?: { mode?: 'TEXT' | 'VOICE'; audioData?: string; audioMime?: string; content?: string; retryAttempt?: MeetingRequestAttempt }) => {
    if (!active || sendingRef.current) return
    const content = (payload?.content ?? messageText).trim()
    if (!content && !payload?.audioData) return
    const targetAdmissionId = active.admission.id
    const targetSupervisorId = active.admission.supervisor?.id ?? null
    const mode = payload?.mode || 'TEXT'
    const isVoice = mode === 'VOICE' || !!payload?.audioData
    const isMeeting = meeting && !!targetSupervisorId
    const attemptInput: ChannelMessageAttemptInput = {
      action: isMeeting ? MEETING_REQUEST_ACTION : SUPERVISION_MESSAGE_ACTION,
      admissionId: targetAdmissionId,
      scope: 'SUPERVISION',
      supervisorId: isMeeting || (isVoice && audience !== 'AI') ? targetSupervisorId : '',
      audience,
      mode,
      content: content || 'ملاحظة صوتية',
      audioData: payload?.audioData || null,
      audioMime: payload?.audioMime || null,
    }
    // A retained recording owns its own key, even after another text send.
    // Changed target/payload is not a retry; do not generate a new key.
    const attempt = payload?.retryAttempt
      ? retryChannelMessageAttempt(payload.retryAttempt, attemptInput)
      : channelMessageAttempt(isVoice ? null : attemptRef.current, attemptInput)
    if (!attempt) {
      toast({ title: 'تغيّر نطاق المسودة الصوتية', description: 'ارجع إلى المحادثة والجهة الأصلية قبل إعادة الإرسال؛ لم يُرسل الصوت مجددًا.', variant: 'destructive' })
      return
    }
    if (!isVoice) attemptRef.current = attempt
    const requestKey = attempt.key
    sendingRef.current = true
    setSending(true)
    try {
      const res = await fetch('/api/supervisor/messages', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          admissionId: targetAdmissionId,
          content,
          mode,
          audioData: payload?.audioData,
          audioMime: payload?.audioMime,
          audience,
          meetingSupervisorId: meeting ? targetSupervisorId : undefined,
          requestKey,
        }),
      })
      const body = await res.json().catch(() => null) as { ok?: boolean; error?: string; duplicate?: boolean } | null
      if (!res.ok || body?.ok !== true) {
        const err: any = new Error(body?.error || 'تعذر إرسال الرسالة')
        err.status = res.status
        throw err
      }
      if (!isVoice) attemptRef.current = null
      if (isVoice) setPendingVoice(null)
      else setMessageText('')
      await load()
    } catch (e: any) {
      if (e?.status === 409) {
        if (!isVoice) attemptRef.current = null
      } else if (!e?.status || e.status >= 500) {
        try {
          const qs = new URLSearchParams({ admissionId: targetAdmissionId, scope: 'SUPERVISION', requestKey })
          if (isMeeting && targetSupervisorId) qs.set('meetingSupervisorId', targetSupervisorId)
          const checkRes = await fetch('/api/supervisor/messages?' + qs.toString(), { cache: 'no-store' })
          if (checkRes.ok) {
            const check = await checkRes.json() as { verifiedMessageId?: string; matchedMessage?: Message | null }
            const saved = check.matchedMessage && check.verifiedMessageId && check.matchedMessage.id === check.verifiedMessageId
              ? check.matchedMessage
              : null
            if (saved) {
              if (!isVoice) attemptRef.current = null
              if (isVoice) setPendingVoice(null)
              else setMessageText('')
              await load()
              toast({ title: 'رسالتك محفوظة في السجل الرسمي', description: 'تبيّن بعد التحقق من المعرّف الرسمي أن الرسالة وصلت بالفعل؛ لم يُكرَّر الإرسال.' })
              return
            }
          }
        } catch { /* keep draft intact and show honest error below */ }
      }
      if (isVoice && payload?.audioData) {
        setPendingVoice({ audioData: payload.audioData, audioMime: payload.audioMime, content, retryAttempt: attempt })
      }
      toast({ title: 'تعذر تأكيد إرسال الرسالة', description: e?.message || 'بقيت مسودتك محفوظة؛ يمكنك إعادة المحاولة بأمان.', variant: 'destructive' })
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const startRecording = async () => {
    if (pendingVoice || sendingRef.current || recording) return
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        toast({ title: 'التسجيل غير مدعوم', description: 'استخدم الكتابة حالياً أو افتح الصفحة بمتصفح أحدث.', variant: 'destructive' })
        return
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      chunksRef.current = []
      const rec = new MediaRecorder(stream)
      recorderRef.current = rec
      rec.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data) }
      rec.onstop = async () => {
        try {
          const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' })
          const { data, mime } = await blobToBase64(blob)
          await send({ mode: 'VOICE', audioData: data, audioMime: mime, content: 'ملاحظة صوتية من الطالب' })
        } catch {
          toast({ title: 'تعذر تجهيز أو تأكيد الملاحظة الصوتية', description: 'راجع سجل المحادثة قبل إعادة التسجيل.', variant: 'destructive' })
        } finally {
          setRecording(false)
          streamRef.current?.getTracks().forEach((t) => t.stop())
          streamRef.current = null
        }
      }
      rec.start()
      setRecording(true)
    } catch (e: any) {
      setRecording(false)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
      toast({ title: 'تعذر فتح الميكروفون', description: e.message, variant: 'destructive' })
    }
  }

  const stopRecording = () => {
    // Keep text send disabled until the stopped recording is converted and
    // its request has started, so another send cannot discard the recording.
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop()
    } catch (error) {
      setRecording(false)
      console.warn('Failed to stop student supervision recorder.', error)
    }
  }

  const setAnswer = (assessmentId: string, questionId: string, value: any) => {
    setAnswers((prev) => ({ ...prev, [assessmentId]: { ...(prev[assessmentId] || {}), [questionId]: value } }))
  }

  const startAssessment = async (assessment: any) => {
    if (starting) return
    if (!window.confirm(`بدء التقييم «${assessment.title}» الآن؟ ستبدأ مدته (${assessment.durationMin} دقيقة) فور التأكيد ولا يتوقف المؤقت.`)) return
    setStarting(assessment.id)
    try {
      await api('/api/supervisor/assessments', { method: 'POST', body: JSON.stringify({ action: 'start', assessmentId: assessment.id }) })
      autoSubmittedRef.current.delete(assessment.id)
      await load()
    } catch (e: any) {
      await load().catch(() => {})
      toast({ title: 'تعذر بدء التقييم', description: e.message, variant: 'destructive' })
    } finally {
      setStarting(null)
    }
  }

  const submitAssessment = async (assessment: any) => {
    setSubmitting(assessment.id)
    try {
      const row = answers[assessment.id] || {}
      const payloadAnswers = assessment.questions.map((q: any) => ({
        questionId: q.id,
        selectedOption: q.type === 'MCQ' || q.type === 'TF' ? row[q.id] : null,
        answerText: q.type === 'MCQ' || q.type === 'TF' ? String(row[q.id] ?? '') : String(row[q.id] || ''),
      }))
      await api('/api/supervisor/assessments', { method: 'POST', body: JSON.stringify({ action: 'submit', assessmentId: assessment.id, answers: payloadAnswers }) })
      toast({ title: 'تم تسليم الاختبار', description: assessment.aiGradingEnabled ? 'تم التصحيح آلياً أو سيظهر فوراً بعد المعالجة.' : 'بانتظار مراجعة المشرف.' })
      await load()
    } catch (e: any) {
      await load().catch(() => {})
      toast({ title: 'تعذر التسليم', description: e.message, variant: 'destructive' })
    } finally {
      setSubmitting(null)
    }
  }

  const anyLiveWindow = (active?.assessments || []).some((a: any) => a.attemptWindow && new Date(a.attemptWindow.endsAt).getTime() > Date.now())
  useEffect(() => {
    if (!anyLiveWindow) return
    const t = setInterval(() => setTick(Date.now()), 1000)
    return () => clearInterval(t)
  }, [anyLiveWindow])

  // انتهاء المدة أثناء المحاولة = تسليم تلقائي بالإجابات الحالية.
  useEffect(() => {
    for (const a of active?.assessments || []) {
      if (!a.attemptWindow) continue
      if (new Date(a.attemptWindow.endsAt).getTime() <= tick && !autoSubmittedRef.current.has(a.id) && submitting !== a.id) {
        autoSubmittedRef.current.add(a.id)
        void submitAssessment(a)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, active, submitting])

  if (loading) return <div className="flex h-52 items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" /></div>
  if (!active && meeting) return <p className="rounded-xl bg-amber-50 p-4">تعذّر تحديد مشرف بشري واحد لهذا البرنامج. راجع التعيين في لوحة الطالب قبل إرسال طلب اللقاء.</p>
  if (!active) return <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">لا يوجد طلب دراسة مرتبط بحسابك بعد.</div>

  return (
    <div className="space-y-5">
      <Card className="border-[#0f2b46]/10"><CardContent className="p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-lg font-black text-[#0f2b46]"><UserCheck className="ml-1 inline h-5 w-5 text-[#a8841a]" /> إشرافي الأكاديمي</h2>
            <p className="mt-1 text-xs font-bold text-slate-500">{active.admission.program} — <span dir="ltr">{active.admission.reference}</span></p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{hasHumanSupervisor ? `مشرفك: ${active.admission.supervisor?.name}` : 'المشرف الذكي الأكاديمي'}</Badge>
              <Badge variant="outline">{hasHumanSupervisor ? (active.admission.supervisionMode === 'HYBRID' ? 'إشراف بشري وذكي' : 'إشراف بشري') : 'إشراف ذكي'}</Badge>
            </div>
          </div>
          {rows.length > 1 && (
            <select className="rounded-xl border px-3 py-2 text-xs font-bold" value={active.admission.id} onChange={(e) => setActiveId(e.target.value)}>
              {rows.map((r) => <option key={r.admission.id} value={r.admission.id}>{r.admission.program}</option>)}
            </select>
          )}
        </div>
      </CardContent></Card>

      {hasHumanSupervisor && (
        <SupervisorLiveVoiceCall admissionId={active.admission.id} role="STUDENT" title="مكالمة صوتية حية مع المشرف" />
      )}

      <div className={meeting ? "" : "grid gap-5 lg:grid-cols-[1fr_360px]"}>
        {hasHumanSupervisor ? (
        <Card className="border-[#0f2b46]/10"><CardContent className="p-5">
          <h3 className="mb-3 text-base font-black text-[#0f2b46]"><MessageCircle className="ml-1 inline h-4 w-4 text-[#a8841a]" /> مراسلة المشرف البشري</h3>
          {active.olderMessagesBefore && <Button className="mb-2" variant="outline" onClick={loadOlder} disabled={loadingOlder}>
            {loadingOlder ? 'جارٍ تحميل الرسائل…' : 'عرض الرسائل الأقدم'}
          </Button>}
          <div ref={threadRef} className="max-h-[420px] space-y-2 overflow-y-auto rounded-2xl bg-slate-50 p-3">
            {active.messages.length ? active.messages.map((m) => {
              const mine = m.senderRole === 'STUDENT'
              return (
                <div key={m.id} className={`flex ${mine ? 'justify-start' : 'justify-end'}`}>
                  <div className={`max-w-[85%] break-words rounded-2xl p-3 text-xs font-bold leading-6 shadow-sm ${mine ? 'bg-[#0f2b46] text-[#f5f0e1]' : 'bg-white text-[#0f2b46]'}`}>
                    <p className="mb-1 text-[10px] opacity-70">{mine ? 'أنت' : m.senderRole === 'AI' ? 'المشرف الذكي' : 'المشرف'}{mine ? ` — إلى: ${m.audience === 'AI' ? 'المشرف الذكي' : m.audience === 'HUMAN' ? 'المشرف البشري' : 'الاثنين'}` : ''} — {dateAr(m.createdAt)}</p>
                    <p>{m.content}</p>
                    <SupervisionAttachment message={m}/>
                    {m.audioData && <audio className="mt-2 w-full" controls src={audioSrc(m)} />}
                  </div>
                </div>
              )
            }) : <p className="p-8 text-center text-sm font-bold text-slate-500">لا توجد رسائل بعد. يمكنك بدء محادثة مع مشرفك.</p>}
          </div>
          {fileConversationAvailable(active.admission)&&active.admission.supervisor?.id&&<SupervisionUpload key={active.admission.id+":"+active.admission.supervisor.id}
            admission={active.admission.id} recipient={active.admission.supervisor.id} refresh={load}/>}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-bold">
            <span>الرسالة موجّهة إلى:</span>
            <select disabled={meeting} className="rounded-xl border px-3 py-2" value={audience} onChange={(e) => setAudience(e.target.value)}>
              <option value="ALL">الكل (الذكي والبشري)</option>
              <option value="AI">المشرف الذكي فقط</option>
              <option value="HUMAN">المشرف البشري فقط</option>
            </select>
            <span className="text-slate-500">{audience === 'AI' ? 'يرد عليك المشرف الذكي فوراً داخل المحادثة ولا يُخطَر البشري.' : audience === 'HUMAN' ? 'تُرسل للبشري فقط ولا يرد الذكي.' : 'تصل للاثنين: رد فوري من الذكي وإخطار للبشري.'}</span>
          </div>
          <div className="mt-3 grid gap-2 md:grid-cols-[1fr_auto]">
            <Textarea rows={2} value={messageText} onChange={(e) => setMessageText(e.target.value)} placeholder="اكتب سؤالك أو أرسل توضيحاً للمشرف..." />
            <div className="flex gap-2 md:flex-col">
              <Button onClick={() => send()} disabled={sending || recording || !messageText.trim()} className="bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]"><Send className="ml-1 h-4 w-4" /> إرسال</Button>
              <Button onClick={recording ? stopRecording : startRecording} disabled={sending || (!!pendingVoice && !recording)} variant="outline" className={recording ? 'border-red-300 font-black text-red-600' : 'font-black'}>{recording ? <Square className="ml-1 h-4 w-4" /> : <Mic className="ml-1 h-4 w-4" />} {recording ? 'إيقاف' : 'صوت'}</Button>
            </div>
          </div>
          {pendingVoice && (
            <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-bold text-amber-950">
              <span>لم يتأكد حفظ الملاحظة الصوتية بعد؛ بقيت مسودتها محفوظة لديك.</span>
              <div className="flex gap-2">
                <Button size="sm" disabled={sending} onClick={() => void send({ mode: 'VOICE', ...pendingVoice })} className="bg-[#0f2b46] text-[#e0b83a]">إعادة إرسال الصوت</Button>
                <Button size="sm" variant="outline" disabled={sending} onClick={() => setPendingVoice(null)}>إلغاء المسودة</Button>
              </div>
            </div>
          )}
        </CardContent></Card>
        ) : (
          <Card className="border-[#c9a227]/30 bg-[#fffaf0]"><CardContent className="p-5">
            <h3 className="mb-3 text-base font-black text-[#0f2b46]"><Bot className="ml-1 inline h-4 w-4 text-[#a8841a]" /> إشراف ذكي فقط</h3>
            <p className="rounded-2xl bg-white p-4 text-sm font-bold leading-7 text-slate-600 ring-1 ring-[#c9a227]/15">
              هذا الطلب مضبوط حالياً على الإشراف الذكي، لذلك لا تظهر مراسلة المشرف البشري ولا المكالمة الصوتية المباشرة. عند تعيين مشرف بشري من الإدارة ستظهر أدوات المحادثة والصوت تلقائياً.
            </p>
          </CardContent></Card>
        )}

        {!meeting && <Card className="border-[#c9a227]/30 bg-[#fffaf0]"><CardContent className="p-5">
          <h3 className="mb-3 text-base font-black text-[#0f2b46]"><BookOpen className="ml-1 inline h-4 w-4" /> كتبك تحت الإشراف</h3>
          <div className="space-y-2">
            {active.admission.books.length ? active.admission.books.map((b) => <div key={b.id} className="rounded-xl bg-white p-3 text-xs font-bold text-slate-600 ring-1 ring-[#c9a227]/15">{b.title}</div>) : <p className="text-xs font-bold text-slate-500">لا توجد كتب مقررة ظاهرة بعد.</p>}
          </div>
          <div className="mt-4 rounded-xl bg-white p-3 text-xs font-bold leading-6 text-slate-600">
            {hasHumanSupervisor ? 'المشرف يستطيع إنشاء اختبار خاص لك من هذه الكتب وبنك المعرفة، وتصحيحه آلياً أو مراجعته بشرياً.' : 'المشرف الذكي يستخدم هذه الكتب وبنك المعرفة في الإرشاد الأكاديمي والتحضير للاختبارات.'}
          </div>
        </CardContent></Card>}
      </div>

      {!meeting && <Card className="border-[#0f2b46]/10"><CardContent className="p-5">
        <h3 className="mb-3 text-base font-black text-[#0f2b46]"><ClipboardCheck className="ml-1 inline h-4 w-4 text-[#a8841a]" /> اختباراتي الخاصة من المشرف</h3>
        {active.assessments.length ? <div className="space-y-4">{active.assessments.map((a) => {
          const attempts = a.attempts || []
          const last = attempts[0]
          const policy = a.attemptPolicy || { maxAttempts: 3, completedAttempts: attempts.length, passed: attempts.some((at: any) => at.passed === true || (at.score ?? 0) >= a.passScore), attemptsLeft: Math.max(0, 3 - attempts.length), canAttempt: attempts.length < 3, reveal: false }
          const windowLive = !!a.attemptWindow && new Date(a.attemptWindow.endsAt).getTime() > tick
          const remainingMs = a.attemptWindow ? Math.max(0, new Date(a.attemptWindow.endsAt).getTime() - tick) : 0
          const remainingLabel = `${Math.floor(remainingMs / 60000)}:${String(Math.floor((remainingMs % 60000) / 1000)).padStart(2, '0')}`
          return (
            <div key={a.id} className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h4 className="font-black text-[#0f2b46]">{a.title}</h4>
                  <p className="mt-1 text-xs font-bold text-slate-500">{a.questions?.length || 0} سؤال — {a.totalPoints} نقطة — النجاح {a.passScore}% — المدة {a.durationMin} دقيقة — المحاولات {policy.completedAttempts}/{policy.maxAttempts}</p>
                </div>
                {policy.passed ? <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">ناجح</Badge> : last ? <Badge className={(last.score ?? 0) >= a.passScore ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>{last.score ?? 'بانتظار التصحيح'}%</Badge> : <Badge variant="outline">لم يسلّم</Badge>}
              </div>
              {a.description && <p className="mt-2 rounded-xl bg-slate-50 p-3 text-xs font-bold leading-6 text-slate-600">{a.description}</p>}
              {attempts.length > 0 && (
                <div className="mt-3 space-y-2">
                  {attempts.map((at: any, ai: number) => (
                    <div key={at.id || ai} className="rounded-xl bg-[#f8fafc] p-3 text-xs font-bold leading-6 text-slate-600">
                      <p><CheckCircle2 className="ml-1 inline h-4 w-4 text-emerald-600" /> محاولة {attempts.length - ai}: {dateAr(at.submittedAt)} — الحالة: {at.status}{at.score != null ? ` — النتيجة: ${at.score}%` : ''}</p>
                      {at.feedback && <p className="mt-1 text-[#0f2b46]">{at.feedback}</p>}
                      {(at.answers || []).filter((an: any) => an.aiFeedback).map((an: any, bi: number) => (
                        <p key={bi} className="mt-1 text-slate-500">• {an.aiFeedback}</p>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              {policy.passed ? (
                <p className="mt-3 rounded-xl bg-emerald-50 p-3 text-xs font-black text-emerald-700">اجتزت هذا التقييم — يمكنك مراجعة التصحيح الكامل أعلاه.</p>
              ) : !policy.canAttempt ? (
                <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs font-black text-amber-700">استنفدت محاولاتك ({policy.maxAttempts}) في هذا التقييم — التصحيح الكامل ظاهر أعلاه للمراجعة.</p>
              ) : !windowLive ? (
                <div className="mt-4 rounded-xl border border-dashed border-[#c9a227]/50 bg-[#fffaf0] p-4 text-center">
                  <p className="text-xs font-bold leading-6 text-slate-600">المحاولات المتبقية: {policy.attemptsLeft} من {policy.maxAttempts}. عند بدء التقييم تبدأ مدته ({a.durationMin} دقيقة) من ساعة المنصة، والتسليم بعد انتهائها مرفوض — وعند انتهاء الوقت أثناء الحل يُسلَّم ما كتبته تلقائياً. الإجابات الصحيحة لا تظهر في التصحيح حتى تنجح أو تستنفد محاولاتك.</p>
                  <Button onClick={() => startAssessment(a)} disabled={starting === a.id} className="mt-3 bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]">
                    {starting === a.id ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <ClipboardCheck className="ml-2 h-4 w-4" />} بدء التقييم
                  </Button>
                </div>
              ) : (
                <div className="mt-4 space-y-4">
                  <p className={`rounded-xl p-3 text-center text-sm font-black ${remainingMs <= 60000 ? 'bg-red-50 text-red-600' : 'bg-[#0f2b46] text-[#e0b83a]'}`}>الوقت المتبقي: {remainingLabel} — عند انتهائه يُسلَّم التقييم تلقائياً</p>
                  {a.questions.map((q: any, idx: number) => (
                    <div key={q.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-3">
                      <p className="mb-2 text-sm font-black leading-6 text-[#0f2b46]">{idx + 1}. {q.text}</p>
                      {(q.type === 'MCQ' || q.type === 'TF') ? (
                        <RadioGroup value={String((answers[a.id] || {})[q.id] ?? '')} onValueChange={(v) => setAnswer(a.id, q.id, Number(v))}>
                          {(q.options || ['صح', 'خطأ']).map((op: string, i: number) => (
                            <div key={i} className="flex items-center gap-2 rounded-xl bg-white p-2">
                              <RadioGroupItem value={String(i)} id={`${q.id}-${i}`} />
                              <Label htmlFor={`${q.id}-${i}`} className="cursor-pointer text-xs font-bold leading-5 text-slate-700">{op}</Label>
                            </div>
                          ))}
                        </RadioGroup>
                      ) : (
                        <Textarea rows={3} value={(answers[a.id] || {})[q.id] || ''} onChange={(e) => setAnswer(a.id, q.id, e.target.value)} placeholder="اكتب إجابتك هنا..." />
                      )}
                      {q.sourceBookTitle && <p className="mt-2 text-[10px] font-bold text-[#a8841a]">المصدر: {q.sourceBookTitle}</p>}
                    </div>
                  ))}
                  <Button onClick={() => submitAssessment(a)} disabled={submitting === a.id} className="bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]">
                    {submitting === a.id ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <ClipboardCheck className="ml-2 h-4 w-4" />} تسليم الاختبار للمشرف
                  </Button>
                </div>
              )}
            </div>
          )
        })}</div> : (
          <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold leading-7 text-slate-500">
            {hasHumanSupervisor ? 'لم ينشر لك المشرف البشري اختباراً خاصاً بعد. يمكنك مراسلته من قسم المراسلة عند الحاجة.' : 'أنت حالياً تحت إشراف ذكي فقط؛ عند تعيين مشرف بشري ستظهر هنا اختباراته الخاصة وأدوات التواصل معه.'}
            <br />
            <Bot className="ml-1 inline h-4 w-4 text-[#a8841a]" /> الاختبارات الخاصة ستظهر هنا فور نشرها.
          </div>
        )}
      </CardContent></Card>}
    </div>
  )
}
