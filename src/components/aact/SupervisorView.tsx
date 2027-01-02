'use client'

import {
  channelMessageAttempt,
  fileConversationAvailable,
  SUPERVISION_MESSAGE_ACTION,
  type MeetingRequestAttempt,
} from '@/lib/campus-meeting'
import { SupervisionUpload, SupervisionAttachment } from './SupervisionFile'

import { writtenScoreLabel } from '@/lib/thesis-meeting'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { api } from '@/lib/store'
import { supervisorTargetQuery, type SupervisorServiceTarget } from '@/lib/supervisor-service-target'
import { ThesisFileReport } from '@/components/aact/ThesisFileReport'
import { StaffThesisTitles } from '@/components/aact/StaffThesisTitles'
import { ThesisPlanHistory } from '@/components/aact/ThesisPlanHistory'
import { ThesisDrafts } from '@/components/aact/ThesisDrafts'
import { ThesisSupervision, AssignedResearchReviews } from '@/components/aact/ThesisSupervision'
import { ThesisPreparation } from '@/components/aact/ThesisPreparation'
import { AssignedDefenseSessions } from '@/components/aact/DefenseSessionCommittee'
import { useToast } from '@/hooks/use-toast'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Loader2, Users2, GraduationCap, FileText, Video, RefreshCcw, MessageCircle, Send, Mic, Square, ClipboardCheck, Bot, BookOpen, AlertTriangle, CheckCircle2, Sparkles, BarChart3, Brain, Headphones } from 'lucide-react'
import { SupervisorLiveVoiceCall } from '@/components/aact/SupervisorLiveVoiceCall'
import { SupervisorFollowUpBoard } from '@/components/aact/SupervisorFollowUpBoard'
import { SupervisorContentTab } from '@/components/aact/SupervisorContentTab'
import { ManualUnitWorkspace } from '@/components/aact/ManualUnitWorkspace'
import { BookSubmissionWorkspace } from '@/components/aact/BookSubmissionWorkspace'
import { LearningPlansWorkspace } from '@/components/aact/LearningPlansWorkspace'
import { OwnCohortSupervision } from '@/components/aact/LearningCohortSupervisionWorkspace'
import { SupervisorGradeReviewTab } from '@/components/aact/SupervisorGradeReviewTab'
import { SemesterTrackingCard, type StudentTrackingView } from '@/components/aact/SemesterTrackingCard'
import { useSupervisionThread } from '@/hooks/use-supervision-thread'
import { AdminLectures } from '@/components/aact/AdminLectures'

interface SupervisorMessage {
  id: string
  senderRole: string
  content: string
  mode: string
  audioData?: string | null
  audioMime?: string | null
  createdAt: string
}

interface PrivateAssessment {
  id: string
  title: string
  description?: string | null
  type: string
  semester: number
  status: string
  aiGenerated: boolean
  aiGradingEnabled: boolean
  totalPoints: number
  durationMin: number
  passScore: number
  questions?: any[]
  attempts?: any[]
  createdAt: string
}

interface SupervisedStudent {
  id: string
  userId?: string | null
  reference: string
  fullName: string
  email?: string
  phone?: string
  country?: string
  status: string
  statusLabel?: string
  supervisionMode?: string
  supervisorName?: string | null
  programId?: string | null
  programTitle: string
  thesisDeadline?: string | null
  books: { id: string; title: string; semester?: number | null; linkReadStatus?: string; source?: string }[]
  knowledgeItems: { id: string; title: string; category: string; importance: number }[]
  exams: any[]
  availableProgramExams: any[]
  availableUnitExams: any[]
  availableAssignments: any[]
  attempts: any[]
  unitAttempts: any[]
  assignments: any[]
  privateAssessments: any[]
  theses: any[]
  messagesPreview: SupervisorMessage[]
  metrics: {
    avgScore?: number | null
    attemptsCount: number
    programExamAttemptsCount?: number
    unitExamAttemptsCount?: number
    availableProgramExamsCount?: number
    pendingProgramExamsCount?: number
    availableUnitExamsCount?: number
    pendingUnitExamsCount?: number
    failedCount: number
    assignmentsCount: number
    availableAssignmentsCount?: number
    pendingAssignmentsCount?: number
    assignmentsGraded: number
    privateAssessmentsCount: number
    privateAssessmentsSubmitted: number
    booksCount: number
    knowledgeCount: number
    examCoverage: number
  }
  weakSignals: any[]
}

interface SupervisorAcademicPreview {
  previewMode: 'SUPERVISOR_ACADEMIC_READ_ONLY'
  studentName: string
  programId: string
  enrollment: { id: string; status: string; programTitle: string; category: string; daysLeft: number | null } | null
  cumulative: {
    score: number | null
    earnedScore: number
    progressScore: number
    components: Array<{ key: string; label: string; weight: number; score: number | null; weighted: number; ready: boolean; exempt?: boolean }>
  } | null
  tracking: StudentTrackingView | null
  counts: {
    unitsTotal: number; unitsCompleted: number; unitExamsTotal: number; unitExamsPassed: number
    assignmentsTotal: number; assignmentsSubmitted: number; programExamsTotal: number; programExamsPassed: number
  } | null
  units: Array<{ id: string; title: string; semester: number; order: number; examTitle: string | null; bestScore: number | null; attemptsCount: number; passed: boolean | null; videosCount: number; watch: string | null; state: string }>
  programExams: Array<{ id: string; title: string; semester: number; submitted: boolean; passed: boolean }>
  assignments: Array<{ id: string; title: string; semester: number; submitted: boolean; status: string | null; score: number | null }>
  remaining: {
    unitsNotCompleted: string[]; unitExamsNotPassed: string[]; assignmentsNotSubmitted: string[]
    programExamsNotPassed: string[]; thesisPending: boolean; gradeMissing: string[]
  } | null
}

const assessmentTypeLabels: Record<string, string> = {
  DAILY_TEST: 'اختبار يومي',
  EXAM: 'امتحان خاص',
  ORAL_PREP: 'تهيئة مناقشة',
  ASSIGNMENT: 'تكليف خاص',
}

const supervisionModeLabel: Record<string, string> = {
  AI: 'مشرف ذكي فقط',
  HUMAN: 'مشرف بشري',
  HYBRID: 'مشرف بشري + مشرف ذكي',
}

function dateAr(value?: string | null) {
  if (!value) return 'غير محدد'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? 'غير محدد' : d.toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' })
}

function audioSrc(m?: SupervisorMessage) {
  if (!m?.audioData) return ''
  return `data:${m.audioMime || 'audio/webm'};base64,${m.audioData}`
}

function fileBlobToBase64(blob: Blob): Promise<{ data: string; mime: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      resolve({ data: result.includes(',') ? result.split(',')[1] : result, mime: blob.type || 'audio/webm' })
    }
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

type SupervisorMainSection = 'students' | 'lectures' | 'content' | 'review' | 'learning-plans'
const SUPERVISOR_SECTIONS = new Set<SupervisorMainSection>(['students', 'lectures', 'content', 'review', 'learning-plans'])

export function resolveSupervisorSection(value?: string | null, targeted = false): SupervisorMainSection {
  if (value && SUPERVISOR_SECTIONS.has(value as SupervisorMainSection)) {
    if (!targeted || value === 'students' || value === 'review') {
      return value as SupervisorMainSection
    }
  }
  return 'students'
}

export function SupervisorView({ target, initialSection }: { target?: SupervisorServiceTarget; initialSection?: string } = {}) {
  const { toast } = useToast()
  const searchParams = useSearchParams()
  const requestedSection =
    initialSection ??
    searchParams?.get('section') ??
    (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('section') : null) ??
    undefined
  const [reviewDrafts, setReviewDrafts] = useState<Record<string, string>>({})
  const [reviewBusy, setReviewBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [mainSection, setMainSection] = useState<SupervisorMainSection>(() =>
    resolveSupervisorSection(requestedSection, Boolean(target)),
  )
  const lastRequestedSection = useRef<string | undefined>(requestedSection)
  useEffect(() => {
    if (lastRequestedSection.current === requestedSection) return
    lastRequestedSection.current = requestedSection
    setMainSection(resolveSupervisorSection(requestedSection, Boolean(target)))
  }, [requestedSection, target])
  useEffect(() => {
    // In-app notification bell opens the requested supervisor section.
    const onNotification = (event: Event) => {
      if (target) return
      const next = (event as CustomEvent<{ section?: string }>).detail?.section
      if (next && SUPERVISOR_SECTIONS.has(next as SupervisorMainSection)) {
        lastRequestedSection.current = next
        setMainSection(next as SupervisorMainSection)
      }
    }
    const onPopState = () => {
      if (initialSection !== undefined) return
      const next = new URLSearchParams(window.location.search).get('section') ?? undefined
      lastRequestedSection.current = next
      setMainSection(resolveSupervisorSection(next, Boolean(target)))
    }
    window.addEventListener('aact-supervisor-section', onNotification)
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('aact-supervisor-section', onNotification)
      window.removeEventListener('popstate', onPopState)
    }
  }, [target, initialSection])
  const [reviewFocus, setReviewFocus] = useState<{ type: 'PROGRAM' | 'UNIT'; id: string; nonce: number } | null>(null)
  const openAttemptReview = (type: 'PROGRAM' | 'UNIT', attemptId: string) => {
    setReviewFocus({ type, id: attemptId, nonce: Date.now() })
    setMainSection('review')
  }
  const [students, setStudents] = useState<SupervisedStudent[]>([])
  const [rosterLoadError, setRosterLoadError] = useState(false)
  const rosterRequestRef = useRef(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [academicState, setAcademicState] = useState<{ admissionId: string; loading: boolean; error: string | null; preview: SupervisorAcademicPreview | null } | null>(null)
  const [academicReload, setAcademicReload] = useState(0)
  const [assessments, setAssessments] = useState<PrivateAssessment[]>([])
  const [assessmentLoadError, setAssessmentLoadError] = useState('')
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const sendAttemptRef = useRef(new Map<string, MeetingRequestAttempt>())
  const [chatText, setChatText] = useState('')
  const draftRevision = useRef(0)
  const [recording, setRecording] = useState(false)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const detailsRequestRef = useRef(0)
  const [creating, setCreating] = useState(false)
  const [assessmentForm, setAssessmentForm] = useState({
    title: '',
    description: '',
    type: 'DAILY_TEST',
    semester: 1,
    durationMin: 20,
    passScore: 60,
    questionCount: 8,
    aiGenerated: true,
    aiGradingEnabled: true,
    sourceBookIds: [] as string[],
  })

  const [rosterSemester, setRosterSemester] = useState(1)
  const [rosterPage, setRosterPage] = useState(1)
  const [assignmentRoster, setAssignmentRoster] = useState<any | null>(null)
  useEffect(() => {
    const grading=mainSection==='review'||(mainSection==='students'&&!!assignmentRoster)
    window.dispatchEvent(new CustomEvent('campus-location',{detail:grading?'grading':''}))
    return () => { window.dispatchEvent(new CustomEvent('campus-location',{detail:''})) }
  },[mainSection,assignmentRoster])
  const [rosterLoading, setRosterLoading] = useState(false)
  const [rosterStudentId, setRosterStudentId] = useState<string | null>(null)

  const selected = useMemo(() => target ? students.find(s=>s.id===target.admissionId && s.userId===target.studentId && s.programId===target.programId) || null : students.find((s) => s.id === selectedId) || students[0] || null, [students, selectedId, target])
  // A delayed completion belongs to the original conversation/draft, not
  // whichever card is now selected. Quiet roster reads use the current target.
  const rosterScope = target ? supervisorTargetQuery(target) : ''
  const currentConversation = useRef({ rosterScope, admissionId: selected?.id, revision: 0 })
  // Commit the scope before user events or async completions can act on
  // the new selection; an abandoned render must not advance its epoch.
  useLayoutEffect(() => {
    if (currentConversation.current.rosterScope !== rosterScope || currentConversation.current.admissionId !== selected?.id) {
      currentConversation.current = { rosterScope, admissionId: selected?.id, revision: currentConversation.current.revision + 1 }
    }
  }, [rosterScope, selected?.id])
  const thread = useSupervisionThread<SupervisorMessage>(selected?.id)
  const { messages, error: messageLoadError } = thread
  const newestMessageId = messages?.at(-1)?.id
  const scrollToNewest = useCallback((list: HTMLDivElement | null) => {
    if (list && newestMessageId) list.scrollTop = list.scrollHeight
  }, [newestMessageId])

  const currentAcademic = academicState?.admissionId === selected?.id ? academicState : null
  const academicPreview = currentAcademic?.preview
  const academicEnrollment = academicPreview?.enrollment
  const pctLabel = (n: number | null | undefined) => n == null ? '—' : `${Number(n.toFixed(2))}%`

  const load = async () => {
    const requestId = ++rosterRequestRef.current
    setLoading(true)
    setRosterLoadError(false)
    try {
      const d = await api<{ students: SupervisedStudent[] }>('/api/supervisor/students'+(target?'?'+supervisorTargetQuery(target):''))
      if (rosterRequestRef.current !== requestId || currentConversation.current.rosterScope !== rosterScope) return
      const list = (d.students || []).filter(s=>!target||(s.id===target.admissionId&&s.userId===target.studentId&&s.programId===target.programId))
      setStudents(list)
      setSelectedId((prev) => prev && list.some((s) => s.id === prev) ? prev : list[0]?.id || null)
    } catch (e: any) {
      if (rosterRequestRef.current !== requestId || currentConversation.current.rosterScope !== rosterScope) return
      // A rejected read cannot establish the current assignment. Clear the
      // private card and distinguish an unavailable roster from a verified empty one.
      setStudents([])
      setSelectedId(null)
      setAcademicState(null)
      setRosterLoadError(true)
      toast({ title: 'تعذر تحميل طلابك', description: e.message || 'حاول مرة أخرى', variant: 'destructive' })
    } finally {
      if (rosterRequestRef.current === requestId) setLoading(false)
    }
  }

  async function reviewThesis(id: string, fileVersion: number, action: 'READY' | 'REQUEST_FINAL_REVISION') {
    setReviewBusy(true)
    try {
      await api('/api/supervisor/thesis-decision', { method: 'POST', body: JSON.stringify({ id, fileVersion, action, note: reviewDrafts[id] || '' }) })
      setReviewDrafts(prev => ({ ...prev, [id]: '' }))
      await load()
      toast({ title: 'حُفظ قرار المراجعة' })
    } catch (e) {
      toast({ title: e instanceof Error ? e.message : 'تعذر حفظ القرار', variant: 'destructive' })
    } finally { setReviewBusy(false) }
  }

  const loadDetails = (admissionId: string) => {
    const requestId = detailsRequestRef.current + 1
    detailsRequestRef.current = requestId
    setAssessments([])
    setAssessmentLoadError('')
    return api<{ assessments: PrivateAssessment[] }>(`/api/supervisor/assessments?admissionId=${encodeURIComponent(admissionId)}`)
      .then((result) => {
        if (detailsRequestRef.current === requestId) setAssessments(result.assessments || [])
      })
      .catch((error: unknown) => {
        if (detailsRequestRef.current === requestId) setAssessmentLoadError(error instanceof Error ? error.message : 'تعذر تحميل الاختبارات الخاصة')
      })
  }

  useEffect(() => { load() }, [target?.admissionId,target?.studentId,target?.programId])
  useEffect(() => { if (selected?.id) loadDetails(selected.id) }, [selected?.id])
  useEffect(() => {
    const admissionId = selected?.id
    if (!admissionId) {
      setAcademicState(null)
      return
    }
    let active = true
    setAcademicState({ admissionId, loading: true, error: null, preview: null })
    api<{ preview: SupervisorAcademicPreview }>(target?`/api/supervisor/students?${supervisorTargetQuery(target)}&view=preview`:`/api/supervisor/students?admissionId=${encodeURIComponent(admissionId)}`)
      .then((response) => {
        if (!active) return
        if (response.preview?.previewMode !== 'SUPERVISOR_ACADEMIC_READ_ONLY' || response.preview.programId !== selected?.programId) {
          throw new Error('معاينة الطالب لا تطابق البرنامج المحدد')
        }
        setAcademicState({ admissionId, loading: false, error: null, preview: response.preview })
      })
      .catch((error: unknown) => {
        if (!active) return
        setAcademicState({ admissionId, loading: false, error: error instanceof Error ? error.message : 'تعذر تحميل المسار الأكاديمي', preview: null })
      })
    return () => { active = false }
  }, [selected?.id, selected?.programId, academicReload, target])
  useEffect(() => { setAssignmentRoster(null); setRosterStudentId(null); setRosterPage(1) }, [selected?.programId])

  const refreshRosterQuietly = async () => {
    if (currentConversation.current.rosterScope !== rosterScope) return
    const scopeRevision = currentConversation.current.revision
    const requestId = ++rosterRequestRef.current
    try {
      const d = await api<{ students: SupervisedStudent[] }>('/api/supervisor/students'+(target?'?'+supervisorTargetQuery(target):''))
      if (rosterRequestRef.current !== requestId || currentConversation.current.rosterScope !== rosterScope || currentConversation.current.revision !== scopeRevision) return
      const list = (d.students || []).filter(s=>!target||(s.id===target.admissionId&&s.userId===target.studentId&&s.programId===target.programId))
      setStudents(list)
      setSelectedId((prev) => prev && list.some((s) => s.id === prev) ? prev : list[0]?.id || null)
    } catch (error: any) {
      if (rosterRequestRef.current !== requestId || currentConversation.current.rosterScope !== rosterScope || currentConversation.current.revision !== scopeRevision) return
      // The roster endpoint explicitly distinguishes a changed supervision
      // context (including a coded 503) from a transient transport failure.
      if ([401, 403, 404].includes(error?.status) || error?.code === 'SUPERVISOR_SCOPE_CHANGED') {
        currentConversation.current = { ...currentConversation.current, admissionId: undefined, revision: currentConversation.current.revision + 1 }
        detailsRequestRef.current++
        setStudents([])
        setSelectedId(null)
        setAcademicState(null)
        setAssessments([])
        setAssignmentRoster(null)
        setRosterStudentId(null)
        setRosterLoadError(true)
      }
      // Generic network/server failures leave the last verified roster visible.
    } finally {
      if (rosterRequestRef.current === requestId && currentConversation.current.rosterScope === rosterScope) setLoading(false)
    }
  }

  const sendMessage = async (payload?: { mode?: 'TEXT' | 'VOICE'; audioData?: string; audioMime?: string; content?: string }) => {
    if (!selected || sendingRef.current || currentConversation.current.admissionId !== selected.id || currentConversation.current.rosterScope !== rosterScope) return
    const content = (payload?.content ?? chatText).trim()
    if (!content && !payload?.audioData) return
    const targetAdmissionId = selected.id
    const conversationRevision = currentConversation.current.revision
    const sentDraftRevision = draftRevision.current
    const isCurrentConversation = () => currentConversation.current.revision === conversationRevision && currentConversation.current.rosterScope === rosterScope && currentConversation.current.admissionId === targetAdmissionId
    const mode = payload?.mode || 'TEXT'
    const isVoice = mode === 'VOICE' || !!payload?.audioData
    const nextAttempt = channelMessageAttempt(null, {
      action: SUPERVISION_MESSAGE_ACTION,
      admissionId: targetAdmissionId,
      scope: 'SUPERVISION',
      mode,
      content: content || 'ملاحظة صوتية',
      audioData: payload?.audioData || null,
      audioMime: payload?.audioMime || null,
    })
    const attempt = isVoice ? nextAttempt : sendAttemptRef.current.get(nextAttempt.payload) ?? nextAttempt
    if (!isVoice) sendAttemptRef.current.set(attempt.payload, attempt)
    const requestKey = attempt.key
    const finishConfirmed = async () => {
      if (!isVoice) sendAttemptRef.current.delete(attempt.payload)
      if (!isCurrentConversation()) return false
      if (!isVoice) setChatText(previous => draftRevision.current === sentDraftRevision && previous === chatText ? '' : previous)
      thread.refresh()
      await refreshRosterQuietly()
      return isCurrentConversation()
    }
    sendingRef.current = true
    setSending(true)
    try {
      const response = await api<{ ok?: boolean; message?: SupervisorMessage }>('/api/supervisor/messages', {
        method: 'POST',
        retry: false,
        body: JSON.stringify({
          admissionId: targetAdmissionId,
          content,
          mode,
          audioData: payload?.audioData,
          audioMime: payload?.audioMime,
          requestKey,
        }),
      })
      if (response?.ok !== true || !response.message?.id) throw Error('لم يصل إقرار رسمي بحفظ الرسالة')
      await finishConfirmed()
    } catch (e: any) {
      const temporarilyRejected = e?.status === 425 || e?.status === 429
      // A server rejection/throttle is not a saved message or permission to
      // probe/retry. Keep the exact text attempt for a later explicit retry.
      if (temporarilyRejected) {
        if (isCurrentConversation()) toast({ title: 'رفض الخادم طلب الإرسال مؤقتًا',
          description: 'انتظر قبل المحاولة مجددًا. لا يوجد إقرار بحفظ الرسالة، ولم يُعَد إرسالها أو التحقق منها تلقائيًا.',
          variant: 'destructive' })
        return
      }
      const uncertain = !e?.status || e.status === 408 || e.status >= 500
      if ([400, 401, 403, 404, 409].includes(e?.status)) {
        if (!isVoice) sendAttemptRef.current.delete(attempt.payload)
      } else if (uncertain) {
        try {
          const qs = new URLSearchParams({ admissionId: targetAdmissionId, scope: 'SUPERVISION', requestKey })
          const check = await api<{ verifiedMessageId?: string; matchedMessage?: SupervisorMessage | null }>(
            '/api/supervisor/messages?' + qs.toString(),
            { retry: false },
          )
          if (check.matchedMessage && check.verifiedMessageId && check.matchedMessage.id === check.verifiedMessageId) {
            if (await finishConfirmed()) toast({
              title: 'تم التحقق من حفظ الرسالة في السجل الرسمي',
              description: 'تبيّن بعد التحقق من المعرّف الرسمي أن الرسالة وصلت بالفعل؛ لم يُكرَّر الإرسال.',
            })
            return
          }
        } catch {
          // Keep draft and retry key intact when official verification is unreachable.
        }
      }
      if (!isCurrentConversation()) return
      toast({ title: uncertain ? 'نتيجة إرسال الرسالة غير مؤكدة' : 'تعذر إرسال الرسالة',
        description: uncertain ? (isVoice ? 'حدّث المحادثة للتحقق من التسجيل قبل إعادة إرساله.' : 'تحقق من المحادثة؛ إعادة نفس النص إلى نفس الطالب تستخدم معرّف الطلب السابق.') : e.message,
        variant: 'destructive' })
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const startRecording = async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        toast({ title: 'التسجيل غير مدعوم', description: 'متصفحك لا يدعم تسجيل الصوت المباشر. استخدم الكتابة حالياً.', variant: 'destructive' })
        return
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      mediaStreamRef.current = stream
      chunksRef.current = []
      const rec = new MediaRecorder(stream)
      mediaRecorderRef.current = rec
      rec.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data) }
      rec.onstop = async () => {
        try {
          const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' })
          const { data, mime } = await fileBlobToBase64(blob)
          await sendMessage({ mode: 'VOICE', audioData: data, audioMime: mime, content: 'ملاحظة صوتية من المشرف' })
        } catch (e: any) {
          toast({ title: 'تعذر إرسال التسجيل', description: e.message, variant: 'destructive' })
        } finally {
          mediaStreamRef.current?.getTracks().forEach((t) => t.stop())
          mediaStreamRef.current = null
        }
      }
      rec.start()
      setRecording(true)
    } catch (e: any) {
      toast({ title: 'لم يتم فتح الميكروفون', description: e.message || 'تحقق من صلاحيات المتصفح', variant: 'destructive' })
    }
  }

  const stopRecording = () => {
    setRecording(false)
    try { mediaRecorderRef.current?.stop() } catch (error) { console.warn('Failed to stop supervisor recording.', error) }
  }

  const createAssessment = async () => {
    if (!selected) return
    setCreating(true)
    try {
      await api('/api/supervisor/assessments', {
        method: 'POST',
        body: JSON.stringify({ admissionId: selected.id, ...assessmentForm }),
      })
      toast({ title: 'تم نشر الاختبار للطالب', description: assessmentForm.aiGenerated ? 'تم توليد الأسئلة من كتب الطالب وبنك المعرفة.' : 'تم إنشاء الاختبار.' })
      setAssessmentForm((f) => ({ ...f, title: '', description: '' }))
      await loadDetails(selected.id)
      await load()
    } catch (e: any) {
      toast({ title: 'تعذر إنشاء الاختبار', description: e.message, variant: 'destructive' })
    } finally {
      setCreating(false)
    }
  }

  const loadAssignmentRoster = async (programId: string, semester: number, page: number) => {
    if(target)return
    setRosterLoading(true)
    try {
      const data = await api<any>(`/api/supervisor/assignments?mode=roster&programId=${encodeURIComponent(programId)}&semester=${semester}&page=${page}`)
      setAssignmentRoster(data)
      setRosterStudentId(null)
    } catch (e: any) {
      toast({ title: 'تعذر تحميل واجبات الفصل', description: e.message || 'حاول مرة أخرى', variant: 'destructive' })
    } finally {
      setRosterLoading(false)
    }
  }
  const [gradingDetail, setGradingDetail] = useState<any | null>(null)
  const [gradingScore, setGradingScore] = useState('')
  const [gradingFeedback, setGradingFeedback] = useState('')
  const [gradingDraft, setGradingDraft] = useState<any | null>(null)
  const [sourceReviewed, setSourceReviewed] = useState(false)
  const [sourceReviewRequired, setSourceReviewRequired] = useState(false)
  const [gradingLoading, setGradingLoading] = useState(false)
  const [gradingAnalyzing, setGradingAnalyzing] = useState(false)
  const [gradingSaving, setGradingSaving] = useState(false)

  const openAssignmentGrading = async (submissionId: string) => {
    setGradingLoading(true)
    setGradingDraft(null)
    setSourceReviewed(false)
    setSourceReviewRequired(false)
    try {
      const d = await api<{ detail: any }>(`/api/supervisor/assignments?submissionId=${submissionId}`)
      setGradingDetail(d.detail)
      setGradingScore(d.detail.score != null ? String(d.detail.score) : '')
      setGradingFeedback(d.detail.feedback || '')
    } catch (e: any) {
      toast({ title: 'تعذر فتح التسليم', description: e.message || 'حاول مرة أخرى', variant: 'destructive' })
    } finally {
      setGradingLoading(false)
    }
  }

  const analyzeAssignmentGrading = async () => {
    if (!gradingDetail) return
    setGradingAnalyzing(true)
    try {
      const d = await api<any>('/api/supervisor/assignments', { method: 'POST', body: JSON.stringify({ action: 'analyze', submissionId: gradingDetail.submissionId }) })
      setGradingDraft(d)
      setSourceReviewRequired((previous) => previous || d.provenance?.referenceWarning === 'REFERENCE_UNREADABLE' || d.provenance?.citationReviewRequired === true || d.provenance?.attachmentReviewRequired === true)
      setSourceReviewed(false)
      setGradingScore(String(d.draft.score))
      setGradingFeedback(d.draft.feedback)
      toast({ title: 'تم التحليل بالذكاء', description: 'عُبئت الدرجة والملاحظة كمسودة — راجعها وعدّلها قبل الاعتماد.' })
    } catch (e: any) {
      toast({ title: 'تعذر التحليل بالذكاء', description: e.message || 'صحّح يدوياً من الملف الأصلي', variant: 'destructive' })
    } finally {
      setGradingAnalyzing(false)
    }
  }

  const submitSupervisorGrading = async (status: 'GRADED' | 'NEEDS_REVISION') => {
    if (!gradingDetail) return
    const parsedScore = gradingScore.trim() === '' ? null : Number(gradingScore)
    if (parsedScore == null ? status === 'GRADED' : !Number.isFinite(parsedScore) || parsedScore < 0 || parsedScore > gradingDetail.assignmentPoints) {
      toast({ title: 'درجة غير صالحة', description: `أدخل درجة بين 0 و ${gradingDetail.assignmentPoints}.`, variant: 'destructive' })
      return
    }
    if (status === 'NEEDS_REVISION' && gradingFeedback.trim().length < 8) {
      toast({ title: 'ملاحظة التعديل مطلوبة', description: 'اكتب سبباً واضحاً للطالب قبل طلب التعديل.', variant: 'destructive' })
      return
    }
    if (status === 'GRADED' && sourceReviewRequired && !sourceReviewed) {
      toast({ title: 'راجع المرجع الأصلي أولاً', description: 'أكد مراجعة صفحات المصدر الأصلي قبل اعتماد الدرجة.', variant: 'destructive' })
      return
    }
    setGradingSaving(true)
    try {
      await api('/api/supervisor/assignments', { method: 'POST', body: JSON.stringify({ action: 'grade', submissionId: gradingDetail.submissionId, expectedSubmittedAt: gradingDetail.submittedAt, score: parsedScore, feedback: gradingFeedback.trim(), status, sourceReviewed }) })
      toast({ title: status === 'GRADED' ? 'تم اعتماد التصحيح' : 'تم طلب تعديل الواجب' })
      setGradingDetail(null)
      setGradingDraft(null)
      await load()
    } catch (e: any) {
      if (e?.code === 'SOURCE_REVIEW_REQUIRED' || /راجع صفحات المصدر|تأكيد المشرف|تعذر التحقق/.test(String(e?.message || ''))) {
        setSourceReviewRequired(true)
        setSourceReviewed(false)
      }
      toast({ title: 'تعذر حفظ التصحيح', description: e.message || 'حاول مرة أخرى', variant: 'destructive' })
    } finally {
      setGradingSaving(false)
    }
  }

  const aiGradeAttempt = async (attemptId: string) => {
    if (!selected) return
    setCreating(true)
    try {
      await api('/api/supervisor/assessments', { method: 'POST', body: JSON.stringify({ action: 'ai-grade-attempt', attemptId }) })
      toast({ title: 'تم التصحيح بالذكاء', description: 'تم تحديث درجة الطالب وملاحظات القصور.' })
      await loadDetails(selected.id)
      await load()
    } catch (e: any) {
      toast({ title: 'تعذر التصحيح الآلي', description: e.message, variant: 'destructive' })
    } finally {
      setCreating(false)
    }
  }

  const toggleBook = (id: string) => {
    setAssessmentForm((f) => ({
      ...f,
      sourceBookIds: f.sourceBookIds.includes(id) ? f.sourceBookIds.filter((x) => x !== id) : [...f.sourceBookIds, id],
    }))
  }

  return (
    <div className="aact-fade-in mx-auto w-full min-w-0 max-w-7xl overflow-x-hidden px-3 py-5 sm:px-4 sm:py-10">
      <div className="mb-6 rounded-3xl border border-[#c9a227]/40 bg-[#0f2b46] p-6 text-[#f5f0e1] shadow">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <Badge className="mb-2 bg-[#c9a227] text-[#0f2b46] hover:bg-[#c9a227]">بوابة المشرف البشري</Badge>
            <h1 className="text-2xl font-black">مركز الإشراف الأكاديمي والمتابعة</h1>
            <p className="mt-2 text-sm font-bold leading-7 text-[#d7e0ea]">تواصل مع الطالب، راقب امتحاناته وواجباته، وأنشئ اختبارات خاصة مدعومة بالذكاء من كتب الطالب.</p>
          </div>
          <Button onClick={load} variant="outline" className="border-[#e0b83a] bg-transparent font-black text-[#e0b83a] hover:bg-white/10">
            {loading ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <RefreshCcw className="ml-2 h-4 w-4" />} تحديث
          </Button>
        </div>
      </div>

      <div className="mb-5 flex flex-wrap gap-2" dir="rtl">
        {([
          { key: 'students', label: 'طلابي والمتابعة' },
          { key: 'lectures', label: 'محاضراتي' },
          { key: 'content', label: 'المحتوى والوحدات' },
          { key: 'learning-plans', label: 'الخطط والدفعات الدراسية' },
          { key: 'review', label: 'مراجعة الدرجات والالتماسات' },
        ] as const).filter(s=>!target||s.key==='students'||s.key==='review').map((s) => (
          <button
            key={s.key}
            type="button"
            aria-pressed={mainSection === s.key}
            onClick={() => setMainSection(s.key)}
            className={`rounded-2xl px-4 py-2 text-xs font-black transition ${mainSection === s.key ? 'bg-[#0f2b46] text-[#e0b83a] shadow' : 'border border-slate-200 bg-white text-slate-600 hover:border-[#c9a227]/60'}`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {mainSection === 'students' && (<>
      {!target && <>
      <OwnCohortSupervision />
      <AssignedResearchReviews />
      <AssignedDefenseSessions />
      <SupervisorFollowUpBoard onOpenStudent={(userId, admissionId) => {
        const match = students.find((s) => (userId && s.userId === userId) || (admissionId && s.id === admissionId))
        if (match) setSelectedId(match.id)
        window.setTimeout(() => document.getElementById('supervisor-student-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80)
      }} />
      </>}

      {loading ? (
        <div className="flex h-60 items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" /></div>
      ) : rosterLoadError ? (
        <Card className="border-red-200"><CardContent className="space-y-3 p-6 text-center text-sm font-bold text-red-800" role="alert">
          <p>تعذر التحقق من قائمة طلابك الحالية. أعد المحاولة لتحميل القائمة من السجل الرسمي.</p>
          <Button variant="outline" onClick={load}>إعادة المحاولة</Button>
        </CardContent></Card>
      ) : students.length === 0 ? (
        <Card className="border-dashed"><CardContent className="p-8 text-center text-sm font-bold leading-7 text-slate-500">لا يوجد طلاب معيّنون لك بشكل مباشر في طلبات الالتحاق. لمتابعة تكليف دفعة، افتح «عرض دفعاتي بصفة مشرف» أعلاه.</CardContent></Card>
      ) : (
        <div className="grid w-full min-w-0 gap-4 lg:grid-cols-[minmax(0,310px)_minmax(0,1fr)]">
          <aside className="min-w-0 space-y-3">
            <Card className="border-[#0f2b46]/10"><CardContent className="p-4">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-black text-[#0f2b46]"><Users2 className="h-4 w-4 text-[#a8841a]" /> الطلاب تحت الإشراف ({students.length})</h2>
              <div className="space-y-2">
                {students.map((s) => (
                  <button key={s.id} onClick={() => setSelectedId(s.id)} className={`w-full rounded-2xl border p-3 text-right transition ${selected?.id === s.id ? 'border-[#c9a227] bg-[#fffaf0]' : 'border-slate-100 bg-white hover:border-[#c9a227]/50'}`}>
                    <p className="text-sm font-black text-[#0f2b46]">{s.fullName}</p>
                    <p className="mt-1 line-clamp-1 text-[11px] font-bold text-slate-500">{s.programTitle}</p>
                    <div className="mt-2 flex flex-wrap gap-1">
                      <Badge variant="outline" className="text-[9px] font-black">{s.statusLabel}</Badge>
                      <Badge className="bg-emerald-50 text-[9px] font-black text-emerald-700 hover:bg-emerald-50">{s.metrics.avgScore ?? '—'}%</Badge>
                    </div>
                  </button>
                ))}
              </div>
            </CardContent></Card>
          </aside>

          {selected && (
            <main id="supervisor-student-card" className="min-w-0 w-full max-w-full scroll-mt-4 space-y-5 overflow-x-hidden">
              <Card className="border-[#0f2b46]/10"><CardContent className="p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <h2 className="text-xl font-black text-[#0f2b46]">{selected.fullName}</h2>
                    <p className="mt-1 min-w-0 break-words text-xs font-bold text-slate-500">{selected.programTitle} — <span dir="ltr" className="inline-block max-w-full break-all align-top">{selected.reference}</span></p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{supervisionModeLabel[selected.supervisionMode || 'AI'] || selected.supervisionMode}</Badge>
                      <Badge variant="outline">{selected.statusLabel}</Badge>
                      <Badge className="bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]">مهلة البحث: {selected.thesisDeadline ? dateAr(selected.thesisDeadline) : 'غير محددة'}</Badge>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center text-xs font-bold sm:min-w-[320px]">
                    <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xl font-black text-[#0f2b46]">{selected.metrics.avgScore ?? '—'}%</p><p className="text-slate-500">متوسط الاختبارات</p></div>
                    <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xl font-black text-[#0f2b46]">{selected.metrics.booksCount}</p><p className="text-slate-500">كتب</p></div>
                    <div className="rounded-2xl bg-slate-50 p-3"><p className="text-xl font-black text-[#0f2b46]">{selected.metrics.privateAssessmentsCount}</p><p className="text-slate-500">اختبارات خاصة</p></div>
                  </div>
                </div>
              </CardContent></Card>

              <Tabs key={selected.id} defaultValue="academic" dir="rtl" className="w-full min-w-0 space-y-4">
                <TabsList className="flex h-auto w-full min-w-0 flex-wrap gap-1 bg-slate-100 p-1">
                  <TabsTrigger value="academic" className="text-[11px] font-black"><GraduationCap className="ml-1 h-3.5 w-3.5" /> المسار الأكاديمي</TabsTrigger>
                  <TabsTrigger value="overview" className="text-[11px] font-black"><BarChart3 className="ml-1 h-3.5 w-3.5" /> متابعة عامة</TabsTrigger>
                  <TabsTrigger value="chat" className="text-[11px] font-black"><MessageCircle className="ml-1 h-3.5 w-3.5" /> محادثة الطالب</TabsTrigger>
                  <TabsTrigger value="exams" className="text-[11px] font-black"><ClipboardCheck className="ml-1 h-3.5 w-3.5" /> اختبارات وواجبات</TabsTrigger>
                  <TabsTrigger value="private" className="text-[11px] font-black"><Sparkles className="ml-1 h-3.5 w-3.5" /> اختبار خاص</TabsTrigger>
                  {!target && <TabsTrigger value="lectures" className="text-[11px] font-black"><Video className="ml-1 h-3.5 w-3.5" /> محاضراتي</TabsTrigger>}
                  <TabsTrigger value="thesis" className="text-[11px] font-black"><FileText className="ml-1 h-3.5 w-3.5" /> بحث ومناقشة</TabsTrigger>
                </TabsList>

                <TabsContent value="academic" className="w-full min-w-0 space-y-4">
                  <Card className="w-full min-w-0 overflow-hidden border-[#c9a227]/30">
                    <CardContent className="min-w-0 space-y-4 p-3 sm:p-5">
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-base font-black text-[#0f2b46]">بطاقة المسار الأكاديمي — {selected.fullName}</h3>
                          <p className="text-xs font-bold text-slate-500">قراءة فقط، من محرك المعدل ومتابعة الفصول المستخدم في الإدارة، ولبرنامج إشرافك فقط.</p>
                        </div>
                        <Button size="sm" variant="outline" disabled={currentAcademic?.loading} onClick={() => setAcademicReload((n) => n + 1)}>
                          {currentAcademic?.loading ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <RefreshCcw className="ml-1 h-4 w-4" />}
                          تحديث البطاقة
                        </Button>
                      </div>
                      {!currentAcademic || currentAcademic.loading ? (
                        <div role="status" className="flex items-center gap-2 rounded-xl bg-slate-50 p-4 text-sm font-bold text-slate-600">
                          <Loader2 className="h-4 w-4 animate-spin" /> جارٍ تحميل سجل الطالب الأكاديمي...
                        </div>
                      ) : currentAcademic.error ? (
                        <div role="alert" className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-800">
                          <p>تعذر تحميل بطاقة المسار: {currentAcademic.error}</p>
                          <Button variant="outline" size="sm" onClick={() => setAcademicReload((n) => n + 1)}>إعادة المحاولة</Button>
                        </div>
                      ) : !academicEnrollment ? (
                        <p className="rounded-xl bg-slate-50 p-4 text-sm font-bold text-slate-600">هذا الطالب معيّن للإشراف، لكن لا يوجد تسجيل دراسي مرتبط بهذا البرنامج حتى الآن.</p>
                      ) : (
                        <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <Badge className="bg-[#0f2b46] text-white">{academicEnrollment.programTitle}</Badge>
                            <Badge variant="outline">{academicEnrollment.status === 'COMPLETED' ? 'مكتمل' : academicEnrollment.status === 'EXPIRED' ? 'منتهية المدة' : academicEnrollment.status === 'ACTIVE' ? 'نشط' : academicEnrollment.status}</Badge>
                            {academicEnrollment.daysLeft != null && (
                              <Badge className={academicEnrollment.daysLeft <= 0 ? 'bg-red-100 text-red-800' : 'bg-blue-100 text-blue-800'}>
                                {academicEnrollment.daysLeft > 0 ? 'أيام متبقية: ' + academicEnrollment.daysLeft : 'انتهت المدة المقررة'}
                              </Badge>
                            )}
                          </div>
                          <div className="grid min-w-0 grid-cols-2 gap-2 md:grid-cols-4">
                            {[
                              { label: 'وحدات مكتملة', value: (academicPreview?.counts?.unitsCompleted ?? 0) + ' / ' + (academicPreview?.counts?.unitsTotal ?? 0) },
                              { label: 'اختبارات وحدات ناجحة', value: (academicPreview?.counts?.unitExamsPassed ?? 0) + ' / ' + (academicPreview?.counts?.unitExamsTotal ?? 0) },
                              { label: 'واجبات مسلّمة', value: (academicPreview?.counts?.assignmentsSubmitted ?? 0) + ' / ' + (academicPreview?.counts?.assignmentsTotal ?? 0) },
                              { label: 'امتحانات برنامج ناجحة', value: (academicPreview?.counts?.programExamsPassed ?? 0) + ' / ' + (academicPreview?.counts?.programExamsTotal ?? 0) },
                            ].map((metric) => (
                              <div key={metric.label} className="min-w-0 rounded-xl bg-slate-50 p-3 text-center">
                                <p className="text-lg font-black text-[#0f2b46]">{metric.value}</p>
                                <p className="text-[11px] font-bold text-slate-600">{metric.label}</p>
                              </div>
                            ))}
                          </div>
                          <div className="rounded-xl bg-[#fff8e6] p-3 text-xs font-bold leading-6 text-[#0f2b46]">
                            <p>المحصّل من كامل البرنامج حتى الآن: {pctLabel(academicPreview?.cumulative?.earnedScore)}</p>
                            <p>الدرجة الرسمية النهائية: {academicPreview?.cumulative?.score == null ? 'غير معتمدة بعد' : pctLabel(academicPreview.cumulative.score)}</p>
                            {academicPreview?.cumulative?.components?.length ? (
                              <div className="mt-2 grid min-w-0 gap-2 sm:grid-cols-2">
                                {academicPreview.cumulative.components.map((component) => (
                                  <div key={component.key} className="min-w-0 rounded-lg bg-white p-2">
                                    {component.label} — الوزن {component.weight}% — {component.exempt ? 'معفى' : component.score == null ? 'لم يكتمل' : pctLabel(component.score)}
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                          <SemesterTrackingCard tracking={academicPreview?.tracking} />
                          <details className="min-w-0 rounded-xl border border-slate-200 p-3">
                            <summary className="cursor-pointer text-sm font-black text-[#0f2b46]">الوحدات بالتفصيل ({academicPreview?.units.length ?? 0})</summary>
                            <div className="mt-3 space-y-2">
                              {(academicPreview?.units ?? []).map((unit) => (
                                <div key={unit.id} className="min-w-0 rounded-lg bg-slate-50 p-2 text-xs">
                                  <p className="font-black">{unit.title} — الفصل {unit.semester}</p>
                                  <p className="text-slate-600">
                                    {unit.state === 'COMPLETED' ? 'مكتملة' : unit.state === 'IN_PROGRESS' ? 'قيد الدراسة' : 'لم تبدأ'}
                                    {' · '}اختبار الوحدة: {unit.examTitle || 'غير مرتبط'}
                                    {' · '}أفضل درجة: {pctLabel(unit.bestScore)}
                                    {' · '}محاولات: {unit.attemptsCount}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </details>
                          <details className="min-w-0 rounded-xl border border-slate-200 p-3">
                            <summary className="cursor-pointer text-sm font-black text-[#0f2b46]">امتحانات البرنامج والواجبات</summary>
                            <div className="mt-3 space-y-2">
                              {(academicPreview?.programExams ?? []).map((exam) => (
                                <p key={exam.id} className="rounded-lg bg-slate-50 p-2 text-xs font-bold">
                                  {exam.title} — فصل {exam.semester} — {exam.passed ? 'ناجح' : exam.submitted ? 'قُدّم ولم يُجتز' : 'لم يُقدَّم'}
                                </p>
                              ))}
                              {(academicPreview?.assignments ?? []).map((assignment) => (
                                <p key={assignment.id} className="rounded-lg bg-slate-50 p-2 text-xs font-bold">
                                  {assignment.title} — فصل {assignment.semester} — {assignment.submitted ? 'مسلّم' : 'غير مسلّم'} — الدرجة: {assignment.score ?? '—'}
                                </p>
                              ))}
                              {!academicPreview?.programExams.length && !academicPreview?.assignments.length && (
                                <p className="text-xs text-slate-500">لا توجد امتحانات برنامج أو واجبات منشورة.</p>
                              )}
                            </div>
                          </details>
                          <details className="min-w-0 rounded-xl border border-amber-200 p-3">
                            <summary className="cursor-pointer text-sm font-black text-amber-900">{academicEnrollment.status === 'EXPIRED' ? 'متطلبات لم تكتمل عند انتهاء التسجيل' : 'ما تبقّى على الطالب'}</summary>
                            <div className="mt-3 space-y-2 text-xs font-bold leading-6 text-slate-700">
                              {[
                                ['وحدات غير مكتملة', academicPreview?.remaining?.unitsNotCompleted],
                                ['اختبارات وحدات لم تُجتز', academicPreview?.remaining?.unitExamsNotPassed],
                                ['واجبات لم تُسلّم', academicPreview?.remaining?.assignmentsNotSubmitted],
                                ['امتحانات برنامج لم تُجتز', academicPreview?.remaining?.programExamsNotPassed],
                                ['مكوّنات التقييم الناقصة', academicPreview?.remaining?.gradeMissing],
                              ].filter((item) => (item[1] as string[] | undefined)?.length).map(([label, items]) => (
                                <p key={label as string}>{label}: {(items as string[]).join('، ')}</p>
                              ))}
                              {academicPreview?.remaining?.thesisPending && <p>بحث التخرج أو المناقشة لم يكتمل.</p>}
                              {academicEnrollment.status === 'EXPIRED' && <p className="text-amber-800">السجل مغلق لانتهاء المدة، ولا يمنح العرض أي حق في تعديل الدرجة أو إعادة فتحه.</p>}
                            </div>
                          </details>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </TabsContent>

                <TabsContent value="overview" className="space-y-4">
                  <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
                    <Card><CardContent className="p-4 text-center"><GraduationCap className="mx-auto mb-2 h-5 w-5 text-[#a8841a]" /><p className="text-2xl font-black text-[#0f2b46]">{selected.metrics.attemptsCount}</p><p className="text-xs font-bold text-slate-500">محاولات مسلّمة</p></CardContent></Card>
                    <Card><CardContent className="p-4 text-center"><ClipboardCheck className="mx-auto mb-2 h-5 w-5 text-[#a8841a]" /><p className="text-2xl font-black text-[#0f2b46]">{selected.metrics.pendingProgramExamsCount ?? 0}/{selected.metrics.availableProgramExamsCount ?? 0}</p><p className="text-xs font-bold text-slate-500">امتحانات غير مسلّمة</p></CardContent></Card>
                    <Card><CardContent className="p-4 text-center"><BookOpen className="mx-auto mb-2 h-5 w-5 text-[#a8841a]" /><p className="text-2xl font-black text-[#0f2b46]">{selected.metrics.pendingUnitExamsCount ?? 0}/{selected.metrics.availableUnitExamsCount ?? 0}</p><p className="text-xs font-bold text-slate-500">اختبارات يومية غير مسلّمة</p></CardContent></Card>
                    <Card><CardContent className="p-4 text-center"><AlertTriangle className="mx-auto mb-2 h-5 w-5 text-amber-600" /><p className="text-2xl font-black text-[#0f2b46]">{selected.metrics.failedCount}</p><p className="text-xs font-bold text-slate-500">محاولات ضعيفة</p></CardContent></Card>
                    <Card><CardContent className="p-4 text-center"><Brain className="mx-auto mb-2 h-5 w-5 text-[#a8841a]" /><p className="text-2xl font-black text-[#0f2b46]">{selected.metrics.knowledgeCount}</p><p className="text-xs font-bold text-slate-500">عناصر معرفة</p></CardContent></Card>
                    <Card><CardContent className="p-4 text-center"><CheckCircle2 className="mx-auto mb-2 h-5 w-5 text-emerald-600" /><p className="text-2xl font-black text-[#0f2b46]">{selected.metrics.assignmentsGraded}/{selected.metrics.availableAssignmentsCount ?? selected.metrics.assignmentsCount}</p><p className="text-xs font-bold text-slate-500">واجبات مصححة</p></CardContent></Card>
                  </div>
                  <Card><CardContent className="p-5">
                    <h3 className="mb-3 text-base font-black text-[#0f2b46]">نقاط تحتاج متابعة</h3>
                    {selected.weakSignals.length ? (
                      <div className="grid gap-2 md:grid-cols-2">
                        {selected.weakSignals.map((w, i) => (
                          <div key={i} className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-900">
                            <p className="font-black text-[#0f2b46]">{w.examTitle || 'امتحان'}</p>
                            <p>{w.question}</p>
                            <p className="mt-1 text-[11px] text-slate-500">{w.sourceBookTitle || 'مصدر غير محدد'} — {w.skill || 'مهارة غير محددة'} — {w.score}/{w.max}</p>
                          </div>
                        ))}
                      </div>
                    ) : <p className="rounded-2xl bg-slate-50 p-4 text-sm font-bold text-slate-500">لا توجد إشارات ضعف واضحة من الاختبارات الحالية.</p>}
                  </CardContent></Card>
                </TabsContent>

                <TabsContent value="chat" className="space-y-3">
                  {messageLoadError && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-bold text-red-700">تعذر تحميل الرسائل: {messageLoadError}<Button size="sm" variant="outline" onClick={thread.refresh}>إعادة المحاولة</Button></div>}
                  <SupervisorLiveVoiceCall admissionId={selected.id} role="SUPERVISOR" title="مكالمة صوتية حية مع الطالب" />
                  <Card><CardContent className="p-5">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <h3 className="text-base font-black text-[#0f2b46]"><Headphones className="ml-1 inline h-4 w-4 text-[#a8841a]" /> محادثة مباشرة مع الطالب كتابةً وصوتاً</h3>
                      {!messages && !messageLoadError && <Loader2 className="h-4 w-4 animate-spin text-[#c9a227]" />}
                    </div>
                    {thread.canLoadOlder && <Button className="mb-2" variant="outline" onClick={thread.loadOlder} disabled={thread.loadingOlder}>عرض الرسائل الأقدم</Button>}
                    <div ref={scrollToNewest} className="max-h-[430px] space-y-2 overflow-y-auto rounded-2xl bg-slate-50 p-3">
                      {!messages ? null : messages.length ? messages.map((m) => {
                        const mine = m.senderRole === 'SUPERVISOR' || m.senderRole === 'ADMIN'
                        return (
                          <div key={m.id} className={`flex ${mine ? 'justify-start' : 'justify-end'}`}>
                            <div className={`max-w-[85%] break-words rounded-2xl p-3 text-xs font-bold leading-6 shadow-sm ${mine ? 'bg-[#0f2b46] text-[#f5f0e1]' : 'bg-white text-[#0f2b46]'}`}>
                              <p className="mb-1 text-[10px] opacity-70">{mine ? 'أنت/المشرف' : 'الطالب'} — {dateAr(m.createdAt)}</p>
                              <p>{m.content}</p>
                              <SupervisionAttachment message={m}/>
                              {m.audioData && <audio className="mt-2 w-full" controls src={audioSrc(m)} />}
                            </div>
                          </div>
                        )
                      }) : <p className="p-8 text-center text-sm font-bold text-slate-500">لا توجد محادثات بعد. ابدأ رسالة متابعة للطالب.</p>}
                    </div>
                    {fileConversationAvailable(selected)&&selected.userId&&<SupervisionUpload key={selected.id+":"+selected.userId}
                      admission={selected.id} recipient={selected.userId} refresh={thread.refresh}/>}
                    <div className="mt-3 grid gap-2 md:grid-cols-[1fr_auto]">
                      <Textarea rows={2} value={chatText} onChange={(e) => { draftRevision.current++; setChatText(e.target.value) }} placeholder="اكتب ملاحظة للطالب: راجع السؤال الثالث، أو وضّح نقطة المنهجية..." />
                      <div className="flex gap-2 md:flex-col">
                        <Button onClick={() => sendMessage()} disabled={sending || !chatText.trim()} className="bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]"><Send className="ml-1 h-4 w-4" /> إرسال</Button>
                        <Button onClick={recording ? stopRecording : startRecording} disabled={sending} variant="outline" className={recording ? 'border-red-300 font-black text-red-600' : 'font-black'}>{recording ? <Square className="ml-1 h-4 w-4" /> : <Mic className="ml-1 h-4 w-4" />} {recording ? 'إيقاف' : 'صوت'}</Button>
                      </div>
                    </div>
                  </CardContent></Card>
                </TabsContent>

                <TabsContent value="exams" className="space-y-4">
                  {assessmentLoadError && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-bold text-red-700">تعذر تحميل الاختبارات الخاصة: {assessmentLoadError}<Button size="sm" variant="outline" onClick={() => void loadDetails(selected.id)}>إعادة المحاولة</Button></div>}
                  <Card><CardContent className="p-5">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-base font-black text-[#0f2b46]">امتحانات الطالب المولدة/المعتمدة</h3>
                      <Badge className="bg-[#fffaf0] text-[#8a6614] hover:bg-[#fffaf0]">غير مسلّمة: {selected.metrics.pendingProgramExamsCount ?? 0}</Badge>
                    </div>
                    {selected.availableProgramExams?.length ? <div className="space-y-3">{selected.availableProgramExams.map((exam) => {
                      const weak = selected.attempts.find((a) => a.examId === exam.id)?.weakAnswers || []
                      const score = exam.finalScore ?? exam.score
                      return (
                        <div key={exam.id} className={`rounded-2xl border p-4 shadow-sm ${exam.submitted ? 'border-slate-100 bg-white' : exam.studentAvailable ? 'border-amber-200 bg-amber-50/70' : 'border-slate-200 bg-slate-50'}`}>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h4 className="font-black text-[#0f2b46]">{exam.title}</h4>
                            {exam.submitted ? (
                              <Badge className={(score ?? 0) >= exam.passScore ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>مسلّم — {score ?? '—'}%</Badge>
                            ) : exam.studentAvailable ? (
                              <Badge className="bg-red-100 text-red-700 hover:bg-red-100">لم يسلّم بعد</Badge>
                            ) : (
                              <Badge className="bg-slate-100 text-slate-600 hover:bg-slate-100">غير منشور للطالب</Badge>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] font-bold text-slate-500">الفصل {exam.semester} — {exam.questionsCount} سؤال — الحالة: {exam.status} — مدة {exam.durationMin || 0} دقيقة</p>
                          {exam.submitted ? <p className="mt-1 text-[11px] font-bold text-slate-500">تاريخ التسليم: {dateAr(exam.submittedAt)} — اعتراض: {exam.appealStatus || 'NONE'}</p> : exam.studentAvailable ? <p className="mt-2 rounded-xl bg-white/70 p-2 text-xs font-bold text-amber-800">هذا الامتحان مطلوب من الطالب ولم يسلّمه حتى الآن.</p> : <p className="mt-2 rounded-xl bg-white/70 p-2 text-xs font-bold text-slate-600">هذا الامتحان موجود في النظام لكنه لم يعتمد/ينشر للطالب بعد.</p>}
                          {exam.submitted && exam.attemptId ? <Button size="sm" onClick={() => openAttemptReview('PROGRAM', exam.attemptId)} className="mt-2 bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]"><ClipboardCheck className="ml-1 h-3.5 w-3.5" /> مراجعة الإجابات وتعديل الدرجة</Button> : null}
                          {weak.length > 0 && <div className="mt-3 grid gap-2 md:grid-cols-2">{weak.map((w: any, i: number) => (
                            <div key={i} className="rounded-xl bg-amber-50 p-3 text-[11px] font-bold leading-5 text-amber-900">
                              <p className="font-black text-[#0f2b46]">قصور في سؤال</p>
                              <p>{w.question}</p>
                              {w.aiFeedback && <p className="mt-1 text-amber-700">{w.aiFeedback}</p>}
                            </div>
                          ))}</div>}
                        </div>
                      )
                    })}</div> : <p className="rounded-2xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لا توجد امتحانات برنامج منشورة أو مولدة لهذا الطالب حتى الآن.</p>}
                  </CardContent></Card>

                  <Card><CardContent className="p-5">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-base font-black text-[#0f2b46]">الاختبارات اليومية/اختبارات الوحدات</h3>
                      <Badge className="bg-[#fffaf0] text-[#8a6614] hover:bg-[#fffaf0]">غير مسلّمة: {selected.metrics.pendingUnitExamsCount ?? 0}</Badge>
                    </div>
                    {selected.availableUnitExams?.length ? <div className="space-y-3">{selected.availableUnitExams.map((exam) => {
                      const weak = selected.unitAttempts.find((a) => a.examId === exam.id)?.weakAnswers || []
                      return (
                        <div key={exam.id} className={`rounded-2xl border p-4 ${exam.submitted ? 'border-slate-100 bg-slate-50' : 'border-amber-200 bg-amber-50/70'}`}>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h4 className="font-black text-[#0f2b46]">{exam.title}</h4>
                            {exam.submitted ? (
                              <Badge className={(exam.score ?? 0) >= exam.passScore ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>مسلّم — {exam.score ?? '—'}%</Badge>
                            ) : (
                              <Badge className="bg-red-100 text-red-700 hover:bg-red-100">لم يسلّم بعد</Badge>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] font-bold text-slate-500">الوحدة: {exam.unitTitle || 'غير محددة'} — {exam.questionsCount} سؤال — درجة النجاح {exam.passScore}%</p>
                          {exam.submitted ? <p className="mt-1 text-[11px] font-bold text-slate-500">تاريخ التسليم: {dateAr(exam.submittedAt)}</p> : <p className="mt-2 rounded-xl bg-white/70 p-2 text-xs font-bold text-amber-800">هذا الاختبار اليومي/اختبار الوحدة مطلوب من الطالب ولم يسلّمه بعد.</p>}
                          {exam.submitted && exam.attemptId ? <Button size="sm" onClick={() => openAttemptReview('UNIT', exam.attemptId)} className="mt-2 bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]"><ClipboardCheck className="ml-1 h-3.5 w-3.5" /> مراجعة الإجابات وتعديل الدرجة</Button> : null}
                          {weak.length > 0 && <div className="mt-3 grid gap-2 md:grid-cols-2">{weak.map((w: any, i: number) => (
                            <div key={i} className="rounded-xl bg-white p-3 text-[11px] font-bold leading-5 text-slate-700 ring-1 ring-amber-100">
                              <p className="font-black text-amber-700">نقطة قصور</p>
                              <p>{w.question}</p>
                              {w.aiFeedback && <p className="mt-1 text-amber-700">{w.aiFeedback}</p>}
                            </div>
                          ))}</div>}
                        </div>
                      )
                    })}</div> : <p className="rounded-2xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لا توجد اختبارات وحدات/يومية منشورة لهذا الطالب حتى الآن.</p>}
                  </CardContent></Card>

                  <Card><CardContent className="p-5">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-base font-black text-[#0f2b46]">الواجبات والتكليفات</h3>
                      <Badge className="bg-[#fffaf0] text-[#8a6614] hover:bg-[#fffaf0]">غير مسلّمة: {selected.metrics.pendingAssignmentsCount ?? 0}</Badge>
                    </div>
                    {!target && <div className="mb-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <p className="mb-2 text-xs font-black">واجبات الفصل — الطلاب أولاً (20 طالباً في الصفحة)</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <select aria-label="الفصل الدراسي للواجبات" className="rounded-lg border bg-white p-2 text-xs" value={rosterSemester} onChange={e => { setRosterSemester(Number(e.target.value)); setRosterPage(1); setAssignmentRoster(null); setRosterStudentId(null) }}>
                          <option value={1}>الفصل الأول</option><option value={2}>الفصل الثاني</option>
                        </select>
                        <Button size="sm" disabled={!selected.programId || rosterLoading} onClick={() => selected.programId && loadAssignmentRoster(selected.programId, rosterSemester, rosterPage)}>
                          {rosterLoading ? 'جارٍ التحميل…' : 'عرض طلاب الفصل'}
                        </Button>
                      </div>
                      {assignmentRoster && <div className="mt-3 space-y-2">
                        <p className="text-xs text-slate-600">عدد الطلاب: {assignmentRoster.total} — صفحة {assignmentRoster.page} من {Math.max(1, assignmentRoster.totalPages)}</p>
                        {assignmentRoster.students.map((student: any) => <div key={student.admissionId} className="rounded-lg border bg-white p-2">
                          <button type="button" className="w-full text-right text-sm font-bold" onClick={() => setRosterStudentId(rosterStudentId === student.admissionId ? null : student.admissionId)} aria-expanded={rosterStudentId === student.admissionId}>
                            {student.name} — {student.assignments.filter((a: any) => a.status === 'GRADED').length} مصحح / {student.assignments.length} واجب
                          </button>
                          {rosterStudentId === student.admissionId && <div className="mt-2 space-y-2">
                            {student.assignments.length === 0 && <p className="text-xs text-slate-500">لا توجد واجبات منشورة في هذا الفصل.</p>}
                            {student.assignments.map((a: any) => <div key={a.id} className="rounded-lg bg-slate-50 p-2 text-xs">
                              <p className="font-bold">{a.title}</p>
                              <p>الحالة: {a.status === 'NOT_SUBMITTED' ? 'غير مسلّم' : a.status === 'OVERDUE' ? 'متأخر' : a.status === 'GRADED' ? 'مصحح' : a.status === 'SUBMITTED' ? 'مسلّم' : a.status === 'NEEDS_REVISION' ? 'بحاجة إلى تعديل' : a.status} — الدرجة: {a.score ?? '—'}/{a.points}</p>
                              {a.submissionId && <Button size="sm" className="mt-1" onClick={() => openAssignmentGrading(a.submissionId)}>فتح التصحيح</Button>}
                            </div>)}
                          </div>}
                        </div>)}
                        <div className="flex gap-2">
                          <Button size="sm" disabled={rosterLoading || rosterPage <= 1} onClick={() => { const p = rosterPage - 1; setRosterPage(p); if (selected.programId) loadAssignmentRoster(selected.programId, rosterSemester, p) }}>السابق</Button>
                          <Button size="sm" disabled={rosterLoading || rosterPage >= assignmentRoster.totalPages} onClick={() => { const p = rosterPage + 1; setRosterPage(p); if (selected.programId) loadAssignmentRoster(selected.programId, rosterSemester, p) }}>التالي</Button>
                        </div>
                      </div>}
                    </div>}
                    {selected.availableAssignments?.length ? <div className="grid gap-2 md:grid-cols-2">{selected.availableAssignments.map((a) => (
                      <div key={a.id} className={`rounded-2xl border p-3 text-xs font-bold leading-6 ${a.submitted ? 'border-slate-100 bg-slate-50 text-slate-600' : 'border-amber-200 bg-amber-50/70 text-amber-900'}`}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-black text-[#0f2b46]">{a.title}</p>
                          {a.submitted ? <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">مسلّم</Badge> : <Badge className="bg-red-100 text-red-700 hover:bg-red-100">لم يسلّم</Badge>}
                        </div>
                        <p>الفصل {a.semester} — النوع: {a.type} — النقاط: {a.points}</p>
                        {a.submitted ? <p>الحالة: {a.submissionStatus} — الدرجة: {a.score ?? 'لم تصحح'}/{a.points} — {dateAr(a.submittedAt)}</p> : <p className="rounded-xl bg-white/70 p-2">واجب منشور للطالب ولم يتم تسليمه حتى الآن.</p>}
                        {a.feedback && <p className="text-emerald-700">ملاحظة: {a.feedback}</p>}
                        {a.submitted && a.submissionId ? <Button size="sm" onClick={() => openAssignmentGrading(a.submissionId)} disabled={gradingLoading} className="mt-2 bg-emerald-600 font-black text-white hover:bg-emerald-700">{gradingLoading ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <ClipboardCheck className="ml-1 h-3.5 w-3.5" />} {a.submissionStatus === 'GRADED' ? 'مراجعة التصحيح' : 'تصحيح'}</Button> : null}
                      </div>
                    ))}</div> : <p className="rounded-2xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لا توجد واجبات منشورة لهذا الطالب حتى الآن.</p>}
                  </CardContent></Card>

                  <Card><CardContent className="p-5">
                    <h3 className="mb-3 text-base font-black text-[#0f2b46]">الاختبارات الخاصة التي أنشأها المشرف</h3>
                    {assessments.length ? <div className="space-y-3">{assessments.map((a) => (
                      <div key={a.id} className="rounded-2xl border border-[#c9a227]/20 bg-[#fffaf0] p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="font-black text-[#0f2b46]">{a.title}</h4>
                          <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{assessmentTypeLabels[a.type] || a.type}</Badge>
                        </div>
                        <p className="mt-1 text-xs font-bold text-slate-500">{a.questions?.length || 0} سؤال — {a.totalPoints} نقطة — تصحيح آلي: {a.aiGradingEnabled ? 'مفعل' : 'اختياري/يدوي'}</p>
                        {a.attempts?.length ? a.attempts.map((at: any) => (
                          <div key={at.id} className="mt-2 rounded-xl bg-white p-3 text-xs font-bold leading-6 text-slate-600">
                            <p>تسليم: {dateAr(at.submittedAt)} — الحالة: {at.status} — النتيجة: {at.score ?? 'لم تصحح'}%</p>
                            {at.feedback && <p className="text-[#0f2b46]">{at.feedback}</p>}
                            {at.status !== 'GRADED' && <Button size="sm" onClick={() => aiGradeAttempt(at.id)} disabled={creating} className="mt-2 bg-[#0f2b46] text-[#e0b83a]"><Bot className="ml-1 h-3.5 w-3.5" /> تصحيح آلي الآن</Button>}
                          </div>
                        )) : <p className="mt-2 rounded-xl bg-white p-3 text-xs font-bold text-slate-500">لم يسلّم الطالب هذا الاختبار بعد.</p>}
                      </div>
                    ))}</div> : <p className="rounded-2xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لم تنشئ اختبارات خاصة لهذا الطالب بعد.</p>}
                  </CardContent></Card>
                </TabsContent>

                <TabsContent value="private" className="space-y-4">
                  <Card><CardContent className="p-5">
                    <h3 className="mb-3 flex items-center gap-2 text-base font-black text-[#0f2b46]"><Sparkles className="h-4 w-4 text-[#a8841a]" /> إنشاء اختبار/امتحان خاص لهذا الطالب فقط</h3>
                    <div className="grid gap-3 md:grid-cols-2">
                      <Input placeholder="عنوان الاختبار" value={assessmentForm.title} onChange={(e) => setAssessmentForm({ ...assessmentForm, title: e.target.value })} />
                      <select className="rounded-md border border-input bg-background px-3 py-2 text-sm" value={assessmentForm.type} onChange={(e) => setAssessmentForm({ ...assessmentForm, type: e.target.value })}>
                        <option value="DAILY_TEST">اختبار يومي</option>
                        <option value="EXAM">امتحان خاص</option>
                        <option value="ORAL_PREP">تهيئة مناقشة</option>
                        <option value="ASSIGNMENT">تكليف خاص</option>
                      </select>
                      <label className="block min-w-0 space-y-1">
                        <span className="block text-xs font-bold text-slate-700">الفصل الدراسي</span>
                        <Input type="number" dir="ltr" className="min-w-0 text-left" placeholder="الفصل" value={assessmentForm.semester} onChange={(e) => setAssessmentForm({ ...assessmentForm, semester: Number(e.target.value || 1) })} />
                      </label>
                      <label className="block min-w-0 space-y-1">
                        <span className="block text-xs font-bold text-slate-700">عدد الأسئلة</span>
                        <Input type="number" dir="ltr" className="min-w-0 text-left" placeholder="عدد الأسئلة" value={assessmentForm.questionCount} onChange={(e) => setAssessmentForm({ ...assessmentForm, questionCount: Number(e.target.value || 8) })} />
                      </label>
                      <label className="block min-w-0 space-y-1">
                        <span className="block text-xs font-bold text-slate-700">مدة الاختبار بالدقائق</span>
                        <Input type="number" dir="ltr" className="min-w-0 text-left" placeholder="مدة الاختبار بالدقائق" value={assessmentForm.durationMin} onChange={(e) => setAssessmentForm({ ...assessmentForm, durationMin: Number(e.target.value || 20) })} />
                      </label>
                      <label className="block min-w-0 space-y-1">
                        <span className="block text-xs font-bold text-slate-700">درجة النجاح (%)</span>
                        <Input type="number" dir="ltr" className="min-w-0 text-left" placeholder="درجة النجاح %" value={assessmentForm.passScore} onChange={(e) => setAssessmentForm({ ...assessmentForm, passScore: Number(e.target.value || 60) })} />
                      </label>
                      <Textarea className="md:col-span-2" rows={3} placeholder="وصف أو تعليمات خاصة للطالب" value={assessmentForm.description} onChange={(e) => setAssessmentForm({ ...assessmentForm, description: e.target.value })} />
                    </div>
                    <div className="mt-4 grid gap-3 md:grid-cols-2">
                      <label className="flex items-center gap-2 rounded-2xl border border-slate-100 bg-slate-50 p-3 text-sm font-bold text-[#0f2b46]"><input type="checkbox" checked={assessmentForm.aiGenerated} onChange={(e) => setAssessmentForm({ ...assessmentForm, aiGenerated: e.target.checked })} /> توليد الأسئلة بالذكاء من كتب الطالب</label>
                      <label className="flex items-center gap-2 rounded-2xl border border-slate-100 bg-slate-50 p-3 text-sm font-bold text-[#0f2b46]"><input type="checkbox" checked={assessmentForm.aiGradingEnabled} onChange={(e) => setAssessmentForm({ ...assessmentForm, aiGradingEnabled: e.target.checked })} /> تصحيح آلي اختياري عند التسليم</label>
                    </div>
                    <div className="mt-4 rounded-2xl border border-[#c9a227]/25 bg-[#fffaf0] p-3">
                      <p className="mb-2 text-xs font-black text-[#0f2b46]"><BookOpen className="ml-1 inline h-3.5 w-3.5" /> اختر الكتب التي يعتمد عليها الاختبار</p>
                      <div className="flex flex-wrap gap-2">
                        {selected.books.length ? selected.books.map((b) => (
                          <button type="button" key={b.id} onClick={() => toggleBook(b.id)} className={`rounded-full border px-3 py-1.5 text-[11px] font-black ${assessmentForm.sourceBookIds.includes(b.id) ? 'border-[#c9a227] bg-[#c9a227] text-[#0f2b46]' : 'border-slate-200 bg-white text-slate-600'}`}>{b.title}</button>
                        )) : <span className="text-xs font-bold text-slate-500">لا توجد كتب مرفوعة/مقررة بعد، سيعتمد الذكاء على بنك المعرفة العام إن وجد.</span>}
                      </div>
                    </div>
                    <Button onClick={createAssessment} disabled={creating} className="mt-4 bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]">
                      {creating ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Sparkles className="ml-2 h-4 w-4" />} توليد ونشر الاختبار للطالب
                    </Button>
                  </CardContent></Card>
                </TabsContent>

                {!target && <TabsContent value="lectures" className="space-y-4">
                  <AdminLectures surface="supervisor" />
                </TabsContent>}

                <TabsContent value="thesis" className="w-full min-w-0 max-w-full space-y-3">
                  <StaffThesisTitles key={selected.id} admissionId={selected.id} />
                  <Card className="min-w-0 max-w-full"><CardContent className="min-w-0 p-3 sm:p-5">
                    <h3 className="mb-3 text-base font-black text-[#0f2b46]"><Video className="ml-1 inline h-4 w-4 text-[#a8841a]" /> بحث التخرج والمناقشة</h3>
                    {selected.theses.length ? <div className="grid min-w-0 grid-cols-1 gap-3 2xl:grid-cols-2">{selected.theses.map((t: any) => (
                      <div key={t.id} className="min-w-0 max-w-full rounded-2xl border border-slate-100 bg-slate-50 p-3 text-xs font-bold leading-6 text-slate-600 [overflow-wrap:anywhere] sm:p-4">
                        <p className="font-black text-[#0f2b46]">{t.title}</p>
                        <p>الحالة: {t.status} — آخر تحديث: {dateAr(t.updatedAt)}</p>
                        <p>{t.writtenScore == null ? 'درجة البحث المكتوب' : writtenScoreLabel(t.writtenScoreCommitteeRecorded)}: {t.writtenScore ?? '—'} · درجة المناقشة: {t.resultScore ?? '—'}</p>
                        {t.downloadUrl && <a className="underline" href={t.downloadUrl}>فتح ملف البحث</a>}
                        <ThesisPlanHistory key={t.id} thesisId={t.id} updatedAt={t.updatedAt} />
                        <ThesisDrafts key={'draft-' + t.id} thesisId={t.id} updatedAt={t.updatedAt} />
                        <ThesisSupervision key={'supervision-' + t.id} thesisId={t.id} updatedAt={t.updatedAt} />
                        <ThesisFileReport {...t} />
                        <ThesisPreparation key={'preparation-' + t.id} thesisId={t.id} updatedAt={t.updatedAt} />
                        {t.reviewNote && <p>{t.reviewNote}</p>}
                        {t.status === 'SUBMITTED' && t.downloadUrl && <div className="space-y-2">
                          <label>ملاحظات المراجعة<textarea className="block w-full min-w-0 max-w-full rounded border p-2" value={reviewDrafts[t.id] || ''} onChange={e => setReviewDrafts(prev => ({ ...prev, [t.id]: e.target.value }))} /></label>
                          <Button disabled={reviewBusy || t.extractionStatus !== 'READY' || t.supervisorReadyVersion === t.fileVersion} onClick={() => reviewThesis(t.id, t.fileVersion, 'READY')}>اعتماد جاهزية البحث</Button>
                          <Button variant="outline" disabled={reviewBusy || !reviewDrafts[t.id]?.trim()} onClick={() => reviewThesis(t.id, t.fileVersion, 'REQUEST_FINAL_REVISION')}>طلب نسخة معدّلة</Button>
                        </div>}
                      </div>
                    ))}</div> : <p className="rounded-2xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لم يرفع الطالب بحث تخرج بعد.</p>}
                  </CardContent></Card>
                </TabsContent>
              </Tabs>
            </main>
          )}
        </div>
      )}
      </>)}

      {mainSection === 'lectures' && <AdminLectures surface="supervisor" />}
      {mainSection === 'content' && <><BookSubmissionWorkspace /><ManualUnitWorkspace /><SupervisorContentTab /></>}
      {mainSection === 'learning-plans' && <LearningPlansWorkspace surface="supervisor" />}
      {mainSection === 'review' && <SupervisorGradeReviewTab focus={reviewFocus} target={target} />}

      <Dialog open={!!gradingDetail} onOpenChange={(open) => { if (!open) { setGradingDetail(null); setGradingDraft(null) } }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto rounded-3xl" dir="rtl">
          {gradingDetail && (
            <div className="space-y-4">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]">
                  <ClipboardCheck className="h-5 w-5 text-[#a8841a]" /> تصحيح واجب
                </DialogTitle>
                <DialogDescription className="font-bold leading-6">
                  {gradingDetail.assignmentTitle} — {gradingDetail.studentName}
                </DialogDescription>
              </DialogHeader>
              <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4 text-xs font-bold leading-6 text-slate-600">
                {gradingDetail.answerText ? gradingDetail.answerText : 'لا يوجد نص مكتوب، راجع الملف المرفق إن وجد.'}
                {gradingDetail.fileName && gradingDetail.fileUrl ? (
                  <a href={gradingDetail.fileUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-[#1d4ed8] hover:bg-blue-100">
                    <FileText className="ml-1 h-3 w-3" /> فتح الملف المرفق: {gradingDetail.fileName}
                  </a>
                ) : gradingDetail.fileName ? (
                  <p className="mt-3">الملف المرفق: {gradingDetail.fileName} — يُقرأ نصه عند التحليل بالذكاء.</p>
                ) : null}
              </div>
              {gradingDetail.assignmentRubric && (
                <div className="rounded-2xl border border-[#c9a227]/20 bg-[#fffaf0] p-3 text-xs font-bold leading-6 text-[#7a5b13]">
                  <b>معايير التصحيح:</b> {gradingDetail.assignmentRubric}
                </div>
              )}
              <Button onClick={() => analyzeAssignmentGrading()} disabled={gradingAnalyzing} className="w-full bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]">
                {gradingAnalyzing ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Bot className="ml-2 h-4 w-4" />} تحليل إجابة الطالب بالذكاء
              </Button>
              <p className="text-center text-[11px] font-bold text-slate-500">التحليل يعبّئ الدرجة والملاحظة كمسودة فقط — لا يُحفظ ولا يُرسل للطالب إلا بعد تعديلك واعتمادك.</p>
              {gradingDraft && (
                <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/70 p-4 text-xs font-bold leading-6 text-slate-700">
                  <p className="font-black text-amber-800">مسودة ذكاء اصطناعي — غير معتمدة</p>
                  <p>مصدر قراءة الإجابة: {gradingDraft.provenance?.answerSourceLabel || 'غير محدد'}</p>
                  {gradingDraft.provenance?.citationMode === 'REFERENCE_RANGES' && <p role="alert">الصفحات المعروضة نطاقات مرجعية للواجب وليست استشهادات الطالب.</p>}
                  {gradingDraft.provenance?.citationPages?.length > 0 && <div className="space-y-1"><p className="font-black">أدلة صفحات PDF الأصلي:</p>{gradingDraft.provenance.citationPages.map((page: any, i: number) => <p key={i}>صفحة {page.page} — {page.source === 'NATIVE_TEXT' ? 'نص أصلي' : page.source === 'VISION_OCR' ? 'قراءة بالرؤية OCR' : 'لم يتم التحقق'}{page.reason ? ` — ${page.reason}` : ''} — أي عدم مطابقة يحتاج قرار المشرف</p>)}</div>}
                  {gradingDraft.provenance?.isolationStatus === 'ISOLATED' && <p role="alert" className="rounded-lg bg-amber-100 p-2 text-amber-950">{gradingDraft.provenance.isolationNote}</p>}
                  {['NO_VALID_BREAKDOWN', 'NO_SOURCE_CRITERION'].includes(gradingDraft.provenance?.isolationStatus) && <p role="alert" className="rounded-lg bg-red-100 p-2 text-red-950">{gradingDraft.provenance.isolationNote}</p>}
                  {gradingDraft.provenance?.ocrNote && <p>ملاحظة القراءة: {gradingDraft.provenance.ocrNote}</p>}
                  <p>سياق الكتاب: {gradingDraft.provenance?.bookContextUsed ? `مستخدم${gradingDraft.provenance.bookTitles?.length ? ` — ${gradingDraft.provenance.bookTitles.join('، ')}` : ''}` : 'غير متاح لهذه الوحدة؛ التقييم على أساس الفهم والتطبيق فقط'}</p>
                  {gradingDraft.provenance?.referenceWarning === 'REFERENCE_UNREADABLE' && <div className="space-y-2 rounded-lg border border-red-300 bg-red-100 p-3 text-red-900"><p role="alert" className="font-black">المرجع غير مقروء — افتح صفحات المصدر الأصلي قبل اعتماد أي خصم على الاستشهادات.</p></div>}
                  {!gradingDraft.provenance?.bookContextUsed && <p role="alert" className="rounded-lg bg-red-50 p-2 text-red-800">تنبيه: هذا الواجب لا يملك مرجع وحدة موثوقًا. راجع إجابة الطالب والكتاب الأصلي قبل اعتماد الدرجة.</p>}
                  {gradingDraft.provenance?.bookSourceStatus === 'EXACT' && <p className="rounded-lg bg-emerald-50 p-2 text-emerald-900">تم التحقق من {gradingDraft.provenance.sourceKnowledgeMatched} مصادر أصلية للواجب من الوحدة الصحيحة.</p>}
                  {gradingDraft.provenance?.bookSourceStatus === 'PARTIAL' && <p role="alert" className="rounded-lg bg-red-50 p-2 text-red-800">تحذير: المصادر الأصلية غير مكتملة أو مقتطعة ({gradingDraft.provenance.sourceKnowledgeMatched}/{gradingDraft.provenance.sourceKnowledgeCount}). المراجع الإضافية من نفس الوحدة، وليست دليل الواجب الأصلي؛ راجعها قبل اعتماد الدرجة.</p>}
                  {gradingDraft.provenance?.bookSourceStatus === 'UNIT' && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-amber-900">مرجع من الوحدة المرتبطة بالواجب، وليس عناصر المعرفة الأصلية الموثقة لسؤال الواجب.</p>}
                  {!gradingDraft.draft?.criteria?.length && <p role="alert" className="rounded-lg bg-red-50 p-2 text-red-800">تنبيه: تعذّر التحقق من تفصيل الدرجة وفق المعايير. المجموع المقترح وحده لا يكفي للاعتماد.</p>}
                  {gradingDraft.draft?.criteria?.length ? (
                    <div>
                      <p className="font-black text-[#0f2b46]">تفصيل الدرجة المقترحة:</p>
                      {gradingDraft.draft.criteria.map((c: any, i: number) => (
                        <p key={i}>{c.label}: {c.excludedFromScore ? 'مستبعد من الدرجة المقترحة' : `${c.points}/${c.maxPoints}`}{c.justification ? ` — ${c.justification}` : ''}</p>
                      ))}
                    </div>
                  ) : null}
                  <div>
                    <p className="font-black text-[#0f2b46]">تحليل للمشرف فقط — لا يُرسل للطالب كما هو:</p>
                    {gradingDraft.draft?.strengths?.length ? <p>نقاط قوة: {gradingDraft.draft.strengths.join('؛ ')}</p> : null}
                    {gradingDraft.draft?.gaps?.length ? <p>نقاط ضعف: {gradingDraft.draft.gaps.join('؛ ')}</p> : null}
                    {gradingDraft.draft?.errors?.length ? <p>أخطاء جوهرية: {gradingDraft.draft.errors.join('؛ ')}</p> : null}
                    {gradingDraft.draft?.effortNote ? <p>الاجتهاد الشخصي: {gradingDraft.draft.effortNote}</p> : null}
                  </div>
                </div>
              )}
              <div className="space-y-2">
                <Label className="text-xs font-black text-[#0f2b46]">الدرجة من {gradingDetail.assignmentPoints}</Label>
                <Input value={gradingScore} onChange={(e) => setGradingScore(e.target.value)} inputMode="decimal" placeholder={`0 - ${gradingDetail.assignmentPoints}`} className="h-12 rounded-2xl text-center text-lg font-black" />
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-black text-[#0f2b46]">ملاحظة للطالب</Label>
                <Textarea value={gradingFeedback} onChange={(e) => setGradingFeedback(e.target.value)} placeholder="اكتب تغذية راجعة مفصلة للطالب" className="min-h-28 rounded-2xl text-sm font-bold leading-7" />
              </div>
              {sourceReviewRequired && (
                <label className="flex items-start gap-2 rounded-xl border border-red-300 bg-red-50 p-3 text-sm font-bold text-red-900">
                  <input type="checkbox" checked={sourceReviewed} onChange={(e) => setSourceReviewed(e.target.checked)} className="mt-1" />
                  أؤكد أنني راجعت صفحات المصدر الأصلي بنفسي، ولن أعتمد خصماً على استشهادات تعذّر التحقق منها.
                </label>
              )}
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button variant="outline" onClick={() => { setGradingDetail(null); setGradingDraft(null) }} className="flex-1 rounded-2xl font-black">إلغاء</Button>
                <Button onClick={() => submitSupervisorGrading('NEEDS_REVISION')} disabled={gradingSaving} className="flex-1 rounded-2xl bg-amber-600 font-black text-white hover:bg-amber-700">
                  {gradingSaving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null} طلب تعديل
                </Button>
                <Button onClick={() => submitSupervisorGrading('GRADED')} disabled={gradingSaving} className="flex-1 rounded-2xl bg-emerald-600 font-black text-white hover:bg-emerald-700">
                  {gradingSaving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null} اعتماد التصحيح
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
