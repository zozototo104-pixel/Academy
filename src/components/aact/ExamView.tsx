'use client'

import { differentAnswers, readScopedAnswers, type ScopedAnswers, localDraftKey, sameDraftScope, type ExamDraftScope } from '@/lib/exam-draft-scope'
import { isOwnedStartedUnit, startUnitAttemptOnce } from '@/lib/unit-exam-start-client'
import { useAppStore, api, type ApiError } from '@/lib/store'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast, useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { useAdminActionDialog } from '@/components/aact/AdminActionDialog'
import { ReopenAppeal } from '@/components/aact/ReopenAppeal'
import StudyPulse from '@/components/campus/StudyPulse'
import {
  ArrowLeft, ArrowRight, Loader2, ClipboardCheck, Bot, Sparkles,
  CheckCircle2, XCircle, AlertTriangle, Trophy, FileQuestion, Timer,
  BookMarked, Hourglass, ShieldAlert, Camera, CameraOff, MessageSquareWarning,
  GraduationCap,
} from 'lucide-react'

type QType = 'MCQ' | 'TF' | 'SHORT' | 'ESSAY'

interface Question {
  id: string
  order: number
  type: QType
  text: string
  options: string[] | null
  points: number
}

interface ExamData {
  exam: {
    draftScope: ExamDraftScope | null
    id: string
    title: string
    passScore: number
    unitTitle?: string
    programId: string
    programTitle: string
    totalPoints?: number
    durationMin?: number
    startedAt?: string | null
    hasActiveAttempt?: boolean
    maxAttempts?: number
    attemptsUsed?: number
    questionsCount?: number
    booksCount?: number
    programCategory?: string
    books?: { id: string; title: string; author?: string | null }[]
  }
  serverNow?: string
  questions: Question[]
  previousAttempts: {
    id: string
    score: number | null
    passed: boolean | null
    durationUsedMin?: number | null
    submittedAt: string
    feedback?: any
  }[]
}

interface SubmitResult {
  attemptId: string
  score: number
  rawScore: number
  maxTotal: number
  passScore: number
  passed: boolean
  status?: string
  preliminary?: { gradedPoints: number; gradedMaxPoints: number; pendingCount: number; totalMaxPoints?: number } | null
  rawScoreBeforeCourseworkCap?: number
  maxExamScore?: number
  courseworkCapApplied?: boolean
  overall: { summary: string; strengths: string[]; improvements: string[] }
  certificateNo?: string | null
  results: {
    questionId: string
    type: string
    text: string
    isCorrect: boolean | null
    pendingReview?: boolean
    points: number
    maxPoints: number
    aiFeedback: string
    studentAnswer: string
    correctAnswerText?: string
    sourceBookTitle?: string | null
    sourceChapter?: string | null
    sourceLocator?: string | null
    cognitiveSkill?: string | null
    difficulty?: string | null
    correctRationale?: string | null
    wrongOptionRationale?: string | null
  }[]
}

const TYPE_AR: Record<string, string> = {
  MCQ: 'اختيار من متعدد',
  TF: 'صح أو خطأ',
  SHORT: 'إجابة قصيرة — يصححها الذكاء الاصطناعي',
  ESSAY: 'سؤال مقالي — يصححه الذكاء الاصطناعي',
}

const SKILL_AR: Record<string, string> = { UNDERSTAND: 'فهم', APPLY: 'تطبيق', ANALYZE: 'تحليل', EVALUATE: 'تقييم' }
const DIFFICULTY_AR: Record<string, string> = { EASY: 'سهل', MEDIUM: 'متوسط', ADVANCED: 'متقدم' }

function fmtTime(totalSec: number): string {
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

function examErrorMessage(error: ApiError) {
  if (error.code === 'SEM1_REQUIRED') return 'يجب اجتياز امتحان الفصل الدراسي الأول أولاً قبل فتح امتحان الفصل الثاني.'
  if (error.code === 'EXAM_NOT_READY_MARKED') return 'اضغط زر «جاهز للامتحان» من بوابة الطالب قبل بدء الاختبار.'
  if (error.code === 'PENDING_PAYMENT' || error.code === 'ENROLLMENT_NOT_ACTIVE') return 'تسجيلك غير مفعّل. افتح بوابة الدفعات لاستكمال السداد أو اعتماد الإعفاء.'
  if (error.code === 'PASSED_ALREADY' || error.code === 'ALREADY_PASSED') return 'لقد اجتزت هذا الاختبار سابقاً. سيتم توجيهك للنتائج.'
  if (error.code === 'SUBMITTED' || error.code === 'ATTEMPT_SUBMITTED') return 'محاولتك محفوظة وقيد التصحيح. سيتم توجيهك للنتائج.'
  if (error.code === 'ATTEMPT_EXPIRED' || error.code === 'UNIT_EXAM_EXPIRED') return 'انتهت المحاولة وحُسبت صفر'
  if (error.code === 'ATTEMPT_ALREADY_CLAIMED') return 'تم تسليم هذه المحاولة أو يجري تصحيحها بالفعل. سيتم توجيهك للنتائج.'
  if (error.code === 'NEEDS_REVIEW') return 'نتيجة محاولتك قيد المراجعة؛ ستُعتمد بعد تأكيد المشرف.'
  if (error.code === 'MAX_ATTEMPTS_REACHED') return 'استنفدت عدد محاولات هذا الاختبار'
  if (error.code === 'EXAM_HAS_NO_QUESTIONS') return 'هذا الاختبار غير جاهز للنشر لأنه لا يحتوي أسئلة منشورة صالحة بعد.'
  return error.message
}

export function ExamView() {
  const { activeExamId, activeExamKind, user, navigate, openProgram } = useAppStore()
  const { toast } = useToast()
  const { confirmAction, dialog: actionDialog } = useAdminActionDialog()
  const [data, setData] = useState<ExamData | null>(null)
  const [loading, setLoading] = useState(true)
  const [current, setCurrent] = useState(0)
  const [mcqAnswers, setMcqAnswers] = useState<Record<string, number>>({})
  const [essayAnswers, setEssayAnswers] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<SubmitResult | null>(null)
  const [startedAt, setStartedAt] = useState<number>(0)
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
  const [draftStatus, setDraftStatus] = useState<'idle' | 'loading' | 'saving' | 'saved' | 'error'>('idle')
  const [draftUpdatedAt, setDraftUpdatedAt] = useState<string | null>(null)
  const [difference, setDifference] = useState<{ cloud: ScopedAnswers; local?: ScopedAnswers } | null>(null)
  const [retrySave, setRetrySave] = useState(0)
  const [loadRetry, setLoadRetry] = useState(0)
  const [transientLoadError, setTransientLoadError] = useState(false)
  const [loadErrorMessage, setLoadErrorMessage] = useState<string | null>(null)
  const draftLoadedRef = useRef(false)
  const draftGeneration = useRef(0)
  const lastLocalWrite = useRef('')
  const lastDraftPayloadRef = useRef('')
  const submittedRef = useRef(false)
  const serverOffsetMsRef = useRef(0)
  const countdownRef = useRef<{ startedAtMs: number; durationMin: number; monotonicDeadline: number } | null>(null)

  // ===== 12.2: المراقبة الإلكترونية الاختيارية (AI Proctoring) =====
  const [proctorConsent, setProctorConsent] = useState(false)
  const [proctorEnabled, setProctorEnabled] = useState(false)
  const [proctorActive, setProctorActive] = useState(false)
  const [proctorPipCollapsed, setProctorPipCollapsed] = useState(false)
  const [examStarted, setExamStarted] = useState(false)
  const unitStartLock = useRef(false)
  const [unitStartBusy, setUnitStartBusy] = useState(false)
  const finalStartLock = useRef(false)
  const [finalStartBusy, setFinalStartBusy] = useState(false)
  const [violationCount, setViolationCount] = useState(0)
  const violationsRef = useRef<{ t: number; type: string }[]>([])
  const proctorVideoRef = useRef<HTMLVideoElement>(null)
  const proctorStreamRef = useRef<MediaStream | null>(null)
  const snapshotRef = useRef<string | null>(null)

  // ===== 12.2: الاعتراض على النتيجة =====
  const [appealOpen, setAppealOpen] = useState(false)
  const [appealReason, setAppealReason] = useState('')
  const [appealSent, setAppealSent] = useState(false)
  const [appealBusy, setAppealBusy] = useState(false)
  // التماس مراجعة امتحان الوحدة: متاح لكل طالب مؤهل للمراجعة اليدوية
  const [unitAppeal, setUnitAppeal] = useState<{ canAppeal: boolean; status: string; response: string | null } | null>(null)
  // نافذة الوحدة المنتهية: سياق الالتماس المرفق من مسار التفاصيل —
  // يُعرض زر الالتماس على شاشة الامتحان المغلق نفسها.
  const [windowEnded, setWindowEnded] = useState<{ programId: string; semester: number; unitId: string } | null>(null)

  const syncCountdown = useCallback(() => {
    const countdown = countdownRef.current
    if (!countdown) return
    const remainingMs = countdown.monotonicDeadline - performance.now()
    setSecondsLeft(Math.max(0, Math.ceil(remainingMs / 1000)))
  }, [])

  const configureCountdown = useCallback((startedAtValue: string | number | Date | null | undefined, durationMin?: number | null, serverNow?: string | null) => {
    if (!startedAtValue || !durationMin) {
      countdownRef.current = null
      setSecondsLeft(null)
      return
    }
    const parsedStartedAt = new Date(startedAtValue).getTime()
    if (!Number.isFinite(parsedStartedAt)) return
    const parsedServerNow = serverNow ? new Date(serverNow).getTime() : NaN
    const anchorNowMs = Number.isFinite(parsedServerNow) ? parsedServerNow : Date.now()
    if (Number.isFinite(parsedServerNow)) serverOffsetMsRef.current = parsedServerNow - Date.now()
    const deadlineMs = parsedStartedAt + durationMin * 60_000
    countdownRef.current = {
      startedAtMs: parsedStartedAt,
      durationMin,
      monotonicDeadline: performance.now() + (deadlineMs - anchorNowMs),
    }
    setStartedAt(parsedStartedAt)
    syncCountdown()
  }, [syncCountdown])

  const restoreDraft = useCallback((d: ExamData, draft: ScopedAnswers | null, source: 'cloud' | 'local') => {
    const scope = d.exam.draftScope
    if (!scope || !sameDraftScope(scope, draft) || !draft?.answers?.length) return false
    const nextMcq: Record<string, number> = {}
    const nextEssay: Record<string, string> = {}
    const questionIds = new Set(d.questions.map((qq) => qq.id))
    for (const ans of draft.answers) {
      if (!questionIds.has(ans.questionId)) continue
      const qq = d.questions.find((x) => x.id === ans.questionId)
      if (!qq) continue
      if ((qq.type === 'MCQ' || qq.type === 'TF') && typeof ans.selectedOption === 'number') nextMcq[qq.id] = ans.selectedOption
      if ((qq.type === 'SHORT' || qq.type === 'ESSAY') && typeof ans.answerText === 'string') nextEssay[qq.id] = ans.answerText
    }
    setMcqAnswers(nextMcq)
    setEssayAnswers(nextEssay)
    const restoredCurrent = Math.max(0, Math.min(Number(draft.current || 0), d.questions.length - 1))
    setCurrent(restoredCurrent)
    const restoredPayload = JSON.stringify({
      ...scope,
      current: restoredCurrent,
      answers: d.questions.map((qq) => ({
        questionId: qq.id,
        selectedOption: qq.type === 'MCQ' || qq.type === 'TF' ? nextMcq[qq.id] : undefined,
        answerText: qq.type === 'SHORT' || qq.type === 'ESSAY' ? (nextEssay[qq.id] || '') : undefined,
      })),
    })
    lastDraftPayloadRef.current = source === 'cloud' ? restoredPayload : ''
    setDraftUpdatedAt(source === 'cloud' ? (draft.updatedAt || null) : null)
    setDraftStatus(source === 'cloud' ? 'saved' : 'error')
    if (source === 'cloud') toast({ title: 'تم استعادة مسودة الاختبار', description: 'أُعيدت إجاباتك المحفوظة سحابياً' })
    return true
  }, [toast])

  const loadAttemptDraft = useCallback(async (d: ExamData, isCurrent: () => boolean) => {
    const scope = d.exam.draftScope
    if (!scope) {
      if (isCurrent()) { setDraftStatus('idle'); draftLoadedRef.current = true }
      return
    }
    const localKey = localDraftKey(scope)
    // Only the immutable, owned attempt key may supply a draft.
    function localBackup() {
      try { return readScopedAnswers(scope!, JSON.parse(window.localStorage.getItem(localKey) || 'null')) }
      catch { return null }
    }
    try {
      const draftRes = await api<any>(`/api/exam-draft?examId=${encodeURIComponent(scope.examId)}&examType=${scope.examType}&attemptId=${encodeURIComponent(scope.attemptId)}`)
      if (!isCurrent()) return
      const cloud = readScopedAnswers(scope, draftRes?.draft)
      const local = localBackup()
      if (cloud && restoreDraft(d, cloud, 'cloud')) {
        if (local && local.pending !== false && differentAnswers(local.answers, cloud.answers)) setDifference({ cloud, local })
      } else if (!restoreDraft(d, local, 'local')) setDraftStatus('idle')
    } catch (error) {
      if (!isCurrent()) return
      if (!(error as ApiError)?.status) restoreDraft(d, localBackup(), 'local')
      setDraftStatus('error')
    } finally {
      if (isCurrent()) draftLoadedRef.current = true
    }
  }, [restoreDraft])

  useEffect(() => {
    if (!activeExamId) return
    let current = true
    setLoading(true)
    setData(null)
    setResult(null)
    setCurrent(0)
    setMcqAnswers({})
    setEssayAnswers({})
    setStartedAt(0)
    setSecondsLeft(null)
    setDraftStatus('loading')
    setDraftUpdatedAt(null)
    setDifference(null)
    setRetrySave(0)
    lastLocalWrite.current = ''
    draftGeneration.current++
    draftLoadedRef.current = false
    lastDraftPayloadRef.current = ''
    submittedRef.current = false
    serverOffsetMsRef.current = 0
    countdownRef.current = null
    // تصفير حالة المراقبة والاعتراض لكل امتحان جديد
    setProctorConsent(false)
    setProctorEnabled(false)
    setProctorActive(false)
    setExamStarted(false)
    setViolationCount(0)
    violationsRef.current = []
    snapshotRef.current = null
    setAppealOpen(false)
    setAppealSent(false)
    setAppealReason('')
    setUnitAppeal(null)
    setWindowEnded(null)
    setTransientLoadError(false)
    setLoadErrorMessage(null)
    const url =
      activeExamKind === 'final'
        ? `/api/program-exam/detail?examId=${activeExamId}`
        : `/api/exam/detail?examId=${activeExamId}`
    api<ExamData>(url)
      .then(async (d) => {
        if (!current) return
        if (activeExamKind !== 'final' && d.exam.draftScope && !isOwnedStartedUnit(d, { examId: activeExamId, ownerId: user?.id || '', programId: d.exam.programId })) throw new Error('لم تصل محاولة تخص هذا الطالب والامتحان.')
        setData(d)
        if (activeExamKind !== 'final' && d.exam.draftScope && d.exam.startedAt && d.exam.durationMin) {
          configureCountdown(d.exam.startedAt, d.exam.durationMin, d.serverNow)
          setExamStarted(true)
        }
        await loadAttemptDraft(d, () => current)
      })
      .catch((e: ApiError) => {
        if (!current) return
        const recovered = e.code === 'NEEDS_REVIEW' ? e.data?.preliminary : null
        if (recovered) {
          // إعادة فتح امتحان بانتظار المراجعة: الدرجة الأولية المحفوظة تظهر
          // في شاشة نتيجة ثابتة موسومة بوضوح أنها أولية — لا في تنبيه عابر.
          setResult({
            attemptId: '',
            score: 0,
            rawScore: recovered.gradedPoints,
            maxTotal: recovered.gradedMaxPoints,
            passScore: 0,
            passed: false,
            status: 'NEEDS_REVIEW',
            preliminary: recovered,
            overall: {
              summary: 'هذه درجتك الأولية المحفوظة من تصحيح محاولتك: ما صُحّح يظهر بنقاطه، والأسئلة الباقية بانتظار تأكيد المشرف. هذه ليست نتيجة نجاح أو رسوب نهائية — تُعتمد نتيجتك بعد المراجعة، وسيصلك إشعار عند اعتمادها.',
              strengths: [],
              improvements: [],
            },
            results: [],
          })
          return
        }
        const message = examErrorMessage(e)
        setLoadErrorMessage(message)
        setTransientLoadError(!e?.status || e.status >= 500)
        toast({ title: 'تنبيه الاختبار', description: message, variant: 'destructive' })
        if (e.code === 'UNIT_WINDOW_ENDED' && e.data?.data?.unitId) {
          setWindowEnded({ programId: String(e.data.data.programId || ''), semester: Number(e.data.data.semester), unitId: String(e.data.data.unitId) })
        }
        if (e.status === 402 || e.code === 'PENDING_PAYMENT' || e.code === 'ENROLLMENT_NOT_ACTIVE') navigate('dashboard', { programId: String(e.data?.programId || ''), tab: 'payments' })
        else if ((e.status === 403 || e.status === 409) && ['ALREADY_PASSED', 'PASSED_ALREADY', 'SUBMITTED', 'ATTEMPT_SUBMITTED', 'ATTEMPT_EXPIRED', 'UNIT_EXAM_EXPIRED', 'ATTEMPT_ALREADY_CLAIMED', 'MAX_ATTEMPTS_REACHED', 'EXAM_HAS_NO_QUESTIONS'].includes(String(e.code || ''))) {
          submittedRef.current = true
          setSecondsLeft(null)
          navigate('dashboard', { programId: String(e.data?.programId || ''), tab: 'results' })
        }
      })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [activeExamId, activeExamKind, user?.id, loadRetry, configureCountdown, navigate, toast, loadAttemptDraft])

  const answeredCount = useMemo(() => {
    if (!data) return 0
    return data.questions.filter((q) =>
      q.type === 'MCQ' || q.type === 'TF'
        ? mcqAnswers[q.id] !== undefined
        : (essayAnswers[q.id] || '').trim().length > 0
    ).length
  }, [data, mcqAnswers, essayAnswers])

  const draftAnswers = useMemo(() => {
    if (!data) return []
    return data.questions.map((q) => ({
      questionId: q.id,
      selectedOption: q.type === 'MCQ' || q.type === 'TF' ? mcqAnswers[q.id] : undefined,
      answerText: q.type === 'SHORT' || q.type === 'ESSAY' ? (essayAnswers[q.id] || '') : undefined,
    }))
  }, [data, mcqAnswers, essayAnswers])

  useEffect(() => {
    if (!data || result || submitting || submittedRef.current || !draftLoadedRef.current) return
    if (!examStarted) return
    if (difference || (!answeredCount && !lastDraftPayloadRef.current && !retrySave)) return

    const examType = activeExamKind === 'final' ? 'PROGRAM' : 'UNIT'
    const scope = data.exam.draftScope
    if (!scope || scope.examId !== activeExamId || scope.examType !== examType) return
    const draftPayload = { ...scope, current, answers: draftAnswers }
    const payload = JSON.stringify(draftPayload)
    if (payload === lastDraftPayloadRef.current) {
      if (draftUpdatedAt && lastLocalWrite.current) {
        try {
          const key = localDraftKey(scope)
          if (window.localStorage.getItem(key) === lastLocalWrite.current) {
            window.localStorage.setItem(key, JSON.stringify({ ...draftPayload, pending: false, updatedAt: draftUpdatedAt }))
          }
        } catch { /* Optional local storage */ }
        lastLocalWrite.current = ''
        setDraftStatus('saved')
      }
      return
    }
    const backup = JSON.stringify({ ...draftPayload, pending: true })

    try {
      window.localStorage.setItem(localDraftKey(scope), backup)
      lastLocalWrite.current = backup
    } catch (error) {
      console.warn('Failed to save local exam draft backup.', error)
    }

    setDraftStatus('saving')
    const generation = draftGeneration.current
    const t = window.setTimeout(async () => {
      try {
        const saved = await api<any>('/api/exam-draft', { method: 'POST', body: JSON.stringify({ ...draftPayload, expectedUpdatedAt: draftUpdatedAt }) })
        if (generation !== draftGeneration.current || submittedRef.current) return
        try {
          const key = localDraftKey(scope)
          if (window.localStorage.getItem(key) === backup) {
            window.localStorage.setItem(key, JSON.stringify({ ...draftPayload, pending: false, updatedAt: saved.updatedAt }))
          }
        } catch { /* The server has already confirmed this revision. */ }
        lastDraftPayloadRef.current = payload
        setDraftUpdatedAt(saved?.updatedAt || new Date().toISOString())
        setDraftStatus('saved')
      } catch (error) {
        if (generation !== draftGeneration.current || submittedRef.current) return
        const failure = error as ApiError
        const cloud = failure.code === 'DRAFT_CONFLICT' ? readScopedAnswers(scope, failure.data?.draft) : null
        if (cloud?.updatedAt) setDifference({ cloud })
        setDraftStatus('error')
      }
    }, 1800)

    return () => window.clearTimeout(t)
  }, [data, result, submitting, activeExamId, activeExamKind, examStarted, answeredCount, draftAnswers, current, startedAt, draftUpdatedAt, difference, retrySave])

  function chooseDraft(device: boolean) {
    const scope = data?.exam.draftScope
    if (!data || !scope || !difference || submitting || submittedRef.current ||
        !sameDraftScope(scope, difference.cloud)) return
    const { cloud, local } = difference
    if (device) {
      if (local && !restoreDraft(data, local, 'local')) return
      lastDraftPayloadRef.current = ''
      setDraftUpdatedAt(cloud.updatedAt ?? null)
      setRetrySave(n => n + 1)
    } else {
      restoreDraft(data, cloud, 'cloud')
      try {
        const key = localDraftKey(scope)
        const existing = readScopedAnswers(scope, JSON.parse(window.localStorage.getItem(key) || 'null'))
        if (existing && !differentAnswers(existing.answers, local?.answers ?? draftAnswers)) {
          window.localStorage.setItem(key, JSON.stringify({ ...cloud, pending: false }))
        }
      } catch { /* Device storage is optional. */ }
    }
    setDifference(null)
  }

  const submit = useCallback(
    async (auto: boolean = false) => {
      if (!data || !examStarted || !data.exam.draftScope || !draftLoadedRef.current || submittedRef.current) return
      const unanswered = data.questions.length - answeredCount
      if (unanswered > 0 && !auto) {
        const ok = await confirmAction({ title: 'تسليم الامتحان بأسئلة غير مجابة', description: `لديك ${unanswered} سؤال بدون إجابة. هل تريد التسليم على أي حال؟`, confirmLabel: 'تسليم الإجابات', tone: 'warning' })
        // The exam timer may auto-submit while this nonblocking dialog is open.
        if (!ok || submittedRef.current) return
      }
      submittedRef.current = true
      setSubmitting(true)
      try {
        // لقطة كاميرا أخيرة عند التسليم إن كانت المراقبة مفعلة
        let snap = snapshotRef.current
        if (proctorEnabled && proctorVideoRef.current && proctorVideoRef.current.videoWidth) {
          try {
            const cv = document.createElement('canvas')
            cv.width = 320
            cv.height = 240
            const cx = cv.getContext('2d')
            if (cx) {
              cx.drawImage(proctorVideoRef.current, 0, 0, 320, 240)
              snap = cv.toDataURL('image/jpeg', 0.55)
            }
          } catch (error) {
            console.warn('Failed to capture proctoring snapshot before exam submit.', error)
          }
        }
        const answers = data.questions.map((q) => ({
          questionId: q.id,
          selectedOption: q.type === 'MCQ' || q.type === 'TF' ? mcqAnswers[q.id] : undefined,
          answerText: q.type === 'SHORT' || q.type === 'ESSAY' ? (essayAnswers[q.id] || '') : undefined,
        }))
        const durationUsedMin = Math.max(1, Math.round(((Date.now() + serverOffsetMsRef.current) - startedAt) / 60000))
        const isFinal = activeExamKind === 'final'
        const d = await api<any>(
          isFinal ? '/api/program-exam/submit' : '/api/exam/submit',
          {
            method: 'POST',
            body: JSON.stringify(
              isFinal
                ? {
                    examId: data.exam.id,
                    attemptId: data.exam.draftScope?.attemptId,
                    answers,
                    durationUsedMin,
                    proctoring: { enabled: proctorEnabled, log: violationsRef.current, snapshot: snap },
                  }
                : { examId: data.exam.id, attemptId: data.exam.draftScope?.attemptId, answers }
            ),
          }
        )
        setSecondsLeft(null)
        // Submission already removes its exact server draft. A delayed DELETE
        // by exam alone could otherwise erase a subsequent attempt.
        const scope = data.exam.draftScope
        try { if (scope) window.localStorage.removeItem(localDraftKey(scope)) } catch (error) { console.warn('Failed to clear local exam draft backup.', error) }
        setDraftStatus('idle')
        setDraftUpdatedAt(null)
        if (d?.status === 'NEEDS_REVIEW') {
          if (Array.isArray(d.results) && d.preliminary) {
            // درجة أولية: نعرض ما صُحّح بنقاطه والأسئلة العالقة موسومة
            // بانتظار التأكيد — بدل رمي النتائج وترك الطالب بلا أي علامة.
            setResult({
              attemptId: d.attemptId,
              score: 0,
              rawScore: d.preliminary.gradedPoints,
              maxTotal: d.preliminary.gradedMaxPoints,
              passScore: data.exam.passScore ?? 0,
              passed: false,
              status: 'NEEDS_REVIEW',
              preliminary: d.preliminary,
              overall: {
                summary: 'بعض أسئلة هذه المحاولة لم يكتمل تصحيحها الآلي، فحُوّلت لتأكيد المشرف البشري. ما تراه الآن درجة أولية من الأسئلة المصححة فقط — نتيجتك النهائية تُعتمد بعد المراجعة، وسيصلك إشعار عند اعتمادها.',
                strengths: [],
                improvements: [],
              },
              results: d.results,
            })
            toast({ title: 'درجتك أولية', description: 'بعض الأسئلة بانتظار تأكيد المشرف — تُعتمد نتيجتك النهائية بعد المراجعة.' })
            window.scrollTo({ top: 0, behavior: 'smooth' })
            return
          }
          setResult(null)
          toast({ title: 'إجاباتك محفوظة للمراجعة', description: d.message || 'تم حفظ إجاباتك، وسيتم اعتماد النتيجة بعد مراجعة الإدارة.' })
          navigate('dashboard', { programId: data.exam.programId, tab: 'results' })
          return
        }
        setResult(d as SubmitResult)
        toast({ title: 'تم التصحيح!', description: `نتيجتك: ${d.score}%` })
        window.scrollTo({ top: 0, behavior: 'smooth' })
      } catch (e: any) {
        const err = e as ApiError
        if ((err.status === 409 || err.status === 403) && ['ATTEMPT_CHANGED', 'ATTEMPT_EXPIRED', 'UNIT_EXAM_EXPIRED', 'ATTEMPT_ALREADY_CLAIMED', 'SUBMITTED', 'ATTEMPT_SUBMITTED', 'PASSED_ALREADY', 'ALREADY_PASSED', 'MAX_ATTEMPTS_REACHED', 'EXAM_HAS_NO_QUESTIONS'].includes(String(err.code || ''))) {
          submittedRef.current = true
          setSecondsLeft(null)
          setSubmitting(false)
          toast({ title: 'تنبيه الاختبار', description: examErrorMessage(err), variant: 'destructive' })
          navigate('dashboard', { programId: data.exam.programId, tab: 'results' })
          return
        }
        submittedRef.current = false
        toast({ title: 'خطأ', description: examErrorMessage(err), variant: 'destructive' })
      } finally {
        setSubmitting(false)
      }
    },
    [data, examStarted, answeredCount, mcqAnswers, essayAnswers, startedAt, activeExamKind, proctorEnabled, navigate, confirmAction, toast]
  )

  // المؤقت التنازلي للاختبارات الشاملة — تسليم تلقائي عند انتهاء الوقت
  useEffect(() => {
    if (!examStarted || secondsLeft === null || result || submitting) return
    if (secondsLeft <= 0) {
      // Restore the exact attempt draft before auto-submitting at the official deadline.
      if (draftStatus === 'loading' || !draftLoadedRef.current) return
      toast({ title: 'انتهى الوقت', description: 'جارٍ تسليم إجاباتك للتصحيح' })
      submit(true)
      return
    }
    const tick = () => syncCountdown()
    const t = window.setInterval(tick, 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(t)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [examStarted, secondsLeft, result, submitting, submit, syncCountdown, toast, draftStatus])

  const startUnitExam = async () => {
    if (!data || activeExamKind === 'final' || examStarted || unitStartLock.current || !user?.id || data.exam.id !== activeExamId) return
    const examId = data.exam.id
    const ownerId = user.id
    const generation = draftGeneration.current
    const identity = { examId, ownerId, programId: data.exam.programId }
    const isCurrent = () => {
      const store = useAppStore.getState()
      return draftGeneration.current === generation && store.view === 'exam' && store.user?.id === ownerId && store.activeExamId === examId && store.activeExamKind !== 'final'
    }
    const acceptStarted = async (fresh: ExamData) => {
      if (!isCurrent()) return false
      if (!isOwnedStartedUnit(fresh, identity)) return false
      draftLoadedRef.current = false
      setData(fresh)
      configureCountdown(fresh.exam.startedAt, fresh.exam.durationMin, fresh.serverNow)
      setDraftStatus('loading')
      await loadAttemptDraft(fresh, isCurrent)
      if (!isCurrent()) return false
      syncCountdown()
      setExamStarted(true)
      return true
    }
    if (!isCurrent()) return
    unitStartLock.current = true
    setUnitStartBusy(true)
    try {
      const fresh = await startUnitAttemptOnce<ExamData>({
        identity, isCurrent,
        post: async () => {
          const response = await fetch('/api/exam/detail', { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ examId, expectedProgramId: identity.programId }) })
          const body = await response.json()
          if (!response.ok) {
            if (response.status === 401) useAppStore.setState({ user: null })
            throw Object.assign(new Error(body.error || `HTTP ${response.status}`), { status: response.status, code: body.code, data: body })
          }
          return body
        },
        read: () => api<ExamData>(`/api/exam/detail?examId=${encodeURIComponent(examId)}`),
      })
      if (fresh) await acceptStarted(fresh)
    } catch (error) {
      if (!isCurrent()) return
      const err = error as ApiError
      if (err.code === 'UNIT_WINDOW_ENDED' && err.data?.data?.unitId) {
        setWindowEnded({ programId: String(err.data.data.programId || ''), semester: Number(err.data.data.semester), unitId: String(err.data.data.unitId) })
        setData(null)
      } else if (err.code === 'ENROLLMENT_NOT_ACTIVE' || err.code === 'WAITING_HUMAN_COHORT' || err.code === 'ENROLLMENT_ARCHIVED') {
        setData(null)
      } else if (['PASSED_ALREADY', 'MAX_ATTEMPTS_REACHED', 'SUBMITTED', 'NEEDS_REVIEW'].includes(String(err.code || ''))) {
        navigate('dashboard', { programId: data.exam.programId, tab: 'results' })
      }
      if (isCurrent()) toast({ title: 'تنبيه الاختبار', description: examErrorMessage(err), variant: 'destructive' })
    } finally {
      unitStartLock.current = false
      setUnitStartBusy(false)
    }
  }

  // ===== 12.2: بدء الامتحان (بعد شاشة الموافقة على المراقبة) =====
  const startExam = async () => {
    if (!data || examStarted || finalStartLock.current) return
    finalStartLock.current = true
    setFinalStartBusy(true)
    const generation = draftGeneration.current
    const enable = activeExamKind === 'final' && proctorConsent
    let stream: MediaStream | null = null
    if (enable) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
      } catch {
        finalStartLock.current = false
        setFinalStartBusy(false)
        toast({ title: 'تعذر تشغيل الكاميرا', description: 'ألغِ خيار المراقبة أو اسمح للكاميرا ثم ابدأ الامتحان.', variant: 'destructive' })
        return
      }
    }

    try {
      const started = await api<any>('/api/program-exam/start', {
        method: 'POST',
        body: JSON.stringify({ examId: data.exam.id, proctoringRequested: enable }),
      })
      // Only the server can start/resume the attempt; its detail endpoint
      // releases questions after that succeeds. Keep the consent screen up
      // until they arrive, otherwise an empty list crashes the exam view.
      // If this request fails, retrying start resumes the SAME active attempt.
      const fresh = await api<ExamData>(`/api/program-exam/detail?examId=${data.exam.id}`)
      const scope = fresh.exam.draftScope
      if (!scope || scope.attemptId !== started.attempt?.id ||
          (data.exam.draftScope && !sameDraftScope(scope, data.exam.draftScope))) {
        throw new Error('تغيّرت المحاولة. أعد فتح الامتحان لاستكمال المحاولة الحالية.')
      }
      if (!Array.isArray(fresh.questions) || !fresh.questions.length) {
        throw new Error('تعذر تحميل أسئلة المحاولة النشطة. أعد المحاولة لاستكمال نفس الامتحان.')
      }
      if (draftGeneration.current !== generation) {
        stream?.getTracks().forEach((track) => track.stop())
        return
      }
      draftLoadedRef.current = false
      setDraftStatus('loading')
      setData(fresh)
      configureCountdown(started?.attempt?.startedAt, started?.durationMin || data.exam.durationMin, started?.serverNow)
      await loadAttemptDraft(fresh, () => draftGeneration.current === generation)
      if (draftGeneration.current !== generation) {
        stream?.getTracks().forEach((track) => track.stop())
        return
      }
      syncCountdown()
      setProctorEnabled(enable)
      setExamStarted(true)
      if (stream) {
        const activeStream = stream
        proctorStreamRef.current = activeStream
        setProctorActive(true)
        setTimeout(() => {
          if (proctorVideoRef.current) {
            proctorVideoRef.current.srcObject = activeStream
            proctorVideoRef.current.play().catch((error) => { console.warn('Failed to start proctoring video playback.', error) })
            // لقطة أولى لتوثيق هوية الممتحن
            try {
              const cv = document.createElement('canvas')
              cv.width = 320
              cv.height = 240
              const cx = cv.getContext('2d')
              if (cx && proctorVideoRef.current?.videoWidth) {
                cx.drawImage(proctorVideoRef.current, 0, 0, 320, 240)
                snapshotRef.current = cv.toDataURL('image/jpeg', 0.55)
              }
            } catch (error) {
              console.warn('Failed to capture initial proctoring snapshot.', error)
            }
          }
        }, 300)
      }
    } catch (e: any) {
      stream?.getTracks().forEach((track) => track.stop())
      const err = e as ApiError
      toast({ title: 'تنبيه الاختبار', description: examErrorMessage(err), variant: 'destructive' })
      if ((err.status === 403 || err.status === 409) && ['ALREADY_PASSED', 'PASSED_ALREADY', 'SUBMITTED', 'ATTEMPT_SUBMITTED', 'ATTEMPT_EXPIRED', 'MAX_ATTEMPTS_REACHED'].includes(String(err.code || ''))) {
        navigate('dashboard', { programId: data.exam.programId, tab: 'results' })
      }
    } finally {
      finalStartLock.current = false
      setFinalStartBusy(false)
    }
  }

  // تتبّع مخالفات المراقبة: الخروج من الشاشة وتبديل النوافذ
  useEffect(() => {
    if (!examStarted || !proctorEnabled || result) return
    const logViolation = (type: string) => {
      if (violationsRef.current.length < 200) {
        violationsRef.current.push({ t: Date.now(), type })
        setViolationCount(violationsRef.current.length)
      }
    }
    const onVis = () => { if (document.hidden) logViolation('TAB_SWITCH') }
    const onBlur = () => logViolation('WINDOW_BLUR')
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('blur', onBlur)
    }
  }, [examStarted, proctorEnabled, result])

  // إيقاف الكاميرا عند الانتهاء أو الخروج
  useEffect(() => {
    if (result || !examStarted) {
      proctorStreamRef.current?.getTracks().forEach((t) => t.stop())
      proctorStreamRef.current = null
    }
  }, [result, examStarted])

  // حالة التماس امتحان الوحدة (يظهر الزر عند أهلية المحاولة للمراجعة)
  useEffect(() => {
    if (!result?.attemptId || activeExamKind === 'final') return
    let cancelled = false
    api<any>(`/api/unit-exam/appeal?attemptId=${encodeURIComponent(result.attemptId)}`)
      .then((d) => {
        if (cancelled) return
        setUnitAppeal({ canAppeal: Boolean(d?.canAppeal), status: String(d?.appeal?.appealStatus || 'NONE'), response: d?.appeal?.appealResponse || null })
        if (d?.appeal?.appealStatus === 'PENDING') setAppealSent(true)
      })
      .catch(() => { if (!cancelled) setUnitAppeal(null) })
    return () => { cancelled = true }
  }, [result?.attemptId, activeExamKind])

  // ===== تقديم الاعتراض على النتيجة =====
  const submitAppeal = async () => {
    if (!result || appealReason.trim().length < 10) {
      toast({ title: 'تنبيه', description: 'اكتب سبب اعتراضك بوضوح (10 أحرف على الأقل)', variant: 'destructive' })
      return
    }
    setAppealBusy(true)
    try {
      const isFinal = activeExamKind === 'final'
      await api(isFinal ? '/api/program-exam/appeal' : '/api/unit-exam/appeal', {
        method: 'POST',
        body: JSON.stringify({ attemptId: result.attemptId, reason: appealReason }),
      })
      setAppealSent(true)
      setAppealOpen(false)
      toast({ title: isFinal ? 'تم تقديم الاعتراض' : 'تم تقديم الالتماس', description: isFinal ? 'نقلك المشرف البشري/الإدارة — ستصل النتيجة النهائية عبر الإشعارات' : 'تم تسجيل التماسك للمراجعة لدى الإدارة أو المشرف المختص — بيصلك القرار عبر الإشعارات' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setAppealBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="flex h-72 items-center justify-center">
        <Loader2 className="h-9 w-9 animate-spin text-[#c9a227]" />
      </div>
    )
  }
  if (!data) {
    if (windowEnded) {
      return (
        <div className="mx-auto max-w-2xl px-4 py-10" dir="rtl">
          <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-5 text-right">
            <p className="text-sm font-black text-amber-900">انتهت نافذة هذا الامتحان</p>
            <p className="mt-1 text-xs font-bold leading-6 text-amber-800">
              لا تُقبل محاولة جديدة بعد انتهاء نافذة الوحدة — لكن يمكنك تقديم التماس إعادة فتح من هنا، ما دام الفصل قائمًا. إذا وافقت الإدارة، يُفتح لك الامتحان من جديد.
            </p>
            <ReopenAppeal context="exam" programId={windowEnded.programId} semester={windowEnded.semester} unitId={windowEnded.unitId} />
          </div>
          <div className="mt-4 text-center">
            <button className="font-bold text-[#a8841a] underline" onClick={() => navigate('dashboard')}>
              العودة للبوابة
            </button>
          </div>
        </div>
      )
    }
    return (
      <div className="mx-auto max-w-2xl px-4 py-14 text-center" dir="rtl" role="alert">
        <p className="text-sm font-bold text-slate-700">
          {transientLoadError
            ? (loadErrorMessage || 'تعذّر تحميل بيانات الامتحان مؤقتًا بسبب انقطاع الاتصال. لم تُفقد أي محاولة محفوظة.')
            : (loadErrorMessage || 'الاختبار غير متاح')}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
          {transientLoadError && (
            <Button type="button" onClick={() => setLoadRetry((n) => n + 1)} className="bg-[#0f2b46] font-bold text-white hover:bg-[#173d61]">
              إعادة محاولة تحميل الامتحان
            </Button>
          )}
          <button type="button" className="font-bold text-[#a8841a] underline" onClick={() => navigate('dashboard')}>
            العودة للبوابة
          </button>
        </div>
      </div>
    )
  }

  // Before a program-exam attempt is started, the API intentionally sends
  // questions: [] to keep exam questions private. Do not dereference q until
  // the consent screen has been rendered and questions are available.
  const q = data.questions[current]
  const elapsedMin = Math.floor((Date.now() - startedAt) / 60000)
  const isObjective = q?.type === 'MCQ' || q?.type === 'TF'
  const lowTime = secondsLeft !== null && secondsLeft <= 600

  if (!result && activeExamKind !== 'final' && !examStarted) {
    return (
      <div className="aact-fade-in mx-auto max-w-2xl px-4 py-10" dir="rtl">
        <Button type="button" size="sm" variant="outline" onClick={() => openProgram(data.exam.programId, 'schedule')} className="mb-4">
          <ArrowRight className="ml-1 h-4 w-4" /> العودة إلى جدول الدراسة
        </Button>
        <Card className="border-[#c9a227]/50 shadow-xl"><CardContent className="space-y-4 p-7">
          <h1 className="text-xl font-black text-[#0f2b46]">{data.exam.title}</h1>
          <p className="text-sm font-bold text-slate-600">{data.exam.unitTitle} — {data.exam.programTitle}</p>
          <p className="text-sm leading-relaxed text-slate-700">مدة الامتحان: {data.exam.durationMin} دقيقة، عدد الأسئلة: {data.exam.questionsCount ?? 0}، حد النجاح: {data.exam.passScore}%. لا تبدأ المحاولة ولا المؤقت إلا بضغط «ابدأ الامتحان».</p>
          <p className="text-sm text-slate-600">المحاولات المستخدمة: {data.exam.attemptsUsed ?? 0} من {data.exam.maxAttempts ?? '—'}. يُسلّم الامتحان تلقائياً عند انتهاء الوقت.</p>
          <Button onClick={startUnitExam} disabled={unitStartBusy} className="w-full bg-emerald-600 py-5 font-extrabold text-white hover:bg-emerald-700">
            {unitStartBusy ? <Loader2 className="ml-2 h-5 w-5 animate-spin" /> : <ClipboardCheck className="ml-2 h-5 w-5" />} ابدأ الامتحان
          </Button>
        </CardContent></Card>
      </div>
    )
  }

  // ===== 12.2: شاشة الإشعار المسبق والموافقة على المراقبة الإلكترونية (للامتحانات الشاملة) =====
  if (!result && activeExamKind === 'final' && !examStarted) {
    return (
      <div className="aact-fade-in mx-auto max-w-2xl px-4 py-10">
        <Button type="button" size="sm" variant="outline" onClick={() => openProgram(data.exam.programId, 'schedule')} className="mb-4 border-[#c9a227]/40 font-bold text-[#0f2b46]">
          <ArrowRight className="ml-1 h-4 w-4" /> العودة إلى جدول الدراسة
        </Button>
        <Card className="border-[#c9a227]/50 shadow-xl">
          <CardContent className="p-7">
            <div className="mb-4 flex items-center gap-2.5">
              <div className="rounded-xl bg-[#0f2b46] p-2.5 text-[#e0b83a]"><ShieldAlert className="h-6 w-6" /></div>
              <h1 className="text-lg font-black text-[#0f2b46]">قبل بدء الامتحان — إشعار مسبق</h1>
            </div>
            <div className="space-y-2.5 rounded-xl bg-slate-50 p-4 text-sm leading-relaxed text-slate-700">
              <p className="flex items-start gap-2"><Hourglass className="mt-0.5 h-4 w-4 shrink-0 text-[#a8841a]" /> مدة هذا الامتحان <strong>{data.exam.durationMin} دقيقة</strong> على الأقل (امتحان فصل دراسي لمستوى {data.exam.programCategory === 'DOCTORATE' ? 'الدكتوراة' : data.exam.programCategory === 'MASTERS' ? 'الماجستير' : 'الدبلوم'}) — بمجرد البدء يبدأ المؤقت ولا يتوقف.</p>
              <p className="flex items-start gap-2"><BookMarked className="mt-0.5 h-4 w-4 shrink-0 text-[#a8841a]" /> الأسئلة مبنية على الكتب المقررة ({data.exam.booksCount} كتاباً) وتشمل مقالية وتحليلية وحالات عملية — التسليم تلقائي عند انتهاء الوقت.</p>
              <p className="flex items-start gap-2"><Bot className="mt-0.5 h-4 w-4 shrink-0 text-[#a8841a]" /> يصحح المشرف الذكي إجاباتك فور التسليم ويمنحك تقريراً تحليلياً، ولحقاً اعتراض على النتيجة لمراجعتها يدوياً من المشرف البشري.</p>
            </div>

            <div className="mt-5 rounded-xl border-2 border-dashed border-[#c9a227]/60 bg-[#f7edd0]/40 p-4">
              <label className="flex cursor-pointer items-start gap-3">
                <input type="checkbox" checked={proctorConsent} onChange={(e) => setProctorConsent(e.target.checked)} className="mt-1 h-4 w-4 accent-emerald-600" />
                <span className="text-xs leading-relaxed text-[#0f2b46]">
                  <strong className="flex items-center gap-1"><Camera className="inline h-3.5 w-3.5 text-[#a8841a]" /> أوافق على تفعيل المراقبة الإلكترونية أثناء الامتحان</strong>
                  <span className="mt-1 block text-[11px] font-bold text-slate-600">
                    ستُشغّل الكاميرا في نافذة صغيرة أثناء الامتحان، ويُرصد خروجك من الشاشة أو تبديل النوافذ تلقائياً، وتُرفق لقطة توثيقية بامتحانك للإدارة (الحفاظ على نزاهة الامتحانات الطويلة). المراقبة اختيارية ويمكنك عدم تفعيلها، لكن تفعيلها يعزز اعتماد شهادتك.
                  </span>
                </span>
              </label>
            </div>

            <Button onClick={startExam} disabled={finalStartBusy} className="mt-6 w-full bg-emerald-600 py-5 font-extrabold text-white hover:bg-emerald-700">
              {finalStartBusy ? <Loader2 className="ml-2 h-5 w-5 animate-spin" /> : <ClipboardCheck className="ml-2 h-5 w-5" />}
              بدء الامتحان {proctorConsent ? 'مع المراقبة الإلكترونية' : 'بدون مراقبة'} ({data.exam.durationMin} دقيقة)
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  // ===== Result screen =====
  if (result) {
    const pct = result.score
    return (
      <div className="aact-fade-in mx-auto max-w-4xl px-4 py-10">
        {/* Score header */}
        <Card className={`overflow-hidden border-0 text-white ${result.preliminary ? 'bg-[#0f2b46]' : result.passed ? 'bg-emerald-600' : 'bg-amber-600'}`}>
          <CardContent className="p-7 text-center sm:p-9">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-white/15">
              {result.preliminary ? <Hourglass className="h-9 w-9" /> : result.passed ? <Trophy className="h-9 w-9" /> : <AlertTriangle className="h-9 w-9" />}
            </div>
            <h1 className="text-2xl font-black sm:text-3xl">
              {result.preliminary ? 'نتيجتك أولية — بانتظار تأكيد المشرف' : result.passed ? 'مبروك! اجتزت الاختبار' : 'لم تجتز هذه المرة — لا تستسلم'}
            </h1>
            {result.preliminary ? (
              <>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-6">
                  <div>
                    <div className="text-4xl font-black sm:text-5xl">
                      {result.rawScore}<span className="text-xl">/{result.maxTotal}</span>
                    </div>
                    <div className="mt-1 text-xs font-bold opacity-85">نقاط الأسئلة المصححة حتى الآن</div>
                  </div>
                  <div className="h-12 w-px bg-white/25" />
                  <div>
                    <div className="text-4xl font-black sm:text-5xl">{result.preliminary.pendingCount}</div>
                    <div className="mt-1 text-xs font-bold opacity-85">سؤال بانتظار تأكيد المشرف</div>
                  </div>
                </div>
                <div className="mx-auto mt-5 max-w-md rounded-xl bg-white/15 p-4 text-sm font-extrabold leading-7">
                  نتيجتك النهائية تُعتمد بعد مراجعة المشرف — لا يمكنك بدء محاولة جديدة قبل الاعتماد، وسيصلك إشعار عند اعتمادها.
                </div>
              </>
            ) : (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-6">
              <div>
                <div className="text-4xl font-black sm:text-5xl">{pct}%</div>
                <div className="mt-1 text-xs font-bold opacity-85">النسبة المئوية</div>
              </div>
              <div className="h-12 w-px bg-white/25" />
              <div>
                <div className="text-4xl font-black sm:text-5xl">
                  {result.rawScore}<span className="text-xl">/{result.maxTotal}</span>
                </div>
                <div className="mt-1 text-xs font-bold opacity-85">من مجموع النقاط</div>
              </div>
              <div className="h-12 w-px bg-white/25" />
              <div>
                <div className="text-4xl font-black sm:text-5xl">{result.passScore}%</div>
                <div className="mt-1 text-xs font-bold opacity-85">حد النجاح</div>
              </div>
            </div>
            )}
            {result.courseworkCapApplied && (
              <div className="mx-auto mt-5 max-w-md rounded-xl bg-amber-900/25 p-4 text-sm font-extrabold leading-7">
                تم تطبيق سقف الدرجة بسبب عدم استكمال بعض الاختبارات/الواجبات الفصلية. نتيجتك قبل السقف: {result.rawScoreBeforeCourseworkCap}%، وأعلى نتيجة مسموحة الآن: {result.maxExamScore}%.
              </div>
            )}
            {result.certificateNo && (
              <div className="mx-auto mt-5 max-w-md rounded-xl bg-white/15 p-4 text-sm font-extrabold">
                🎓 تم إصدار رقم شهادتك: <span dir="ltr">{result.certificateNo}</span>
              </div>
            )}
          </CardContent>
        </Card>

        {/* AI feedback */}
        <Card className="mt-6 border-[#c9a227]/40">
          <CardContent className="p-5 sm:p-6">
            <h2 className="mb-3 flex items-center gap-2 text-base font-black text-[#0f2b46]">
              <span className="rounded-lg bg-[#0f2b46] p-1.5 text-[#e0b83a]"><Bot className="h-4 w-4" /></span>
              تقييم المشرف الذكي
            </h2>
            <p className="text-sm leading-relaxed text-slate-700">{result.overall.summary}</p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {result.overall.strengths.length > 0 && (
                <div className="rounded-xl bg-emerald-50 p-4">
                  <h3 className="mb-2 text-xs font-black text-emerald-700">نقاط القوة</h3>
                  <ul className="space-y-1.5">
                    {result.overall.strengths.map((s, i) => (
                      <li key={i} className="flex items-start gap-1.5 text-xs text-emerald-800">
                        <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0" /> {s}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {result.overall.improvements.length > 0 && (
                <div className="rounded-xl bg-amber-50 p-4">
                  <h3 className="mb-2 text-xs font-black text-amber-700">توصيات للتحسين</h3>
                  <ul className="space-y-1.5">
                    {result.overall.improvements.map((s, i) => (
                      <li key={i} className="flex items-start gap-1.5 text-xs text-amber-800">
                        <Sparkles className="mt-0.5 h-3 w-3 shrink-0" /> {s}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* 12.2: الاعتراض على النتيجة */}
        {activeExamKind === 'final' && !result.preliminary && (
          <div className="mt-4 rounded-xl border border-[#c9a227]/40 bg-[#f7edd0]/40 p-4">
            {appealSent ? (
              <p className="flex items-center gap-2 text-xs font-black text-[#0f2b46]">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                اعتراضك قيد المراجعة اليدوية من المشرف البشري/الإدارة — ستصل النتيجة النهائية عبر الإشعارات
              </p>
            ) : (
              <>
                <p className="text-xs font-bold leading-relaxed text-[#0f2b46]">
                  <MessageSquareWarning className="ml-1 inline h-4 w-4 text-[#a8841a]" />
                  غير مقتنع بنتيجتك؟ يحق لك الاعتراض — تُوقف نتيجتك الآلية ويُعيد المشرف البشري أو الإدارة تقييم إجاباتك يدوياً وإصدار درجة نهائية.
                </p>
                <Button size="sm" onClick={() => setAppealOpen(true)} className="mt-2.5 bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]">
                  <MessageSquareWarning className="ml-1.5 h-3.5 w-3.5" /> اعتراض على النتيجة
                </Button>
              </>
            )}
          </div>
        )}

        {/* التماس مراجعة امتحان الوحدة — الإدارة أو المشرف المختص */}
        {activeExamKind !== 'final' && !result.preliminary && unitAppeal && (unitAppeal.canAppeal || unitAppeal.status === 'PENDING' || unitAppeal.status === 'REVIEWED') && (
          <div className="mt-4 rounded-xl border border-[#c9a227]/40 bg-[#f7edd0]/40 p-4">
            {appealSent || unitAppeal.status === 'PENDING' ? (
              <p className="flex items-center gap-2 text-xs font-black text-[#0f2b46]">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                التماسك قيد المراجعة لدى الإدارة أو المشرف المختص — بيصلك القرار عبر الإشعارات
              </p>
            ) : unitAppeal.status === 'REVIEWED' ? (
              <p className="text-xs font-bold leading-relaxed text-[#0f2b46]">
                <MessageSquareWarning className="ml-1 inline h-4 w-4 text-[#a8841a]" />
                نتيجة المراجعة اليدوية لالتماسك: {unitAppeal.response || 'تمت المراجعة واعتُمدت النتيجة.'}
              </p>
            ) : (
              <>
                <p className="text-xs font-bold leading-relaxed text-[#0f2b46]">
                  <MessageSquareWarning className="ml-1 inline h-4 w-4 text-[#a8841a]" />
                  حاسس إن تصحيح الذكاء ظلمك بسؤال مقالي؟ اطلب مراجعة يدوية من الإدارة أو المشرف المختص لتعديل النتيجة إن لزم.
                </p>
                <Button size="sm" onClick={() => setAppealOpen(true)} className="mt-2.5 bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]">
                  <MessageSquareWarning className="ml-1.5 h-3.5 w-3.5" /> التماس مراجعة التصحيح
                </Button>
              </>
            )}
          </div>
        )}

        {/* الخطوة التالية وفق مسار المنصة الرسمي: الامتحانات ← البحث ← مناقشة الفيديو */}
        {result.passed && (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
            <p className="text-xs font-bold leading-relaxed text-emerald-800">
              <GraduationCap className="ml-1 inline h-4 w-4" />
              {result.passed && result.certificateNo
                ? 'أكملت متطلبات برنامجك بالكامل!'
                : 'خطوة واحدة أقرب لبحث التخرج: عند اجتياز جميع امتحانات البرنامج تُفتح لك تلقائياً صفحة تسليم بحث التخرج، ثم تُجدول مناقشتك عبر غرفة الفيديو كونفرنس أمام اللجنة ومع الخبير الذكي.'}
            </p>
            <Button size="sm" onClick={() => navigate('dashboard')} className="mt-2.5 bg-emerald-700 font-black text-white hover:bg-emerald-800">
              <GraduationCap className="ml-1.5 h-3.5 w-3.5" /> متابعة مساري (البحث والمناقشة)
            </Button>
          </div>
        )}

        {/* Question-by-question */}
        <h2 className="mb-3 mt-8 text-lg font-black text-[#0f2b46]">تصحيح تفصيلي لكل سؤال</h2>
        <div className="space-y-4">
          {result.results.map((r, i) => (
            <Card key={r.questionId} className="border-slate-100">
              <CardContent className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-xs font-black text-[#0f2b46]">
                      {i + 1}
                    </span>
                    <div>
                      <h3 className="text-sm font-extrabold leading-relaxed text-[#0f2b46]">{r.text}</h3>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {r.cognitiveSkill && <Badge variant="outline" className="border-blue-200 text-[10px] text-blue-700">مهارة: {SKILL_AR[r.cognitiveSkill] || r.cognitiveSkill}</Badge>}
                        {r.difficulty && <Badge variant="outline" className="border-purple-200 text-[10px] text-purple-700">صعوبة: {DIFFICULTY_AR[r.difficulty] || r.difficulty}</Badge>}
                        {r.sourceBookTitle && <Badge variant="outline" className="border-emerald-200 text-[10px] text-emerald-700">من كتاب موثق</Badge>}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {r.pendingReview ? (
                      <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100">بانتظار تأكيد المشرف</Badge>
                    ) : (
                      <>
                        <Badge
                          className={
                            r.isCorrect === true
                              ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100'
                              : r.isCorrect === false
                              ? 'bg-red-100 text-red-700 hover:bg-red-100'
                              : 'bg-amber-100 text-amber-700 hover:bg-amber-100'
                          }
                        >
                          {r.points}/{r.maxPoints} نقطة
                        </Badge>
                        {r.isCorrect === true ? (
                          <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                        ) : r.isCorrect === false ? (
                          <XCircle className="h-5 w-5 text-red-500" />
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
                <div className="mt-3 break-words rounded-lg bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
                  <strong className="text-[#0f2b46]">إجابتك: </strong>
                  {r.studentAnswer === '(لم يجب)' ? (
                    <em className="text-slate-400">لم يجب</em>
                  ) : (
                    <span className="whitespace-pre-wrap break-words">{r.studentAnswer}</span>
                  )}
                </div>
                {r.correctAnswerText && (
                  <div className="mt-2 break-words rounded-lg bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-800">
                    <strong>الإجابة الصحيحة: </strong>{r.correctAnswerText}
                  </div>
                )}
                {(r.sourceBookTitle || r.sourceLocator || r.sourceChapter) && (
                  <div className="mt-2 break-words rounded-lg bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
                    {r.sourceBookTitle && <p><strong className="text-[#0f2b46]">المصدر: </strong>{r.sourceBookTitle}</p>}
                    {r.sourceChapter && <p><strong className="text-[#0f2b46]">الفصل/المحور: </strong>{r.sourceChapter}</p>}
                    {r.sourceLocator && <p><strong className="text-[#0f2b46]">موضع الدليل: </strong>{r.sourceLocator}</p>}
                  </div>
                )}
                {r.wrongOptionRationale && (
                  <div className="mt-2 break-words rounded-lg bg-red-50 p-3 text-xs leading-relaxed text-red-700">
                    <strong>سبب خطأ اختيارك: </strong>{r.wrongOptionRationale}
                  </div>
                )}
                <div className="mt-2 break-words rounded-lg bg-[#f7edd0]/60 p-3 text-xs leading-relaxed text-[#5c4d1a]">
                  <strong className="flex items-center gap-1.5">
                    <Bot className="h-3.5 w-3.5" /> تقييم المشرف الذكي:
                  </strong>
                  <span className="mt-1 block break-words">{r.pendingReview ? 'إجابتك محفوظة — تصحيح هذا السؤال بانتظار تأكيد المشرف البشري، وستُعتمد نتيجتك النهائية بعد المراجعة.' : r.aiFeedback}</span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button variant="outline" onClick={() => openProgram(data.exam.programId, 'schedule')} className="border-[#c9a227] font-extrabold text-[#0f2b46]">
            <ArrowRight className="ml-1 h-4 w-4" /> العودة إلى جدول الدراسة
          </Button>
          <Button onClick={() => openProgram(data.exam.programId)} className="bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
            <ArrowRight className="ml-1 h-4 w-4" /> العودة للبرنامج
          </Button>
          <Button variant="outline" onClick={() => navigate('chat')} className="border-[#c9a227] font-bold text-[#a8841a]">
            <Bot className="ml-1 h-4 w-4" /> ناقش نتيجتك مع المشرف الذكي
          </Button>
        </div>

        {/* نافذة تقديم الاعتراض */}
        <Dialog open={appealOpen} onOpenChange={setAppealOpen}>
          <DialogContent className="max-w-md" dir="rtl">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]">
                <MessageSquareWarning className="h-5 w-5 text-[#a8841a]" /> اعتراض على نتيجة الامتحان
              </DialogTitle>
              <DialogDescription>
                يراجع اعتراضك المشرف الأكاديمي البشري أو الإدارة يدوياً — وضّح أين ترى خطأ التقييم أو ما الذي يجب إعادة النظر فيه
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3.5">
              <div className="rounded-lg bg-slate-50 p-3 text-xs font-bold text-slate-600">
                نتيجتك الآلية الحالية: {result.score}% ({result.rawScore}/{result.maxTotal} نقطة) — حد النجاح {result.passScore}%
              </div>
              <Textarea
                value={appealReason}
                onChange={(e) => setAppealReason(e.target.value)}
                placeholder="اكتب سبب الاعتراض بالتفصيل: مثل أسئلة إجابتها صحيحة قُيّمت خطأً، أو مراجع تدعم إجابتك..."
                className="min-h-28 text-sm"
              />
              <Button onClick={submitAppeal} disabled={appealBusy} className="w-full bg-emerald-600 font-extrabold text-white hover:bg-emerald-700">
                {appealBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <MessageSquareWarning className="ml-2 h-4 w-4" />}
                إرسال الاعتراض للمراجعة اليدوية
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    )
  }

  // A stale draft, malformed question list or transient detail failure must
  // never crash the entire student portal. Retry detail without changing
  // the server attempt or consuming another exam attempt.
  if (!q) {
    return (
      <div role="alert" className="mx-auto max-w-xl px-4 py-16 text-center text-[#0f2b46]">
        <p className="mb-4 text-sm font-bold">تعذر عرض سؤال الامتحان. يمكنك إعادة تحميل أسئلة محاولتك الحالية دون بدء محاولة جديدة.</p>
        <Button onClick={async () => {
          try {
            const detailUrl = activeExamKind === 'final'
              ? `/api/program-exam/detail?examId=${data.exam.id}`
              : `/api/exam/detail?examId=${data.exam.id}`
            const fresh = await api<ExamData>(detailUrl)
            const scope = fresh.exam.draftScope
            if (!scope || !sameDraftScope(scope, data.exam.draftScope)) {
              throw new Error('تغيّرت المحاولة. أعد فتح الامتحان لاستكمال المحاولة الحالية.')
            }
            if (!Array.isArray(fresh.questions) || !fresh.questions.length) throw new Error('أسئلة الامتحان غير متاحة حاليًا')
            setCurrent(0)
            setData(fresh)
          } catch (error) {
            toast({ title: 'تعذر استعادة الأسئلة', description: (error as Error).message || 'أعد المحاولة لاحقًا', variant: 'destructive' })
          }
        }}>إعادة تحميل أسئلة المحاولة</Button>
      </div>
    )
  }

  // ===== Exam taking screen =====
  return (
    <div className="aact-fade-in mx-auto w-full min-w-0 max-w-3xl px-3 py-6 sm:px-4 sm:py-8">
      <StudyPulse kind="exam" id={data.exam.id} />
      {actionDialog}
      {/* Header */}
      <div className="mb-6">
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="mb-2 bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">
            <ClipboardCheck className="ml-1 h-3 w-3" /> {data.exam.programTitle}
          </Badge>
          {activeExamKind === 'final' && (
            <Badge className="mb-2 bg-[#c9a227] text-[#0f2b46] hover:bg-[#c9a227]">
              <BookMarked className="ml-1 h-3 w-3" /> اختبار شامل من الكتب المقررة
            </Badge>
          )}
        </div>
        <h1 className="text-xl font-black leading-snug text-[#0f2b46] sm:text-2xl">{data.exam.title}</h1>
        <div className="mt-2 flex flex-wrap gap-3 text-xs font-bold text-slate-500">
          <span className="flex items-center gap-1"><FileQuestion className="h-3.5 w-3.5" /> {data.exam.questionsCount ?? data.questions.length} أسئلة متنوعة</span>
          <span className="flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5" /> حد النجاح: {data.exam.passScore}%</span>
          {data.exam.attemptsUsed != null && data.exam.maxAttempts != null && (
            <span>المحاولات المحتسبة {data.exam.attemptsUsed} من {data.exam.maxAttempts}</span>
          )}
          {activeExamKind === 'final' && data.exam.durationMin ? (
            <span className="flex items-center gap-1"><Hourglass className="h-3.5 w-3.5" /> مدة الاختبار: {data.exam.durationMin} دقيقة</span>
          ) : (
            <span className="flex items-center gap-1"><Timer className="h-3.5 w-3.5" /> الوقت المنقضي: {elapsedMin} دقيقة</span>
          )}
          {data.exam.books && data.exam.books.length > 0 && (
            <span className="flex items-center gap-1"><BookMarked className="h-3.5 w-3.5" /> مبني على {data.exam.books.length} كتاب مقرر</span>
          )}
        </div>

        {/* شريط العد التنازلي للاختبارات الشاملة */}
        {secondsLeft !== null && (
          <div
            className={`mt-4 flex items-center justify-between rounded-xl border p-3.5 ${
              lowTime ? 'animate-pulse border-red-300 bg-red-50' : 'border-[#c9a227]/40 bg-[#f7edd0]/50'
            }`}
          >
            <div className="flex items-center gap-2 text-xs font-black text-[#0f2b46]">
              <Hourglass className={`h-4 w-4 ${lowTime ? 'text-red-600' : 'text-[#a8841a]'}`} />
              {lowTime ? 'الوقت المتبقي أقل من 10 دقائق — أكمل الإجابات والتسليم!' : 'الوقت المتبقي'}
            </div>
            <span
              dir="ltr"
              className={`font-mono text-2xl font-black tabular-nums ${lowTime ? 'text-red-600' : 'text-[#0f2b46]'}`}
            >
              {fmtTime(secondsLeft)}
            </span>
          </div>
        )}

        {/* شريط المراقبة الإلكترونية النشطة (مع معاينة الكاميرا المدمجة كي لا تغطي أزرار التنقل أو التسليم) */}
        {proctorEnabled && examStarted && !result && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="flex items-center gap-1.5 text-[11px] font-black text-red-700">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" /> المراقبة الإلكترونية مفعلة — {violationCount} مخالفة (خروج/تبديل نوافذ)
              </p>
              <span className="block text-[10px] font-bold text-red-400">تبديل النوافذ يُسجل تلقائياً ويرفق بتقرير امتحانك</span>
            </div>
            {proctorActive && (
              <div className={`relative flex shrink-0 items-center overflow-hidden border-2 border-[#b22234]/60 shadow-sm ${proctorPipCollapsed ? 'rounded-full bg-white pr-0.5' : 'rounded-xl bg-black'}`}>
                <video
                  ref={proctorVideoRef}
                  muted
                  playsInline
                  className={proctorPipCollapsed ? 'h-8 w-10 shrink-0 rounded-full object-cover [transform:scaleX(-1)]' : 'h-20 w-24 rounded-lg object-cover [transform:scaleX(-1)]'}
                />
                {proctorPipCollapsed ? (
                  <button type="button" onClick={() => setProctorPipCollapsed(false)} aria-label="إظهار نافذة المراقبة" className="px-2 text-[10px] font-black text-[#b22234]">مراقبة</button>
                ) : (
                  <>
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/60 py-0.5 text-center text-[8px] font-black text-white">مراقبة إلكترونية</span>
                    <button type="button" onClick={() => setProctorPipCollapsed(true)} aria-label="طي نافذة المراقبة" className="absolute left-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-[11px] font-black leading-none text-white">×</button>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {data.previousAttempts.length > 0 && (
          <div className="mt-3 rounded-xl bg-amber-50 p-3 text-xs font-bold text-amber-700">
            لديك {data.previousAttempts.length} محاولة سابقة — أفضل نتيجة:{' '}
            {Math.max(...data.previousAttempts.map((a) => a.score || 0))}%
          </div>
        )}

        <div className={`mt-3 rounded-xl border p-3 text-xs font-extrabold ${
          draftStatus === 'error'
            ? 'border-red-200 bg-red-50 text-red-700'
            : draftStatus === 'saving' || draftStatus === 'loading'
            ? 'border-amber-200 bg-amber-50 text-amber-700'
            : 'border-emerald-200 bg-emerald-50 text-emerald-700'
        }`}>
          {difference ? 'يوجد اختلاف بين النسختين' : draftStatus === 'loading' ? 'جاري فحص المسودة السحابية السابقة...'
            : draftStatus === 'saving' ? 'جاري حفظ إجاباتك سحابياً...'
            : draftStatus === 'saved' ? `تم حفظ إجاباتك سحابياً${draftUpdatedAt ? ` — آخر حفظ ${new Date(draftUpdatedAt).toLocaleTimeString('ar')}` : ''}`
            : draftStatus === 'error' ? 'تعذر حفظ المسودة سحابياً مؤقتاً — لا تغلق الصفحة قبل عودة الاتصال'
            : 'سيتم حفظ إجاباتك تلقائياً بعد أول إجابة'}
        </div>
      </div>

      {difference ? (
        <section role="alert" className="mb-4 rounded-xl border border-amber-400 bg-amber-50 p-3 text-sm text-slate-900">
          <p>{difference.local
            ? 'المعروض آخر حفظ سحابي. على هذا الجهاز إجابات مختلفة لنفس المحاولة.'
            : 'تغيّرت المسودة السحابية في نافذة أخرى. إجاباتك المعروضة لم تُحفظ.'}</p>
          <p>الوقت مستمر. التسليم يعتمد الإجابات المعروضة. اختر النسخة قبل متابعة التعديل.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button disabled={submitting} className="min-h-11" onClick={() => chooseDraft(false)}>اعتماد النسخة السحابية</Button>
            <Button disabled={submitting} className="min-h-11" onClick={() => chooseDraft(true)}>استخدام إجابات الجهاز وحفظها</Button>
          </div>
        </section>
      ) : draftStatus === 'error' && (
        <Button disabled={submitting} className="mb-3 min-h-11" onClick={() => setRetrySave(n => n + 1)}>إعادة محاولة الحفظ</Button>
      )}

      {/* Progress */}
      <div className="mb-4">
        <div className="mb-1.5 flex justify-between text-xs font-extrabold text-[#0f2b46]">
          <span>السؤال {current + 1} من {data.questions.length}</span>
          <span>أجبت {answeredCount}/{data.questions.length}</span>
        </div>
        <Progress value={((current + 1) / data.questions.length) * 100} className="h-2" />
      </div>

      {/* Question navigator grid — للامتحانات الكبيرة */}
      {data.questions.length > 10 && (
        <div className="aact-scroll mb-4 max-h-28 overflow-y-auto rounded-xl border border-slate-100 bg-white p-3">
          <div className="flex flex-wrap gap-1.5" dir="rtl">
            {data.questions.map((qq, i) => {
              const answered = qq.type === 'MCQ' || qq.type === 'TF' ? mcqAnswers[qq.id] !== undefined : (essayAnswers[qq.id] || '').trim().length > 0
              return (
                <button
                  key={qq.id}
                  onClick={() => setCurrent(i)}
                  className={`h-7 w-7 rounded-md text-[10px] font-black transition-colors ${
                    i === current
                      ? 'bg-[#0f2b46] text-[#e0b83a]'
                      : answered
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                  }`}
                >
                  {i + 1}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Question card */}
      <Card className="border-[#0f2b46]/15 shadow-lg">
        <CardContent className="p-5 sm:p-7">
          <div className="mb-4 flex items-center justify-between">
            <Badge variant="outline" className="border-[#c9a227]/50 text-[11px] font-bold text-[#a8841a]">
              {TYPE_AR[q.type] || q.type} · {q.points} نقاط
            </Badge>
          </div>
          <h2 className="mb-5 text-base font-black leading-relaxed text-[#0f2b46] sm:text-lg">{q.text}</h2>

          {isObjective && q.options && (
            <RadioGroup
              disabled={!!difference || submitting}
              value={mcqAnswers[q.id]?.toString() ?? ''}
              onValueChange={(v) => setMcqAnswers({ ...mcqAnswers, [q.id]: Number(v) })}
              className="gap-3"
            >
              {q.options.map((opt, i) => (
                <Label
                  key={i}
                  htmlFor={`opt-${q.id}-${i}`}
                  className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 text-sm leading-relaxed transition-colors ${
                    mcqAnswers[q.id] === i
                      ? 'border-[#c9a227] bg-[#f7edd0]/60 font-bold text-[#0f2b46]'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-[#c9a227]/50'
                  }`}
                >
                  <RadioGroupItem value={i.toString()} id={`opt-${q.id}-${i}`} className="mt-0.5" />
                  <span>{opt}</span>
                </Label>
              ))}
            </RadioGroup>
          )}

          {(q.type === 'SHORT' || q.type === 'ESSAY') && (
            <div>
              <Textarea
                disabled={!!difference || submitting}
                placeholder={
                  q.type === 'SHORT'
                    ? 'اكتب إجابتك التحليلية المركزة هنا... سيقوم المشرف الذكي بتصحيحها وفق الإجابة النموذجية من الكتب المقررة.'
                    : 'اكتب إجابتك التفصيلية هنا... سيقوم المشرف الذكي بتصحيحها فوراً بعد التسليم مع تغذية راجعة بنّاءة.'
                }
                className={`text-sm leading-relaxed ${q.type === 'ESSAY' ? 'min-h-44' : 'min-h-28'}`}
                value={essayAnswers[q.id] || ''}
                onChange={(e) => setEssayAnswers({ ...essayAnswers, [q.id]: e.target.value })}
              />
              <div className="mt-2 flex items-center justify-between text-[11px] font-bold text-slate-400">
                <span>{q.type === 'ESSAY' ? 'الحد الأدنى الموصى به: 5-8 أسطر — أعرّف، حلّل، واستشهد من الكتب' : 'إجابة مركزة من 3-5 جمل'}</span>
                <span>{(essayAnswers[q.id] || '').length} حرف</span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Nav */}
      <div className="mt-5 flex items-center justify-between gap-3">
        <Button
          variant="outline"
          disabled={current === 0}
          onClick={() => setCurrent(current - 1)}
          className="border-[#0f2b46]/20 font-bold text-[#0f2b46]"
        >
          <ArrowRight className="ml-1 h-4 w-4" /> السابق
        </Button>

        {current < data.questions.length - 1 ? (
          <Button onClick={() => setCurrent(current + 1)} className="bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]">
            التالي <ArrowLeft className="mr-1 h-4 w-4" />
          </Button>
        ) : (
          <Button
            onClick={() => submit(false)}
            disabled={submitting}
            className="bg-emerald-600 font-extrabold text-white hover:bg-emerald-700"
          >
            {submitting ? (
              <>
                <Loader2 className="ml-2 h-4 w-4 animate-spin" />
                المشرف الذكي يصحح إجاباتك...
              </>
            ) : (
              <>
                <Sparkles className="ml-2 h-4 w-4" />
                تسليم وتصحيح آلي
              </>
            )}
          </Button>
        )}
      </div>

      {/* Submit hint */}
      {current === data.questions.length - 1 && (
        <p className="mt-4 text-center text-xs leading-relaxed text-slate-400">
          {activeExamKind === 'final'
            ? 'الاختبار الشامل مبني على الكتب المقررة للتخصص — عند التسليم يصحح خبير الذكاء الاصطناعي الأسئلة التحليلية وفق الإجابات النموذجية'
            : 'عند التسليم يقوم المشرف الذكي بتصحيح الأسئلة المقالية وفق الإجابة النموذجية ومنحك تغذية راجعة تفصيلية'}
        </p>
      )}
    </div>
  )
}
