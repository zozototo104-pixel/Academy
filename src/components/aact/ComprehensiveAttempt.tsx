'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { monotonicExamDeadline, displayExamSeconds, examDeliveryUncertainty, examTimeRange, isConfirmedComprehensiveResult } from '@/lib/comprehensive-exam-clock'

type DisplayQuestion = {
  questionId: string
  order: number
  type: string
  text: string
  displayOptions: string[]
  displayToReal: number[]
}

type ExamState = {
  attemptId: string
  questions: DisplayQuestion[]
  monotonicDeadline: number
  deliveryUncertainty: number
  durationMin: number
  passScore: number
  examTitle: string
  programTitle: string
}

type ResultState = {
  score: number
  passed: boolean
  qualified: boolean
  certificateSerial: string | null
  qualificationError: string | null
}

function formatTime(totalSeconds: number) {
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

type Props = { token: string; campus?: never } | {
  token?: never
  campus: { url: string; invitationId: string; enrollmentId: string }
}

export function ComprehensiveAttempt({ token, campus }: Props) {
  const url = campus?.url
  const invitationId = campus?.invitationId
  const enrollmentId = campus?.enrollmentId
  const requested = useRef(false)
  const available = !!(token || invitationId)
  const backup = useRef<string | null>(null)
  const [loading, setLoading] = useState(available)
  const [error, setError] = useState(available ? '' : 'رابط الدعوة غير صحيح')
  const [exam, setExam] = useState<ExamState | null>(null)
  const [result, setResult] = useState<ResultState | null>(null)
  const [answers, setAnswers] = useState<Record<string, number | null>>({})
  const latestAnswers = useRef<Record<string, number | null>>({})
  const autoAttempt = useRef<string | null>(null)
  const [{ latest: remaining, earliest }, setRemaining] = useState({ latest: 0, earliest: 0 })
  const [submitting, setSubmitting] = useState(false)
  const submittedRef = useRef(false)

  const submit = useCallback(
    async (currentAnswers: Record<string, number | null>) => {
      if (submittedRef.current || !available) return
      submittedRef.current = true
      setSubmitting(true)
      setError('')
      const unconfirmed = 'لم نتأكّد من وصول نتيجة التسليم. أعد المحاولة من نفس الصفحة؛ إجاباتك لم تُمسح.'
      try {
        const r = await fetch(url ?? '/api/comprehensive-exams/attempt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(url ? { action: 'submit', invitationId, attemptId: exam?.attemptId } : { token }),
            answers: Object.entries(currentAnswers).map(([questionId, selectedOption]) => ({ questionId, selectedOption })),
          }),
        }).catch(() => { throw new Error(unconfirmed) })
        const d = await r.json().catch(() => null)
        const duplicate = d?.code === 'ALREADY_SUBMITTED'
        if ((r.ok || duplicate) && !isConfirmedComprehensiveResult(d)) throw new Error(unconfirmed)
        if (backup.current && (r.ok || duplicate)) {
          try { sessionStorage.removeItem(backup.current) } catch { /* optional storage */ }
        }
        if (!r.ok) {
          if (duplicate) {
            setResult({ score: d?.score ?? 0, passed: !!d?.passed, qualified: false, certificateSerial: null, qualificationError: null })
            return
          }
          throw new Error(d?.error || 'تعذر تسليم الامتحان')
        }
        setResult({
          score: d?.score ?? 0,
          passed: !!d?.passed,
          qualified: !!d?.qualified,
          certificateSerial: d?.certificateSerial || null,
          qualificationError: d?.qualificationError || null,
        })
      } catch (err: any) {
        setError(err?.message || 'تعذر تسليم الامتحان')
        submittedRef.current = false
      } finally {
        setSubmitting(false)
      }
    },
    [token, available, url, invitationId, exam],
  )

  useEffect(() => {
    if (!available || requested.current) return
    requested.current = true
    const sentAt = performance.now()
    const request = url
      ? fetch(url, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'open', invitationId }) })
      : fetch(`/api/comprehensive-exams/attempt?token=${encodeURIComponent(token ?? '')}`, { cache: 'no-store' })
    request
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        if (!ok) throw new Error(d?.error || 'تعذر فتح الامتحان')
        if (d?.status === 'GRADED') {
          if (!isConfirmedComprehensiveResult(d)) throw new Error('تعذّر التحقّق من النتيجة. افتح الدعوة نفسها بعد عودة الاتصال.')
          setResult({
            score: d?.score ?? 0,
            passed: !!d?.passed,
            qualified: !!d?.certificateSerial,
            certificateSerial: d?.certificateSerial || null,
            qualificationError: null,
          })
          return
        }
        if (url && enrollmentId && invitationId && d?.attemptId) {
          backup.current = JSON.stringify(['campus-comprehensive', enrollmentId, invitationId, d.attemptId])
          try {
            const stored = JSON.parse(sessionStorage.getItem(backup.current) || '{}')
            const valid: Record<string, number> = {}
            for (const q of d.questions) {
              const index = stored?.[q.questionId]
              if (Number.isInteger(index) && index >= 0 && index < q.displayOptions.length) valid[q.questionId] = index
            }
            latestAnswers.current = valid
            setAnswers(valid)
          } catch { /* Never change server time or attempt to recover a different snapshot. */ }
        }
        const now = performance.now()
        const deadline = monotonicExamDeadline(d?.deadlineAt, d?.serverNow, now, d?.remainingSeconds ?? 0)
        const uncertainty = examDeliveryUncertainty(sentAt, now, d?.serverReceivedAt, d?.serverNow) ?? 0
        setExam({
          attemptId: d?.attemptId,
          questions: Array.isArray(d?.questions) ? d.questions : [],
          monotonicDeadline: deadline,
          deliveryUncertainty: uncertainty,
          durationMin: d?.durationMin ?? 0,
          passScore: d?.passScore ?? 60,
          examTitle: d?.examTitle || 'الامتحان الشامل',
          programTitle: d?.programTitle || '',
        })
        setRemaining(examTimeRange(deadline, now, uncertainty))
      })
      .catch((err: any) => setError(err?.message || 'تعذر فتح الامتحان'))
      .finally(() => setLoading(false))
  }, [token, available, url, enrollmentId, invitationId])

  // The visible clock never restarts on edits or after a suspended tab.
  useEffect(() => {
    if (!exam || result) return
    const tick = () => {
      const clock = examTimeRange(exam.monotonicDeadline, performance.now(), exam.deliveryUncertainty)
      setRemaining(current => current.latest === clock.latest && current.earliest === clock.earliest ? current : clock)
      if (clock.latest === 0 && autoAttempt.current !== exam.attemptId && !submittedRef.current) {
        autoAttempt.current = exam.attemptId
        void submit(latestAnswers.current)
      }
    }
    const timer = window.setInterval(tick, 250)
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('focus', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
      window.removeEventListener('focus', tick)
    }
  }, [exam, result, submit])

  if (loading) {
    return (
      <div dir="rtl" className="mx-auto max-w-2xl px-4 py-16 text-center text-sm font-bold text-slate-600">
        جاري فتح الامتحان…
      </div>
    )
  }

  if (error && !exam) {
    return (
      <div dir="rtl" className="mx-auto max-w-2xl px-4 py-16">
        <div className="rounded-2xl border border-red-300 bg-red-50 p-6 text-center">
          <h1 className="text-lg font-black text-red-900">تعذر فتح الامتحان</h1>
          <p className="mt-2 text-sm font-bold leading-relaxed text-red-800">{error}</p>
          <p className="mt-3 text-xs leading-relaxed text-slate-600">
            إن انتهت صلاحية الدعوة أو أُلغيت، تواصل مع إدارة الأكاديمية لتجديدها — التجديد قرار الإدارة فقط.
          </p>
        </div>
      </div>
    )
  }

  if (result) {
    return (
      <div dir="rtl" className="mx-auto max-w-2xl px-4 py-16">
        <div className={`rounded-2xl border p-6 text-center ${result.passed ? 'border-emerald-300 bg-emerald-50' : 'border-red-300 bg-red-50'}`}>
          <h1 className={`text-xl font-black ${result.passed ? 'text-emerald-900' : 'text-red-900'}`}>
            {result.passed ? 'مبارك — نجحت في الامتحان الشامل' : 'لم تنجح هذه المرة'}
          </h1>
          <p className="mt-3 text-lg font-black text-slate-900">النتيجة: {result.score}%</p>
          {result.passed && result.qualified && result.certificateSerial && (
            <p className="mt-3 text-sm font-bold leading-relaxed text-emerald-900">
              صدرت لك شهادة معادلة من الأكاديمية — الرقم التسلسلي: <span dir="ltr">{result.certificateSerial}</span>
            </p>
          )}
          {result.passed && !result.qualified && (
            <p className="mt-3 text-sm font-bold leading-relaxed text-amber-800">
              نجحت بالامتحان، لكن إصدار الشهادة توقف: {result.qualificationError || 'راجع الإدارة'} — لن تضيع نتيجتك،
              وستكمل الإدارة التأهيل.
            </p>
          )}
          {!result.passed && (
            <p className="mt-3 text-sm font-bold leading-relaxed text-slate-700">
              لم يُسجَّل أي رصيد — إعادة الدعوة قرار الإدارة فقط.
            </p>
          )}
        </div>
      </div>
    )
  }

  if (!exam) return null

  const answeredCount = Object.values(answers).filter((v) => v !== null && v !== undefined).length

  return (
    <div dir="rtl" className="mx-auto max-w-3xl px-4 py-8">
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div>
          <h1 className="text-base font-black text-slate-900">{exam.examTitle}</h1>
          <p className="text-xs font-bold text-slate-500">{exam.programTitle}</p>
        </div>
        <div className="text-left">
          <div className={`text-xl font-black tabular-nums ${remaining < 300 ? 'text-red-700' : 'text-teal-700'}`} dir="ltr">
            {remaining > 0 && remaining - earliest > 1 ? `${formatTime(earliest)}–${formatTime(remaining)}` : formatTime(remaining)}
          </div>
          {remaining > 0 && remaining - earliest > 1 && <p className="text-[11px] text-amber-800">الوقت تقريبي بسبب تأخّر الاتصال. لا تؤخّر التسليم.</p>}
          <div className="text-[11px] font-bold text-slate-500">
            أجبت عن {answeredCount} من {exam.questions.length} — النجاح {exam.passScore}%
          </div>
        </div>
      </div>

      <p className="mt-3 text-xs leading-relaxed text-slate-500">
        محاولة واحدة فقط — لا تغلق الصفحة ولا تعيد تحميلها. عند انتهاء الوقت يُرسَل الامتحان تلقائياً بما أجبت عنه.
      </p>

      <div className="mt-4 space-y-4">
        {exam.questions.map((q, idx) => (
          <div key={q.questionId} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-sm font-black leading-relaxed text-slate-900">
              {idx + 1}. {q.text}
            </p>
            <div className="mt-3 space-y-2">
              {q.displayOptions.map((opt, oi) => (
                <label
                  key={oi}
                  className={`flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2 text-sm font-bold ${
                    answers[q.questionId] === oi ? 'border-teal-600 bg-teal-50 text-teal-900' : 'border-slate-200 text-slate-800'
                  }`}
                >
                  <input
                    type="radio"
                    name={q.questionId}
                    checked={answers[q.questionId] === oi}
                    disabled={remaining === 0 || submitting}
                    onChange={() => {
                      if (displayExamSeconds(exam.monotonicDeadline, performance.now()) === 0 || submittedRef.current) return
                      const next = { ...latestAnswers.current, [q.questionId]: oi }
                      latestAnswers.current = next
                      setAnswers(next)
                      if (backup.current) {
                        try { sessionStorage.setItem(backup.current, JSON.stringify(next)) }
                        catch { setError('تعذّر حفظ نسخة في هذا التبويب. لا تغلق الامتحان قبل التسليم.') }
                      }
                    }}
                    className="mt-1 accent-teal-700"
                  />
                  <span>{opt}</span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>

      {error && <p className="mt-4 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm font-bold text-red-800">{error}</p>}

      <button
        onClick={() => {
          if (!campus || window.confirm('تأكيد تسليم إجابات الشامل للتصحيح؟')) submit(latestAnswers.current)
        }}
        disabled={submitting}
        className="mt-6 w-full rounded-xl bg-teal-700 px-4 py-3 text-sm font-black text-white disabled:opacity-50"
      >
        {submitting ? 'جاري التسليم…' : 'تسليم الامتحان'}
      </button>
    </div>
  )
}
