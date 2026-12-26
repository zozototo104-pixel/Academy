'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { formatISO, isValid, parseISO } from 'date-fns'
import { ar } from 'date-fns/locale/ar'
import { Calendar } from '@/components/ui/calendar'
import { api, useAppStore } from '@/lib/store'
import { peekPendingReturnView, setPendingReturnView } from '@/lib/pending-return-view'
import { ADMISSION_GUIDE, ACADEMY_INFO } from '@/lib/academyData'
import { getServiceFlow } from '@/lib/service-flows'
import { sendCampusStudySubmissionReceipt, type CampusSubmissionResult } from '@/lib/campus-application-receipt'
import { isInitialAdmissionUpload } from '@/lib/admission-upload-recovery'
import { DEFERRED_STUDY_NOTICE } from '@/lib/learning-publication-policy'
import { EXTRA_ADMISSION_DOCS, REQUIRED_ADMISSION_DOCS, SERVICE_REQUEST_DOCS, resolveAdmissionRequiredDocuments } from '@/lib/admission-required-documents'
import { SUPPORTED_COUNTRIES, normalizePhone, validateApplicantFullName, validateBirthDateForMinAge, validateNationalIdOrPassport, validatePhone } from '@/lib/admission-validation'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { ScholarshipProgramNotice } from '@/components/aact/ScholarshipCampaigns'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { HUMAN_WAIT_INLINE_NOTICE, STUDENT_STUDY_MODES, studyModeLabelAr, type StudentStudyMode } from '@/lib/study-mode-choice'
import {
  BadgeCheck,
  Banknote,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  FileText,
  FileWarning,
  GraduationCap,
  IdCard,
  Info,
  Loader2,
  MapPin,
  Paperclip,
  Search,
  Send,
  Sparkles,
  Trash2,
  UploadCloud,
} from 'lucide-react'

interface ProgramHumanTrackStatus {
  planReady: boolean
  hasSupervisor: boolean
  teachingMode?: string | null
  cohortReady: boolean
  cohortStatus?: string | null
  scheduledStartAt?: string | null
  maximumStudents?: number | null
  availableSeats?: number | null
}

interface ProgramLite {
  id: string
  slug?: string
  titleAr: string
  titleEn?: string | null
  category: string
  categoryLabel?: string
  specialty?: string
  price?: number | null
  registrationStatus?: string | null
  researchIntakeOpen?: boolean | null
  deferredStudy?: boolean
  humanTrackStatus?: ProgramHumanTrackStatus | null
  admissionRules?: {
    minEducation?: string
    minAge?: number
    minYearsExperience?: number
    requiredDocuments?: string[]
    customRules?: string
    displayNote?: string
  } | null
  disclosureConsentText?: string | null
}

const APPLY_DRAFT_KEY = 'aact-apply-draft'
let loginFiles: Record<string, File> | null = null

if (typeof window !== 'undefined') {
  useAppStore.subscribe((state, previous) => {
    if ((previous.view === 'auth' && state.view !== 'auth' && state.view !== 'apply') ||
        (previous.user && previous.user.id !== state.user?.id)) clearApplyDraft()
  })
}

// قراءة مسودة طلب الالتحاق/الخدمة المحفوظة قبل الدخول — null عند
// غيابها أو فسادها، مع تسجيل التحذير بدل ابتلاع الخطأ بصمت.
function readApplyDraft(): { form?: Record<string, string>; selectedCategory?: string; programId?: string; specializationProgramId?: string; studyModeChoice?: StudentStudyMode; acknowledged?: boolean } | null {
  if (typeof window === 'undefined') return null
  try {
    let raw = sessionStorage.getItem(APPLY_DRAFT_KEY)
    if (!raw) {
      const legacy = localStorage.getItem(APPLY_DRAFT_KEY)
      const email = useAppStore.getState().user?.email?.trim().toLowerCase()
      if (legacy && (peekPendingReturnView() === 'apply' ||
          (email && JSON.parse(legacy)?.form?.email?.trim().toLowerCase() === email))) {
        sessionStorage.setItem(APPLY_DRAFT_KEY, legacy)
        localStorage.removeItem(APPLY_DRAFT_KEY)
        raw = legacy
      }
    }
    if (!raw) return null
    const draft = JSON.parse(raw)
    return draft && typeof draft === 'object' ? draft : null
  } catch (e) {
    console.warn('Failed to read saved application draft.', e)
    return null
  }
}

// مسح المسودة بعد تأكيد نجاح الطلب — بلا مسح تبقى بيانات شخصية
// (اسم/هوية/تاريخ ميلاد) في المتصفح بعد انتهاء التقديم (فحص 2026-11-18).
function clearApplyDraft() {
  loginFiles = null
  if (typeof window === 'undefined') return
  try {
    sessionStorage.removeItem(APPLY_DRAFT_KEY)
    localStorage.removeItem(APPLY_DRAFT_KEY)
  } catch (e) {
    console.warn('Failed to clear application draft.', e)
  }
}

interface TrackedInvoice {
  invoiceNo: string
  purpose: string
  amount: number
  status: string
  description: string
  currency?: string
  createdAt?: string
  paidAt?: string | null
}

function invoiceStatusLabel(status: string) {
  if (status === 'WAIVED') return 'معفاة'
  return status === 'PAID' ? 'مسددة' : 'بانتظار السداد'
}

function isSettledInvoice(invoice: TrackedInvoice) {
  return invoice.status === 'PAID' || invoice.status === 'WAIVED'
}

interface TrackedTuitionPlan {
  totalTuition: number
  paidTuition: number
  remainingTuition: number
  halfRequired?: number
  finalRequired?: number
}

const REQUIRED_DOCS = REQUIRED_ADMISSION_DOCS
const EXTRA_DOCS = EXTRA_ADMISSION_DOCS

const MAX_FILE_MB = 4
const fmtSize = (b: number) => (b > 1024 * 1024 ? `${(b / 1048576).toFixed(1)} م.ب` : `${Math.ceil(b / 1024)} ك.ب`)
const invoiceTime = (p: TrackedInvoice) => new Date(p.paidAt || p.createdAt || 0).getTime() || 0
const sortInvoicesNewest = (items: TrackedInvoice[]) => [...items].sort((a, b) => invoiceTime(b) - invoiceTime(a))

const EDUCATION_LABEL: Record<string, string> = {
  HIGH_SCHOOL: 'ثانوية عامة أو ما يعادلها',
  BACHELOR: 'بكالوريوس (مهني أو أكاديمي)',
  MASTER: 'ماجستير',
  OTHER: 'أخرى',
}

const EDU_MIN_AR: Record<string, string> = {
  NONE: 'بلا شرط مؤهل للخدمة',
  HIGH_SCHOOL: 'الثانوية العامة',
  BACHELOR: 'البكالوريوس',
  MASTER: 'الماجستير',
}

const PROGRAM_CATEGORY_LABEL: Record<string, string> = {
  MASTERS: 'الماجستير المهني',
  DOCTORATE: 'الدكتوراه المهنية',
  DIPLOMA: 'الدبلومات المهنية',
  INTL_CERT: 'الشهادات الدولية',
  ACCREDITATION: 'الاعتمادات المهنية',
  SERVICE: 'الخدمات المهنية',
}
const PROGRAM_CATEGORY_ORDER = ['MASTERS', 'DOCTORATE', 'DIPLOMA', 'INTL_CERT', 'ACCREDITATION', 'SERVICE']
function readCachedPrograms(): ProgramLite[] {
  if (typeof window === 'undefined') return []
  try {
    const version = localStorage.getItem('aact_programs_summary_version')
    const cached = version ? JSON.parse(localStorage.getItem(`aact_programs_summary_${version}`) || '[]') : []
    return Array.isArray(cached) ? cached : []
  } catch (error) {
    console.warn('Failed to read cached apply programs summary.', error)
    return []
  }
}

function cachePrograms(list: ProgramLite[], catalogVersion?: string | null) {
  if (typeof window === 'undefined' || !Array.isArray(list) || list.length === 0) return
  try {
    const version = catalogVersion || 'current'
    localStorage.setItem('aact_programs_summary_version', version)
    localStorage.setItem(`aact_programs_summary_${version}`, JSON.stringify(list.slice(0, 160)))
    localStorage.setItem('aact_program_count', String(list.length))
  } catch (error) {
    console.warn('Failed to cache apply programs summary.', error)
  }
}

const TERMINAL_APPLICATION_STATUSES = ['CERTIFIED', 'REJECTED', 'WITHDRAWN', 'CANCELLED']

function blocksNewApplication(app: any) {
  if (!app) return false
  if (TERMINAL_APPLICATION_STATUSES.includes(app.status)) return false
  // الخدمات العابرة لا تمنع تقديم خدمة/برنامج جديد؛ تظهر فقط في قائمة الطلبات السابقة والحالية.
  return app.isStudyProgram === true
}

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  UPLOADING_DOCUMENTS: { text: 'جاري رفع المستندات', cls: 'bg-blue-100 text-blue-700' },
  AWAITING_FEE: { text: 'بانتظار سداد رسوم التقديم', cls: 'bg-amber-100 text-amber-700' },
  UNDER_REVIEW: { text: 'قيد دراسة الإدارة', cls: 'bg-blue-100 text-blue-700' },
  DOCUMENTS_NEED_REPLACEMENT: { text: 'مطلوب استبدال مستندات', cls: 'bg-red-100 text-red-700' },
  AWAITING_TUITION: { text: 'مقبول — بانتظار سداد الرسوم الدراسية', cls: 'bg-[#c9a227]/20 text-[#a8841a]' },
  SUPERVISOR_ASSIGNED: { text: 'تم تعيين مشرف', cls: 'bg-purple-100 text-purple-700' },
  THESIS: { text: 'التسجيل النهائي — قيد إعداد بحث التخرج', cls: 'bg-emerald-100 text-emerald-700' },
  SCHEDULED: { text: 'مجدول للمناقشة', cls: 'bg-blue-100 text-blue-700' },
  RESULT_APPROVED: { text: 'تم اعتماد النتيجة', cls: 'bg-emerald-100 text-emerald-700' },
  CERTIFIED: { text: 'تم إصدار الشهادة', cls: 'bg-emerald-100 text-emerald-700' },
  REJECTED: { text: 'غير مقبول', cls: 'bg-red-100 text-red-600' },
  PENDING: { text: 'تم التقديم', cls: 'bg-slate-100 text-slate-600' },
}

const ALLOWED_FILE_MIME = [
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/plain', 'text/csv', 'application/csv',
]
const ALLOWED_FILE_RE = /\.(jpe?g|png|webp|heic|heif|pdf|doc|docx|xlsx|xls|txt|csv)$/i

function BirthDateField({ value, required, onChange }: { value: string; required: boolean; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  const [missing, setMissing] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const parsed = parseISO(value)
  const selected = isValid(parsed) ? parsed : undefined
  const today = new Date()

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  return (
    <div dir="rtl" className="min-w-0 space-y-2">
      <div className="flex flex-wrap gap-1">
        <Button type="button" id="ad-birth" ref={trigger} variant="outline"
          className="min-w-0 flex-1 justify-start" aria-expanded={open} aria-controls={open ? 'ad-birth-calendar' : undefined}
          aria-invalid={missing && required && !value} onClick={() => setOpen(!open)}>
          <CalendarDays aria-hidden="true" />
          {selected ? selected.toLocaleDateString('ar-PS', { day: 'numeric', month: 'long', year: 'numeric' }) : 'اختر تاريخ الميلاد'}
        </Button>
        {value && <Button type="button" variant="ghost" aria-label="مسح تاريخ الميلاد" onClick={() => { onChange(''); close() }}>مسح</Button>}
      </div>
      {/* Keep native required validation and the ISO date value used by saved drafts and admissions. */}
      <input type="date" className="sr-only" tabIndex={-1} aria-hidden="true" required={required} value={value}
        onChange={event => onChange(event.target.value)} onInvalid={event => {
          event.preventDefault()
          setMissing(true)
          setOpen(true)
          trigger.current?.focus()
        }} />
      {missing && required && !value && <p role="alert" className="text-xs text-red-700">اختر تاريخ الميلاد للتحقق من شرط العمر.</p>}
      {open && (
        <div id="ad-birth-calendar" className="@container min-w-0 rounded-lg border bg-white"
          onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close() } }}>
          <Calendar mode="single" dir="rtl" locale={ar} weekStartsOn={6} captionLayout="dropdown"
            selected={selected} defaultMonth={selected ?? today} startMonth={new Date(Math.min(1900, selected?.getFullYear() ?? 1900), 0, 1)}
            endMonth={today} disabled={{ after: today }} className="mx-auto max-w-full p-1 [--cell-size:min(2rem,12cqi)]"
            labels={{ labelMonthDropdown: () => 'الشهر', labelYearDropdown: () => 'السنة', labelPrevious: () => 'الشهر السابق', labelNext: () => 'الشهر التالي' }}
            formatters={{ formatMonthDropdown: date => date.toLocaleDateString('ar-PS', { month: 'long' }) }}
            onSelect={day => {
              if (day) onChange(formatISO(day, { representation: 'date' }))
              setMissing(false)
              close()
            }} />
        </div>
      )}
    </div>
  )
}

export function ApplyView() {
  const { toast } = useToast()
  const { user, applyProgramTitle, applyProgramId, navigate, applyTab: activeTab, setApplyTab } = useAppStore()
  const [programs, setPrograms] = useState<ProgramLite[]>([])
  const [selectedCategory, setSelectedCategory] = useState(() => readApplyDraft()?.selectedCategory || '')
  const [chosenProgramId, setChosenProgramId] = useState(() => {
    const draft = readApplyDraft()
    return draft ? draft.programId || '' : applyProgramId || ''
  })
  const previousPrefill = useRef({ id: applyProgramId, title: applyProgramTitle })
  const urlProgramConsumed = useRef(false)
  const [specializationProgramId, setSpecializationProgramId] = useState(() => readApplyDraft()?.specializationProgramId || '')
  const [generalDisclosureConsentText, setGeneralDisclosureConsentText] = useState('')
  const setActiveTab = (tab: string) => setApplyTab(tab === 'track' ? 'track' : 'apply')
  const [loading, setLoading] = useState(false)
  const [done, setDone] = useState<{ reference: string; invoice: { invoiceNo: string; amount: number; description: string } | null } | null>(null)

  const [trackRef, setTrackRef] = useState('')
  const [trackEmail, setTrackEmail] = useState('')
  const [trackPhoneLast4, setTrackPhoneLast4] = useState('')
  const [tracking, setTracking] = useState(false)
  const [tracked, setTracked] = useState<any | null>(null)
  const [trackError, setTrackError] = useState('')
  const [myAdmissionLoading, setMyAdmissionLoading] = useState(false)
  const [myAdmission, setMyAdmission] = useState<any | null>(null)
  const [myApplications, setMyApplications] = useState<any[]>([])
  const [applicationFee, setApplicationFee] = useState(30)
  const [completionStatement, setCompletionStatement] = useState('')
  const [resubmissionRequiredByServer, setResubmissionRequiredByServer] = useState(false)

  // المسودة تُقرأ في مُهيّئ الحالة لا في تأثير، حتى لا نستدعي setState
  // داخل التأثير (تحذير react-hooks/set-state-in-effect).
  const [form, setForm] = useState(() => ({
    fullName: '',
    fullNameEn: '',
    email: '',
    phone: '',
    country: '',
    nationalId: '',
    birthDate: '',
    address: '',
    education: 'BACHELOR',
    program: applyProgramTitle || '',
    notes: '',
    ...(readApplyDraft()?.form || {}),
  }))
  const [acknowledged, setAcknowledged] = useState(() => !!readApplyDraft()?.acknowledged)
  const [studyModeChoice, setStudyModeChoice] = useState<StudentStudyMode>(() => {
    const saved = readApplyDraft()?.studyModeChoice
    return saved === STUDENT_STUDY_MODES.HUMAN_LECTURER ? STUDENT_STUDY_MODES.HUMAN_LECTURER : STUDENT_STUDY_MODES.AI_SELF_STUDY
  })
  const [switchDialogApp, setSwitchDialogApp] = useState<any | null>(null)
  const [switchBusy, setSwitchBusy] = useState(false)
  const [files, setFiles] = useState<Record<string, File>>(() => loginFiles || {})
  useEffect(() => {
    if (user?.id) clearApplyDraft()
  }, [user?.id])
  const [missingDocs, setMissingDocs] = useState<string[]>([])
  const [replacementFiles, setReplacementFiles] = useState<Record<string, File>>({})
  const [replacementLoading, setReplacementLoading] = useState<string | null>(null)
  const [uploadRecoveryError, setUploadRecoveryError] = useState<{ appId: string | null; text: string } | null>(null)
  const [unverifiedUpload, setUnverifiedUpload] = useState<{ id?: string; reference?: string; programId?: string } | null>(null)
  const uploadRecoveryBusy = useRef(false)
  const initialSubmitBusy = useRef(false)
  const fileInputs = useRef<Record<string, HTMLInputElement | null>>({})

  const statusLabelFor = (app: {status: string; statusLabel?: string; cohortRegistration?: string | null; payments?: TrackedInvoice[]}) => {
    const statusValue = app.status
    const fallbackLabel = app.statusLabel
    const base = STATUS_LABEL[statusValue] || { text: fallbackLabel || statusValue, cls: 'bg-slate-100 text-slate-600' }
    if (statusValue === 'AWAITING_FEE') {
      const feeInvoice = app.payments?.find(p => p.purpose === 'APPLICATION_FEE' && !isSettledInvoice(p))
      return { ...base, text: `بانتظار سداد رسوم التقديم (${feeInvoice?.amount ?? applicationFee}$)` }
    }
    if (app.cohortRegistration === 'RESERVED') return { text: fallbackLabel || 'مقعد انتظار — بانتظار إطلاق الدفعة', cls: 'bg-amber-100 text-amber-700' }
    if (app.cohortRegistration === 'WAITING_PREPARATION' && statusValue === 'AWAITING_TUITION') {
      return { text: fallbackLabel || 'بانتظار تجهيز المسار البشري وإطلاق الدفعة', cls: 'bg-amber-100 text-amber-700' }
    }
    if (statusValue === 'AWAITING_TUITION' && fallbackLabel && fallbackLabel !== statusValue) return { ...base, text: fallbackLabel }
    return base
  }

  useEffect(() => {
    let alive = true
    fetch('/api/settings', { headers: { Accept: 'application/json' } })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json() as Promise<{ values?: Record<string, string> }>
      })
      .then((d) => {
        if (!alive) return
        setGeneralDisclosureConsentText(d.values?.DISCLOSURE_CONSENT_TEXT || '')
        setApplicationFee(Number(d.values?.FEE_APPLICATION || 30))
      })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  useEffect(() => {
    let alive = true
    let hadCache = false

    const cached = readCachedPrograms()
    if (cached.length) {
      hadCache = true
      setPrograms(cached)
    }

    fetch('/api/programs?summary=1&public=1', { headers: { Accept: 'application/json' } })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json() as Promise<{ programs: ProgramLite[]; catalogVersion?: string | null }>
      })
      .then((d) => {
        if (!alive) return
        const list = Array.isArray(d.programs) ? d.programs : []
        setPrograms(list)
        cachePrograms(list, d.catalogVersion)
      })
      .catch(() => {
        if (!alive || hadCache) return
        toast({ title: 'خطأ', description: 'تعذر تحميل البرامج', variant: 'destructive' })
      })

    return () => { alive = false }
  }, [toast])

  useEffect(() => {
    if (user) {
      setForm((f) => ({
        ...f,
        fullName: f.fullName || user.name,
        email: f.email || user.email,
        country: f.country || (user.country && SUPPORTED_COUNTRIES.includes(user.country) ? user.country : ''),
      }))
    }
  }, [user])

  // Entry links are an initial choice, not a permanent override of the
  // editable form. A fresh explicit link can replace it; a login/user
  // update must not restore a stale programme over the saved selection.
  useEffect(() => {
    const prior = previousPrefill.current
    previousPrefill.current = { id: applyProgramId, title: applyProgramTitle }
    if (prior.id === applyProgramId && prior.title === applyProgramTitle) return
    if (!applyProgramId && !applyProgramTitle) return
    urlProgramConsumed.current = true
    setChosenProgramId(applyProgramId || '')
    setSelectedCategory('')
    setSpecializationProgramId('')
    setForm((f) => ({ ...f, program: applyProgramTitle || '' }))
  }, [applyProgramId, applyProgramTitle])

  useEffect(() => {
    if (urlProgramConsumed.current || !programs.length || typeof window === 'undefined') return
    urlProgramConsumed.current = true
    if (chosenProgramId || form.program) return
    const requested = new URLSearchParams(window.location.search).get('program')?.trim()
    if (!requested) return
    const matched = programs.find((x) => x.slug === requested || x.id === requested)
    if (!matched) return
    setChosenProgramId(matched.id)
    setForm((f) => ({ ...f, program: matched.titleAr }))
    setSelectedCategory(matched.category)
  }, [programs, form.program, chosenProgramId])

  useEffect(() => {
    if (!user || user.role !== 'STUDENT') {
      setMyAdmission(null)
      setMyApplications([])
      setMyAdmissionLoading(false)
      return
    }
    let alive = true
    setMyAdmissionLoading(true)
    api<{ application: any | null; applications?: any[] }>('/api/admissions?mine=1')
      .then((d) => {
        if (!alive) return
        const apps = Array.isArray(d.applications) ? d.applications : (d.application ? [d.application] : [])
        const blockingApp = apps.find((app: any) => blocksNewApplication(app)) || null
        setMyApplications(apps)
        setMyAdmission(blockingApp)
        const preferredTrackApp = blockingApp || apps[0] || null
        if (preferredTrackApp?.reference) setTrackRef((v) => v || preferredTrackApp.reference)
      })
      .catch(() => {
        if (alive) {
          setMyAdmission(null)
          setMyApplications([])
        }
      })
      .finally(() => {
        if (alive) setMyAdmissionLoading(false)
      })
    return () => { alive = false }
  }, [user?.id, user?.role])

  const availableCategories = useMemo(() => {
    const set = new Set(programs.map((p) => p.category).filter(Boolean))
    return PROGRAM_CATEGORY_ORDER.filter((c) => set.has(c)).concat([...set].filter((c) => !PROGRAM_CATEGORY_ORDER.includes(c)))
  }, [programs])

  const filteredPrograms = useMemo(
    () => (selectedCategory ? programs.filter((p) => p.category === selectedCategory) : []),
    [programs, selectedCategory]
  )

  const selectedProgram = useMemo(() => {
    const candidates = selectedCategory ? filteredPrograms : programs
    if (chosenProgramId) return candidates.find((p) => p.id === chosenProgramId) || null
    // Older saved drafts used a title. Only recover a unique match; the
    // actual dropdown and all new drafts use the canonical programme ID.
    if (!form.program) return null
    const matches = candidates.filter((p) => p.titleAr === form.program)
    return matches.length === 1 ? matches[0] : null
  }, [programs, filteredPrograms, selectedCategory, chosenProgramId, form.program])
  useEffect(() => {
    if (selectedProgram && !selectedCategory) setSelectedCategory(selectedProgram.category)
  }, [selectedProgram, selectedCategory])
  const selectedFlow = getServiceFlow(selectedProgram?.slug)
  const isServiceRequest = selectedFlow ? !selectedFlow.isStudyProgram : selectedCategory === 'SERVICE'
  const isEquivalencyService = selectedFlow?.kind === 'CERTIFICATE_EQUIVALENCY'
  // التخصص المطلوب للمعادلة: كل برامج الدراسة — الطلب هو ما
  // يكشف وين في طلب، والإدارة تجهز امتحان التخصص الذي يصلها طلب عليه.
  // (قائمة البرامج هنا من ملخص البرامج العامة، وهو نشط فقط أصلاً.)
  const specializationOptions = useMemo(
    () => programs.filter((p) => p.category !== 'SERVICE'),
    [programs]
  )
  const selectedProgramId = selectedProgram?.id || ''
  const selectedRules = selectedProgram?.admissionRules || null
  const resolvedDocs = resolveAdmissionRequiredDocuments({
    slug: selectedProgram?.slug,
    category: selectedProgram?.category || selectedCategory,
    admissionRules: selectedRules,
    isServiceRequest,
  })
  const activeDocs = resolvedDocs.activeDocs
  const requiredDocs = resolvedDocs.requiredDocs
  const missingRequiredDocs = requiredDocs.filter((d) => !files[d.type])
  const allDocsUploaded = missingRequiredDocs.length === 0
  const canSubmitStudentApplication = !user || user.role === 'STUDENT'
  const recentApplications = myApplications.slice(0, 5)
  const latestResearcherApp = selectedProgram?.slug === 'academic-researcher-accreditation'
    ? myApplications.find((a: any) => a.programSlug === 'academic-researcher-accreditation' && a.status !== 'ABANDONED') || null
    : null
  const rejectedResearcherApp = latestResearcherApp?.status === 'REJECTED' ? latestResearcherApp : null
  const showCompletionStatement = Boolean(rejectedResearcherApp) || (resubmissionRequiredByServer && selectedProgram?.slug === 'academic-researcher-accreditation')
  const openStudentPayments = (invoiceNo?: string | null) => {
    navigate('dashboard', { tab: 'payments', invoice: invoiceNo || undefined })
  }

  const pickReplacementFile = (applicationId: string, type: string, f: File | null) => {
    const key = `${applicationId}:${type}`
    if (!f) {
      setReplacementFiles((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
      return
    }
    if (!f.size) {
      setReplacementFiles((prev) => { const next = { ...prev }; delete next[key]; return next })
      toast({ title: 'الملف فارغ', description: 'اختر ملفًا يحتوي على المستند المطلوب.', variant: 'destructive' })
      return
    }
    if (f.size > MAX_FILE_MB * 1024 * 1024) {
      toast({ title: 'الملف كبير جداً', description: `الحد الأقصى ${MAX_FILE_MB} ميجابايت للملف الواحد`, variant: 'destructive' })
      return
    }
    if (f.type && !ALLOWED_FILE_MIME.includes(f.type) && !ALLOWED_FILE_RE.test(f.name)) {
      toast({ title: 'صيغة غير مدعومة', description: 'المسموح: صور / PDF / Word / Excel / TXT / CSV', variant: 'destructive' })
      return
    }
    setReplacementFiles((prev) => ({ ...prev, [key]: f }))
  }

  const refreshUploadApplication = async (target: { id?: string; reference?: string; programId?: string }) => {
    if (user?.role === 'STUDENT') {
      const d = await api<{ applications?: any[]; application?: any }>('/api/admissions?mine=1')
      const apps = Array.isArray(d.applications) ? d.applications : (d.application ? [d.application] : [])
      const current = target.id
        ? apps.find(app => app.id === target.id && (!target.reference || app.reference === target.reference))
        : apps.find(app => app.programId === target.programId && ['UPLOADING_DOCUMENTS', 'STAGED'].includes(app.status))
      // Do not clear a known pending card on an expired session or
      // a response that omits this request.
      if (current || !target.id) {
        setMyApplications(apps)
        setMyAdmission(apps.find(app => blocksNewApplication(app)) || null)
        if (!current) return null
        setTracked((prev: any) => prev?.id === current.id ? current : prev)
        return current
      }
      // Older requests may not be in the recent list; fall back only to
      // the already known official reference, still subject to auth.
    }
    if (!target.id || !target.reference) return null
    const emailParam = trackEmail.trim() ? `&email=${encodeURIComponent(trackEmail.trim())}` : ''
    const phoneParam = trackPhoneLast4.trim() ? `&phoneLast4=${encodeURIComponent(trackPhoneLast4.trim())}` : ''
    const d = await api<{ application: any }>(`/api/admissions?ref=${encodeURIComponent(target.reference)}${emailParam}${phoneParam}`)
    if (d.application?.id !== target.id || d.application?.reference !== target.reference) return null
    setTracked(d.application)
    setMyAdmission((prev: any) => prev?.id === d.application.id ? d.application : prev)
    setMyApplications(prev => prev.map(item => item.id === d.application.id ? d.application : item))
    return d.application
  }

  const checkInterruptedApplication = async () => {
    if (!unverifiedUpload || uploadRecoveryBusy.current) return
    uploadRecoveryBusy.current = true
    setLoading(true)
    try {
      const current = await refreshUploadApplication(unverifiedUpload)
      if (!current && unverifiedUpload.id) throw new Error('تعذر العثور على الطلب المحدد في حسابك.')
      if (current?.canResumeDocumentUpload) {
        setReplacementFiles(prev => ({
          ...prev,
          ...Object.fromEntries(Object.entries(files).map(([type, file]) => [current.id + ':' + type, file])),
        }))
        if (!current.isStudyProgram) { setTracked(current); setTrackRef(current.reference); setActiveTab('track') }
        else setMyAdmission(current)
      }
      setUnverifiedUpload(null)
      setUploadRecoveryError(null)
    } catch (error: any) {
      setUploadRecoveryError({ appId: null, text: error?.message || 'تعذر التحقق من حالة الطلب. أعد المحاولة بعد عودة الاتصال.' })
    } finally {
      uploadRecoveryBusy.current = false
      setLoading(false)
    }
  }

  const submitPendingDocuments = async (app: any) => {
    if (initialSubmitBusy.current || uploadRecoveryBusy.current || !app.id || !app.reference || app.canResumeDocumentUpload !== true) return
    uploadRecoveryBusy.current = true
    setReplacementLoading(app.id)
    setUploadRecoveryError(null)
    let finalized = false
    try {
      // Re-read the official saved files before any retry. A lost response
      // from the previous upload must not cause us to re-upload a saved file.
      const current = await refreshUploadApplication(app)
      if (!current) throw new Error('تعذر التحقق من الطلب نفسه. سجّل الدخول بالحساب صاحب الطلب.')
      if (current.canResumeDocumentUpload !== true || !Array.isArray(current.pendingUploadDocs)) {
        toast({ title: 'حدّثت حالة الطلب', description: 'لا يوجد رفع معلّق متاح لهذا الطلب الآن.' })
        return
      }
      const pending: { type: string; label: string }[] = current.pendingUploadDocs
      const missing = pending.filter(doc => !replacementFiles[`${current.id}:${doc.type}`]?.size)
      if (missing.length > 0) {
        setUploadRecoveryError({ appId: app.id, text: 'اختر المستندات الناقصة: ' + missing.map(doc => doc.label).join('، ') })
        return
      }
      const optional: { type: string; label: string }[] = Array.isArray(current.optionalUploadDocs)
        ? current.optionalUploadDocs.filter((doc: { type: string }) => replacementFiles[`${current.id}:${doc.type}`]?.size)
        : []
      for (const doc of [...pending, ...optional]) {
        const fd = new FormData()
        fd.append('applicationId', current.id)
        fd.append('reference', current.reference)
        if (current.replacementUploadToken) fd.append('uploadToken', current.replacementUploadToken)
        fd.append('docType', doc.type)
        fd.append('file', replacementFiles[`${current.id}:${doc.type}`])
        await api('/api/admissions/files', { method: 'POST', body: fd })
      }
      const result = await api<{ message: string } & CampusSubmissionResult>('/api/admissions/finalize', {
        method: 'POST',
        body: JSON.stringify({ applicationId: current.id, reference: current.reference, uploadToken: current.replacementUploadToken || '', resume: true }),
      })
      finalized = true
      // Only this confirmed finalize response may emit an initial submission.
      // A later refresh or document replacement must never count as one.
      if (current.isStudyProgram === true && isInitialAdmissionUpload(current.status) && !current.documentReplacementRequest) {
        sendCampusStudySubmissionReceipt(window, result, current.id, current.reference)
      }
      setReplacementFiles(prev => Object.fromEntries(Object.entries(prev).filter(([key]) => !key.startsWith(current.id + ':'))))
      toast({ title: 'تم استكمال تقديم الطلب', description: result.message })
      clearApplyDraft()
      if (!await refreshUploadApplication(current)) throw new Error('تعذر تحديث حالة الطلب')
    } catch (error: any) {
      const detail = error?.message || 'تعذر الاتصال بالخدمة'
      const refreshed = !finalized ? await refreshUploadApplication(app).catch(() => null) : null
      if (error?.status === 401) {
        setLoginPrompt(true)
        setUploadRecoveryError({ appId: null, text: 'انتهت جلسة الدخول. سجّل الدخول بحساب صاحب الطلب ثم استكمل المستندات المحفوظة على نفس الطلب.' })
      } else if (refreshed && !['UPLOADING_DOCUMENTS', 'STAGED', 'DOCUMENTS_NEED_REPLACEMENT'].includes(refreshed.status)) {
        toast({ title: 'حدّثت حالة الطلب', description: 'تمت قراءة حالته الرسمية؛ لا حاجة لإعادة رفع المستندات.' })
      } else {
        setUploadRecoveryError({ appId: app.id, text: finalized
          ? 'تم استلام الطلب؛ تعذر تحديث الشاشة. حدّث صفحة التتبع.'
          : `لم يكتمل تقديم الطلب: ${detail}. الملفات التي وصلت تبقى محفوظة؛ أعد المحاولة على الطلب نفسه.` })
      }
    } finally {
      uploadRecoveryBusy.current = false
      setReplacementLoading(null)
    }
  }

  const pickFile = (type: string, f: File | null) => {
    setMissingDocs([])
    if (!f) {
      setFiles((prev) => {
        const next = { ...prev }
        delete next[type]
        return next
      })
      return
    }
    if (!f.size) {
      setFiles((prev) => { const next = { ...prev }; delete next[type]; return next })
      toast({ title: 'الملف فارغ', description: 'اختر ملفًا يحتوي على المستند المطلوب.', variant: 'destructive' })
      return
    }
    if (f.size > MAX_FILE_MB * 1024 * 1024) {
      toast({ title: 'الملف كبير جداً', description: `الحد الأقصى ${MAX_FILE_MB} ميجابايت للملف الواحد`, variant: 'destructive' })
      return
    }
    if (f.type && !ALLOWED_FILE_MIME.includes(f.type) && !ALLOWED_FILE_RE.test(f.name)) {
      toast({ title: 'صيغة غير مدعومة', description: 'المسموح: صور / PDF / Word / Excel / TXT / CSV', variant: 'destructive' })
      return
    }
    setFiles((prev) => ({ ...prev, [type]: f }))
  }

  const [loginPrompt, setLoginPrompt] = useState(false)

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!canSubmitStudentApplication) {
      toast({ title: 'حساب إداري غير مخصص للدراسة', description: 'استخدم حساب طالب منفصل لتقديم طلب الالتحاق والدفع، ويمكن للإدارة متابعة الطالب من صفحة معاينة طالب.', variant: 'destructive' })
      return
    }
    if (!user) {
      // بوابة الدخول: حفظ المسودة نصوصاً ثم رسالة وزر لشاشة الدخول.
      try { sessionStorage.setItem(APPLY_DRAFT_KEY, JSON.stringify({ form, selectedCategory, programId: selectedProgramId, specializationProgramId, studyModeChoice, acknowledged })) } catch (e) { console.warn('Failed to save application draft.', e) }
      setLoginPrompt(true)
      return
    }
    if (!selectedCategory) {
      toast({ title: 'تنبيه', description: 'يرجى اختيار نوع الطلب أولاً: برنامج دراسي أو خدمة مهنية', variant: 'destructive' })
      return
    }
    if (!selectedProgram || !selectedProgramId) {
      toast({ title: 'تنبيه', description: isServiceRequest ? 'يرجى اختيار الخدمة المطلوبة' : 'يرجى اختيار التخصص أو البرنامج المرغوب', variant: 'destructive' })
      return
    }
    if (isEquivalencyService && !specializationProgramId) {
      toast({ title: 'تنبيه', description: 'يرجى اختيار التخصص المطلوب للمعادلة', variant: 'destructive' })
      return
    }
    if (selectedProgram?.researchIntakeOpen === false) {
      toast({ title: 'التقديم مغلق', description: 'تقديم طلبات اعتماد الباحث الأكاديمي مغلق حالياً حتى اعتماد الإدارة للإعدادات وفتح التقديم.', variant: 'destructive' })
      return
    }
    if (selectedProgram?.registrationStatus && selectedProgram.registrationStatus !== 'OPEN') {
      toast({ title: 'التسجيل مغلق', description: 'التسجيل في هذا البرنامج غير مفتوح حالياً. يرجى اختيار برنامج آخر أو متابعة الإعلانات الرسمية عند إعادة فتح التسجيل.', variant: 'destructive' })
      return
    }
    const validationError = validateApplicantFullName(form.fullName, 3)
      || validatePhone(form.phone)
      || (!SUPPORTED_COUNTRIES.includes(form.country) ? 'يرجى اختيار الدولة من القائمة المعتمدة بدلاً من كتابتها يدوياً.' : null)
      || (!isServiceRequest || isEquivalencyService ? validateNationalIdOrPassport(form.nationalId, form.country) : null)
      || (!isServiceRequest && selectedRules?.minAge ? validateBirthDateForMinAge(form.birthDate, Number(selectedRules.minAge)) : null)
    if (validationError) {
      toast({ title: 'راجع البيانات الشخصية', description: validationError, variant: 'destructive' })
      return
    }
    if (form.fullNameEn.trim() && !/^[A-Za-z .'-]+$/.test(form.fullNameEn.trim())) {
      toast({ title: 'راجع الاسم الإنجليزي', description: "الاسم بالإنجليزي يجب أن يحتوي على حروف لاتينية ومسافات و . - ' فقط", variant: 'destructive' })
      return
    }
    const missing = missingRequiredDocs
    if (missing.length > 0) {
      setMissingDocs(missing.map((m) => m.label))
      toast({ title: 'المستندات غير مكتملة', description: `يرجى رفع: ${missing.map((m) => m.label).join('، ')}`, variant: 'destructive' })
      return
    }
    if (showCompletionStatement && completionStatement.trim().length < 20) {
      toast({ title: 'بيان الاستكمال مطلوب', description: 'طلبك السابق للباحث الأكاديمي مرفوض؛ اكتب بيان استكمال (20 حرفاً على الأقل) يوضح ما استكملته بناءً على سبب الرفض.', variant: 'destructive' })
      return
    }
    if (!acknowledged) {
      toast({ title: 'الإقرار مطلوب', description: 'يجب الموافقة على إقرار الطالب قبل تقديم الطلب', variant: 'destructive' })
      return
    }

    if (initialSubmitBusy.current || uploadRecoveryBusy.current || unverifiedUpload) return
    initialSubmitBusy.current = true
    setLoading(true)
    setUploadRecoveryError(null)
    let startedApplication: { id: string; reference: string } | null = null
    try {
      const fd = new FormData()
      Object.entries(form).forEach(([key, value]) => {
        if (value) fd.append(key, value)
      })
      fd.set('program', selectedProgram.titleAr)
      fd.set('fullName', form.fullName.trim().replace(/\s+/g, ' '))
      fd.set('phone', normalizePhone(form.phone))
      fd.append('programId', selectedProgramId)
      if (!isServiceRequest) {
        fd.append('studyModeChoice', studyModeChoice)
        if (studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER) {
          fd.append('deferredStudyAcknowledged', 'true')
        }
      }
      if (isEquivalencyService && specializationProgramId) fd.append('specializationProgramId', specializationProgramId)
      if (completionStatement.trim()) fd.append('completionStatement', completionStatement.trim())
      fd.append('acknowledged', 'true')
      fd.append('stagedUpload', 'true')

      // لا نرسل كل المرفقات دفعة واحدة حتى لا يصطدم الطلب بحد Vercel ويرجع HTTP 413.
      // ننشئ الطلب أولاً، ثم نرفع كل ملف في طلب مستقل، ثم نكمل التقديم ونصدر الفاتورة.
      const staged = await api<{ reference: string; applicationId: string; uploadToken: string | null; staged: boolean; existingOpen?: boolean; invoice?: any; message?: string }>('/api/admissions', { method: 'POST', body: fd })
      if (staged.existingOpen && !staged.staged) {
        if (!staged.reference) throw new Error(staged.message || 'سجّل الدخول بحساب صاحب الطلب لإكماله.')
        clearApplyDraft()
        setDone({ reference: staged.reference, invoice: staged.invoice || null })
        toast({ title: 'لديك طلب مفتوح', description: staged.message || 'أعدنا الطلب الحالي بدون إنشاء فاتورة جديدة.' })
        return
      }
      if (staged.applicationId && staged.reference) startedApplication = { id: staged.applicationId, reference: staged.reference }
      if (staged.existingOpen && staged.staged && startedApplication) {
        const current = await refreshUploadApplication(startedApplication)
        if (!current?.canResumeDocumentUpload) throw new Error('تعذر استرجاع الطلب المفتوح؛ حدّث حالة طلبك قبل استكمال الرفع.')
        setReplacementFiles(prev => ({
          ...prev,
          ...Object.fromEntries(Object.entries(files).map(([type, file]) => [current.id + ':' + type, file])),
        }))
        if (!current.isStudyProgram) { setTracked(current); setTrackRef(current.reference); setActiveTab('track') }
        else setMyAdmission(current)
        toast({ title: 'لديك طلب غير مكتمل', description: 'استكمل المستندات الناقصة على الطلب نفسه.' })
        return
      }
      if (!staged.uploadToken) throw new Error('رابط رفع الملفات غير متاح حالياً. حاول مرة أخرى أو تواصل مع الإدارة.')
      const docsToUpload = activeDocs.filter((d) => files[d.type])
      for (let i = 0; i < docsToUpload.length; i++) {
        const d = docsToUpload[i]
        const uploadFd = new FormData()
        uploadFd.append('applicationId', staged.applicationId)
        uploadFd.append('reference', staged.reference)
        uploadFd.append('uploadToken', staged.uploadToken)
        uploadFd.append('docType', d.type)
        uploadFd.append('file', files[d.type])
        toast({ title: 'جاري رفع المستندات', description: `رفع ${i + 1} من ${docsToUpload.length}: ${d.label}` })
        await api('/api/admissions/files', { method: 'POST', body: uploadFd })
      }
      const d = await api<{ reference: string; message: string; invoice: any } & CampusSubmissionResult>('/api/admissions/finalize', {
        method: 'POST',
        body: JSON.stringify({ applicationId: staged.applicationId, reference: staged.reference, uploadToken: staged.uploadToken, resume: true }),
      })
      setDone({ reference: d.reference, invoice: d.invoice || null })
      clearApplyDraft()
      try {
        if (!isServiceRequest) sendCampusStudySubmissionReceipt(window, d, staged.applicationId, staged.reference)
        window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
        document.documentElement.scrollTop = 0
        document.body.scrollTop = 0
        requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: 'auto' }))
      } catch (error) {
        console.warn('Failed to scroll after application submission.', error)
      }
      toast({ title: 'تم استلام الطلب', description: isServiceRequest ? 'تم تحويل طلب الخدمة للإدارة لتحديد المتطلبات والمتابعة' : 'سدد رسوم التقديم ليُحوَّل ملفك للإدارة للدراسة' })
    } catch (err: any) {
      if (err?.data?.code === 'RESEARCHER_RESUBMISSION_STATEMENT_REQUIRED') setResubmissionRequiredByServer(true)
      if (err?.data?.missing?.length) setMissingDocs(err.data.missing)
      if (err?.status === 401 || String(err?.message || '').includes('تسجيل الدخول')) setLoginPrompt(true)
      // The staging request or an upload response may have been lost after
      // the server saved it. Discover the owned request; never create one
      // as part of recovery. The selected File objects stay in memory only.
      const current = await refreshUploadApplication(startedApplication || { programId: selectedProgramId }).catch(() => null)
      if (current?.canResumeDocumentUpload) {
        setReplacementFiles(prev => ({
          ...prev,
          ...Object.fromEntries(Object.entries(files).map(([type, file]) => [current.id + ':' + type, file])),
        }))
        setUploadRecoveryError({ appId: current.id, text: `لم يكتمل تقديم الطلب: ${err?.message || 'تعذر الاتصال'}. استكمل المرفقات على الطلب نفسه.` })
        if (!current.isStudyProgram) { setTracked(current); setTrackRef(current.reference); setActiveTab('track') }
        else setMyAdmission(current)
      } else if (startedApplication && current && !['UPLOADING_DOCUMENTS', 'STAGED', 'DOCUMENTS_NEED_REPLACEMENT'].includes(current.status)) {
        toast({ title: 'حدّثت حالة الطلب', description: 'تمت قراءة حالته الرسمية؛ لا حاجة لإعادة رفع المستندات.' })
        return
      } else if (!current && (startedApplication || !err?.status || err.status >= 500)) {
        setUnverifiedUpload(startedApplication || { programId: selectedProgramId })
        setUploadRecoveryError({ appId: null, text: 'تعذر التحقق من حالة الرفع. افتح الطلب بعد عودة الاتصال لاستكماله، ولا تنشئ طلبًا آخر.' })
      }
      toast({ title: 'تعذر تقديم الطلب', description: err.message || 'حدث خطأ غير متوقع', variant: 'destructive' })
    } finally {
      initialSubmitBusy.current = false
      setLoading(false)
    }
  }

  const confirmSwitchToAi = async (directTarget?: any) => {
    const targetApp = directTarget || switchDialogApp
    if (!targetApp?.id) return
    setSwitchBusy(true)
    try {
      const res = await api<{ activated?: boolean; activationPending?: boolean; activationError?: string | null }>('/api/my/study-mode-switch', {
        method: 'POST',
        body: JSON.stringify({ admissionId: targetApp.id, targetMode: STUDENT_STUDY_MODES.AI_SELF_STUDY, confirmed: true }),
      })
      const switchedRef = targetApp.reference
      setSwitchDialogApp(null)
      if (res.activationError) {
        toast({
          title: 'تم حفظ التحويل للدراسة بالذكاء الاصطناعي — بانتظار إكمال التفعيل',
          description: res.activationError,
          variant: 'destructive',
        })
      } else {
        toast({
          title: 'تم التحويل مجاناً إلى الدراسة بالذكاء الاصطناعي',
          description: res.activated
            ? 'تم تفعيل قيدك الدراسي تلقائياً — يمكنك الآن الدخول لبوابة الطالب والبدء.'
            : 'تم تحويل مسار طلبك بنجاح بدون أي رسوم إضافية.',
        })
      }
      if (user?.role === 'STUDENT') {
        const mineData = await api<{ application: any | null; applications?: any[] }>('/api/admissions?mine=1').catch(() => null)
        if (mineData) {
          const apps = Array.isArray(mineData.applications) ? mineData.applications : (mineData.application ? [mineData.application] : [])
          const blockingApp = apps.find((item: any) => blocksNewApplication(item)) || null
          setMyApplications(apps)
          setMyAdmission(blockingApp)
        }
      }
      if (tracked && tracked.reference === switchedRef) {
        const emailParam = trackEmail.trim() ? `&email=${encodeURIComponent(trackEmail.trim())}` : ''
        const phoneParam = trackPhoneLast4.trim() ? `&phoneLast4=${encodeURIComponent(trackPhoneLast4.trim())}` : ''
        const refreshed = await api<{ application: any }>(`/api/admissions?ref=${encodeURIComponent(switchedRef)}${emailParam}${phoneParam}`).catch(() => null)
        if (refreshed?.application) setTracked(refreshed.application)
      }
    } catch (err: any) {
      toast({ title: 'تعذر التحويل حالياً', description: err?.message || 'حاول مرة أخرى', variant: 'destructive' })
    } finally {
      setSwitchBusy(false)
    }
  }

  const track = async (e?: React.FormEvent) => {
    e?.preventDefault()
    setTracking(true)
    setTrackError('')
    setTracked(null)
    try {
      const emailParam = trackEmail.trim() ? `&email=${encodeURIComponent(trackEmail.trim())}` : ''
      const phoneParam = trackPhoneLast4.trim() ? `&phoneLast4=${encodeURIComponent(trackPhoneLast4.trim())}` : ''
      const d = await api<{ application: any; verified?: boolean; verificationRequired?: boolean }>(`/api/admissions?ref=${encodeURIComponent(trackRef.trim())}${emailParam}${phoneParam}`)
      setTracked(d.application)
    } catch (e: any) {
      setTrackError(e.message || 'لم يتم العثور على الطلب')
    } finally {
      setTracking(false)
    }
  }

  const renderPendingDocuments = (app: any) => {
    if (!app || app.publicTracking) return null
    if (app.status === 'DOCUMENTS_NEED_REPLACEMENT' && !app.documentReplacementRequest) {
      return <p role="status" className="mt-4 rounded-xl bg-amber-50 p-3 text-xs font-bold">طلب الاستبدال غير مكتمل من جهة الإدارة. تواصل معها لتحديد المستندات المطلوبة.</p>
    }
    if (app.canResumeDocumentUpload !== true || !Array.isArray(app.pendingUploadDocs)) return null
    const pending: { type: string; label: string }[] = app.pendingUploadDocs
    const optional: { type: string; label: string }[] = Array.isArray(app.optionalUploadDocs) ? app.optionalUploadDocs : []
    const replacement = app.status === 'DOCUMENTS_NEED_REPLACEMENT'
    return (
      <section className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4" aria-label="استكمال مستندات الطلب">
        <h3 className="text-sm font-black text-[#0f2b46]">{replacement ? 'استكمال المرفقات المطلوبة للاستبدال' : 'طلب غير مكتمل — استكمال رفع المستندات'}</h3>
        {replacement && app.documentReplacementRequest?.note && <p className="mt-1 text-xs font-bold">{app.documentReplacementRequest.note}</p>}
        <p className="mt-1 text-xs font-bold">المستندات التي حُفظت لا تحتاج إلى إعادة رفع. بعد رفع الناقص اضغط إكمال تقديم الطلب نفسه.</p>
        {uploadRecoveryError && uploadRecoveryError.appId === app.id && <p role="alert" className="mt-2 text-xs font-bold text-red-700">{uploadRecoveryError.text}</p>}
        {pending.length === 0 && <p className="mt-3 text-sm font-bold text-emerald-700">جميع المستندات المطلوبة محفوظة. أكمل تقديم الطلب.</p>}
        {(pending.length > 0 || optional.length > 0) && (
          <div className="mt-3 space-y-2">
            {[...pending, ...optional].map(doc => {
              const selected = replacementFiles[`${app.id}:${doc.type}`]
              return <div key={doc.type} className="rounded-xl bg-white p-3">
                <Label className="text-xs font-black" htmlFor={`resume-${app.id}-${doc.type}`}>{doc.label}{optional.some(item => item.type === doc.type) ? ' (اختياري)' : ''}</Label>
                <Input id={`resume-${app.id}-${doc.type}`} type="file" className="mt-2 text-xs"
                  accept=".jpg,.jpeg,.png,.webp,.heic,.heif,.pdf,.doc,.docx,.xlsx,.xls,.txt,.csv"
                  onChange={event => pickReplacementFile(app.id, doc.type, event.currentTarget.files?.[0] || null)} />
                {selected && <p className="mt-1 text-xs font-bold text-emerald-700">تم الاختيار: {selected.name}</p>}
              </div>
            })}
          </div>
        )}
        {!user && loginPrompt && <Button type="button" variant="outline" className="mt-3" onClick={() => { setPendingReturnView('apply'); navigate('auth') }}>تسجيل الدخول بحساب صاحب الطلب</Button>}
        <Button type="button" onClick={() => void submitPendingDocuments(app)} disabled={replacementLoading === app.id}
          className="mt-4 bg-[#0f2b46] text-[#f5f0e1]">
          {replacementLoading === app.id ? 'جارٍ الاستكمال…' : 'إكمال تقديم الطلب'}
        </Button>
      </section>
    )
  }

  const renderAdmissionStatusCard = (app: any) => {
    const isStudyApp = app.isStudyProgram !== false
    const baseStatus = statusLabelFor(app)
    const status = !isStudyApp && app.status === 'RESULT_APPROVED'
      ? { text: 'تم اعتماد الخدمة', cls: 'bg-emerald-100 text-emerald-700' }
      : !isStudyApp && app.status === 'CERTIFIED'
        ? { text: 'تم تسليم الخدمة', cls: 'bg-emerald-100 text-emerald-700' }
        : baseStatus
    const rawInvoices: TrackedInvoice[] = sortInvoicesNewest(Array.isArray(app.payments) ? app.payments : [])
    const tuitionPlan: TrackedTuitionPlan | null = app.tuitionPlan || null
    const hasInstallmentInvoices = rawInvoices.some((p) => p.purpose === 'TUITION_INSTALLMENT')
    const hasTuitionProgress = isStudyApp && !!tuitionPlan && tuitionPlan.totalTuition > 0 && (tuitionPlan.paidTuition > 0 || hasInstallmentInvoices || app.hasPaidRefund === true)
    const invoices = rawInvoices.filter((p) => !(hasTuitionProgress && p.purpose === 'TUITION' && !isSettledInvoice(p)))
    const unpaid = invoices.filter((p) => !isSettledInvoice(p))
    const feeInvoice = unpaid.find((p) => p.purpose === 'APPLICATION_FEE') || null
    const installmentPayable = unpaid.find((p) => p.purpose === 'TUITION_INSTALLMENT') || null
    const fullTuitionPayable = hasTuitionProgress ? null : (unpaid.find((p) => p.purpose === 'TUITION') || null)
    const tuition = installmentPayable || fullTuitionPayable || unpaid.find((p) => p.purpose !== 'APPLICATION_FEE') || null
    const payable = app.status === 'AWAITING_TUITION' ? tuition : app.status === 'AWAITING_FEE' ? feeInvoice : (tuition || feeInvoice)
    const reservedSeat = isStudyApp && app.cohortRegistration === 'RESERVED'
    const waitingPreparation = isStudyApp && app.cohortRegistration === 'WAITING_PREPARATION'
    const waitingForPlanReview = isStudyApp && app.cohortRegistration === 'PLAN_DISABLED'
    const isStudyFinalActive = isStudyApp && !reservedSeat && !waitingPreparation && ['SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED', 'CERTIFIED'].includes(app.status)
    const isServiceApproved = !isStudyApp && ['RESULT_APPROVED', 'CERTIFIED'].includes(app.status)
    const tuitionSummaryActive = hasTuitionProgress && !!tuitionPlan && tuitionPlan.totalTuition > 0
    const tuitionTotal = Number(tuitionPlan?.totalTuition || 0)
    const tuitionPaid = Number(tuitionPlan?.paidTuition || 0)
    const tuitionRemaining = Number(tuitionPlan?.remainingTuition || 0)
    const canCreateRemainingInvoice = tuitionSummaryActive && !installmentPayable && tuitionRemaining > 0 && app.id
    const headline = waitingForPlanReview
      ? 'بانتظار مراجعة التسجيل المؤجل'
      : reservedSeat
      ? 'حُجز لك مقعد انتظار'
      : waitingPreparation && app.status === 'AWAITING_TUITION'
      ? 'مسجل في مسار المحاضر البشري — بانتظار التجهيز وإطلاق الدفعة'
      : app.status === 'DOCUMENTS_NEED_REPLACEMENT'
      ? 'مطلوب استبدال مستندات قبل متابعة الطلب'
      : app.status === 'AWAITING_TUITION'
        ? 'تمت الموافقة المبدئية على طلبك'
        : app.status === 'UNDER_REVIEW'
          ? (isStudyApp ? 'طلبك قيد دراسة الإدارة' : 'طلب الخدمة قيد مراجعة الإدارة')
          : app.status === 'AWAITING_FEE'
            ? `تم استلام طلبك — ${baseStatus.text}`
            : isStudyFinalActive && isStudyApp
              ? 'تم تفعيل قيدك الدراسي'
              : isServiceApproved
                ? 'تم اعتماد طلب الخدمة'
                : app.status === 'REJECTED'
                  ? 'تمت مراجعة طلبك'
                  : (isStudyApp ? 'حالة طلب الالتحاق' : 'حالة طلب الخدمة')

    return (
      <Card className="mx-auto mt-6 max-w-3xl border-[#c9a227]/40 bg-white shadow-xl">
        <CardContent className="p-6 sm:p-8">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <Badge className={`${status.cls} hover:opacity-100`}>{status.text}</Badge>
              <h2 className="mt-3 text-xl font-black text-[#0f2b46]">{headline}</h2>
              <p className="mt-2 text-sm font-bold leading-7 text-slate-600">{app.nextAction || 'تابع تعليمات الإدارة لإكمال ملفك.'}</p>
            </div>
            <div className="rounded-xl bg-[#0f2b46] px-4 py-3 text-center text-[#f5f0e1]">
              <p className="text-[10px] font-bold opacity-70">كود الطلب</p>
              <p className="break-all font-mono text-sm font-black text-[#e0b83a] sm:text-lg" dir="ltr">{app.reference}</p>
            </div>
          </div>

          <div className="mt-5 rounded-2xl border border-[#c9a227]/20 bg-[#f7edd0]/40 p-4">
            <div className="grid gap-3 text-xs font-bold text-slate-600 sm:grid-cols-2">
              <p><b className="text-[#0f2b46]">{isStudyApp ? 'الطالب' : 'العميل'}:</b> {app.fullName}</p>
              <p><b className="text-[#0f2b46]">{isStudyApp ? 'البرنامج' : 'الخدمة'}:</b> {app.program}</p>
              <p><b className="text-[#0f2b46]">تاريخ الطلب:</b> {app.createdAt ? new Date(app.createdAt).toLocaleDateString('ar-EG') : '—'}</p>
              {isStudyApp ? <p><b className="text-[#0f2b46]">المشرف:</b> {app.supervisorName || 'لم يعين بعد'}</p> : <p><b className="text-[#0f2b46]">نوع الطلب:</b> خدمة عابرة</p>}
              {isStudyApp && (app.studyModeLabel || app.studyModeChoice) && (
                <p className="sm:col-span-2">
                  <b className="text-[#0f2b46]">آلية الدراسة:</b> {app.studyModeLabel || studyModeLabelAr(app.studyModeChoice)}
                  {app.studyModeSwitchedAt ? ' (تم التحويل مجاناً)' : ''}
                </p>
              )}
            </div>
          </div>

          {app.canSwitchToAiSelfStudy && (
            <div className="mt-4 flex flex-col gap-3 rounded-2xl border border-sky-200 bg-sky-50/70 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-xs leading-6 text-sky-950">
                <p className="font-black text-[#0f2b46]">هل ترغب في البدء الفوري دون انتظار الدفعة البشرية؟</p>
                <p className="mt-0.5 font-semibold">يمكنك التحويل مجاناً (0$) إلى مسار الدراسة بالذكاء الاصطناعي والاحتفاظ بكامل مدفوعاتك، قبل إطلاق الدفعة فقط.</p>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => setSwitchDialogApp(app)}
                className="shrink-0 border-[#0f2b46] font-extrabold text-[#0f2b46] hover:bg-[#0f2b46] hover:text-[#f5f0e1]"
              >
                التحويل مجاناً إلى الذكاء الاصطناعي
              </Button>
            </div>
          )}

          {app.canResumeAiActivation && (
            <div className="mt-4 flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-xs leading-6 text-amber-950">
                <p className="font-black text-[#0f2b46]">تم حفظ التحويل للدراسة بالذكاء الاصطناعي — بانتظار إكمال التفعيل</p>
                <p className="mt-0.5 font-semibold">تم تحرير مقعد الانتظار وحفظ مسارك المجاني؛ اضغط لاستكمال التفعيل دون أي رسوم.</p>
              </div>
              <Button
                type="button"
                disabled={switchBusy}
                onClick={() => void confirmSwitchToAi(app)}
                className="shrink-0 bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]"
              >
                {switchBusy ? 'جارٍ التفعيل…' : 'استكمال تفعيل الدراسة بالذكاء الاصطناعي'}
              </Button>
            </div>
          )}

          {renderPendingDocuments(app)}

          {!isStudyApp && app.serviceWorkflow && (
            <div className="mt-5 rounded-2xl border border-purple-100 bg-purple-50/70 p-4">
              <div className="mb-3">
                <h3 className="text-sm font-black text-[#0f2b46]">{app.serviceWorkflow.workflow?.title || 'مسار تنفيذ الخدمة'}</h3>
                <p className="mt-1 text-xs font-bold leading-6 text-slate-600">{app.serviceWorkflow.workflow?.summary || 'تتابع الإدارة طلب الخدمة حتى الدفع والتسليم.'}</p>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {app.serviceWorkflow.stages?.map((stage: any, idx: number) => (
                  <div key={`${app.reference}-${stage.id}`} className={`rounded-xl border p-3 text-xs ${stage.state === 'done' ? 'border-emerald-100 bg-emerald-50 text-emerald-800' : stage.state === 'active' ? 'border-purple-200 bg-white text-purple-800' : 'border-slate-100 bg-slate-50 text-slate-500'}`}>
                    <p className="font-black">{stage.state === 'done' ? <CheckCircle2 className="ml-1 inline h-4 w-4" /> : <span className="ml-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-slate-200 text-[9px]">{idx + 1}</span>}{stage.label}</p>
                    <p className="mt-1 leading-5 opacity-80">{stage.description}</p>
                  </div>
                ))}
              </div>
              <p className="mt-3 rounded-xl bg-white px-3 py-2 text-xs font-bold leading-6 text-purple-800">المرحلة الحالية: {app.serviceWorkflow.activeStage?.label} — {app.serviceWorkflow.clientNextAction || app.nextAction}</p>
            </div>
          )}

          {app.status === 'AWAITING_TUITION' && !app.cohortRegistration && (
            <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-bold leading-7 text-emerald-800">
              <CheckCircle2 className="ml-1 inline h-5 w-5" />
              مبروك، تمت الموافقة على طلبك بعد دراسة الملف. الخطوة التالية هي سداد الرسوم الدراسية لاستكمال التسجيل النهائي وفتح البرنامج والكتب والاختبارات.
            </div>
          )}

          {tuitionSummaryActive && (
            <div className="mt-5 rounded-2xl border border-[#c9a227]/30 bg-[#fffaf0] p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-black text-[#0f2b46]">خطة الرسوم الدراسية للبرنامج</p>
                  <p className="mt-1 text-xs font-bold leading-6 text-amber-700">
                    سعر البرنامج: {tuitionTotal}$ — المسدد: {tuitionPaid}$ — المتبقي: {tuitionRemaining}$
                  </p>
                  <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">
                    لا يُحسب المتبقي من الفاتورة الأصلية إذا تم السداد على دفعات؛ يتم احتسابه من إجمالي الرسوم ناقص الدفعات المسددة.
                  </p>
                </div>
                {waitingForPlanReview ? null : installmentPayable ? (
                  <Button
                    onClick={() => openStudentPayments(installmentPayable.invoiceNo)}
                    className="bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]"
                  >
                    <CreditCard className="ml-2 h-4 w-4" /> ادفع الدفعة المستحقة من بوابة الطالب
                  </Button>
                ) : canCreateRemainingInvoice ? (
                  <Button
                    onClick={() => openStudentPayments()}
                    className="bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]"
                  >
                    <CreditCard className="ml-2 h-4 w-4" /> إدارة التقسيط والدفعات من بوابة الطالب
                  </Button>
                ) : null}
              </div>
            </div>
          )}

          {!waitingForPlanReview && payable && !(tuitionSummaryActive && ['TUITION', 'TUITION_INSTALLMENT'].includes(payable.purpose)) && (
            <div className="mt-5 flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-black text-[#0f2b46]">{payable.description}</p>
                <p className="mt-1 text-xs font-bold text-amber-700">المبلغ المطلوب: {payable.amount}$ — الفاتورة <span dir="ltr">{payable.invoiceNo}</span></p>
              </div>
              <Button
                onClick={() => openStudentPayments(payable.invoiceNo)}
                className="bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]"
              >
                <CreditCard className="ml-2 h-4 w-4" /> {payable.purpose === 'SERVICE_FEE' ? 'ادفع رسوم الخدمة من بوابة الطالب' : 'ادفع رسوم التقديم من بوابة الطالب'}
              </Button>
            </div>
          )}

          {isStudyFinalActive && (
            <div className="mt-5 flex flex-col gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm font-bold leading-7 text-emerald-800">تم استكمال التسجيل. يمكنك متابعة الدراسة والكتب والاختبارات من بوابة الطالب.</p>
              <Button onClick={() => navigate('dashboard')} className="bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
                <GraduationCap className="ml-2 h-4 w-4" /> دخول بوابة الطالب
              </Button>
            </div>
          )}

          {isServiceApproved && (
            <div className="mt-5 flex flex-col gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm font-bold leading-7 text-emerald-800">تم اعتماد طلب الخدمة. تابع الدفعات والمخرجات التي تنشرها الإدارة من بوابة العميل.</p>
              <Button onClick={() => navigate('dashboard')} className="bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
                <ClipboardList className="ml-2 h-4 w-4" /> دخول بوابة العميل
              </Button>
            </div>
          )}

          {invoices.length > 0 && (
            <div className="mt-5 space-y-2">
              <h3 className="text-sm font-black text-[#0f2b46]">فواتير الطلب</h3>
              {invoices.map((inv) => (
                <div key={inv.invoiceNo} className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 ${isSettledInvoice(inv) ? 'border-emerald-200 bg-emerald-50/50' : 'border-amber-200 bg-amber-50/50'}`}>
                  <div>
                    <p className="text-xs font-black text-[#0f2b46]">{inv.description}</p>
                    <p className="mt-1 font-mono text-[10px] font-bold text-slate-500" dir="ltr">{inv.invoiceNo}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-black text-[#0f2b46]">{inv.amount}$</span>
                    <Badge className={isSettledInvoice(inv) ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>{invoiceStatusLabel(inv.status)}</Badge>
                  </div>
                </div>
              ))}
            </div>
          )}

          {app.status === 'REJECTED' && (
            <div className="mt-5 rounded-2xl border border-red-200 bg-red-50 p-4 text-xs font-bold leading-6 text-red-700">
              {app.rejectionReason ? <>سبب الرفض: {app.rejectionReason} — يمكنك إعادة التقديم مع بيان استكمال من نموذج التقديم.</> : 'يمكنك التواصل مع الإدارة لمعرفة سبب القرار أو تقديم طلب جديد عند السماح بذلك.'}
            </div>
          )}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="aact-fade-in mx-auto max-w-6xl px-4 py-10">
      <div className="mb-8 text-center">
        <Badge className="mb-3 border-[#c9a227]/50 bg-[#c9a227]/10 text-[#a8841a] hover:bg-[#c9a227]/10">
          <ClipboardList className="ml-1 h-3.5 w-3.5" /> طلبات الأكاديمية وخدماتها
        </Badge>
        <h1 className="text-2xl font-black text-[#0f2b46] sm:text-3xl">تقديم طلب برنامج دراسي أو خدمة مهنية</h1>
        <p className="mx-auto mt-3 max-w-2xl text-sm leading-relaxed text-slate-600">
          تابع طلب البرنامج الدراسي من بوابة الطالب. في البرامج المؤجّلة تبدأ الدراسة عند إطلاق الدفعة. تظهر مخرجات الخدمات المهنية في بوابة العميل.
        </p>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} dir="rtl" className="w-full">
        <TabsList className="mx-auto grid w-full max-w-md grid-cols-2">
          <TabsTrigger value="apply" className="text-xs font-bold sm:text-sm">طلب خدمة/التحاق</TabsTrigger>
          <TabsTrigger value="track" className="text-xs font-bold sm:text-sm">تتبع طلبك</TabsTrigger>
        </TabsList>

        <TabsContent value="apply">
          {done ? (
            <Card className="mx-auto mt-6 max-w-2xl border-emerald-200 bg-emerald-50/50">
              <CardContent className="p-8 text-center">
                <Banknote className="mx-auto mb-4 h-14 w-14 text-amber-500" />
                <h2 className="text-xl font-black text-[#0f2b46]">{isServiceRequest ? 'تم استلام طلب الخدمة' : 'تم استلام طلب الالتحاق'}</h2>
                <div className="mx-auto mt-4 w-fit max-w-full rounded-xl border border-emerald-200 bg-white px-6 py-4">
                  <div className="text-xs font-bold text-slate-500">كود تتبع حالة طلبك</div>
                  <div className="mt-1 break-all font-mono text-lg font-black text-[#0f2b46] sm:text-2xl" dir="ltr">{done.reference}</div>
                </div>
                <p className="mx-auto mt-4 max-w-md rounded-lg bg-white px-3 py-2 text-[11px] font-bold leading-relaxed text-[#0f2b46]">
                  تم إرسال رسالة إلى بريدك {form.email} تتضمن كود التتبع {done.reference}{done.invoice ? ` وفاتورة رسوم التقديم ${done.invoice.invoiceNo} بمبلغ ${done.invoice.amount}$ ورابط الدفع` : ''} — تفقد بريدك (حتى صندوق الرسائل غير المرغوبة).
                </p>
                {done.invoice && (
                  <>
                    <p className="mx-auto mt-4 max-w-md text-xs font-bold leading-relaxed text-amber-700">
                      تم إنشاء فاتورة رسوم التقديم وحجز المقعد ({done.invoice.amount}$ غير مستردة). سيتم الدفع من مركز الدفعات نفسه داخل بوابة الطالب.
                    </p>
                    <Button onClick={() => openStudentPayments(done.invoice?.invoiceNo)} className="mt-4 bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]">
                      <CreditCard className="ml-2 h-4 w-4" /> الانتقال إلى بوابة الطالب لإتمام الدفع
                    </Button>
                  </>
                )}
                {done.invoice === null && (
                  <p className="mx-auto mt-4 max-w-md text-sm font-bold leading-relaxed text-emerald-700">
                    طلبك الآن قيد دراسة الإدارة. ستصلك تعليمات المتابعة أو التسعير أو موعد الاستشارة حسب طبيعة الخدمة.
                  </p>
                )}
                <Button type="button" variant="outline" onClick={() => { setDone(null); setActiveTab('apply') }} className="mt-5 border-[#c9a227]/50 font-black text-[#a8841a]">
                  تقديم طلب آخر
                </Button>
              </CardContent>
            </Card>
          ) : myAdmissionLoading ? (
            <Card className="mx-auto mt-6 max-w-2xl border-[#0f2b46]/10">
              <CardContent className="flex h-44 flex-col items-center justify-center gap-3 text-center">
                <Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" />
                <p className="text-sm font-black text-[#0f2b46]">جاري فحص طلبك الحالي...</p>
                <p className="text-xs font-bold text-slate-400">إذا كان لديك طلب دراسي نشط ستظهر حالته، أما الخدمات السابقة فلا تمنع تقديم طلب جديد.</p>
              </CardContent>
            </Card>
          ) : myAdmission && myAdmission.status !== 'REJECTED' ? (
            renderAdmissionStatusCard(myAdmission)
          ) : (
            <Card className="mx-auto mt-6 max-w-3xl border-[#0f2b46]/15 shadow-xl">
              <CardContent className="p-6 sm:p-8">
                {selectedProgram?.researchIntakeOpen === false && (
                  <div className="mb-5 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm font-black leading-7 text-amber-900">
                    تقديم طلبات اعتماد الباحث الأكاديمي مغلق حالياً حتى اعتماد الإدارة للإعدادات وفتح التقديم. لن يُقبل إرسال الطلب قبل ذلك.
                  </div>
                )}
                {recentApplications.length > 0 && (
                  <div className="mb-5 rounded-2xl border border-[#c9a227]/30 bg-[#f7edd0]/40 p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-black text-[#0f2b46]">طلباتك السابقة والحالية</p>
                        <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">يمكنك تقديم طلب جديد الآن، مع الاحتفاظ بسجل الخدمات أو البرامج السابقة في التتبع وبوابة العميل/الطالب.</p>
                      </div>
                      <Badge className="bg-white text-[#a8841a] hover:bg-white">{recentApplications.length} طلب</Badge>
                    </div>
                    <div className="grid gap-2">
                      {recentApplications.map((app: any) => {
                        const status = statusLabelFor(app)
                        return (
                          <div key={app.reference} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs">
                            <div className="min-w-0">
                              <p className="truncate font-black text-[#0f2b46]">{app.program}</p>
                              <p className="mt-0.5 font-bold text-slate-500"><span dir="ltr">{app.reference}</span> — {app.isStudyProgram ? 'برنامج دراسي' : 'خدمة عابرة'}</p>
                            </div>
                            <div className="flex items-center gap-2">
                              <Badge className={status.cls}>{status.text}</Badge>
                              <Button type="button" size="sm" variant="outline" onClick={() => { setTracked(app); setTrackRef(app.reference); setTrackError(''); setActiveTab('track') }} className="h-8 border-[#c9a227]/50 text-[11px] font-black text-[#a8841a]">عرض</Button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
                <h2 className="mb-1 text-lg font-black text-[#0f2b46]">{isServiceRequest ? 'نموذج طلب الخدمة الإلكتروني' : 'نموذج طلب القبول الإلكتروني'}</h2>
                <p className="mb-6 text-xs text-slate-500">{isServiceRequest ? 'أكمل بياناتك واشرح احتياجك لتتمكن الإدارة من دراسة الطلب والمتابعة.' : 'أكمل البيانات التالية بدقة لدراسة ملفك والالتحاق بالبرنامج.'}</p>

                {!canSubmitStudentApplication && (
                  <div className="mb-5 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-bold leading-6 text-red-700">
                    <FileWarning className="ml-1 inline h-4 w-4" />
                    أنت داخل بحساب إدارة/مشرف. لا يتم تقديم طلبات الطلاب أو الدفع من حساب الإدارة حتى لا تختلط صلاحيات الإدارة بالسجل الأكاديمي. سجّل خروجك ثم أنشئ/ادخل بحساب طالب منفصل، وبعدها يمكن للإدارة متابعة الطالب من صفحة معاينة طالب.
                  </div>
                )}

                <form onSubmit={submit} className="space-y-5">
                  {uploadRecoveryError && !uploadRecoveryError.appId && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-bold text-red-700">{uploadRecoveryError.text}</p>}
                  {unverifiedUpload && <Button type="button" variant="outline" disabled={loading} onClick={() => void checkInterruptedApplication()}>تحقق من حالة الطلب قبل إعادة المحاولة</Button>}
                  {loginPrompt && (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-center">
                      <p className="text-sm font-black text-[#0f2b46]">نرجو تسجيل الدخول لاستكمال الطلب</p>
                      <p className="mt-1 text-[11px] font-bold text-slate-500">بعد تسجيل الدخول في هذا التبويب، ستعود إلى بياناتك ومرفقاتك لتراجع الطلب وترسله.</p>
                      <Button type="button" className="mt-3 bg-[#0f2b46] font-bold text-[#f5f0e1]" onClick={() => { loginFiles = { ...files }; setPendingReturnView('apply'); navigate('auth') }}>تسجيل الدخول</Button>
                    </div>
                  )}
                  <section className="rounded-xl border border-[#c9a227]/40 bg-white">
                    <div className="border-b border-[#c9a227]/30 bg-[#f7edd0]/50 px-4 py-2.5">
                      <h3 className="text-sm font-black text-[#0f2b46]">1. البيانات الشخصية والبرنامج</h3>
                    </div>
                    <div className="space-y-4 p-4">
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-2">
                          <Label htmlFor="ad-name">الاسم الكامل *</Label>
                          <Input id="ad-name" required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} placeholder="الاسم الثلاثي على الأقل كما في الوثائق" />
                          <p className="text-[10px] font-bold text-slate-400">يجب أن يحتوي الاسم على 3 مقاطع على الأقل دون اختصارات.</p>
                          <div className="pt-2">
                            <Label htmlFor="ad-name-en">الاسم بالإنجليزي كما سيظهر على الشهادة (اختياري)</Label>
                            <Input id="ad-name-en" dir="ltr" className="mt-1 text-left" value={form.fullNameEn} onChange={(e) => setForm({ ...form, fullNameEn: e.target.value })} placeholder="John Smith" />
                            <p className="mt-1 text-[10px] font-bold text-slate-400">حروف لاتينية ومسافات و . - ' فقط.</p>
                          </div>
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="ad-nid" className="flex items-center gap-1"><IdCard className="h-3.5 w-3.5 text-[#a8841a]" /> رقم الهوية / جواز السفر {(!isServiceRequest || isEquivalencyService) ? '*' : '(اختياري)'}</Label>
                          <Input id="ad-nid" required={!isServiceRequest || isEquivalencyService} dir="ltr" className="text-left" value={form.nationalId} onChange={(e) => setForm({ ...form, nationalId: e.target.value })} placeholder="رقم الهوية أو الرقم الوطني أو جواز السفر" />
                          {(!isServiceRequest || isEquivalencyService) && <p className="text-[10px] font-bold text-slate-400">يقبل النظام أرقام الهويات الدولية وجوازات السفر من 5 إلى 25 خانة.</p>}
                        </div>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-3">
                        <div className="space-y-2">
                          <Label htmlFor="ad-country">الدولة *</Label>
                          <Select value={form.country} onValueChange={(v) => setForm({ ...form, country: v })}>
                            <SelectTrigger id="ad-country"><SelectValue placeholder="اختر الدولة من القائمة" /></SelectTrigger>
                            <SelectContent className="max-h-72">
                              {SUPPORTED_COUNTRIES.map((country) => <SelectItem key={country} value={country}>{country}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="ad-birth" className="flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5 text-[#a8841a]" /> تاريخ الميلاد {selectedRules?.minAge ? '*' : ''}</Label>
                          <BirthDateField value={form.birthDate} required={!isServiceRequest && !!selectedRules?.minAge}
                            onChange={birthDate => setForm(previous => ({ ...previous, birthDate }))} />
                          {selectedRules?.minAge && <p className="text-[10px] font-bold text-slate-400">سيتم التحقق من شرط العمر الأدنى: {selectedRules.minAge} سنة.</p>}
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="ad-address" className="flex items-center gap-1"><MapPin className="h-3.5 w-3.5 text-[#a8841a]" /> العنوان</Label>
                          <Input id="ad-address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
                        </div>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-2">
                          <Label htmlFor="ad-email">البريد الإلكتروني *</Label>
                          <Input id="ad-email" type="email" required dir="ltr" className="text-left" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="ad-phone">الهاتف / واتساب *</Label>
                          <Input id="ad-phone" required dir="ltr" className="text-left" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} onBlur={() => setForm((f) => ({ ...f, phone: normalizePhone(f.phone) }))} placeholder="+970598400510" />
                          <p className="text-[10px] font-bold text-slate-400">استخدم صيغة دولية عند الإمكان، من 8 إلى 15 رقماً.</p>
                        </div>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-3">
                        <div className="space-y-2">
                          <Label>المؤهل العلمي *</Label>
                          <Select value={form.education} onValueChange={(v) => setForm({ ...form, education: v })}>
                            <SelectTrigger><SelectValue placeholder="اختر المؤهل" /></SelectTrigger>
                            <SelectContent>
                              {Object.entries(EDUCATION_LABEL).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="space-y-2">
                          <Label>نوع الطلب *</Label>
                          <Select
                            value={selectedCategory}
                            onValueChange={(v) => {
                              if (!v) return
                              urlProgramConsumed.current = true
                              setSelectedCategory(v)
                              setChosenProgramId('')
                              setSpecializationProgramId('')
                              setForm((f) => ({ ...f, program: '' }))
                            }}
                          >
                            <SelectTrigger><SelectValue placeholder="اختر برنامجاً دراسياً أو خدمة مهنية" /></SelectTrigger>
                            <SelectContent>
                              {availableCategories.map((c) => <SelectItem key={c} value={c}>{PROGRAM_CATEGORY_LABEL[c] || c}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="space-y-2">
                          <Label>{selectedCategory === 'SERVICE' ? 'الخدمة المطلوبة *' : selectedCategory === 'MASTERS' || selectedCategory === 'DOCTORATE' ? 'التخصص المطلوب *' : 'البرنامج / الدبلوم *'}</Label>
                          <Select value={selectedProgramId} onValueChange={(v) => {
                            const selected = filteredPrograms.find((p) => p.id === v)
                            if (!selected) return
                            urlProgramConsumed.current = true
                            setChosenProgramId(selected.id)
                            setSpecializationProgramId('')
                            setForm((f) => ({ ...f, program: selected.titleAr }))
                          }} disabled={!selectedCategory}>
                            <SelectTrigger><SelectValue placeholder={selectedCategory === 'SERVICE' ? 'اختر الخدمة المطلوبة' : selectedCategory ? 'اختر التخصص أو البرنامج' : 'اختر نوع الطلب أولاً'} /></SelectTrigger>
                            <SelectContent className="max-h-72">
                              {filteredPrograms.map((p) => (
                                <SelectItem key={p.id} value={p.id}>
                                  {(p.category === 'MASTERS' || p.category === 'DOCTORATE') ? (p.specialty || p.titleAr) : p.titleAr} {p.price != null ? `— ${p.price}${"$"}` : ''}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      {isEquivalencyService && (
                        <div className="space-y-2">
                          <Label>التخصص المطلوب للمعادلة *</Label>
                          <Select value={specializationProgramId} onValueChange={setSpecializationProgramId}>
                            <SelectTrigger><SelectValue placeholder="اختر التخصص" /></SelectTrigger>
                            <SelectContent className="max-h-72">
                              {specializationOptions.map((p) => (
                                <SelectItem key={p.id} value={p.id}>
                                  {(p.category === 'MASTERS' || p.category === 'DOCTORATE') ? (p.specialty || p.titleAr) : p.titleAr} — {PROGRAM_CATEGORY_LABEL[p.category] || p.category}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <p className="text-[10px] font-bold text-slate-400">اختر التخصص الذي تريد معادلة مؤهلك فيه — الإدارة تجهز امتحانه عند وصول طلبك، ولا يُرسَل رابط الامتحان إلا بعد سداد رسوم الخدمة.</p>
                        </div>
                      )}

                      {!isServiceRequest && selectedProgram && (
                        <div className="space-y-3 rounded-xl border border-[#0f2b46]/15 bg-slate-50/70 p-4" data-testid="study-mode-selector">
                          <div>
                            <Label className="text-xs font-black text-[#0f2b46]">اختر آلية الدراسة *</Label>
                            <p className="mt-0.5 text-[11px] font-bold text-slate-500">اختر المسار المناسب لك — بنفس الرسوم الدراسية للبرنامج.</p>
                          </div>
                          <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="اختر آلية الدراسة">
                            <button
                              type="button"
                              role="radio"
                              aria-checked={studyModeChoice === STUDENT_STUDY_MODES.AI_SELF_STUDY}
                              onClick={() => setStudyModeChoice(STUDENT_STUDY_MODES.AI_SELF_STUDY)}
                              className={`min-w-0 rounded-xl border-2 p-3.5 text-right transition ${
                                studyModeChoice === STUDENT_STUDY_MODES.AI_SELF_STUDY
                                  ? 'border-[#0f2b46] bg-white shadow-sm ring-2 ring-[#c9a227]/40'
                                  : 'border-slate-200 bg-white/70 hover:border-slate-300'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-black text-[#0f2b46]">الدراسة بالذكاء الاصطناعي</span>
                                <span className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${studyModeChoice === STUDENT_STUDY_MODES.AI_SELF_STUDY ? 'border-[#0f2b46] bg-[#0f2b46] text-[#e0b83a]' : 'border-slate-300'}`}>
                                  {studyModeChoice === STUDENT_STUDY_MODES.AI_SELF_STUDY ? '✓' : ''}
                                </span>
                              </div>
                              <p className="mt-1.5 text-[11px] font-bold leading-5 text-slate-600">
                                ابدأ الدراسة فوراً بعد استيفاء شروط القبول والسداد عبر الكتب المعتمدة والمشرف الذكي، بنفس الرسوم الدراسية.
                              </p>
                            </button>

                            <button
                              type="button"
                              role="radio"
                              aria-checked={studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER}
                              onClick={() => setStudyModeChoice(STUDENT_STUDY_MODES.HUMAN_LECTURER)}
                              className={`min-w-0 rounded-xl border-2 p-3.5 text-right transition ${
                                studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER
                                  ? 'border-[#0f2b46] bg-white shadow-sm ring-2 ring-[#c9a227]/40'
                                  : 'border-slate-200 bg-white/70 hover:border-slate-300'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-black text-[#0f2b46]">الدراسة بمحاضر بشري</span>
                                <span className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER ? 'border-[#0f2b46] bg-[#0f2b46] text-[#e0b83a]' : 'border-slate-300'}`}>
                                  {studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER ? '✓' : ''}
                                </span>
                              </div>
                              <p className="mt-1.5 text-[11px] font-bold leading-5 text-slate-600">
                                تتبع خطة محاضر بشري ودفعة معتمدة، ولا تبدأ المدة الدراسية قبل إطلاق الدفعة، بنفس الرسوم الدراسية.
                              </p>
                            </button>
                          </div>

                          {studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER && (
                            selectedProgram.humanTrackStatus?.planReady && selectedProgram.humanTrackStatus?.cohortReady ? (
                              <div role="status" data-testid="human-track-ready-notice" className="space-y-1.5 rounded-xl border border-emerald-300 bg-emerald-50/90 p-3.5 text-xs text-emerald-950">
                                <p className="font-black text-emerald-900">حالة مسار المحاضر البشري في هذا البرنامج</p>
                                <div className="flex flex-wrap gap-2 text-[11px] font-bold">
                                  <Badge className="bg-emerald-700 text-white hover:bg-emerald-700">الخطة معتمدة</Badge>
                                  <Badge className="bg-white text-emerald-900 hover:bg-white">المشرف الأكاديمي معيّن</Badge>
                                  <Badge className="bg-white text-emerald-900 hover:bg-white">
                                    الموعد المعتمد للدفعة: {selectedProgram.humanTrackStatus.scheduledStartAt ? new Date(selectedProgram.humanTrackStatus.scheduledStartAt).toLocaleDateString('ar-EG') : 'لم يُحدد الموعد بعد'}
                                  </Badge>
                                  {selectedProgram.humanTrackStatus.availableSeats != null && (
                                    <Badge className="bg-white text-emerald-900 hover:bg-white">
                                      المقاعد المتاحة في دفعة قيد التجميع: {selectedProgram.humanTrackStatus.availableSeats}
                                    </Badge>
                                  )}
                                </div>
                                <p className="text-[11px] font-bold leading-5 text-emerald-900">
                                  الموعد المعروض يخص دفعة أُغلق باب الإضافة إليها، ولا يعني حجز مقعد فيها.
                                </p>
                                <p className="text-[11px] font-bold leading-5 text-emerald-900">{DEFERRED_STUDY_NOTICE}</p>
                              </div>
                            ) : (
                              <div role="status" data-testid="human-track-wait-notice" className="space-y-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950">
                                <p className="text-sm font-black text-amber-900">{HUMAN_WAIT_INLINE_NOTICE.title}</p>
                                {selectedProgram.humanTrackStatus?.planReady && (
                                  <div className="flex flex-wrap gap-2 text-[11px] font-bold">
                                    <Badge className="bg-amber-800 text-white hover:bg-amber-800">
                                      الخطة معتمدة — {selectedProgram.humanTrackStatus.cohortStatus === 'COLLECTING' || selectedProgram.humanTrackStatus.cohortStatus === 'RECOMMENDED' ? 'الدفعة قيد التجميع ولم يُعتمد موعد البدء بعد' : 'بانتظار جدولة الدفعة'}
                                    </Badge>
                                    {selectedProgram.humanTrackStatus.availableSeats != null && (
                                      <Badge className="bg-white text-amber-950 hover:bg-white">
                                        المقاعد المتاحة: {selectedProgram.humanTrackStatus.availableSeats}
                                      </Badge>
                                    )}
                                  </div>
                                )}
                                <p className="font-bold leading-6 text-amber-950">{HUMAN_WAIT_INLINE_NOTICE.body}</p>
                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                  <Button
                                    type="button"
                                    size="sm"
                                    onClick={() => setStudyModeChoice(STUDENT_STUDY_MODES.AI_SELF_STUDY)}
                                    className="bg-[#0f2b46] text-xs font-extrabold text-[#f5f0e1] hover:bg-[#12365c]"
                                  >
                                    اختيار الدراسة بالذكاء الاصطناعي
                                  </Button>
                                  <span className="text-[11px] font-extrabold text-amber-900">
                                    أو الاستمرار بالتسجيل بمحاضر بشري والانتظار دون بدء المدة الدراسية
                                  </span>
                                </div>
                              </div>
                            )
                          )}
                        </div>
                      )}

                      {selectedProgramId && <ScholarshipProgramNotice programId={selectedProgramId} />}

                      {selectedFlow ? (
                        <div className="rounded-xl border border-[#c9a227]/30 bg-[#f7edd0]/40 p-3 text-xs font-bold leading-relaxed text-[#0f2b46]">
                          <p className="font-black text-[#a8841a]">المسار الرسمي: {selectedFlow.kicker}</p>
                          <p className="mt-1">{selectedFlow.summary}</p>
                          <p className="mt-1 text-[11px] text-slate-500">الخطوات: {selectedFlow.steps.slice(0, 4).join(' ← ')}</p>
                        </div>
                      ) : selectedProgram && (selectedProgram.category === 'MASTERS' || selectedProgram.category === 'DOCTORATE') && (
                        <div className="rounded-xl border border-[#c9a227]/30 bg-[#f7edd0]/40 p-3 text-xs font-bold leading-relaxed text-[#0f2b46]">
                          اخترت: {PROGRAM_CATEGORY_LABEL[selectedProgram.category] || selectedProgram.category} — التخصص: {selectedProgram.specialty || selectedProgram.titleAr}. الكتب والاختبارات والمشرف الذكي ستُبنى على هذا التخصص تحديداً.
                        </div>
                      )}
                    </div>
                  </section>

                  {selectedRules && (selectedRules.displayNote || selectedRules.customRules || selectedRules.minEducation || selectedRules.minAge || selectedRules.minYearsExperience) && (
                    <section className="rounded-xl border border-[#c9a227]/50 bg-[#f7edd0]/60 p-4">
                      <p className="mb-2 flex items-center gap-1.5 text-xs font-black text-[#a8841a]"><Sparkles className="h-4 w-4" /> {isServiceRequest ? 'متطلبات خاصة بالخدمة المختارة' : 'شروط خاصة بالبرنامج المختار'}</p>
                      <ul className="space-y-1 text-[11px] leading-relaxed text-[#0f2b46]">
                        {selectedRules.minEducation && <li>الحد الأدنى للمؤهل: {EDU_MIN_AR[selectedRules.minEducation] || selectedRules.minEducation}</li>}
                        {selectedRules.minAge && <li>الحد الأدنى للعمر: {selectedRules.minAge} سنة</li>}
                        {selectedRules.minYearsExperience && <li>حد أدنى للخبرة العملية: {selectedRules.minYearsExperience} سنوات</li>}
                        {selectedRules.customRules && <li className="whitespace-pre-line">{selectedRules.customRules}</li>}
                        {selectedRules.displayNote && <li>{selectedRules.displayNote}</li>}
                      </ul>
                    </section>
                  )}

                  <section className="rounded-xl border border-[#c9a227]/40 bg-white">
                    <div className="flex items-center justify-between gap-2 border-b border-[#c9a227]/30 bg-[#f7edd0]/50 px-4 py-2.5">
                      <h3 className="text-sm font-black text-[#0f2b46]">2. {isServiceRequest ? (requiredDocs.length ? 'إرفاق مرفقات الخدمة المطلوبة' : 'إرفاق ملفات داعمة للخدمة عند الحاجة') : 'إرفاق الوثائق الرسمية المطلوبة'}</h3>
                      <Badge className={allDocsUploaded ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>
                        {activeDocs.filter((d) => files[d.type]).length} / {activeDocs.length} {isServiceRequest ? (requiredDocs.length ? 'مطلوب' : 'اختياري') : ''}
                      </Badge>
                    </div>
                    <div className="p-4">
                      <p className="mb-3 text-[11px] text-slate-500">الصيغ المسموحة: صور / PDF / Word DOCX / Excel / TXT / CSV — الحد الأقصى {MAX_FILE_MB} ميجابايت للملف.</p>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        {activeDocs.map((d) => {
                          const f = files[d.type]
                          return (
                            <div key={d.type} className={`rounded-xl border p-3 ${f ? 'border-emerald-300 bg-emerald-50/60' : 'border-slate-200 bg-white'}`}>
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <p className="text-xs font-black leading-relaxed text-[#0f2b46]">{d.label}</p>
                                  {f ? (
                                    <p className="mt-1 flex items-center gap-1 text-[11px] font-bold text-emerald-700"><Paperclip className="h-3 w-3" /> {f.name} ({fmtSize(f.size)})</p>
                                  ) : (
                                    <p className={`mt-1 text-[11px] font-bold ${requiredDocs.some((x) => x.type === d.type) ? 'text-red-500' : 'text-slate-400'}`}>{requiredDocs.some((x) => x.type === d.type) ? 'لم يُرفع بعد — مطلوب' : 'لم يُرفع بعد — اختياري'}</p>
                                  )}
                                </div>
                                <div className="flex shrink-0 flex-col gap-1.5">
                                  <input
                                    ref={(el) => { fileInputs.current[d.type] = el }}
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain,text/csv,.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf,.docx,.xlsx,.xls,.txt,.csv"
                                    className="hidden"
                                    onChange={(e) => pickFile(d.type, e.target.files?.[0] || null)}
                                  />
                                  <Button type="button" size="sm" variant={f ? 'outline' : 'default'} onClick={() => fileInputs.current[d.type]?.click()} className={f ? 'border-emerald-300 text-emerald-700' : 'bg-[#0f2b46] text-[#f5f0e1] hover:bg-[#12365c]'}>
                                    <UploadCloud className="ml-1 h-3.5 w-3.5" /> {f ? 'تغيير' : 'رفع'}
                                  </Button>
                                  {f && (
                                    <Button type="button" size="sm" variant="ghost" onClick={() => pickFile(d.type, null)} className="h-7 text-red-500 hover:text-red-600">
                                      <Trash2 className="ml-1 h-3 w-3" /> إزالة
                                    </Button>
                                  )}
                                </div>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                      {(!allDocsUploaded || missingDocs.length > 0) && (
                        <div className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-bold leading-relaxed text-red-600">
                          <FileWarning className="ml-1 inline h-4 w-4" /> ناقص: {(missingDocs.length ? missingDocs : missingRequiredDocs.map((m) => m.label)).join('، ')}
                        </div>
                      )}
                    </div>
                  </section>

                  {showCompletionStatement && (
                    <div className="space-y-2 rounded-xl border-2 border-red-200 bg-red-50/60 p-4">
                      <p className="text-xs font-black text-red-800">طلبك السابق للباحث الأكاديمي{rejectedResearcherApp ? ` (${rejectedResearcherApp.reference})` : ''} مرفوض، وإعادة التقديم مرتبطة به.</p>
                      {rejectedResearcherApp?.rejectionReason && <p className="rounded-lg bg-white p-3 text-xs font-bold leading-6 text-red-700">سبب الرفض: {rejectedResearcherApp.rejectionReason}</p>}
                      <Label htmlFor="ad-completion-statement">بيان الاستكمال بناءً على سبب الرفض *</Label>
                      <Textarea id="ad-completion-statement" required className="min-h-20 bg-white" value={completionStatement} onChange={(e) => setCompletionStatement(e.target.value)} placeholder="مثال: أرفقت الشهادة المصدّقة المفقودة وحدّثت السيرة الذاتية بالبحوث المنشورة... (20 حرفاً على الأقل)" />
                    </div>
                  )}

                  <div className="space-y-2">
                    <Label htmlFor="ad-notes">ملاحظات إضافية</Label>
                    <Textarea id="ad-notes" className="min-h-20" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder={isServiceRequest ? 'اشرح الخدمة المطلوبة، الهدف، الملفات المتوفرة، وطريقة التواصل المفضلة...' : 'خبرات، تخصص دقيق، طريقة التواصل المفضلة...'} />
                  </div>

                  <section className="rounded-xl border-2 border-[#c9a227]/60 bg-[#f7edd0]/60 p-4">
                    <p className="text-xs leading-relaxed text-[#5c4d1a]">
                      {selectedProgram?.disclosureConsentText?.trim()
                        || generalDisclosureConsentText
                        || (isServiceRequest
                          ? 'أقر بأن بيانات طلب الخدمة صحيحة، وأوافق على أن تقوم الإدارة بدراسة الاحتياج وتحديد المتطلبات أو الرسوم أو موعد الاستشارة قبل اعتماد الطلب النهائي.'
                          : `أقر بأن البيانات والوثائق المقدمة صحيحة، وأوافق على شروط الأكاديمية وسداد رسوم التقديم وحجز المقعد (${applicationFee}$ غير مستردة)، ثم سداد الرسوم الدراسية بعد القبول.`)}
                    </p>
                    <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl bg-white p-3">
                      <Checkbox checked={acknowledged} onCheckedChange={(v) => setAcknowledged(v === true)} className="mt-0.5" />
                      <span className="text-xs font-black leading-relaxed text-[#0f2b46]">أوافق على الإقرار أعلاه</span>
                    </label>
                  </section>

                  <Button type="submit" disabled={loading || !!unverifiedUpload || !canSubmitStudentApplication || !acknowledged || !allDocsUploaded} className="w-full bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a] disabled:opacity-60">
                    {loading ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Send className="ml-2 h-4 w-4 rotate-180" />}
                    {canSubmitStudentApplication ? (isServiceRequest ? 'تقديم طلب الخدمة للإدارة' : 'تقديم طلب الالتحاق وإصدار فاتورة رسوم التقديم') : 'يتطلب حساب طالب منفصل للتقديم'}
                  </Button>
                </form>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="track">
          <Card className="mx-auto mt-6 max-w-2xl border-[#0f2b46]/15 shadow-xl">
            <CardContent className="p-6 sm:p-8">
              <h2 className="mb-1 flex items-center gap-2 text-lg font-black text-[#0f2b46]"><Search className="h-5 w-5 text-[#c9a227]" /> تتبع حالة طلب الالتحاق أو الخدمة</h2>
              <p className="mb-6 text-xs text-slate-500">أدخل كود التتبع لعرض الحالة المختصرة. لعرض الفواتير والمرفقات والتفاصيل الخاصة، أدخل البريد الإلكتروني المسجل وآخر 4 أرقام من الهاتف معاً.</p>
              <form onSubmit={track} className="grid gap-3 lg:grid-cols-[1.1fr_1fr_160px_auto]">
                <Input dir="ltr" className="text-left font-mono" placeholder="AACT-2026-..." value={trackRef} onChange={(e) => setTrackRef(e.target.value)} required />
                <Input dir="ltr" type="email" className="text-left" placeholder="البريد الإلكتروني المسجل — اختياري" value={trackEmail} onChange={(e) => setTrackEmail(e.target.value)} />
                <Input dir="ltr" inputMode="numeric" maxLength={4} className="text-left font-mono" placeholder="آخر 4 أرقام" value={trackPhoneLast4} onChange={(e) => setTrackPhoneLast4(e.target.value.replace(/\D/g, '').slice(0, 4))} />
                <Button type="submit" disabled={tracking} className="bg-[#0f2b46] font-bold text-[#f5f0e1] hover:bg-[#12365c]">
                  {tracking ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Search className="ml-1 h-4 w-4" />} بحث
                </Button>
              </form>

              {trackError && <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-600">{trackError}</div>}

              {tracked && (
                <div className="mt-6 space-y-4">
                  <div className="rounded-xl border border-[#c9a227]/40 bg-[#f7edd0]/40 p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="break-all font-mono text-xs font-bold text-slate-500" dir="ltr">{tracked.reference}</div>
                        <div className="mt-1 text-base font-black text-[#0f2b46]">{tracked.fullName}</div>
                        <div className="text-xs font-semibold text-slate-600">{tracked.program}</div>
                      </div>
                      <span className={`rounded-full px-4 py-1.5 text-xs font-black ${statusLabelFor(tracked).cls}`}>
                        {statusLabelFor(tracked).text}
                      </span>
                    </div>
                    {tracked.studyModeLabel && <p className="mt-2 text-xs font-bold text-[#0f2b46]">آلية الدراسة: {tracked.studyModeLabel}{tracked.studyModeSwitchedAt ? ' (تم التحويل مجاناً)' : ''}</p>}
                    {tracked.supervisorName && <p className="mt-2 text-xs font-bold text-purple-600">المشرف الأكاديمي: {tracked.supervisorName}</p>}
                    {tracked.nextAction && <p className="mt-3 rounded-xl bg-white/70 p-3 text-xs font-bold leading-6 text-[#5c4d1a]">الخطوة التالية: {tracked.nextAction}</p>}
                    {!tracked.publicTracking && tracked.status === 'REJECTED' && tracked.rejectionReason && (
                      <div className="mt-3 space-y-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-bold leading-6 text-red-700">
                        <p>سبب الرفض: {tracked.rejectionReason}</p>
                        <Button type="button" size="sm" className="bg-[#0f2b46] text-xs font-extrabold text-[#f5f0e1] hover:bg-[#12365c]" onClick={() => {
                          const prog = programs.find((x) => x.slug === tracked.programSlug)
                          if (prog) { urlProgramConsumed.current = true; setChosenProgramId(prog.id); setForm((f) => ({ ...f, program: prog.titleAr })); setSelectedCategory(prog.category) }
                          setActiveTab('apply')
                        }}>إعادة تقديم طلب باحث أكاديمي مع بيان الاستكمال</Button>
                      </div>
                    )}
                    {!tracked.publicTracking && tracked.tuitionPlan && tracked.tuitionPlan.totalTuition > 0 && (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#c9a227]/30 bg-white/90 p-3 text-xs font-bold text-[#0f2b46]">
                        <span>سعر البرنامج: {tracked.tuitionPlan.totalTuition}$ — المسدد: {tracked.tuitionPlan.paidTuition}$ — المتبقي: {tracked.tuitionPlan.remainingTuition}$</span>
                        {tracked.tuitionPlan.remainingTuition > 0 && tracked.cohortRegistration !== 'PLAN_DISABLED' && (
                          <Button size="sm" onClick={() => openStudentPayments()} className="bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]">
                            <CreditCard className="ml-1 h-3.5 w-3.5" /> بوابة الدفعات
                          </Button>
                        )}
                      </div>
                    )}
                    {!tracked.publicTracking && tracked.canSwitchToAiSelfStudy && (
                      <div className="mt-3">
                        <Button type="button" size="sm" variant="outline" onClick={() => setSwitchDialogApp(tracked)} className="border-[#0f2b46] text-xs font-extrabold text-[#0f2b46]">
                          التحويل مجاناً إلى الدراسة بالذكاء الاصطناعي
                        </Button>
                      </div>
                    )}
                    {!tracked.publicTracking && tracked.canResumeAiActivation && (
                      <div className="mt-3">
                        <Button type="button" size="sm" disabled={switchBusy} onClick={() => void confirmSwitchToAi(tracked)} className="bg-[#0f2b46] text-xs font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
                          {switchBusy ? 'جارٍ التفعيل…' : 'استكمال تفعيل الدراسة بالذكاء الاصطناعي'}
                        </Button>
                      </div>
                    )}
                    {tracked.publicTracking && (
                      <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-800">
                        هذه نتيجة تتبع عامة ومحجوبة لحماية بيانات صاحب الطلب. أدخل البريد الإلكتروني المسجل وآخر 4 أرقام من الهاتف معاً ثم اضغط بحث لعرض التفاصيل، أو سجّل الدخول بحساب الطالب.
                      </div>
                    )}
                  </div>

                  {renderPendingDocuments(tracked)}

                  {!tracked.publicTracking && tracked.payments?.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-sm font-black text-[#0f2b46]">فواتير الطلب</h3>
                      {sortInvoicesNewest(tracked.payments).map((inv: TrackedInvoice) => (
                        <div key={inv.invoiceNo} className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 ${isSettledInvoice(inv) ? 'border-emerald-200 bg-emerald-50/50' : 'border-amber-200 bg-amber-50/50'}`}>
                          <div className="min-w-0">
                            <div className="rounded-md bg-[#0f2b46] px-2 py-0.5 font-mono text-[10px] font-bold text-[#e0b83a]" dir="ltr">{inv.invoiceNo}</div>
                            <p className="mt-1 text-xs font-black text-[#0f2b46]">{inv.description}</p>
                            <p className="mt-1 text-[11px] font-bold text-slate-500">{invoiceStatusLabel(inv.status)}</p>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="text-base font-black text-[#0f2b46]">{inv.amount}$</span>
                            {inv.status === 'UNPAID' && tracked.cohortRegistration !== 'PLAN_DISABLED' && (
                              <Button size="sm" onClick={() => openStudentPayments(inv.invoiceNo)} className="bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]">
                                <CreditCard className="ml-1 h-3.5 w-3.5" /> ادفع من بوابة الطالب
                              </Button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={Boolean(switchDialogApp)} onOpenChange={(open) => { if (!open && !switchBusy) setSwitchDialogApp(null) }}>
        <DialogContent className="max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-right font-black text-[#0f2b46]">تأكيد التحويل المجاني إلى الدراسة بالذكاء الاصطناعي</DialogTitle>
            <DialogDescription className="text-right text-xs leading-6 text-slate-600">
              سيتم تحويل طلبك ({switchDialogApp?.reference}) في برنامج «{switchDialogApp?.program}» مجاناً بالكامل (بدون أي رسوم نقل أو تأجيل) من مسار المحاضر البشري إلى مسار الدراسة بالذكاء الاصطناعي، مع تحرير مقعد الانتظار والاحتفاظ بكامل مدفوعاتك ومنحك. لا يمكن التحويل العكسي بعد التنفيذ.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="outline" disabled={switchBusy} onClick={() => setSwitchDialogApp(null)}>تراجع</Button>
            <Button type="button" disabled={switchBusy} onClick={() => void confirmSwitchToAi()} className="bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
              {switchBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null}
              تأكيد التحويل المجاني
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <div className="mx-auto mt-8 max-w-3xl rounded-xl border border-[#0f2b46]/10 bg-white p-4 text-xs leading-relaxed text-slate-500">
        <Info className="ml-1 inline h-4 w-4 text-[#c9a227]" />
        للاستفسار: {ACADEMY_INFO.email} — واتساب: {ACADEMY_INFO.whatsapp}. الوثائق المطلوبة وفق الدليل: {ADMISSION_GUIDE.documents.slice(0, 4).join('، ')}.
      </div>
    </div>
  )
}
