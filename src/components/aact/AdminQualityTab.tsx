'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { QuestionBankEvidenceDetails } from '@/components/aact/QuestionBankEvidenceDetails'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { useAdminActionDialog } from './AdminActionDialog'
import { LegacyThesisTitleScope } from './LegacyThesisTitleScope'
import {
  AlertTriangle,
  Award,
  BarChart3,
  BookMarked,
  Bot,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Loader2,
  RefreshCw,
  UserCheck,
} from 'lucide-react'

interface QualityProgram {
  id: string
  titleAr: string
  category: string
  enrollments: number
  admissions: number
  books: number
  knowledgeItems: number
  studyGuides: number
  assignments: number
  exams: number
  readyExams: number
  questions: number
  sourceCoverage: number
  metadataCoverage: number
  examPassRate: number
  qualityScore: number
  band: 'STRONG' | 'GOOD' | 'NEEDS_ATTENTION' | 'CRITICAL'
  warnings: string[]
}

interface WeakBook {
  id: string
  title: string
  program: string
  semester?: number | null
  knowledgeItems: number
  hasText: boolean
  reason: string
}

interface DuplicateQuestion {
  text: string
  count: number
  exams: string[]
  programs: string[]
}

interface AtRiskStudent {
  userId: string
  student: string
  email: string
  reason: string
  program: string
  score: number | null
  nextAction: string
}

interface StrongProgram {
  id: string
  titleAr: string
  category: string
  qualityScore: number
  band: QualityProgram['band']
  enrollments: number
  admissions: number
  readyExams: number
  books: number
  sourceCoverage: number
  metadataCoverage: number
}

interface DemandSpecialty {
  id: string
  titleAr: string
  category: string
  demandScore: number
  enrollments: number
  admissions: number
}

interface WeakSupervisorReply {
  id: string
  supervisor: string
  student: string
  email: string
  reason: string
  mode?: string | null
  kind?: string | null
  excerpt: string
  createdAt: string
}

interface ChatReviewItem {
  id: string
  messageId: string
  reason?: string | null
  note?: string | null
  status: 'NEW' | 'IN_REVIEW' | 'REVIEWED' | 'IGNORED'
  createdAt: string
  student: { id: string; name: string; email: string }
  program?: { id: string; titleAr: string; category: string } | null
  question?: string | null
  answer: string
}

interface CurriculumUnitReviewItem {
  id: string
  title: string
  summary?: string | null
  objectives: string[]
  content: { heading: string; body: string }[]
  order: number
}

interface QuestionBankReviewItem {
  id: string
  type: string
  text: string
  options?: string | null
  correctAnswer?: string | null
  modelAnswer?: string | null
  sourceEvidence?: string | null
  sourceBookTitle?: string | null
  difficulty?: string | null
  cognitiveSkill?: string | null
  status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'ARCHIVED'
  createdAt: string
}

interface QuestionBankStats {
  total: number
  pending: number
  approved: number
  rejected: number
  byDifficulty: Record<string, number>
  byType: Record<string, number>
}

interface ExamQuestionImportItem {
  id: string
  order: number
  type: string
  text: string
  options?: string | null
  correctAnswer?: string | null
  modelAnswer?: string | null
  difficulty?: string | null
  status?: string | null
}

interface ExamImportItem {
  id: string
  title: string
  status: string
  semester: number
  createdAt: string
  questions: ExamQuestionImportItem[]
}

interface StorageSafetyReport {
  generatedAt: string
  mode: string
  deletionEnabled: boolean
  storageConfig: {
    s3Configured: boolean
    bucket: string | null
    publicBaseUrlConfigured: boolean
    note: string
  }
  summary: {
    booksTotal: number
    linkedR2Objects: number
    linkedLocalObjects: number
    externalLinks: number
    legacyBase64Books: number
    linkedStorageBytes: number
    linkedR2Bytes: number
    legacyBase64Bytes: number
    uploadChunks: number
    uploadChunkBytes: number
    heavyDbFileRows: number
    heavyDbFileBytes: number
    heavyDbFileHighRisk: number
    heavyDbFileWarnings: number
    externallyStoredAssignments: number
    externallyStoredAssignmentBytes: number
    externallyStoredDefenseRecordings: number
    externallyStoredDefenseRecordingBytes: number
    suspiciousBooks: number
    orphanUploadChunks: number
    questionBankBookRefsMissing: number
    questionBankUnitRefsMissing: number
    examDraftsTotal: number
    orphanExamDrafts: number
    reviewExams: number
  }
  recommendations: string[]
  samples: {
    suspiciousBooks: { id: string; title: string; program?: string | null; fileName?: string | null; size?: number | null; storageProvider?: string | null; storageKey?: string | null; fileUrl?: string | null; hasLegacyData: boolean; hasLink: boolean }[]
    orphanDrafts: { id: string; examId: string; examType: string; updatedAt: string }[]
    reviewExams: { id: string; title: string; questions: number; createdAt: string }[]
    externallyStoredAssignments: { id: string; fileName?: string | null; size?: number | null; storageProvider?: string | null; storageKey?: string | null; fileUrl?: string | null; submittedAt: string }[]
    externallyStoredDefenseRecordings: { id: string; recordingMime?: string | null; recordingSize?: number | null; storageProvider?: string | null; storageKey?: string | null; recordingUrl?: string | null; updatedAt: string }[]
    heavyDbFiles: { key: string; label: string; table: string; column: string; rows: number; chars: number; approxBytes: number; status: 'SAFE' | 'WATCH' | 'WARNING' | 'HIGH_RISK'; note: string }[]
  }
}

type ExamGenerationValues = {
  count: string
  easy: string
  medium: string
  advanced: string
  mcq: string
  tf: string
  short: string
  essay: string
  unitId: string
}

type ExamGenerationDialogState = {
  program: ProgramReadinessItem
  semester: number
  values: ExamGenerationValues
  units: { id: string; title: string }[]
  loadingUnits: boolean
  submitting: boolean
}

interface ProgramReadinessItem {
  id: string
  titleAr: string
  category: string
  demandCount: number
  enrollments: number
  admissions: number
  registrationStatus: 'OPEN' | 'CLOSED'
  academicReadinessStatus: 'NEEDS_PREPARATION' | 'IN_PREPARATION' | 'READY_FOR_REVIEW' | 'APPROVED'
  academicApproved: boolean
  curriculumDueAt?: string | null
  semestersCount: number
  aiTrack?: {
    applicantsCount: number
    enrolledCount: number
    financiallyReadyCount: number
    hasDemand: boolean
  }
  humanTrack?: {
    applicantsCount: number
    enrolledCount: number
    financiallyReadyCount: number
    launchEligibleCount: number
    availableSeats: number | null
    planStatus: string
    teachingMode: string | null
    deferredEnrollmentEnabled: boolean
    hasSupervisor: boolean
    supervisorName: string | null
    planReady: boolean
    upcomingCohortsCount: number
    hasDemand: boolean
  }
  counts: {
    books: number
    readableBooks?: number
    analyzedBooks?: number
    booksWithKnowledge?: number
    extractedTextChars?: number
    units: number
    unitsWithObjectives: number
    knowledgeItems: number
    storedKnowledgeItems?: number
    exams: number
    readyExams: number
    assignments: number
    assessments: number
  }
  targets: { books: number; units: number; knowledgeItems: number; assessments: number }
  sourceReadiness?: {
    ready: boolean
    readableBooks: number
    analyzedBooks: number
    booksWithKnowledge: number
    knowledgeItems: number
    extractedTextChars: number
    aiProvider?: string | null
    aiModel?: string | null
    aiStage?: string | null
    aiGeneratedAt?: string | null
    aiTrace?: { stage: string; ok: boolean; provider?: string; model?: string; at: string; ms: number; bookTitle?: string; error?: string }[]
    generationMode?: string | null
    generationSourceBooks?: { bookTitle?: string; semester?: number; hasTextContent?: boolean; knowledgeCount?: number; coverageNote?: string }[]
    configuredProvider?: string | null
    configuredModel?: string | null
    routerPolicy: string
    message: string
    books: {
      id: string
      title: string
      semester?: number | null
      readStatus?: string | null
      readStatusLabel: string
      readNote?: string | null
      textChars: number
      hasReadableText: boolean
      knowledgeItems: number
      analyzed: boolean
      readingDepth?: string | null
      levelPolicy?: string | null
      assessmentOrientation?: string | null
    }[]
  }
  checks: Record<string, boolean>
  missing: string[]
  readyWithoutManualApproval: boolean
  isCurriculumReady: boolean
}

interface AcademicQualityData {
  generatedAt: string
  overview: {
    activePrograms: number
    strongPrograms: number
    programsNeedingAttention: number
    booksNeedingKnowledge: number
    readyExams: number
    totalQuestions: number
    questionSourceCoverage: number
    assessmentMetadataCoverage: number
    duplicateQuestionGroups: number
    atRiskStudents: number
    pendingAppeals: number
    successRate: number
    appealRate: number
    averageResponseSeconds: number | null
    responsePairs: number
    weakSupervisorReplies: number
    weakSupervisorReplyRate: number
    supervisorMemoryCoverage: number
    microCredentials: number
    microCredentialAwards: number
    avgAttemptScore: number | null
    avgAdmissionFit: number | null
    avgThesisScore: number | null
  }
  programs: QualityProgram[]
  strongPrograms: StrongProgram[]
  topDemandSpecialties: DemandSpecialty[]
  weakBooks: WeakBook[]
  duplicateQuestions: DuplicateQuestion[]
  atRiskStudents: AtRiskStudent[]
  weakSupervisorReplies: WeakSupervisorReply[]
  supervisor: {
    totalUserMessages: number
    totalAssistantMessages: number
    voiceMessages: number
    memoryCoverage: number
    avgMemoryInteractions: number
    studentsWithMemory: number
    averageResponseSeconds: number | null
    responsePairs: number
    weakReplyRate: number
  }
  recommendations: string[]
}

const BAND_META: Record<QualityProgram['band'], { label: string; cls: string }> = {
  STRONG: { label: 'قوي', cls: 'bg-emerald-100 text-emerald-700' },
  GOOD: { label: 'جيد', cls: 'bg-blue-100 text-blue-700' },
  NEEDS_ATTENTION: { label: 'يحتاج تحسين', cls: 'bg-amber-100 text-amber-700' },
  CRITICAL: { label: 'حرج', cls: 'bg-red-100 text-red-700' },
}

const FEEDBACK_REASON_LABEL: Record<string, string> = {
  TOO_GENERAL: 'الرد عام جدًا',
  NOT_RELATED: 'غير مرتبط بالمنهج أو السؤال',
  UNCLEAR: 'غير واضح',
  WRONG: 'يحتوي خطأ',
  DID_NOT_ANSWER: 'لم يجب عن السؤال',
  WEAK_SOURCE: 'مصدره غير كافٍ',
  OTHER: 'سبب آخر',
}

const REVIEW_STATUS_LABEL: Record<ChatReviewItem['status'], string> = {
  NEW: 'جديد',
  IN_REVIEW: 'قيد المراجعة',
  REVIEWED: 'تمت المراجعة',
  IGNORED: 'تم التجاهل',
}

const CURRICULUM_STATUS_LABEL: Record<ProgramReadinessItem['academicReadinessStatus'], string> = {
  NEEDS_PREPARATION: 'معتمد وبحاجة لتجهيز',
  IN_PREPARATION: 'قيد تجهيز المنهج',
  READY_FOR_REVIEW: 'جاهز للمراجعة',
  APPROVED: 'منهج جاهز ومعتمد',
}

const READINESS_CHECK_LABEL: Record<string, string> = {
  description: 'الوصف الأكاديمي',
  admissionRules: 'قواعد القبول',
  semesters: 'عدد الفصول',
  booksPerSemester: 'كتاب لكل فصل',
  sourcesReady: 'قراءة وتحليل الكتب',
  units: 'الوحدات المنظمة',
  unitObjectives: 'أهداف كل وحدة',
  knowledge: 'بنك المعرفة',
  assessments: 'اختبار أو واجب',
  manualApproval: 'اعتماد الإدارة',
}

function metricValue(value: number | null | undefined, suffix = '') {
  return value == null ? '—' : `${value}${suffix}`
}

function formatSeconds(value: number | null | undefined) {
  if (value == null) return '—'
  if (value < 60) return `${value}ث`
  const minutes = Math.floor(value / 60)
  const seconds = value % 60
  return seconds ? `${minutes}د ${seconds}ث` : `${minutes}د`
}

function asArray<T = any>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : []
}

function asObjectArray<T extends Record<string, any> = Record<string, any>>(value: unknown): T[] {
  return asArray(value).filter((item): item is T => !!item && typeof item === 'object' && !Array.isArray(item))
}

function safeDateLabel(value?: string | null) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  try {
    return date.toLocaleString('ar')
  } catch {
    return date.toISOString()
  }
}

export function AdminQualityTab() {
  const [data, setData] = useState<AcademicQualityData | null>(null)
  const [reviewItems, setReviewItems] = useState<ChatReviewItem[]>([])
  const [readinessItems, setReadinessItems] = useState<ProgramReadinessItem[]>([])
  const [aiReadinessItems, setAiReadinessItems] = useState<ProgramReadinessItem[]>([])
  const [humanReadinessItems, setHumanReadinessItems] = useState<ProgramReadinessItem[]>([])
  const [readinessTrackTab, setReadinessTrackTab] = useState<'ai' | 'human'>('ai')
  const [storageReport, setStorageReport] = useState<StorageSafetyReport | null>(null)
  const [storageReportLoading, setStorageReportLoading] = useState(false)
  const [catalogBusy, setCatalogBusy] = useState<string | null>(null)
  const [catalogImportOpen, setCatalogImportOpen] = useState(false)
  const [catalogImportText, setCatalogImportText] = useState('')
  const [thesisTopicDialogOpen, setThesisTopicDialogOpen] = useState(false)
  const [thesisTopicMode, setThesisTopicMode] = useState<'manual' | 'generate'>('manual')
  const [thesisProgramId, setThesisProgramId] = useState('')
  const [thesisTopicTitle, setThesisTopicTitle] = useState('')
  const [thesisTopicDescription, setThesisTopicDescription] = useState('')
  const [thesisGenerateCount, setThesisGenerateCount] = useState(6)
  const [thesisTopicBusy, setThesisTopicBusy] = useState(false)
  const [thesisTopicList, setThesisTopicList] = useState<any[]>([])
  const [thesisTopicRequests, setThesisTopicRequests] = useState<any[]>([])
  const [thesisTopicLoading, setThesisTopicLoading] = useState(false)
  const [studentsOpen, setStudentsOpen] = useState(false)
  const [students, setStudents] = useState<any[]>([])
  const [selectedStudent, setSelectedStudent] = useState<any | null>(null)
  const [studentSearch, setStudentSearch] = useState('')
  const [studentStatus, setStudentStatus] = useState('ALL')
  const [studentProgramFilter, setStudentProgramFilter] = useState('ALL')
  const [studentPaymentFilter, setStudentPaymentFilter] = useState('ALL')
  const [studentThesisFilter, setStudentThesisFilter] = useState('ALL')
  const [studentsLoading, setStudentsLoading] = useState(false)
  const [studentBusyId, setStudentBusyId] = useState<string | null>(null)
  const [studentPreviewOpen, setStudentPreviewOpen] = useState(false)
  const [studentPreviewPrograms, setStudentPreviewPrograms] = useState<any[]>([])
  const [studentPreviewProgramId, setStudentPreviewProgramId] = useState('')
  const [studentPreview, setStudentPreview] = useState<any | null>(null)
  const [studentPreviewLoading, setStudentPreviewLoading] = useState(false)
  const [mailStatusOpen, setMailStatusOpen] = useState(false)
  const [mailStatus, setMailStatus] = useState<any | null>(null)
  const [mailStatusLoading, setMailStatusLoading] = useState(false)
  const [launchHealthOpen, setLaunchHealthOpen] = useState(false)
  const [launchHealth, setLaunchHealth] = useState<any | null>(null)
  const [launchHealthLoading, setLaunchHealthLoading] = useState(false)
  const [dailyTasksOpen, setDailyTasksOpen] = useState(false)
  const [dailyTasks, setDailyTasks] = useState<any | null>(null)
  const [dailyTasksLoading, setDailyTasksLoading] = useState(false)
  const [mailTestEmail, setMailTestEmail] = useState('')
  const [mailTestSending, setMailTestSending] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeWorkspace, setActiveWorkspace] = useState<'curricula' | 'supervision' | 'programs' | 'content' | 'students' | 'operations' | 'thesis' | null>('curricula')
  const toggleWorkspace = (workspace: 'curricula' | 'supervision' | 'programs' | 'content' | 'students' | 'operations' | 'thesis') => {
    const y = typeof window !== 'undefined' ? window.scrollY : 0
    setActiveWorkspace((current) => (current === workspace ? null : workspace))
    if (typeof window !== 'undefined') window.setTimeout(() => window.scrollTo({ top: y, behavior: 'auto' }), 0)
  }
  const [showAllIndicators, setShowAllIndicators] = useState(false)
  const [recommendationsOpen, setRecommendationsOpen] = useState(true)
  const [secondaryLoaded, setSecondaryLoaded] = useState(false)
  const [secondaryFailed, setSecondaryFailed] = useState<{ reviews?: boolean; readiness?: boolean }>({})
  const [reviewBusyId, setReviewBusyId] = useState<string | null>(null)
  const [readinessBusyId, setReadinessBusyId] = useState<string | null>(null)
  const [unitBusyId, setUnitBusyId] = useState<string | null>(null)
  const [unitReviewOpen, setUnitReviewOpen] = useState(false)
  const [unitReviewProgram, setUnitReviewProgram] = useState<ProgramReadinessItem | null>(null)
  const [unitReviewItems, setUnitReviewItems] = useState<CurriculumUnitReviewItem[]>([])
  const [unitDeleteTarget, setUnitDeleteTarget] = useState<CurriculumUnitReviewItem | null>(null)
  const [unitSuggestionConflict, setUnitSuggestionConflict] = useState<{ program: ProgramReadinessItem; existingUnits: number } | null>(null)
  const [unitSuggestionModeBusy, setUnitSuggestionModeBusy] = useState<'append' | null>(null)
  const [unitRegenerateDrafts, setUnitRegenerateDrafts] = useState<Record<string, boolean>>({})
  const [unitGenerationResult, setUnitGenerationResult] = useState<any | null>(null)
  const { alertAction, confirmAction, promptAction, dialog: actionDialog } = useAdminActionDialog()
  const [questionBankOpen, setQuestionBankOpen] = useState(false)
  const [questionBankProgram, setQuestionBankProgram] = useState<ProgramReadinessItem | null>(null)
  const [questionBankItems, setQuestionBankItems] = useState<QuestionBankReviewItem[]>([])
  const [questionBankStats, setQuestionBankStats] = useState<QuestionBankStats | null>(null)
  const [questionBankBusyId, setQuestionBankBusyId] = useState<string | null>(null)
  const [manualQuestionOpen, setManualQuestionOpen] = useState(false)
  const [importQuestionsOpen, setImportQuestionsOpen] = useState(false)
  const [manualQuestion, setManualQuestion] = useState({
    type: 'MCQ', text: '', options: 'خيار أول\nخيار ثان\nخيار ثالث\nخيار رابع', correctAnswer: '0', modelAnswer: '', difficulty: 'MEDIUM', sourceEvidence: '', approveNow: false,
  })
  const [importText, setImportText] = useState('')
  const [importApproveNow, setImportApproveNow] = useState(false)
  const [examImportOpen, setExamImportOpen] = useState(false)
  const [examImportItems, setExamImportItems] = useState<ExamImportItem[]>([])
  const [selectedExamId, setSelectedExamId] = useState('')
  const [selectedExamQuestionIds, setSelectedExamQuestionIds] = useState<string[]>([])
  const [examImportApproveNow, setExamImportApproveNow] = useState(false)
  const [examGenerationDialog, setExamGenerationDialog] = useState<ExamGenerationDialogState | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    setSecondaryLoaded(false)
    setSecondaryFailed({})
    try {
      const res = await api<AcademicQualityData>('/api/admin/academic-quality')
      setData(res)
      setReviewItems([])
      setReadinessItems([])
      setAiReadinessItems([])
      setHumanReadinessItems([])
      setStorageReport(null)

      Promise.all([
        api<{ items: ChatReviewItem[] }>('/api/chat-feedback').catch(() => { setSecondaryFailed((p) => ({ ...p, reviews: true })); return { items: [] } }),
        api<{ items: ProgramReadinessItem[]; aiReadinessItems?: ProgramReadinessItem[]; humanReadinessItems?: ProgramReadinessItem[] }>('/api/admin/program-readiness').catch(() => { setSecondaryFailed((p) => ({ ...p, readiness: true })); return { items: [], aiReadinessItems: [], humanReadinessItems: [] } }),
        api<StorageSafetyReport>('/api/admin/storage-safety').catch(() => null),
      ])
        .then(([reviews, readiness, storage]) => {
          setReviewItems(reviews.items || [])
          const fallbackItems = readiness.items || []
          setReadinessItems(fallbackItems)
          setAiReadinessItems(Array.isArray(readiness.aiReadinessItems) ? readiness.aiReadinessItems : fallbackItems)
          setHumanReadinessItems(Array.isArray(readiness.humanReadinessItems) ? readiness.humanReadinessItems : [])
          setStorageReport(storage)
          setSecondaryLoaded(true)
        })
        .catch(() => null)
    } catch (e: any) {
      setError(e?.message || 'تعذر تحميل مركز الجودة الأكاديمي')
    } finally {
      setLoading(false)
    }
  }, [])

  const refreshStorageReport = async () => {
    setStorageReportLoading(true)
    try {
      const report = await api<StorageSafetyReport>('/api/admin/storage-safety')
      setStorageReport(report)
    } finally {
      setStorageReportLoading(false)
    }
  }

  const exportProgramCatalog = async () => {
    setCatalogBusy('export')
    try {
      const catalog = await api<any>('/api/admin/program-catalog')
      const blob = new Blob([JSON.stringify(catalog, null, 2)], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `aact-program-catalog-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (e: any) {
      await alertAction({ title: 'تعذر تصدير كتالوج البرامج', description: e?.message || 'حاول مرة أخرى أو راجع صلاحيات الإدارة.', tone: 'danger' })
    } finally {
      setCatalogBusy(null)
    }
  }

  const importProgramCatalog = async () => {
    if (!catalogImportText.trim()) return
    if (!(await confirmAction({ title: 'استيراد كتالوج البرامج', description: 'سيتم استيراد كتالوج البرامج إلى قاعدة البيانات الحالية. الطلاب والمدفوعات والمحاولات ليست ضمن هذا الملف.', confirmLabel: 'استيراد الكتالوج', tone: 'warning' }))) return
    setCatalogBusy('import')
    try {
      const catalog = JSON.parse(catalogImportText)
      const res = await api<{ stats: Record<string, number> }>('/api/admin/program-catalog', {
        method: 'POST',
        body: JSON.stringify({ catalog, confirmRestore: 'YES' }),
      })
      await alertAction({ title: 'تم الاستيراد بنجاح', description: `البرامج: ${res.stats.programs || 0}، الوحدات: ${res.stats.units || 0}، الكتب: ${res.stats.books || 0}`, confirmLabel: 'حسناً', tone: 'success' })
      setCatalogImportOpen(false)
      setCatalogImportText('')
      await load()
    } catch (e: any) {
      await alertAction({ title: 'تعذر استيراد كتالوج البرامج', description: e?.message || 'راجع ملف JSON وحاول مرة أخرى.', tone: 'danger' })
    } finally {
      setCatalogBusy(null)
    }
  }

  const updateReviewStatus = async (id: string, status: ChatReviewItem['status']) => {
    setReviewBusyId(id)
    try {
      await api('/api/chat-feedback', { method: 'PATCH', body: JSON.stringify({ id, status }) })
      setReviewItems((prev) => prev.map((item) => item.id === id ? { ...item, status } : item))
    } finally {
      setReviewBusyId(null)
    }
  }

  const updateProgramReadiness = async (programId: string, body: Record<string, any>) => {
    setReadinessBusyId(programId)
    try {
      const res = await api<{ item: ProgramReadinessItem }>('/api/admin/program-readiness', {
        method: 'PATCH',
        body: JSON.stringify({ programId, ...body }),
      })
      setReadinessItems((prev) => prev.map((item) => item.id === programId ? res.item : item))
      setAiReadinessItems((prev) => prev.map((item) => item.id === programId ? res.item : item))
      setHumanReadinessItems((prev) => prev.map((item) => item.id === programId ? res.item : item))
    } finally {
      setReadinessBusyId(null)
    }
  }

  const runSuggestedUnits = async (program: ProgramReadinessItem, options: { legacyConfirmed?: boolean } = {}) => {
    const regenerateDrafts = Boolean(unitRegenerateDrafts[program.id])
    const result = await api<{ count: number; mode: string; source?: string; warnings?: string[]; actualAi?: any; generationAudit?: any }>('/api/admin/program-units/suggest', {
      method: 'POST',
      body: JSON.stringify({ programId: program.id, regenerateDrafts, legacyConfirmed: Boolean(options.legacyConfirmed), append: Boolean(options.legacyConfirmed) }),
    })
    const readiness = await api<{ items: ProgramReadinessItem[]; aiReadinessItems?: ProgramReadinessItem[]; humanReadinessItems?: ProgramReadinessItem[] }>('/api/admin/program-readiness')
    const refreshedItems = readiness.items || []
    const refreshedProgram = refreshedItems.find((item) => item.id === program.id) || program
    setReadinessItems(refreshedItems)
    setAiReadinessItems(Array.isArray(readiness.aiReadinessItems) ? readiness.aiReadinessItems : refreshedItems)
    setHumanReadinessItems(Array.isArray(readiness.humanReadinessItems) ? readiness.humanReadinessItems : [])
    setUnitGenerationResult({ ...result, programId: program.id })
    setUnitSuggestionConflict(null)
    if (result.warnings?.length) await alertAction({ title: 'ملاحظات توليد الوحدات', description: result.warnings.join('\n'), tone: 'warning' })
    await openUnitReview(refreshedProgram)
  }

  const suggestUnits = async (program: ProgramReadinessItem) => {
    setReadinessBusyId(program.id)
    try {
      try {
        await runSuggestedUnits(program)
      } catch (e: any) {
        if (String(e?.data?.code || '').includes('LEGACY_UNIT_GENERATION_CONFIRMATION_REQUIRED')) {
          const skippedBooks = Array.isArray(e?.data?.skippedBooks) ? e.data.skippedBooks.map((book: any) => book?.reason).filter(Boolean).join('\n') : ''
          const ok = await confirmAction({ title: 'تأكيد التوليد القديم للوحدات', description: `${skippedBooks || e.message}\n\nلا يوجد فهرس معتمد لأي كتاب في هذا البرنامج. سيُستخدم التوليد القديم من نص الكتاب وبنك المعرفة.`, confirmLabel: 'استخدم التوليد القديم', tone: 'warning' })
          if (ok) await runSuggestedUnits(program, { legacyConfirmed: true })
        } else if (String(e?.message || '').includes('توجد وحدات')) {
          setUnitSuggestionConflict({ program, existingUnits: Number(e?.data?.existingUnits || program.counts?.units || 0) })
        } else {
          throw e
        }
      }
    } finally {
      setReadinessBusyId(null)
    }
  }

  const chooseUnitSuggestionMode = async () => {
    if (!unitSuggestionConflict) return
    const program = unitSuggestionConflict.program
    setUnitSuggestionModeBusy('append')
    setReadinessBusyId(program.id)
    try {
      await runSuggestedUnits(program, { legacyConfirmed: true })
    } finally {
      setReadinessBusyId(null)
      setUnitSuggestionModeBusy(null)
    }
  }

  const openUnitReview = async (program: ProgramReadinessItem) => {
    setUnitReviewProgram(program)
    setUnitReviewOpen(true)
    setUnitBusyId('loading')
    try {
      const res = await api<{ units: CurriculumUnitReviewItem[] }>(`/api/admin/program-units?programId=${program.id}`)
      setUnitReviewItems(res.units || [])
    } finally {
      setUnitBusyId(null)
    }
  }

  const patchUnit = async (unit: CurriculumUnitReviewItem, data: Partial<CurriculumUnitReviewItem>) => {
    if (!unitReviewProgram) return
    setUnitBusyId(unit.id)
    try {
      const res = await api<{ units: CurriculumUnitReviewItem[] }>('/api/admin/program-units', {
        method: 'PATCH',
        body: JSON.stringify({ programId: unitReviewProgram.id, unitId: unit.id, ...data }),
      })
      setUnitReviewItems(res.units || [])
    } finally {
      setUnitBusyId(null)
    }
  }

  const addUnit = async () => {
    if (!unitReviewProgram) return
    setUnitBusyId('new')
    try {
      const res = await api<{ units: CurriculumUnitReviewItem[] }>('/api/admin/program-units', {
        method: 'POST',
        body: JSON.stringify({
          programId: unitReviewProgram.id,
          title: 'وحدة جديدة قابلة للمراجعة',
          summary: 'أضف ملخص الوحدة هنا.',
          objectives: ['هدف تعلم قابل للقياس'],
          content: [{ heading: 'محتوى الوحدة', body: 'أضف محاور ومحتوى الوحدة هنا.' }],
        }),
      })
      setUnitReviewItems(res.units || [])
    } finally {
      setUnitBusyId(null)
    }
  }

  const deleteUnit = (unitId: string) => {
    if (!unitReviewProgram) return
    const target = unitReviewItems.find((u) => u.id === unitId) || null
    if (!target) return
    setUnitDeleteTarget(target)
  }

  const confirmDeleteUnit = async () => {
    if (!unitReviewProgram || !unitDeleteTarget) return
    const target = unitDeleteTarget
    setUnitBusyId(target.id)
    try {
      const res = await api<{ units: CurriculumUnitReviewItem[] }>(`/api/admin/program-units?programId=${unitReviewProgram.id}&unitId=${target.id}`, { method: 'DELETE' })
      setUnitReviewItems(res.units || [])
      setUnitDeleteTarget(null)
    } finally {
      setUnitBusyId(null)
    }
  }

  const openQuestionBank = async (program: ProgramReadinessItem) => {
    setQuestionBankProgram(program)
    setQuestionBankOpen(true)
    setQuestionBankBusyId('loading')
    try {
      const res = await api<{ items: QuestionBankReviewItem[]; stats: QuestionBankStats }>(`/api/admin/question-bank?programId=${program.id}`)
      setQuestionBankItems(res.items || [])
      setQuestionBankStats(res.stats || null)
    } finally {
      setQuestionBankBusyId(null)
    }
  }

  const generateQuestionBank = async (program: ProgramReadinessItem) => {
    setQuestionBankProgram(program)
    setQuestionBankOpen(true)
    setQuestionBankBusyId('generate')
    try {
      const res = await api<{ items: QuestionBankReviewItem[]; stats: QuestionBankStats }>('/api/admin/question-bank', {
        method: 'POST',
        body: JSON.stringify({ programId: program.id, count: 12 }),
      })
      setQuestionBankItems(res.items || [])
      setQuestionBankStats(res.stats || null)
    } finally {
      setQuestionBankBusyId(null)
    }
  }

  const addManualQuestion = async () => {
    if (!questionBankProgram) return
    setQuestionBankBusyId('manual')
    try {
      const res = await api<{ items: QuestionBankReviewItem[]; stats: QuestionBankStats }>('/api/admin/question-bank', {
        method: 'POST',
        body: JSON.stringify({
          programId: questionBankProgram.id,
          source: 'MANUAL',
          approveNow: manualQuestion.approveNow,
          question: {
            type: manualQuestion.type,
            text: manualQuestion.text,
            options: manualQuestion.options.split('\n').map((x) => x.trim()).filter(Boolean),
            correctAnswer: manualQuestion.correctAnswer,
            modelAnswer: manualQuestion.modelAnswer,
            difficulty: manualQuestion.difficulty,
            sourceEvidence: manualQuestion.sourceEvidence,
          },
        }),
      })
      setQuestionBankItems(res.items || [])
      setQuestionBankStats(res.stats || null)
      setManualQuestionOpen(false)
      setManualQuestion((prev) => ({ ...prev, text: '', modelAnswer: '', sourceEvidence: '' }))
    } finally {
      setQuestionBankBusyId(null)
    }
  }

  const importQuestions = async () => {
    if (!questionBankProgram) return
    setQuestionBankBusyId('import')
    try {
      const res = await api<{ items: QuestionBankReviewItem[]; stats: QuestionBankStats }>('/api/admin/question-bank', {
        method: 'POST',
        body: JSON.stringify({
          programId: questionBankProgram.id,
          source: 'IMPORT',
          text: importText,
          approveNow: importApproveNow,
        }),
      })
      setQuestionBankItems(res.items || [])
      setQuestionBankStats(res.stats || null)
      setImportQuestionsOpen(false)
      setImportText('')
    } finally {
      setQuestionBankBusyId(null)
    }
  }

  const openExamImport = async () => {
    if (!questionBankProgram) return
    setExamImportOpen(true)
    setQuestionBankBusyId('exam-load')
    try {
      const res = await api<{ exams: ExamImportItem[] }>(`/api/admin/question-bank/from-exam?programId=${questionBankProgram.id}`)
      setExamImportItems(res.exams || [])
      const first = (res.exams || []).find((exam) => exam.questions?.length)
      setSelectedExamId(first?.id || '')
      setSelectedExamQuestionIds(first?.questions?.map((q) => q.id) || [])
    } finally {
      setQuestionBankBusyId(null)
    }
  }

  const selectedExam = examImportItems.find((exam) => exam.id === selectedExamId) || null

  const copyExamQuestionsToBank = async () => {
    if (!questionBankProgram || !selectedExamId || selectedExamQuestionIds.length === 0) return
    setQuestionBankBusyId('exam-copy')
    try {
      const res = await api<{ items: QuestionBankReviewItem[]; stats: QuestionBankStats }>('/api/admin/question-bank/from-exam', {
        method: 'POST',
        body: JSON.stringify({
          programId: questionBankProgram.id,
          examId: selectedExamId,
          questionIds: selectedExamQuestionIds,
          approveNow: examImportApproveNow,
        }),
      })
      setQuestionBankItems(res.items || [])
      setQuestionBankStats(res.stats || null)
      setExamImportOpen(false)
    } finally {
      setQuestionBankBusyId(null)
    }
  }

  const generateExamFromQuestionBank = async (program: ProgramReadinessItem, semester: number) => {
    const initialValues: ExamGenerationValues = {
      count: '30',
      easy: '25',
      medium: '50',
      advanced: '25',
      mcq: '50',
      tf: '20',
      short: '20',
      essay: '10',
      unitId: '',
    }
    setExamGenerationDialog({ program, semester, values: initialValues, units: [], loadingUnits: true, submitting: false })
    try {
      const res = await api<{ units: { id: string; title: string }[] }>(`/api/admin/program-units?programId=${program.id}`)
      setExamGenerationDialog((current) => current && current.program.id === program.id && current.semester === semester
        ? { ...current, units: res.units || [], loadingUnits: false }
        : current)
    } catch (error) {
      console.warn('Failed to load program units for exam generation picker.', error)
      setExamGenerationDialog((current) => current && current.program.id === program.id && current.semester === semester
        ? { ...current, units: [], loadingUnits: false }
        : current)
    }
  }

  const updateExamGenerationValue = (key: keyof ExamGenerationValues, value: string) => {
    setExamGenerationDialog((current) => current ? { ...current, values: { ...current.values, [key]: value } } : current)
  }

  const submitExamGenerationForm = async () => {
    if (!examGenerationDialog) return
    const { program, semester, values } = examGenerationDialog
    const count = Math.max(5, Math.min(80, Number(values.count || 30)))
    const easy = Number(values.easy || 25)
    const medium = Number(values.medium || 50)
    const advanced = Number(values.advanced || 25)
    const mcq = Number(values.mcq || 50)
    const tf = Number(values.tf || 20)
    const short = Number(values.short || 20)
    const essay = Number(values.essay || 10)
    const payloadBase = { programId: program.id, semester, count, unitId: values.unitId || null, difficultyPlan: { EASY: easy, MEDIUM: medium, ADVANCED: advanced }, typePlan: { MCQ: mcq, TF: tf, SHORT: short, ESSAY: essay } }
    const doGenerate = async (replaceExistingReview = false) => api('/api/admin/program-exams/from-question-bank', {
      method: 'POST',
      body: JSON.stringify({ ...payloadBase, replaceExistingReview }),
    })

    setExamGenerationDialog((current) => current ? { ...current, submitting: true } : current)
    setReadinessBusyId(program.id)
    try {
      try {
        await doGenerate(false)
      } catch (e: any) {
        if (String(e?.message || '').includes('بانتظار المراجعة') && await confirmAction({ title: 'استبدال امتحان قيد المراجعة', description: 'يوجد امتحان بانتظار المراجعة لهذا الفصل. هل تريد استبداله بامتحان جديد من بنك الأسئلة؟', confirmLabel: 'استبدال الامتحان', tone: 'danger' })) {
          await doGenerate(true)
        } else {
          throw e
        }
      }
      setExamGenerationDialog(null)
      window.dispatchEvent(new CustomEvent('aact-admin-tab', { detail: { tab: 'books', programId: program.id, section: 'exams' } }))
    } finally {
      setReadinessBusyId(null)
      setExamGenerationDialog((current) => current ? { ...current, submitting: false } : current)
    }
  }

  const updateQuestionBankStatus = async (question: QuestionBankReviewItem, status: QuestionBankReviewItem['status']) => {
    if (!questionBankProgram) return
    setQuestionBankBusyId(question.id)
    try {
      const res = await api<{ item: QuestionBankReviewItem }>('/api/admin/question-bank', {
        method: 'PATCH',
        body: JSON.stringify({ id: question.id, status }),
      })
      setQuestionBankItems((prev) => prev.map((q) => q.id === question.id ? res.item : q))
      const fresh = await api<{ stats: QuestionBankStats }>(`/api/admin/question-bank?programId=${questionBankProgram.id}`)
      setQuestionBankStats(fresh.stats || null)
    } finally {
      setQuestionBankBusyId(null)
    }
  }

  useEffect(() => {
    void load()
  }, [load])

  if (loading) {
    return (
      <div className="mt-4 flex h-56 items-center justify-center rounded-2xl bg-slate-50">
        <Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" />
      </div>
    )
  }

  if (error || !data) {
    return (
      <Card className="mt-4 border-red-100 bg-red-50">
        <CardContent className="p-6 text-center">
          <AlertTriangle className="mx-auto mb-2 h-8 w-8 text-red-500" />
          <p className="text-sm font-bold text-red-700">{error || 'لا توجد بيانات جودة حالياً'}</p>
          <Button onClick={load} className="mt-4 bg-[#0f2b46] text-[#f5f0e1] hover:bg-[#183c5f]">
            إعادة التحميل
          </Button>
        </CardContent>
      </Card>
    )
  }

  const thesisProgramOptions = data.programs.map((p: any) => ({ id: p.id, titleAr: p.titleAr, category: p.category }))

  const loadStudents = async (
    q = studentSearch,
    status = studentStatus,
    programId = studentProgramFilter,
    paymentStatus = studentPaymentFilter,
    thesisStatus = studentThesisFilter
  ) => {
    setStudentsLoading(true)
    try {
      const params = new URLSearchParams()
      if (q.trim()) params.set('q', q.trim())
      if (status !== 'ALL') params.set('status', status)
      if (programId !== 'ALL') params.set('programId', programId)
      if (paymentStatus !== 'ALL') params.set('paymentStatus', paymentStatus)
      if (thesisStatus !== 'ALL') params.set('thesisStatus', thesisStatus)
      const res = await api<{ students: any[] }>(`/api/admin/students?${params.toString()}`)
      setStudents(res.students || [])
    } catch (e: any) {
      await alertAction({ title: 'تعذر تحميل الطلاب', description: e?.message || 'حاول تحديث القائمة مرة أخرى.', tone: 'danger' })
    } finally {
      setStudentsLoading(false)
    }
  }

  const loadStudentDetails = async (studentId: string) => {
    setStudentBusyId(studentId)
    try {
      const res = await api<{ student: any }>(`/api/admin/students?userId=${encodeURIComponent(studentId)}`)
      setSelectedStudent(res.student)
    } catch (e: any) {
      await alertAction({ title: 'تعذر تحميل تفاصيل الطالب', description: e?.message || 'لم يتم فتح ملف الطالب.', tone: 'danger' })
    } finally {
      setStudentBusyId(null)
    }
  }

  const updateStudentAction = async (studentId: string, action: string, payload: any = {}) => {
    setStudentBusyId(studentId)
    try {
      await api('/api/admin/students', { method: 'PATCH', body: JSON.stringify({ userId: studentId, action, ...payload }) })
      await loadStudents()
      if (selectedStudent?.id === studentId) await loadStudentDetails(studentId)
    } catch (e: any) {
      await alertAction({ title: 'تعذر تنفيذ الإجراء', description: e?.message || 'لم يتم تحديث سجل الطالب.', tone: 'danger' })
    } finally {
      setStudentBusyId(null)
    }
  }

  const exportStudentsList = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      filters: {
        q: studentSearch,
        status: studentStatus,
        programId: studentProgramFilter,
        paymentStatus: studentPaymentFilter,
        thesisStatus: studentThesisFilter,
      },
      total: students.length,
      students,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `students-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  const resetStudentFilters = () => {
    setStudentSearch('')
    setStudentStatus('ALL')
    setStudentProgramFilter('ALL')
    setStudentPaymentFilter('ALL')
    setStudentThesisFilter('ALL')
    void loadStudents('', 'ALL', 'ALL', 'ALL', 'ALL')
  }

  const exportSelectedStudent = () => {
    if (!selectedStudent) return
    const safeName = String(selectedStudent.name || selectedStudent.email || selectedStudent.id || 'student').replace(/[^a-zA-Z0-9\u0600-\u06FF_-]+/g, '-').slice(0, 80)
    const payload = {
      exportedAt: new Date().toISOString(),
      student: selectedStudent,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `student-${safeName}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  const openStudentsManager = () => {
    setStudentsOpen(true)
    void loadStudents()
  }

  const loadStudentPreview = async (programId = studentPreviewProgramId) => {
    setStudentPreviewLoading(true)
    try {
      const url = programId ? `/api/admin/student-preview?programId=${encodeURIComponent(programId)}` : '/api/admin/student-preview'
      const res = await api<{ programs: any[]; preview: any | null }>(url)
      setStudentPreviewPrograms(res.programs || [])
      setStudentPreview(res.preview || null)
      const selectedId = res.preview?.program?.id || programId || res.programs?.[0]?.id || ''
      setStudentPreviewProgramId(selectedId)
    } catch (e: any) {
      await alertAction({ title: 'تعذر تحميل معاينة الطالب', description: e?.message || 'لم يتم تجهيز المعاينة.', tone: 'danger' })
    } finally {
      setStudentPreviewLoading(false)
    }
  }

  const openStudentPreview = () => {
    setStudentPreviewOpen(true)
    void loadStudentPreview()
  }

  const loadMailStatus = async () => {
    setMailStatusLoading(true)
    try {
      const res = await api<any>('/api/admin/mail-status')
      setMailStatus(res)
    } catch (e: any) {
      await alertAction({ title: 'تعذر تحميل حالة البريد', description: e?.message || 'لم تصل حالة البريد.', tone: 'danger' })
    } finally {
      setMailStatusLoading(false)
    }
  }

  const openMailStatus = () => {
    setMailStatusOpen(true)
    void loadMailStatus()
  }

  const loadLaunchHealth = async () => {
    setLaunchHealthLoading(true)
    try {
      const res = await api<any>('/api/admin/launch-health')
      setLaunchHealth(res)
    } catch (e: any) {
      await alertAction({ title: 'تعذر تحميل مراقبة الإطلاق', description: e?.message || 'لم يتم تحميل الفحص التشغيلي.', tone: 'danger' })
    } finally {
      setLaunchHealthLoading(false)
    }
  }

  const openLaunchHealth = () => {
    setLaunchHealthOpen(true)
    void loadLaunchHealth()
  }

  const loadDailyTasks = async () => {
    setDailyTasksLoading(true)
    try {
      const res = await api<any>('/api/admin/daily-tasks')
      setDailyTasks(res)
    } catch (e: any) {
      await alertAction({ title: 'تعذر تحميل مهام الإدارة اليوم', description: e?.message || 'لم يتم تحميل قائمة المهام.', tone: 'danger' })
    } finally {
      setDailyTasksLoading(false)
    }
  }

  const openDailyTasks = () => {
    setDailyTasksOpen(true)
    void loadDailyTasks()
  }

  const exportLaunchHealthReport = () => {
    if (!launchHealth) return
    const payload = {
      exportedAt: new Date().toISOString(),
      report: launchHealth,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `launch-health-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  const sendMailTest = async () => {
    const to = mailTestEmail.trim()
    if (!to || !to.includes('@')) {
      await alertAction({ title: 'بريد غير صحيح', description: 'اكتب بريدًا صحيحًا لإرسال رسالة الاختبار.', tone: 'warning' })
      return
    }
    setMailTestSending(true)
    try {
      const res = await api<{ ok: boolean; to: string }>('/api/admin/mail-status', {
        method: 'POST',
        body: JSON.stringify({ to }),
      })
      await alertAction({ title: res.ok ? 'تم إرسال رسالة الاختبار' : 'تمت محاولة الإرسال', description: res.ok ? `تم إرسال رسالة اختبار إلى ${res.to}` : 'راجع حالة البريد والسجل للتأكد من النتيجة.', tone: res.ok ? 'success' : 'warning' })
      await loadMailStatus()
    } catch (e: any) {
      await alertAction({ title: 'تعذر إرسال رسالة الاختبار', description: e?.message || 'راجع إعدادات البريد وحاول مرة أخرى.', tone: 'danger' })
    } finally {
      setMailTestSending(false)
    }
  }

  const loadThesisTopics = async (programId = thesisProgramId) => {
    if (!programId) return
    setThesisTopicLoading(true)
    try {
      const res = await api<{ topics: any[]; requests: any[] }>(`/api/admin/thesis-topics?programId=${encodeURIComponent(programId)}`)
      setThesisTopicList(res.topics || [])
      setThesisTopicRequests(res.requests || [])
    } catch {
      setThesisTopicList([])
      setThesisTopicRequests([])
    } finally {
      setThesisTopicLoading(false)
    }
  }

  const updateThesisTopicStatus = async (id: string, status: string) => {
    setThesisTopicBusy(true)
    try {
      await api('/api/admin/thesis-topics', {
        method: 'PATCH',
        body: JSON.stringify({ id, status }),
      })
      await loadThesisTopics()
    } catch (e: any) {
      await alertAction({ title: 'تعذر تحديث حالة العنوان', description: e?.message || 'لم يتم تحديث عنوان البحث.', tone: 'danger' })
    } finally {
      setThesisTopicBusy(false)
    }
  }

  const updateThesisTopicRequestStatus = async (requestId: string, status: string, originalTitle?: string) => {
    let adminNote = ''
    let approvedTitle: string | undefined
    if (originalTitle !== undefined) {
      const revised = await promptAction({ title: 'اعتماد عنوان معدل', description: 'سيُحفظ العنوان الأصلي في سجل الطلبات، ويُعتمد العنوان الجديد للخطة.', fieldLabel: 'العنوان المعتمد', defaultValue: originalTitle, confirmLabel: 'متابعة', tone: 'info' })
      if (revised === null || !revised.trim()) return
      approvedTitle = revised.trim()
    }
    if (status === 'NEEDS_REVISION' || status === 'REJECTED' || approvedTitle !== undefined) {
      const noteInput = await promptAction({ title: 'ملاحظة للطالب', description: 'اكتب الملاحظة التي ستظهر للطالب مع قرار الطلب.', fieldLabel: 'الملاحظة', defaultValue: '', multiline: true, confirmLabel: 'اعتماد الملاحظة', tone: 'info' })
      if (noteInput === null) return
      if (!noteInput.trim()) {
        await alertAction({ title: 'سبب القرار مطلوب', description: 'أدخل سبب التعديل أو الرفض حتى يظهر للطالب.', tone: 'warning' })
        return
      }
      adminNote = noteInput
    }
    setThesisTopicBusy(true)
    try {
      await api('/api/admin/thesis-topics', {
        method: 'PATCH',
        body: JSON.stringify({ requestId, status, adminNote, approvedTitle }),
      })
      await loadThesisTopics()
    } catch (e: any) {
      await alertAction({ title: 'تعذر تحديث طلب الطالب', description: e?.message || 'لم يتم حفظ قرار الطلب.', tone: 'danger' })
    } finally {
      setThesisTopicBusy(false)
    }
  }

  const openThesisTopicDialog = (mode: 'manual' | 'generate') => {
    const selectedProgramId = thesisProgramId || thesisProgramOptions[0]?.id || ''
    setThesisTopicMode(mode)
    setThesisProgramId(selectedProgramId)
    setThesisTopicTitle('')
    setThesisTopicDescription('')
    setThesisGenerateCount(6)
    setThesisTopicDialogOpen(true)
    if (selectedProgramId) void loadThesisTopics(selectedProgramId)
  }

  const submitThesisTopicAction = async () => {
    if (!thesisProgramId) {
      await alertAction({ title: 'اختر البرنامج أولًا', description: 'يجب اختيار برنامج قبل توليد أو إضافة عنوان بحث.', tone: 'warning' })
      return
    }
    setThesisTopicBusy(true)
    try {
      if (thesisTopicMode === 'generate') {
        const res = await api<{ created: any[] }>('/api/admin/thesis-topics', {
          method: 'POST',
          body: JSON.stringify({ action: 'generate', programId: thesisProgramId, count: thesisGenerateCount }),
        })
        setThesisTopicList(res.created || [])
        await alertAction({ title: 'تم توليد عناوين بحث التخرج', description: `تم توليد ${res.created?.length || 0} مقترح عنوان. راجعها أسفل النافذة واعتمد المناسب قبل ظهورها للطلاب.`, tone: 'success' })
      } else {
        if (!thesisTopicTitle.trim()) {
          await alertAction({ title: 'اكتب عنوان البحث', description: 'عنوان البحث مطلوب قبل اعتماده للطلاب.', tone: 'warning' })
          return
        }
        await api('/api/admin/thesis-topics', {
          method: 'POST',
          body: JSON.stringify({ action: 'create', programId: thesisProgramId, title: thesisTopicTitle, description: thesisTopicDescription, status: 'APPROVED' }),
        })
        await alertAction({ title: 'تمت إضافة عنوان بحث التخرج', description: 'تم اعتماد العنوان للطلاب ويمكنهم اختياره الآن.', tone: 'success' })
        await loadThesisTopics(thesisProgramId)
        setThesisTopicDialogOpen(false)
      }
    } catch (e: any) {
      await alertAction({ title: 'تعذر تنفيذ العملية', description: e?.message || 'لم تكتمل عملية عناوين البحث.', tone: 'danger' })
    } finally {
      setThesisTopicBusy(false)
    }
  }

  const overviewCards = [
    { icon: BookMarked, label: 'برامج نشطة', value: data.overview.activePrograms, hint: `${data.overview.strongPrograms} قوية` },
    { icon: AlertTriangle, label: 'تحتاج تحسين', value: data.overview.programsNeedingAttention, hint: 'برامج أو مسارات ضعيفة' },
    { icon: ClipboardCheck, label: 'امتحانات جاهزة', value: data.overview.readyExams, hint: `${data.overview.totalQuestions} سؤال منشور` },
    { icon: BarChart3, label: 'توثيق مصادر الأسئلة', value: `${data.overview.questionSourceCoverage}%`, hint: 'sourceEvidence' },
    { icon: ClipboardCheck, label: 'اكتمال القياس', value: `${data.overview.assessmentMetadataCoverage}%`, hint: 'مهارة/صعوبة/تعليل' },
    { icon: UserCheck, label: 'طلاب متعثرون', value: data.overview.atRiskStudents, hint: `${data.overview.pendingAppeals} اعتراض قيد المراجعة` },
    { icon: CheckCircle2, label: 'نسبة النجاح', value: `${data.overview.successRate}%`, hint: 'كل الاختبارات المصححة' },
    { icon: AlertTriangle, label: 'نسبة الاعتراضات', value: `${data.overview.appealRate}%`, hint: `${data.overview.pendingAppeals} قيد المراجعة` },
    { icon: Clock, label: 'متوسط زمن الرد', value: formatSeconds(data.overview.averageResponseSeconds), hint: `${data.overview.responsePairs} رد محسوب` },
    { icon: Bot, label: 'ردود مشرف ضعيفة', value: data.overview.weakSupervisorReplies, hint: `${data.overview.weakSupervisorReplyRate}% من الردود` },
    { icon: Bot, label: 'تغطية ذاكرة المشرف', value: `${data.overview.supervisorMemoryCoverage}%`, hint: `${data.supervisor.studentsWithMemory} طالب` },
    { icon: Award, label: 'مهارات صغيرة', value: data.overview.microCredentials, hint: `${data.overview.microCredentialAwards} منحة` },
  ]
  const DEFAULT_OVERVIEW_LABELS = ['برامج نشطة', 'تحتاج تحسين', 'توثيق مصادر الأسئلة', 'طلاب متعثرون']
  const visibleOverviewCards = showAllIndicators ? overviewCards : overviewCards.filter((m) => DEFAULT_OVERVIEW_LABELS.includes(m.label))

  return (
    <div className="mt-4 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-xl font-black text-[#0f2b46]">مركز الجودة الأكاديمي</h2>
          <p className="mt-1 text-xs font-bold leading-6 text-slate-500">
            مؤشرات تشغيلية تربط البرامج والكتب وبنك المعرفة والامتحانات وذاكرة المشرف الذكي بسلوك الطلاب الفعلي.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={openDailyTasks} variant="outline" className="border-purple-300 font-black text-purple-700 hover:bg-purple-50">
            مهام الإدارة اليوم
          </Button>
          <Button onClick={openStudentsManager} variant="outline" className="border-[#0f2b46] font-black text-[#0f2b46] hover:bg-slate-50">
            إدارة الطلاب
          </Button>
          <Button onClick={openStudentPreview} variant="outline" className="border-emerald-300 font-black text-emerald-700 hover:bg-emerald-50">
            معاينة تجربة الطالب
          </Button>
          <Button onClick={openMailStatus} variant="outline" className="border-sky-300 font-black text-sky-700 hover:bg-sky-50">
            حالة البريد
          </Button>
          <Button onClick={openLaunchHealth} variant="outline" className="border-red-300 font-black text-red-700 hover:bg-red-50">
            مراقبة الإطلاق
          </Button>
          <Button onClick={load} variant="outline" className="border-[#c9a227] font-black text-[#a8841a] hover:bg-[#f7edd0]">
            <RefreshCw className="ml-1.5 h-4 w-4" /> تحديث المؤشرات
          </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
        {visibleOverviewCards.map((m) => (
          <Card key={m.label} className="border-[#0f2b46]/10">
            <CardContent className="p-4 text-center">
              <div className="mx-auto mb-2 w-fit rounded-xl bg-[#f7edd0] p-2 text-[#a8841a]">
                <m.icon className="h-5 w-5" />
              </div>
              <div className="text-2xl font-black text-[#0f2b46]">{m.value}</div>
              <p className="mt-1 text-[10px] font-black text-slate-500">{m.label}</p>
              <p className="mt-1 text-[10px] font-bold text-slate-400">{m.hint}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="flex justify-center">
        <Button type="button" variant="outline" size="sm" aria-expanded={showAllIndicators} onClick={() => setShowAllIndicators((v) => !v)} className="text-xs font-black">
          {showAllIndicators ? 'إخفاء المؤشرات الإضافية' : 'عرض جميع المؤشرات'}
        </Button>
      </div>

      {data.recommendations.length > 0 && (
        <Card className="border-[#c9a227]/35 bg-[#fffaf0]">
          <CardContent className="p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                <CheckCircle2 className="h-4 w-4 text-[#a8841a]" /> توصيات تشغيل الجودة هذا الأسبوع
              </h3>
              <button type="button" aria-expanded={recommendationsOpen} aria-controls="quality-recommendations" onClick={() => setRecommendationsOpen((v) => !v)} className="text-[11px] font-black text-[#a8841a]">
                {recommendationsOpen ? 'طيّ التوصيات' : `عرض التوصيات (${data.recommendations.length})`}
              </button>
            </div>
            <div id="quality-recommendations" hidden={!recommendationsOpen}>
              <div className="grid gap-2 md:grid-cols-2">
              {data.recommendations.map((r, i) => (
                <p key={i} className="rounded-xl bg-white p-3 text-xs font-bold leading-6 text-slate-600">• {r}</p>
              ))}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <section aria-label="جاهزية المناهج">
        <button type="button" id="quality-ws-curricula-header" aria-expanded={activeWorkspace === 'curricula'} aria-controls="quality-ws-curricula" onClick={() => toggleWorkspace('curricula')} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#0f2b46]/10 bg-white px-4 py-3 text-right shadow-sm">
          <span>
            <span className="block text-sm font-black text-[#0f2b46]">جاهزية المناهج</span>
            <span className="mt-0.5 block text-[11px] font-bold text-slate-500">{!secondaryLoaded ? 'جارٍ تحميل بيانات الجاهزية…' : secondaryFailed.readiness ? 'تعذّر تحميل بيانات الجاهزية' : `${readinessItems.length} برنامج · ${readinessItems.filter((i) => !i.isCurriculumReady).length} يحتاج متابعة`}</span>
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${activeWorkspace === 'curricula' ? 'rotate-180' : ''}`} />
        </button>
        <div id="quality-ws-curricula" role="region" aria-labelledby="quality-ws-curricula-header" hidden={activeWorkspace !== 'curricula'} className="mt-3 space-y-5">
          {!secondaryLoaded && (
            <p className="rounded-xl bg-amber-50 p-3 text-[11px] font-bold leading-6 text-amber-700">بيانات الجاهزية لم تُحمّل بعد — الأعداد داخل البطاقة التالية ليست حالة نهائية حتى يكتمل التحميل.</p>
          )}
          {secondaryLoaded && secondaryFailed.readiness && (
            <p className="rounded-xl bg-red-50 p-3 text-[11px] font-bold leading-6 text-red-700">تعذّر تحميل بيانات الجاهزية — ما يظهر داخل البطاقة التالية ليس حالة نهائية.</p>
          )}
          <Card className="border-amber-200 bg-amber-50/50">
            <CardContent className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-[#0f2b46]">تجهيز واعتماد البرامج حسب مسار التسجيل</h3>
                  <p className="mt-1 text-[11px] font-bold text-slate-500">توزيع مستقل لكل من مسار الذكاء الاصطناعي ومسار المحاضر البشري، بأعداد طلاب فريدة دون تكرار.</p>
                </div>
                <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="مسارات التسجيل في مركز الجودة">
                  <button
                    type="button"
                    role="tab"
                    id="quality-track-tab-ai"
                    aria-selected={readinessTrackTab === 'ai'}
                    aria-controls="quality-track-panel-ai"
                    onClick={() => setReadinessTrackTab('ai')}
                    className={`rounded-xl border px-3 py-2 text-xs font-black transition ${
                      readinessTrackTab === 'ai'
                        ? 'border-[#0f2b46] bg-[#0f2b46] text-[#e0b83a] shadow-sm'
                        : 'border-[#0f2b46]/15 bg-white text-[#0f2b46] hover:bg-slate-50'
                    }`}
                  >
                    التسجيل بالذكاء الاصطناعي ({aiReadinessItems.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="quality-track-tab-human"
                    aria-selected={readinessTrackTab === 'human'}
                    aria-controls="quality-track-panel-human"
                    onClick={() => setReadinessTrackTab('human')}
                    className={`rounded-xl border px-3 py-2 text-xs font-black transition ${
                      readinessTrackTab === 'human'
                        ? 'border-[#0f2b46] bg-[#0f2b46] text-[#e0b83a] shadow-sm'
                        : 'border-[#0f2b46]/15 bg-white text-[#0f2b46] hover:bg-slate-50'
                    }`}
                  >
                    التسجيل بمحاضر بشري ({humanReadinessItems.length})
                  </button>
                </div>
              </div>

              {readinessTrackTab === 'ai' ? (
                <div id="quality-track-panel-ai" role="tabpanel" aria-labelledby="quality-track-tab-ai">
                  {aiReadinessItems.length === 0 ? (
                    <p className="rounded-xl bg-emerald-50 p-4 text-center text-xs font-bold text-emerald-700">لا توجد برامج مطلوبة في مسار الذكاء الاصطناعي حالياً.</p>
                  ) : (
                    <div className="space-y-4">
                      {aiReadinessItems.map((item) => {
                        const busy = readinessBusyId === item.id
                        const due = item.curriculumDueAt ? new Date(item.curriculumDueAt) : null
                        const aiMetrics = item.aiTrack
                        return (
                          <article key={item.id} className="rounded-2xl border border-amber-100 bg-white p-4 text-xs shadow-sm">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div>
                                <h4 className="text-sm font-black text-[#0f2b46]">{item.titleAr}</h4>
                                <p className="mt-1 font-bold text-slate-500">
                                  المتقدمون (ذكاء اصطناعي): {aiMetrics ? aiMetrics.applicantsCount : item.demandCount}
                                  {' · '}الجاهزون مالياً: {aiMetrics ? aiMetrics.financiallyReadyCount : item.enrollments}
                                  {' · '}الفعّالون: {aiMetrics ? aiMetrics.enrolledCount : item.enrollments}
                                </p>
                                {due && <p className="mt-1 font-bold text-amber-700">موعد التجهيز المتوقع: {due.toLocaleString('ar-EG')}</p>}
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{CURRICULUM_STATUS_LABEL[item.academicReadinessStatus]}</Badge>
                                <Badge className={item.registrationStatus === 'OPEN' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-slate-100 text-slate-700 hover:bg-slate-100'}>
                                  التسجيل: {item.registrationStatus === 'OPEN' ? 'مفتوح' : 'مغلق'}
                                </Badge>
                              </div>
                            </div>

                            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                              <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-slate-600">الكتب: {item.counts.books}/{item.targets.books}</div>
                              <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-slate-600">الوحدات: {item.counts.units}/{item.targets.units}</div>
                              <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-slate-600">بنك المعرفة: {item.counts.knowledgeItems} قابل للاستخدام{item.counts.storedKnowledgeItems != null ? ` من ${item.counts.storedKnowledgeItems} محفوظ` : ''}</div>
                              <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-slate-600">الاختبارات/الواجبات: {item.counts.assessments}/{item.targets.assessments}</div>
                            </div>

                            {item.sourceReadiness ? (
                              <div className={`mt-3 rounded-2xl border p-3 ${item.sourceReadiness.ready ? 'border-emerald-100 bg-emerald-50' : 'border-red-100 bg-red-50'}`}>
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div>
                                    <p className={`font-black ${item.sourceReadiness.ready ? 'text-emerald-800' : 'text-red-800'}`}>
                                      {item.sourceReadiness.ready ? 'مصادر التوليد جاهزة' : 'مصادر التوليد غير جاهزة'}
                                    </p>
                                    <p className="mt-1 text-[11px] font-bold leading-5 text-slate-600">{item.sourceReadiness.message}</p>
                                  </div>
                                  <div className="flex flex-col items-start gap-1 sm:items-end">
                                    <Badge className={`${item.sourceReadiness.aiProvider ? 'bg-[#0f2b46]' : 'bg-slate-500'} text-[#f5f0e1] hover:bg-[#0f2b46]`}>
                                      آخر تحليل فعلي: {item.sourceReadiness.aiProvider && item.sourceReadiness.aiModel
                                        ? `${item.sourceReadiness.aiProvider}/${item.sourceReadiness.aiModel}`
                                        : 'لم يتم توليد وحدات بعد'}
                                    </Badge>
                                    {item.sourceReadiness.aiGeneratedAt ? (
                                      <span className="text-[10px] font-bold text-slate-500">آخر تشغيل: {safeDateLabel(item.sourceReadiness.aiGeneratedAt) || 'غير محدد'}</span>
                                    ) : (
                                      <span className="text-[10px] font-bold text-slate-500">الإعداد الحالي: {item.sourceReadiness.configuredProvider}/{item.sourceReadiness.configuredModel}</span>
                                    )}
                                  </div>
                                </div>
                                <div className="mt-3 grid gap-2 sm:grid-cols-4">
                                  <div className="rounded-xl bg-white/80 p-2 font-black text-slate-600">كتب مقروءة: {item.sourceReadiness.readableBooks}/{item.counts.books}</div>
                                  <div className="rounded-xl bg-white/80 p-2 font-black text-slate-600">كتب محللة: {item.sourceReadiness.analyzedBooks}/{item.counts.books}</div>
                                  <div className="rounded-xl bg-white/80 p-2 font-black text-slate-600">معرفة الكتب: {item.sourceReadiness.booksWithKnowledge}/{item.counts.books}</div>
                                  <div className="rounded-xl bg-white/80 p-2 font-black text-slate-600">نصوص: {Math.round((item.sourceReadiness.extractedTextChars || 0) / 1000)} ألف حرف</div>
                                </div>
                                {item.sourceReadiness.aiGeneratedAt ? (
                                  <div className="mt-3 rounded-2xl border border-emerald-100 bg-white/80 p-3 text-[11px] font-bold text-slate-700">
                                    <div className="flex flex-wrap gap-2">
                                      <Badge className="bg-emerald-700 text-white hover:bg-emerald-700">
                                        {item.sourceReadiness.generationMode === 'append' ? 'آخر عملية: إضافة إلى الموجود' : item.sourceReadiness.generationMode === 'replace' ? 'آخر عملية: استبدال الموجود' : 'آخر عملية: إنشاء جديد'}
                                      </Badge>
                                      <Badge className="bg-[#0f2b46] text-[#f5f0e1] hover:bg-[#0f2b46]">
                                        مصادر: {asObjectArray<{ bookTitle?: string }>(item.sourceReadiness.generationSourceBooks).length} كتاب
                                      </Badge>
                                    </div>
                                    {asObjectArray<{ stage?: string; ok?: boolean; provider?: string; model?: string }>(item.sourceReadiness.aiTrace).length ? (
                                      <p className="mt-2 leading-5">
                                        مراحل التشغيل: {asObjectArray<{ stage?: string; ok?: boolean; provider?: string; model?: string }>(item.sourceReadiness.aiTrace).filter((t) => t.ok).map((t) => `${t.stage || 'مرحلة'}${t.provider && t.model ? ` (${t.provider}/${t.model})` : ''}`).join(' ← ') || 'لا توجد مراحل ناجحة مسجلة'}
                                      </p>
                                    ) : null}
                                    {asObjectArray<{ bookTitle?: string }>(item.sourceReadiness.generationSourceBooks).length ? (
                                      <p className="mt-1 leading-5">
                                        الكتب المستخدمة: {asObjectArray<{ bookTitle?: string }>(item.sourceReadiness.generationSourceBooks).slice(0, 4).map((book) => book.bookTitle).filter(Boolean).join('، ')}
                                      </p>
                                    ) : null}
                                  </div>
                                ) : null}
                                {item.sourceReadiness.books?.length ? (
                                  <div className="mt-3 max-h-44 space-y-1 overflow-y-auto rounded-xl bg-white/70 p-2">
                                    {item.sourceReadiness.books.slice(0, 8).map((book) => (
                                      <div key={book.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-white px-2 py-1.5 text-[10px] font-bold text-slate-600">
                                        <span className="max-w-[15rem] truncate font-black text-[#0f2b46]">{book.title}</span>
                                        <span>{book.readStatusLabel}</span>
                                        <span>{book.textChars >= 800 ? 'مقروء' : 'نص ناقص'} · {book.knowledgeItems} معرفة</span>
                                      </div>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            ) : null}

                            <div className="mt-3 flex flex-wrap gap-1.5">
                              {Object.entries(item.checks).map(([key, ok]) => (
                                <span key={key} className={`rounded-full px-2 py-1 text-[10px] font-black ${ok ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                                  {ok ? '✓' : '×'} {READINESS_CHECK_LABEL[key] || key}
                                </span>
                              ))}
                            </div>

                            <div className="mt-4 flex flex-wrap gap-2">
                              <Button size="sm" variant="outline" className="border-[#c9a227] text-xs font-black text-[#a8841a]" onClick={() => window.dispatchEvent(new CustomEvent('aact-admin-tab', { detail: { tab: 'books', programId: item.id, section: 'books', subSection: 'add' } }))}>رفع كتب البرنامج</Button>
                              <Button size="sm" variant="outline" className="border-[#c9a227] text-xs font-black text-[#a8841a]" onClick={() => window.dispatchEvent(new CustomEvent('aact-admin-tab', { detail: { tab: 'books', programId: item.id, section: 'knowledge' } }))}>بناء بنك المعرفة</Button>
                              <Button size="sm" variant="outline" className="gap-2 text-xs font-black" disabled={busy} onClick={() => suggestUnits(item)}>
                                {busy ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                                توليد الوحدات
                                <span
                                  role="checkbox"
                                  aria-checked={Boolean(unitRegenerateDrafts[item.id])}
                                  tabIndex={0}
                                  onClick={(event) => { event.stopPropagation(); setUnitRegenerateDrafts((prev) => ({ ...prev, [item.id]: !prev[item.id] })) }}
                                  onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); setUnitRegenerateDrafts((prev) => ({ ...prev, [item.id]: !prev[item.id] })) } }}
                                  className={`inline-flex h-4 w-4 items-center justify-center rounded border text-[10px] ${unitRegenerateDrafts[item.id] ? 'border-[#a8841a] bg-[#c9a227] text-white' : 'border-slate-300 bg-white text-transparent'}`}
                                >✓</span>
                                <span className="text-[10px] text-slate-500">إعادة توليد المسودات</span>
                              </Button>
                              <Button size="sm" variant="outline" className="text-xs font-black" onClick={() => openUnitReview(item)}>مراجعة الوحدات</Button>
                              <Button size="sm" variant="outline" className="text-xs font-black" disabled={questionBankBusyId === 'generate'} onClick={() => generateQuestionBank(item)}>
                                {questionBankBusyId === 'generate' ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                                توليد أسئلة للبنك
                              </Button>
                              <Button size="sm" variant="outline" className="text-xs font-black" onClick={() => openQuestionBank(item)}>مراجعة بنك الأسئلة</Button>
                              <Button size="sm" variant="outline" className="text-xs font-black" disabled={busy} onClick={() => generateExamFromQuestionBank(item, 1)}>
                                {busy ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                                امتحان فصل 1 من البنك
                              </Button>
                              <Button size="sm" variant="outline" className="text-xs font-black" disabled={busy} onClick={() => generateExamFromQuestionBank(item, 2)}>
                                {busy ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                                امتحان فصل 2 من البنك
                              </Button>
                              <Button size="sm" variant="outline" className="text-xs font-black" onClick={() => window.dispatchEvent(new CustomEvent('aact-admin-tab', { detail: { tab: 'books', programId: item.id, section: 'exams' } }))}>توليد/مراجعة الاختبارات</Button>
                              <Button
                                size="sm"
                                disabled={busy || !item.readyWithoutManualApproval}
                                onClick={() => updateProgramReadiness(item.id, { approve: true })}
                                className="bg-emerald-700 text-xs font-black text-white hover:bg-emerald-800 disabled:opacity-50"
                              >
                                {busy ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : <CheckCircle2 className="ml-1 h-3 w-3" />}
                                اعتماد المنهج
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => updateProgramReadiness(item.id, { registrationStatus: item.registrationStatus === 'OPEN' ? 'CLOSED' : 'OPEN' })}
                                className="text-xs font-black"
                              >
                                {item.registrationStatus === 'OPEN' ? 'إغلاق التسجيل' : 'فتح التسجيل'}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => updateProgramReadiness(item.id, { reopenPreparation: true, setDue24h: true })}
                                className="text-xs font-black"
                              >
                                بدء تجهيز 24 ساعة
                              </Button>
                            </div>
                            {!item.readyWithoutManualApproval && (
                              <p className="mt-3 rounded-xl bg-amber-50 p-3 font-bold leading-6 text-amber-700">
                                لا يمكن اعتماد المنهج بعد: أكمل العناصر الناقصة أولاً، ثم عُد للاعتماد اليدوي.
                              </p>
                            )}
                          </article>
                        )
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div id="quality-track-panel-human" role="tabpanel" aria-labelledby="quality-track-tab-human">
                  {humanReadinessItems.length === 0 ? (
                    <p className="rounded-xl bg-emerald-50 p-4 text-center text-xs font-bold text-emerald-700">لا توجد طلبات أو برامج مفتوحة في مسار المحاضر البشري حالياً.</p>
                  ) : (
                    <div className="space-y-4">
                      {humanReadinessItems.map((item) => {
                        const ht = item.humanTrack
                        const planStatusLabel =
                          !ht || ht.planStatus === 'NONE'
                            ? 'لا توجد خطة بعد — جاهز للتجهيز عند الطلب'
                            : ht.planStatus === 'APPROVED'
                              ? 'خطة معتمدة'
                              : ht.planStatus === 'IN_REVIEW'
                                ? 'خطة بانتظار الاعتماد'
                                : 'مسودة خطة'
                        return (
                          <article key={item.id} className="rounded-2xl border border-amber-200 bg-white p-4 text-xs shadow-sm">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0">
                                <h4 className="text-sm font-black text-[#0f2b46]">{item.titleAr}</h4>
                                <p className="mt-1 font-bold text-slate-600">
                                  حالة خطة البرنامج: <span className="text-[#0f2b46]">{planStatusLabel}</span>
                                  {ht?.supervisorName ? ` · المشرف: ${ht.supervisorName}` : ' · لم يُعيّن مشرف بعد'}
                                </p>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <Badge className={ht?.planReady ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-amber-100 text-amber-800 hover:bg-amber-100'}>
                                  {ht?.planReady ? 'جاهز للدفعات البشرية' : 'بانتظار تجهيز الخطة البشرية'}
                                </Badge>
                                <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">
                                  دفعات قادمة: {ht?.upcomingCohortsCount ?? 0}
                                </Badge>
                              </div>
                            </div>

                            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                              <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-[#0f2b46]">المتقدمون (مسار بشري): {ht?.applicantsCount ?? 0}</div>
                              <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-emerald-800">الجاهزون مالياً: {ht?.financiallyReadyCount ?? 0}</div>
                              <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-sky-800">المؤهلون للإطلاق: {ht?.launchEligibleCount ?? 0}</div>
                              <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-slate-700">
                                المقاعد المتاحة: {ht?.availableSeats != null ? ht.availableSeats : 'غير محدد بسقف'}
                              </div>
                            </div>

                            <div className="mt-4 flex flex-wrap gap-2">
                              <Button
                                size="sm"
                                className="bg-[#0f2b46] text-xs font-black text-[#f5f0e1] hover:bg-[#12365c]"
                                onClick={() => window.dispatchEvent(new CustomEvent('aact-admin-tab', { detail: { tab: 'learning-plans', programId: item.id } }))}
                              >
                                إدارة الخطة والدفعات
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-[#c9a227] text-xs font-black text-[#a8841a]"
                                onClick={() => window.dispatchEvent(new CustomEvent('aact-admin-tab', { detail: { tab: 'books', programId: item.id, section: 'books', subSection: 'add' } }))}
                              >
                                ملفات ومنهج البرنامج
                              </Button>
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </section>
      <section aria-label="مراجعة المشرف الذكي">
        <button type="button" id="quality-ws-supervision-header" aria-expanded={activeWorkspace === 'supervision'} aria-controls="quality-ws-supervision" onClick={() => toggleWorkspace('supervision')} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#0f2b46]/10 bg-white px-4 py-3 text-right shadow-sm">
          <span>
            <span className="block text-sm font-black text-[#0f2b46]">مراجعة المشرف الذكي</span>
            <span className="mt-0.5 block text-[11px] font-bold text-slate-500">{!secondaryLoaded ? 'جارٍ تحميل البلاغات…' : secondaryFailed.reviews ? 'تعذّر تحميل البلاغات' : `${reviewItems.filter((i) => i.status !== 'REVIEWED' && i.status !== 'IGNORED').length} بلاغ مفتوح · ${data.overview.weakSupervisorReplies} رد ضعيف`}</span>
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${activeWorkspace === 'supervision' ? 'rotate-180' : ''}`} />
        </button>
        <div id="quality-ws-supervision" role="region" aria-labelledby="quality-ws-supervision-header" hidden={activeWorkspace !== 'supervision'} className="mt-3 space-y-5">
          <Card className="border-red-100 bg-red-50/40">
            <CardContent className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-[#0f2b46]">ردود المشرف الذكي التي تحتاج مراجعة</h3>
                  <p className="mt-1 text-[11px] font-bold text-slate-500">بلاغات الطلاب المباشرة على الردود غير المفيدة أو غير الدقيقة.</p>
                </div>
                <Badge className="bg-red-100 text-red-700 hover:bg-red-100">{reviewItems.filter((i) => i.status !== 'REVIEWED' && i.status !== 'IGNORED').length} مفتوحة</Badge>
              </div>

              {reviewItems.length === 0 ? (
                <p className="rounded-xl bg-emerald-50 p-4 text-center text-xs font-bold text-emerald-700">لا توجد ردود مبلغ عنها من الطلاب حالياً.</p>
              ) : (
                <div className="space-y-3">
                  {reviewItems.slice(0, 8).map((item) => (
                    <article key={item.id} className="rounded-2xl border border-red-100 bg-white p-4 text-xs">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="font-black text-[#0f2b46]">{item.student.name}</p>
                          <p className="mt-0.5 text-[10px] text-slate-400" dir="ltr">{item.student.email}</p>
                          {item.program && <p className="mt-1 font-bold text-slate-500">{item.program.titleAr}</p>}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge className="bg-red-100 text-red-700 hover:bg-red-100">{FEEDBACK_REASON_LABEL[item.reason || 'OTHER'] || 'يحتاج مراجعة'}</Badge>
                          <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">{REVIEW_STATUS_LABEL[item.status]}</Badge>
                        </div>
                      </div>
                      {item.question && (
                        <div className="mt-3 rounded-xl bg-slate-50 p-3">
                          <p className="mb-1 font-black text-slate-500">سؤال الطالب</p>
                          <p className="line-clamp-3 leading-6 text-slate-700">{item.question}</p>
                        </div>
                      )}
                      <div className="mt-2 rounded-xl bg-[#fffaf0] p-3">
                        <p className="mb-1 font-black text-[#a8841a]">رد المشرف الذكي</p>
                        <p className="line-clamp-4 leading-6 text-slate-700">{item.answer}</p>
                      </div>
                      {item.note && (
                        <p className="mt-2 rounded-xl bg-red-50 p-3 font-bold leading-6 text-red-700">ملاحظة الطالب: {item.note}</p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {(['NEW', 'IN_REVIEW', 'REVIEWED', 'IGNORED'] as ChatReviewItem['status'][]).map((s) => (
                          <Button
                            key={s}
                            size="sm"
                            variant={item.status === s ? 'default' : 'outline'}
                            disabled={reviewBusyId === item.id}
                            onClick={() => updateReviewStatus(item.id, s)}
                            className={item.status === s ? 'bg-[#0f2b46] text-[#f5f0e1] hover:bg-[#12365c]' : 'text-xs font-bold'}
                          >
                            {reviewBusyId === item.id && item.status !== s ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                            {REVIEW_STATUS_LABEL[s]}
                          </Button>
                        ))}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h3 className="mb-3 text-sm font-black text-[#0f2b46]">أي مشرف ذكي أعطى إجابات ضعيفة؟</h3>
              {data.weakSupervisorReplies.length === 0 ? (
                <p className="rounded-xl bg-emerald-50 p-4 text-center text-xs font-bold text-emerald-700">لا توجد ردود ضعيفة مرصودة في آخر السجل.</p>
              ) : (
                <div className="space-y-2">
                  {data.weakSupervisorReplies.slice(0, 5).map((r) => (
                    <div key={r.id} className="rounded-xl border border-amber-100 bg-amber-50/50 p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-black text-[#0f2b46]">{r.supervisor}</p>
                        <Badge className="bg-amber-100 text-[10px] text-amber-700 hover:bg-amber-100">يحتاج مراجعة</Badge>
                      </div>
                      <p className="mt-1 font-bold text-amber-700">{r.reason}</p>
                      <p className="mt-1 line-clamp-2 text-[10px] leading-5 text-slate-500">{r.excerpt}</p>
                      <p className="mt-1 text-[10px] text-slate-400">الطالب: {r.student}</p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h3 className="mb-3 text-sm font-black text-[#0f2b46]">مؤشرات المشرف الذكي</h3>
              <div className="grid grid-cols-2 gap-2 text-xs font-bold text-slate-600">
                <div className="rounded-xl bg-[#f8fafc] p-3">رسائل الطلاب: <b className="text-[#0f2b46]">{data.supervisor.totalUserMessages}</b></div>
                <div className="rounded-xl bg-[#f8fafc] p-3">ردود المشرف: <b className="text-[#0f2b46]">{data.supervisor.totalAssistantMessages}</b></div>
                <div className="rounded-xl bg-[#f8fafc] p-3">رسائل صوتية: <b className="text-[#0f2b46]">{data.supervisor.voiceMessages}</b></div>
                <div className="rounded-xl bg-[#f8fafc] p-3">متوسط التفاعلات: <b className="text-[#0f2b46]">{data.supervisor.avgMemoryInteractions}</b></div>
                <div className="rounded-xl bg-[#f8fafc] p-3">متوسط زمن الرد: <b className="text-[#0f2b46]">{formatSeconds(data.supervisor.averageResponseSeconds)}</b></div>
                <div className="rounded-xl bg-[#f8fafc] p-3">نسبة الردود الضعيفة: <b className="text-[#0f2b46]">{data.supervisor.weakReplyRate}%</b></div>
              </div>
              <p className="mt-3 rounded-xl bg-[#f7edd0]/60 p-3 text-xs font-bold leading-6 text-[#5c4d1a]">
                تغطية الذاكرة الأكاديمية: {data.supervisor.memoryCoverage}% — كلما ارتفعت، أصبحت ردود المشرف أكثر ارتباطاً بسجل الطالب وامتحاناته وبحثه.
              </p>
            </CardContent>
          </Card>
        </div>
      </section>
      <section aria-label="تحليل البرامج">
        <button type="button" id="quality-ws-programs-header" aria-expanded={activeWorkspace === 'programs'} aria-controls="quality-ws-programs" onClick={() => toggleWorkspace('programs')} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#0f2b46]/10 bg-white px-4 py-3 text-right shadow-sm">
          <span>
            <span className="block text-sm font-black text-[#0f2b46]">تحليل البرامج</span>
            <span className="mt-0.5 block text-[11px] font-bold text-slate-500">{`${data.programs.length} برنامج في التقرير · ${data.overview.strongPrograms} برنامج قوي`}</span>
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${activeWorkspace === 'programs' ? 'rotate-180' : ''}`} />
        </button>
        <div id="quality-ws-programs" role="region" aria-labelledby="quality-ws-programs-header" hidden={activeWorkspace !== 'programs'} className="mt-3 space-y-5">
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h3 className="mb-3 text-sm font-black text-[#0f2b46]">أي البرامج قوية؟</h3>
              {data.strongPrograms.length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-4 text-center text-xs font-bold text-slate-500">لا يوجد برنامج وصل لمؤشر قوة كافٍ بعد.</p>
              ) : (
                <div className="space-y-2">
                  {data.strongPrograms.slice(0, 5).map((p) => {
                    const meta = BAND_META[p.band]
                    return (
                      <div key={p.id} className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-black text-[#0f2b46]">{p.titleAr}</p>
                          <Badge className={`${meta.cls} hover:bg-inherit text-[10px]`}>{p.qualityScore}/100</Badge>
                        </div>
                        <p className="mt-1 font-bold text-emerald-700">كتب {p.books} · امتحانات جاهزة {p.readyExams} · توثيق {p.sourceCoverage}% · قياس {p.metadataCoverage}%</p>
                      </div>
                    )
                  })}
                </div>
              )}
            </CardContent>
          </Card>
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h3 className="mb-3 text-sm font-black text-[#0f2b46]">أي تخصص عليه طلب عالي؟</h3>
              {data.topDemandSpecialties.length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-4 text-center text-xs font-bold text-slate-500">لا توجد طلبات أو تسجيلات كافية بعد.</p>
              ) : (
                <div className="space-y-2">
                  {data.topDemandSpecialties.slice(0, 5).map((p, index) => (
                    <div key={p.id} className="rounded-xl border border-slate-100 bg-[#f8fafc] p-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-black text-[#0f2b46]">{index + 1}. {p.titleAr}</p>
                        <span className="rounded-full bg-[#0f2b46] px-2 py-1 text-[10px] font-black text-[#e0b83a]">{p.demandScore}</span>
                      </div>
                      <p className="mt-1 font-bold text-slate-500">طلبات قبول {p.admissions} · تسجيلات {p.enrollments}</p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-black text-[#0f2b46]">جودة البرامج حسب المحتوى والتقييم والدعم</h3>
                <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">الأضعف أولاً</Badge>
              </div>
              <div className="space-y-3">
                {data.programs.slice(0, 12).map((p) => {
                  const meta = BAND_META[p.band]
                  return (
                    <article key={p.id} className="rounded-2xl border border-slate-100 bg-[#f8fafc] p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-black text-[#0f2b46]">{p.titleAr}</h4>
                          <p className="mt-1 text-[11px] font-bold text-slate-500">
                            كتب {p.books} · معرفة {p.knowledgeItems} · أدلة {p.studyGuides} · امتحانات جاهزة {p.readyExams}/{p.exams}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge className={`${meta.cls} hover:bg-inherit`}>{meta.label}</Badge>
                          <span className="rounded-lg bg-white px-2 py-1 text-xs font-black text-[#0f2b46]">{p.qualityScore}/100</span>
                        </div>
                      </div>
                      <div className="mt-3 grid gap-2 sm:grid-cols-4">
                        <div className="rounded-xl bg-white p-2 text-[10px] font-black text-slate-500">توثيق الأسئلة: {p.sourceCoverage}%</div>
                        <div className="rounded-xl bg-white p-2 text-[10px] font-black text-slate-500">اكتمال القياس: {p.metadataCoverage}%</div>
                        <div className="rounded-xl bg-white p-2 text-[10px] font-black text-slate-500">نجاح الامتحانات: {p.examPassRate}%</div>
                        <div className="rounded-xl bg-white p-2 text-[10px] font-black text-slate-500">طلب/تسجيل: {p.admissions + p.enrollments}</div>
                      </div>
                      {p.warnings.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {p.warnings.map((w, i) => (
                            <span key={i} className="rounded-full bg-amber-100 px-2 py-1 text-[10px] font-black text-amber-700">{w}</span>
                          ))}
                        </div>
                      )}
                    </article>
                  )
                })}
              </div>
            </CardContent>
          </Card>
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h3 className="mb-3 text-sm font-black text-[#0f2b46]">متوسطات أكاديمية</h3>
              <div className="space-y-2 text-xs font-bold text-slate-600">
                <p className="rounded-xl bg-slate-50 p-3">نسبة النجاح: {metricValue(data.overview.successRate, '%')}</p>
                <p className="rounded-xl bg-slate-50 p-3">نسبة الاعتراضات: {metricValue(data.overview.appealRate, '%')}</p>
                <p className="rounded-xl bg-slate-50 p-3">متوسط درجات الامتحانات: {metricValue(data.overview.avgAttemptScore, '%')}</p>
                <p className="rounded-xl bg-slate-50 p-3">متوسط توافق القبول الذكي: {metricValue(data.overview.avgAdmissionFit, '%')}</p>
                <p className="rounded-xl bg-slate-50 p-3">متوسط درجات الأبحاث/المناقشة: {metricValue(data.overview.avgThesisScore, '%')}</p>
                <p className="rounded-xl bg-slate-50 p-3">متوسط زمن الرد: {formatSeconds(data.overview.averageResponseSeconds)}</p>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>
      <section aria-label="سلامة المحتوى والتقييم">
        <button type="button" id="quality-ws-content-header" aria-expanded={activeWorkspace === 'content'} aria-controls="quality-ws-content" onClick={() => toggleWorkspace('content')} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#0f2b46]/10 bg-white px-4 py-3 text-right shadow-sm">
          <span>
            <span className="block text-sm font-black text-[#0f2b46]">سلامة المحتوى والتقييم</span>
            <span className="mt-0.5 block text-[11px] font-bold text-slate-500">{`${data.weakBooks.length} كتاب يحتاج تقوية · ${data.duplicateQuestions.length} مجموعة تكرار محتملة`}</span>
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${activeWorkspace === 'content' ? 'rotate-180' : ''}`} />
        </button>
        <div id="quality-ws-content" role="region" aria-labelledby="quality-ws-content-header" hidden={activeWorkspace !== 'content'} className="mt-3 space-y-5">
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h3 className="mb-3 text-sm font-black text-[#0f2b46]">كتب تحتاج تقوية بنك المعرفة</h3>
              {data.weakBooks.length === 0 ? (
                <p className="rounded-xl bg-emerald-50 p-4 text-center text-xs font-bold text-emerald-700">كل الكتب المقروءة لديها معرفة كافية حالياً.</p>
              ) : (
                <div className="space-y-2">
                  {data.weakBooks.map((b) => (
                    <div key={b.id} className="rounded-xl border border-slate-100 bg-[#f8fafc] p-3 text-xs">
                      <p className="font-black text-[#0f2b46]">{b.title}</p>
                      <p className="mt-1 font-bold text-slate-500">{b.program} · الفصل {b.semester || 'عام'}</p>
                      <p className="mt-1 font-bold text-amber-700">{b.reason} — عناصر معرفة: {b.knowledgeItems}</p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h3 className="mb-3 text-sm font-black text-[#0f2b46]">تكرار محتمل في الأسئلة</h3>
              {data.duplicateQuestions.length === 0 ? (
                <p className="rounded-xl bg-emerald-50 p-4 text-center text-xs font-bold text-emerald-700">لا توجد مجموعات تكرار واضحة في آخر الأسئلة.</p>
              ) : (
                <div className="space-y-2">
                  {data.duplicateQuestions.map((q, i) => (
                    <div key={i} className="rounded-xl border border-amber-100 bg-amber-50/50 p-3 text-xs">
                      <p className="font-bold leading-6 text-[#0f2b46]">{q.text}</p>
                      <p className="mt-1 font-black text-amber-700">تكرر {q.count} مرات — {q.programs.join('، ') || q.exams.join('، ')}</p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </section>
      <section aria-label="الطلاب الذين يحتاجون متابعة">
        <button type="button" id="quality-ws-students-header" aria-expanded={activeWorkspace === 'students'} aria-controls="quality-ws-students" onClick={() => toggleWorkspace('students')} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#0f2b46]/10 bg-white px-4 py-3 text-right shadow-sm">
          <span>
            <span className="block text-sm font-black text-[#0f2b46]">الطلاب الذين يحتاجون متابعة</span>
            <span className="mt-0.5 block text-[11px] font-bold text-slate-500">{`${data.atRiskStudents.length} طالب يحتاج متابعة`}</span>
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${activeWorkspace === 'students' ? 'rotate-180' : ''}`} />
        </button>
        <div id="quality-ws-students" role="region" aria-labelledby="quality-ws-students-header" hidden={activeWorkspace !== 'students'} className="mt-3 space-y-5">
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h3 className="mb-3 text-sm font-black text-[#0f2b46]">طلاب يحتاجون متابعة</h3>
              {data.atRiskStudents.length === 0 ? (
                <p className="rounded-xl bg-emerald-50 p-4 text-center text-xs font-bold text-emerald-700">لا توجد إشارات تعثر واضحة حالياً.</p>
              ) : (
                <div className="space-y-2">
                  {data.atRiskStudents.map((s, i) => (
                    <div key={`${s.userId}-${i}`} className="rounded-xl border border-slate-100 bg-[#f8fafc] p-3 text-xs">
                      <p className="font-black text-[#0f2b46]">{s.student}</p>
                      <p className="mt-0.5 text-[10px] text-slate-400" dir="ltr">{s.email}</p>
                      <p className="mt-1 font-bold leading-5 text-amber-700">{s.reason}{s.score != null ? ` — ${s.score}%` : ''}</p>
                      <p className="mt-1 font-bold leading-5 text-slate-600">الإجراء: {s.nextAction}</p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </section>
      <section aria-label="سلامة النظام والبيانات">
        <button type="button" id="quality-ws-operations-header" aria-expanded={activeWorkspace === 'operations'} aria-controls="quality-ws-operations" onClick={() => toggleWorkspace('operations')} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#0f2b46]/10 bg-white px-4 py-3 text-right shadow-sm">
          <span>
            <span className="block text-sm font-black text-[#0f2b46]">سلامة النظام والبيانات</span>
            <span className="mt-0.5 block text-[11px] font-bold text-slate-500">{storageReport ? `${storageReport.summary.suspiciousBooks} كتاب يحتاج مراجعة في التخزين` : 'تقرير التخزين غير محمّل'}</span>
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${activeWorkspace === 'operations' ? 'rotate-180' : ''}`} />
        </button>
        <div id="quality-ws-operations" role="region" aria-labelledby="quality-ws-operations-header" hidden={activeWorkspace !== 'operations'} className="mt-3 space-y-5">
          <Card className="border-[#c9a227]/30 bg-[#fffaf0]">
            <CardContent className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-black text-[#0f2b46]">حفظ كتالوج البرامج قبل تنظيف قاعدة البيانات</h3>
                  <p className="mt-1 text-[11px] font-bold leading-6 text-slate-600">
                    هذه الأداة تحفظ تفاصيل البرامج والوحدات والكتب وبنك المعرفة وبنك الأسئلة والاختبارات، ولا تحفظ الطلاب أو الطلبات أو المدفوعات.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={catalogBusy === 'export'} onClick={exportProgramCatalog} className="bg-white text-xs font-black">
                    {catalogBusy === 'export' ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                    تنزيل نسخة البرامج
                  </Button>
                  <Button size="sm" variant="outline" disabled={catalogBusy === 'import'} onClick={() => setCatalogImportOpen(true)} className="bg-white text-xs font-black">
                    استيراد نسخة محفوظة
                  </Button>
                </div>
              </div>
              <div className="mt-3 rounded-xl bg-white/80 p-3 text-[11px] font-bold leading-6 text-[#8a6d16]">
                استخدم زر التنزيل قبل تفريغ Neon. بعد التفريغ وإنشاء القاعدة النظيفة، تستطيع استيراد نفس الملف لإرجاع تفاصيل البرامج فقط.
              </div>
            </CardContent>
          </Card>
          <Card className="border-blue-100 bg-blue-50/40">
            <CardContent className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-[#0f2b46]">تقرير سلامة التخزين</h3>
                  <p className="mt-1 text-[11px] font-bold text-slate-500">مراقبة فقط: لا يحذف أي ملف ولا يمس الكتب أو بيانات الطلاب.</p>
                </div>
                <Button size="sm" variant="outline" disabled={storageReportLoading} onClick={refreshStorageReport} className="bg-white text-xs font-black">
                  {storageReportLoading ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                  تحديث التقرير
                </Button>
              </div>

              {!storageReport ? (
                <p className="rounded-xl bg-white p-4 text-center text-xs font-bold text-slate-500">لم يتم تحميل تقرير التخزين بعد.</p>
              ) : (
                <div className="space-y-4">
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-xl bg-white p-3 text-xs font-black text-slate-600">كتب مرتبطة بـ R2<br /><span className="text-lg text-[#0f2b46]">{storageReport.summary.linkedR2Objects}</span></div>
                    <div className="rounded-xl bg-white p-3 text-xs font-black text-slate-600">حجم R2 المرتبط<br /><span className="text-lg text-[#0f2b46]">{Math.round(storageReport.summary.linkedR2Bytes / 1024 / 1024)}MB</span></div>
                    <div className="rounded-xl bg-white p-3 text-xs font-black text-amber-700">كتب تحتاج مراجعة<br /><span className="text-lg">{storageReport.summary.suspiciousBooks}</span></div>
                    <div className="rounded-xl bg-white p-3 text-xs font-black text-red-700">مسودات اختبار يتيمة<br /><span className="text-lg">{storageReport.summary.orphanExamDrafts}</span></div>
                  </div>

                  <div className="grid gap-2 md:grid-cols-3">
                    <div className="rounded-xl bg-white p-3 text-xs font-bold leading-6 text-slate-600">ملفات Base64 قديمة: <b>{storageReport.summary.legacyBase64Books}</b><br />الحجم التقريبي: {Math.round(storageReport.summary.legacyBase64Bytes / 1024 / 1024)}MB</div>
                    <div className="rounded-xl bg-white p-3 text-xs font-bold leading-6 text-slate-600">قطع رفع مؤقتة: <b>{storageReport.summary.uploadChunks}</b><br />حجمها التقريبي: {Math.round(storageReport.summary.uploadChunkBytes / 1024 / 1024)}MB</div>
                    <div className="rounded-xl bg-white p-3 text-xs font-bold leading-6 text-slate-600">ملفات طلاب داخل Neon: <b>{storageReport.summary.heavyDbFileRows}</b><br />حجمها التقريبي: {Math.round(storageReport.summary.heavyDbFileBytes / 1024 / 1024)}MB</div>
                    <div className="rounded-xl bg-white p-3 text-xs font-bold leading-6 text-emerald-700">واجبات محفوظة خارج Neon: <b>{storageReport.summary.externallyStoredAssignments}</b><br />حجمها التقريبي: {Math.round(storageReport.summary.externallyStoredAssignmentBytes / 1024 / 1024)}MB</div>
                    <div className="rounded-xl bg-white p-3 text-xs font-bold leading-6 text-emerald-700">تسجيلات محفوظة خارج Neon: <b>{storageReport.summary.externallyStoredDefenseRecordings}</b><br />حجمها التقريبي: {Math.round(storageReport.summary.externallyStoredDefenseRecordingBytes / 1024 / 1024)}MB</div>
                    <div className="rounded-xl bg-white p-3 text-xs font-bold leading-6 text-slate-600">اختبارات REVIEW محفوظة: <b>{storageReport.summary.reviewExams}</b><br />للمراقبة فقط، لا حذف تلقائي.</div>
                  </div>

                  {(storageReport.samples?.heavyDbFiles || []).length > 0 && (
                    <div className="rounded-2xl bg-white p-4">
                      <h4 className="mb-2 text-xs font-black text-[#0f2b46]">فحص الملفات الثقيلة داخل قاعدة البيانات</h4>
                      <div className="grid gap-2 md:grid-cols-2">
                        {storageReport.samples.heavyDbFiles.map((item) => (
                          <div key={item.key} className={`rounded-xl p-3 text-xs font-bold leading-6 ${item.status === 'SAFE' ? 'bg-emerald-50 text-emerald-700' : item.status === 'HIGH_RISK' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'}`}>
                            <b>{item.label}</b><br />
                            السجلات: {item.rows} · الحجم التقريبي: {Math.round(item.approxBytes / 1024 / 1024)}MB<br />
                            <span className="text-[11px]">{item.note}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="rounded-2xl bg-white p-4">
                    <h4 className="mb-2 text-xs font-black text-[#0f2b46]">توصيات التقرير</h4>
                    <div className="grid gap-2 md:grid-cols-2">
                      {storageReport.recommendations.map((r, i) => <p key={i} className="rounded-xl bg-slate-50 p-3 text-xs font-bold leading-6 text-slate-600">• {r}</p>)}
                    </div>
                  </div>

                  {storageReport.samples.suspiciousBooks.length > 0 && (
                    <div className="rounded-2xl bg-white p-4">
                      <h4 className="mb-2 text-xs font-black text-amber-700">نماذج كتب تحتاج مراجعة</h4>
                      <div className="space-y-2">
                        {storageReport.samples.suspiciousBooks.slice(0, 5).map((b) => (
                          <p key={b.id} className="rounded-xl bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-800">
                            {b.title} — {b.program || 'بدون برنامج'} — المزود: {b.storageProvider || 'غير محدد'} — مفتاح التخزين: {b.storageKey ? 'موجود' : 'غير موجود'}
                          </p>
                        ))}
                      </div>
                    </div>
                  )}

                  <p className="rounded-xl bg-blue-50 p-3 text-[11px] font-bold leading-6 text-blue-700">{storageReport.storageConfig.note}</p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </section>
      <section aria-label="عناوين أبحاث التخرج">
        <button type="button" id="quality-ws-thesis-header" aria-expanded={activeWorkspace === 'thesis'} aria-controls="quality-ws-thesis" onClick={() => toggleWorkspace('thesis')} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#0f2b46]/10 bg-white px-4 py-3 text-right shadow-sm">
          <span>
            <span className="block text-sm font-black text-[#0f2b46]">عناوين أبحاث التخرج</span>
            <span className="mt-0.5 block text-[11px] font-bold text-slate-500">إضافة وتوليد ومراجعة عناوين وطلبات الطلاب</span>
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${activeWorkspace === 'thesis' ? 'rotate-180' : ''}`} />
        </button>
        <div id="quality-ws-thesis" role="region" aria-labelledby="quality-ws-thesis-header" hidden={activeWorkspace !== 'thesis'} className="mt-3 space-y-5">
          <Card className="border-[#c9a227]/30 bg-[#fffaf0]">
            <CardContent className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-black text-[#0f2b46]">إدارة عناوين بحث التخرج</h3>
                  <p className="mt-1 text-[11px] font-bold leading-6 text-slate-600">
                    أضف عناوين يدوية أو ولّد مقترحات بالذكاء حسب البرنامج والكتب والوحدات. الطالب يختار أو يقترح، والاعتماد يبقى للإدارة/المشرف.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => openThesisTopicDialog('manual')} className="bg-white text-xs font-black">إضافة عنوان يدوي</Button>
                  <Button size="sm" onClick={() => openThesisTopicDialog('generate')} className="bg-[#0f2b46] text-xs font-black text-[#f5f0e1] hover:bg-[#183c5f]">توليد عناوين بالذكاء</Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>

      <Dialog open={dailyTasksOpen} onOpenChange={setDailyTasksOpen}>
        <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto p-4 sm:max-w-5xl sm:p-6" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">مهام الإدارة اليوم</DialogTitle>
            <DialogDescription>قائمة تشغيل يومية لما يحتاج متابعة فعلية: طلبات، دفعات، واجبات، أبحاث، وطلاب لديهم مشاكل.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="rounded-2xl bg-[#fffaf0] px-4 py-3 text-sm font-black text-[#0f2b46]">
                إجمالي المهام المفتوحة: {dailyTasks?.total ?? 0}
              </div>
              <Button onClick={loadDailyTasks} disabled={dailyTasksLoading} className="bg-[#0f2b46] font-black text-[#f5f0e1]">
                {dailyTasksLoading ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <RefreshCw className="ml-1 h-4 w-4" />}
                تحديث المهام
              </Button>
            </div>
            {dailyTasksLoading ? (
              <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">جاري تحميل مهام الإدارة...</div>
            ) : dailyTasks?.groups?.length ? (
              <div className="grid gap-3 lg:grid-cols-2">
                {dailyTasks.groups.map((group: any) => (
                  <div key={group.key} className="rounded-2xl border border-slate-100 bg-white p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-sm font-black text-[#0f2b46]">{group.title}</h4>
                      <Badge className={group.count ? 'bg-amber-100 text-amber-700 hover:bg-amber-100' : 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100'}>{group.count}</Badge>
                    </div>
                    <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                      {group.items?.length ? group.items.slice(0, 8).map((item: any) => (
                        <div key={item.id} className="rounded-xl bg-slate-50 p-3 text-xs font-bold leading-5 text-slate-600">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-black text-[#0f2b46]">{item.title}</span>
                            <span className="rounded-full bg-white px-2 py-1 text-[10px] font-black text-[#a8841a]">{item.status || '-'}</span>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-500">{item.subtitle || '-'}</p>
                        </div>
                      )) : <div className="rounded-xl bg-emerald-50 p-4 text-center text-xs font-bold text-emerald-700">لا توجد مهام في هذا القسم.</div>}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">اضغط تحديث المهام للتحميل.</div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={launchHealthOpen} onOpenChange={setLaunchHealthOpen}>
        <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto p-4 sm:max-w-5xl sm:p-6" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">مراقبة جاهزية الإطلاق</DialogTitle>
            <DialogDescription>لوحة فحص سريعة للبيئة، المحتوى، البريد، آخر العمليات، والتحذيرات الحرجة قبل استقبال أعداد كبيرة من الطلاب.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex flex-wrap justify-end gap-2">
              <Button onClick={exportLaunchHealthReport} disabled={!launchHealth} variant="outline" className="border-[#c9a227]/40 font-black text-[#a8841a]">
                تصدير تقرير JSON
              </Button>
              <Button onClick={loadLaunchHealth} disabled={launchHealthLoading} className="bg-[#0f2b46] font-black text-[#f5f0e1]">
                {launchHealthLoading ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <RefreshCw className="ml-1 h-4 w-4" />}
                تحديث مراقبة الإطلاق
              </Button>
            </div>
            {launchHealthLoading ? (
              <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">جاري فحص جاهزية الإطلاق...</div>
            ) : launchHealth ? (
              <>
                <div className={`rounded-2xl p-5 ${launchHealth.level === 'READY' ? 'bg-emerald-50' : launchHealth.level === 'NEEDS_ATTENTION' ? 'bg-amber-50' : 'bg-red-50'}`}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-black text-slate-500">مؤشر الجاهزية</p>
                      <h3 className={`text-3xl font-black ${launchHealth.level === 'READY' ? 'text-emerald-700' : launchHealth.level === 'NEEDS_ATTENTION' ? 'text-amber-700' : 'text-red-700'}`}>{launchHealth.score}%</h3>
                    </div>
                    <Badge className={launchHealth.level === 'READY' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : launchHealth.level === 'NEEDS_ATTENTION' ? 'bg-amber-100 text-amber-700 hover:bg-amber-100' : 'bg-red-100 text-red-700 hover:bg-red-100'}>
                      {launchHealth.level === 'READY' ? 'جاهز غالبًا' : launchHealth.level === 'NEEDS_ATTENTION' ? 'يحتاج انتباه' : 'غير جاهز'}
                    </Badge>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {[
                    ['قاعدة البيانات', launchHealth.env?.database],
                    ['Cloudflare R2', launchHealth.env?.r2],
                    ['Gemini AI', launchHealth.env?.gemini],
                    ['البريد Resend', launchHealth.env?.resend],
                    ['DB Push', launchHealth.env?.dbPushEnabled ? false : true],
                    ['DB Setup', launchHealth.env?.dbSetupEnabled ? false : true],
                    ['Create Admin', launchHealth.env?.createAdminEnabled ? false : true],
                    ['برامج مفتوحة', (launchHealth.counts?.openPrograms || 0) > 0],
                  ].map(([label, ok]: any) => (
                    <div key={label} className="rounded-2xl border border-slate-100 bg-white p-4 text-center">
                      <p className="text-xs font-black text-slate-500">{label}</p>
                      <p className={`mt-1 text-sm font-black ${ok ? 'text-emerald-700' : 'text-red-700'}`}>{ok ? 'سليم' : 'يحتاج ضبط'}</p>
                    </div>
                  ))}
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  {[
                    ['الطلاب', launchHealth.counts?.students || 0],
                    ['التسجيلات النشطة', launchHealth.counts?.activeEnrollments || 0],
                    ['البرامج', launchHealth.counts?.programs || 0],
                    ['الكتب', launchHealth.counts?.books || 0],
                    ['الاختبارات', launchHealth.counts?.programExams || 0],
                    ['الواجبات', launchHealth.counts?.assignments || 0],
                    ['عناوين البحث', launchHealth.counts?.thesisTopics || 0],
                    ['الأبحاث', launchHealth.counts?.thesisSubmissions || 0],
                    ['المدفوعات', launchHealth.counts?.paidPayments || 0],
                    ['الشهادات', launchHealth.counts?.certificates || 0],
                  ].map(([label, value]: any) => (
                    <div key={label} className="rounded-2xl bg-white p-4 text-center text-xs font-black text-slate-600">
                      {label}<br /><span className="text-lg text-[#0f2b46]">{value}</span>
                    </div>
                  ))}
                </div>

                {launchHealth.actionItems?.length ? (
                  <div className="rounded-2xl bg-red-50 p-4 text-xs font-bold leading-6 text-red-800">
                    <p className="mb-2 font-black text-[#0f2b46]">أولويات الإصلاح قبل الإطلاق</p>
                    <div className="space-y-2">
                      {launchHealth.actionItems.map((item: any, index: number) => (
                        <div key={`${item.group}-${item.item}-${index}`} className="rounded-xl bg-white/80 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-black text-[#0f2b46]">{item.group} · {item.item}</span>
                            <Badge className={item.severity === 'CRITICAL' ? 'bg-red-100 text-red-700 hover:bg-red-100' : item.severity === 'HIGH' ? 'bg-orange-100 text-orange-700 hover:bg-orange-100' : item.severity === 'MEDIUM' ? 'bg-amber-100 text-amber-700 hover:bg-amber-100' : 'bg-slate-100 text-slate-600 hover:bg-slate-100'}>{item.severity}</Badge>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-600">{item.action}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {launchHealth.launchScenarios?.length ? (
                  <div className="rounded-2xl border border-slate-100 bg-white p-4">
                    <h4 className="mb-3 text-sm font-black text-[#0f2b46]">سيناريوهات الإطلاق العملية</h4>
                    <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-3">
                      {launchHealth.launchScenarios.map((scenario: any) => (
                        <div key={scenario.name} className="rounded-xl bg-slate-50 p-3 text-xs font-bold leading-5 text-slate-600">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-black text-[#0f2b46]">{scenario.name}</span>
                            <Badge className={scenario.status === 'READY' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : scenario.status === 'DANGER' || scenario.status === 'BLOCKED' ? 'bg-red-100 text-red-700 hover:bg-red-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>{scenario.status}</Badge>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-500">{scenario.note}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {launchHealth.warnings?.length ? (
                  <div className="rounded-2xl bg-amber-50 p-4 text-xs font-bold leading-6 text-amber-800">
                    <p className="mb-2 font-black text-[#0f2b46]">تحذيرات قبل الإطلاق</p>
                    {launchHealth.warnings.map((warning: string, index: number) => <div key={index}>• {warning}</div>)}
                  </div>
                ) : (
                  <div className="rounded-2xl bg-emerald-50 p-4 text-xs font-bold leading-6 text-emerald-700">لا توجد تحذيرات إطلاق حالية.</div>
                )}

                <div className="grid gap-3 lg:grid-cols-2">
                  <div className="rounded-2xl border border-slate-100 bg-white p-4">
                    <h4 className="mb-3 text-sm font-black text-[#0f2b46]">آخر رسائل البريد</h4>
                    <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {launchHealth.recentEmails?.length ? launchHealth.recentEmails.map((log: any) => (
                        <div key={log.id} className="rounded-xl bg-slate-50 p-3 text-xs font-bold leading-5 text-slate-600">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-black text-[#0f2b46]">{log.subject}</span>
                            <Badge className={log.status === 'SENT' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : log.status === 'FAILED' ? 'bg-red-100 text-red-700 hover:bg-red-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>{log.status}</Badge>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-500">{log.event || 'غير محدد'} · {log.to}</p>
                        </div>
                      )) : <div className="rounded-xl bg-slate-50 p-4 text-center text-xs font-bold text-slate-500">لا توجد سجلات بريد.</div>}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-100 bg-white p-4">
                    <h4 className="mb-3 text-sm font-black text-[#0f2b46]">آخر العمليات الإدارية</h4>
                    <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {launchHealth.recentAudits?.length ? launchHealth.recentAudits.map((log: any) => (
                        <div key={log.id} className="rounded-xl bg-slate-50 p-3 text-xs font-bold leading-5 text-slate-600">
                          <p className="font-black text-[#0f2b46]">{log.action} · {log.entity}</p>
                          <p className="mt-1 text-[11px] text-slate-500">{log.actorName || 'النظام'} · {log.details || '-'}</p>
                        </div>
                      )) : <div className="rounded-xl bg-slate-50 p-4 text-center text-xs font-bold text-slate-500">لا توجد عمليات حديثة.</div>}
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">اضغط تحديث مراقبة الإطلاق للتحميل.</div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={mailStatusOpen} onOpenChange={setMailStatusOpen}>
        <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto p-4 sm:max-w-4xl sm:p-6" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">حالة البريد والتنبيهات</DialogTitle>
            <DialogDescription>تعرض هذه النافذة جاهزية SMTP / Resend وآخر رسائل البريد المسجلة في النظام.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex justify-end">
              <Button onClick={loadMailStatus} disabled={mailStatusLoading} className="bg-[#0f2b46] font-black text-[#f5f0e1]">
                {mailStatusLoading ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <RefreshCw className="ml-1 h-4 w-4" />}
                تحديث حالة البريد
              </Button>
            </div>

            {mailStatusLoading ? (
              <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">جاري تحميل حالة البريد...</div>
            ) : mailStatus ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-2xl border border-slate-100 bg-white p-4 text-center">
                    <p className="text-xs font-black text-slate-500">SMTP</p>
                    <p className={`mt-1 text-sm font-black ${mailStatus.config?.smtpConfigured ? 'text-emerald-700' : 'text-amber-700'}`}>{mailStatus.config?.smtpConfigured ? 'مفعّل' : 'غير مفعّل'}</p>
                  </div>
                  <div className="rounded-2xl border border-slate-100 bg-white p-4 text-center">
                    <p className="text-xs font-black text-slate-500">Resend</p>
                    <p className={`mt-1 text-sm font-black ${mailStatus.config?.resendEnabled ? 'text-emerald-700' : 'text-amber-700'}`}>{mailStatus.config?.resendEnabled ? 'مفعّل' : 'غير مفعّل'}</p>
                  </div>
                  <div className="rounded-2xl border border-slate-100 bg-white p-4 text-center">
                    <p className="text-xs font-black text-slate-500">مرسلة</p>
                    <p className="mt-1 text-lg font-black text-[#0f2b46]">{mailStatus.stats?.sent || 0}</p>
                  </div>
                  <div className="rounded-2xl border border-slate-100 bg-white p-4 text-center">
                    <p className="text-xs font-black text-slate-500">فاشلة / متخطاة</p>
                    <p className="mt-1 text-lg font-black text-[#0f2b46]">{(mailStatus.stats?.failed || 0) + (mailStatus.stats?.skipped || 0)}</p>
                  </div>
                </div>

                <div className="rounded-2xl bg-slate-50 p-4 text-xs font-bold leading-6 text-slate-600">
                  <p><b>المرسل:</b> {mailStatus.config?.mailFrom || 'غير محدد'}</p>
                  <p><b>مفتاح Resend:</b> {mailStatus.config?.resendKey || 'غير موجود'}</p>
                </div>

                <div className="rounded-2xl border border-sky-100 bg-sky-50 p-4">
                  <h4 className="mb-2 text-sm font-black text-[#0f2b46]">إرسال رسالة اختبار</h4>
                  <div className="grid gap-2 md:grid-cols-[1fr_160px]">
                    <input
                      value={mailTestEmail}
                      onChange={(e) => setMailTestEmail(e.target.value)}
                      className="h-11 rounded-xl border border-sky-100 bg-white px-3 text-sm font-bold text-[#0f2b46]"
                      placeholder="اكتب بريدك لتجربة الإرسال"
                    />
                    <Button onClick={sendMailTest} disabled={mailTestSending} className="h-11 bg-sky-700 font-black text-white hover:bg-sky-800">
                      {mailTestSending ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : null}
                      إرسال اختبار
                    </Button>
                  </div>
                  <p className="mt-2 text-[11px] font-bold leading-5 text-sky-700">ستظهر نتيجة الرسالة في سجل البريد أسفل هذه النافذة.</p>
                </div>

                {mailStatus.warnings?.length ? (
                  <div className="rounded-2xl bg-amber-50 p-4 text-xs font-bold leading-6 text-amber-700">
                    {mailStatus.warnings.map((warning: string, index: number) => <div key={index}>• {warning}</div>)}
                  </div>
                ) : (
                  <div className="rounded-2xl bg-emerald-50 p-4 text-xs font-bold leading-6 text-emerald-700">لا توجد تحذيرات بريد حالية.</div>
                )}

                <div className="rounded-2xl border border-slate-100 bg-white p-4">
                  <h4 className="mb-3 text-sm font-black text-[#0f2b46]">آخر رسائل البريد</h4>
                  <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                    {mailStatus.recent?.length ? mailStatus.recent.map((log: any) => (
                      <div key={log.id} className="rounded-xl bg-slate-50 p-3 text-xs font-bold leading-5 text-slate-600">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-black text-[#0f2b46]">{log.subject}</span>
                          <Badge className={log.status === 'SENT' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : log.status === 'FAILED' ? 'bg-red-100 text-red-700 hover:bg-red-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>{log.status}</Badge>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500">إلى: {log.to} · الحدث: {log.event || 'غير محدد'}</p>
                        {log.error ? <p className="mt-1 text-[11px] text-red-600">{log.error}</p> : null}
                      </div>
                    )) : <div className="rounded-xl bg-slate-50 p-4 text-center text-xs font-bold text-slate-500">لا توجد سجلات بريد بعد.</div>}
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">اضغط تحديث حالة البريد للتحميل.</div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={studentPreviewOpen} onOpenChange={setStudentPreviewOpen}>
        <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto p-4 sm:max-w-5xl sm:p-6" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">معاينة تجربة الطالب</DialogTitle>
            <DialogDescription>معاينة قراءة فقط لما سيظهر للطالب في البرنامج، بدون إنشاء طالب أو تسجيل أو بيانات تجريبية.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-2 md:grid-cols-[1fr_120px]">
              <select
                value={studentPreviewProgramId}
                onChange={(e) => {
                  setStudentPreviewProgramId(e.target.value)
                  void loadStudentPreview(e.target.value)
                }}
                className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-[#0f2b46]"
              >
                {studentPreviewPrograms.map((p) => <option key={p.id} value={p.id}>{p.titleAr}</option>)}
              </select>
              <Button onClick={() => loadStudentPreview()} disabled={studentPreviewLoading} className="h-11 bg-[#0f2b46] font-black text-[#f5f0e1]">
                {studentPreviewLoading ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : null}
                تحديث
              </Button>
            </div>

            {studentPreviewLoading ? (
              <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">جاري بناء معاينة الطالب...</div>
            ) : studentPreview ? (
              <div className="space-y-4">
                <div className="rounded-2xl border border-[#c9a227]/30 bg-[#fffaf0] p-4">
                  <h3 className="text-base font-black text-[#0f2b46]">{studentPreview.program.titleAr}</h3>
                  <p className="mt-1 text-xs font-bold leading-6 text-slate-600">{studentPreview.program.description || 'لا يوجد وصف مختصر لهذا البرنامج.'}</p>
                  <div className="mt-3 grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
                    <div className="rounded-xl bg-white p-3 text-center text-xs font-black text-slate-600">الكتب<br /><span className="text-lg text-[#0f2b46]">{studentPreview.counts.books}</span></div>
                    <div className="rounded-xl bg-white p-3 text-center text-xs font-black text-slate-600">الوحدات<br /><span className="text-lg text-[#0f2b46]">{studentPreview.counts.units}</span></div>
                    <div className="rounded-xl bg-white p-3 text-center text-xs font-black text-slate-600">بنك المعرفة<br /><span className="text-lg text-[#0f2b46]">{studentPreview.counts.knowledgeItems}</span></div>
                    <div className="rounded-xl bg-white p-3 text-center text-xs font-black text-slate-600">الاختبارات<br /><span className="text-lg text-[#0f2b46]">{studentPreview.counts.readyProgramExams}</span></div>
                    <div className="rounded-xl bg-white p-3 text-center text-xs font-black text-slate-600">الواجبات<br /><span className="text-lg text-[#0f2b46]">{studentPreview.counts.publishedAssignments}</span></div>
                    <div className="rounded-xl bg-white p-3 text-center text-xs font-black text-slate-600">عناوين البحث<br /><span className="text-lg text-[#0f2b46]">{studentPreview.counts.thesisTopics}</span></div>
                  </div>
                </div>

                {studentPreview.warnings?.length ? (
                  <div className="rounded-2xl bg-amber-50 p-4 text-xs font-bold leading-6 text-amber-700">
                    {studentPreview.warnings.map((w: string, i: number) => <div key={i}>• {w}</div>)}
                  </div>
                ) : null}

                <div className="grid gap-3 lg:grid-cols-2">
                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <h4 className="mb-2 text-sm font-black text-[#0f2b46]">ما سيراه الطالب في الكتب</h4>
                    <div className="max-h-56 space-y-2 overflow-y-auto">
                      {studentPreview.program.books?.length ? studentPreview.program.books.map((b: any) => (
                        <div key={b.id} className="rounded-xl bg-slate-50 p-3 text-xs font-bold leading-5 text-slate-600">
                          <b className="text-[#0f2b46]">{b.title}</b><br />الفصل: {b.semester || '-'} · التخزين: {b.storageProvider || 'غير محدد'}
                        </div>
                      )) : <p className="text-xs font-bold text-slate-500">لا توجد كتب.</p>}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <h4 className="mb-2 text-sm font-black text-[#0f2b46]">ما سيراه الطالب في الوحدات</h4>
                    <div className="max-h-56 space-y-2 overflow-y-auto">
                      {studentPreview.program.units?.length ? studentPreview.program.units.map((u: any) => (
                        <div key={u.id} className="rounded-xl bg-slate-50 p-3 text-xs font-bold leading-5 text-slate-600">
                          <b className="text-[#0f2b46]">{u.title}</b><br />الفصل: {u.semester || '-'} · {u.objectives ? 'الأهداف موجودة' : 'الأهداف غير مكتملة'}
                        </div>
                      )) : <p className="text-xs font-bold text-slate-500">لا توجد وحدات.</p>}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <h4 className="mb-2 text-sm font-black text-[#0f2b46]">الاختبارات والواجبات الظاهرة</h4>
                    <div className="max-h-56 space-y-2 overflow-y-auto">
                      {[...(studentPreview.program.programExams || []), ...(studentPreview.program.assignments || [])].length ? (
                        <>
                          {studentPreview.program.programExams?.map((e: any) => <div key={`e-${e.id}`} className="rounded-xl bg-slate-50 p-3 text-xs font-bold text-slate-600">اختبار: <b>{e.title}</b> · الأسئلة: {e._count?.questions || 0}</div>)}
                          {studentPreview.program.assignments?.map((a: any) => <div key={`a-${a.id}`} className="rounded-xl bg-slate-50 p-3 text-xs font-bold text-slate-600">واجب: <b>{a.title}</b></div>)}
                        </>
                      ) : <p className="text-xs font-bold text-slate-500">لا توجد اختبارات أو واجبات منشورة.</p>}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <h4 className="mb-2 text-sm font-black text-[#0f2b46]">عناوين بحث التخرج المعتمدة</h4>
                    <div className="max-h-56 space-y-2 overflow-y-auto">
                      {studentPreview.thesisTopics?.length ? studentPreview.thesisTopics.map((t: any) => (
                        <div key={t.id} className="rounded-xl bg-slate-50 p-3 text-xs font-bold leading-5 text-slate-600"><b className="text-[#0f2b46]">{t.title}</b>{t.description ? <><br />{t.description}</> : null}</div>
                      )) : <p className="text-xs font-bold text-slate-500">لا توجد عناوين معتمدة بعد.</p>}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">لا توجد برامج متاحة للمعاينة.</div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={studentsOpen} onOpenChange={setStudentsOpen}>
        <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto p-4 sm:max-w-5xl sm:p-6" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">إدارة الطلاب</DialogTitle>
            <DialogDescription>بحث وتعطيل وتفعيل وأرشفة الطلاب، مع حذف آمن للطلاب التجريبيين فقط إذا لم يكن لديهم سجلات حقيقية.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-[1fr_150px_180px_150px_180px_110px]">
              <input value={studentSearch} onChange={(e) => setStudentSearch(e.target.value)} className="h-11 rounded-xl border border-slate-200 px-3 text-sm font-bold" placeholder="بحث بالاسم أو البريد أو الدولة" />
              <select value={studentStatus} onChange={(e) => setStudentStatus(e.target.value)} className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold">
                <option value="ALL">كل الحالات</option>
                <option value="ACTIVE">نشط</option>
                <option value="DISABLED">معطل</option>
                <option value="ARCHIVED">مؤرشف</option>
              </select>
              <select value={studentProgramFilter} onChange={(e) => setStudentProgramFilter(e.target.value)} className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold">
                <option value="ALL">كل البرامج</option>
                {thesisProgramOptions.map((p) => <option key={p.id} value={p.id}>{p.titleAr}</option>)}
              </select>
              <select value={studentPaymentFilter} onChange={(e) => setStudentPaymentFilter(e.target.value)} className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold">
                <option value="ALL">كل الدفعات</option>
                <option value="PAID">مدفوع</option>
                <option value="PENDING">بانتظار الدفع</option>
                <option value="FAILED">فاشل</option>
                <option value="REFUNDED">مسترد</option>
              </select>
              <select value={studentThesisFilter} onChange={(e) => setStudentThesisFilter(e.target.value)} className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold">
                <option value="ALL">كل مراحل البحث</option>
                <option value="PLAN_SUBMITTED">خطة قيد المراجعة</option>
                <option value="PLAN_NEEDS_REVISION">خطة تحتاج تعديل</option>
                <option value="PLAN_APPROVED">خطة معتمدة</option>
                <option value="SUBMITTED">بحث نهائي قيد المراجعة</option>
                <option value="FINAL_NEEDS_REVISION">بحث نهائي يحتاج تعديل</option>
                <option value="SCHEDULED">مناقشة مجدولة</option>
                <option value="RESULT_APPROVED">نتيجة معتمدة</option>
              </select>
              <Button onClick={() => loadStudents()} disabled={studentsLoading} className="h-11 bg-[#0f2b46] font-black text-[#f5f0e1]">
                {studentsLoading ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : null} بحث
              </Button>
            </div>
            <div className="flex flex-wrap justify-between gap-2 rounded-2xl bg-slate-50 p-3 text-xs font-bold text-slate-500">
              <span>النتائج الحالية: {students.length} طالب</span>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={resetStudentFilters} disabled={studentsLoading} className="h-8 text-[11px] font-black">مسح الفلاتر</Button>
                <Button size="sm" variant="outline" onClick={exportStudentsList} disabled={!students.length} className="h-8 text-[11px] font-black">تصدير القائمة JSON</Button>
              </div>
            </div>

            {selectedStudent ? (
              <div className="rounded-2xl border border-[#c9a227]/30 bg-[#fffaf0] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-black text-[#0f2b46]">ملف الطالب: {selectedStudent.name || 'طالب'}</h4>
                    <p className="mt-1 text-[11px] font-bold text-slate-600">{selectedStudent.email} · الحالة: {selectedStudent.status === 'DISABLED' ? 'معطل' : selectedStudent.status === 'ARCHIVED' ? 'مؤرشف' : 'نشط'}</p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {selectedStudent.status !== 'ACTIVE' ? <Button size="sm" disabled={studentBusyId === selectedStudent.id} onClick={() => updateStudentAction(selectedStudent.id, 'setStatus', { status: 'ACTIVE' })} className="bg-emerald-600 text-xs font-black text-white hover:bg-emerald-700">تفعيل</Button> : null}
                    {selectedStudent.status !== 'DISABLED' ? <Button size="sm" variant="outline" disabled={studentBusyId === selectedStudent.id} onClick={() => updateStudentAction(selectedStudent.id, 'setStatus', { status: 'DISABLED' })} className="text-xs font-black">تعطيل</Button> : null}
                    {selectedStudent.status !== 'ARCHIVED' ? <Button size="sm" variant="outline" disabled={studentBusyId === selectedStudent.id} onClick={() => updateStudentAction(selectedStudent.id, 'setStatus', { status: 'ARCHIVED' })} className="text-xs font-black">أرشفة</Button> : null}
                    <Button size="sm" variant="outline" disabled={studentBusyId === selectedStudent.id} onClick={exportSelectedStudent} className="border-[#c9a227]/40 text-xs font-black text-[#a8841a]">تصدير JSON</Button>
                    <Button size="sm" variant="outline" disabled={studentBusyId === selectedStudent.id} onClick={async () => {
                      if (await confirmAction({ title: 'حذف آمن للطالب', description: 'سيتم حذف الطالب فقط إذا لم يكن لديه سجلات حقيقية.', confirmLabel: 'متابعة الحذف الآمن', tone: 'danger' })) updateStudentAction(selectedStudent.id, 'safeDelete').then(() => setSelectedStudent(null))
                    }} className="border-red-200 text-xs font-black text-red-700">حذف آمن</Button>
                    <Button size="sm" variant="outline" onClick={() => setSelectedStudent(null)} className="text-xs font-black">إغلاق التفاصيل</Button>
                  </div>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-xl bg-white p-3 text-center text-xs font-black text-slate-600">التسجيلات<br /><span className="text-lg text-[#0f2b46]">{selectedStudent.enrollments?.length || 0}</span></div>
                  <div className="rounded-xl bg-white p-3 text-center text-xs font-black text-slate-600">المدفوعات<br /><span className="text-lg text-[#0f2b46]">{selectedStudent.payments?.length || 0}</span></div>
                  <div className="rounded-xl bg-white p-3 text-center text-xs font-black text-slate-600">الاختبارات<br /><span className="text-lg text-[#0f2b46]">{(selectedStudent.examAttempts?.length || 0) + (selectedStudent.programExamAttempts?.length || 0)}</span></div>
                  <div className="rounded-xl bg-white p-3 text-center text-xs font-black text-slate-600">الشهادات<br /><span className="text-lg text-[#0f2b46]">{selectedStudent.certificates?.length || 0}</span></div>
                </div>
                <div className="mt-3 grid gap-3 lg:grid-cols-2">
                  <div className="rounded-xl bg-white p-3">
                    <p className="mb-2 text-xs font-black text-[#0f2b46]">آخر التسجيلات والمدفوعات</p>
                    <div className="max-h-44 space-y-2 overflow-y-auto">
                      {selectedStudent.enrollments?.length ? selectedStudent.enrollments.map((e: any) => <div key={e.id} className="rounded-lg bg-slate-50 p-2 text-[11px] font-bold text-slate-600">{e.program?.titleAr || 'برنامج'} · {e.status} · مدفوعات: {e.payments?.length || 0}</div>) : <p className="text-[11px] font-bold text-slate-400">لا توجد تسجيلات.</p>}
                      {selectedStudent.payments?.slice(0, 6).map((p: any) => <div key={p.id} className="rounded-lg bg-slate-50 p-2 text-[11px] font-bold text-slate-600">فاتورة: {p.invoiceNo || '-'} · {p.status} · {p.amount}</div>)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-white p-3">
                    <p className="mb-2 text-xs font-black text-[#0f2b46]">آخر النشاط الأكاديمي</p>
                    <div className="max-h-44 space-y-2 overflow-y-auto">
                      {selectedStudent.programExamAttempts?.slice(0, 5).map((a: any) => <div key={a.id} className="rounded-lg bg-slate-50 p-2 text-[11px] font-bold text-slate-600">اختبار: {a.exam?.title || '-'} · {a.score ?? '-'} · {a.status}</div>)}
                      {selectedStudent.assignmentSubmissions?.slice(0, 5).map((s: any) => <div key={s.id} className="rounded-lg bg-slate-50 p-2 text-[11px] font-bold text-slate-600">واجب: {s.assignment?.title || '-'} · {s.score ?? '-'} · {s.status}</div>)}
                      {selectedStudent.theses?.slice(0, 3).map((t: any) => <div key={t.id} className="rounded-lg bg-slate-50 p-2 text-[11px] font-bold text-slate-600">بحث: {t.title || '-'} · {t.status}</div>)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-white p-3">
                    <p className="mb-2 text-xs font-black text-[#0f2b46]">طلبات الالتحاق</p>
                    <div className="max-h-44 space-y-2 overflow-y-auto">
                      {selectedStudent.ownedAdmissions?.length ? selectedStudent.ownedAdmissions.map((a: any) => <div key={a.id} className="rounded-lg bg-slate-50 p-2 text-[11px] font-bold text-slate-600">{a.programRef?.titleAr || a.program || 'طلب'} · {a.status} · {a.reference || '-'}</div>) : <p className="text-[11px] font-bold text-slate-400">لا توجد طلبات التحاق.</p>}
                    </div>
                  </div>
                  <div className="rounded-xl bg-white p-3">
                    <p className="mb-2 text-xs font-black text-[#0f2b46]">عناوين البحث والشهادات</p>
                    <div className="max-h-44 space-y-2 overflow-y-auto">
                      {selectedStudent.thesisTopicRequests?.slice(0, 5).map((r: any) => <div key={r.id} className="rounded-lg bg-slate-50 p-2 text-[11px] font-bold text-slate-600">عنوان بحث: {r.topic?.title || r.proposedTitle || '-'} · {r.status}</div>)}
                      {selectedStudent.certificates?.slice(0, 5).map((c: any) => <div key={c.id} className="rounded-lg bg-slate-50 p-2 text-[11px] font-bold text-slate-600">شهادة: {c.program || '-'} · {c.serial || '-'} · {c.valid ? 'صالحة' : 'ملغاة'}</div>)}
                      {!selectedStudent.thesisTopicRequests?.length && !selectedStudent.certificates?.length ? <p className="text-[11px] font-bold text-slate-400">لا توجد عناوين بحث أو شهادات.</p> : null}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="max-h-[62dvh] space-y-3 overflow-y-auto pr-1">
              {studentsLoading ? (
                <div className="rounded-2xl bg-slate-50 p-6 text-center text-xs font-bold text-slate-500">جاري تحميل الطلاب...</div>
              ) : students.length === 0 ? (
                <div className="rounded-2xl bg-slate-50 p-6 text-center text-xs font-bold text-slate-500">لا يوجد طلاب مطابقون للبحث الحالي.</div>
              ) : students.map((s: any) => (
                <div key={s.id} className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h4 className="text-sm font-black text-[#0f2b46]">{s.name || 'طالب'} <span className="text-xs text-slate-400">({s.email})</span></h4>
                      <p className="mt-1 text-[11px] font-bold text-slate-500">الحالة: {s.status === 'DISABLED' ? 'معطل' : s.status === 'ARCHIVED' ? 'مؤرشف' : 'نشط'} · الدولة: {s.country || 'غير محددة'} · التسجيلات: {s.enrollments?.length || 0}</p>
                      <p className="mt-1 text-[11px] font-bold text-slate-500">محاولات: {s._count?.examAttempts || 0} · واجبات: {s._count?.assignmentSubmissions || 0} · طلبات بحث: {s._count?.thesisTopicRequests || 0}</p>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <Button size="sm" variant="outline" disabled={studentBusyId === s.id} onClick={() => loadStudentDetails(s.id)} className="text-xs font-black">تفاصيل</Button>
                      {s.status !== 'ACTIVE' ? <Button size="sm" disabled={studentBusyId === s.id} onClick={() => updateStudentAction(s.id, 'setStatus', { status: 'ACTIVE' })} className="bg-emerald-600 text-xs font-black text-white">تفعيل</Button> : null}
                      {s.status !== 'DISABLED' ? <Button size="sm" variant="outline" disabled={studentBusyId === s.id} onClick={() => updateStudentAction(s.id, 'setStatus', { status: 'DISABLED' })} className="text-xs font-black">تعطيل</Button> : null}
                      {s.status !== 'ARCHIVED' ? <Button size="sm" variant="outline" disabled={studentBusyId === s.id} onClick={() => updateStudentAction(s.id, 'setStatus', { status: 'ARCHIVED' })} className="text-xs font-black">أرشفة</Button> : null}
                      <Button size="sm" variant="outline" disabled={studentBusyId === s.id} onClick={async () => {
                        if (await confirmAction({ title: 'حذف آمن للطالب', description: 'الحذف الآمن يعمل فقط للطالب التجريبي بلا مدفوعات أو شهادات أو سجلات أكاديمية.', confirmLabel: 'متابعة الحذف الآمن', tone: 'danger' })) await updateStudentAction(s.id, 'safeDelete')
                      }} className="border-red-200 text-xs font-black text-red-700">حذف آمن</Button>
                    </div>
                  </div>
                  {s.enrollments?.length ? (
                    <div className="mt-3 space-y-2">
                      {s.enrollments.map((e: any) => (
                        <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-2 text-[11px] font-bold text-slate-600">
                          <span>{e.program?.titleAr || 'برنامج'} · {e.status}</span>
                          <Button size="sm" variant="outline" disabled={studentBusyId === s.id} onClick={async () => {
                            if (await confirmAction({ title: 'إلغاء تسجيل الطالب', description: 'إلغاء التسجيل متاح فقط إذا لا توجد مدفوعات مدفوعة مرتبطة.', confirmLabel: 'إلغاء التسجيل', tone: 'warning' })) await updateStudentAction(s.id, 'cancelEnrollment', { enrollmentId: e.id })
                          }} className="h-7 px-2 text-[10px] font-black">إلغاء التسجيل</Button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={thesisTopicDialogOpen} onOpenChange={setThesisTopicDialogOpen}>
        <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto overflow-x-hidden p-4 sm:max-w-2xl sm:p-6" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">{thesisTopicMode === 'generate' ? 'توليد عناوين بحث التخرج' : 'إضافة عنوان بحث تخرج'}</DialogTitle>
            <DialogDescription>
              اختر البرنامج من القائمة بدل إدخال رقم. تظهر كل البرامج المتاحة، وليس أول 30 برنامج فقط.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-black text-slate-600">البرنامج / التخصص</label>
              <select
                value={thesisProgramId}
                onChange={(e) => {
                  setThesisProgramId(e.target.value)
                  void loadThesisTopics(e.target.value)
                }}
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-[#0f2b46]"
              >
                <option value="">اختر البرنامج</option>
                {thesisProgramOptions.map((program) => (
                  <option key={program.id} value={program.id}>{program.titleAr}</option>
                ))}
              </select>
            </div>
            {thesisTopicMode === 'generate' ? (
              <div>
                <label className="mb-1 block text-xs font-black text-slate-600">عدد العناوين المقترحة</label>
                <input
                  type="number"
                  min={3}
                  max={12}
                  value={thesisGenerateCount}
                  onChange={(e) => setThesisGenerateCount(Math.max(3, Math.min(12, Number(e.target.value || 6))))}
                  className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-[#0f2b46]"
                />
                <div className="mt-2 rounded-xl bg-amber-50 p-3 text-[11px] font-bold leading-6 text-amber-700">
                  سيقترح النظام عناوين حسب وصف البرنامج والكتب والوحدات وبنك المعرفة، وتبقى بحاجة لمراجعة واعتماد قبل ظهورها للطلاب.
                </div>
              </div>
            ) : (
              <>
                <div>
                  <label className="mb-1 block text-xs font-black text-slate-600">عنوان البحث</label>
                  <input
                    value={thesisTopicTitle}
                    onChange={(e) => setThesisTopicTitle(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-[#0f2b46]"
                    placeholder="مثال: أثر التحول الرقمي على كفاءة المؤسسات الصغيرة"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-black text-slate-600">وصف مختصر / مجال البحث</label>
                  <Textarea
                    value={thesisTopicDescription}
                    onChange={(e) => setThesisTopicDescription(e.target.value)}
                    className="min-h-28 text-sm leading-7"
                    placeholder="اكتب الهدف العام أو نطاق البحث..."
                  />
                </div>
              </>
            )}
            <div className="rounded-2xl border border-slate-100 bg-slate-50 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h4 className="text-xs font-black text-[#0f2b46]">العناوين الحالية لهذا البرنامج</h4>
                <Button size="sm" variant="outline" className="h-8 text-[11px] font-black" disabled={!thesisProgramId || thesisTopicLoading} onClick={() => loadThesisTopics()}>
                  {thesisTopicLoading ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                  تحديث
                </Button>
              </div>
              {thesisTopicLoading ? (
                <div className="rounded-xl bg-white p-4 text-center text-xs font-bold text-slate-500">جاري تحميل العناوين...</div>
              ) : thesisTopicList.length ? (
                <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {thesisTopicList.map((topic: any) => (
                    <div key={topic.id} className="rounded-xl border border-slate-100 bg-white p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-black leading-6 text-[#0f2b46]">{topic.title}</p>
                          {topic.description ? <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">{topic.description}</p> : null}
                          <p className="mt-1 text-[11px] font-black text-slate-400">الحالة: {topic.status === 'APPROVED' ? 'معتمد للطلاب' : topic.status === 'NEEDS_REVIEW' ? 'بانتظار مراجعة الإدارة' : topic.status === 'DISABLED' ? 'معطل' : topic.status}</p>
                        </div>
                        <div className="flex shrink-0 gap-1">
                          {topic.status !== 'APPROVED' ? (
                            <Button size="sm" className="h-8 bg-emerald-600 px-2 text-[11px] font-black text-white hover:bg-emerald-700" disabled={thesisTopicBusy} onClick={() => updateThesisTopicStatus(topic.id, 'APPROVED')}>اعتماد</Button>
                          ) : null}
                          {topic.status !== 'DISABLED' ? (
                            <Button size="sm" variant="outline" className="h-8 px-2 text-[11px] font-black" disabled={thesisTopicBusy} onClick={() => updateThesisTopicStatus(topic.id, 'DISABLED')}>تعطيل</Button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl bg-white p-4 text-center text-xs font-bold text-slate-500">لا توجد عناوين لهذا البرنامج بعد.</div>
              )}
            </div>

            <div className="rounded-2xl border border-amber-100 bg-amber-50 p-3">
              <h4 className="mb-2 text-xs font-black text-[#0f2b46]">طلبات الطلاب على عناوين البحث</h4>
              {thesisTopicRequests.length ? (
                <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                  {thesisTopicRequests.map((request: any) => (
                    <div key={request.id} className="rounded-xl bg-white p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-black leading-6 text-[#0f2b46]">{request.proposedTitle}</p>
                          <p className="text-[11px] font-bold leading-5 text-slate-500">الطالب: {request.user?.name || request.user?.email || 'غير محدد'} · الحالة: {request.status === 'APPROVED' ? 'معتمد' : request.status === 'REJECTED' ? 'مرفوض' : request.status === 'NEEDS_REVISION' ? 'يحتاج تعديل' : 'بانتظار الاعتماد'}</p>
                          {request.changeFromThesisId && <p className="text-xs text-amber-800">طلب تغيير بعد رفع النسخة {request.changeFromFileVersion} من «{request.changeFromTitle}». راجع الملف والطلب في لوحة بحث التخرج قبل الاعتماد.</p>}
                          {request.admission?.reference && <p className="text-[11px] font-bold text-slate-600">التسجيل: {request.admission.reference}</p>}
                          {request.mandatoryPolicyRef && <p className="text-xs font-bold text-amber-800">قرار إلزامي: {request.mandatoryPolicyRef}{request.mandatoryRevokedAt ? ' — أُلغي الإلزام: ' + (request.mandatoryRevocationReason || '') : ' — لإلغاء الإلزام راجع لوحة بحث التخرج'}</p>}
                          {request.rationale ? <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">سبب الاختيار: {request.rationale}</p> : null}
                          {request.adminNote ? <p className="mt-1 text-[11px] font-bold leading-5 text-amber-700">ملاحظة الإدارة: {request.adminNote}</p> : null}
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-1">
                          {!request.admissionId && <LegacyThesisTitleScope requestId={request.id} candidates={request.linkCandidates || []} onLinked={loadThesisTopics} disabled={thesisTopicBusy} />}
                          {request.admissionId && !request.changeFromThesisId && request.status === 'PENDING' ? <>
                            <Button size="sm" className="h-8 bg-emerald-600 px-2 text-[11px] font-black text-white hover:bg-emerald-700" disabled={thesisTopicBusy} onClick={() => updateThesisTopicRequestStatus(request.id, 'APPROVED')}>اعتماد</Button>
                            <Button size="sm" variant="outline" className="h-8 px-2 text-[11px] font-black" disabled={thesisTopicBusy} onClick={() => updateThesisTopicRequestStatus(request.id, 'APPROVED', request.proposedTitle)}>اعتماد بعنوان معدل</Button>
                          </> : null}
                          {request.admissionId && (!request.mandatoryPolicyRef || request.mandatoryRevokedAt) && ['PENDING', 'APPROVED'].includes(request.status) && <Button size="sm" variant="outline" className="h-8 px-2 text-[11px] font-black" disabled={thesisTopicBusy} onClick={() => updateThesisTopicRequestStatus(request.id, 'NEEDS_REVISION')}>{request.status === 'APPROVED' ? 'إعادة فتح العنوان' : 'طلب تعديل'}</Button>}
                          {request.admissionId && request.status === 'PENDING' && <Button size="sm" variant="outline" className="h-8 border-red-200 px-2 text-[11px] font-black text-red-700" disabled={thesisTopicBusy} onClick={() => updateThesisTopicRequestStatus(request.id, 'REJECTED')}>رفض</Button>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl bg-white p-4 text-center text-xs font-bold text-slate-500">لا توجد طلبات طلاب على عناوين البحث لهذا البرنامج.</div>
              )}
            </div>

            <div className="sticky bottom-0 -mx-4 flex gap-2 border-t border-slate-100 bg-white/95 p-3 backdrop-blur sm:-mx-6 sm:px-6">
              <Button variant="outline" className="h-11 flex-1" onClick={() => setThesisTopicDialogOpen(false)}>إلغاء</Button>
              <Button className="h-11 flex-1 bg-[#0f2b46] font-black text-[#f5f0e1]" disabled={thesisTopicBusy || !thesisProgramId} onClick={submitThesisTopicAction}>
                {thesisTopicBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null}
                {thesisTopicMode === 'generate' ? 'توليد العناوين' : 'حفظ العنوان'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={catalogImportOpen} onOpenChange={setCatalogImportOpen}>
        <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto overflow-x-hidden p-4 sm:max-w-3xl sm:p-6" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">استيراد نسخة كتالوج البرامج</DialogTitle>
            <DialogDescription>
              الصق محتوى ملف JSON الذي نزلته من زر تنزيل نسخة البرامج. هذا يرجع تفاصيل البرامج فقط ولا يرجع طلاباً أو مدفوعات.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-2xl border border-dashed border-[#c9a227]/50 bg-[#fffaf0] p-3">
              <label className="block text-xs font-black text-[#0f2b46]">اختيار ملف النسخة من الجهاز</label>
              <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">الأفضل اختيار ملف JSON مباشرة بدل لصقه، خصوصًا من الجوال حتى لا تظهر لوحة المفاتيح وتغطي الشاشة.</p>
              <input
                type="file"
                accept=".json,application/json,text/json,text/plain"
                className="mt-3 w-full rounded-xl border border-slate-200 bg-white p-2 text-xs font-bold"
                onChange={async (e) => {
                  const file = e.currentTarget.files?.[0]
                  if (!file) return
                  setCatalogImportText(await file.text())
                  e.currentTarget.value = ''
                }}
              />
            </div>
            <Textarea
              value={catalogImportText}
              onChange={(e) => setCatalogImportText(e.target.value)}
              className="max-h-56 min-h-32 w-full max-w-full overflow-x-auto whitespace-pre-wrap break-all text-xs leading-6 sm:max-h-80 sm:min-h-64"
              dir="ltr"
              placeholder='{ "format": "AACT_PROGRAM_CATALOG_V1", "programs": [...] }'
            />
            <div className="rounded-xl bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-700">
              لا تستخدم الاستيراد إلا بعد التأكد أن الملف صحيح. الاستيراد يحدث تحديثاً/إنشاءً للبرامج حسب slug والـ id، ولا يحذف الطلاب أو الطلبات.
            </div>
            <div className="sticky bottom-0 -mx-4 flex gap-2 border-t border-slate-100 bg-white/95 p-3 backdrop-blur sm:-mx-6 sm:px-6">
              <Button variant="outline" className="h-11 flex-1" onClick={() => setCatalogImportOpen(false)}>إلغاء</Button>
              <Button className="h-11 flex-1 bg-[#0f2b46] font-black text-[#f5f0e1]" disabled={catalogBusy === 'import' || catalogImportText.trim().length < 20} onClick={importProgramCatalog}>
                {catalogBusy === 'import' ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null}
                استيراد الكتالوج
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={questionBankOpen} onOpenChange={setQuestionBankOpen}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">مراجعة بنك الأسئلة المركزي</DialogTitle>
            <DialogDescription>
              {questionBankProgram ? `أسئلة برنامج: ${questionBankProgram.titleAr}` : 'مراجعة الأسئلة المركزية قبل استخدامها في الامتحانات'}
            </DialogDescription>
          </DialogHeader>

          {questionBankBusyId === 'loading' || questionBankBusyId === 'generate' ? (
            <div className="flex h-44 flex-col items-center justify-center gap-3 text-sm font-bold text-slate-500">
              <Loader2 className="h-7 w-7 animate-spin text-[#c9a227]" />
              {questionBankBusyId === 'generate' ? 'جاري توليد أسئلة من بنك المعرفة...' : 'جاري تحميل بنك الأسئلة...'}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-2 sm:grid-cols-4">
                <div className="rounded-xl bg-slate-50 p-3 text-xs font-black text-slate-600">الإجمالي: {questionBankStats?.total || 0}</div>
                <div className="rounded-xl bg-amber-50 p-3 text-xs font-black text-amber-700">بانتظار مراجعة: {questionBankStats?.pending || 0}</div>
                <div className="rounded-xl bg-emerald-50 p-3 text-xs font-black text-emerald-700">معتمدة: {questionBankStats?.approved || 0}</div>
                <div className="rounded-xl bg-red-50 p-3 text-xs font-black text-red-700">مرفوضة: {questionBankStats?.rejected || 0}</div>
              </div>

              <div className="flex flex-wrap gap-2 rounded-2xl bg-slate-50 p-3">
                <Button size="sm" variant="outline" className="text-xs font-black" onClick={() => setManualQuestionOpen(true)}>إضافة سؤال يدوي</Button>
                <Button size="sm" variant="outline" className="text-xs font-black" onClick={() => setImportQuestionsOpen(true)}>استيراد أسئلة</Button>
                <Button size="sm" variant="outline" className="text-xs font-black" disabled={questionBankBusyId === 'exam-load'} onClick={openExamImport}>
                  {questionBankBusyId === 'exam-load' ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                  نسخ من اختبار موجود
                </Button>
                <Button size="sm" variant="outline" className="text-xs font-black" disabled={questionBankBusyId === 'generate'} onClick={() => questionBankProgram && generateQuestionBank(questionBankProgram)}>
                  {questionBankBusyId === 'generate' ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                  توليد أسئلة إضافية من بنك المعرفة
                </Button>
              </div>

              {questionBankItems.length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لا توجد أسئلة في البنك بعد. استخدم زر توليد أسئلة للبنك من لوحة تجهيز المنهج.</p>
              ) : questionBankItems.map((question) => {
                let options: string[] = []
                try { options = question.options ? JSON.parse(question.options) : [] } catch (error) { console.warn('Failed to parse quality tab question options for display.', error) }
                return (
                  <article key={question.id} className="rounded-2xl border border-slate-200 bg-white p-4 text-xs">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap gap-2">
                        <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{question.type}</Badge>
                        <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">{question.difficulty || 'MEDIUM'}</Badge>
                        <Badge className={question.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : question.status === 'REJECTED' ? 'bg-red-100 text-red-700 hover:bg-red-100' : question.status === 'ARCHIVED' ? 'bg-slate-200 text-slate-700 hover:bg-slate-200' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>
                          {question.status === 'APPROVED' ? 'معتمد' : question.status === 'REJECTED' ? 'مرفوض' : question.status === 'ARCHIVED' ? 'مؤرشف' : 'بانتظار المراجعة'}
                        </Badge>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" disabled={questionBankBusyId === question.id} onClick={() => updateQuestionBankStatus(question, 'APPROVED')} className="bg-emerald-700 text-xs font-black text-white hover:bg-emerald-800">اعتماد</Button>
                        <Button size="sm" variant="outline" disabled={questionBankBusyId === question.id} onClick={() => updateQuestionBankStatus(question, 'REJECTED')} className="border-red-200 text-xs font-black text-red-700">رفض</Button>
                        <Button size="sm" variant="outline" disabled={questionBankBusyId === question.id} onClick={() => updateQuestionBankStatus(question, 'ARCHIVED')} className="text-xs font-black">أرشفة</Button>
                      </div>
                    </div>
                    <p className="rounded-xl bg-slate-50 p-3 text-sm font-bold leading-7 text-[#0f2b46]">{question.text}</p>
                    {options.length > 0 && (
                      <div className="mt-2 grid gap-2 md:grid-cols-2">
                        {options.map((o, i) => (
                          <p key={i} className={`rounded-xl p-2 font-bold ${String(i) === String(question.correctAnswer) ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-50 text-slate-600'}`}>{i + 1}. {o}</p>
                        ))}
                      </div>
                    )}
                    {question.modelAnswer && <p className="mt-2 rounded-xl bg-blue-50 p-3 font-bold leading-6 text-blue-700">الإجابة النموذجية: {question.modelAnswer}</p>}
                    {question.sourceEvidence && <p className="mt-2 rounded-xl bg-[#fffaf0] p-3 font-bold leading-6 text-[#8a6d16]">معاينة الدليل: {question.sourceEvidence}</p>}
                    <QuestionBankEvidenceDetails questionId={question.id} />
                    {question.sourceBookTitle && <p className="mt-2 text-[11px] font-bold text-slate-400">المصدر: {question.sourceBookTitle}</p>}
                    {questionBankBusyId === question.id && <p className="mt-2 text-xs font-bold text-amber-700">جاري تحديث حالة السؤال...</p>}
                  </article>
                )
              })}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={examImportOpen} onOpenChange={setExamImportOpen}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">نسخ أسئلة من اختبار موجود إلى بنك الأسئلة</DialogTitle>
            <DialogDescription>
              اختر اختباراً من نفس البرنامج، ثم حدد الأسئلة التي تريد نقلها إلى بنك الأسئلة المركزي. لن تُنسخ الأسئلة المكررة.
            </DialogDescription>
          </DialogHeader>

          {questionBankBusyId === 'exam-load' ? (
            <div className="flex h-40 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-[#c9a227]" /></div>
          ) : examImportItems.length === 0 ? (
            <p className="rounded-xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لا توجد اختبارات تحتوي أسئلة لهذا البرنامج بعد.</p>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-3 md:grid-cols-[1fr_auto]">
                <select
                  value={selectedExamId}
                  onChange={(e) => {
                    const nextId = e.target.value
                    const next = examImportItems.find((exam) => exam.id === nextId)
                    setSelectedExamId(nextId)
                    setSelectedExamQuestionIds(next?.questions?.map((q) => q.id) || [])
                  }}
                  className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold outline-none focus:border-[#c9a227]"
                >
                  {examImportItems.map((exam) => (
                    <option key={exam.id} value={exam.id}>{exam.title} — فصل {exam.semester} — {exam.questions.length} سؤال</option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" className="text-xs font-black" onClick={() => setSelectedExamQuestionIds(selectedExam?.questions?.map((q) => q.id) || [])}>تحديد الكل</Button>
                  <Button size="sm" variant="outline" className="text-xs font-black" onClick={() => setSelectedExamQuestionIds([])}>إلغاء التحديد</Button>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs font-black text-slate-600">
                <input type="checkbox" checked={examImportApproveNow} onChange={(e) => setExamImportApproveNow(e.target.checked)} /> اعتماد الأسئلة المنسوخة مباشرة
              </label>

              <div className="space-y-2">
                {(selectedExam?.questions || []).map((q) => {
                  const checked = selectedExamQuestionIds.includes(q.id)
                  let options: string[] = []
                  try { options = q.options ? JSON.parse(q.options) : [] } catch (error) { console.warn('Failed to parse selected exam question options for display.', error) }
                  return (
                    <label key={q.id} className={`block cursor-pointer rounded-2xl border p-3 text-xs ${checked ? 'border-[#c9a227] bg-[#fffaf0]' : 'border-slate-200 bg-white'}`}>
                      <div className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setSelectedExamQuestionIds((prev) => e.target.checked ? Array.from(new Set([...prev, q.id])) : prev.filter((id) => id !== q.id))
                          }}
                          className="mt-1"
                        />
                        <div className="flex-1">
                          <div className="mb-2 flex flex-wrap gap-2">
                            <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{q.type}</Badge>
                            <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">{q.difficulty || 'MEDIUM'}</Badge>
                          </div>
                          <p className="text-sm font-black leading-7 text-[#0f2b46]">{q.text}</p>
                          {options.length > 0 && <p className="mt-1 font-bold text-slate-500">الخيارات: {options.join(' — ')}</p>}
                          {q.modelAnswer && <p className="mt-1 font-bold text-blue-700">إجابة نموذجية: {q.modelAnswer}</p>}
                        </div>
                      </div>
                    </label>
                  )
                })}
              </div>

              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setExamImportOpen(false)}>إلغاء</Button>
                <Button
                  className="flex-1 bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]"
                  disabled={questionBankBusyId === 'exam-copy' || selectedExamQuestionIds.length === 0}
                  onClick={copyExamQuestionsToBank}
                >
                  {questionBankBusyId === 'exam-copy' ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null}
                  نسخ {selectedExamQuestionIds.length} سؤال إلى البنك
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={manualQuestionOpen} onOpenChange={setManualQuestionOpen}>
        <DialogContent className="max-w-2xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">إضافة سؤال يدوي إلى بنك الأسئلة</DialogTitle>
            <DialogDescription>أدخل السؤال مباشرة، وسيُحفظ في بنك الأسئلة المركزي للبرنامج الحالي.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <div className="space-y-1">
                <label className="text-xs font-black text-slate-500">نوع السؤال</label>
                <select value={manualQuestion.type} onChange={(e) => setManualQuestion((p) => ({ ...p, type: e.target.value }))} className="h-10 w-full rounded-xl border px-3 text-sm font-bold">
                  <option value="MCQ">اختيار متعدد</option><option value="TF">صح/خطأ</option><option value="SHORT">قصير</option><option value="ESSAY">مقالي</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-black text-slate-500">الصعوبة</label>
                <select value={manualQuestion.difficulty} onChange={(e) => setManualQuestion((p) => ({ ...p, difficulty: e.target.value }))} className="h-10 w-full rounded-xl border px-3 text-sm font-bold">
                  <option value="EASY">سهل</option><option value="MEDIUM">متوسط</option><option value="ADVANCED">متقدم</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-black text-slate-500">الإجابة الصحيحة</label>
                <input value={manualQuestion.correctAnswer} onChange={(e) => setManualQuestion((p) => ({ ...p, correctAnswer: e.target.value }))} className="h-10 w-full rounded-xl border px-3 text-sm font-bold" placeholder="0" />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-black text-slate-500">نص السؤال</label>
              <Textarea value={manualQuestion.text} onChange={(e) => setManualQuestion((p) => ({ ...p, text: e.target.value }))} className="min-h-20 text-sm leading-7" />
            </div>
            {(manualQuestion.type === 'MCQ' || manualQuestion.type === 'TF') && (
              <div className="space-y-1">
                <label className="text-xs font-black text-slate-500">الخيارات — خيار في كل سطر، والإجابة الصحيحة رقمها يبدأ من 0</label>
                <Textarea value={manualQuestion.options} onChange={(e) => setManualQuestion((p) => ({ ...p, options: e.target.value }))} className="min-h-24 text-sm leading-7" />
              </div>
            )}
            <div className="space-y-1">
              <label className="text-xs font-black text-slate-500">الإجابة النموذجية / التعليل</label>
              <Textarea value={manualQuestion.modelAnswer} onChange={(e) => setManualQuestion((p) => ({ ...p, modelAnswer: e.target.value }))} className="min-h-20 text-sm leading-7" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-black text-slate-500">الدليل العلمي أو المصدر</label>
              <Textarea value={manualQuestion.sourceEvidence} onChange={(e) => setManualQuestion((p) => ({ ...p, sourceEvidence: e.target.value }))} className="min-h-16 text-sm leading-7" />
            </div>
            <label className="flex items-center gap-2 text-xs font-black text-slate-600"><input type="checkbox" checked={manualQuestion.approveNow} onChange={(e) => setManualQuestion((p) => ({ ...p, approveNow: e.target.checked }))} /> اعتماد السؤال مباشرة</label>
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => setManualQuestionOpen(false)}>إلغاء</Button>
              <Button className="flex-1 bg-[#0f2b46] font-black text-[#f5f0e1]" disabled={questionBankBusyId === 'manual' || manualQuestion.text.trim().length < 8} onClick={addManualQuestion}>
                {questionBankBusyId === 'manual' ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null} حفظ السؤال
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={importQuestionsOpen} onOpenChange={setImportQuestionsOpen}>
        <DialogContent className="max-w-3xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">استيراد أسئلة إلى بنك الأسئلة</DialogTitle>
            <DialogDescription>الصق JSON أو CSV/TSV. الأعمدة المقترحة: type, question, option1, option2, option3, option4, correctAnswer, modelAnswer, difficulty, sourceEvidence</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Textarea value={importText} onChange={(e) => setImportText(e.target.value)} placeholder='[{"type":"MCQ","text":"نص السؤال","options":["أ","ب","ج","د"],"correctAnswer":"0"}]' className="min-h-72 text-xs leading-6" dir="ltr" />
            <label className="flex items-center gap-2 text-xs font-black text-slate-600"><input type="checkbox" checked={importApproveNow} onChange={(e) => setImportApproveNow(e.target.checked)} /> اعتماد الأسئلة المستوردة مباشرة</label>
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => setImportQuestionsOpen(false)}>إلغاء</Button>
              <Button className="flex-1 bg-[#0f2b46] font-black text-[#f5f0e1]" disabled={questionBankBusyId === 'import' || importText.trim().length < 10} onClick={importQuestions}>
                {questionBankBusyId === 'import' ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null} استيراد
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!unitSuggestionConflict}
        onOpenChange={(open) => {
          if (!open && !unitSuggestionModeBusy) setUnitSuggestionConflict(null)
        }}
      >
        <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg overflow-hidden rounded-[1.75rem] border-[#c9a227]/30 bg-white p-0 shadow-2xl" dir="rtl">
          <div className="border-b border-[#c9a227]/20 bg-[#0f2b46] p-5 text-[#f5f0e1]">
            <DialogHeader>
              <DialogTitle className="text-2xl font-black">توجد وحدات محفوظة</DialogTitle>
              <DialogDescription className="pt-2 font-bold leading-7 text-[#f5f0e1]/75">
                سيتم الإبقاء على الوحدات الحالية وإضافة التوليد القديم بعدها بعد التأكيد.
              </DialogDescription>
            </DialogHeader>
          </div>
          <div className="space-y-3 bg-[#fbf6e8] p-4">
            <div className="rounded-2xl border border-[#c9a227]/25 bg-white p-4">
              <p className="text-xs font-black text-slate-500">البرنامج</p>
              <p className="mt-1 text-lg font-black leading-7 text-[#0f2b46]">{unitSuggestionConflict?.program.titleAr || 'برنامج'}</p>
              <p className="mt-1 text-sm font-bold text-slate-600">الوحدات الحالية: <span className="font-black text-[#a8841a]">{unitSuggestionConflict?.existingUnits || 0}</span></p>
            </div>

            <button
              type="button"
              disabled={!!unitSuggestionModeBusy}
              onClick={() => chooseUnitSuggestionMode()}
              className="flex w-full items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-right transition hover:bg-emerald-100 disabled:opacity-60"
            >
              <span>
                <span className="block text-lg font-black text-emerald-800">استخدام التوليد القديم والإضافة</span>
                <span className="mt-1 block text-xs font-bold leading-6 text-emerald-700">يبقي الوحدات الحالية ويضيف الوحدات القديمة المولدة من النص وبنك المعرفة بعدها.</span>
              </span>
              {unitSuggestionModeBusy === 'append' ? <Loader2 className="h-6 w-6 shrink-0 animate-spin text-emerald-700" /> : <span className="text-2xl font-black text-emerald-700">＋</span>}
            </button>


            {unitSuggestionModeBusy ? (
              <p className="rounded-2xl bg-white px-4 py-3 text-center text-xs font-black leading-6 text-slate-500">
                جاري توليد خطة منهجية من الكتب وبنك المعرفة. قد يستغرق ذلك قليلاً حسب حجم المصادر.
              </p>
            ) : null}

            <Button variant="outline" disabled={!!unitSuggestionModeBusy} onClick={() => setUnitSuggestionConflict(null)} className="h-11 w-full rounded-2xl bg-white font-black">
              إلغاء
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!unitDeleteTarget}
        onOpenChange={(open) => {
          if (!open && !unitBusyId) setUnitDeleteTarget(null)
        }}
      >
        <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md overflow-hidden rounded-[1.75rem] border-red-100 bg-white p-0 shadow-2xl" dir="rtl">
          <div className="space-y-3 p-5">
            <DialogHeader>
              <DialogTitle className="text-xl font-black text-[#0f2b46]">تأكيد حذف الوحدة</DialogTitle>
              <DialogDescription className="font-bold leading-7 text-slate-600">
                سيتم حذف هذه الوحدة من خطة المنهج. لا يؤثر الحذف على باقي الوحدات.
              </DialogDescription>
            </DialogHeader>
            <div className="rounded-2xl border border-red-100 bg-red-50 p-4">
              <p className="text-xs font-black text-red-500">الوحدة المحددة</p>
              <p className="mt-1 text-base font-black leading-7 text-red-900">{unitDeleteTarget?.title || 'وحدة منهجية'}</p>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button
                variant="outline"
                disabled={!!unitBusyId}
                onClick={() => setUnitDeleteTarget(null)}
                className="h-12 flex-1 rounded-2xl font-black"
              >
                إلغاء
              </Button>
              <Button
                disabled={!!unitBusyId}
                onClick={confirmDeleteUnit}
                className="h-12 flex-1 rounded-2xl bg-red-600 font-black text-white hover:bg-red-700"
              >
                {unitBusyId === unitDeleteTarget?.id ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null}
                حذف الوحدة
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={unitReviewOpen} onOpenChange={setUnitReviewOpen}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">مراجعة وحدات المنهج</DialogTitle>
            <DialogDescription>
              {unitReviewProgram ? `مراجعة بشرية لخطة وحدات: ${unitReviewProgram.titleAr}` : 'مراجعة وحدات البرنامج'}
            </DialogDescription>
          </DialogHeader>

          {unitBusyId === 'loading' ? (
            <div className="flex h-40 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-[#c9a227]" /></div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap justify-between gap-2 rounded-2xl bg-amber-50 p-3 text-xs font-bold text-amber-800">
                <span>عدّل العناوين، الملخصات، أهداف التعلم ومحاور المحتوى قبل اعتماد المنهج.</span>
                <Button size="sm" variant="outline" disabled={unitBusyId === 'new'} onClick={addUnit} className="bg-white text-xs font-black">
                  {unitBusyId === 'new' ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                  إضافة وحدة
                </Button>
              </div>

              {unitGenerationResult && unitReviewProgram && unitGenerationResult.programId === unitReviewProgram.id ? (
                <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-3 text-xs font-bold text-emerald-900">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-black">نتيجة توليد الوحدات الأخيرة</span>
                    <Badge className="bg-emerald-700 text-white hover:bg-emerald-700">
                      {unitGenerationResult.mode === 'outline-regenerate-drafts' ? 'تحديث مسودات من الفهارس' : unitGenerationResult.mode === 'outline' ? 'من الفهارس المعتمدة' : unitGenerationResult.mode === 'append' ? 'توليد قديم مضاف' : 'إنشاء جديد'}
                    </Badge>
                  </div>
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    <div className="rounded-xl bg-white/80 p-2">الوحدات المضافة: <span className="font-black">{unitGenerationResult.count || unitGenerationResult.generationAudit?.unitsCount || 0}</span></div>
                    <div className="rounded-xl bg-white/80 p-2">النموذج الفعلي: <span className="font-black">{unitGenerationResult.actualAi?.provider && unitGenerationResult.actualAi?.model ? `${unitGenerationResult.actualAi.provider}/${unitGenerationResult.actualAi.model}` : 'لم يُلتقط من التنفيذ'}</span></div>
                    <div className="rounded-xl bg-white/80 p-2">الكتب المصدرية: <span className="font-black">{asObjectArray(unitGenerationResult.generationAudit?.sourceBooks).length}</span></div>
                  </div>
                  {asObjectArray<{ stage?: string; ok?: boolean; provider?: string; model?: string }>(unitGenerationResult.generationAudit?.executionTrace).length ? (
                    <p className="mt-2 text-[11px] leading-5 text-emerald-800">
                      مراحل التشغيل: {asObjectArray<{ stage?: string; ok?: boolean; provider?: string; model?: string }>(unitGenerationResult.generationAudit?.executionTrace).filter((t) => t.ok).map((t) => `${t.stage || 'مرحلة'}${t.provider && t.model ? ` (${t.provider}/${t.model})` : ''}`).join(' ← ')}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {unitReviewItems.length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لا توجد وحدات بعد. استخدم زر توليد الوحدات أو أضف وحدة يدوياً.</p>
              ) : unitReviewItems.map((unit, index) => (
                <article key={unit.id} className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">وحدة {index + 1}</Badge>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={unitBusyId === unit.id}
                        onClick={() => patchUnit(unit, { order: Math.max(1, unit.order - 1) })}
                        className="text-xs font-bold"
                      >رفع الترتيب</Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={unitBusyId === unit.id}
                        onClick={() => patchUnit(unit, { order: unit.order + 1 })}
                        className="text-xs font-bold"
                      >خفض الترتيب</Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={unitBusyId === unit.id}
                        onClick={() => deleteUnit(unit.id)}
                        className="border-red-200 text-xs font-bold text-red-700"
                      >حذف</Button>
                    </div>
                  </div>

                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="space-y-2">
                      <label className="text-xs font-black text-slate-500">عنوان الوحدة</label>
                      <input
                        defaultValue={unit.title}
                        onBlur={(e) => e.target.value !== unit.title && patchUnit(unit, { title: e.target.value })}
                        className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm font-bold outline-none focus:border-[#c9a227]"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-xs font-black text-slate-500">أهداف التعلم — هدف في كل سطر</label>
                      <Textarea
                        defaultValue={(unit.objectives || []).join('\n')}
                        onBlur={(e) => patchUnit(unit, { objectives: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean) as any })}
                        className="min-h-24 text-xs leading-6"
                      />
                    </div>
                  </div>

                  <div className="mt-3 space-y-2">
                    <label className="text-xs font-black text-slate-500">ملخص الوحدة</label>
                    <Textarea
                      defaultValue={unit.summary || ''}
                      onBlur={(e) => e.target.value !== (unit.summary || '') && patchUnit(unit, { summary: e.target.value })}
                      className="min-h-20 text-sm leading-7"
                    />
                  </div>

                  <div className="mt-3 space-y-2">
                    <label className="text-xs font-black text-slate-500">محاور المحتوى — صيغة مبسطة: العنوان: الشرح</label>
                    <Textarea
                      defaultValue={(unit.content || []).map((c) => `${c.heading}: ${c.body}`).join('\n')}
                      onBlur={(e) => {
                        const content = e.target.value.split('\n').map((line) => {
                          const [heading, ...rest] = line.split(':')
                          return { heading: heading?.trim() || 'محور', body: rest.join(':').trim() || line.trim() }
                        }).filter((x) => x.body)
                        patchUnit(unit, { content: content as any })
                      }}
                      className="min-h-28 text-xs leading-6"
                    />
                  </div>

                  {unitBusyId === unit.id && <p className="mt-2 text-xs font-bold text-amber-700">جاري حفظ تعديلات الوحدة...</p>}
                </article>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!examGenerationDialog} onOpenChange={(open) => { if (!open && !examGenerationDialog?.submitting) setExamGenerationDialog(null) }}>
        <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto rounded-[2rem]" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">توليد امتحان من بنك الأسئلة</DialogTitle>
            <DialogDescription>
              اضبط عدد الأسئلة والتوزيع مرة واحدة. زر الإلغاء يغلق النافذة دون إنشاء امتحان.
            </DialogDescription>
          </DialogHeader>
          {examGenerationDialog && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-[#c9a227]/30 bg-[#fffaf0] p-3 text-xs font-bold leading-6 text-[#0f2b46]">
                <p className="font-black">{examGenerationDialog.program.titleAr}</p>
                <p className="text-slate-600">الفصل {examGenerationDialog.semester}</p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs font-black text-slate-600">
                  <span>عدد الأسئلة</span>
                  <input
                    type="number"
                    min={5}
                    max={80}
                    value={examGenerationDialog.values.count}
                    onChange={(e) => updateExamGenerationValue('count', e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-[#0f2b46]"
                  />
                </label>
                <label className="space-y-1 text-xs font-black text-slate-600">
                  <span>الوحدة</span>
                  <select
                    value={examGenerationDialog.values.unitId}
                    onChange={(e) => updateExamGenerationValue('unitId', e.target.value)}
                    disabled={examGenerationDialog.loadingUnits}
                    className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-[#0f2b46]"
                  >
                    <option value="">كل وحدات البرنامج</option>
                    {examGenerationDialog.units.map((unit) => <option key={unit.id} value={unit.id}>{unit.title}</option>)}
                  </select>
                </label>
              </div>

              <div className="rounded-2xl border border-slate-100 bg-slate-50 p-3">
                <h4 className="mb-3 text-sm font-black text-[#0f2b46]">توزيع الصعوبة</h4>
                <div className="grid gap-3 sm:grid-cols-3">
                  {([
                    ['easy', 'سهل'],
                    ['medium', 'متوسط'],
                    ['advanced', 'متقدم'],
                  ] as const).map(([key, label]) => (
                    <label key={key} className="space-y-1 text-xs font-black text-slate-600">
                      <span>{label}</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={examGenerationDialog.values[key]}
                        onChange={(e) => updateExamGenerationValue(key, e.target.value)}
                        className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-[#0f2b46]"
                      />
                    </label>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-100 bg-slate-50 p-3">
                <h4 className="mb-3 text-sm font-black text-[#0f2b46]">توزيع أنواع الأسئلة</h4>
                <div className="grid gap-3 sm:grid-cols-4">
                  {([
                    ['mcq', 'اختيار متعدد'],
                    ['tf', 'صح وخطأ'],
                    ['short', 'قصير'],
                    ['essay', 'مقالي'],
                  ] as const).map(([key, label]) => (
                    <label key={key} className="space-y-1 text-xs font-black text-slate-600">
                      <span>{label}</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={examGenerationDialog.values[key]}
                        onChange={(e) => updateExamGenerationValue(key, e.target.value)}
                        className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-[#0f2b46]"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {examGenerationDialog.loadingUnits && (
                <div className="flex items-center gap-2 rounded-2xl bg-slate-50 p-3 text-xs font-bold text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" /> جاري تحميل الوحدات...
                </div>
              )}

              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button variant="outline" disabled={examGenerationDialog.submitting} onClick={() => setExamGenerationDialog(null)} className="font-black">إلغاء</Button>
                <Button disabled={examGenerationDialog.submitting} onClick={submitExamGenerationForm} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">
                  {examGenerationDialog.submitting ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null}
                  توليد الامتحان
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      {actionDialog}
    </div>
  )
}
