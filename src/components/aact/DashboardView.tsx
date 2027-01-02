'use client'
import {DraftSave,type SavedWork} from "@/components/aact/StudySave"

import { dashboardDestination, revealDashboardDestination } from '@/lib/dashboard-destination'
import { campusDashboardProgramme } from '@/lib/campus-dashboard-scope'
import Link from 'next/link'

import { notificationRequest, notificationRefresh, notificationReset } from '@/lib/notification-client'
import { useAppStore, api, getToken } from '@/lib/store'
import { buildAcademicProgramProfile } from '@/lib/program-tracks'
import { cleanAcademicOutput, looksLikeBrokenGeneratedArabic, sanitizeAcademicList } from '@/lib/academic-output-quality'
import { resolveDashboardTabForNotification } from '@/lib/notification-routing'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast, useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { PaymentsTab, ThesisTab, CertificatesTab, TranscriptTab } from '@/components/aact/DashboardExtras'
import { StudentSupervisionTab } from '@/components/aact/StudentSupervisionTab'
import { StudentAdminMessages } from '@/components/aact/StudentAdminMessages'
import StudentReminderBanner from '@/components/aact/StudentReminderBanner'
import { PendingStudyContent } from '@/components/aact/PendingStudyContent'
import { StudentLearningCohorts } from '@/components/aact/StudentLearningCohorts'
import { approvedTeachingModeLabel, type TeachingMode } from '@/lib/learning-plan-policy'
import { StudentLectures } from '@/components/aact/StudentLectures'
import { StudentGuideVideoTab } from '@/components/aact/StudentGuideVideoTab'
import { ResearcherPortalTab } from '@/components/aact/ResearcherPortalTab'
import { SemesterTrackingCard, type StudentTrackingView } from '@/components/aact/SemesterTrackingCard'
import {
  SemesterDecisionDialog,
  SemesterDecisionPanel,
  type SemesterDecisionBrief,
} from '@/components/aact/SemesterDecision'
import { AssignmentReopenAppeal } from '@/components/aact/ReopenAppeal'
import { StudySelection, StudyBook } from '@/components/campus/StudyPulse'
import { StudentMercyPanel } from '@/components/aact/Mercy'
import {
  BookOpen, ClipboardCheck, ChevronLeft, Loader2, Lock,
  Award, Bot, CheckCircle2, CircleDashed, Trophy, Banknote, FileText,
  BookMarked, Hourglass, ScrollText, MessageCircle, Bell, ListChecks, Download, ExternalLink, Video, PlayCircle,
} from 'lucide-react'

type GradeAppealAttempt = {
  id: string; kind: 'UNIT' | 'SEMESTER'; title: string; unitTitle: string | null
  semester: number; score: number | null; submittedAt: string | null
  status: string; response: string | null; canAppeal: boolean; unavailableReason: string | null
}

// This panel reads graded attempts only, never exam questions or submission access.
// Key the component by enrollment so switching programs discards the old form.
export function StudentGradeAppeals({ programId }: { programId: string }) {
  const [expanded, setExpanded] = useState(false)
  const [rows, setRows] = useState<GradeAppealAttempt[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const generation = useRef({ sequence: 0 })
  const { toast } = useToast()
  const load = useCallback(async (): Promise<GradeAppealAttempt[] | null> => {
    const seq = ++generation.current.sequence
    setLoading(true)
    setError(null)
    try {
      const data = await api<{ attempts: GradeAppealAttempt[] }>(`/api/program-exam/appeal?programId=${encodeURIComponent(programId)}`)
      if (seq === generation.current.sequence) {
        setRows(data.attempts)
        return data.attempts
      }
      return null
    } catch (e: any) {
      if (seq === generation.current.sequence) setError(e.message || 'تعذر تحميل نتائج الامتحانات')
      return null
    } finally {
      if (seq === generation.current.sequence) setLoading(false)
    }
  }, [programId])
  useEffect(() => {
    const tracker = generation.current
    const timer = expanded ? setTimeout(() => { void load() }, 0) : undefined
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      ++tracker.sequence
    }
  }, [expanded, load])
  const submit = async (row: GradeAppealAttempt) => {
    if (busy || !row.canAppeal || reason.trim().length < 10) return
    const seq = generation.current.sequence
    setBusy(true)
    try {
      await api(row.kind === 'UNIT' ? '/api/unit-exam/appeal' : '/api/program-exam/appeal', {
        method: 'POST', body: JSON.stringify({ attemptId: row.id, reason: reason.trim() }),
      })
      if (seq !== generation.current.sequence) return
      setRows(prev => prev.map(item => item.id === row.id && item.kind === row.kind ? { ...item, status: 'PENDING', canAppeal: false } : item))
      setSelected(null)
      setReason('')
      toast({ title: 'تم إرسال طلب مراجعة الدرجة' })
      await load()
    } catch (e: any) {
      if (seq === generation.current.sequence) {
        const refreshed = await load()
        const saved = refreshed?.some(item => item.id === row.id && item.kind === row.kind && (item.status === 'PENDING' || item.status === 'REVIEWED'))
        if (saved) {
          setSelected(null)
          setReason('')
          toast({ title: 'طلب مراجعة الدرجة محفوظ في السجل الرسمي', description: 'تبيّن بعد التحقق من السجل أن الاعتراض مسجل بالفعل؛ لم يُكرَّر الإرسال.' })
        } else {
          toast({ title: 'تعذر إرسال الاعتراض', description: e.message, variant: 'destructive' })
        }
      }
    } finally {
      setBusy(false)
    }
  }
  return <section data-grade-appeals className="mt-4 space-y-3 rounded-xl border border-slate-200 p-3" aria-label="مراجعة درجات الامتحانات">
    <Button type="button" variant="outline" aria-expanded={expanded} disabled={busy} onClick={() => setExpanded(v => !v)}>نتائج الامتحانات والاعتراضات</Button>
    {expanded && <>
      <p className="text-xs text-slate-600">يمكنك مراجعة درجات المحاولات المصححة دون إعادة الامتحان، حتى بعد انتهاء مهلة الدراسة ما لم تُعتمد نتيجة الفصل.</p>
      <Button type="button" size="sm" variant="outline" disabled={loading || busy} onClick={() => void load()}>تحديث النتائج</Button>
      {loading && <p role="status">جاري تحميل النتائج...</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {!loading && !error && !rows.length && <p className="text-sm">لا توجد محاولات مصححة في هذا البرنامج.</p>}
      {!error && rows.map(row => {
        const key = row.kind + ':' + row.id
        return <article key={key} className="space-y-2 break-words rounded-lg border p-3 text-sm">
          <p className="font-bold">{row.title} — الفصل {row.semester}</p>
          {row.unitTitle && <p>{row.unitTitle}</p>}
          <p>{row.score == null ? 'الدرجة غير متاحة' : `الدرجة: ${row.score}%`}{row.submittedAt ? ` · ${new Date(row.submittedAt).toLocaleDateString('ar-EG')}` : ''}</p>
          {row.status === 'PENDING' ? <p>طلب المراجعة قيد الدراسة</p> : row.status === 'REVIEWED' ? <p>تمت مراجعة الاعتراض — {row.response || 'راجع الإدارة للتفاصيل.'}</p> : row.canAppeal ? (
            selected === key ? <div className="space-y-2">
              <Textarea aria-label="سبب الاعتراض على الدرجة" value={reason} maxLength={2000} onChange={e => setReason(e.target.value)} disabled={busy} />
              <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy || loading || reason.trim().length < 10} onClick={() => void submit(row)}>إرسال طلب المراجعة</Button><Button type="button" variant="outline" disabled={busy} onClick={() => { setSelected(null); setReason('') }}>إلغاء</Button></div>
            </div> : <Button type="button" size="sm" variant="outline" disabled={busy || loading} onClick={() => { setSelected(key); setReason('') }}>{row.kind === 'UNIT' ? 'التماس مراجعة درجة الوحدة' : 'اعتراض على درجة الفصل'}</Button>
          ) : <p className="text-xs text-slate-600">{row.unavailableReason || 'المراجعة غير متاحة لهذه المحاولة.'}</p>}
        </article>
      })}
    </>}
  </section>
}

const STUDENT_STATUS_LABEL: Record<string, string> = {
  AWAITING_FEE: 'بانتظار رسوم التقديم',
  UNDER_REVIEW: 'قيد مراجعة الإدارة',
  AWAITING_TUITION: 'مقبول — بانتظار الرسوم',
  SUPERVISOR_ASSIGNED: 'تم تفعيل التسجيل',
  THESIS: 'قيد الدراسة والبحث',
  SCHEDULED: 'مجدول للمناقشة',
  RESULT_APPROVED: 'تم اعتماد النتيجة',
  CERTIFIED: 'تم إصدار الشهادة',
  REJECTED: 'غير مقبول',
  PENDING: 'تم التقديم',
}
const studentStatusLabel = (status?: string | null) => (status ? STUDENT_STATUS_LABEL[status] || status : 'قيد المتابعة')

async function openDashboardPdf(path: string, filename: string) {
  const popup = window.open('', '_blank')
  if (popup) {
    popup.document.write('<p style="font-family:Arial;padding:24px;text-align:center">Preparing PDF...</p>')
    try { popup.opener = null } catch (error) { console.warn('Unable to detach dashboard PDF popup opener.', error) }
  }
  try {
    const token = getToken()
    const res = await fetch(path, { cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {} })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data?.error || `HTTP ${res.status}`)
    }
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    if (popup) {
      popup.location.href = url
    } else {
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (e: any) {
    try { popup?.close() } catch (closeError) { console.warn('Unable to close dashboard PDF popup after failure.', closeError) }
    toast({ title: 'تعذر فتح PDF', description: e.message || 'حدث خطأ أثناء تجهيز الملف', variant: 'destructive' })
  }
}

function openBookResource(book: { id?: string; title?: string; fileName?: string | null; hasFile?: boolean; hasLink?: boolean }) {
  if (!book.id) return
  const path = `/api/books/${encodeURIComponent(book.id)}/download`
  // Open the download URL directly so the browser streams the PDF natively
  // instead of waiting on a fetched blob (which died on slow iOS connections).
  const popup = window.open(path, '_blank', 'noopener,noreferrer')
  if (!popup) window.location.href = path
}

function playStudentPulseTone() {
  if (typeof window === 'undefined') return
  try {
    const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext
    if (!AudioContextCtor) return
    const ctx = new AudioContextCtor()
    const oscillator = ctx.createOscillator()
    const gain = ctx.createGain()
    oscillator.type = 'sine'
    oscillator.frequency.setValueAtTime(880, ctx.currentTime)
    oscillator.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.16)
    gain.gain.setValueAtTime(0.0001, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.22)
    oscillator.connect(gain)
    gain.connect(ctx.destination)
    oscillator.start()
    oscillator.stop(ctx.currentTime + 0.24)
    window.setTimeout(() => ctx.close().catch(() => {}), 360)
  } catch {
    // المتصفحات قد تمنع الصوت قبل أول تفاعل؛ التنبيه البصري يبقى هو الأساس.
  }
}

interface UnitInfo {
  id: string
  order: number
  semester?: number
  progression?: { open: boolean; reasons: string[] }
  title: string
  summary?: string
  hasExam: boolean
  examId: string | null
  examTitle: string | null
  examPassScore: number | null
  bestScore: number | null
  examPassed: boolean
  completed: boolean
}

interface ProgressData {
  researchRequired?: boolean | null
  enrollmentId: string
  archiveMode: 'GRADUATED' | 'EXPIRED' | null
  program: {
    id: string
    slug: string
    titleAr: string
    titleEn?: string
    description: string
    category?: string | null
    hours?: number | null
    price?: number | null
    unitsCount?: number | null
    units?: { id?: string; order?: number; title?: string }[]
    books?: { id?: string; title?: string; titleEn?: string | null; semester?: number | null; source?: string | null; fileName?: string | null; hasFile?: boolean; hasLink?: boolean }[]
    assignments?: { id?: string; title?: string; semester?: number | null; points?: number | null; status?: string | null }[]
    exams?: { id?: string; title?: string; semester?: number | null; status?: string | null; questionCount?: number | null }[]
    academicProfile?: any
    curriculumReadiness?: {
      progressiveMaterialsEnabled?: boolean
      status: string
      registrationStatus: string
      approved: boolean
      dueAt?: string | null
      note?: string | null
      counts?: {
        books: number
        units: number
        unitsWithObjectives: number
        knowledgeItems: number
        readyExams: number
        reviewExams: number
      }
      message: string
    }
  }
  progress: number
  status: string
  finalScore: number | null
  gradeProgress?: {
    score: number | null
    earned: number
    complete: boolean
    components: { key: string; label: string; weight: number; score: number | null; weighted: number; ready: boolean; exempt?: boolean }[]
    missing: string[]
    weightSource: 'academic_profile' | 'category_default'
    weightWarning: string | null
  }
  semesterTracking?: StudentTrackingView | null
  decisionActive?: boolean
  completedUnits: string[]
  booksCount?: number
  finalExam?: {
    id: string
    title: string
    durationMin: number
    passScore: number
    questionCount: number
    bestScore: number | null
    passed: boolean
  } | null
  pendingReviewExams?: number
  semesterExams?: {
    id: string
    title: string
    semester: number
    durationMin: number
    passScore: number
    questionCount: number
    bestScore: number | null
    passed: boolean
    progression?: { open: boolean; reasons: string[] }
    decisionBrief?: SemesterDecisionBrief | null
    activityWindow?: { open: boolean; message: string | null; canResume: boolean }
    readiness?: {
      semester: number
      readyMarked: boolean
      complete: boolean
      maxExamScore: number
      assignmentWeight: number
      missingAssignmentWeight: number
      unitExamsCount: number
      passedUnitExamsCount: number
      assignmentsCount: number
      passedAssignmentsCount: number
      missingUnitExams: { id: string; title: string }[]
      missingAssignments: { id: string; title: string; weight: number }[]
    } | null
    tuitionGate?: {
      allowed: boolean
      code: string | null
      totalTuition: number
      paidTuition: number
      requiredAmount: number
      remainingTuition: number
      message: string | null
    }
  }[]
  units: UnitInfo[]
}

interface MyEnrollment {
  id: string
  programId: string
  status: string
  waitingForHumanCohort?: boolean
  statusLabelAr?: string | null
  certificateNo?: string | null
  approvedTeachingMode?: TeachingMode | null
  program?: { titleAr?: string }
}

interface ServiceDeliverableRow {
  id: string
  type: string
  typeLabel: string
  title: string
  description?: string | null
  fileName?: string | null
  externalUrl?: string | null
  certificateId?: string | null
  verificationUrl?: string | null
  meetingAt?: string | null
  expiresAt?: string | null
  createdAt: string
  downloadUrl: string
  application?: { id: string; reference: string; program: string }
}

interface StudentAssignment {
  id: string
  programId: string
  draft?: SavedWork
  programTitle?: string
  title: string
  description: string
  semester: number
  type: string
  points: number
  weight: number
  dueDays?: number | null
  dueAt?: string | null
  opensAt?: string | null
  dueMode?: 'UNIT' | 'UNIT_DAYS' | 'ENROLLMENT_DAYS' | 'SEMESTER_DAYS' | 'LEGACY_FIXED' | 'NONE'
  unitId?: string | null
  rubric?: string | null
  status: string
  submitted: boolean
  submission?: {
    id: string
    answerText?: string | null
    fileName?: string | null
    fileUrl?: string | null
    downloadUrl?: string | null
    mimeType?: string | null
    size?: number | null
    status: string
    score?: number | null
    feedback?: string | null
    submittedAt?: string
    gradedAt?: string | null
  } | null
}

interface StudentStudyGuide {
  id: string
  programId: string
  semester: number
  title: string
  overview: string
  objectives: string[]
  keyTerms: string[]
  sections: { title: string; summary: string; outcomes?: string[]; sourceTitles?: string[]; sourceKnowledgeIds?: string[]; pageRefs?: string[] }[]
  activities: string[]
  discussionQuestions: string[]
  updatedAt: string
}

interface StudentStudyScheduleItem {
  id: string
  programId: string
  semester: number
  week: number
  dayOffset?: number | null
  title: string
  description?: string | null
  type: 'READING' | 'UNIT' | 'STUDY_GUIDE' | 'ASSIGNMENT' | 'EXAM' | 'REVIEW'
  unitId?: string | null
  studyGuideId?: string | null
  assignmentId?: string | null
  examId?: string | null
  durationMin?: number | null
  order: number
  targetDate?: string | null
}

interface ChatMsg { id: string; role: string; content: string; createdAt: string }

const STUDY_SCHEDULE_TYPE_LABEL: Record<StudentStudyScheduleItem['type'], string> = {
  READING: 'قراءة',
  UNIT: 'وحدة',
  STUDY_GUIDE: 'دليل دراسة',
  ASSIGNMENT: 'واجب',
  EXAM: 'امتحان',
  REVIEW: 'مراجعة',
}

interface AcademicMemorySnapshot {
  exists: boolean
  profileDigest: string | null
  strengths: string[]
  weaknesses: string[]
  conceptsToReview: string[]
  recommendedNextActions: string[]
  lastConversationSummary: string | null
  examSignals: string[]
  thesisSignals: string[]
  lastFileAnalysis: string | null
  interactionsCount: number
  lastInteractionAt: string | null
  lastExamAt: string | null
  lastDefenseAt: string | null
  updatedAt: string | null
}

interface StudentDashboardSummary {
  admissions: any[]
  studyAdmissions?: any[]
  serviceAdmissions?: any[]
  serviceDeliverables?: any[]
  aiSupervisorAccess?: { allowed: boolean; reason: string | null; admissionId: string | null }
  payments: any[]
  enrollments: any[]
  notifications: { id: string; type: string; title: string; body: string; link?: string | null; read: boolean; createdAt: string }[]
  unread: number
  assignmentSubmissions: any[]
  thesis: any | null
  summary: {
    latestAdmission: any | null
    latestStudy?: any | null
    latestService?: any | null
    activeEnrollment: any | null
    waitingEnrollment: { id: string; programId: string; status: string; studyMode: string | null; academicStartedAt: string | null; completedUnits: string; finalScore: number | null; program: { id: string; titleAr: string } | null } | null
    studyRequests?: number
    serviceRequests?: number
    serviceDeliverables?: number
    unpaidPayments: number
    paidPayments: number
    requiredAction: { title: string; body: string; target: string } | null
  }
}

interface MicroCredentialCard {
  id: string
  credentialId: string
  titleAr: string
  skillArea: string
  description: string
  learningOutcome: string
  badgeCode: string
  programTitle: string
  issuedAt?: string | null
  evidence?: any
}

function microSkillLabel(value?: string | null): string {
  const raw = String(value || '').trim()
  const map: Record<string, string> = {
    PROFESSIONAL_FOUNDATIONS: 'أساسيات مهنية',
    FOUNDATIONS: 'أساسيات مهنية',
    APPLIED_ANALYSIS: 'التحليل والتطبيق المهني',
    CAPSTONE_PROJECT: 'المشروع أو البحث التطبيقي',
    CAPSTONE_READY: 'المشروع أو البحث التطبيقي',
  }
  if (!raw) return 'مهارة مهنية'
  return map[raw] || raw.replace(/_/g, ' ')
}

export function DashboardView() {
  const { user, navigate, openUnit, openExam, openProgram, openProgramDetails } = useAppStore()
  const { toast } = useToast()
  const [trainerPortalOwner, setTrainerPortalOwner] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    const id = user?.id
    if (id) void api<{ hasTrainerPortal: boolean }>('/api/payments?scope=trainer-access')
      .then((data) => { if (active) setTrainerPortalOwner(data.hasTrainerPortal ? id : null) }).catch(() => {})
    return () => { active = false }
  }, [user?.id])
  const [enrollments, setEnrollments] = useState<MyEnrollment[]>([])
  const [programs, setPrograms] = useState<any[]>([])
  const [enrollmentsLoadError, setEnrollmentsLoadError] = useState(false)
  const [active, setActive] = useState<ProgressData | null>(null)
  const [campusProgramme] = useState(() => typeof window === 'undefined' ? null :
    campusDashboardProgramme(window.location.pathname, window.location.search))
  const [campusProgrammeUnavailable, setCampusProgrammeUnavailable] = useState(false)
  const [decisionDialog, setDecisionDialog] = useState<{ semester: number; mode: 'ready' | 'raise' } | null>(null)
  const [decisionBusy, setDecisionBusy] = useState(false)
  const openSequence = useRef(0)
  const requestedProgramRef = useRef<string | null>(null)
  const [studyGuides, setStudyGuides] = useState<StudentStudyGuide[]>([])
  const [studyScheduleItems, setStudyScheduleItems] = useState<StudentStudyScheduleItem[]>([])
  const [assignments, setAssignments] = useState<StudentAssignment[]>([])
  const [assignmentDrafts, setAssignmentDrafts] = useState<Record<string, string>>({})
  const [assignmentFiles, setAssignmentFiles] = useState<Record<string, File | null>>({})
  const [submittingAssignmentId, setSubmittingAssignmentId] = useState<string | null>(null)
  const [loadingActive, setLoadingActive] = useState(false)
  const [lastChats, setLastChats] = useState<ChatMsg[]>([])
  const [academicMemory, setAcademicMemory] = useState<AcademicMemorySnapshot | null>(null)
  const [earnedMicroCredentials, setEarnedMicroCredentials] = useState<MicroCredentialCard[]>([])
  const [availableMicroCredentials, setAvailableMicroCredentials] = useState<MicroCredentialCard[]>([])
  const [studentSummary, setStudentSummary] = useState<StudentDashboardSummary | null>(null)
  // تبويب الإشعارات (إصلاح 2026-10-30): قائمة كاملة متصفحّة من /api/notifications
  // بدل شريحة الملخص (كانت آخر ٥ فقط)، وتعليم عند المشاهدة لما عُرض فعلاً.
  const [notifItems, setNotifItems] = useState<any[]>([])
  const [notifTotal, setNotifTotal] = useState(0)
  const [notifLoaded, setNotifLoaded] = useState(false)
  const notificationViewerKey = user ? JSON.stringify([user.id, user.role]) : null
  const [notifOwner, setNotifOwner] = useState<string | null>(null)
  const viewerRef = useRef(notificationViewerKey)
  const visibleNotifItems = notifOwner === notificationViewerKey ? notifItems : []
  const visibleNotifTotal = notifOwner === notificationViewerKey ? notifTotal : 0
  const visibleNotifLoaded = notifOwner === notificationViewerKey && notifLoaded
  const notifItemsRef = useRef<any[]>([])
  const notifMarkTimerRef = useRef<number | null>(null)
  const [serviceDeliverables, setServiceDeliverables] = useState<ServiceDeliverableRow[]>([])
  const [serviceDeliverablesLoading, setServiceDeliverablesLoading] = useState(true)
  const [researchInvoice, setResearchInvoice] = useState<string | undefined>()
  const [dashboardTab, setDashboardTab] = useState('programs')
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('campus-location',{detail:dashboardTab}))
    return () => { window.dispatchEvent(new CustomEvent('campus-location',{detail:''})) }
  },[dashboardTab])
  const [adminMessagesAdmissionId, setAdminMessagesAdmissionId] = useState<string | null>(null)
  const [lectureAvailability, setLectureAvailability] = useState<{ programId?: string; visible: boolean } | null>(null)
  const [guideAvailability, setGuideAvailability] = useState<{ programId: string; video: { introText: string; videoUrl: string } | null } | null>(null)
  const selectedProgramId = active?.program.id
  const selectedArchiveMode = active?.archiveMode
  const lecturesVisible = lectureAvailability?.programId === selectedProgramId && lectureAvailability?.visible === true
  const guideVideo = !selectedArchiveMode && guideAvailability?.programId === selectedProgramId ? guideAvailability?.video ?? null : null
  const guideVisible = Boolean(guideVideo)
  const [programSection, setProgramSection] = useState('academic')
  const [programContentTab, setProgramContentTab] = useState('guides')
  const dashboardContentRef = useRef<HTMLDivElement | null>(null)

  // «لما يشوفها تتعلم مقروءه»: ما عُرض في التبويب يُعلَّم بعد مهلة قصيرة حتى
  // يلحق الطالب رؤية وسم «جديد» قبل أن يزول.
  const notificationVersion = useRef(0)
  const clearNotificationState = () => {
    notificationVersion.current++
    if (notifMarkTimerRef.current) window.clearTimeout(notifMarkTimerRef.current)
    notifMarkTimerRef.current = null
    notifItemsRef.current = []
    setNotifItems([])
    setNotifTotal(0)
    setNotifLoaded(false)
    setNotifOwner(null)
    setStudentSummary(prev => prev ? { ...prev, unread: 0 } : prev)
  }
  // DashboardView can stay mounted through a local A→B transition.
  // Clear the ref and cancel pending pagination/timers before the next paint.
  useLayoutEffect(() => {
    if (viewerRef.current === notificationViewerKey) return
    viewerRef.current = notificationViewerKey
    clearNotificationState()
  }, [notificationViewerKey])
  const markNotificationsSeen = (items: any[]) => {
    const ids = items.filter((n) => !n.read).map((n) => n.id)
    if (!ids.length) return
    if (notifMarkTimerRef.current) window.clearTimeout(notifMarkTimerRef.current)
    notifMarkTimerRef.current = window.setTimeout(() => {
      void notificationRequest(user, '/api/notifications', JSON.stringify({ ids }))
        .catch(() => {}).finally(() => window.dispatchEvent(new Event(notificationRefresh)))
    }, 900)
  }

  const loadNotifications = async (skip: number, markSeen = true) => {
    if (!notificationViewerKey || viewerRef.current !== notificationViewerKey) return
    const version = ++notificationVersion.current
    const result: any[] = []
    let total = 0, unread = 0
    // Reconcile previously displayed pages without scheduling another PATCH.
    const limit = markSeen ? 20 : Math.max(20, notifItemsRef.current.length)
    for (let offset = 0; offset < limit; offset += 20) {
      const d = await notificationRequest<{ notifications: any[]; unread: number; total: number }>(
        user, `/api/notifications?take=20&skip=${skip + offset}`,
      ).catch(() => null)
      if (!d || version !== notificationVersion.current) return
      total = d.total
      unread = d.unread
      result.push(...d.notifications)
      if (skip + offset + 20 >= total) break
    }
    const merged = new Map<string, any>((skip ? notifItemsRef.current : []).map(n => [n.id, n] as const))
    for (const n of result) merged.set(n.id, n)
    notifItemsRef.current = Array.from(merged.values())
    setNotifItems(notifItemsRef.current)
    setNotifOwner(notificationViewerKey)
    setNotifTotal(total)
    setNotifLoaded(true)
    setStudentSummary(prev => prev ? { ...prev, unread } : prev)
    if (markSeen) markNotificationsSeen(notifItemsRef.current)
  }

  useEffect(() => {
    const onScrollRequest = () => {
      window.setTimeout(() => {
        dashboardContentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 0)
    }
    window.addEventListener('aact:scroll-dashboard-content', onScrollRequest)
    return () => window.removeEventListener('aact:scroll-dashboard-content', onScrollRequest)
  }, [])

  useEffect(() => {
    const destination = dashboardDestination(window.location.search, window.location.pathname)
    if (destination) setDashboardTab(destination.tab)
  }, [])

  const landed = useRef(false)
  useEffect(() => {
    if (landed.current || loadingActive || serviceDeliverablesLoading || !dashboardContentRef.current) return
    const destination = dashboardDestination(window.location.search, window.location.pathname)
    if (!destination || dashboardTab !== destination.tab) return
    if (dashboardTab === 'lectures' && !lecturesVisible) return
    if (dashboardTab === 'guide' && !guideVisible) return
    if (destination.content && programContentTab !== destination.content) return
    if (destination.section && destination.section !== 'appeals' && programSection !== destination.section) return
    const stop = revealDashboardDestination(dashboardContentRef.current, destination.section)
    if (stop) landed.current = true
    return stop
  }, [dashboardTab, guideVisible, lecturesVisible, loadingActive, programContentTab, programSection, serviceDeliverablesLoading, selectedProgramId])

  // قفزة تنبيه «الخبر العاجل» (Shell): فتح تبويب بعينه — رسائل الإدارة مع
  // معرّف المحادثة، أو تبويب الإشراف — مع التمرير للمحتوى.
  useEffect(() => {
    const allowedTabs = ['programs', 'supervision', 'lectures', 'guide', 'payments', 'deliverables', 'notifications', 'messages', 'thesis', 'transcript', 'certs']
    const onOpenTab = (event: Event) => {
      const detail = (event as CustomEvent<any>).detail || {}
      if (detail.tab === 'messages' && detail.admissionId) setAdminMessagesAdmissionId(String(detail.admissionId))
      if (detail.tab && (allowedTabs.includes(detail.tab) || detail.tab === 'researcher')) {
        setDashboardTab(detail.tab)
        window.dispatchEvent(new CustomEvent('aact:scroll-dashboard-content'))
      }
    }
    window.addEventListener('aact:dashboard-tab', onOpenTab as EventListener)
    return () => window.removeEventListener('aact:dashboard-tab', onOpenTab as EventListener)
  }, [])

  useEffect(() => {
    const cancel = () => {
      notificationVersion.current++
      if (notifMarkTimerRef.current) window.clearTimeout(notifMarkTimerRef.current)
    }
    const reset = clearNotificationState
    const refresh = () => {
      if (dashboardTab === 'notifications') void loadNotifications(0, false)
    }
    window.addEventListener(notificationReset, reset)
    window.addEventListener(notificationRefresh, refresh)
    window.addEventListener('focus', refresh)
    if (dashboardTab === 'notifications') void loadNotifications(0)
    return () => {
      cancel()
      window.removeEventListener(notificationReset, reset)
      window.removeEventListener(notificationRefresh, refresh)
      window.removeEventListener('focus', refresh)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashboardTab, user?.id, user?.role])

  // Keep availability scoped to the selected program; ignore stale responses.
  useEffect(() => {
    let cancelled = false
    const query = selectedProgramId ? '?programId=' + encodeURIComponent(selectedProgramId) : ''
    const finish = (visible: boolean) => {
      if (cancelled) return
      setLectureAvailability({ programId: selectedProgramId, visible })
      if (!visible && selectedProgramId) setDashboardTab(tab => tab === 'lectures' ? 'programs' : tab)
    }
    fetch('/api/my/lectures' + query, { cache: 'no-store' })
      .then(res => finish(res.ok))
      .catch(() => finish(false))
    return () => { cancelled = true }
  }, [selectedProgramId])

  // The guide belongs to the selected program, not merely to the student's account.
  useEffect(() => {
    if (!selectedProgramId || selectedArchiveMode) return
    let cancelled = false
    const finish = (video: { introText: string; videoUrl: string } | null) => {
      if (cancelled) return
      setGuideAvailability({ programId: selectedProgramId, video })
      if (!video) setDashboardTab(tab => tab === 'guide' ? 'programs' : tab)
    }
    fetch('/api/my/guide-video?programId=' + encodeURIComponent(selectedProgramId), { cache: 'no-store' })
      .then(async res => {
        const data = res.ok ? await res.json().catch(() => null) : null
        finish(data?.guide?.videoUrl ? { introText: String(data.guide.introText || ''), videoUrl: String(data.guide.videoUrl) } : null)
      })
      .catch(() => finish(null))
    return () => { cancelled = true }
  }, [selectedProgramId, selectedArchiveMode, active?.status])

  const displayStudyGuides = useMemo(() => studyGuides.map((guide) => ({
    ...guide,
    title: cleanAcademicOutput(guide.title, 220),
    overview: cleanAcademicOutput(guide.overview, 5000),
    objectives: sanitizeAcademicList(guide.objectives, ['فهم محاور البرنامج وربطها بالتطبيق المهني'], 10, 220),
    keyTerms: sanitizeAcademicList(guide.keyTerms, [], 18, 90),
    activities: sanitizeAcademicList(guide.activities, ['اقرأ المحاور المحددة واكتب ملخصاً تطبيقياً قصيراً.'], 8, 300),
    discussionQuestions: sanitizeAcademicList(guide.discussionQuestions, ['كيف يمكن توظيف هذا المحور في حالة مهنية؟'], 10, 320),
    sections: (guide.sections || []).map((section, i) => ({
      ...section,
      title: cleanAcademicOutput(section.title || `محور دراسي ${i + 1}`, 180),
      summary: cleanAcademicOutput(section.summary || 'محور منظم من الكتب المقررة.', 1600),
      outcomes: sanitizeAcademicList(section.outcomes || [], ['شرح المحور وربطه بالتطبيق المهني'], 5, 180),
      sourceTitles: sanitizeAcademicList(section.sourceTitles || [], ['بنك المعرفة'], 5, 160),
    })).filter((section) => section.title && section.summary && !looksLikeBrokenGeneratedArabic(`${section.title}. ${section.summary}`)),
  })).filter((guide) => guide.title && guide.overview && !looksLikeBrokenGeneratedArabic(`${guide.title}. ${guide.overview}`)), [studyGuides])

  // Load my programs
  const loadList = useCallback(async () => {
    try {
      // الأولوية لظهور البرامج المسجلة بسرعة؛ لا ننتظر الشات والذاكرة والشارات حتى تظهر قائمة «برامجي».
      // فشل تحميل التسجيلات لا يُبتلع بصمت: نعرض حالة خطأ مع إعادة محاولة بدل اعتبار الطالب غير مسجل.
      let enrollmentsFailed = false
      const [p, e] = await Promise.all([
        api<{ programs: any[] }>('/api/programs?summary=1'),
        api<{ enrollments: MyEnrollment[] }>('/api/my/enrollments').catch(() => {
          enrollmentsFailed = true
          return { enrollments: [] as MyEnrollment[] }
        }),
      ])
      const ownedEnrollments = e.enrollments || []
      const visibleEnrollments = campusProgramme ? ownedEnrollments.filter(item => item.programId === campusProgramme) : ownedEnrollments
      setPrograms(campusProgramme ? p.programs.filter(item => item.id === campusProgramme) : p.programs)
      setEnrollments(visibleEnrollments)
      setEnrollmentsLoadError(enrollmentsFailed)

      setServiceDeliverablesLoading(true)
      Promise.all([
        api<{ messages: ChatMsg[] }>('/api/chat').catch(() => ({ messages: [] as ChatMsg[] })),
        api<{ memory: AcademicMemorySnapshot | null }>('/api/my/academic-memory').catch(() => ({ memory: null })),
        api<{ earned: MicroCredentialCard[]; available: MicroCredentialCard[] }>('/api/my/micro-credentials').catch(() => ({ earned: [], available: [] })),
        api<StudentDashboardSummary>('/api/my/dashboard-summary').catch(() => null),
        api<{ deliverables: ServiceDeliverableRow[] }>('/api/service-deliverables').catch(() => ({ deliverables: [] as ServiceDeliverableRow[] })),
      ]).then(([c, m, mc, summary, deliverablesRes]) => {
        setLastChats(c.messages.slice(-2))
        setAcademicMemory(m.memory || null)
        setEarnedMicroCredentials(mc.earned || [])
        setAvailableMicroCredentials(mc.available || [])
        if (summary) setStudentSummary(summary)
        setServiceDeliverables(deliverablesRes.deliverables || [])
      }).catch(() => {}).finally(() => setServiceDeliverablesLoading(false))

      return visibleEnrollments
    } catch {
      setServiceDeliverablesLoading(false)
      return []
    }
  }, [campusProgramme])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const enrolls = await loadList()
      if (cancelled) return
      // Prefer the requested enrolled program on return from a learning item.
      const requestedProgramId = campusProgramme ?? useAppStore.getState().activeProgramId
      const exact = enrolls.find((x) => x.programId === requestedProgramId && x.status !== 'PENDING_PAYMENT' && x.status !== 'WAITING_HUMAN_COHORT')
      if (campusProgramme) {
        if (!exact) { setCampusProgrammeUnavailable(true); return }
        await open(exact.programId)
        return
      }
      const selected = exact || enrolls.find((x) => x.status !== 'PENDING_PAYMENT' && x.status !== 'WAITING_HUMAN_COHORT')
      if (selected) await open(selected.programId)
    })()
    return () => { cancelled = true }
  }, [campusProgramme, loadList])

  const open = async (programId: string, refreshStudy = false) => {
    if (campusProgramme && programId !== campusProgramme) return
    if (refreshStudy && requestedProgramRef.current !== programId) return
    requestedProgramRef.current = programId
    const sequence = ++openSequence.current
    if (!refreshStudy) setLoadingActive(true)
    try {
      const d = await api<ProgressData>(`/api/progress?programId=${programId}`)
      if (sequence !== openSequence.current) return
      const outsideCampusScope = campusProgramme && (d.program?.id !== campusProgramme || d.status === 'PENDING_PAYMENT' || d.status === 'WAITING_HUMAN_COHORT' ||
        (d.archiveMode && ['supervision', 'thesis'].includes(new URLSearchParams(window.location.search).get('tab') || '')))
      if (outsideCampusScope) {
        setCampusProgrammeUnavailable(true)
        return
      }
      const switched = Boolean(active && active.program.id !== programId)
      if (switched) {
        setGuideAvailability(null)
        setLectureAvailability(null)
      }
      setDashboardTab(tab => {
        if (d.archiveMode && ['guide', 'supervision', 'thesis'].includes(tab)) return 'programs'
        if (tab === 'thesis' && d.researchRequired !== true) return 'programs'
        // Availability must be rechecked for the new program before showing these tabs.
        if (switched && ['guide', 'lectures'].includes(tab)) return 'programs'
        return tab
      })
      useAppStore.setState({ activeProgramId: programId })
      setActive(d)
      setEnrollments(prev => prev.map(e => e.id === d.enrollmentId ? { ...e, status: d.status } : e))
      if (!refreshStudy) {
        setAssignments([])
        setStudyGuides([])
        setStudyScheduleItems([])
        const destination = !switched && !landed.current ? dashboardDestination(window.location.search) : null
        setProgramSection(destination?.section === 'schedule' || destination?.section === 'content' ? destination.section : 'academic')
        if (destination?.content) setProgramContentTab(destination.content)
      }
      Promise.all([
        api<{ assignments: StudentAssignment[] }>(`/api/assignments?programId=${programId}`).catch(() => null),
        api<{ guides: StudentStudyGuide[] }>(`/api/study-guides?programId=${programId}`).catch(() => null),
        api<{ items: StudentStudyScheduleItem[] }>(`/api/study-schedule?programId=${programId}`).catch(() => null),
      ])
        .then(([a, g, schedule]) => {
          if (sequence !== openSequence.current) return
          if (a) setAssignments(a.assignments || [])
          if (g) setStudyGuides(g.guides || [])
          if (schedule) setStudyScheduleItems(schedule.items || [])
          if (refreshStudy && (!a || !g || !schedule)) toast({ title: 'تعذر تحديث بعض بيانات الدراسة', description: 'حالة التسجيل محدّثة. أعد تحديث البرنامج لتحميل البيانات المتبقية.', variant: 'destructive' })
        })
        .catch(() => null)
    } catch (e: any) {
      if (sequence === openSequence.current) {
        requestedProgramRef.current = useAppStore.getState().activeProgramId
        if (campusProgramme) setCampusProgrammeUnavailable(true)
        else toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
      }
    } finally {
      if (sequence === openSequence.current) setLoadingActive(false)
    }
  }

  const doMarkReadyForSemesterExam = async (semester: number): Promise<boolean> => {
    if (!active) return false
    try {
      const res = await api<{ ok: boolean; message: string }>(`/api/progress`, {
        method: 'POST',
        body: JSON.stringify({ action: 'READY_FOR_EXAM', programId: active.program.id, semester }),
      })
      toast({ title: 'تم تحديث جاهزية الامتحان', description: res.message })
      await open(active.program.id, true)
      return true
    } catch (e: any) {
      toast({ title: 'تعذر تفعيل الامتحان', description: e.message, variant: 'destructive' })
      return false
    }
  }

  // نفعّل الامتحان أولًا، ثم نحفظ قرار الطالب؛ فشل تفعيل الامتحان
  // لا يجوز أن يترك طلب إغلاق مبكر محفوظًا بالخطأ.
  const markReadyForSemesterExam = async (semester: number) => {
    if (!active) return
    const exam = (active.semesterExams || []).find((item) => item.semester === semester)
    if (exam?.activityWindow?.open === false) {
      toast({ title: 'الفصل غير متاح حاليًا', description: exam.activityWindow.message || 'راجع حالة الالتماس.', variant: 'destructive' })
      return
    }
    if (active.decisionActive) {
      if (!exam?.decisionBrief) {
        toast({
          title: 'تعذر التحقق من حالة الفصل',
          description: 'لم تُقرأ حالة أعمالك وموعد الفصل بصورة مكتملة. أعد فتح البرنامج قبل اتخاذ قرار الإنهاء.',
          variant: 'destructive',
        })
        return
      }
      setDecisionDialog({ semester, mode: 'ready' })
      return
    }
    await doMarkReadyForSemesterExam(semester)
  }

  const confirmDecisionDialog = async (intent: 'EARLY_FINISH' | 'CONTINUE', consentToZeros: boolean) => {
    if (!active || !decisionDialog) return
    const { semester, mode } = decisionDialog
    setDecisionBusy(true)
    let readinessActivated = false
    try {
      if (mode === 'ready') {
        // Never store an irreversible early-finish intent if the exam
        // readiness action failed (tuition gate, progression gate, etc.).
        readinessActivated = await doMarkReadyForSemesterExam(semester)
        if (!readinessActivated) return
      }
      const res = await api<{ ok: boolean; decision?: { status?: string } | null }>(`/api/progress`, {
        method: 'POST',
        body: JSON.stringify({ action: 'SEMESTER_DECISION', programId: active.program.id, semester, intent, consentToZeros }),
      })
      setDecisionDialog(null)
      toast({
        title: res.decision?.status === 'RAISED' ? 'تم رفع نتيجتك للإدارة' : 'تم حفظ قرارك',
        description:
          res.decision?.status === 'RAISED'
            ? 'نتيجتك الآن عند الإدارة بانتظار الاعتماد.'
            : intent === 'EARLY_FINISH'
              ? 'طلب الإنهاء المبكر محفوظ — يُرفع عند اكتمال تصحيح امتحان الفصل ودرجاتك المعلّقة.'
              : 'اخترت استكمال أعمال الفصل — لا تُرفع نتيجتك إلا بطلبك أو عند انتهاء فترة الفصل.',
      })
      await open(active.program.id, true)
    } catch (e: any) {
      toast({
        title: readinessActivated ? 'تفعّل الامتحان لكن لم يُحفظ قرار الفصل' : 'تعذر حفظ القرار',
        description: readinessActivated
          ? 'يمكنك تقديم الامتحان الآن، لكن طلب الرفع لم يُحفظ. افتح النافذة مجددًا وحدد اختيارك. لا يوجد طلب رفع ضمني.'
          : e.message,
        variant: 'destructive',
      })
    } finally {
      setDecisionBusy(false)
    }
  }

  const withdrawDecision = async (semester: number) => {
    if (!active) return
    setDecisionBusy(true)
    try {
      await api(`/api/progress`, {
        method: 'POST',
        body: JSON.stringify({ action: 'SEMESTER_DECISION_WITHDRAW', programId: active.program.id, semester }),
      })
      toast({ title: 'تم سحب طلب الرفع', description: 'يمكنك استكمال أعمال الفصل والرفع مجددًا قبل انتهاء فترته.' })
      await open(active.program.id, true)
    } catch (e: any) {
      toast({ title: 'تعذر سحب الطلب', description: e.message, variant: 'destructive' })
    } finally {
      setDecisionBusy(false)
    }
  }

  const submitAssignment = async (assignmentId: string) => {
    const scrollBeforeSubmit = typeof window !== 'undefined' ? window.scrollY : 0
    const draft=assignments.find(a=>a.id===assignmentId)?.draft
    const draftKey=draft?.scope ?? assignmentId
    const answerText = (assignmentDrafts[draftKey] ?? draft?.value ?? '').trim()
    const file = assignmentFiles[assignmentId]
    if (!answerText && !file) {
      toast({ title: 'تنبيه', description: 'اكتب إجابتك أو أرفق ملف الواجب قبل التسليم', variant: 'destructive' })
      return
    }
    setSubmittingAssignmentId(assignmentId)
    try {
      const fd = new FormData()
      fd.append('assignmentId', assignmentId)
      if(draft) fd.append('draftScope',draft.scope)
      fd.append('answerText', answerText)
      if (file) fd.append('file', file)
      await api('/api/assignments', { method: 'POST', body: fd })
      setAssignmentDrafts((prev) => ({ ...prev, [draftKey]: '' }))
      setAssignmentFiles((prev) => ({ ...prev, [assignmentId]: null }))
      if (active) await open(active.program.id, true)
      window.setTimeout(() => window.scrollTo({ top: scrollBeforeSubmit, behavior: 'smooth' }), 80)
      toast({ title: 'تم تسليم الواجب', description: 'سيظهر في لوحة الإدارة للتصحيح والمراجعة' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setSubmittingAssignmentId(null)
    }
  }

  // توجيه غير المسجل لصفحة الدخول — داخل useEffect لا أثناء الرسم (منع side-effect في render)
  useEffect(() => {
    if (!user) navigate('auth')
  }, [user, navigate])

  useEffect(() => {
    if (!user || campusProgramme) return
    const academicTabs = ['programs', 'supervision', 'thesis', 'transcript', 'certs']
    if (!studentSummary && serviceDeliverablesLoading) return
    const hasStudySummary = (studentSummary?.summary?.studyRequests || 0) > 0 || !!studentSummary?.summary?.latestStudy
    const hasServiceSummary = (studentSummary?.summary?.serviceRequests || 0) > 0 || serviceDeliverables.length > 0
    if (enrollments.length === 0 && !hasStudySummary && !hasServiceSummary) {
      navigate('programs')
      return
    }
    if (enrollments.length === 0 && academicTabs.includes(dashboardTab)) {
      setDashboardTab(hasServiceSummary && !hasStudySummary ? 'deliverables' : 'payments')
    }
    if (hasStudySummary && !hasServiceSummary && dashboardTab === 'deliverables') {
      setDashboardTab('payments')
    }
  }, [user, campusProgramme, enrollments.length, serviceDeliverables.length, serviceDeliverablesLoading, dashboardTab, studentSummary, navigate])

  if (!user) {
    return null
  }
  if (campusProgramme && (campusProgrammeUnavailable || active?.program.id !== campusProgramme)) {
    return <p className="p-6 text-sm" role={campusProgrammeUnavailable ? 'alert' : 'status'}>
      {campusProgrammeUnavailable
        ? 'لا يمكن فتح البرنامج المحدد من تسجيلك الحالي. ارجع للمقر وراجع حالة التسجيل أو الدفع.'
        : 'جارٍ التحقق من تسجيلك في البرنامج المحدد…'}
    </p>
  }

  const hasStudyApplication = (studentSummary?.summary?.studyRequests || 0) > 0 || !!studentSummary?.summary?.latestStudy
  const hasServiceApplication = (studentSummary?.summary?.serviceRequests || 0) > 0 || serviceDeliverables.length > 0
  const hasProgramDashboard = enrollments.length > 0
  const showResearchTab = hasProgramDashboard && active?.researchRequired === true && !active.archiveMode
  const hasStudyIdentity = hasProgramDashboard || hasStudyApplication
  const showDeliverablesTab = !hasStudyIdentity || hasServiceApplication
  const myProgramIds = new Set(enrollments.map((e) => e.programId))
  const activeTeachingModeLabel = active ? approvedTeachingModeLabel(enrollments.find((e) => e.programId === active.program.id)?.approvedTeachingMode) : null
  const available = hasProgramDashboard ? programs.filter((p) => !myProgramIds.has(p.id)) : []
  const activeAcademicProfile = active ? buildAcademicProgramProfile(active.program) : null
  const curriculumReady = !!active?.program.curriculumReadiness?.approved
  const curriculumMessage = active?.program.curriculumReadiness?.message || 'جاري تجهيز المنهج الأكاديمي لهذا التخصص. سيتم تجهيز الكتب والوحدات خلال 24 ساعة.'
  const academicNextAction = academicMemory?.recommendedNextActions?.slice(-1)[0]
  const memoryUpdatedAt = academicMemory?.updatedAt || academicMemory?.lastInteractionAt
  const formatMemoryDate = (value?: string | null) => {
    if (!value) return 'لم تُحدّث بعد'
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? 'لم تُحدّث بعد' : date.toLocaleDateString('ar-EG')
  }

  const currentStudentAction = (() => {
    if (active?.archiveMode) return {
      title: active.archiveMode === 'GRADUATED' ? 'تخرّجت من هذا البرنامج' : 'انتهت مدة هذا البرنامج',
      text: active.archiveMode === 'GRADUATED' ? 'مواد البرنامج ونتائجك متاحة للمراجعة، وشهادتك في تبويب الشهادات.' : 'مواد البرنامج ونتائجك متاحة للمراجعة. يمكنك تقديم طلب تجديد مع توضيح السبب.',
      tab: 'programs',
    }
    if (studentSummary?.summary?.requiredAction) {
      const a = studentSummary.summary.requiredAction
      if (a.target !== 'thesis' || showResearchTab) return { title: a.title, text: a.body, tab: a.target }
    }
    if (!active) return null
    const pendingAssignment = assignments.find((a) => !a.submission || a.submission.status === 'NEEDS_REVISION')
    if (pendingAssignment) return { title: 'واجب مطلوب الآن', text: `أكمل واجب «${pendingAssignment.title}» قبل الامتحان النهائي للفصل.`, tab: 'programs' }
    const unitExam = active.units.find((u) => u.examId && !u.examPassed)
    if (unitExam) return { title: 'اختبار فصلي مطلوب', text: `اجتز اختبار وحدة «${unitExam.title}» لاستكمال متطلبات الفصل.`, tab: 'programs' }
    const nextExam = (active.semesterExams || []).find((e: any) => !e.passed)
    if (nextExam) {
      const r = nextExam.readiness
      const tuitionGate = nextExam.tuitionGate
      const tuitionLocked = Boolean(tuitionGate && !tuitionGate.allowed)
      return {
        title: tuitionLocked ? 'سداد الرسوم مطلوب قبل الامتحان' : r?.readyMarked ? 'ابدأ الامتحان النهائي للفصل' : 'أكد جاهزيتك للامتحان النهائي',
        text: tuitionLocked
          ? tuitionGate?.message || 'أكمل سداد الرسوم المطلوبة لفتح امتحان الفصل.'
          : r?.readyMarked
          ? `زر بدء امتحان ${nextExam.title} أصبح متاحًا.`
          : `راجع المتطلبات ثم اضغط «جاهز للامتحان» لتفعيل زر البدء.`,
        tab: 'programs',
      }
    }
    if (showResearchTab) return { title: 'تابع بحث التخرج', text: 'أكملت متطلبات الدراسة الأساسية لهذا البرنامج. تابع مسار البحث وفق قواعد تسجيلك.', tab: 'thesis' }
    if (active.researchRequired === false) return { title: 'تابع تخرجك وشهادتك', text: 'تابع اعتماد نتائجك واستكمال متطلبات التخرج وإصدار الشهادة.', tab: 'certs' }
    return { title: 'تابع متطلبات تسجيلك', text: 'راجع الإدارة للتحقق من القواعد الأكاديمية لهذا التسجيل.', tab: 'programs' }
  })()

  const semesterStudyPlans = active?.semesterExams?.map((exam: any) => {
    const semester = exam.semester
    const semesterBooks = (active.program.books || []).filter((b) => !b.semester || b.semester === semester)
    const semesterUnits = (active.program.units || []).filter((u) => active.units.some((au) => au.id === u.id))
    const semesterAssignments = assignments.filter((a) => a.semester === semester)
    const hours = Math.max(20, Number(active.program.hours || 60))
    const booksHours = Math.max(4, Math.round(hours * 0.45))
    const unitsHours = Math.max(4, Math.round(hours * 0.3))
    const assignmentsHours = Math.max(2, Math.round(hours * 0.15))
    const revisionHours = Math.max(2, hours - booksHours - unitsHours - assignmentsHours)
    return { semester, exam, semesterBooks, semesterUnits, semesterAssignments, hours, booksHours, unitsHours, assignmentsHours, revisionHours }
  }) || []

  // التجميع بالفصل أولًا ثم الأسبوع — تجميع الأسبوع وحده كان يخلط
  // أسبوع 1 من الفصل الأول مع أسبوع 1 من الفصل الثاني في مجموعة واحدة.
  const publishedScheduleGrouped = studyScheduleItems.reduce<Record<string, StudentStudyScheduleItem[]>>((acc, item) => {
    const key = `${item.semester}:${item.week}`
    acc[key] = acc[key] || []
    acc[key].push(item)
    return acc
  }, {})
  const publishedScheduleWeeks = Object.entries(publishedScheduleGrouped)
    .map(([key, weekItems]) => {
      const [semester, week] = key.split(':').map(Number)
      return { semester, week, items: weekItems.sort((a, b) => (a.dayOffset || 0) - (b.dayOffset || 0) || a.order - b.order) }
    })
    .sort((a, b) => a.semester - b.semester || a.week - b.week)

  const formatScheduleDate = (value?: string | null) => {
    if (!value) return ''
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('ar-EG')
  }

  const handleSemesterExamAction = (exam: any) => {
    if (!active) return
    const readiness = exam.readiness
    const tuitionGate = exam.tuitionGate
    const tuitionLocked = Boolean(tuitionGate && !tuitionGate.allowed)
    const prereqLocked = exam.semester > 1 && exam.progression?.open !== true
    const locked = prereqLocked || tuitionLocked || !readiness?.readyMarked || (exam.activityWindow?.open === false && !exam.activityWindow.canResume)
    if (locked) return
    return openExam(exam.id, 'final')
  }

  // اسم الفصل بالعربية للعرض: الأول / الثاني، ثم الرقم لما بعدهما.
  const semesterLabel = (semester: number) =>
    semester === 1 ? 'الأول' : semester === 2 ? 'الثاني' : `${semester}`

  // فصل الوحدة من الحقل الذي يرجعه GET /api/progress (افتراضي 1 للتوافق).
  const unitSemesterOf = (u: UnitInfo) => u.semester ?? 1

  // يستخدم كل صف نتيجة حارس الانتقال المحسوبة للخادم حتى لو لم
  // يُنشر امتحان الفصل بعد. الحالة غير المعروفة تبقى مقفلة بوضوح.
  const unitLockedReason = (u: UnitInfo): string | null => {
    const semester = unitSemesterOf(u)
    if (semester <= 1 || u.progression?.open === true) return null
    const reason = u.progression?.reasons?.[0] || 'تعذر التحقق من حالة الفصل؛ حدّث الصفحة وأعد المحاولة'
    return `الفصل ${semesterLabel(semester)} — ${reason}`
  }

  // يرجع true إن كانت الوحدة مقفلة، بعد عرض السبب في مكانه.
  const isUnitLocked = (u: UnitInfo): boolean => {
    const lockedReason = unitLockedReason(u)
    if (!lockedReason) return false
    toast({ title: `الفصل ${semesterLabel(unitSemesterOf(u))} مقفل`, description: lockedReason })
    return true
  }

  // فتح وحدة مقفلة يعرض السبب بدل التنقل إلى صفحة فارغة.
  const openUnitGuarded = (u: UnitInfo) => {
    if (isUnitLocked(u)) return
    return openUnit(u.id)
  }

  const openUnitExamGuarded = (u: UnitInfo) => {
    if (isUnitLocked(u)) return
    if (u.examId) return openExam(u.examId)
  }

  // تجميع الوحدات حسب الفصل لعرضها تحت عنواني الفصلين.
  const unitsBySemester = (() => {
    const groups = new Map<number, UnitInfo[]>()
    for (const u of active?.units || []) {
      const semester = unitSemesterOf(u)
      const list = groups.get(semester) || []
      list.push(u)
      groups.set(semester, list)
    }
    return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([semester, units]) => ({ semester, units }))
  })()

  const openStudyScheduleItem = (item: StudentStudyScheduleItem) => {
    if (item.unitId) {
      const unit = active?.units.find((candidate) => candidate.id === item.unitId)
      if (unit) return openUnitGuarded(unit)
      toast({ title: 'هذه الوحدة غير متاحة في البرنامج الحالي' })
      return
    }
    if (item.examId) {
      const exam = (active?.semesterExams || []).find((candidate: any) => candidate.id === item.examId)
      if (exam) return handleSemesterExamAction(exam)
      setProgramSection('content')
      toast({ title: 'هذا الامتحان غير متاح بعد' })
      return
    }
    if (item.assignmentId || item.studyGuideId) {
      setProgramSection('content')
      return
    }
  }

  const aiSupervisorAccess = studentSummary?.aiSupervisorAccess
  const aiSupervisorAllowed = !active?.archiveMode && !!aiSupervisorAccess?.allowed
  const aiSupervisorBlockedReason = active?.archiveMode ? 'أُغلق الإشراف الأكاديمي لهذا البرنامج.' : aiSupervisorAccess?.reason || 'يتاح المشرف الذكي بعد سداد رسوم التقديم وتفعيل الإشراف من الإدارة.'
  const openAiSupervisor = () => {
    if (!aiSupervisorAllowed) {
      toast({ title: 'المشرف الذكي غير مفعل بعد', description: aiSupervisorBlockedReason, variant: 'destructive' })
      return
    }
    navigate('chat')
  }

  const scrollToDashboardContent = () => {
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('aact:scroll-dashboard-content'))
  }

  const selectDashboardTab = (tab: string) => {
    if (tab !== 'payments') setResearchInvoice(undefined)
    setDashboardTab(tab === 'thesis' && !showResearchTab ? 'programs' : tab)
    scrollToDashboardContent()
  }

  // Clicking an admin-message notification opens that admin conversation and marks
  // the notification read. Other notification types keep their current behavior.
  const openAdminMessageNotification = (n: any) => {
    if (n.type !== 'ADMIN_MESSAGE' && !/^\/?admin-messages:/i.test(String(n.link || '').trim())) return
    const admissionId = String(n.link || '').trim().replace(/^\/?admin-messages:/i, '')
    if (!admissionId) return
    setAdminMessagesAdmissionId(admissionId)
    selectDashboardTab('messages')
  }

  // كبس أي إشعار في التبويب: رسائل الإدارة تفتح محادثتها (السلوك القائم)، وغيرها
  // يُعلَّم مقروءاً وينقل مباشرة لتبويبه أو صفحته الفعلية.
  const openNotificationItem = async (n: any) => {
    if (notifMarkTimerRef.current) window.clearTimeout(notifMarkTimerRef.current)
    try {
      if (n.read) await notificationRequest(user, '/api/notifications?take=1')
      else await notificationRequest(user, '/api/notifications', JSON.stringify({ id: n.id }))
    } catch {
      return
    } finally {
      window.dispatchEvent(new Event(notificationRefresh))
    }
    if (n.type === 'ADMIN_MESSAGE' || /^\/?admin-messages:/i.test(String(n.link || '').trim())) {
      openAdminMessageNotification(n)
      return
    }
    const rawLink = String(n.link || '').trim()
    if (/^\/campus\/graduation\/[a-zA-Z0-9_-]{1,128}$/.test(rawLink)) {
      window.location.assign(rawLink)
      return
    }
    let params: URLSearchParams | undefined
    if (rawLink) {
      try {
        const url = new URL(rawLink, window.location.origin)
        if (url.origin === window.location.origin) {
          params = url.searchParams
          const parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p))
          if (parts[0] === 'dashboard' && parts[1] === 'program' && parts[2]) {
            openProgram(parts[2], params.get('section') === 'schedule' ? 'schedule' : undefined)
            void open(parts[2])
            selectDashboardTab(resolveDashboardTabForNotification(n, params) || 'programs')
            return
          }
          if (parts[0] === 'apply' || params.get('view') === 'apply') {
            navigate('apply', params.get('tab') === 'track' ? { tab: 'track' } : {})
            return
          }
        }
      } catch {
        // fall back to tab resolution below
      }
    }
    const target = resolveDashboardTabForNotification(n, params)
    if (target) selectDashboardTab(target)
  }

  const openProgramWorkspace = (section: string, contentTab?: string) => {
    setDashboardTab('programs')
    setProgramSection(section)
    if (contentTab) setProgramContentTab(contentTab)
    scrollToDashboardContent()
  }

  const dashboardTabOptions = [
    { value: 'programs', label: 'الرئيسية والمقرر والكتاب', show: hasProgramDashboard },
    { value: 'supervision', label: 'المشرف الذكي وحواراته ونقاط القوة', show: hasProgramDashboard && !active?.archiveMode },
    { value: 'lectures', label: 'المحاضرات واللقاءات', show: hasProgramDashboard && lecturesVisible },
    { value: 'guide', label: 'شرح خطوات الدراسة واجتياز الامتحانات في المنصة', show: hasProgramDashboard && guideVisible },
    { value: 'payments', label: 'المدفوعات والرسوم', show: true },
    { value: 'deliverables', label: 'المخرجات والخدمات', show: showDeliverablesTab },
    { value: 'notifications', label: 'الإشعارات والتنبيهات', show: true },
    { value: 'messages', label: 'رسائل الإدارة', show: true },
    { value: 'thesis', label: 'بحث التخرج والمناقشة', show: showResearchTab },
    { value: 'transcript', label: 'السجل الأكاديمي', show: hasProgramDashboard },
    { value: 'certs', label: 'الشهادات', show: hasProgramDashboard },
  ].filter((item) => item.show)

  const primaryStudentCards = [
    {
      key: 'guide',
      title: 'شرح خطوات الدراسة واجتياز الامتحانات في المنصة',
      text: 'شاهد الفيديو لتتعلم كيف تدرس من المنصة خطوة بخطوة',
      icon: <PlayCircle className="h-8 w-8 text-amber-600" />,
      action: () => selectDashboardTab('guide'),
      show: hasProgramDashboard && guideVisible && !active?.archiveMode,
      tone: 'from-amber-50 to-white border-amber-100',
    },
    {
      key: 'book',
      title: 'المقرر والكتاب',
      text: `${(active?.program.books || []).length} كتاب/مصدر · افتح المواد المقررة`,
      icon: <BookOpen className="h-8 w-8 text-rose-500" />,
      action: () => openProgramWorkspace('content', 'books'),
      show: hasProgramDashboard,
      tone: 'from-rose-50 to-white border-rose-100',
    },
    {
      key: 'units',
      title: 'الوحدات والواجبات',
      text: `${active?.units.length || 0} وحدة · ${assignments.length} واجب`,
      icon: <ClipboardCheck className="h-8 w-8 text-emerald-600" />,
      action: () => openProgramWorkspace('content'),
      show: !active?.archiveMode && hasProgramDashboard,
      tone: 'from-emerald-50 to-white border-emerald-100',
    },
    {
      key: 'lectures',
      title: 'المحاضرات واللقاءات',
      text: lecturesVisible ? 'افتح اللقاءات والمحاضرات من هنا' : 'تظهر عند تفعيل اللقاءات',
      icon: <Video className="h-8 w-8 text-blue-600" />,
      action: () => selectDashboardTab('lectures'),
      show: hasProgramDashboard && lecturesVisible,
      tone: 'from-blue-50 to-white border-blue-100',
    },
    {
      key: 'exams',
      title: 'الامتحانات',
      text: `${active?.semesterExams?.length || 0} امتحان نهائي · اختبارات الوحدات داخل الوحدات`,
      icon: <ListChecks className="h-8 w-8 text-violet-600" />,
      action: () => openProgramWorkspace('content', 'exams'),
      show: !active?.archiveMode && hasProgramDashboard,
      tone: 'from-violet-50 to-white border-violet-100',
    },
    {
      key: 'schedule',
      title: 'الجدول الدراسي',
      text: publishedScheduleWeeks.length ? `${publishedScheduleWeeks.length} أسبوع منشور` : 'خطة الفصول والمواد',
      icon: <ScrollText className="h-8 w-8 text-sky-600" />,
      action: () => openProgramWorkspace('schedule'),
      show: !active?.archiveMode && hasProgramDashboard,
      tone: 'from-sky-50 to-white border-sky-100',
    },
    {
      key: 'payments',
      title: 'المدفوعات والرسوم',
      text: `${studentSummary?.summary.unpaidPayments || 0} دفعة تحتاج متابعة`,
      icon: <Banknote className="h-8 w-8 text-amber-600" />,
      action: () => selectDashboardTab('payments'),
      show: true,
      tone: 'from-amber-50 to-white border-amber-100',
    },
  ].filter((item) => item.show)

  const pulseNotice = (active?.archiveMode === 'GRADUATED' ? null : currentStudentAction) || (studentSummary?.unread
    ? { title: 'إشعارات جديدة تحتاج قراءة', text: `لديك ${studentSummary.unread} إشعار غير مقروء داخل المنصة.`, tab: 'notifications' }
    : lecturesVisible && hasProgramDashboard
      ? { title: 'تابع اللقاءات والمحاضرات', text: 'عند نشر لقاء مباشر أو محاضرة ستجدها في قسم المحاضرات واللقاءات.', tab: 'lectures' }
      : null)

  return (
    <div data-testid="student-dashboard-layout" className="aact-fade-in @container/dashboard mx-auto w-full min-w-0 max-w-[1600px] px-3 py-5 sm:px-4 sm:py-8">
      <div className="mb-5 rounded-[2rem] border border-white/80 bg-white/90 p-3 shadow-sm backdrop-blur">
        <div className="grid min-w-0 gap-3 @min-[1050px]/dashboard:grid-cols-[minmax(0,1fr)_minmax(0,420px)_auto] @min-[1050px]/dashboard:items-center">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#0f2b46] via-[#1f4f86] to-[#2f6df6] text-lg font-black text-white shadow-sm">
              {(user.name || 'ط')[0]}
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="break-words text-xl font-black text-[#0f2b46] sm:text-2xl">أهلاً {user.name}</h1>
              <p className="mt-0.5 break-words text-xs font-bold text-slate-500">{hasStudyIdentity ? (hasProgramDashboard ? `${active?.program.titleAr || 'رحلتك التدريبية'} في مكان واحد` : 'طلبك الدراسي قيد المتابعة حتى تفعيل التسجيل') : 'طلباتك وخدماتك ومخرجاتك في مكان واحد'}</p>
            </div>
          </div>
          <div className="hidden rounded-2xl border border-[#0f2b46]/10 bg-slate-50 px-4 py-3 text-xs font-bold text-slate-400 @min-[1050px]/dashboard:flex @min-[1050px]/dashboard:items-center @min-[1050px]/dashboard:justify-between">
            <span>ابحث في محاضراتك وكتبك وواجباتك...</span>
            <span className="rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-[10px] text-slate-400">Ctrl + K</span>
          </div>
          <div className="flex flex-wrap justify-start gap-2 @min-[1050px]/dashboard:justify-end">
            <a href="/campus?from=student" className="inline-flex min-h-11 items-center rounded-2xl bg-[#0f2b46] px-4 text-sm font-black text-[#f5d878] hover:bg-[#163b60]">دخول مقر الأكاديمية</a>
            {trainerPortalOwner === user.id && <Button asChild variant="outline" className="h-11 rounded-2xl font-bold"><Link href="/trainer">بوابة المدرّب</Link></Button>}
            <Button type="button" variant="outline" onClick={() => selectDashboardTab('notifications')} className="relative h-11 rounded-2xl border-slate-200 bg-white px-3 text-[#0f2b46] hover:bg-slate-50">
              <Bell className="h-4 w-4" />
              {!!studentSummary?.unread && <span className="absolute -right-1 -top-1 rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-black text-white">{studentSummary.unread}</span>}
            </Button>
            <Button disabled={!!active?.archiveMode} type="button" variant="outline" onClick={openAiSupervisor} className="h-11 rounded-2xl border-[#c9a227]/40 bg-white px-3 text-xs font-black text-[#a8841a] hover:bg-[#fffaf0]">
              <Bot className="ml-1.5 h-4 w-4" /> المشرف الذكي
            </Button>
          </div>
        </div>
      </div>

      {!loadingActive && active?.archiveMode === 'GRADUATED' && (
        <section aria-label="تهنئة التخرج" className="mb-6 rounded-[2rem] border border-emerald-200 bg-gradient-to-br from-emerald-50 to-white p-5 shadow-sm sm:p-7">
          <div className="flex min-w-0 flex-wrap items-center gap-4">
            <Trophy aria-hidden="true" className="h-12 w-12 shrink-0 text-emerald-700" />
            <div className="min-w-0 flex-1">
              <h2 className="break-words text-3xl font-black leading-tight text-emerald-800 sm:text-4xl">مبروك التخرج!</h2>
              <p className="mt-2 break-words text-base font-black text-[#0f2b46]">{user.name} — {active.program.titleAr}</p>
              <p className="mt-1 text-sm font-bold leading-7 text-emerald-800">نبارك لك هذا الإنجاز. يمكنك الاطلاع على شهادتك وسجلك الأكاديمي.</p>
              {active.finalScore != null && <p className="mt-2 text-sm font-black text-[#0f2b46]">النتيجة النهائية: {active.finalScore}%</p>}
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button type="button" onClick={() => selectDashboardTab('certs')} className="bg-emerald-700 font-black text-white hover:bg-emerald-800">شهاداتي</Button>
            <a href="/campus/graduation" className="rounded-lg bg-[#10233f] px-4 py-2 font-bold text-amber-200">احتفل بتخرّجك</a>
            <Button type="button" variant="outline" onClick={() => selectDashboardTab('transcript')}>السجل الأكاديمي</Button>
          </div>
        </section>
      )}

      {active && !loadingActive && active.archiveMode !== 'GRADUATED' && <StudentReminderBanner key={active.enrollmentId} enrollmentId={active.enrollmentId} archiveMode={active.archiveMode} onRefreshStudy={() => { if (useAppStore.getState().activeProgramId === active.program.id) void open(active.program.id, true) }} />}

      {user.role === 'STUDENT' && <StudentLearningCohorts key={user.id} />}

      {enrollmentsLoadError && (
        <div className="mb-5 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-700" role="alert">
          <p>تعذّر تحميل تسجيلاتك الدراسية. برامجك لم تختفِ — حدثت مشكلة أثناء التحميل.</p>
          <Button type="button" size="sm" variant="outline" className="mt-2 border-red-300 font-black text-red-700 hover:bg-red-100" onClick={() => { void loadList() }}>
            إعادة المحاولة
          </Button>
        </div>
      )}

      {studentSummary && (
        <details className="mb-6 rounded-[2rem] border border-[#0f2b46]/10 bg-white/90 p-3 shadow-sm">
          <summary className="cursor-pointer rounded-2xl px-2 py-1 text-sm font-black text-[#0f2b46] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a227]">
            حالة الطلبات والدفع والوثائق — محفوظة هنا بدون تكدس
          </summary>
          <section className="mt-3 grid gap-3 lg:grid-cols-[1.4fr_1fr]">
          <div className="rounded-3xl border border-[#c9a227]/30 bg-[#fffaf0] p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-black text-[#a8841a]">{hasStudyIdentity ? 'المسار المختصر للطالب' : 'المسار المختصر للعميل'}</p>
                <h2 className="mt-1 text-lg font-black text-[#0f2b46]">{hasStudyIdentity ? (currentStudentAction?.title || (hasProgramDashboard ? 'تابع برنامجك من هنا' : 'طلبك الدراسي قيد الإجراء')) : 'تابع طلباتك ومخرجاتك من هنا'}</h2>
                <p className="mt-1 text-xs font-bold leading-6 text-slate-600">{hasStudyIdentity ? (currentStudentAction?.text || (hasProgramDashboard ? 'اختر برنامجك النشط وتابع الكتب والاختبارات والواجبات والإشعارات.' : 'بعد مراجعة الإدارة وسداد المتطلبات ستُفتح بوابة الدراسة والكتب والاختبارات.')) : 'هذه بوابة خدماتك العابرة: الدفعات، حالة الطلب، وروابط التحميل أو الشهادات التي تنشرها الإدارة.'}</p>
              </div>
              {currentStudentAction?.tab && currentStudentAction.tab !== dashboardTab ? (
                <Button onClick={() => selectDashboardTab(currentStudentAction.tab)} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">
                  انتقل الآن
                </Button>
              ) : null}
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-4">
              {hasStudyIdentity ? (
                <>
                  <div className="rounded-2xl bg-white p-3 text-center text-xs font-black text-slate-600">طلبات دراسة<br /><span className="text-lg text-[#0f2b46]">{studentSummary.summary.studyRequests || 0}</span></div>
                  <div className="rounded-2xl bg-white p-3 text-center text-xs font-black text-slate-600">دفعات مطلوبة<br /><span className="text-lg text-[#0f2b46]">{studentSummary.summary.unpaidPayments}</span></div>
                  <div className="rounded-2xl bg-white p-3 text-center text-xs font-black text-slate-600">حالة القبول<br /><span className="text-sm text-[#0f2b46]">{studentStatusLabel(studentSummary.summary.latestStudy?.status || studentSummary.summary.latestAdmission?.status)}</span></div>
                  <div className="rounded-2xl bg-white p-3 text-center text-xs font-black text-slate-600">التسجيل الدراسي<br /><span className="text-sm text-[#0f2b46]">{active?.archiveMode === 'EXPIRED' ? 'منتهي المدة' : active?.archiveMode === 'GRADUATED' ? 'خريج' : hasProgramDashboard ? 'مفعل' : 'بانتظار الاعتماد'}</span></div>
                </>
              ) : (
                <>
                  <div className="rounded-2xl bg-white p-3 text-center text-xs font-black text-slate-600">طلبات خدمة<br /><span className="text-lg text-[#0f2b46]">{studentSummary.summary.serviceRequests || 0}</span></div>
                  <div className="rounded-2xl bg-white p-3 text-center text-xs font-black text-slate-600">دفعات مطلوبة<br /><span className="text-lg text-[#0f2b46]">{studentSummary.summary.unpaidPayments}</span></div>
                  <div className="rounded-2xl bg-white p-3 text-center text-xs font-black text-slate-600">مخرجات منشورة<br /><span className="text-lg text-[#0f2b46]">{studentSummary.summary.serviceDeliverables || serviceDeliverables.length}</span></div>
                  <div className="rounded-2xl bg-white p-3 text-center text-xs font-black text-slate-600">إشعارات جديدة<br /><span className="text-lg text-[#0f2b46]">{studentSummary.unread}</span></div>
                </>
              )}
            </div>
          </div>
          <div className="rounded-3xl border border-[#0f2b46]/10 bg-white p-5">
            <h3 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]"><Banknote className="h-5 w-5 text-[#c9a227]" /> حالة الطلبات والدفع</h3>
            <div className="mt-3 space-y-2 text-xs font-bold leading-6 text-slate-600">
              <p><b>آخر طلب:</b> {studentSummary.summary.latestAdmission ? `${studentSummary.summary.latestAdmission.requestType === 'SERVICE' ? 'خدمة' : 'دراسة'} · ${studentSummary.summary.latestAdmission.reference || '-'} · ${studentStatusLabel(studentSummary.summary.latestAdmission.status)}` : 'لا يوجد طلب حديث'}</p>
              <p><b>الدفع:</b> {studentSummary.summary.unpaidPayments ? `يوجد ${studentSummary.summary.unpaidPayments} دفعة تحتاج متابعة` : 'لا توجد دفعات معلقة'}</p>
              <p><b>التسجيل الدراسي:</b> {studentSummary.summary.activeEnrollment ? `مسجل في ${studentSummary.summary.activeEnrollment.program?.titleAr || 'برنامج'}` : studentSummary.summary.waitingEnrollment ? `بانتظار دفعة المحاضر البشري في ${studentSummary.summary.waitingEnrollment.program?.titleAr || 'برنامج'} — لم تبدأ الدراسة بعد` : 'لا يوجد تسجيل دراسي نشط'}</p>
            </div>
            {studentSummary.summary.latestAdmission?.documents?.length ? (
              <div className="mt-3 rounded-2xl border border-[#c9a227]/20 bg-[#fffaf0] p-3">
                <p className="mb-2 text-xs font-black text-[#0f2b46]">وثائق الطلب</p>
                <div className="flex flex-wrap gap-2">
                  {studentSummary.summary.latestAdmission.documents.map((doc: any) => (doc.fileUrl || doc.downloadUrl) ? (
                    <a key={doc.id || doc.fileName} href={doc.fileUrl || doc.downloadUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center rounded-lg border border-[#c9a227]/40 bg-white px-3 py-1.5 text-[11px] font-black text-[#a8841a] hover:bg-[#f7edd0]">
                      <FileText className="ml-1 h-3.5 w-3.5" /> {doc.fileName || doc.docType || 'وثيقة'}
                    </a>
                  ) : null)}
                </div>
              </div>
            ) : null}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button size="sm" variant="outline" onClick={() => selectDashboardTab('payments')} className="border-[#c9a227] font-black text-[#a8841a] hover:bg-[#f7edd0]">
                الدفعات
              </Button>
              <Button size="sm" onClick={() => navigate('apply')} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">
                طلب جديد
              </Button>
            </div>
          </div>
          </section>
        </details>
      )}

      <section className="mb-6 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 @min-[1100px]/dashboard:grid-cols-[200px_minmax(0,1fr)] @min-[1450px]/dashboard:grid-cols-[210px_minmax(0,1fr)_280px]">
        <aside className="hidden min-w-0 rounded-[2rem] border border-[#0f2b46]/10 bg-white/95 p-3 shadow-sm @min-[1100px]/dashboard:block" aria-label="قائمة خدمات بوابة الطالب">
          <div className="mb-3 rounded-2xl bg-gradient-to-br from-[#f8fbff] to-[#eef4ff] p-3">
            <p className="text-[10px] font-black text-slate-400">القائمة الكاملة</p>
            <p className="mt-1 text-sm font-black text-[#0f2b46]">كل خدماتك محفوظة هنا</p>
          </div>
          <div className="space-y-1.5">
            {dashboardTabOptions.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => selectDashboardTab(item.value)}
                className={`flex w-full items-center justify-between rounded-2xl px-3 py-2.5 text-right text-[11px] font-black transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a227] ${dashboardTab === item.value ? 'bg-[#2f6df6] text-white shadow-sm' : 'text-[#0f2b46] hover:bg-slate-50'}`}
              >
                <span>{item.label}</span>
                <ChevronLeft className="h-3.5 w-3.5 opacity-70" />
              </button>
            ))}
            <button
              type="button"
              onClick={() => selectDashboardTab('researcher')}
              className={`flex w-full items-center justify-between rounded-2xl border border-[#c9a227]/30 px-3 py-2.5 text-right text-[11px] font-black transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a227] ${dashboardTab === 'researcher' ? 'bg-[#2f6df6] text-white shadow-sm' : 'bg-amber-50/60 text-[#0f2b46] hover:bg-amber-50'}`}
            >
              <span>الباحث الأكاديمي والبحوث</span>
              <ChevronLeft className="h-3.5 w-3.5 opacity-70" />
            </button>
          </div>
        </aside>

        <div className="@container/student-main min-w-0 space-y-4">
          <div className="min-w-0 grid grid-cols-[minmax(0,1fr)] gap-4 @min-[960px]/student-main:grid-cols-[minmax(0,1fr)_300px]">
            <div data-testid="student-dashboard-hero" className="@container/student-hero relative min-w-0 overflow-hidden rounded-[2rem] border border-blue-100 bg-gradient-to-br from-[#0f2b46] via-[#2856d6] to-[#6d5dfc] p-5 text-white shadow-sm sm:p-6">
              <div className="absolute -right-16 -top-16 h-44 w-44 rounded-full bg-white/10 blur-2xl" />
              <div className="absolute -bottom-20 left-8 h-56 w-56 rounded-full bg-[#c9a227]/20 blur-3xl" />
              <div className="relative grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 @min-[600px]/student-hero:grid-cols-[minmax(0,1fr)_minmax(0,240px)] @min-[600px]/student-hero:items-center">
                <div data-testid="student-dashboard-welcome" className="min-w-0 break-words">
                  <p className="text-[11px] font-black text-white/70">{active?.archiveMode === 'GRADUATED' ? 'سجل برنامجك' : 'بوصلتك الدراسية'}</p>
                  <h2 className="mt-2 break-words text-2xl font-black leading-10 sm:text-3xl">مرحبًا مجددًا {user.name}</h2>
                  <p className="mt-2 text-sm font-bold leading-7 text-white/85">{active?.archiveMode ? currentStudentAction?.text : 'واصل رحلتك نحو التميز. أهم ما تحتاجه اليوم ظاهر أمامك: الكتاب، الوحدات، اللقاءات، الواجبات، الامتحانات والجدول.'}</p>
                  {!active?.archiveMode && <div className="mt-4 rounded-2xl border border-white/20 bg-white/10 p-3 text-xs font-bold leading-6 text-white/85 backdrop-blur">
                    العلم لا يكتمل إلا بالعمل المستمر، وأنت تسير في الطريق الصحيح.
                  </div>}
                </div>
                <div data-testid="student-dashboard-progress" className="min-w-0 break-words rounded-3xl border border-white/30 bg-white/95 p-4 text-[#0f2b46] shadow-lg">
                  <p className="text-[11px] font-black text-slate-500">مستواك الأكاديمي الحالي</p>
                  <p className="mt-2 text-sm font-black">{active?.program.titleAr || 'برنامجك الدراسي'}</p>
                  {activeTeachingModeLabel && (
                    <Badge variant="outline" className="mt-1.5 border-[#0f2b46]/20 bg-slate-50 text-[11px] font-bold text-[#0f2b46]">
                      نمط الدراسة المعتمد: {activeTeachingModeLabel}
                    </Badge>
                  )}
                  <div className="mt-4 flex items-center gap-4">
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full @min-[600px]/student-hero:h-20 @min-[600px]/student-hero:w-20 bg-gradient-to-br from-blue-100 to-violet-100 text-xl font-black text-[#2f6df6] ring-8 ring-blue-50">
                      {active?.progress ?? 0}%
                    </div>
                    <div className="min-w-0 flex-1">
                      <Progress value={active?.progress || 0} className="h-2 bg-slate-100" />
                      <p className="mt-2 text-[11px] font-bold text-slate-500">{active ? `${active.completedUnits.length} وحدة مكتملة من ${active.units.length}` : 'يظهر التقدم بعد تفعيل البرنامج'}</p>
                    </div>
                  </div>
                  <div className="mt-4 grid grid-cols-3 divide-x divide-x-reverse divide-slate-100 rounded-2xl bg-slate-50 p-2 text-center text-[11px] font-black text-slate-500">
                    <div><b className="block text-base text-[#0f2b46]">{active?.units.length || 0}</b>وحدات</div>
                    <div><b className="block text-base text-[#0f2b46]">{assignments.length}</b>واجبات</div>
                    <div><b className="block text-base text-[#0f2b46]">{active?.semesterExams?.length || 0}</b>امتحانات</div>
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-[2rem] border border-red-100 bg-white p-4 shadow-sm">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="text-base font-black text-[#0f2b46]">المهام العاجلة</h3>
                <span className="rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-black text-white">{(pulseNotice ? 1 : 0) + assignments.filter((a) => !active?.archiveMode && !a.submitted).slice(0, 3).length}</span>
              </div>
              {pulseNotice ? (
                <div className="mb-3 rounded-2xl border border-red-100 bg-red-50 p-3">
                  <div className="flex items-start gap-3">
                    <span className="relative mt-1 flex h-3 w-3">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-70" />
                      <span className="relative inline-flex h-3 w-3 rounded-full bg-red-500" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-black text-[#0f2b46]">{pulseNotice.title}</p>
                      <p className="mt-1 text-xs font-bold leading-6 text-red-700">{pulseNotice.text}</p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={playStudentPulseTone} className="border-red-200 bg-white text-[11px] font-black text-red-600 hover:bg-red-50">
                      <Bell className="ml-1 h-3.5 w-3.5" /> صوت التنبيه
                    </Button>
                    {pulseNotice.tab && (
                      <Button type="button" size="sm" onClick={() => selectDashboardTab(pulseNotice.tab)} className="bg-red-600 text-[11px] font-black text-white hover:bg-red-700">
                        فتح المطلوب
                      </Button>
                    )}
                  </div>
                </div>
              ) : null}
              <div className="space-y-2">
                {assignments.filter((a) => !active?.archiveMode && !a.submitted).slice(0, 3).map((assignment) => (
                  <button key={assignment.id} type="button" onClick={() => openProgramWorkspace('content')} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-slate-50 p-3 text-right hover:bg-white">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-black text-[#0f2b46]">{assignment.title}</p>
                      <p className="mt-0.5 text-[11px] font-bold text-slate-500">{assignment.dueAt ? `آخر موعد ${new Date(assignment.dueAt).toLocaleDateString('ar-EG')}` : 'واجب مطلوب'}</p>
                    </div>
                    <FileText className="h-4 w-4 shrink-0 text-rose-500" />
                  </button>
                ))}
                {!pulseNotice && assignments.filter((a) => !active?.archiveMode && !a.submitted).length === 0 && (
                  <div className="rounded-2xl bg-emerald-50 p-3 text-center text-xs font-black text-emerald-700">لا توجد مهام عاجلة الآن</div>
                )}
              </div>
            </div>
          </div>

          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 @min-[380px]/student-main:grid-cols-2 @min-[600px]/student-main:grid-cols-3 @min-[800px]/student-main:grid-cols-4 @min-[1150px]/student-main:grid-cols-6">
            {primaryStudentCards.map((card) => (
              <button
                key={card.key}
                type="button"
                onClick={card.action}
                className={`group min-w-0 min-h-[150px] break-words rounded-3xl border bg-gradient-to-br ${card.tone} p-4 text-right shadow-sm transition hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a227] focus-visible:ring-offset-2`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="rounded-2xl bg-white p-3 shadow-sm">{card.icon}</div>
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#2f6df6] shadow-sm transition group-hover:-translate-x-1">
                    <ChevronLeft className="h-4 w-4" />
                  </span>
                </div>
                <p className="mt-4 text-base font-black text-[#0f2b46]">{card.title}</p>
                <p className="mt-1 text-xs font-bold leading-6 text-slate-600">{card.text}</p>
              </button>
            ))}
          </div>

          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 @min-[660px]/student-main:grid-cols-3">
            <div className="min-w-0 rounded-[1.75rem] border border-[#0f2b46]/10 bg-white p-4 shadow-sm @min-[660px]/student-main:col-span-2">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-black text-[#0f2b46]">الوحدات الأقرب لك</h3>
                <Button type="button" variant="ghost" size="sm" onClick={() => openProgramWorkspace('content')} className="text-xs font-black text-[#2f6df6]">عرض الكل</Button>
              </div>
              <div className="space-y-2">
                {(active?.units || []).slice(0, 4).map((unit, index) => {
                  const done = active?.completedUnits.includes(unit.id)
                  const locked = unitLockedReason(unit) != null
                  return (
                    <button key={unit.id} type="button" onClick={() => openUnitGuarded(unit)} className={`flex w-full items-center gap-3 rounded-2xl border border-slate-100 bg-slate-50 p-3 text-right hover:bg-white ${locked ? 'opacity-70' : ''}`}>
                      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-black ${done ? 'bg-emerald-100 text-emerald-700' : locked ? 'bg-slate-200 text-slate-500' : 'bg-blue-100 text-blue-700'}`}>{locked ? <Lock className="h-4 w-4" /> : index + 1}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-black text-[#0f2b46]">{unit.title}</p>
                        <Badge variant="outline" className="mt-1 text-[9px] font-black">الفصل {semesterLabel(unit.semester ?? 1)}</Badge>
                        <Progress value={done ? 100 : 0} className="mt-2 h-1.5 bg-slate-200" />
                      </div>
                      {done ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : locked ? <Lock className="h-4 w-4 text-slate-400" /> : <ChevronLeft className="h-4 w-4 text-slate-400" />}
                    </button>
                  )
                })}
                {!active?.units?.length && <p className="rounded-2xl bg-slate-50 p-4 text-center text-xs font-bold text-slate-500">تظهر الوحدات بعد تفعيل البرنامج.</p>}
              </div>
            </div>
            {!active?.archiveMode && <div className="rounded-[1.75rem] border border-[#0f2b46]/10 bg-white p-4 shadow-sm">
              <h3 className="text-sm font-black text-[#0f2b46]">نصيحة اليوم</h3>
              <p className="mt-3 rounded-2xl bg-[#fffaf0] p-3 text-xs font-bold leading-6 text-[#5c4d1a]">خصص وقتًا يوميًا للمراجعة. المعرفة تقوى بالممارسة المستمرة، والمشرف الذكي جاهز لمساعدتك عند الحاجة.</p>
              <Button type="button" onClick={openAiSupervisor} className="mt-3 w-full rounded-2xl bg-[#2f6df6] text-xs font-black text-white hover:bg-[#1e55d6]">
                ابدأ محادثة جديدة
              </Button>
            </div>}
          </div>
        </div>

        <aside className="min-w-0 space-y-4 @min-[1100px]/dashboard:col-start-2 @min-[1450px]/dashboard:col-start-auto">
          <div className="rounded-[2rem] border border-[#0f2b46]/10 bg-white p-4 shadow-sm @min-[1100px]/dashboard:hidden">
            <p className="mb-2 text-[11px] font-black text-[#a8841a]">كل التبويبات</p>
            <select
              aria-label="القائمة الكاملة لتبويبات بوابة الطالب"
              value={dashboardTab}
              onChange={(event) => selectDashboardTab(event.target.value)}
              className="h-11 w-full rounded-2xl border border-[#0f2b46]/15 bg-slate-50 px-3 text-xs font-black text-[#0f2b46] outline-none focus:border-[#c9a227] focus:ring-2 focus:ring-[#c9a227]/30"
            >
              {dashboardTabOptions.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
              <option value="researcher">الباحث الأكاديمي والبحوث</option>
            </select>
          </div>
          {!active?.archiveMode && <div className="rounded-[2rem] border border-blue-100 bg-gradient-to-br from-blue-50 to-white p-4 shadow-sm">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-black text-blue-500">المشرف الذكي</p>
                <h3 className="mt-1 text-sm font-black text-[#0f2b46]">مساعدتك الفورية في دراستك</h3>
              </div>
              <Bot className="h-9 w-9 text-blue-600" />
            </div>
            <Button type="button" onClick={openAiSupervisor} className="mt-4 w-full rounded-2xl bg-[#2f6df6] text-xs font-black text-white hover:bg-[#1e55d6]">
              ابدأ محادثة جديدة
            </Button>
          </div>}
          <div className="rounded-[2rem] border border-[#0f2b46]/10 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-black text-[#0f2b46]">إشعارات مهمة</h3>
            <div className="mt-3 space-y-2 text-xs font-bold text-slate-600">
              <button type="button" onClick={() => selectDashboardTab('notifications')} className="flex w-full items-center justify-between rounded-2xl bg-slate-50 p-3 text-right hover:bg-slate-100">
                <span>إشعارات غير مقروءة</span>
                <Badge className="bg-red-100 text-red-700 hover:bg-red-100">{studentSummary?.unread || 0}</Badge>
              </button>
              <button type="button" onClick={() => selectDashboardTab('payments')} className="flex w-full items-center justify-between rounded-2xl bg-slate-50 p-3 text-right hover:bg-slate-100">
                <span>دفعات تحتاج متابعة</span>
                <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100">{studentSummary?.summary.unpaidPayments || 0}</Badge>
              </button>
            </div>
          </div>
        </aside>
      </section>

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 @min-[900px]/dashboard:grid-cols-[minmax(0,1fr)_300px]">
        {/* Main: tabs */}
        <div ref={dashboardContentRef} id="student-dashboard-content" className="min-w-0">
          <Tabs value={dashboardTab} onValueChange={selectDashboardTab} dir="rtl">
            <TabsList className="hidden">
              {hasProgramDashboard && (
                <TabsTrigger value="programs" className="text-[11px] font-bold sm:text-sm">
                  <BookOpen className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> برامجي
                </TabsTrigger>
              )}
              {hasProgramDashboard && !active?.archiveMode && (
                <TabsTrigger value="supervision" className="text-[11px] font-bold sm:text-sm">
                  <MessageCircle className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> إشرافي
                </TabsTrigger>
              )}
              {hasProgramDashboard && lecturesVisible && (
                <TabsTrigger value="lectures" className="text-[11px] font-bold sm:text-sm">
                  <Video className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> المحاضرات واللقاءات
                </TabsTrigger>
              )}
              {hasProgramDashboard && guideVisible && (
                <TabsTrigger value="guide" className="text-[11px] font-bold sm:text-sm">
                  <BookOpen className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> دليل الدراسة
                </TabsTrigger>
              )}
              <TabsTrigger value="payments" className="text-[11px] font-bold sm:text-sm">
                <Banknote className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> الدفعات
              </TabsTrigger>
              {showDeliverablesTab && (
                <TabsTrigger value="deliverables" className="text-[11px] font-bold sm:text-sm">
                  <Award className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> مخرجاتي {serviceDeliverables.length ? `(${serviceDeliverables.length})` : ''}
                </TabsTrigger>
              )}
              <TabsTrigger value="researcher" className="text-[11px] font-bold sm:text-sm">
                <BookMarked className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> الباحث الأكاديمي
              </TabsTrigger>
              <TabsTrigger value="notifications" className="text-[11px] font-bold sm:text-sm">
                <Bell className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> الإشعارات {studentSummary?.unread ? `(${studentSummary.unread})` : ''}
              </TabsTrigger>
              <TabsTrigger value="messages" className="text-[11px] font-bold sm:text-sm">
                <MessageCircle className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> رسائل الإدارة
              </TabsTrigger>
              {showResearchTab && (
                <TabsTrigger value="thesis" className="text-[11px] font-bold sm:text-sm">
                  <FileText className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> بحث التخرج
                </TabsTrigger>
              )}
              {hasProgramDashboard && (
                <TabsTrigger value="transcript" className="text-[11px] font-bold sm:text-sm">
                  <ScrollText className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> سجلي الأكاديمي
                </TabsTrigger>
              )}
              {hasProgramDashboard && (
                <TabsTrigger value="certs" className="text-[11px] font-bold sm:text-sm">
                  <Award className="ml-1 hidden h-3.5 w-3.5 sm:inline" /> شهاداتي
                </TabsTrigger>
              )}
            </TabsList>

            <TabsContent value="programs" className="mt-6 space-y-6">
          {/* Enrolled programs tabs — يظهر فقط عند عدم وجود برنامج أو عند تعدد البرامج */}
          {enrollments.length !== 1 && (
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h2 className="mb-4 flex items-center gap-2 text-base font-black text-[#0f2b46]">
                <BookOpen className="h-5 w-5 text-[#c9a227]" /> برامجي المسجل بها
              </h2>
              {enrollments.length === 0 ? (
                <div className="rounded-xl bg-slate-50 p-6 text-center text-sm text-slate-500">
                  لم تسجل في أي برنامج بعد — اختر برنامجك من القائمة أدناه
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {enrollments.map((e) => {
                    const prog = programs.find((p) => p.id === e.programId)
                    const title = e.program?.titleAr || prog?.titleAr || 'برنامج'
                    const pending = e.status === 'PENDING_PAYMENT'
                    const waiting = e.status === 'WAITING_HUMAN_COHORT'
                    return (
                      <button
                        key={e.id}
                        type="button"
                        aria-pressed={active?.program.id === e.programId}
                        onClick={() => (waiting ? toast({ title: 'بانتظار دفعة المحاضر البشري', description: `تسجيلك في «${title}» محفوظ ودفعاتك مسجلة، ومدة دراستك لم تبدأ بعد؛ تبدأ عند إطلاق الدفعة رسميًا.` }) : pending ? toast({ title: 'التسجيل غير مفعل بعد', description: `أكمل سداد فاتورة «${title}» من تبويب «الدفعات» بالأسفل لفتح المحتوى` }) : open(e.programId))}
                        className={`rounded-full border px-4 py-2 text-xs font-extrabold transition-colors ${
                          pending
                            ? 'border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100'
                            : active?.program.id === e.programId
                              ? 'border-[#c9a227] bg-[#c9a227] text-[#0f2b46]'
                              : 'border-[#0f2b46]/15 bg-white text-[#0f2b46] hover:border-[#c9a227]'
                        }`}
                      >
                        {title}{' '}
                        {waiting ? '· بانتظار دفعة المحاضر' : (e.status === 'CERTIFIED' || (e.status === 'COMPLETED' && e.certificateNo)) ? '· خريج' : e.status === 'EXPIRED' ? '· منتهي المدة' : e.status === 'COMPLETED' ? '· مكتمل' : ''}
                        {pending && <Banknote className="mr-1 inline h-3.5 w-3.5" />}
                      </button>
                    )
                  })}
                </div>
              )}
            </CardContent>
          </Card>
          )}

          {/* Active program */}
          {loadingActive ? (
            <div className="flex h-48 items-center justify-center rounded-2xl bg-slate-50">
              <Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" />
            </div>
          ) : active?.archiveMode ? (
            <Card><CardContent className="space-y-4 p-5">
              <h2 className="text-lg font-black">{active.program.titleAr} · {active.archiveMode === 'GRADUATED' ? 'خريج' : 'منتهي المدة'}</h2>
              <p>{currentStudentAction?.text}</p>
              {(active.program.books || []).map(book => <Button key={book.id} variant="outline" onClick={() => openBookResource(book)}>{book.title}</Button>)}
              {displayStudyGuides.filter(g => g.programId === active.program.id).map(g => <details key={g.id}><summary>{g.title}</summary><p>{g.overview}</p>{g.sections.map((s, i) => <p key={i}><b>{s.title}</b> {s.summary}</p>)}</details>)}
              {active.units.map(u => <div key={u.id}><Button variant="ghost" onClick={() => openUnitGuarded(u)}>{u.title}</Button>{u.bestScore != null && <span>نتيجة الاختبار {u.bestScore}%</span>}</div>)}
              {active.semesterExams?.filter(e => e.bestScore != null).map(e => <p key={e.id}>{e.title} · {e.bestScore}%</p>)}
              {assignments.filter(a => a.programId === active.program.id && a.submission).map(a => <p key={a.id}>{a.title} · {a.submission?.score ?? 'تم التسليم'} {a.submission?.feedback}</p>)}
              {active.finalScore != null && <p>النتيجة النهائية {active.finalScore}%</p>}
              <StudentGradeAppeals key={active.enrollmentId} programId={active.program.id} />
              <Button variant="outline" onClick={() => selectDashboardTab('transcript')}>السجل الأكاديمي</Button>
              {active.archiveMode === 'GRADUATED' && <Button onClick={() => selectDashboardTab('certs')}>شهاداتي</Button>}
            </CardContent></Card>
          ) : active ? (
            <Card className="border-[#0f2b46]/10">
              <CardContent className="p-5 sm:p-6">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-black text-[#0f2b46]">{active.program.titleAr}</h2>
                  {activeTeachingModeLabel && (
                    <Badge variant="secondary" className="font-bold">
                      نمط الدراسة المعتمد: {activeTeachingModeLabel}
                    </Badge>
                  )}
                  {active.status === 'COMPLETED' && (
                    <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">
                      <Trophy className="ml-1 h-3 w-3" /> مكتمل
                    </Badge>
                  )}
                </div>
                <p className="text-xs font-bold text-[#a8841a]">{active.program.titleEn}</p>

                {/* Progress */}
                <div className="mt-4 rounded-xl bg-[#f7edd0]/50 p-4">
                  <div className="mb-2 flex items-center justify-between text-xs font-extrabold text-[#0f2b46]">
                    <span>تقدمك في البرنامج</span>
                    <span className="text-[#a8841a]">{active.progress}%</span>
                  </div>
                  <Progress value={active.progress} className="h-2.5 bg-white" />
                </div>

                {currentStudentAction && (
                  <div className="mt-4 rounded-2xl border border-[#c9a227]/40 bg-[#fffaf0] p-4">
                    <p className="text-[11px] font-black text-[#a8841a]">ماذا عليّ الآن؟</p>
                    <h3 className="mt-1 text-base font-black text-[#0f2b46]">{currentStudentAction.title}</h3>
                    <p className="mt-1 text-xs font-bold leading-6 text-slate-600">{currentStudentAction.text}</p>
                    {currentStudentAction.tab !== dashboardTab && (
                      <Button size="sm" onClick={() => selectDashboardTab(currentStudentAction.tab)} className="mt-3 bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">
                        انتقل للخطوة المطلوبة
                      </Button>
                    )}
                  </div>
                )}

                {active.gradeProgress && (
                  <div className="mt-3 rounded-xl border border-[#c9a227]/30 bg-white p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-black text-[#0f2b46]">مجموع علاماتك التراكمي</p>
                      <span className="text-lg font-black text-[#0f2b46]">
                        {(active.status === 'COMPLETED' && active.finalScore != null
                          ? active.finalScore : active.gradeProgress.earned).toFixed(1)}%
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-600">
                      {active.status === 'COMPLETED' && active.finalScore != null
                        ? 'هذه نتيجتك المعتمدة للشهادة. العلامات اللاحقة لا تغير الشهادة المؤرشفة تلقائيًا.'
                        : 'هذه علامتك التراكمية المكتسبة. الرسوب أو عدم تسليم عنصر يخفض مساهمته فقط؛ الاستحقاق الأكاديمي للشهادة يعتمد مجموعًا أعلى من 50%.'}
                    </p>
                    <div className="mt-3 space-y-2">
                      {active.gradeProgress.components.map((item) => (
                        <div key={item.key} className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-700">{item.label} (حصتها {item.weight}%)</span>
                          <span className="font-bold text-[#0f2b46]">{item.weighted.toFixed(1)} من {item.weight}%</span>
                        </div>
                      ))}
                    </div>
                    {active.gradeProgress.missing.length > 0 && (
                      <p className="mt-3 text-[11px] text-amber-800">
                        المتطلبات المتبقية: {active.gradeProgress.missing.join('، ')}
                      </p>
                    )}
                  </div>
                )}

                <SemesterTrackingCard tracking={active.semesterTracking} />
                <StudentGradeAppeals key={active.enrollmentId} programId={active.program.id} />
                <StudentMercyPanel />

                {active.status === 'COMPLETED' && active.finalScore != null && (
                  <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-bold text-emerald-700">
                    <Award className="h-5 w-5" />
                    النتيجة النهائية: {active.finalScore}% — رقم الشهادة سيصدر تلقائياً (خلال 30 يوماً وفق اللوائح)
                  </div>
                )}

                <div className="mt-4 rounded-2xl border border-[#0f2b46]/10 bg-slate-50 p-2">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      ['academic', 'ملفك الأكاديمي'],
                      ['schedule', 'جدول الدراسة'],
                      ['progress', 'خطة التقدم'],
                      ['content', 'المحتوى والواجبات'],
                    ].map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setProgramSection(key)}
                        className={`rounded-xl px-3 py-2 text-[11px] font-black transition-colors ${programSection === key ? 'bg-[#0f2b46] text-[#e0b83a] shadow-sm' : 'bg-white text-[#0f2b46] hover:bg-[#f7edd0]'}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {!curriculumReady && (
                  <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-bold leading-7 text-amber-800">
                    <div className="flex items-start gap-2">
                      <Hourglass className="mt-1 h-5 w-5 shrink-0" />
                      <div>
                        <p className="font-black text-[#0f2b46]">المنهج قيد التجهيز الأكاديمي</p>
                        <p>{curriculumMessage}</p>
                        {active.program.curriculumReadiness?.dueAt && (
                          <p className="mt-1 text-xs text-amber-700">الموعد المتوقع: {new Date(active.program.curriculumReadiness.dueAt).toLocaleString('ar-EG')}</p>
                        )}
                        {active.program.curriculumReadiness?.counts && (
                          <div className="mt-3 grid gap-2 sm:grid-cols-3">
                            <div className="rounded-xl bg-white/75 p-2 text-[11px] text-amber-800">الكتب الجاهزة: <b>{active.program.curriculumReadiness.counts.books}</b></div>
                            <div className="rounded-xl bg-white/75 p-2 text-[11px] text-amber-800">الوحدات: <b>{active.program.curriculumReadiness.counts.units}</b></div>
                            <div className="rounded-xl bg-white/75 p-2 text-[11px] text-amber-800">بنك المعرفة: <b>{active.program.curriculumReadiness.counts.knowledgeItems}</b></div>
                            <div className="rounded-xl bg-white/75 p-2 text-[11px] text-amber-800">اختبارات منشورة: <b>{active.program.curriculumReadiness.counts.readyExams}</b></div>
                            <div className="rounded-xl bg-white/75 p-2 text-[11px] text-amber-800">اختبارات قيد المراجعة: <b>{active.program.curriculumReadiness.counts.reviewExams}</b></div>
                            <div className="rounded-xl bg-white/75 p-2 text-[11px] text-amber-800">أهداف الوحدات: <b>{active.program.curriculumReadiness.counts.unitsWithObjectives}</b></div>
                          </div>
                        )}
                        <p className="mt-3 rounded-xl bg-white/70 p-2 text-[11px] leading-5 text-amber-700">يمكنك متابعة بوابة الطالب هنا، وسيظهر المحتوى تلقائيًا فور اعتماد الإدارة للمنهج. لا تحتاج لاتخاذ إجراء إضافي.</p>
                      </div>
                    </div>
                  </div>
                )}

                {programSection === 'academic' && activeAcademicProfile && (
                  <section className="mt-4 rounded-2xl border border-[#c9a227]/35 bg-[#fffaf0] p-4">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <p className="text-[11px] font-black text-[#a8841a]">ملفك الأكاديمي في هذا البرنامج</p>
                        <h3 className="mt-1 text-base font-black leading-snug text-[#0f2b46]">{activeAcademicProfile.academicTitle}</h3>
                        <p className="mt-1 text-xs leading-6 text-slate-600">{activeAcademicProfile.durationLabel} · {activeAcademicProfile.creditHoursLabel}</p>
                      </div>
                      <Badge className="w-fit bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{activeAcademicProfile.degreeLabel}</Badge>
                    </div>
                    <div className="mt-4 grid gap-3 lg:grid-cols-3">
                      <div className="rounded-xl bg-white p-3 shadow-sm">
                        <p className="mb-2 text-xs font-black text-[#0f2b46]">أهداف التعلم القريبة</p>
                        <ul className="space-y-1.5 text-[11px] font-bold leading-5 text-slate-600">
                          {activeAcademicProfile.learningOutcomes.slice(0, 3).map((item, i) => <li key={i}>• {item}</li>)}
                        </ul>
                      </div>
                      <div className="rounded-xl bg-white p-3 shadow-sm">
                        <p className="mb-2 text-xs font-black text-[#0f2b46]">خطة الدراسة</p>
                        <ul className="space-y-1.5 text-[11px] font-bold leading-5 text-slate-600">
                          {activeAcademicProfile.studyPlan.map((s, i) => <li key={s.title}>{i + 1}. {s.title}</li>)}
                        </ul>
                      </div>
                      <div className="rounded-xl bg-white p-3 shadow-sm">
                        <p className="mb-2 text-xs font-black text-[#0f2b46]">متطلبات التخرج</p>
                        <ul className="space-y-1.5 text-[11px] font-bold leading-5 text-slate-600">
                          {activeAcademicProfile.graduationRequirements.slice(0, 4).map((item, i) => <li key={i}>• {item}</li>)}
                        </ul>
                      </div>
                    </div>
                  </section>
                )}

                {programSection === 'schedule' && <div data-study-schedule />}
                {programSection === 'schedule' && (
                  publishedScheduleWeeks.length > 0 ? (
                    <section className="mt-4 rounded-2xl border border-[#0f2b46]/10 bg-white p-4 shadow-sm">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-black text-[#0f2b46]">جدول الدراسة المنشور</h3>
                        <Badge className="bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]">حسب تاريخ التسجيل</Badge>
                      </div>
                      <div className="space-y-3">
                        {publishedScheduleWeeks.map((week) => (
                          <div key={`${week.semester}-${week.week}`} className="rounded-2xl border border-slate-100 bg-[#f8fafc] p-3">
                            <p className="mb-2 text-xs font-black text-[#0f2b46]">الفصل {week.semester} — الأسبوع {week.week}</p>
                            <div className="space-y-2">
                              {week.items.map((item) => {
                                const canOpen = Boolean(item.unitId || item.examId || item.assignmentId || item.studyGuideId)
                                const itemDate = formatScheduleDate(item.targetDate)
                                return (
                                  <div key={item.id} className="rounded-xl bg-white p-3 text-[11px] font-bold leading-5 text-slate-600">
                                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                                      <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{STUDY_SCHEDULE_TYPE_LABEL[item.type] || item.type}</Badge>
                                          {item.durationMin ? <Badge variant="outline">{item.durationMin} دقيقة</Badge> : null}
                                          {itemDate ? <Badge variant="outline">{itemDate}</Badge> : null}
                                        </div>
                                        <p className="mt-2 font-black text-[#0f2b46]">{item.title}</p>
                                        {item.description && <p className="mt-1 leading-6 text-slate-500">{item.description}</p>}
                                      </div>
                                      {canOpen && (
                                        <Button type="button" size="sm" variant="outline" onClick={() => openStudyScheduleItem(item)} className="h-9 shrink-0 border-[#c9a227]/40 text-[11px] font-black text-[#a8841a]">
                                          فتح العنصر
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  ) : semesterStudyPlans.length > 0 ? (
                    <section className="mt-4 rounded-2xl border border-[#0f2b46]/10 bg-white p-4 shadow-sm">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-black text-[#0f2b46]">جدول الدراسة للفصول والمواد المطلوبة</h3>
                      <Badge className="bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]">بعد التسجيل مباشرة</Badge>
                    </div>
                    <div className="space-y-3">
                      {semesterStudyPlans.map((plan) => (
                        <div key={plan.exam.id} className="rounded-2xl border border-slate-100 bg-[#f8fafc] p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="text-xs font-black text-[#0f2b46]">الفصل {plan.semester} · {plan.exam.title}</p>
                              <p className="mt-1 text-[11px] font-bold text-slate-500">إجمالي ساعات مقترحة: {plan.hours} ساعة موزعة على الكتب والوحدات والواجبات والمراجعة.</p>
                            </div>
                            <Badge className="bg-white text-[#a8841a] hover:bg-white">{plan.exam.readiness?.complete ? 'متطلبات مكتملة' : 'قيد الاستكمال'}</Badge>
                          </div>
                          <div className="mt-3 grid gap-2 md:grid-cols-4">
                            <div className="rounded-xl bg-white p-2 text-[11px] font-bold leading-5 text-slate-600"><b className="text-[#0f2b46]">الكتب</b><br />{plan.booksHours} ساعة · {plan.semesterBooks.length || 'كل'} كتاب/مصدر</div>
                            <div className="rounded-xl bg-white p-2 text-[11px] font-bold leading-5 text-slate-600"><b className="text-[#0f2b46]">الوحدات والمحاضرات</b><br />{plan.unitsHours} ساعة · {active.units.length} وحدة</div>
                            <div className="rounded-xl bg-white p-2 text-[11px] font-bold leading-5 text-slate-600"><b className="text-[#0f2b46]">الواجبات</b><br />{plan.assignmentsHours} ساعة · {plan.semesterAssignments.length} واجب</div>
                            <div className="rounded-xl bg-white p-2 text-[11px] font-bold leading-5 text-slate-600"><b className="text-[#0f2b46]">المراجعة قبل الامتحان</b><br />{plan.revisionHours} ساعة · بعد استكمال المتطلبات</div>
                          </div>
                          <div className="mt-3 rounded-xl bg-white p-3 text-[11px] font-bold leading-5 text-slate-600">
                            <p className="font-black text-[#0f2b46]">المواد المطلوبة لهذا الفصل</p>
                            {plan.semesterBooks.length ? (
                              <div className="mt-2 grid gap-2">
                                {plan.semesterBooks.slice(0, 6).map((book) => {
                                  const canOpen = Boolean(book.id && (book.hasFile || book.hasLink))
                                  return (
                                    <div key={book.id || book.title} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2">
                                      <span className="min-w-0 flex-1 truncate font-black text-[#0f2b46]">{book.title}</span>
                                      {canOpen ? (
                                        <Button type="button" size="sm" variant="outline" onClick={() => openBookResource(book)} className="h-8 shrink-0 border-[#c9a227]/40 text-[11px] font-black text-[#a8841a]">
                                          {book.hasFile ? <Download className="ml-1 h-3.5 w-3.5" /> : <ExternalLink className="ml-1 h-3.5 w-3.5" />}
                                          {book.hasFile ? 'تحميل الكتاب' : 'فتح الرابط'}
                                        </Button>
                                      ) : (
                                        <Badge className="shrink-0 bg-slate-100 text-slate-500 hover:bg-slate-100">غير مرفوع</Badge>
                                      )}
                                    </div>
                                  )
                                })}
                              </div>
                            ) : (
                              <p className="mt-1">تظهر الكتب والمواد هنا بعد اعتماد الإدارة للمنهج.</p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                  ) : (
                    <section className="mt-4 rounded-2xl border border-[#0f2b46]/10 bg-white p-6 text-center text-sm font-bold text-slate-500 shadow-sm">
                      جدول الدراسة قيد التجهيز وسيظهر هنا قريباً
                    </section>
                  )
                )}

                {programSection === 'progress' && (activeAcademicProfile?.termPlans?.length || 0) > 0 && (
                  <section className="mt-4 rounded-2xl border border-[#0f2b46]/10 bg-white p-4 shadow-sm">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-black text-[#0f2b46]">خطة تقدمك الفصلية</h3>
                      <Badge className="bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]">درجة نهائية موزونة</Badge>
                    </div>
                    <div className="space-y-3">
                      {activeAcademicProfile!.termPlans.map((term) => {
                        const passedExam = term.exams.some((te) => (active.semesterExams || []).some((se) => se.semester === te.semester && se.passed))
                        const hasPublishedExam = term.exams.some((te) => te.status === 'READY' || (te.questionCount || 0) > 0)
                        return (
                          <div key={term.id} className="rounded-2xl border border-slate-100 bg-[#f8fafc] p-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  {passedExam ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <CircleDashed className="h-4 w-4 text-slate-300" />}
                                  <p className="text-xs font-black text-[#0f2b46]">{term.title}</p>
                                  <Badge variant="outline" className="text-[9px] font-black">{term.weight}%</Badge>
                                </div>
                                <p className="mt-1 text-[11px] font-bold leading-5 text-slate-600">{term.statusHint}</p>
                              </div>
                              <span className={`rounded-full px-2 py-1 text-[10px] font-black ${passedExam ? 'bg-emerald-100 text-emerald-700' : hasPublishedExam ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>
                                {passedExam ? 'منجز' : hasPublishedExam ? 'جاهز للتقييم' : 'قيد الإعداد'}
                              </span>
                            </div>
                            <div className="mt-3 grid gap-2 md:grid-cols-3">
                              <div className="rounded-xl bg-white p-2 text-[11px] font-bold leading-5 text-slate-600">
                                <p className="mb-1 font-black text-[#0f2b46]">الكتب</p>
                                {term.requiredBooks.length ? term.requiredBooks.slice(0, 3).map((b) => <p key={`${term.id}-${b.title}`}>• {b.title}</p>) : <p>تُضاف من الإدارة أو الروابط المقررة.</p>}
                              </div>
                              <div className="rounded-xl bg-white p-2 text-[11px] font-bold leading-5 text-slate-600">
                                <p className="mb-1 font-black text-[#0f2b46]">المهارات</p>
                                <p>{term.requiredSkills.slice(0, 4).join(' · ')}</p>
                              </div>
                              <div className="rounded-xl bg-white p-2 text-[11px] font-bold leading-5 text-slate-600">
                                <p className="mb-1 font-black text-[#0f2b46]">الواجبات/التقييم</p>
                                <p>{term.assignments[0]}</p>
                                <p className="mt-1 text-[#a8841a]">{term.finalEvaluation}</p>
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </section>
                )}

                {programSection === 'content' && (
                  <Button type="button" size="sm" variant="outline" onClick={() => setProgramSection('schedule')} className="mt-4 border-[#c9a227]/40 font-bold text-[#0f2b46]">
                    <ChevronLeft className="ml-1 h-4 w-4" /> العودة إلى جدول الدراسة
                  </Button>
                )}

                {/* تنظيم محتوى البرنامج داخل تبويبات فرعية حتى لا تتكدس أدلة الدراسة والواجبات والوحدات في صفحة واحدة */}
                {programSection === 'content' && (!curriculumReady ? (
                  <PendingStudyContent
                    progressive={active.program.curriculumReadiness?.progressiveMaterialsEnabled === true}
                    books={active.program.books || []}
                    message={curriculumMessage}
                  />
                ) : (
                <Tabs value={programContentTab} onValueChange={setProgramContentTab} dir="rtl" className="mt-5 space-y-4">
                  <TabsList className="flex h-auto w-full flex-wrap gap-1 bg-slate-50 p-1">
                    <TabsTrigger value="books" className="text-[10px] font-black sm:text-xs"><BookOpen className="ml-1 h-3.5 w-3.5" /> الكتب ({active.program.books?.length || 0})</TabsTrigger>
                    <TabsTrigger value="guides" className="text-[10px] font-black sm:text-xs"><BookMarked className="ml-1 h-3.5 w-3.5" /> أدلة الدراسة ({displayStudyGuides.length})</TabsTrigger>
                    <TabsTrigger value="assignments" className="text-[10px] font-black sm:text-xs"><ClipboardCheck className="ml-1 h-3.5 w-3.5" /> الواجبات ({assignments.length})</TabsTrigger>
                    <TabsTrigger value="units" className="text-[10px] font-black sm:text-xs"><BookOpen className="ml-1 h-3.5 w-3.5" /> الوحدات ({active.units.length})</TabsTrigger>
                    <TabsTrigger value="exams" className="text-[10px] font-black sm:text-xs"><ListChecks className="ml-1 h-3.5 w-3.5" /> الامتحانات ({(active.semesterExams?.length || 0) + active.units.filter((u) => u.examId).length})</TabsTrigger>
                  </TabsList>

                  <TabsContent value="books" className="mt-0">
                    {(active.program.books || []).length > 0 ? (
                      <section className="rounded-2xl border border-[#0f2b46]/10 bg-white p-4 shadow-sm">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]"><BookOpen className="h-4 w-4 text-[#a8841a]" /> المقرر والكتاب</h3>
                            <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">كل الكتب والمصادر المقررة لهذا البرنامج في مكان واحد للتحميل أو الفتح.</p>
                          </div>
                          <Badge className="bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]">{active.program.books?.length || 0} مصدر</Badge>
                        </div>
                        <div className="grid gap-3 md:grid-cols-2">
                          {(active.program.books || []).map((book) => (
                            <article key={book.id || book.title} className="rounded-2xl border border-slate-100 bg-[#f8fafc] p-4">
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <p className="text-sm font-black leading-6 text-[#0f2b46]">{book.title || 'كتاب مقرر'}</p>
                                  {book.titleEn ? <p className="mt-1 text-[11px] font-bold text-[#a8841a]">{book.titleEn}</p> : null}
                                  <p className="mt-1 text-[11px] font-bold text-slate-500">{book.semester ? `الفصل ${book.semester}` : 'مصدر عام'}{book.source ? ` · ${book.source}` : ''}</p>
                                </div>
                                <BookOpen className="h-5 w-5 shrink-0 text-[#a8841a]" />
                              </div>
                              <Button type="button" onClick={() => openBookResource(book)} className="mt-3 w-full bg-[#0f2b46] text-xs font-black text-[#e0b83a] hover:bg-[#12365c]">
                                فتح / تحميل الكتاب
                              </Button>
                              {book.id && book.hasFile && <StudyBook id={book.id} title={book.title || 'كتاب مقرر'} />}
                            </article>
                          ))}
                        </div>
                      </section>
                    ) : (
                      <section className="rounded-2xl border border-slate-100 bg-slate-50 p-6 text-center text-xs font-bold leading-6 text-slate-500">
                        لا توجد كتب مقررة منشورة لهذا البرنامج بعد.
                      </section>
                    )}
                  </TabsContent>

                  <TabsContent value="guides" className="mt-0">
                <StudySelection key={active.program.id} kind="reading">
                {displayStudyGuides.length > 0 ? (
                  <section className="rounded-2xl border border-[#0f2b46]/10 bg-white p-4 shadow-sm">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]"><BookMarked className="h-4 w-4 text-[#a8841a]" /> أدلة الدراسة والمحاضرات</h3>
                        <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">محاور مذاكرة مولدة من كتبك وبنك المعرفة، لتجهيزك للواجبات والامتحانات والمناقشة.</p>
                      </div>
                      <Badge className="bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]">{displayStudyGuides.length} دليل</Badge>
                    </div>
                    <div className="space-y-3">
                      {displayStudyGuides.map((guide) => (
                        <article key={guide.id} tabIndex={0} data-study={guide.id} className="rounded-2xl border border-slate-100 bg-[#f8fafc] p-3">
                          <div className="mb-2 flex flex-wrap items-center gap-2">
                            <Badge className="bg-[#0f2b46] text-[9px] font-black text-[#e0b83a] hover:bg-[#0f2b46]">
                              {guide.semester === 2 ? 'الفصل الثاني' : guide.semester === 3 ? 'بحث/مشروع' : 'الفصل الأول'}
                            </Badge>
                            <h4 className="text-sm font-black leading-6 text-[#0f2b46]">{guide.title}</h4>
                          </div>
                          <p className="text-xs font-bold leading-6 text-slate-600">{guide.overview}</p>
                          <div className="mt-3 grid gap-2 md:grid-cols-3">
                            <div className="rounded-xl bg-white p-2 text-[11px] font-bold leading-5 text-slate-600">
                              <p className="mb-1 font-black text-[#0f2b46]">أهداف التعلم</p>
                              {guide.objectives.slice(0, 4).map((x, i) => <p key={i}>• {x}</p>)}
                            </div>
                            <div className="rounded-xl bg-white p-2 text-[11px] font-bold leading-5 text-slate-600">
                              <p className="mb-1 font-black text-[#0f2b46]">محاور رئيسية</p>
                              {guide.sections.slice(0, 4).map((s, i) => <p key={i}>• {s.title}</p>)}
                            </div>
                            <div className="rounded-xl bg-white p-2 text-[11px] font-bold leading-5 text-slate-600">
                              <p className="mb-1 font-black text-[#0f2b46]">أسئلة نقاش</p>
                              {guide.discussionQuestions.slice(0, 3).map((x, i) => <p key={i}>• {x}</p>)}
                            </div>
                          </div>
                          {guide.sections.length > 0 && (
                            <details className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
                              <summary className="cursor-pointer text-xs font-black text-[#0f2b46]">عرض جميع محاور الدليل ({guide.sections.length}) ومراجعها</summary>
                              <div className="mt-3 space-y-3">
                                {guide.sections.map((section, i) => (
                                  <div key={i} className="rounded-lg border border-slate-100 p-3">
                                    <p className="text-xs font-black text-[#0f2b46]">{i + 1}. {section.title}</p>
                                    <p className="mt-1 whitespace-pre-wrap break-words text-[11px] font-bold leading-6 text-slate-600">{section.summary}</p>
                                    {(section.sourceTitles || []).length > 0 && (
                                      <p className="mt-2 text-[11px] text-slate-600">العناوين المرجعية: {section.sourceTitles?.join('، ')}</p>
                                    )}
                                    {(section.pageRefs || []).length > 0 && (
                                      <p className="mt-1 text-[11px] font-bold text-slate-700">مراجع الصفحات: {section.pageRefs?.join('، ')}</p>
                                    )}
                                    {(section.sourceKnowledgeIds || []).length > 0 && (
                                      <p className="mt-1 text-[10px] text-slate-500">عناصر المعرفة المرتبطة: {section.sourceKnowledgeIds?.length}</p>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </details>
                          )}
                          {guide.keyTerms.length > 0 && (
                            <div className="mt-3 flex flex-wrap gap-1">
                              {guide.keyTerms.slice(0, 12).map((x, i) => <span key={i} className="rounded-full bg-[#f7edd0] px-2 py-1 text-[10px] font-black text-[#a8841a]">{x}</span>)}
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  </section>
                ) : (
                  <section className="rounded-2xl border border-slate-100 bg-slate-50 p-6 text-center text-xs font-bold leading-6 text-slate-500">
                    لا توجد أدلة دراسة منشورة لهذا البرنامج بعد.
                  </section>
                )}
                  </StudySelection>
                  </TabsContent>

                  <TabsContent value="assignments" className="mt-0">
                <StudySelection key={active.program.id} kind="assignment">
                {assignments.length > 0 ? (
                  <section className="rounded-2xl border border-[#c9a227]/35 bg-[#fffaf0] p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-black text-[#0f2b46]">واجباتي وتكليفاتي</h3>
                        <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">سلّم الواجبات المطلوبة لكل فصل؛ التصحيح يظهر هنا ويدخل في ملفك الأكاديمي.</p>
                      </div>
                      <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{assignments.length} واجب</Badge>
                    </div>
                    <div className="space-y-3">
                      {assignments.map((a) => {
                        const submission = a.submission
                        const graded = submission?.status === 'GRADED'
                        const needsRevision = submission?.status === 'NEEDS_REVISION'
                        const submitted = !!submission && !needsRevision
                        const beforeUnitStart = !!a.opensAt && (a.dueMode === 'UNIT' || a.dueMode === 'UNIT_DAYS') && new Date(a.opensAt).getTime() > Date.now()
                        return (
                          <article key={a.id} data-study={submitted ? undefined : a.id} className="rounded-2xl border border-[#0f2b46]/10 bg-white p-4 shadow-sm">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  {graded ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <CircleDashed className="h-4 w-4 text-slate-300" />}
                                  <h4 className="text-sm font-black text-[#0f2b46]">{a.title}</h4>
                                  <Badge variant="outline" className="text-[9px] font-black">{a.semester === 2 ? 'الفصل الثاني' : a.semester === 3 ? 'بحث/مشروع' : 'الفصل الأول'}</Badge>
                                  <Badge className="bg-[#f7edd0] text-[9px] font-black text-[#a8841a] hover:bg-[#f7edd0]">{a.points} نقاط</Badge>
                                  {a.weight > 0 && <Badge className="bg-emerald-50 text-[9px] font-black text-emerald-700 hover:bg-emerald-50">وزن {a.weight}%</Badge>}
                                </div>
                                <p className="mt-2 text-xs font-bold leading-6 text-slate-600">{a.description}</p>
                                {a.rubric && <p className="mt-2 rounded-xl bg-slate-50 p-2 text-[11px] font-bold leading-5 text-slate-500">معايير التصحيح: {a.rubric}</p>}
                                {a.dueMode === 'UNIT' || a.dueMode === 'UNIT_DAYS' ? (
                                  <p className="mt-1 text-[11px] font-bold text-indigo-700">
                                    مرتبط بالوحدة · يبدأ احتساب المهلة {a.opensAt ? new Date(a.opensAt).toLocaleDateString('ar-EG') : 'من موعد الوحدة'} · {a.dueMode === 'UNIT' ? 'تنتهي بنهاية الوحدة' : `المدة ${a.dueDays} يوم من موعد الوحدة بحد أقصى نهايتها`}
                                  </p>
                                ) : a.dueMode === 'ENROLLMENT_DAYS' ? <p className="mt-1 text-[11px] font-bold text-indigo-700">المدة {a.dueDays} يوم من تاريخ تسجيلك في البرنامج</p> : a.dueMode === 'SEMESTER_DAYS' ? <p className="mt-1 text-[11px] font-bold text-indigo-700">المدة {a.dueDays} يوم من تاريخ اعتماد الفصل السابق</p> : null}
                                {a.dueAt && <p className="mt-1 text-[11px] font-bold text-amber-700">آخر موعد لك: {new Date(a.dueAt).toLocaleDateString('ar-EG')}</p>}
                                {beforeUnitStart && <p className="mt-1 text-[11px] font-bold text-slate-600">موعد بداية احتساب المهلة: {new Date(a.opensAt!).toLocaleDateString('ar-EG')} — يمكنك التسليم مبكرًا إن أنجزت الواجب.</p>}
                              </div>
                              <span className={`rounded-full px-2.5 py-1 text-[10px] font-black ${graded ? 'bg-emerald-100 text-emerald-700' : needsRevision ? 'bg-amber-100 text-amber-700' : submitted ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-500'}`}>
                                {graded ? `مصحح ${submission?.score ?? '-'}/${a.points}` : needsRevision ? 'يحتاج تعديل' : submitted ? 'تم التسليم' : 'لم يسلّم بعد'}
                              </span>
                            </div>

                            {submission && (
                              <div className="mt-3 rounded-xl bg-[#f8fafc] p-3 text-[11px] font-bold leading-5 text-slate-600">
                                <p className="font-black text-[#0f2b46]">تسليمك الحالي</p>
                                {submission.answerText && <p className="mt-1 rounded-lg bg-white p-2 ring-1 ring-slate-100">{submission.answerText}</p>}
                                {submission.fileName && <p className="mt-1 text-[#a8841a]">ملف مرفق: {submission.fileName} {submission.size ? `(${Math.ceil(submission.size / 1024)} ك.ب)` : ''}</p>}
                                {(submission.fileUrl || submission.downloadUrl) && (
                                  <a className="mt-2 inline-flex rounded-lg border border-[#d6bb6e]/60 bg-white px-3 py-1.5 text-[11px] font-black text-[#0f2b46] hover:bg-[#fff7df]" href={submission.fileUrl || submission.downloadUrl || '#'} target="_blank" rel="noopener noreferrer">
                                    تحميل ملفي
                                  </a>
                                )}
                                {submission.feedback && <p className={`mt-1 ${needsRevision ? 'text-amber-700' : 'text-emerald-700'}`}>ملاحظة التصحيح: {submission.feedback}</p>}
                              </div>
                            )}

                            {!graded && (
                              <div className="mt-3 grid gap-2 md:grid-cols-[1fr_220px]">
                                <div><Textarea
                                  maxLength={12000}
                                  rows={3}
                                  value={assignmentDrafts[a.draft?.scope ?? a.id] ?? a.draft?.value ?? ''}
                                  onChange={(e) => setAssignmentDrafts((prev) => ({ ...prev, [a.draft?.scope ?? a.id]: e.target.value }))}
                                  placeholder={needsRevision ? 'أعد كتابة/تعديل إجابتك هنا...' : 'اكتب إجابتك أو ملخص واجبك هنا...'}
                                  className="text-xs"
                                />
                                <DraftSave row={a} text={assignmentDrafts[a.draft?.scope ?? a.id] ?? a.draft?.value ?? ''}/></div>
                                <div className="space-y-2">
                                  <Input type="file" onChange={(e) => setAssignmentFiles((prev) => ({ ...prev, [a.id]: e.target.files?.[0] || null }))} className="text-xs" />
                                  {assignmentFiles[a.id] && <p className="text-[10px] font-bold text-slate-500">الملف المختار: {assignmentFiles[a.id]?.name}</p>}
                                  <Button onClick={() => submitAssignment(a.id)} disabled={submittingAssignmentId === a.id} className="w-full bg-[#0f2b46] text-xs font-black text-[#e0b83a] hover:bg-[#12365c]">
                                    {submittingAssignmentId === a.id ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <ClipboardCheck className="ml-1 h-3.5 w-3.5" />}
                                    {submission ? 'إعادة التسليم' : 'تسليم الواجب'}
                                  </Button>
                                </div>
                              </div>
                            )}
                            {a.dueAt && new Date(a.dueAt).getTime() < Date.now() && !graded && (
                              <AssignmentReopenAppeal programId={a.programId} semester={a.semester} unitId={a.unitId ?? null} />
                            )}
                          </article>
                        )
                      })}
                    </div>
                  </section>
                ) : (
                  <section className="rounded-2xl border border-slate-100 bg-slate-50 p-6 text-center text-xs font-bold leading-6 text-slate-500">
                    لا توجد واجبات منشورة لهذا البرنامج بعد.
                  </section>
                )}
                  </StudySelection>
                  </TabsContent>

                  <TabsContent value="units" className="mt-0">
                {/* Units — مجمّعة حسب الفصل، والمقفل يبيّن سببه في مكانه */}
                <div className="space-y-5">
                  {unitsBySemester.map(({ semester, units }) => (
                    <section key={semester} className="space-y-3">
                      <h3 className="text-sm font-black text-[#0f2b46]">الفصل {semesterLabel(semester)}</h3>
                      {units.map((u) => {
                        const lockedReason = unitLockedReason(u)
                        const locked = lockedReason != null
                        return (
                          <div
                            key={u.id}
                            className={`flex flex-col gap-3 rounded-xl border p-4 shadow-sm transition-colors sm:flex-row sm:items-center ${locked ? 'border-slate-100 bg-slate-50 opacity-70' : 'border-slate-100 bg-white hover:border-[#c9a227]/50'}`}
                          >
                            <div
                              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-black ${
                                u.completed ? 'bg-emerald-100 text-emerald-700' : locked ? 'bg-slate-200 text-slate-500' : 'bg-[#0f2b46] text-[#e0b83a]'
                              }`}
                            >
                              {locked ? <Lock className="h-4 w-4" /> : u.order}
                            </div>
                            <div className="flex-1">
                              <div className="flex items-center gap-2">
                                <h3 className="text-sm font-extrabold text-[#0f2b46]">{u.title}</h3>
                                {u.completed ? (
                                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                                ) : locked ? (
                                  <Lock className="h-4 w-4 text-slate-400" />
                                ) : (
                                  <CircleDashed className="h-4 w-4 text-slate-300" />
                                )}
                              </div>
                              <p className="mt-0.5 line-clamp-1 text-xs text-slate-500">{u.summary}</p>
                              {locked && (
                                <p className="mt-1 text-[11px] font-black leading-5 text-amber-700">{lockedReason}</p>
                              )}
                              {u.bestScore != null && (
                                <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-black ${
                                  u.examPassed ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
                                }`}>
                                  أفضل نتيجة: {u.bestScore}% {u.examPassed ? '— ناجح ✓' : `(النجاح ${u.examPassScore}%)`}
                                </span>
                              )}
                            </div>
                            <div className="flex shrink-0 gap-2">
                              <Button size="sm" onClick={() => openUnitGuarded(u)} className={locked ? 'bg-slate-400 font-bold text-white hover:bg-slate-400' : 'bg-[#0f2b46] font-bold text-[#f5f0e1] hover:bg-[#12365c]'}>
                                <BookOpen className="ml-1 h-3.5 w-3.5" /> المحتوى
                              </Button>
                              {u.examId && (
                                <Button size="sm" variant="outline" onClick={() => openUnitExamGuarded(u)} className="border-[#c9a227] font-bold text-[#a8841a] hover:bg-[#f7edd0]">
                                  <ClipboardCheck className="ml-1 h-3.5 w-3.5" /> الاختبار
                                </Button>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </section>
                  ))}
                </div>
                  </TabsContent>

                  <TabsContent value="exams" className="mt-0">
                    <section className="space-y-3 rounded-2xl border border-[#0f2b46]/10 bg-white p-4 shadow-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]"><ListChecks className="h-4 w-4 text-[#a8841a]" /> الامتحانات والاختبارات</h3>
                          <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">امتحانات الفصول واختبارات الوحدات المنشورة لهذا البرنامج.</p>
                        </div>
                        <Badge className="bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]">{(active.semesterExams?.length || 0) + active.units.filter((u) => u.examId).length} اختبار</Badge>
                      </div>
                      {(active.semesterExams?.length || 0) > 0 ? (
                        <div className="space-y-3">
                          {active.semesterExams!.map((exam: any) => {
                            const tuitionGate = exam.tuitionGate
                            const tuitionLocked = Boolean(tuitionGate && !tuitionGate.allowed)
                            const prereqLocked = exam.semester > 1 && exam.progression?.open !== true
                            const locked = prereqLocked || tuitionLocked || !exam.readiness?.readyMarked || (exam.activityWindow?.open === false && !exam.activityWindow.canResume)
                            return (
                              <article key={exam.id} className="rounded-2xl border border-[#0f2b46]/10 bg-[#f8fafc] p-4">
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                  <div className="min-w-0 flex-1">
                                    <h4 className="text-sm font-black text-[#0f2b46]">{exam.title}</h4>
                                    <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">{exam.questionCount} سؤال · {exam.durationMin} دقيقة · حد النجاح {exam.passScore}%</p>
                                    {exam.bestScore != null && <p className="mt-2 text-[11px] font-black text-[#a8841a]">أفضل نتيجة: {exam.bestScore}% {exam.passed ? '— ناجح' : ''}</p>}
                                    {exam.readiness && <p className="mt-2 text-[11px] font-bold text-slate-500">اختبارات الوحدات: {exam.readiness.passedUnitExamsCount}/{exam.readiness.unitExamsCount} · الواجبات: {exam.readiness.passedAssignmentsCount}/{exam.readiness.assignmentsCount}</p>}
                                    {exam.activityWindow?.open === false && !exam.activityWindow.canResume && <p className="mt-2 text-[11px] font-bold text-amber-700">{exam.activityWindow.message}</p>}
                                    {tuitionLocked && tuitionGate?.message ? <p className="mt-2 rounded-xl bg-amber-50 p-2 text-[11px] font-bold text-amber-700">{tuitionGate.message}</p> : null}
                                  </div>
                                  <div className="flex shrink-0 flex-col gap-2">
                                    {!prereqLocked && !tuitionLocked && exam.activityWindow?.open !== false && !exam.readiness?.readyMarked ? (
                                      <Button type="button" size="sm" onClick={() => markReadyForSemesterExam(exam.semester)} className="bg-emerald-600 text-xs font-black text-white hover:bg-emerald-700">
                                        جاهز للامتحان
                                      </Button>
                                    ) : null}
                                    <Button type="button" size="sm" onClick={() => handleSemesterExamAction(exam)} disabled={locked} className="bg-[#c9a227] text-xs font-black text-[#0f2b46] hover:bg-[#e0b83a] disabled:opacity-50">
                                      {tuitionLocked ? 'مغلق لحين السداد' : exam.activityWindow?.open === false ? (exam.activityWindow.canResume ? 'استئناف المحاولة' : 'الفصل مغلق') : exam.bestScore != null ? 'إعادة الامتحان' : 'ابدأ الامتحان'}
                                    </Button>
                                  </div>
                                </div>
                                {active.decisionActive && exam.decisionBrief ? (
                                  <SemesterDecisionPanel
                                    brief={exam.decisionBrief}
                                    busy={decisionBusy}
                                    onRaise={() => setDecisionDialog({ semester: exam.semester, mode: 'raise' })}
                                    onWithdraw={() => void withdrawDecision(exam.semester)}
                                  />
                                ) : null}
                              </article>
                            )
                          })}
                        </div>
                      ) : null}
                      {active.units.some((u) => u.examId) ? (
                        <div className="space-y-2">
                          <p className="text-xs font-black text-[#0f2b46]">اختبارات الوحدات</p>
                          {active.units.filter((u) => u.examId).map((u) => (
                            <button key={u.id} type="button" onClick={() => openExam(u.examId!)} className="flex w-full items-center justify-between rounded-2xl border border-slate-100 bg-white p-3 text-right hover:border-[#c9a227]/60">
                              <span className="min-w-0 flex-1 break-words text-xs font-black text-[#0f2b46]">{u.title}</span>
                              <span className="shrink-0 text-[11px] font-bold text-[#a8841a]">فتح الاختبار</span>
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {!(active.semesterExams?.length || 0) && !active.units.some((u) => u.examId) && (
                        <p className="rounded-2xl bg-slate-50 p-5 text-center text-xs font-bold text-slate-500">لا توجد امتحانات منشورة لهذا البرنامج بعد.</p>
                      )}
                    </section>
                  </TabsContent>
                </Tabs>
                ))}
              </CardContent>
            </Card>
          ) : null}

          {/* 12.2: امتحانا الفصلين من الكتب المقررة */}
          {!active?.archiveMode && decisionDialog && active?.decisionActive
            ? (() => {
                const exam = (active.semesterExams || []).find((e: any) => e.semester === decisionDialog.semester)
                if (!exam?.decisionBrief) return null
                return (
                  <SemesterDecisionDialog
                    key={`${decisionDialog.semester}:${decisionDialog.mode}`}
                    brief={exam.decisionBrief}
                    examTitle={exam.title}
                    semester={decisionDialog.semester}
                    mode={decisionDialog.mode}
                    busy={decisionBusy}
                    onConfirm={(intent, consentToZeros) => void confirmDecisionDialog(intent, consentToZeros)}
                    onClose={() => setDecisionDialog(null)}
                  />
                )
              })()
            : null}
          {!active?.archiveMode && programSection !== 'content' && active?.semesterExams && active.semesterExams.length > 0 && curriculumReady && (
            active.semesterExams.map((exam: any, idx: number) => {
              // بوابة التسلسل: الاعتماد الرسمي يكفي حتى مع رسوب الفصل السابق.
              const readiness = exam.readiness
              const tuitionGate = exam.tuitionGate
              const tuitionLocked = Boolean(tuitionGate && !tuitionGate.allowed)
              const prereqLocked = exam.semester > 1 && exam.progression?.open !== true
              const locked = prereqLocked || tuitionLocked || !readiness?.readyMarked || (exam.activityWindow?.open === false && !exam.activityWindow.canResume)
              return (
                <Card key={exam.id} className={`border-[#0f2b46]/15 bg-[#0f2b46] text-[#f5f0e1] ${locked ? 'opacity-80' : ''}`}>
                  <CardContent className="p-5 sm:p-6">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <BookMarked className="h-5 w-5 text-[#e0b83a]" />
                          <h2 className="text-base font-black">{exam.title}</h2>
                          {locked && (
                            <Badge className="bg-amber-500/20 text-[9px] font-black text-amber-300 hover:bg-amber-500/20">
                              {prereqLocked
                                ? `مقفل — ${exam.progression?.reasons?.[0] || 'يلزم اعتماد نتيجة الفصل السابق'}`
                                : tuitionLocked ? 'مقفل لحين سداد الرسوم المستحقة' : exam.activityWindow?.open === false && !exam.activityWindow.canResume ? (exam.activityWindow.message || 'الفصل مغلق') : 'مقفل — اضغط جاهز للامتحان أولاً'}
                            </Badge>
                          )}
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-[#e0b83a]/90">
                          {exam.questionCount} سؤالاً متنوعاً · المدة {exam.durationMin} دقيقة (لا تقل عن ساعتين وفق اللوائح) · حد النجاح {exam.passScore}%
                          {active.booksCount ? ` · مبني على الكتب المقررة` : ''}
                        </p>
                        {exam.bestScore != null && (
                          <div className="mt-2.5 inline-flex items-center gap-2 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-black">
                            {exam.passed ? '✓' : '⟳'} أفضل نتيجة: {exam.bestScore}%
                          </div>
                        )}
                        {readiness && (
                          <div className="mt-3 rounded-xl bg-white/10 p-3 text-[11px] font-bold leading-5 text-[#f5f0e1]">
                            <p>اختبارات الوحدات: {readiness.passedUnitExamsCount}/{readiness.unitExamsCount} · الواجبات: {readiness.passedAssignmentsCount}/{readiness.assignmentsCount}</p>
                            {readiness.missingAssignmentWeight > 0 ? <p className="mt-1 text-amber-200">تنبيه: الوحدات والواجبات غير المكتملة لا تكسب علامات في المجموع التراكمي حتى يتم تصحيحها، لكنها لا تخفض نتيجة الامتحان الفصلي.</p> : null}
                          </div>
                        )}
                        {tuitionLocked && tuitionGate?.message ? (
                          <div className="mt-3 rounded-xl bg-amber-100/15 p-3 text-[11px] font-extrabold leading-5 text-amber-100">
                            {tuitionGate.message}
                          </div>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-col gap-2">
                        {!prereqLocked && !tuitionLocked && exam.activityWindow?.open !== false && !readiness?.readyMarked ? (
                          <Button
                            onClick={() => markReadyForSemesterExam(exam.semester)}
                            className="bg-emerald-600 font-extrabold text-white hover:bg-emerald-700"
                          >
                            <CheckCircle2 className="ml-1 h-4 w-4" /> جاهز للامتحان
                          </Button>
                        ) : null}
                        <Button
                          onClick={() => handleSemesterExamAction(exam)}
                          disabled={locked}
                          className="bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a] disabled:opacity-50"
                        >
                          <Hourglass className="ml-1 h-4 w-4" />
                          {tuitionLocked ? 'مغلق لحين السداد' : exam.activityWindow?.open === false ? (exam.activityWindow.canResume ? 'استئناف المحاولة' : 'الفصل مغلق') : exam.bestScore != null ? 'إعادة الامتحان' : 'ابدأ امتحان الفصل'}
                        </Button>
                      </div>
                    </div>
                    {active.decisionActive && exam.decisionBrief ? (
                      <SemesterDecisionPanel
                        brief={exam.decisionBrief}
                        busy={decisionBusy}
                        onRaise={() => setDecisionDialog({ semester: exam.semester, mode: 'raise' })}
                        onWithdraw={() => void withdrawDecision(exam.semester)}
                      />
                    ) : null}
                  </CardContent>
                </Card>
              )
            })
          )}

          {!active?.archiveMode && (active?.pendingReviewExams || 0) > 0 && (
            <div className="rounded-xl border border-[#c9a227]/40 bg-[#f7edd0]/50 p-4 text-xs font-bold leading-relaxed text-[#5c4d1a]">
              امتحان مولّد بالذكاء الاصطناعي لهذا التخصص يقرأه المشرف الذكي الآن — بانتظار مراجعة الإدارة واعتماد أسئلته قبل نشره لك. ستصلك إشعار عند نشره.
            </div>
          )}

          {/* Available programs */}
          {available.length > 0 && (
            <Card className="border-[#0f2b46]/10">
              <CardContent className="p-5">
                <h2 className="mb-4 text-base font-black text-[#0f2b46]">برامج متاحة للتسجيل</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  {available.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => openProgramDetails(p.id)}
                      className="flex items-center justify-between rounded-xl border border-slate-100 bg-white p-4 text-right shadow-sm transition-colors hover:border-[#c9a227]"
                    >
                      <div>
                        <div className="text-sm font-extrabold text-[#0f2b46]">{p.titleAr}</div>
                        <div className="text-[11px] text-slate-400">{p.unitsCount > 0 ? `${p.unitsCount} وحدات تدريبية` : 'اعتماد مباشر'}</div>
                      </div>
                      <ChevronLeft className="h-4 w-4 text-[#c9a227]" />
                    </button>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
            </TabsContent>

            <TabsContent value="supervision" className="mt-6">
              {!active?.archiveMode && dashboardTab === 'supervision' ? <StudentSupervisionTab /> : null}
            </TabsContent>

            <TabsContent value="lectures" className="mt-6">
              {dashboardTab === 'lectures' ? <StudentLectures key={active?.program.id} programId={active?.program.id} /> : null}
            </TabsContent>

            <TabsContent value="guide" className="mt-6">
              {dashboardTab === 'guide' && guideVideo ? (
                <StudentGuideVideoTab introText={guideVideo.introText} videoUrl={guideVideo.videoUrl} />
              ) : null}
            </TabsContent>

            <TabsContent value="payments" className="mt-6">
              {dashboardTab === 'payments' ? <PaymentsTab key={user?.id} requestedInvoice={researchInvoice} refundViewerId={user?.id} /> : null}
            </TabsContent>

            <TabsContent value="deliverables" className="mt-6">
              <Card className="border-[#0f2b46]/10 bg-white">
                <CardContent className="p-5">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="flex items-center gap-2 text-base font-black text-[#0f2b46]"><Award className="h-5 w-5 text-[#c9a227]" /> مخرجاتي وخدماتي</h2>
                      <p className="mt-1 text-xs font-bold text-slate-500">هنا تظهر الشهادات، المعادلات، روابط تحميل الحقائب، تقارير الاستشارة أو أي مخرج تنشره الإدارة لطلبك.</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge className="bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]">{serviceDeliverables.length} مخرج</Badge>
                      <Button size="sm" onClick={() => navigate('apply')} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">طلب خدمة/برنامج جديد</Button>
                    </div>
                  </div>
                  {serviceDeliverablesLoading ? (
                    <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-100 bg-slate-50 p-6 text-sm font-black text-slate-500">
                      <Loader2 className="h-4 w-4 animate-spin" /> جاري تحميل المخرجات...
                    </div>
                  ) : serviceDeliverables.length ? (
                    <div className="grid gap-3">
                      {serviceDeliverables.map((d) => (
                        <div key={d.id} className="rounded-2xl border border-[#0f2b46]/10 bg-slate-50 p-4">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0">
                              <Badge className="mb-2 bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{d.typeLabel || d.type}</Badge>
                              <h3 className="text-sm font-black text-[#0f2b46]">{d.title}</h3>
                              <p className="mt-1 text-[11px] font-bold text-slate-400">الطلب: {d.application?.program || 'طلب خدمة'} — {d.application?.reference}</p>
                              {d.description && <p className="mt-2 text-xs font-bold leading-6 text-slate-600">{d.description}</p>}
                              {d.meetingAt && <p className="mt-1 text-[11px] font-bold text-[#a8841a]">موعد الجلسة: {new Date(d.meetingAt).toLocaleString('ar-EG')}</p>}
                              {d.certificateId && <p className="mt-1 text-[11px] font-bold text-emerald-700">رقم الشهادة/الاعتماد: {d.certificateId}</p>}
                            </div>
                            <div className="flex shrink-0 flex-wrap gap-2">
                              <a href={d.downloadUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-lg bg-[#0f2b46] px-3 text-xs font-black text-white hover:bg-[#1b3a5d]">
                                <FileText className="ml-1 h-3.5 w-3.5" /> فتح/تحميل
                              </a>
                              <button type="button" onClick={() => openDashboardPdf(`/api/pdf/service-deliverables/${encodeURIComponent(d.id)}`, `AACT-DELIVERABLE-${d.id}.pdf`)} className="inline-flex h-9 items-center rounded-lg border border-[#c9a227] bg-white px-3 text-xs font-black text-[#a8841a] hover:bg-[#f7edd0]">
                                <ScrollText className="ml-1 h-3.5 w-3.5" /> PDF
                              </button>
                              {d.verificationUrl && (
                                <a href={d.verificationUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-lg border border-[#c9a227] px-3 text-xs font-black text-[#a8841a] hover:bg-[#f7edd0]">
                                  تحقق
                                </a>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-sm font-bold leading-7 text-slate-500">
                      <p>لا توجد مخرجات منشورة بعد. عندما تعتمد الإدارة شهادة أو معادلة أو رابط حقيبة أو تقرير استشارة سيظهر هنا مباشرة.</p>
                      <Button size="sm" onClick={() => navigate('apply')} className="mt-4 bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">تقديم طلب جديد</Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="notifications" className="mt-6">
              <Card className="border-[#0f2b46]/10 bg-white">
                <CardContent className="p-5">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="flex items-center gap-2 text-base font-black text-[#0f2b46]"><Bell className="h-5 w-5 text-[#c9a227]" /> إشعاراتي داخل المنصة</h2>
                    <Badge className="bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]">{studentSummary?.unread || 0} غير مقروء</Badge>
                  </div>
                  <div className="space-y-3">
                    {visibleNotifItems.length ? visibleNotifItems.map((n) => (
                      <div key={n.id} onClick={() => openNotificationItem(n)} className={`cursor-pointer rounded-2xl border p-4 ${n.read ? 'border-slate-100 bg-slate-50' : 'border-[#c9a227]/40 bg-[#fffaf0]'} hover:bg-[#fff3d6]`}>
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="break-words text-sm font-black text-[#0f2b46]">{n.title}</p>
                            <p className="mt-1 break-words text-xs font-bold leading-6 text-slate-600">{n.body}</p>
                            <p className="mt-1 text-[11px] font-bold text-slate-400">{new Date(n.createdAt).toLocaleString('ar-EG')}</p>
                          </div>
                          {!n.read ? <Badge className="bg-[#c9a227] text-[#0f2b46] hover:bg-[#c9a227]">جديد</Badge> : null}
                        </div>
                      </div>
                    )) : <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">{visibleNotifLoaded ? 'لا توجد إشعارات بعد.' : 'جارٍ تحميل الإشعارات…'}</div>}
                  </div>
                  {visibleNotifItems.length < visibleNotifTotal && (
                    <Button type="button" variant="outline" onClick={() => loadNotifications(visibleNotifItems.length)} className="mt-4 w-full rounded-2xl border-[#c9a227]/50 font-black text-[#a8841a] hover:bg-[#f7edd0]">
                      عرض المزيد ({visibleNotifTotal - visibleNotifItems.length} إشعار متبقٍ)
                    </Button>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="messages" className="mt-6">
              {dashboardTab === 'messages' ? <StudentAdminMessages key={adminMessagesAdmissionId ?? 'none'} initialAdmissionId={adminMessagesAdmissionId} /> : null}
            </TabsContent>

            <TabsContent value="thesis" className="mt-6">
              {showResearchTab && dashboardTab === 'thesis' ? <ThesisTab /> : null}
            </TabsContent>

            <TabsContent value="transcript" className="mt-6">
              {dashboardTab === 'transcript' ? <TranscriptTab /> : null}
            </TabsContent>

            <TabsContent value="certs" className="mt-6">
              {dashboardTab === 'certs' ? <>
                <a href="/campus/graduation" className="mb-4 inline-block rounded-lg bg-[#10233f] px-4 py-2 font-bold text-amber-200">حفلات تخرّجي · جميع الدفعات</a>
                <CertificatesTab />
              </> : null}
            </TabsContent>

            <TabsContent value="researcher" className="mt-6">
              {dashboardTab === 'researcher' ? (
                <ResearcherPortalTab onOpenPayments={(invoice) => { setResearchInvoice(invoice); selectDashboardTab('payments') }} />
              ) : null}
            </TabsContent>
          </Tabs>
        </div>

        {/* Sidebar */}
        <div className="space-y-5">
          {!hasProgramDashboard ? (
            <Card className="border-[#0f2b46]/10 bg-white">
              <CardContent className="p-5">
                <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]"><Award className="h-5 w-5 text-[#c9a227]" /> {hasStudyIdentity ? 'بوابة المتقدم للدراسة' : 'بوابة خدماتك'}</h2>
                <p className="mt-2 text-xs font-bold leading-6 text-slate-600">
                  {hasStudyIdentity
                    ? 'هذا حساب متقدم لبرنامج دراسي. تبقى الدفعات والإشعارات ظاهرة هنا إلى أن تعتمد الإدارة الطلب وتفعّل التسجيل الدراسي، ثم تظهر تبويبات الكتب والاختبارات والسجل الأكاديمي.'
                    : 'أنت حالياً في مسار خدمة عابرة، لذلك لا تظهر لك تبويبات البرامج، بحث التخرج أو السجل الأكاديمي. تابع الدفع والمخرجات والإشعارات فقط.'}
                </p>
                <div className="mt-3 grid gap-2 text-[11px] font-bold text-slate-600">
                  <div className="rounded-xl bg-slate-50 p-3">الدفعات المعلقة: <b className="text-[#0f2b46]">{studentSummary?.summary.unpaidPayments || 0}</b></div>
                  <div className="rounded-xl bg-slate-50 p-3">طلبات الدراسة: <b className="text-[#0f2b46]">{studentSummary?.summary.studyRequests || 0}</b></div>
                  {!hasStudyIdentity && <div className="rounded-xl bg-slate-50 p-3">المخرجات المتاحة: <b className="text-[#0f2b46]">{serviceDeliverables.length}</b></div>}
                </div>
                <Button size="sm" onClick={() => selectDashboardTab('payments')} className="mt-3 w-full bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">فتح الدفعات</Button>
                {!hasStudyIdentity && <Button size="sm" variant="outline" onClick={() => selectDashboardTab('deliverables')} className="mt-2 w-full border-[#c9a227] font-black text-[#a8841a] hover:bg-[#f7edd0]">فتح المخرجات</Button>}
                <Button size="sm" variant="outline" onClick={() => navigate('apply')} className="mt-2 w-full border-[#0f2b46]/20 font-black text-[#0f2b46] hover:bg-slate-50">تقديم خدمة أو برنامج جديد</Button>
              </CardContent>
            </Card>
          ) : (
          <>
          {/* Academic memory */}
          <Card className="border-[#0f2b46]/10 bg-white">
            <CardContent className="p-5">
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                    <Bot className="h-5 w-5 text-[#c9a227]" /> ملف المشرف الأكاديمي
                  </h2>
                  <p className="mt-1 text-[11px] font-bold text-slate-400">ذاكرة تعليمية مبنية من محادثاتك وامتحاناتك ومناقشتك</p>
                </div>
                <Badge className="bg-[#f7edd0] text-[10px] font-black text-[#a8841a] hover:bg-[#f7edd0]">
                  {academicMemory?.interactionsCount || 0} تفاعل
                </Badge>
              </div>

              <div className="rounded-2xl bg-[#f8fafc] p-3 text-xs font-bold leading-6 text-slate-600">
                {academicMemory?.profileDigest || academicMemory?.lastConversationSummary || 'لم تتكوّن ذاكرة كافية بعد. ابدأ محادثة مع المشرف أو اجتز أول امتحان ليبني النظام ملفك الأكاديمي.'}
              </div>

              {academicNextAction && (
                <div className="mt-3 rounded-2xl border border-[#c9a227]/35 bg-[#fffaf0] p-3">
                  <p className="text-[11px] font-black text-[#a8841a]">الخطوة التعليمية التالية</p>
                  <p className="mt-1 text-xs font-bold leading-6 text-[#0f2b46]">{academicNextAction}</p>
                </div>
              )}

              {(academicMemory?.conceptsToReview?.length || 0) > 0 && (
                <div className="mt-3">
                  <p className="mb-1.5 text-[11px] font-black text-[#0f2b46]">مفاهيم يراجعها معك المشرف</p>
                  <div className="flex flex-wrap gap-1.5">
                    {academicMemory!.conceptsToReview.slice(-6).map((item, i) => (
                      <span key={`${item}-${i}`} className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-black text-slate-600">{item}</span>
                    ))}
                  </div>
                </div>
              )}

              {((academicMemory?.strengths?.length || 0) > 0 || (academicMemory?.weaknesses?.length || 0) > 0) && (
                <div className="mt-3 grid gap-2">
                  {(academicMemory?.strengths?.length || 0) > 0 && (
                    <div className="rounded-xl bg-emerald-50 p-2 text-[11px] font-bold leading-5 text-emerald-700">
                      <p className="mb-1 font-black">نقاط قوة مرصودة</p>
                      {academicMemory!.strengths.slice(-3).map((item, i) => <p key={`${item}-${i}`}>• {item}</p>)}
                    </div>
                  )}
                  {(academicMemory?.weaknesses?.length || 0) > 0 && (
                    <div className="rounded-xl bg-amber-50 p-2 text-[11px] font-bold leading-5 text-amber-700">
                      <p className="mb-1 font-black">تحتاج متابعة</p>
                      {academicMemory!.weaknesses.slice(-3).map((item, i) => <p key={`${item}-${i}`}>• {item}</p>)}
                    </div>
                  )}
                </div>
              )}

              <div className="mt-3 grid grid-cols-2 gap-2 text-[10px] font-black text-slate-500">
                <div className="rounded-xl bg-slate-50 p-2">آخر امتحان: {formatMemoryDate(academicMemory?.lastExamAt)}</div>
                <div className="rounded-xl bg-slate-50 p-2">آخر تحديث: {formatMemoryDate(memoryUpdatedAt)}</div>
              </div>
            </CardContent>
          </Card>

          {/* Micro credentials */}
          <Card className="border-[#0f2b46]/10 bg-white">
            <CardContent className="p-5">
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                    <Award className="h-5 w-5 text-[#c9a227]" /> شهادات المهارات الصغيرة
                  </h2>
                  <p className="mt-1 text-[11px] font-bold text-slate-400">وحدات مهارية تتجمع داخل برنامجك الأكاديمي</p>
                </div>
                <Badge className="bg-emerald-100 text-[10px] font-black text-emerald-700 hover:bg-emerald-100">
                  {earnedMicroCredentials.length} مكتسبة
                </Badge>
              </div>

              {earnedMicroCredentials.length > 0 ? (
                <div className="space-y-2">
                  {earnedMicroCredentials.slice(0, 3).map((mc) => (
                    <div key={mc.id} className="rounded-2xl border border-emerald-100 bg-emerald-50/60 p-3">
                      <p className="text-xs font-black leading-5 text-[#0f2b46]">{mc.titleAr}</p>
                      <p className="mt-1 text-[10px] font-bold leading-4 text-emerald-700">{mc.learningOutcome}</p>
                      <p className="mt-1 break-all font-mono text-[9px] font-bold text-slate-400" dir="ltr">{mc.badgeCode}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-2xl bg-[#f8fafc] p-3 text-xs font-bold leading-6 text-slate-600">
                  لم تُمنح لك شهادة مهارة صغيرة بعد. اجتز امتحاناً موثقاً وقدم واجباً/مشروعاً تطبيقياً لتبدأ الشارات بالظهور هنا.
                </div>
              )}

              {availableMicroCredentials.length > 0 && (
                <div className="mt-3 rounded-2xl border border-[#c9a227]/30 bg-[#fffaf0] p-3">
                  <p className="text-[11px] font-black text-[#a8841a]">متاحة عند الاستحقاق</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {availableMicroCredentials.slice(0, 4).map((mc) => (
                      <span key={mc.credentialId} className="rounded-full bg-white px-2 py-1 text-[10px] font-black text-[#0f2b46]">{microSkillLabel(mc.skillArea)}</span>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* AI chat latest */}
          {!active?.archiveMode && <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                <Bot className="h-5 w-5 text-[#c9a227]" /> آخر رسائل المشرف الذكي
              </h2>
              {lastChats.length === 0 ? (
                <div className="rounded-xl bg-[#f7edd0]/50 p-4 text-center">
                  <p className="text-xs leading-relaxed text-slate-600">
                    {aiSupervisorAllowed ? 'لم تبدأ محادثتك مع المشرف الذكي بعد. اسأله أي سؤال عن دوراتك — صوتاً أو كتابة!' : aiSupervisorBlockedReason}
                  </p>
                  <Button size="sm" className={aiSupervisorAllowed ? 'mt-3 bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]' : 'mt-3 border-slate-200 bg-slate-100 font-extrabold text-slate-500 hover:bg-slate-100'} onClick={openAiSupervisor}>
                    {aiSupervisorAllowed ? 'ابدأ المحادثة' : 'غير مفعل بعد'}
                  </Button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {lastChats.map((m) => (
                    <div
                      key={m.id}
                      className={`rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
                        m.role === 'user'
                          ? 'mr-8 bg-[#0f2b46] text-white'
                          : 'ml-8 bg-[#f7edd0] text-[#0f2b46]'
                      }`}
                    >
                      <span className="line-clamp-3">{m.content}</span>
                    </div>
                  ))}
                  <Button size="sm" variant="outline" className="w-full border-[#0f2b46]/20 text-[#0f2b46]" onClick={openAiSupervisor}>
                    {aiSupervisorAllowed ? 'متابعة المحادثة' : 'المشرف الذكي غير مفعل'}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>}

          {/* Certificate info */}
          <Card className="border-[#c9a227]/40 bg-[#f7edd0]/40">
            <CardContent className="p-5">
              <h2 className="mb-2 flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                <Award className="h-5 w-5 text-[#a8841a]" /> معلومات الشهادة
              </h2>
              <ul className="space-y-2 text-xs leading-relaxed text-slate-600">
                <li>• أكمل جميع الوحدات واجتز اختباراتها بنسبة 60% فأعلى</li>
                <li>• تُصدر الشهادة المعتمدة خلال 30 يوماً من استلام كشوف الدرجات والرسوم</li>
                <li>• شهادتك صادرة عن الأكاديمية الأمريكية للاستشارات والتدريب</li>
                <li>• يمكن ترشيحك للاعتماد كاستشاري في مجال عملك بعد التخرج</li>
              </ul>
            </CardContent>
          </Card>
          </>
          )}
        </div>
      </div>
    </div>
  )
}
