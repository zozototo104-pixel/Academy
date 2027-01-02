'use client'

import { waitingReviewLabels, type WaitingReview, type WaitingRequestSettlementObservation } from '@/lib/learning-waiting-request-types'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { api, getToken, useAppStore } from '@/lib/store'
import { runAdminSensitiveAction } from '@/lib/admin-sensitive-actions'
import { matchesPaymentConfirmation, paymentConfirmationBlock, paymentConfirmationDescription, submitAdminPaymentConfirmationOnce } from '@/lib/admin-payment-confirmation'
import { regularCertificateSnapshot } from '@/lib/regular-certificate-snapshot'
import { canUploadCertificateFile, shouldFallbackToMultipartUpload } from '@/lib/accreditation-certificate'
import { ThesisFileReport, type ArchivedThesisFile } from '@/components/aact/ThesisFileReport'
import { AdminThesisExtensions } from '@/components/aact/ThesisExtensions'
import { StaffThesisTitles } from '@/components/aact/StaffThesisTitles'
import { ThesisPlanHistory } from '@/components/aact/ThesisPlanHistory'
import { ThesisDrafts } from '@/components/aact/ThesisDrafts'
import { ThesisSupervision } from '@/components/aact/ThesisSupervision'
import { ThesisPreparation } from '@/components/aact/ThesisPreparation'
import { DefenseSessionCommittee } from '@/components/aact/DefenseSessionCommittee'
import { DefenseZoomJoin } from '@/components/aact/DefenseZoomJoin'
import { writtenScoreLabel, defenseModes, externalDefense, validCommitteeScore, type DefenseMode } from '@/lib/thesis-meeting'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Calendar } from '@/components/ui/calendar'
import { ar } from 'date-fns/locale'
import { CertificateDialog, CertificateData } from '@/components/aact/CertificateDialog'
import CertificateStampEditor, { CertificateStudentNotifyButton, parseCertificateStampLayout, serializeCertificateStampLayout as serializeStampLayout, type CertificateStampField, type CertificateStampLayout } from '@/components/aact/CertificateStampEditor'
import { AdminAITab } from '@/components/aact/AdminAITab'
import { AdminListToolbar, AdminPager, matchesAdminSearch, pageItems, safePage } from '@/components/aact/AdminListTools'
import { RefreshPaymentAmountButton } from '@/components/aact/RefreshPaymentAmountButton'
import { useAdminActionDialog } from '@/components/aact/AdminActionDialog'
import {
  Loader2, Gavel, CalendarClock, CheckCircle2, XCircle, Banknote, TrendingUp, Globe2,
  Award, Settings2, ScrollText, Mail, FileDown, Plus, Users2, ReceiptText, Bot,
  FileSignature, Video, RefreshCw, ShieldCheck, Trash2, KeyRound, Upload, Eye, ExternalLink, FileText, Copy, Check,
} from 'lucide-react'

import { DefenseInvitesManager } from '@/components/aact/DefenseInvitesManager'

const DefenseRoom = dynamic(
  () => import('@/components/aact/DefenseRoom').then((mod) => mod.DefenseRoom),
  {
    ssr: false,
    loading: () => (
      <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl bg-slate-50 text-center">
        <Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" />
        <p className="text-sm font-black text-[#0f2b46]">جاري تجهيز قاعة المناقشة...</p>
      </div>
    ),
  }
)

// ============ جدولة المناقشات واللجان ============

interface ThesisReviewNoteItem {
  id: string
  stage: string
  action: string
  note: string
  authorName?: string | null
  visibleToStudent?: boolean
  createdAt: string
}

interface Thesis {
  id: string
  title: string
  abstract: string
  planVersion?: number
  updatedAt?: string
  reviewNote?: string | null
  reviewNotes?: ThesisReviewNoteItem[]
  status: string
  defenseDate?: string | null
  committee?: string | null
  agentMember?: string | null
  fileVersion?: number
  supervisorReadyVersion?: number | null
  versions?: ArchivedThesisFile[]
  defenseMode?: DefenseMode
  defenseLocation?: string | null
  defenseAttendance?: string | null
  defenseSessions?: { id: string; state: string; fileVersion: number; evaluationPolicy?: string | null; evaluationApproval?: { score: number } | null; outcomeDecisions?: { phase: string; kind: string }[] }[]
  writtenScoreCommitteeRecorded?: boolean
  writtenScore?: number | null
  defenseMeetingUrl?: string | null
  defenseStatus?: string | null
  aiScore?: number | null
  aiRecommendation?: string | null
  defenseMinutes?: string | null
  fileUrl?: string | null
  downloadUrl?: string | null
  recordingUrl?: string | null
  fileStorageKey?: string | null
  extractionStatus?: string | null
  extractionError?: string | null
  pageCount?: number | null
  wordCount?: number | null
  digest?: any
  defenseBreakdown?: any
  recordingSize?: number | null
  recordingDurationSec?: number | null
  hasRecording?: boolean | null
  resultScore?: number | null
  passed?: boolean | null
  createdAt: string
  user?: { id: string; name: string; email: string; country?: string | null } | null
  admission?: { id: string; reference: string; program: string; status: string } | null
}

function safeText(value: unknown, fallback = ''): string {
  const text = String(value ?? '').trim()
  return text || fallback
}

function parseCommitteeNames(raw?: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map((x) => safeText(x)).filter(Boolean).slice(0, 8)
    if (typeof parsed === 'string') return parsed.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 8)
    if (parsed && typeof parsed === 'object') return Object.values(parsed).map((x) => safeText(x)).filter(Boolean).slice(0, 8)
  } catch (error) {
    console.warn('Failed to parse thesis committee names; falling back to plain text split.', error)
  }
  return raw.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 8)
}

function formatArabicDate(value?: string | null): string {
  if (!value) return 'موعد غير محدد'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'موعد غير صالح يحتاج إعادة جدولة'
  return date.toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' })
}

interface ThesisListMeta {
  total: number
  filtered: number
  page: number
  pageSize: number
  active: number
  scheduled: number
  approved: number
}

type CommitteeAgency = { id: string; orgName: string; country: string; contractNo: string | null }
type ThesisListResponse = { theses: Thesis[]; pagination: ThesisListMeta }

export function AdminThesisTab() {
  const { toast } = useToast()
  const { promptAction, dialog: actionDialog } = useAdminActionDialog()
  const [theses, setTheses] = useState<Thesis[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [sched, setSched] = useState<Thesis | null>(null)
  const [date, setDate] = useState('')
  const [members, setMembers] = useState('')
  const [agentMember, setAgentMember] = useState('')
  const [agencyId, setAgencyId] = useState('')
  const [agencies, setAgencies] = useState<CommitteeAgency[]>([])
  const [agencyError, setAgencyError] = useState('')
  const [busy, setBusy] = useState(false)
  const [resulting, setResulting] = useState<Thesis | null>(null)
  const [score, setScore] = useState('')
  const [writtenScore, setWrittenScore] = useState('')
  const [attendance, setAttendance] = useState('')
  const [minutes, setMinutes] = useState('')
  const [mode, setMode] = useState<DefenseMode>('ACADEMY')
  const [meetingLink, setMeetingLink] = useState('')
  const [zoomPasscode, setZoomPasscode] = useState('')
  const [location, setLocation] = useState('')
  const [passed, setPassed] = useState('true')
  // 12.3: دخول الإدارة للقاعة كعضو لجنة + محضر الجلسة + التسجيل المؤرشف
  const [roomThesis, setRoomThesis] = useState<Thesis | null>(null)
  const [minutesThesis, setMinutesThesis] = useState<Thesis | null>(null)
  const [showRecording, setShowRecording] = useState<Thesis | null>(null)
  const [thesisSearch, setThesisSearch] = useState('')
  const [thesisStatusFilter, setThesisStatusFilter] = useState('ACTIVE')
  const [thesisPage, setThesisPage] = useState(1)
  const [thesisPageSize, setThesisPageSize] = useState(10)
  const [expandedThesisId, setExpandedThesisId] = useState<string | null>(null)

  const [pagination, setPagination] = useState<ThesisListMeta>({ total: 0, filtered: 0, page: 1, pageSize: 10, active: 0, scheduled: 0, approved: 0 })
  const [reload, setReload] = useState(0)
  const [loadedKey, setLoadedKey] = useState('')
  const requestKey = new URLSearchParams({
    q: thesisSearch, status: thesisStatusFilter, page: String(thesisPage), pageSize: String(thesisPageSize),
  }).toString()
  const load = () => setReload(value => value + 1)

  // Keep the search input mounted while fetching; discard stale responses.
  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      setLoading(true)
      setLoadError(null)
      api<ThesisListResponse>('/api/admin/thesis?' + requestKey)
        .then(d => {
          if (cancelled) return
          setTheses(Array.isArray(d.theses) ? d.theses : [])
          setPagination(d.pagination)
        })
        .catch(e => {
          if (cancelled) return
          setTheses([])
          const msg = e?.message || 'حدث خطأ أثناء تحميل بيانات المناقشات'
          setLoadError(msg)
          toast({ title: 'تعذر تحميل أبحاث التخرج', description: msg, variant: 'destructive' })
        })
        .finally(() => {
          if (cancelled) return
          setLoadedKey(requestKey)
          setLoading(false)
        })
    }, 200)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [requestKey, reload, toast])

  const scheduledThesisId = sched?.id
  useEffect(() => {
    if (!scheduledThesisId) return
    let cancelled = false
    api<{ agencies: CommitteeAgency[] }>('/api/admin/thesis?choices=agencies')
      .then(d => { if (!cancelled) setAgencies(d.agencies) })
      .catch(() => { if (!cancelled) setAgencyError('تعذر تحميل الوكالات. أعد فتح الجدولة للمحاولة مجددًا.') })
    return () => { cancelled = true }
  }, [scheduledThesisId])

  const schedule = async () => {
    if (!sched) return
    setBusy(true)
    try {
      await api('/api/admin/thesis', {
        method: 'PATCH',
        body: JSON.stringify({
          id: sched.id,
          action: 'SCHEDULE',
          defenseDate: new Date(date).toISOString(), fileVersion: sched.fileVersion, defenseMode: mode, defenseLocation: location, defenseMeetingUrl: meetingLink, ...(mode === 'ZOOM' ? { zoomPasscode } : {}),
          committee: JSON.stringify(members.split(/[,،\n]/).map((s) => s.trim()).filter(Boolean)),
          agentMember, agencyId: agentMember.trim() ? agencyId : undefined,
        }),
      })
      toast({ title: 'تمت الجدولة', description: 'حُدد موعد المناقشة وأُبلغ الطالب' })
      setSched(null)
      load()
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const reprocessThesis = async (thesis: Thesis) => {
    setBusy(true)
    try {
      await api('/api/admin/thesis', { method: 'PATCH', body: JSON.stringify({ id: thesis.id, action: 'REPROCESS', fileVersion: thesis.fileVersion }) })
      toast({ title: 'تمت إعادة تفعيل معالجة البحث', description: 'استؤنفت معالجة النسخة في الخلفية.' })
      load()
    } catch (e: any) {
      toast({ title: 'تعذر إعادة المعالجة', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const thesisAction = async (thesis: Thesis, action: 'APPROVE_PLAN' | 'REQUEST_PLAN_REVISION' | 'REQUEST_FINAL_REVISION') => {
    const reviewNote = await promptAction({
      title: action === 'APPROVE_PLAN' ? 'اعتماد خطة البحث' : action === 'REQUEST_FINAL_REVISION' ? 'طلب تعديل البحث النهائي' : 'طلب تعديل خطة البحث',
      description: action === 'APPROVE_PLAN'
        ? 'اكتب ملاحظة اختيارية تظهر للطالب مع اعتماد الخطة.'
        : action === 'REQUEST_FINAL_REVISION'
          ? 'اكتب ملاحظة تعديل البحث النهائي التي ستظهر للطالب.'
          : 'اكتب ملاحظة التعديل التي ستظهر للطالب.',
      fieldLabel: 'ملاحظة للطالب',
      defaultValue: thesis.reviewNote || '',
      multiline: true,
      confirmLabel: 'متابعة',
      tone: action === 'APPROVE_PLAN' ? 'success' : 'warning',
    })
    if (reviewNote === null) return
    setBusy(true)
    try {
      await api('/api/admin/thesis', {
        method: 'PATCH',
        body: JSON.stringify({ id: thesis.id, action, fileVersion: thesis.fileVersion, planVersion: thesis.planVersion, reviewNote }),
      })
      toast({
        title: action === 'APPROVE_PLAN' ? 'تم اعتماد الخطة' : action === 'REQUEST_FINAL_REVISION' ? 'تم طلب تعديل البحث النهائي' : 'تم طلب تعديل الخطة',
        description: action === 'APPROVE_PLAN'
          ? 'أُبلغ الطالب ويمكنه الآن تسليم البحث النهائي'
          : action === 'REQUEST_FINAL_REVISION'
            ? 'أُبلغ الطالب أن البحث النهائي يحتاج تعديلاً قبل المناقشة'
            : 'أُبلغ الطالب أن خطة البحث تحتاج تعديلاً',
      })
      load()
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  async function approveReadiness(thesis: Thesis) {
    setBusy(true)
    try {
      await api('/api/supervisor/thesis-decision', { method: 'POST', body: JSON.stringify({ id: thesis.id, fileVersion: thesis.fileVersion, action: 'READY' }) })
      load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'تعذر اعتماد الجاهزية', variant: 'destructive' })
    } finally { setBusy(false) }
  }

  async function openMinutes(thesis: Thesis, forResult: boolean) {
    setBusy(true)
    try {
      const { defenseMinutes } = await api<{ defenseMinutes: string | null }>('/api/admin/thesis?minutesFor=' + encodeURIComponent(thesis.id))
      const full = { ...thesis, defenseMinutes }
      if (forResult) {
        setResulting(full)
        setScore(thesis.defenseSessions?.[0]?.evaluationApproval ? String(thesis.defenseSessions[0].evaluationApproval.score) : '')
        setWrittenScore('')
        setAttendance(thesis.defenseAttendance || '')
        setMinutes(defenseMinutes || '')
        setPassed('true')
      } else {
        setMinutesThesis(full)
      }
    } catch (e) {
      toast({ title: 'تعذر تحميل محضر المناقشة الكامل', description: e instanceof Error ? e.message : '', variant: 'destructive' })
    } finally { setBusy(false) }
  }

  const recordResult = async () => {
    if (!resulting) return
    // Reject blank fields before coercion: Number('') and Number(' ') are zero.
    const defenseMark = score.trim() === '' ? null : Number(score)
    const writtenMark = writtenScore.trim() === '' ? null : Number(writtenScore)
    if (!validCommitteeScore(defenseMark) || !validCommitteeScore(writtenMark) || !attendance.trim() || !minutes.trim()) {
      toast({ title: 'أدخل درجتي البحث والمناقشة والحضور والمحضر', description: 'الدرجات أرقام من 0 إلى 100؛ الحقل الفارغ لا يُعد صفراً.', variant: 'destructive' })
      return
    }
    const reviewNote = await promptAction({
      title: 'اعتماد نتيجة المناقشة',
      description: 'اكتب ملاحظة اختيارية على نتيجة المناقشة تظهر في سجل الطالب.',
      fieldLabel: 'ملاحظة النتيجة',
      defaultValue: resulting.reviewNote || '',
      multiline: true,
      confirmLabel: 'اعتماد النتيجة',
      tone: 'success',
    })
    if (reviewNote === null) return
    setBusy(true)
    try {
      await api('/api/admin/thesis', {
        method: 'PATCH',
        body: JSON.stringify({ id: resulting.id, action: 'RESULT', fileVersion: resulting.fileVersion, sessionId: resulting.defenseSessions?.[0]?.id, resultScore: defenseMark, writtenScore: writtenMark, defenseAttendance: attendance, defenseMinutes: minutes, previousMinutes: resulting.defenseMinutes, passed: passed === 'true', reviewNote }),
      })
      toast({ title: 'تم اعتماد النتيجة', description: 'أُبلغ الطالب بالنتيجة وتحديث حالة طلبه' })
      setResulting(null)
      load()
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const pagedTheses = theses
  const currentThesisPage = pagination.page
  const pendingList = loading || loadedKey !== requestKey

  // إنهاء اختيار البحث أثناء الرسم عندما يخرج من الصفحة الحالية (بحث/فلتر/ترقيم/تحديث) — النمط المعتمد من مرحلة الكتب، دون أثر جانبي أو تحذير lint
  if (expandedThesisId && !pagedTheses.some((t) => t.id === expandedThesisId)) {
    setExpandedThesisId(null)
  }



  const ST: Record<string, { label: string; cls: string }> = {
    PLAN_SUBMITTED: { label: 'خطة البحث قيد المراجعة', cls: 'bg-amber-100 text-amber-700' },
    PLAN_NEEDS_REVISION: { label: 'خطة البحث تحتاج تعديلًا', cls: 'bg-red-100 text-red-600' },
    PLAN_APPROVED: { label: 'خطة البحث معتمدة', cls: 'bg-emerald-100 text-emerald-700' },
    FINAL_NEEDS_REVISION: { label: 'البحث النهائي يحتاج تعديلًا', cls: 'bg-red-100 text-red-600' },
    SUBMITTED: { label: 'البحث النهائي — بانتظار الجدولة', cls: 'bg-amber-100 text-amber-700' },
    SCHEDULED: { label: 'مجدول للمناقشة', cls: 'bg-blue-100 text-blue-700' },
    RESULT_APPROVED: { label: 'تم اعتماد النتيجة', cls: 'bg-emerald-100 text-emerald-700' },
    NEEDS_REVISION: { label: 'يحتاج تعديلات', cls: 'bg-red-100 text-red-600' },
  }

  return (
    <div className="mt-4 space-y-4">
      {actionDialog}
      <div className="space-y-3 rounded-2xl border border-[#0f2b46]/10 bg-white p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-black text-[#0f2b46]">أبحاث التخرج والمناقشات</h2>
            <p className="mt-1 text-xs font-bold leading-5 text-slate-500">
              تعرض هذه القائمة ملخصات الأبحاث فقط لتفتح بسرعة، أما تسجيل الفيديو فيُحمّل عند الضغط على تشغيل التسجيل.
            </p>
          </div>
          <Button onClick={load} variant="outline" className="w-full border-[#c9a227]/50 text-xs font-black text-[#a8841a] hover:bg-[#fff7df] sm:w-auto">
            <RefreshCw className="ml-1.5 h-4 w-4" /> تحديث القائمة
          </Button>
        </div>
        {!loadError && (
          <div className="grid gap-2 sm:grid-cols-4" aria-label="ملخص جميع أبحاث التخرج">
            {[
              ['جميع الأبحاث', pagination.total],
              ['الأبحاث النشطة', pagination.active],
              ['المناقشات المجدولة', pagination.scheduled],
              ['النتائج المعتمدة', pagination.approved],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2">
                <p className="text-[10px] font-black text-slate-400">إجمالي الأكاديمية</p>
                <p className="mt-1 text-lg font-black text-[#0f2b46]">{value}</p>
                <p className="text-[11px] font-bold text-slate-500">{label}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      <AdminThesisExtensions />
      <StaffThesisTitles />
      <AdminListToolbar
        search={thesisSearch}
        onSearchChange={(v) => { setThesisSearch(v); setThesisPage(1) }}
        searchPlaceholder="ابحث باسم الباحث أو عنوان البحث أو البرنامج أو كود الطلب..."
        status={thesisStatusFilter}
        onStatusChange={(v) => { setThesisStatusFilter(v); setThesisPage(1) }}
        statusOptions={[
          { value: 'ACTIVE', label: 'النشطة فقط' },
          { value: 'PLAN_SUBMITTED', label: 'خطة قيد المراجعة' },
          { value: 'PLAN_NEEDS_REVISION', label: 'خطة تحتاج تعديل' },
          { value: 'PLAN_APPROVED', label: 'خطة معتمدة' },
          { value: 'FINAL_NEEDS_REVISION', label: 'بحث نهائي يحتاج تعديلًا' },
          { value: 'NEEDS_REVISION', label: 'بحث قديم يحتاج تعديلًا' },
          { value: 'SUBMITTED', label: 'بحث نهائي مسلم' },
          { value: 'SCHEDULED', label: 'مجدول' },
          { value: 'RESULT_APPROVED', label: 'نتيجة معتمدة' },
          { value: 'ALL', label: 'كل الأبحاث' },
        ]}
        pageSize={thesisPageSize}
        onPageSizeChange={(v) => { setThesisPageSize(v); setThesisPage(1) }}
        total={pagination.total}
        filtered={pagination.filtered}
        label="بحث"
      />
      <p className="rounded-xl border border-[#0f2b46]/10 bg-white px-3 py-2 text-xs font-bold text-slate-500">
        جميع الأبحاث: {pagination.total} إجماليًا · {pagination.filtered} مطابقة للبحث/الفلتر · {pendingList ? '…' : pagedTheses.length} ظاهرة في الصفحة الحالية.
      </p>

      {pendingList ? (
        <Card className="border-[#0f2b46]/10"><CardContent className="flex items-center justify-center gap-2 p-10 text-sm font-bold text-slate-500"><Loader2 className="h-5 w-5 animate-spin" /> جاري تحميل أبحاث التخرج...</CardContent></Card>
      ) : loadError ? (
        <Card className="border-red-100 bg-red-50">
          <CardContent className="p-6 text-center">
            <XCircle className="mx-auto mb-2 h-8 w-8 text-red-500" />
            <p className="text-sm font-black text-red-700">تعذر تحميل أبحاث التخرج</p>
            <p className="mt-1 text-xs font-bold text-red-600">{loadError}</p>
            <Button onClick={load} className="mt-4 bg-[#0f2b46] text-[#f5f0e1] hover:bg-[#12365c]">
              إعادة المحاولة
            </Button>
          </CardContent>
        </Card>
      ) : pagination.total === 0 ? (
        <Card className="border-[#0f2b46]/10"><CardContent className="p-10 text-center text-sm text-slate-400">لا توجد أبحاث تخرج مسلَّمة بعد</CardContent></Card>
      ) : pagination.filtered === 0 ? (
        <Card className="border-[#0f2b46]/10"><CardContent className="p-10 text-center text-sm text-slate-400">لا توجد أبحاث مطابقة للبحث أو الفلتر الحالي.</CardContent></Card>
      ) : (
        <>
        {pagedTheses.map((t) => {
          const committee = parseCommitteeNames(t.committee)
          const studentName = safeText(t.user?.name, 'طالب غير محدد')
          const programName = safeText(t.admission?.program, 'برنامج غير محدد')
          const abstractText = safeText(t.abstract, 'لا يوجد ملخص محفوظ لهذا البحث')
          const journey = [
            { title: 'الخطة', done: ['PLAN_SUBMITTED', 'PLAN_APPROVED', 'FINAL_NEEDS_REVISION', 'SUBMITTED', 'SCHEDULED', 'RESULT_APPROVED'].includes(t.status), active: t.status === 'PLAN_SUBMITTED' || ['PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(t.status) },
            { title: 'اعتماد الخطة', done: ['PLAN_APPROVED', 'FINAL_NEEDS_REVISION', 'SUBMITTED', 'SCHEDULED', 'RESULT_APPROVED'].includes(t.status), active: t.status === 'PLAN_SUBMITTED' },
            { title: 'البحث النهائي', done: ['SUBMITTED', 'SCHEDULED', 'RESULT_APPROVED'].includes(t.status), active: ['PLAN_APPROVED', 'FINAL_NEEDS_REVISION'].includes(t.status) },
            { title: 'المناقشة', done: ['SCHEDULED', 'RESULT_APPROVED'].includes(t.status), active: t.status === 'SUBMITTED' },
            { title: 'النتيجة', done: t.status === 'RESULT_APPROVED', active: t.status === 'SCHEDULED' },
          ]
          const isExpanded = expandedThesisId === t.id
          const detailsPanelId = `thesis-details-${t.id}`
          return (
            <Card key={t.id} className="overflow-hidden border-[#0f2b46]/10">
              <CardContent className="p-4 sm:p-5">
                <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start gap-2">
                      <h4 className="w-full text-sm font-black leading-6 text-[#0f2b46] sm:w-auto sm:text-base">{t.title}</h4>
                      <Badge className={ST[t.status]?.cls || 'bg-slate-100 text-slate-600'}>{ST[t.status]?.label || t.status}</Badge>
                      {t.admission && (
                        <span className="rounded-md bg-[#0f2b46] px-2 py-0.5 font-mono text-[10px] font-bold text-[#e0b83a]" dir="ltr">{t.admission.reference}</span>
                      )}
                    </div>
                    <p className="mt-1 text-xs font-bold text-slate-600">
                      الباحث: {studentName} — {programName}
                    </p>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-500">{abstractText}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-500">
                      {t.defenseDate && (
                        <span className="inline-flex items-center rounded-full bg-blue-50 px-2 py-1 text-blue-700">
                          <CalendarClock className="ml-1 h-3 w-3" /> {formatArabicDate(t.defenseDate)} · {defenseModes[t.defenseMode || 'ACADEMY']} {t.defenseLocation}
                        </span>
                      )}
                      {t.status === 'RESULT_APPROVED' && (
                        <span className={`inline-flex rounded-full px-2 py-1 ${t.passed ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600'}`}>نتيجة معتمدة</span>
                      )}
                      {t.extractionStatus === 'FAILED' && (
                        <span className="inline-flex rounded-full bg-red-50 px-2 py-1 text-red-600">تحذير: فشلت معالجة الملف</span>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      aria-expanded={isExpanded}
                      aria-controls={detailsPanelId}
                      onClick={() => setExpandedThesisId(isExpanded ? null : t.id)}
                      className="mt-3 border-[#0f2b46]/20 text-xs font-black text-[#0f2b46] focus-visible:ring-2 focus-visible:ring-[#c9a227] focus-visible:ring-offset-2"
                    >
                      {isExpanded ? 'إغلاق التفاصيل' : 'عرض تفاصيل البحث'}
                    </Button>
                    {isExpanded && (
                      <div id={detailsPanelId} className="mt-4 space-y-3 rounded-2xl border border-[#0f2b46]/10 bg-slate-50/60 p-3">
                    <p className="text-[11px] font-black text-[#0f2b46]">الخطة والملاحظات</p>
                    <p className="whitespace-pre-line rounded-xl bg-white p-3 text-[11px] font-bold leading-6 text-slate-600">{abstractText}</p>
                    {t.reviewNote ? (
                      <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[11px] font-bold leading-6 text-amber-800">
                        <span className="font-black">ملاحظة الإدارة/المشرف:</span> {t.reviewNote}
                      </div>
                    ) : null}
                    <ThesisPlanHistory key={t.id} thesisId={t.id} updatedAt={t.updatedAt} />
                    <ThesisDrafts key={'draft-' + t.id} thesisId={t.id} updatedAt={t.updatedAt} />
                    <ThesisSupervision key={'supervision-' + t.id} thesisId={t.id} updatedAt={t.updatedAt} />
                    {t.reviewNotes?.length ? (
                      <div className="mt-2 rounded-xl border border-slate-100 bg-white p-3">
                        <p className="mb-2 text-[11px] font-black text-[#0f2b46]">سجل الملاحظات</p>
                        <div className="max-h-32 space-y-1.5 overflow-y-auto">
                          {t.reviewNotes.slice(0, 4).map((note) => (
                            <div key={note.id} className="rounded-lg bg-slate-50 p-2 text-[10px] font-bold leading-5 text-slate-600">
                              <div className="flex flex-wrap items-center justify-between gap-1">
                                <span className="font-black text-[#0f2b46]">{note.stage === 'PLAN' ? 'خطة البحث' : note.stage === 'FINAL' ? 'البحث النهائي' : note.stage === 'RESULT' ? 'النتيجة' : 'عام'}</span>
                                <span className="text-slate-400">{new Date(note.createdAt).toLocaleDateString('ar-EG')}</span>
                              </div>
                              <p className="mt-0.5 whitespace-pre-line">{note.note}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    <div className="mt-3 grid gap-1.5 sm:grid-cols-5">
                      {journey.map((step, index) => (
                        <div key={step.title} className={`rounded-xl border px-2 py-2 ${step.done ? 'border-emerald-200 bg-emerald-50' : step.active ? 'border-[#c9a227] bg-[#fffaf0]' : 'border-slate-100 bg-slate-50'}`}>
                          <div className="flex items-center justify-between gap-1">
                            <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-black ${step.done ? 'bg-emerald-600 text-white' : step.active ? 'bg-[#c9a227] text-white' : 'bg-white text-slate-400'}`}>{step.done ? '✓' : index + 1}</span>
                            <span className={`text-[9px] font-black ${step.done ? 'text-emerald-700' : step.active ? 'text-[#a8841a]' : 'text-slate-400'}`}>{step.done ? 'مكتملة' : step.active ? 'الحالية' : 'لاحقًا'}</span>
                          </div>
                          <p className="mt-1 text-[10px] font-black text-[#0f2b46]">{step.title}</p>
                        </div>
                      ))}
                    </div>
                    {t.status === 'SCHEDULED' && t.defenseDate && (
                      <>
                      <p className="mt-3 text-[11px] font-black text-[#0f2b46]">المناقشة واللجنة</p>
                      <p className="mt-2 flex flex-wrap items-center gap-2 text-[11px] font-bold text-blue-700">
                        <CalendarClock className="h-3.5 w-3.5" />
                        {formatArabicDate(t.defenseDate)}
                        — اللجنة: {committee.length ? committee.join('، ') : 'لم تُحفظ أسماء اللجنة'}
                        {t.agentMember ? ` + عضو الوكيل (${t.agentMember})` : ''}
                      </p>
                      </>
                    )}
                    {(t.status === 'SCHEDULED' || t.status === 'RESULT_APPROVED' || !!t.defenseSessions?.length) && <DefenseSessionCommittee key={'committee-' + (t.defenseSessions?.[0]?.id || t.id)} thesisId={t.id} onChanged={load} />}
                    {['CANCELLED','POSTPONED'].includes(t.defenseSessions?.[0]?.state || '') && <p className="text-xs font-bold text-amber-800">{t.defenseSessions?.[0]?.state === 'CANCELLED' ? 'الموعد ملغى' : 'الموعد مؤجل'} — استخدم إدارة موعد المناقشة أعلاه لتحديد موعد جديد.</p>}
                    {/* نتيجة جلسة المناقشة المرئية وخبير الذكاء الاصطناعي */}
                    {(t.fileVersion || t.fileUrl || t.aiScore != null || t.status === 'SCHEDULED' || t.defenseMinutes) ? (
                      <>
                      <p className="mt-3 text-[11px] font-black text-[#0f2b46]">الملف والمعالجة والتحليل</p>
                      <div className="mt-2 rounded-xl border border-[#c9a227]/40 bg-[#f7edd0]/60 p-3">
                        {t.aiScore != null && <p className="flex flex-wrap items-center gap-2 text-xs font-black text-[#0f2b46]">
                          <Bot className="h-4 w-4 text-[#a8841a]" />
                          تقييم خبير الذكاء الاصطناعي: {t.aiScore}/100
                          <Badge className={t.aiScore >= 60 ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>
                            {t.aiScore >= 80 ? 'توصية بالقبول' : t.aiScore >= 60 ? 'قبول مع ملاحظات' : 'يحتاج مراجعة'}
                          </Badge>
                          {t.defenseStatus === 'COMPLETED' && <span className="text-[10px] font-bold text-slate-500">انتهت الجلسة</span>}
                        </p>}
                        <p className="mt-1.5 text-[11px] font-bold text-slate-600">معالجة الملف: {t.extractionStatus || 'غير مرفوع'}{t.pageCount ? ` · ${t.pageCount} صفحة` : ''}{t.wordCount ? ` · ${t.wordCount} كلمة` : ''}</p>
                        {t.status === 'SCHEDULED' && !t.extractionStatus && !(t.fileUrl || t.downloadUrl || t.fileStorageKey) && <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100">مناقشة بدون ملف البحث</Badge>}
                        {t.extractionError && <p className="mt-1 text-[11px] font-bold text-red-600">خطأ المعالجة: {t.extractionError}</p>}
                        <ThesisFileReport {...t} />
                        <ThesisPreparation key={'preparation-' + t.id} thesisId={t.id} updatedAt={t.updatedAt} />
                        {t.supervisorReadyVersion != null && <p>اعتُمدت جاهزية النسخة {t.supervisorReadyVersion} للمناقشة.</p>}
                        {t.defenseBreakdown && <pre className="mt-2 max-h-24 overflow-auto rounded-xl bg-amber-50 p-2 text-[10px] text-[#5c4d1a]">{JSON.stringify(t.defenseBreakdown, null, 2).slice(0, 900)}</pre>}
                        {t.aiRecommendation && (
                          <p className="mt-1.5 whitespace-pre-line text-[11px] font-semibold leading-relaxed text-[#5c4d1a]">{t.aiRecommendation}</p>
                        )}
                        {/* 12.3: محضر الجلسة والتسجيل المؤرشف */}
                        <div className="mt-2 flex flex-wrap gap-2">
                          {(t.fileUrl || t.downloadUrl) && (
                            <a href={t.fileUrl || t.downloadUrl || '#'} target="_blank" rel="noreferrer" className="inline-flex h-7 items-center rounded-md border border-[#0f2b46]/20 bg-white/70 px-2 text-[10px] font-black text-[#0f2b46] hover:bg-slate-50">
                              <FileSignature className="ml-1 h-3 w-3" /> فتح ملف البحث
                            </a>
                          )}
                          {t.defenseMinutes && (
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => void openMinutes(t, false)} className="h-7 border-[#a8841a]/40 bg-white/60 text-[10px] font-black text-[#a8841a]">
                              <FileSignature className="ml-1 h-3 w-3" /> محضر الجلسة
                            </Button>
                          )}
                          {t.recordingSize && (
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => setShowRecording(t)} className="h-7 border-[#0f2b46]/30 bg-white/60 text-[10px] font-black text-[#0f2b46]">
                              <Video className="ml-1 h-3 w-3" /> تشغيل تسجيل الجلسة ({Math.round((t.recordingSize || 0) / 1024)} ك.ب)
                            </Button>
                          )}
                        </div>
                      </div>
                      </>
                    ) : null}
                    {t.status === 'RESULT_APPROVED' && (
                      <p className={`mt-2 text-xs font-black ${t.passed ? 'text-emerald-600' : 'text-red-500'}`}>
                        {t.writtenScore == null ? 'درجة البحث المكتوب' : writtenScoreLabel(t.writtenScoreCommitteeRecorded)}: {t.writtenScore ?? '—'} · المناقشة: {t.resultScore} — {t.passed ? 'مجتاز' : 'غير مجتاز'}
                      </p>
                    )}
                      </div>
                    )}
                  </div>
                  <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2 xl:w-56 xl:grid-cols-1">
                    {isExpanded ? (
                      <>
                    <p className="text-[11px] font-black text-[#0f2b46]">الإجراءات والقرارات</p>
                    {t.extractionStatus === 'FAILED' && (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => reprocessThesis(t)} className="w-full justify-center border-red-200 font-bold text-red-700 hover:bg-red-50">
                        إعادة المعالجة
                      </Button>
                    )}
                    {t.status === 'PLAN_SUBMITTED' && (
                      <>
                        <Button size="sm" disabled={busy} onClick={() => thesisAction(t, 'APPROVE_PLAN')}
                          className="w-full justify-center bg-emerald-600 font-bold text-white hover:bg-emerald-700">
                          <CheckCircle2 className="ml-1 h-3.5 w-3.5" /> اعتماد خطة البحث
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => thesisAction(t, 'REQUEST_PLAN_REVISION')}
                          className="w-full justify-center border-amber-200 font-bold text-amber-700 hover:bg-amber-50">
                          طلب تعديل الخطة
                        </Button>
                      </>
                    )}
                    {t.status === 'SUBMITTED' && (
                      <>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => thesisAction(t, 'REQUEST_FINAL_REVISION')}
                          className="w-full justify-center border-amber-200 font-bold text-amber-700 hover:bg-amber-50">
                          طلب تعديل البحث النهائي
                        </Button>
                        {t.supervisorReadyVersion !== t.fileVersion && <Button size="sm" variant="outline" disabled={busy || t.extractionStatus !== 'READY'} onClick={() => approveReadiness(t)}>اعتماد جاهزية نسخة البحث</Button>}
                        <Button size="sm" disabled={busy || !!t.defenseSessions?.length || t.extractionStatus !== 'READY' || t.supervisorReadyVersion !== t.fileVersion} onClick={() => { setSched(t); setDate(''); setMembers(''); setAgentMember(''); setAgencyId(''); setAgencies([]); setAgencyError(''); setMode('ACADEMY'); setMeetingLink(t.defenseMeetingUrl || ''); setZoomPasscode(''); setLocation('') }}
                          className="w-full justify-center bg-[#0f2b46] font-bold text-[#f5f0e1] hover:bg-[#12365c]">
                          <Gavel className="ml-1 h-3.5 w-3.5" /> جدولة المناقشة
                        </Button>
                      </>
                    )}
                    {['PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(t.status) && (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => thesisAction(t, 'REQUEST_PLAN_REVISION')}
                        className="w-full justify-center border-amber-200 font-bold text-amber-700 hover:bg-amber-50">
                        تحديث ملاحظة تعديل الخطة
                      </Button>
                    )}
                    {t.status === 'FINAL_NEEDS_REVISION' && (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => thesisAction(t, 'REQUEST_FINAL_REVISION')}
                        className="w-full justify-center border-amber-200 font-bold text-amber-700 hover:bg-amber-50">
                        تحديث ملاحظة تعديل البحث النهائي
                      </Button>
                    )}
                    {t.status === 'SCHEDULED' && t.defenseDate && !['CANCELLED','POSTPONED'].includes(t.defenseSessions?.[0]?.state || '') && (
                      <>
                        {(!t.defenseMode || t.defenseMode === 'ACADEMY') && <DefenseInvitesManager key={t.defenseSessions?.[0]?.id || t.id} thesisId={t.id} sessionId={t.defenseSessions?.[0]?.id} initialMeetingUrl={t.defenseMeetingUrl} />}
                        {t.defenseMode === 'ZOOM' && t.defenseSessions?.[0]?.id && ['SCHEDULED','IN_PROGRESS'].includes(t.defenseSessions[0].state) && <DefenseZoomJoin key={t.defenseSessions[0].id} sessionId={t.defenseSessions[0].id} title={t.title} />}
                        {t.defenseMeetingUrl && (t.defenseMode !== 'ZOOM' || !t.defenseSessions?.length) && <a href={t.defenseMeetingUrl} target="_blank" rel="noreferrer" className="text-center underline">فتح رابط الاجتماع</a>}
                        {(!t.defenseMode || t.defenseMode === 'ACADEMY') && <Button size="sm" disabled={busy} onClick={() => setRoomThesis(t)}
                          className="w-full justify-center bg-[#c9a227] font-bold text-[#0f2b46] hover:bg-[#e0b83a]">
                          <Video className="ml-1 h-3.5 w-3.5" /> دخول قاعة المناقشة
                        </Button>}
                        <Button size="sm" disabled={busy || (!!t.defenseSessions?.length && (t.defenseSessions[0].state !== 'COMPLETED' || !!t.defenseSessions[0].outcomeDecisions?.length || (!!t.defenseSessions[0].evaluationPolicy && !t.defenseSessions[0].evaluationApproval)))} onClick={() => void openMinutes(t, true)}
                          className="w-full justify-center bg-emerald-600 font-bold text-white hover:bg-emerald-700">
                          <CheckCircle2 className="ml-1 h-3.5 w-3.5" /> تسجيل النتيجة
                        </Button>
                      </>
                    )}
                    {t.status === 'RESULT_APPROVED' && (t.defenseMinutes || t.recordingSize) && (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => void openMinutes(t, false)} className="w-full justify-center border-[#c9a227]/40 text-[10px] font-bold text-[#a8841a]">
                        <FileSignature className="ml-1 h-3 w-3" /> محضر الجلسة
                      </Button>
                    )}
                      </>
                    ) : (
                      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-3 text-center text-[11px] font-bold text-slate-500">
                        افتح تفاصيل البحث لإظهار إجراءات الاعتماد والجدولة والنتيجة.
                      </div>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          )
        })}
        <AdminPager page={currentThesisPage} pageSize={thesisPageSize} total={pagination.filtered} onPageChange={setThesisPage} label="بحث" />
        </>
      )}

      {/* نافذة الجدولة */}
      <Dialog open={!!sched} onOpenChange={(v) => !v && setSched(null)}>
        <DialogContent showCloseButton={false} className="max-w-md" dir="rtl">
          <DialogHeader className="min-w-0 text-right">
            <div className="flex min-w-0 items-start justify-between gap-3">
              <DialogTitle className="flex min-w-0 items-center gap-2 font-black leading-normal text-[#0f2b46]">
                <Gavel className="h-5 w-5 shrink-0 text-[#c9a227]" /> جدولة مناقشة بحث التخرج
              </DialogTitle>
              <Button type="button" variant="ghost" className="h-12 w-12 min-h-12 min-w-12 shrink-0 p-0 text-slate-600" aria-label="إغلاق نافذة الجدولة" onClick={() => setSched(null)}>
                <XCircle className="h-5 w-5" />
              </Button>
            </div>
            <DialogDescription className="[overflow-wrap:anywhere]">{sched?.title}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <Label htmlFor="defense-scheduled-at">تاريخ المناقشة *</Label>
              <Input id="defense-scheduled-at" type="datetime-local" dir="ltr" className="min-w-0 max-w-full text-left" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="defense-mode">طريقة المناقشة</Label>
              <select id="defense-mode" value={mode} onChange={e => { setMode(e.target.value as DefenseMode); setZoomPasscode('') }} className="w-full rounded-md border p-2">
                {Object.entries(defenseModes).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
              </select>
              {externalDefense(mode) && <label>رابط الاجتماع<Input type="url" value={meetingLink} onChange={e => setMeetingLink(e.target.value)} /></label>}
              {mode === 'ZOOM' && <label>رمز مرور Zoom (إن وجد)<Input type="password" autoComplete="off" maxLength={64} value={zoomPasscode} onChange={e => setZoomPasscode(e.target.value)} /><span className="text-xs text-slate-500">يُستخدم نفس مشغّل Zoom داخل المنصة؛ الرابط الخارجي احتياطي فقط.</span></label>}
              {mode === 'ONSITE' && <label>مكان المناقشة<Input value={location} onChange={e => setLocation(e.target.value)} /></label>}
              <Label>أعضاء اللجنة المتخصصة * (افصل بفاصلة)</Label>
              <Input value={members} onChange={(e) => setMembers(e.target.value)}
                placeholder="د. أحمد سمير، د. منى عبد الله، أ. خالد يوسف" />
            </div>
            <div className="space-y-1.5">
              <Label>عضو من الوكالة الدولية (اختياري)</Label>
              <Input value={agentMember} onChange={(e) => setAgentMember(e.target.value)} placeholder="اسم العضو من جهة الوكيل" />
              {agentMember.trim() && <>
                <Label htmlFor="committee-agency">الوكالة المستحقة لرسوم اللجنة</Label>
                <select id="committee-agency" value={agencyId} onChange={e => setAgencyId(e.target.value)} className="w-full rounded-md border p-2">
                  <option value="">اختر الوكالة المعتمدة</option>
                  {agencies.map(a => <option key={a.id} value={a.id}>{a.orgName} — {a.country}{a.contractNo ? ' — ' + a.contractNo : ''}</option>)}
                </select>
                {agencyError && <p role="alert">{agencyError}</p>}
              </>}
            </div>
            <Button onClick={schedule} disabled={busy || !date || !members.trim() || (!!agentMember.trim() && !agencyId) || (externalDefense(mode) && !meetingLink.trim()) || (mode === 'ONSITE' && !location.trim())} className="w-full bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
              {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Gavel className="ml-2 h-4 w-4" />}
              تأكيد الجدولة وإشعار الطالب
            </Button>

          </div>
        </DialogContent>
      </Dialog>

      {/* نافذة النتيجة */}
      <Dialog open={!!resulting} onOpenChange={(v) => !v && setResulting(null)}>
        <DialogContent showCloseButton={false} className="max-w-sm" dir="rtl">
          <DialogHeader className="min-w-0 text-right">
            <div className="flex min-w-0 items-center justify-between gap-3">
              <DialogTitle className="min-w-0 font-black text-[#0f2b46]">تسجيل نتيجة المناقشة</DialogTitle>
              <Button type="button" variant="ghost" className="h-11 w-11 shrink-0 p-0" aria-label="إغلاق نافذة النتيجة" onClick={() => setResulting(null)}>
                <XCircle className="h-5 w-5" />
              </Button>
            </div>
            <DialogDescription>{resulting?.title}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <label>الحاضرون<Input readOnly={!!resulting?.defenseSessions?.length} value={attendance} onChange={e => setAttendance(e.target.value)} /></label>
              <label>محضر المناقشة<Textarea readOnly={!!resulting?.defenseSessions?.length} value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
              <label>درجة البحث المكتوب (من 100)<Input type="number" min="0" max="100" value={writtenScore} onChange={e => setWrittenScore(e.target.value)} /></label>
              <Label htmlFor="defense-result-score">درجة المناقشة (من 100)</Label>
              <Input id="defense-result-score" type="number" min="0" max="100" readOnly={!!resulting?.defenseSessions?.[0]?.evaluationPolicy} value={score} onChange={(e) => setScore(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label id="defense-result-decision-label" htmlFor="defense-result-decision">القرار</Label>
              <p className="text-xs text-muted-foreground">اجتياز المناقشة قرار اللجنة، وليس اعتماد التخرج أو إصدار الشهادة. تُراجع أهلية التخرج وفق الأوزان المعتمدة والمعدل التراكمي الأعلى من 50% وبقية الشروط الأكاديمية والمالية. لا تضاف علامة للذكاء الاصطناعي.</p>
              <Select value={passed} onValueChange={setPassed}>
                <SelectTrigger id="defense-result-decision" aria-labelledby="defense-result-decision-label" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="true">اجتاز المناقشة</SelectItem>
                  <SelectItem value="false">لم يجتز — يحتاج تعديلات</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button onClick={recordResult} disabled={busy || !attendance.trim() || !minutes.trim() || !score || !writtenScore || !validCommitteeScore(Number(score)) || !validCommitteeScore(Number(writtenScore))} className="w-full bg-emerald-600 font-extrabold text-white hover:bg-emerald-700">
              {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="ml-2 h-4 w-4" />}
              اعتماد النتيجة وإشعار الطالب
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {/* 12.3: نافذة قاعة المناقشة — دخول الإدارة كعضو لجنة */}
      <Dialog open={!!roomThesis} onOpenChange={(v) => !v && setRoomThesis(null)}>
        <DialogContent className="max-h-[95vh] max-w-4xl overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]">
              <Video className="h-5 w-5 text-[#a8841a]" /> قاعة المناقشة — اتصال الإدارة كعضو لجنة
            </DialogTitle>
            <DialogDescription>
              {roomThesis?.title} — أنت متصل بفيديو وصوت مباشر مع الطالب وبقية أعضاء اللجنة من مواقعهم المختلفة
            </DialogDescription>
          </DialogHeader>
          {roomThesis && (
            <DefenseRoom
              thesis={{
                id: roomThesis.id,
                title: roomThesis.title,
                abstract: roomThesis.abstract,
                defenseDate: roomThesis.defenseDate,
                committee: roomThesis.committee,
                agentMember: roomThesis.agentMember,
                defenseMeetingUrl: roomThesis.defenseMeetingUrl,
                defenseStatus: roomThesis.defenseStatus,
                aiScore: roomThesis.aiScore,
                aiRecommendation: roomThesis.aiRecommendation,
                defenseMinutes: roomThesis.defenseMinutes,
              }}
              mode="committee"
              expectedSessionId={roomThesis.defenseSessions?.[0]?.id}
              onFinished={load}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* 12.3: نافذة محضر الجلسة */}
      <Dialog open={!!minutesThesis} onOpenChange={(v) => !v && setMinutesThesis(null)}>
        <DialogContent className="max-w-xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]">
              <FileSignature className="h-5 w-5 text-[#a8841a]" /> محضر جلسة المناقشة (توليد تلقائي)
            </DialogTitle>
            <DialogDescription>{minutesThesis?.title}</DialogDescription>
          </DialogHeader>
          {minutesThesis?.defenseMinutes && (
            <div className="max-h-[50vh] overflow-y-auto rounded-xl bg-slate-50 p-4 text-xs leading-loose text-slate-700">
              <p className="whitespace-pre-line">{minutesThesis.defenseMinutes}</p>
            </div>
          )}
          {minutesThesis?.recordingSize && (
            <video
              src={minutesThesis.recordingUrl || `/api/admin/defense-recording?thesisId=${minutesThesis.id}`}
              controls
              className="w-full rounded-xl border"
            />
          )}
        </DialogContent>
      </Dialog>

      {/* 12.3: مشغل تسجيل الجلسة */}
      <Dialog open={!!showRecording} onOpenChange={(v) => !v && setShowRecording(null)}>
        <DialogContent className="max-w-2xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]">
              <Video className="h-5 w-5 text-[#a8841a]" /> تسجيل جلسة المناقشة (فيديو + صوت — مؤرشف في ملف الطالب)
            </DialogTitle>
            <DialogDescription>{showRecording?.title}</DialogDescription>
          </DialogHeader>
          {showRecording && (
            <video
              src={showRecording.recordingUrl || `/api/admin/defense-recording?thesisId=${showRecording.id}`}
              controls
              className="w-full rounded-xl border bg-black"
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ============ المالية: المدفوعات + التقارير ============

interface PaymentProofRow {
  id: string
  proofType: string
  status: string
  note?: string | null
  adminNote?: string | null
  declaredAmount?: number | null
  declaredAmountCents?: number | null
  fileName: string
  mimeType: string
  fileSize: number
  fileUrl?: string | null
  downloadUrl?: string | null
  createdAt: string
  reviewedAt?: string | null
  uploadedBy?: { id: string; name: string; email: string } | null
  reviewedBy?: { id: string; name: string; email: string } | null
}

interface PaymentWaiverCodeRow {
  id: string
  codePreview: string
  waiverType: string
  requestedAmount?: number | null
  reason?: string | null
  status: string
  emailStatus?: 'SENT' | 'FAILED' | 'SKIPPED' | string | null
  expiresAt?: string | null
  verifiedAt?: string | null
  approvedAt?: string | null
  createdAt: string
}

interface PaymentRow {
  tuitionReconciliation?: Array<{ provider: string; sessionId: string; amountCents: number; currency: string; recordedAt: string }>
  tuitionManualReconciliation?: boolean
  tuitionOriginConflict?: boolean
  tuitionReferenceOnly?: boolean
  tuitionBalance?: { total: number; paid: number; remaining: number } | null
  id: string
  invoiceNo: string
  purpose: string
  description: string
  amount: number
  status: string
  waiverType?: string | null
  waiverStatus?: string | null
  waiverReason?: string | null
  waivedAmount?: number | null
  originalAmount?: number | null
  waiverCodes?: PaymentWaiverCodeRow[]
  method?: string | null
  provider?: string | null
  cryptoNetwork?: string | null
  cryptoTxHash?: string | null
  cryptoWalletAddress?: string | null
  cryptoVerificationStatus?: string | null
  cryptoVerificationNote?: string | null
  manualApprovalReference?: string | null
  manualApprovalNote?: string | null
  receiptNo?: string | null
  payerName?: string | null
  payerCountry?: string | null
  createdAt: string
  proofs?: PaymentProofRow[]
  admission?: { reference: string; fullName: string; country?: string; program: string } | null
  agent?: { id: string; orgName: string; repName: string; email: string; accreditationType: string | null; kind: string; status: string } | null
}

interface OrganizedGrantPolicy {
  id: string
  title: string
  scope: 'GENERAL' | 'PROGRAM' | 'INDIVIDUAL'
  programIds: string[]
  admissionId: string | null
  accreditationTypes: string[]
  agentId: string | null
  coverage: 'REGISTRATION' | 'TUITION' | 'BOTH' | 'PEER_REVIEW' | 'RESEARCH_BOTH'
  valueMode: 'FULL' | 'PERCENT' | 'AMOUNT'
  value: number
  reason: string
  active: boolean
  createdAt: string
  updatedAt: string
  financialLocked?: boolean
  canDelete?: boolean
  startsAt?: string | null
  endsAt?: string | null
  programAvailability?: Array<{ programId: string; seats: number | null; occupied: number; remaining: number | null }>
}

interface StuckGrantOperation {
  id: string
  status: string
  createdAt: string
  userId: string
  programId: string
  expectedCodes: number
  definition?: { title: string } | null
}

interface OrganizedGrantQuote {
  policy: OrganizedGrantPolicy
  paymentId: string
  baseCents: number
  grantCents: number
  paymentIds: string[]
  signature: string
  summary: string
  waiverType: string
}

interface Report {
  totalRevenue: number
  byPurpose: Record<string, number>
  byCountry: Record<string, number>
  admissionStats: { total: number; approved: number; rejected: number; pending: number; certified: number }
  agentPerformance: { orgName: string; territory: string; due: number; paid: number; entries: number }[]
}

function waiverWhatsAppNote(status?: string): string {
  if (status === 'sent') return 'قبلت Meta رسالة واتساب بكود الإعفاء والرابط ✅'
  if (status === 'waiting_approval') return 'قالب المنحة بانتظار اعتماد Meta أو تعذّر التحقق منه؛ الكود متاح بالبريد فقط'
  if (status === 'template_pending') return 'أُرسل قالب متابعة فقط؛ الكود لم يُرسل عبر واتساب، وهو موجود بالبريد'
  if (status === 'skipped') return 'لم يُرسل واتساب: لا يوجد رقم صالح'
  return 'فشل إرسال واتساب؛ الكود ما زال متاحًا للإرسال يدويًا'
}

const ACCREDITATION_TYPE_LABELS: Record<string, string> = {
  COMPANY: 'اعتماد هيئة تدريبية',
  CONSULTANT: 'اعتماد مستشار دولي',
  TRAINER: 'اعتماد مدرب دولي',
  QUALITY: 'اعتماد الجودة',
}

const newGrantForm = () => ({
  title: '', scope: 'PROGRAM', programIds: [] as string[], seatLimits: {} as Record<string, string>, admissionId: '',
  accreditationTypes: [] as string[], agentId: '',
  coverage: 'TUITION', valueMode: 'FULL', value: '', reason: '', startsAt: '', endsAt: '',
})

function grantLocalDateTime(value: Date | string | null | undefined) {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  // Preserve seconds and milliseconds when editing existing campaign windows.
  const pad = (n: number, length = 2) => String(n).padStart(length, '0')
  return pad(date.getFullYear(), 4) + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds()) + '.' + pad(date.getMilliseconds(), 3)
}

function GrantDateTimeField({ id, value, onChange, disabled }: { id: string; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const parsed = value ? new Date(value) : undefined
  const selected = parsed && Number.isFinite(parsed.getTime()) ? parsed : undefined
  const changeTime = (hour: number, minute: number) => {
    if (!selected) return
    const next = new Date(selected)
    next.setHours(hour, minute, 0, 0)
    onChange(grantLocalDateTime(next))
  }
  const timeLabel = id === 'grant-starts-at' ? 'بداية المنحة' : 'نهاية المنحة'
  return (
    <div className="min-w-0 space-y-2" dir="rtl">
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button id={id} type="button" variant="outline" className="min-w-0 flex-1 justify-start whitespace-normal" aria-expanded={open} aria-controls={id + '-calendar'} disabled={disabled} onClick={() => setOpen(v => !v)}>
          <CalendarClock className="h-4 w-4 shrink-0" />
          {selected ? selected.toLocaleDateString('ar-PS', { year: 'numeric', month: 'long', day: 'numeric' }) : 'اختيار التاريخ'}
        </Button>
        {selected && <Button type="button" variant="outline" disabled={disabled} onClick={() => { onChange(''); setOpen(false) }}>مسح</Button>}
      </div>
      {open && !disabled && (
        <div id={id + '-calendar'} className="max-w-full overflow-x-auto rounded-xl border bg-white p-1">
          <Calendar mode="single" dir="rtl" locale={ar} selected={selected} defaultMonth={selected}
            captionLayout="dropdown" startMonth={new Date(1900, 0, 1)} endMonth={new Date(2100, 11, 31)}
            className="mx-auto max-w-full p-1"
            formatters={{ formatMonthDropdown: day => day.toLocaleDateString('ar-PS', { month: 'long' }) }}
            onSelect={day => {
              if (!day) return
              const next = new Date(day)
              next.setHours(selected?.getHours() ?? 0, selected?.getMinutes() ?? 0, selected?.getSeconds() ?? 0, selected?.getMilliseconds() ?? 0)
              onChange(grantLocalDateTime(next))
              setOpen(false)
            }} />
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label className="min-w-0 space-y-1 text-xs">الساعة (24)
          <select aria-label={'ساعة ' + timeLabel} className="h-10 w-full min-w-0 rounded-lg border bg-white px-2" disabled={disabled || !selected} value={selected?.getHours() ?? 0}
            onChange={e => changeTime(Number(e.target.value), selected?.getMinutes() ?? 0)}>
            {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{String(hour).padStart(2, '0')}</option>)}
          </select>
        </label>
        <label className="min-w-0 space-y-1 text-xs">الدقيقة
          <select aria-label={'دقيقة ' + timeLabel} className="h-10 w-full min-w-0 rounded-lg border bg-white px-2" disabled={disabled || !selected} value={selected?.getMinutes() ?? 0}
            onChange={e => changeTime(selected?.getHours() ?? 0, Number(e.target.value))}>
            {Array.from({ length: 60 }, (_, minute) => <option key={minute} value={minute}>{String(minute).padStart(2, '0')}</option>)}
          </select>
        </label>
      </div>
    </div>
  )
}

export function AdminFinanceTab() {
  const { toast } = useToast()
  const { confirmAction, promptAction, dialog: actionDialog } = useAdminActionDialog()
  const [payments, setPayments] = useState<PaymentRow[]>([])
  const [totals, setTotals] = useState({ collected: 0, pending: 0, count: 0, paidCount: 0, manualPendingCount: 0, manualPendingAmount: 0, manualAiLiveCreditCount: 0, manualAiLiveCreditAmount: 0 })
  const [report, setReport] = useState<Report | null>(null)
  const [loading, setLoading] = useState(true)
  const [paymentSearch, setPaymentSearch] = useState('')
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('ALL')
  const [paymentPage, setPaymentPage] = useState(1)
  const [paymentPageSize, setPaymentPageSize] = useState(25)
  const [paymentTotal, setPaymentTotal] = useState(0)
  const [paymentRefresh, setPaymentRefresh] = useState(0)
  const paymentAdminId = useAppStore(state => state.user?.role === 'ADMIN' ? state.user.id : null)
  const paymentView = useAppStore(state => state.view)
  const paymentConfirmLock = useRef(false)
  const [paymentQueryRevision, setPaymentQueryRevision] = useState(0)
  const paymentQueryRevisionRef = useRef(0)
  const invalidatePaymentScope = useCallback(() => {
    setPaymentQueryRevision(++paymentQueryRevisionRef.current)
  }, [])
  const [paymentLoadedKey, setPaymentLoadedKey] = useState<string | null>(null)
  const paymentRequestKey = JSON.stringify([paymentAdminId, paymentSearch, paymentStatusFilter, paymentPage, paymentPageSize, paymentRefresh, paymentQueryRevision])
  const paymentResultsPending = loading || paymentLoadedKey !== paymentRequestKey
  const [pdfBusy, setPdfBusy] = useState<string | null>(null)
  const [waiverBusy, setWaiverBusy] = useState<string | null>(null)
  const [proofReviewBusy, setProofReviewBusy] = useState<string | null>(null)
  const [generatedWaiverCodes, setGeneratedWaiverCodes] = useState<Record<string, string>>({})
  const [copiedWaiverPaymentId, setCopiedWaiverPaymentId] = useState<string | null>(null)
  // Readiness is controlled by the server-side grant migration gate.
  // Existing waiver actions remain available even when organization is not ready.
  const [grantOrganizationReady, setGrantOrganizationReady] = useState(false)
  const [grantPolicies, setGrantPolicies] = useState<OrganizedGrantPolicy[]>([])
  const [stuckGrantOperations, setStuckGrantOperations] = useState<StuckGrantOperation[]>([])
  const [resolvingGrantOperationId, setResolvingGrantOperationId] = useState('')
  const [grantPrograms, setGrantPrograms] = useState<Array<{ id: string; titleAr: string }>>([])
  const [grantAdmissions, setGrantAdmissions] = useState<Array<{ id: string; reference: string; fullName: string; program: string }>>([])
  const [grantStudentSearch, setGrantStudentSearch] = useState('')
  const [grantKind, setGrantKind] = useState<'STUDENT' | 'ACCREDITATION' | 'RESEARCHER'>('STUDENT')
  const [grantAgents, setGrantAgents] = useState<Array<{ id: string; orgName: string; repName: string; email: string; accreditationType: string | null }>>([])
  const [grantAgentSearch, setGrantAgentSearch] = useState('')
  const [grantSaving, setGrantSaving] = useState(false)
  const [grantPolicyError, setGrantPolicyError] = useState('')
  const [grantSelection, setGrantSelection] = useState<Record<string, string>>({})
  const [grantQuoteDialog, setGrantQuoteDialog] = useState<{ payment: PaymentRow; quote: OrganizedGrantQuote } | null>(null)
  const [grantForm, setGrantForm] = useState(newGrantForm)
  const [grantEdit, setGrantEdit] = useState<OrganizedGrantPolicy | null>(null)
  const grantFormRef = useRef<HTMLDivElement>(null)
  const grantFinancialLocked = grantEdit !== null && grantEdit.financialLocked !== false
  const [openFinanceSection, setOpenFinanceSection] = useState<'payments' | 'reports' | 'grants' | null>('payments')
  const toggleFinanceSection = (section: 'payments' | 'reports' | 'grants') => {
    invalidatePaymentScope()
    const y = typeof window !== 'undefined' ? window.scrollY : 0
    setOpenFinanceSection((current) => (current === section ? null : section))
    if (typeof window !== 'undefined') window.setTimeout(() => window.scrollTo({ top: y, behavior: 'auto' }), 0)
  }

  const loadGrantPolicies = useCallback(async () => {
    try {
      const response = await api<{ policies: OrganizedGrantPolicy[]; ready: boolean; stuckOperations?: StuckGrantOperation[] }>('/api/admin/payments/waivers?mode=policies')
      setGrantPolicies(Array.isArray(response.policies) ? response.policies : [])
      setStuckGrantOperations(Array.isArray(response.stuckOperations) ? response.stuckOperations : [])
      setGrantOrganizationReady(response.ready === true)
      setGrantPolicyError('')
    } catch (error: any) {
      setGrantOrganizationReady(false)
      setGrantPolicyError(error?.message || 'تعذر تحميل تعريفات المنح')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (!cancelled) void loadGrantPolicies()
    }, 0)
    api<{ programs: Array<{ id: string; titleAr: string }> }>('/api/programs?summary=1')
      .then((result) => { if (!cancelled) setGrantPrograms(Array.isArray(result.programs) ? result.programs : []) })
      .catch(() => { if (!cancelled) setGrantPolicyError('تعذر تحميل قائمة التخصصات') })
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [loadGrantPolicies])

  useEffect(() => {
    if (grantForm.scope !== 'INDIVIDUAL' || grantStudentSearch.trim().length < 2) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ search: grantStudentSearch.trim(), pageSize: '20' })
      api<{ applications: Array<{ id: string; reference: string; fullName: string; program: string }> }>(`/api/admin/admissions?${params}`)
        .then((result) => { if (!cancelled) setGrantAdmissions(Array.isArray(result.applications) ? result.applications : []) })
        .catch(() => { if (!cancelled) setGrantAdmissions([]) })
    }, 300)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [grantStudentSearch, grantForm.scope])

  useEffect(() => {
    if (grantKind !== 'ACCREDITATION' || grantForm.scope !== 'INDIVIDUAL' || grantAgentSearch.trim().length < 2) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ search: grantAgentSearch.trim(), kind: 'ACCREDITATION', pageSize: '20' })
      api<{ applications: Array<{ id: string; orgName: string; repName: string; email: string; accreditationType: string | null }> }>(`/api/admin/applications?${params}`)
        .then((result) => { if (!cancelled) setGrantAgents(Array.isArray(result.applications) ? result.applications : []) })
        .catch(() => { if (!cancelled) setGrantAgents([]) })
    }, 300)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [grantAgentSearch, grantForm.scope, grantKind])

  const resetGrantForm = () => {
    setGrantEdit(null)
    setGrantForm(newGrantForm())
    setGrantKind('STUDENT')
    setGrantStudentSearch('')
    setGrantAgentSearch('')
    setGrantAdmissions([])
    setGrantAgents([])
  }

  const startGrantEdit = (policy: OrganizedGrantPolicy) => {
    if (grantSaving || !grantOrganizationReady) return
    setGrantEdit(policy)
    const isResearcherPolicy = Boolean(policy.accreditationTypes?.includes('ACADEMIC_RESEARCHER'))
    setGrantKind(isResearcherPolicy ? 'RESEARCHER' : policy.accreditationTypes?.length ? 'ACCREDITATION' : 'STUDENT')
    setGrantForm({
      title: policy.title, scope: policy.scope, coverage: policy.coverage, valueMode: policy.valueMode,
      value: policy.valueMode === 'FULL' ? '' : String(policy.value), reason: policy.reason,
      programIds: policy.programIds || [], admissionId: policy.admissionId || '', agentId: policy.agentId || '',
      accreditationTypes: policy.accreditationTypes || [],
      seatLimits: Object.fromEntries((policy.programAvailability || []).map(item => [item.programId, item.seats == null ? '' : String(item.seats)])),
      startsAt: grantLocalDateTime(policy.startsAt), endsAt: grantLocalDateTime(policy.endsAt),
    })
    setGrantStudentSearch('')
    setGrantAgentSearch('')
    setGrantAdmissions([])
    setGrantAgents([])
    grantFormRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const saveGrantPolicy = async () => {
    if (grantSaving || !grantOrganizationReady) return
    setGrantSaving(true)
    try {
      const startsAt = grantForm.startsAt ? (grantEdit?.startsAt && grantLocalDateTime(grantEdit.startsAt) === grantForm.startsAt ? grantEdit.startsAt : new Date(grantForm.startsAt).toISOString()) : null
      const endsAt = grantForm.endsAt ? (grantEdit?.endsAt && grantLocalDateTime(grantEdit.endsAt) === grantForm.endsAt ? grantEdit.endsAt : new Date(grantForm.endsAt).toISOString()) : null
      if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) throw new Error('نهاية فترة المنحة يجب أن تكون بعد البداية')
      const types = grantKind === 'STUDENT'
        ? []
        : grantKind === 'RESEARCHER'
          ? ['ACADEMIC_RESEARCHER']
          : grantForm.scope === 'GENERAL' ? Object.keys(ACCREDITATION_TYPE_LABELS) : grantForm.accreditationTypes
      if (!grantFinancialLocked && grantKind === 'ACCREDITATION' && !types.length) throw new Error('اختر نوع الاعتماد أو الطلب المستفيد')
      const metadata = { title: grantForm.title, reason: grantForm.reason, startsAt, endsAt }
      const payload = grantFinancialLocked ? metadata : { ...grantForm, ...metadata, accreditationTypes: types, value: Number(grantForm.value || 0) }
      const result = await api<{ policy: OrganizedGrantPolicy }>('/api/admin/payments/waivers', {
        method: grantEdit ? 'PATCH' : 'POST',
        body: JSON.stringify(grantEdit
          ? { ...payload, action: 'UPDATE_POLICY', policyId: grantEdit.id, expectedUpdatedAt: grantEdit.updatedAt, metadataOnly: grantFinancialLocked }
          : { ...payload, action: 'CREATE_POLICY' }),
      })
      toast({
        title: grantEdit ? 'تم تحديث المنحة' : 'تم حفظ المنحة غير مفعّلة',
        description: grantEdit ? result.policy.title : result.policy.title + ' — راجع الشروط والمقاعد، ثم فعّلها من القائمة.',
      })
      resetGrantForm()
      await loadGrantPolicies()
    } catch (error: any) {
      toast({ title: 'لم تُحفظ المنحة', description: error?.message || 'تحقق من الحقول والشروط', variant: 'destructive' })
      if (error?.status === 409) await loadGrantPolicies()
    } finally { setGrantSaving(false) }
  }

  const toggleGrantPolicy = async (policy: OrganizedGrantPolicy) => {
    if (grantSaving || !grantOrganizationReady) return
    setGrantSaving(true)
    try {
      await api('/api/admin/payments/waivers', { method: 'PATCH', body: JSON.stringify({ action: 'TOGGLE_POLICY', policyId: policy.id, active: !policy.active, expectedUpdatedAt: policy.updatedAt }) })
      if (grantEdit?.id === policy.id) resetGrantForm()
      await loadGrantPolicies()
    } catch (error: any) {
      toast({ title: 'تعذر تغيير حالة المنحة', description: error?.message || 'حاول مجددًا', variant: 'destructive' })
      if (error?.status === 409) await loadGrantPolicies()
    } finally { setGrantSaving(false) }
  }

  const deleteGrantPolicy = async (policy: OrganizedGrantPolicy) => {
    if (grantSaving || !grantOrganizationReady || policy.canDelete !== true) return
    setGrantSaving(true)
    try {
      if (!await confirmAction({ title: 'حذف تعريف المنحة؟', description: policy.title + ' — يُحذف التعريف غير المستخدم نهائيًا. لا يمكن حذف منح لها سجل إصدار أو انتظار.', confirmLabel: 'حذف المنحة', tone: 'danger' })) return
      const params = new URLSearchParams({ policyId: policy.id, expectedUpdatedAt: policy.updatedAt })
      await api('/api/admin/payments/waivers?' + params.toString(), { method: 'DELETE' })
      if (grantEdit?.id === policy.id) resetGrantForm()
      toast({ title: 'تم حذف المنحة' })
      await loadGrantPolicies()
    } catch (error: any) {
      toast({ title: 'تعذر حذف المنحة', description: error?.message || 'أعد تحميل القائمة', variant: 'destructive' })
      await loadGrantPolicies()
    } finally { setGrantSaving(false) }
  }

  const resolveStuckGrantOperation = async (operationId: string, decision: 'RELEASE' | 'RESTORE') => {
    if (resolvingGrantOperationId) return
    setResolvingGrantOperationId(operationId)
    try {
      await api('/api/admin/payments/waivers', { method: 'PATCH', body: JSON.stringify({ action: 'RESOLVE_GRANT_OPERATION', operationId, decision }) })
      toast({ title: decision === 'RELEASE' ? 'حُرّر مقعد العملية' : 'استُعيدت العملية كمُصدَرة', description: 'تمت تسوية العملية العالقة وتحديث القائمة' })
      await loadGrantPolicies()
    } catch (error: any) {
      toast({ title: 'تعذرت تسوية العملية', description: error?.message || 'حاول مجددًا', variant: 'destructive' })
    } finally { setResolvingGrantOperationId('') }
  }

  const previewOrganizedGrant = async (payment: PaymentRow) => {
    const policyId = grantSelection[payment.id]
    if (!policyId) {
      toast({ title: 'اختر منحة أولاً', description: 'حدّد منحة عامة أو مخصصة للتخصص، أو أنشئ منحة فردية لهذا الطالب', variant: 'destructive' })
      return
    }
    setWaiverBusy(payment.id)
    try {
      const params = new URLSearchParams({ mode: 'quote', policyId, paymentId: payment.id })
      const result = await api<{ quote: OrganizedGrantQuote }>(`/api/admin/payments/waivers?${params}`)
      setGrantQuoteDialog({ payment, quote: result.quote })
    } catch (error: any) {
      toast({ title: payment.agent ? 'طلب الاعتماد غير مؤهل أو الفاتورة غير قابلة للإعفاء' : 'الطالب غير مؤهل أو الفاتورة غير قابلة للإعفاء', description: error?.message || 'راجع المنحة والتخصص', variant: 'destructive' })
    } finally { setWaiverBusy(null) }
  }

  const issueOrganizedGrant = async () => {
    if (!grantQuoteDialog || grantSaving) return
    const { payment, quote } = grantQuoteDialog
    setGrantSaving(true)
    try {
      const result = await api<{ code: string; waiver: PaymentWaiverCodeRow; emailStatus?: string; whatsapp?: string; whatsappArchiveWarning?: string }>('/api/admin/payments/waivers', {
        method: 'POST',
        body: JSON.stringify({ action: 'ISSUE_POLICY', paymentId: payment.id, policyId: quote.policy.id, signature: quote.signature }),
      })
      setGeneratedWaiverCodes((prev) => ({ ...prev, [payment.id]: result.code }))
      await copyWaiverCode(payment.id, result.code)
      const mailNote = result.emailStatus === 'SENT'
        ? 'تم إرسال البريد ✅'
        : result.emailStatus === 'FAILED'
          ? 'فشل إرسال البريد، انسخ الكود يدوياً'
          : 'لم يتم إرسال بريد، انسخ الكود يدوياً'
      toast({
        title: 'صدر كود المنحة بالنظام المالي الحالي',
        description: mailNote + ' — ' + waiverWhatsAppNote(result.whatsapp)
          + (result.whatsappArchiveWarning ? ' — ' + result.whatsappArchiveWarning : ''),
        variant: result.emailStatus === 'FAILED' || result.whatsappArchiveWarning ? 'destructive' : undefined,
      })
      setGrantQuoteDialog(null)
      load()
    } catch (error: any) {
      toast({ title: 'توقف إصدار المنحة', description: error?.message || 'أعد التحقق من الفواتير والتخصص', variant: 'destructive' })
    } finally { setGrantSaving(false) }
  }

  const load = () => { invalidatePaymentScope(); setPaymentRefresh((v) => v + 1) }

  useEffect(() => {
    if (!paymentAdminId) return
    let cancelled = false
    const requestRevision = paymentQueryRevision
    const isCurrent = () => !cancelled && requestRevision === paymentQueryRevisionRef.current
    setLoading(true)
    const timer = window.setTimeout(() => {
      if (!isCurrent()) return
      const params = new URLSearchParams({ page: String(paymentPage), pageSize: String(paymentPageSize), status: paymentStatusFilter })
      if (paymentSearch.trim()) params.set('search', paymentSearch.trim())
      api<{ payments: PaymentRow[]; totals: any; total: number }>(`/api/admin/payments?${params.toString()}`)
        .then((p) => {
          if (!isCurrent()) return
          setPayments(Array.isArray(p.payments) ? p.payments : [])
          setTotals(p.totals || { collected: 0, pending: 0, count: 0, paidCount: 0, manualPendingCount: 0, manualPendingAmount: 0, manualAiLiveCreditCount: 0, manualAiLiveCreditAmount: 0 })
          setPaymentTotal(Number(p.total || p.totals?.count || 0))
          setPaymentLoadedKey(paymentRequestKey)
        })
        .catch(() => { if (isCurrent()) { setPayments([]); setPaymentLoadedKey(paymentRequestKey) } })
        .finally(() => { if (isCurrent()) setLoading(false) })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [paymentAdminId, paymentSearch, paymentStatusFilter, paymentPage, paymentPageSize, paymentRefresh, paymentRequestKey, paymentQueryRevision])

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      api<Report>('/api/admin/reports')
        .then((r) => {
          if (!cancelled) setReport(r)
        })
        .catch(() => {
          if (!cancelled) setReport(null)
        })
    }, 700)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [paymentRefresh])

  const paymentConfirmationScope = useRef<{ adminId: string | null; payments: PaymentRow[]; revision: number; pending: boolean; section: string | null; view: string } | null>(null)
  useEffect(() => {
    paymentConfirmationScope.current = { adminId: paymentAdminId, payments, revision: paymentQueryRevision, pending: paymentResultsPending, section: openFinanceSection, view: paymentView }
    return () => { paymentConfirmationScope.current = null }
  }, [paymentAdminId, payments, paymentQueryRevision, paymentResultsPending, openFinanceSection, paymentView])

  const confirm = async (payment: PaymentRow) => {
    const blocked = paymentConfirmationBlock(payment)
    if (blocked) { toast({ title: 'لا يمكن تأكيد السداد', description: blocked, variant: 'destructive' }); return }
    const scopeAtOpen = paymentConfirmationScope.current
    const isCurrent = () => {
      const scope = paymentConfirmationScope.current
      const currentUser = useAppStore.getState().user
      const currentView = useAppStore.getState().view
      const tab = new URL(window.location.href).searchParams.get('tab')
      return !!scope && scope === scopeAtOpen && currentUser?.role === 'ADMIN' && currentUser.id === scope.adminId
        && scope.view === currentView && tab === 'finance' && scope.section === 'payments' && !scope.pending
        && scope.revision === paymentQueryRevisionRef.current
        && matchesPaymentConfirmation(payment, scope.payments.find(row => row.id === payment.id))
    }
    const stale = () => toast({ title: 'تغيّرت الفاتورة أو جلسة الإدارة', description: 'لا إرسال. أعد تحميل الفاتورة وافتح التأكيد من السجل الحالي.', variant: 'destructive' })
    const method = String(payment.method || payment.provider || '').toUpperCase()
    const proofs = payment.proofs || []
    const hasPendingProof = proofs.some((p) => p.status === 'PENDING')
    const hasAcceptedProof = proofs.some((p) => p.status === 'ACCEPTED')
    const savedReference = (payment.manualApprovalReference || '').trim()
    const savedNote = (payment.manualApprovalNote || '').trim()
    const evidenceSufficient = (hasAcceptedProof || savedReference.length >= 3) && (method !== 'DIRECT_PAYMENT' || savedNote.length >= 6)
    let approvalReference = ''
    let approvalNote = ''
    if (hasPendingProof) return
    let patchStarted = false
    try {
      const result = await runAdminSensitiveAction(paymentConfirmLock, {
        isCurrent,
        confirm: async () => {
          if (method !== 'USDT' && !evidenceSufficient) {
            const value = await promptAction({
              title: proofs.length > 0 ? 'تأكيد سداد بدليل إداري' : 'تأكيد سداد بدون إثبات مرفوع',
              description: paymentConfirmationDescription(payment) + '\n\nاكتب رقم الحوالة أو ملاحظة الاعتماد قبل تأكيد السداد حتى يظهر السبب في السجل.',
              fieldLabel: 'رقم الحوالة أو ملاحظة الاعتماد',
              defaultValue: payment.manualApprovalReference || payment.manualApprovalNote || '',
              placeholder: 'مثال: حوالة ويسترن رقم 123 أو اعتماد إداري موثق',
              required: true,
              minLength: method === 'DIRECT_PAYMENT' ? 6 : 3,
              multiline: true,
              confirmLabel: 'تأكيد السداد',
              tone: 'warning',
            })
            if (value === null) return false
            const trimmed = value.trim()
            const minEvidenceLength = method === 'DIRECT_PAYMENT' ? 6 : 3
            if (trimmed.length < minEvidenceLength) {
              toast({ title: 'مطلوب دليل اعتماد', description: `اكتب رقم حوالة أو ملاحظة واضحة لا تقل عن ${minEvidenceLength} أحرف، أو اطلب من الطالب رفع إثبات الدفع أولاً.`, variant: 'destructive' })
              return false
            }
            approvalReference = trimmed
            approvalNote = trimmed
            return true
          }
          return confirmAction({ title: 'تأكيد وصول المبلغ', description: paymentConfirmationDescription(payment), confirmLabel: 'تأكيد السداد', tone: 'warning' })
        },
        execute: async () => {
          // Refresh the official row after the dialog, before the one PATCH.
          // Search is fuzzy server-side; accept only the exact original ID and invoice number.
          const params = new URLSearchParams({ search: payment.invoiceNo, page: '1', pageSize: '100', status: 'ALL' })
          const fresh = await api<{ payments: PaymentRow[] }>(`/api/admin/payments?${params.toString()}`)
          const exact = fresh.payments?.find(row => row.id === payment.id && row.invoiceNo === payment.invoiceNo)
          if (!isCurrent() || !matchesPaymentConfirmation(payment, exact)) { stale(); load(); return }
          patchStarted = true
          await submitAdminPaymentConfirmationOnce(fetch, { id: payment.id, approvalReference, approvalNote })
          toast({ title: 'تم التأكيد', description: 'أُصدر إيصال الدفع وأُبلغ الطالب' })
          load()
        },
      })
      if (result === 'stale') stale()
    } catch (e: any) {
      if (e?.status === 401) useAppStore.setState({ user: null })
      if (!patchStarted) {
        toast({ title: 'تعذر التحقق من الفاتورة', description: 'لم يُرسل تأكيد السداد. أعد تحميل السجل ثم راجع الفاتورة.', variant: 'destructive' })
      } else if (!e?.status || e.status >= 500) {
        toast({ title: 'نتيجة السداد غير مؤكدة', description: 'لم يصل تأكيد نهائي من الخادم. يتم تحديث السجل الرسمي؛ لا تعِد التأكيد قبل مراجعته.', variant: 'destructive' })
      } else {
        toast({ title: 'رفض الخادم التأكيد', description: e.message + ' — راجع حالة الفاتورة قبل إعادة المحاولة.', variant: 'destructive' })
      }
      load()
    }
  }

  const reviewPaymentProof = async (payment: PaymentRow, proof: PaymentProofRow, action: 'ACCEPT' | 'REJECT') => {
    let reason = ''
    if (action === 'REJECT') {
      const value = await promptAction({
        title: 'رفض إثبات الدفع',
        description: `اكتب سبب رفض إثبات الفاتورة ${payment.invoiceNo}. سيصل السبب للطالب ليعيد رفع إثبات صحيح.`,
        fieldLabel: 'سبب الرفض',
        placeholder: 'مثال: الصورة غير واضحة أو المبلغ لا يطابق الفاتورة',
        required: true,
        minLength: 6,
        multiline: true,
        confirmLabel: 'رفض الإثبات',
        tone: 'danger',
      })
      if (value === null) return
      reason = value.trim()
      if (reason.length < 6) {
        toast({ title: 'سبب الرفض إلزامي', description: 'اكتب سبباً واضحاً يصل للطالب.', variant: 'destructive' })
        return
      }
    } else {
      const ok = await confirmAction({
        title: 'قبول إثبات الدفع',
        description: `سيتم قبول إثبات الفاتورة ${payment.invoiceNo} وتسوية الفاتورة وتفعيل أي أثر مرتبط بالسداد.`,
        confirmLabel: 'قبول وتسوية الفاتورة',
        tone: 'success',
      })
      if (!ok) return
    }
    setProofReviewBusy(proof.id)
    try {
      await api(`/api/admin/payments/proofs/${encodeURIComponent(proof.id)}`, { method: 'PATCH', body: JSON.stringify({ action, reason }) })
      toast({ title: action === 'ACCEPT' ? 'تم قبول الإثبات' : 'تم رفض الإثبات', description: action === 'ACCEPT' ? 'سُويت الفاتورة بعد قبول الإثبات.' : 'وصل سبب الرفض للطالب.' })
      load()
    } catch (e: any) {
      if (action === 'ACCEPT' && e?.code === 'UNDERPAYMENT_CONFIRMATION_REQUIRED') {
        const ok = await confirmAction({
          title: 'تأكيد قبول دفع ناقص',
          description: `المبلغ المحوّل ${e.declaredAmount}$ أقل من المبلغ المطلوب ${e.expectedAmount}$. هل تريد قبول هذا الإثبات وتسوية الفاتورة رغم الفرق؟`,
          confirmLabel: 'قبول الدفع الناقص',
          tone: 'warning',
        })
        if (ok) {
          await api(`/api/admin/payments/proofs/${encodeURIComponent(proof.id)}`, { method: 'PATCH', body: JSON.stringify({ action: 'ACCEPT', confirmUnderpayment: true }) })
          toast({ title: 'تم قبول الإثبات', description: 'سُويت الفاتورة بعد تأكيد قبول الدفع الناقص.' })
          load()
        }
      } else {
        toast({ title: 'تعذر مراجعة الإثبات', description: e.message, variant: 'destructive' })
      }
    } finally {
      setProofReviewBusy(null)
    }
  }

  const waiverLabel = (type?: string | null) => type === 'APPLICATION_FEE'
    ? 'إعفاء رسوم التقديم'
    : type === 'PARTIAL_TUITION'
      ? 'إعفاء جزئي'
      : type === 'FULL_SCHOLARSHIP'
        ? 'منحة كاملة'
        : 'إعفاء'

  const activeWaiverForPayment = (payment: PaymentRow) => payment.waiverCodes?.find((w) => ['ISSUED', 'VERIFIED'].includes(w.status)) || null

  const copyText = async (value: string) => {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return
    }
    const textarea = document.createElement('textarea')
    textarea.value = value
    textarea.setAttribute('readonly', 'true')
    textarea.style.position = 'fixed'
    textarea.style.left = '-9999px'
    document.body.appendChild(textarea)
    textarea.select()
    textarea.setSelectionRange(0, textarea.value.length)
    try {
      const ok = document.execCommand('copy')
      if (!ok) throw new Error('copy command failed')
    } finally {
      document.body.removeChild(textarea)
    }
  }

  const copyWaiverCode = async (paymentId: string, code: string) => {
    try {
      await copyText(code)
      setCopiedWaiverPaymentId(paymentId)
      toast({ title: 'تم نسخ كود الإعفاء', description: code })
      window.setTimeout(() => setCopiedWaiverPaymentId((current) => (current === paymentId ? null : current)), 1800)
    } catch (error) {
      console.warn('Failed to copy waiver code.', error)
      toast({ title: 'تعذر النسخ التلقائي', description: 'انسخ الكود الظاهر يدوياً.', variant: 'destructive' })
    }
  }

  const generateWaiver = async (payment: PaymentRow, waiverType: 'APPLICATION_FEE' | 'PARTIAL_TUITION' | 'FULL_SCHOLARSHIP') => {
    if (payment.status !== 'UNPAID') {
      toast({ title: 'لا يمكن إصدار كود إعفاء', description: 'الكود يصدر فقط للفواتير غير المسددة.', variant: 'destructive' })
      return
    }
    const activeWaiver = activeWaiverForPayment(payment)
    if (activeWaiver) {
      toast({ title: 'يوجد كود إعفاء نشط', description: `الكود الحالي ${activeWaiver.codePreview}. لا يمكن توليد كود آخر قبل استخدامه أو اعتماده.`, variant: 'destructive' })
      return
    }
    if (waiverBusy === payment.id) return
    let requestedAmount: number | null = null
    if (waiverType === 'PARTIAL_TUITION') {
      const amountText = await promptAction({
        title: 'مبلغ الإعفاء الجزئي',
        description: payment.purpose === 'APPLICATION_FEE'
          ? `اكتب مبلغ الإعفاء الإجمالي. سيتم احتساب ${payment.amount}$ لرسوم التقديم، وأي مبلغ زائد سيخصم من رسوم البرنامج.`
          : `اكتب مبلغ الإعفاء من فاتورة ${payment.invoiceNo}. المبلغ المتبقي الحالي ${payment.amount}$.`,
        fieldLabel: 'مبلغ الإعفاء بالدولار',
        placeholder: 'مثال: 100',
        required: true,
        minLength: 1,
        confirmLabel: 'متابعة',
        tone: 'warning',
      })
      if (amountText === null) return
      requestedAmount = Number(amountText)
      const isApplicationFee = payment.purpose === 'APPLICATION_FEE'
      if (!Number.isFinite(requestedAmount) || requestedAmount <= 0 || (!isApplicationFee && requestedAmount > Number(payment.amount || 0)) || (isApplicationFee && requestedAmount <= Number(payment.amount || 0))) {
        toast({
          title: 'مبلغ غير صالح',
          description: isApplicationFee ? 'في فاتورة التقديم، اكتب مبلغاً أكبر من 30$ حتى يخصم 30$ للتقديم والباقي من رسوم البرنامج.' : 'الإعفاء الجزئي يجب أن يكون أكبر من صفر وأقل من المبلغ المتبقي.',
          variant: 'destructive',
        })
        return
      }
    }
    const reason = await promptAction({
      title: `توليد كود ${waiverLabel(waiverType)}`,
      description: 'اكتب سبباً إدارياً واضحاً. سيظهر السبب في سجل التدقيق ولا يعتبر دفعاً فعلياً.',
      fieldLabel: 'سبب الإعفاء',
      placeholder: 'مثال: حالة إنسانية / قرار لجنة / منحة ممثل معتمدة',
      required: true,
      minLength: 6,
      multiline: true,
      confirmLabel: 'توليد الكود',
      tone: waiverType === 'FULL_SCHOLARSHIP' ? 'success' : 'warning',
    })
    if (reason === null) return
    setWaiverBusy(payment.id)
    try {
      const result = await api<{ code: string; waiver: PaymentWaiverCodeRow; emailStatus?: 'SENT' | 'FAILED' | 'SKIPPED'; whatsapp?: string; whatsappArchiveWarning?: string }>('/api/admin/payments/waivers', {
        method: 'POST',
        body: JSON.stringify({ paymentId: payment.id, waiverType, requestedAmount, reason }),
      })
      setGeneratedWaiverCodes((prev) => ({ ...prev, [payment.id]: result.code }))
      await copyWaiverCode(payment.id, result.code)
      const mailNote = result.emailStatus === 'SENT'
        ? 'تم إرسال البريد ✅'
        : result.emailStatus === 'FAILED'
          ? 'فشل إرسال البريد، انسخ الكود يدوياً'
          : 'لم يتم إرسال بريد، انسخ الكود يدوياً'
      toast({
        title: 'تم توليد ونسخ كود الإعفاء',
        description: `الكود: ${result.code} — ${mailNote} — ${waiverWhatsAppNote(result.whatsapp)}`
          + (result.whatsappArchiveWarning ? ' — ' + result.whatsappArchiveWarning : ''),
        variant: result.whatsappArchiveWarning ? 'destructive' : undefined,
      })
      load()
    } catch (e: any) {
      toast({ title: 'تعذر توليد كود الإعفاء', description: e.message, variant: 'destructive' })
    } finally {
      setWaiverBusy((current) => (current === payment.id ? null : current))
    }
  }


  const approveWaiver = async (payment: PaymentRow, resume = false) => {
    if (waiverBusy === payment.id) return
    const waiver = resume
      ? payment.waiverCodes?.find(w => w.status === 'APPROVED')
      : payment.waiverCodes?.find(w => w.status === 'VERIFIED') || payment.waiverCodes?.[0]
    if (!waiver) return
    if (resume && (payment.purpose !== 'ACCREDITATION' || !payment.agent || payment.agent.status !== 'APPROVED' || !['PAID', 'WAIVED'].includes(payment.status))) return
    const ok = await confirmAction({
      title: resume ? 'استكمال إصدار شهادة الاعتماد' : `اعتماد ${waiverLabel(waiver.waiverType)}`,
      description: resume ? 'يتحقق النظام من الفاتورة المرتبطة والشهادة الموجودة. لا يُطبّق الإعفاء مرة أخرى ولا تُكرر الشهادة أو إشعار إصدارها.'
        : 'سيتم تطبيق الإعفاء مالياً. الإعفاء الكامل يحول الفاتورة إلى معفاة وليس مدفوعة، والإعفاء الجزئي يخفض المبلغ المتبقي فقط.',
      confirmLabel: resume ? 'تحقق واستكمل الإصدار' : 'اعتماد الإعفاء',
      tone: 'success',
    })
    if (!ok) return
    setWaiverBusy(payment.id)
    try {
      const decision = await api<{ organizationWarning?: string }>('/api/admin/payments/waivers', {
        method: 'PATCH', body: JSON.stringify({ action: 'APPROVE', waiverId: waiver.id }),
      })
      toast({
        title: decision.organizationWarning ? 'تم الاعتماد المالي — مراجعة سجل المنحة مطلوبة' : resume ? 'انتهى التحقق من مسار إصدار الشهادة' : 'تم اعتماد الإعفاء',
        description: decision.organizationWarning || (resume ? 'تحقق من الشهادة في سجل الاعتمادات.' : 'تم تحديث الفاتورة وتسجيل القرار في سجل التدقيق.'),
        variant: decision.organizationWarning ? 'destructive' : undefined,
      })
    } catch (e: any) {
      toast({ title: resume ? 'تعذر استكمال إصدار الشهادة' : 'تعذر اعتماد الإعفاء', description: e.message, variant: 'destructive' })
    } finally {
      await load()
      setWaiverBusy(current => current === payment.id ? null : current)
    }
  }

  const cancelStudentWaiver = async (payment: PaymentRow, waiver: PaymentWaiverCodeRow) => {
    if (waiverBusy === payment.id) return
    const approved = waiver.status === 'APPROVED'
    const confirmed = await confirmAction({
      title: approved ? 'إلغاء المنحة المعتمدة عن الطالب' : 'إلغاء كود المنحة عن الطالب',
      description: approved
        ? 'سيعيد النظام المبالغ المعفاة إلى فواتير مستحقة ويوقف وصول الطالب إلى البرنامج فور نجاح الإلغاء إذا كان التحاقه قائمًا على هذه المنحة وحدها. إذا كان للطالب سداد مستقل أو نشاط أكاديمي، سيُرفض الإلغاء لحماية أمواله وسجله، ولن يظهر نجاح وهمي.'
        : 'سيُلغى كود الإعفاء الحالي ولن يستطيع الطالب استخدامه. لا تُعتبر العملية إلغاءً لأي سداد مستقل.',
      confirmLabel: approved ? 'تأكيد إلغاء المنحة وإيقاف الاستفادة' : 'تأكيد إلغاء الكود',
      tone: 'danger',
    })
    if (!confirmed) return
    setWaiverBusy(payment.id)
    try {
      await api('/api/admin/payments/waivers', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'CANCEL', waiverId: waiver.id }),
      })
      setGeneratedWaiverCodes((prev) => {
        const next = { ...prev }
        delete next[payment.id]
        return next
      })
      toast({
        title: approved ? 'أُلغيت المنحة مع انعكاسها المالي الآمن' : 'تم إلغاء كود الإعفاء',
        description: approved
          ? 'أُعيدت الفواتير إلى حالتها المستحقة وعُكس التفعيل المرتبط بالمنحة وفق حراسات الخادم. تحقق من حالة التحاق الطالب بعد تحديث البيانات.'
          : 'لم يعد الكود قابلًا للاستخدام.',
      })
      load()
    } catch (error: any) {
      toast({
        title: 'لم يتم إلغاء المنحة',
        description: error?.message || 'الإلغاء لم يكتمل. راجع وضع الفواتير والنشاط الأكاديمي قبل إعادة المحاولة.',
        variant: 'destructive',
      })
    } finally {
      setWaiverBusy((current) => current === payment.id ? null : current)
    }
  }

  const resendWaiver = async (payment: PaymentRow) => {
    if (waiverBusy === payment.id) return
    setWaiverBusy(payment.id)
    try {
      const result = await api<{ code: string; waiver: PaymentWaiverCodeRow; emailStatus?: 'SENT' | 'FAILED' | 'SKIPPED'; whatsapp?: string; whatsappArchiveWarning?: string; organizationWarning?: string }>('/api/admin/payments/waivers', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'RESEND', paymentId: payment.id }),
      })
      setGeneratedWaiverCodes((prev) => ({ ...prev, [payment.id]: result.code }))
      const mailNote = result.emailStatus === 'SENT'
        ? 'تم إرسال البريد ✅'
        : result.emailStatus === 'FAILED'
          ? 'فشل إرسال البريد'
          : 'لم يتم إرسال بريد'
      const waNote = waiverWhatsAppNote(result.whatsapp)
      toast({
        title: result.organizationWarning ? 'أعيد إرسال التحقق — ربط المنحة يحتاج مراجعة' : 'تم إعادة إرسال التحقق',
        description: 'الكود الجديد: ' + result.code + ' — ' + mailNote + ' — ' + waNote
          + (result.whatsappArchiveWarning ? ' — ' + result.whatsappArchiveWarning : '')
          + (result.organizationWarning ? ' — ' + result.organizationWarning : ''),
        variant: result.organizationWarning || result.whatsappArchiveWarning ? 'destructive' : undefined,
      })
      load()
    } catch (e: any) {
      toast({ title: 'تعذر إعادة إرسال التحقق', description: e.message, variant: 'destructive' })
    } finally {
      setWaiverBusy((current) => (current === payment.id ? null : current))
    }
  }

  const openInvoicePdf = async (id: string) => {
    const popup = window.open('', '_blank')
    if (popup) {
      popup.document.write('<p style="font-family:Arial;padding:24px;text-align:center">Preparing invoice PDF...</p>')
      try { popup.opener = null } catch (error) { console.warn('Unable to detach invoice PDF popup opener.', error) }
    }
    setPdfBusy(id)
    try {
      const token = getToken()
      const res = await fetch(`/api/pdf/invoices/${encodeURIComponent(id)}`, {
        cache: 'no-store',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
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
        a.download = 'aact-invoice.pdf'
        document.body.appendChild(a)
        a.click()
        a.remove()
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e: any) {
      try { popup?.close() } catch (closeError) { console.warn('Unable to close invoice PDF popup after failure.', closeError) }
      toast({ title: 'تعذر فتح PDF الفاتورة', description: e.message, variant: 'destructive' })
    } finally {
      setPdfBusy(null)
    }
  }

  const filteredPayments = payments
  const pagedPayments = payments
  const currentPaymentPage = paymentPage
  const manualPendingCount = Number(totals.manualPendingCount || 0)
  const manualPendingAmount = Number(totals.manualPendingAmount || 0)
  const manualAiLiveCreditCount = Number(totals.manualAiLiveCreditCount || 0)
  const manualAiLiveCreditAmount = Number(totals.manualAiLiveCreditAmount || 0)

  const PURPOSE_L: Record<string, string> = {
    APPLICATION_FEE: 'رسوم تقديم',
    TUITION: 'رسوم دراسية',
    TUITION_INSTALLMENT: 'دفعة رسوم دراسية',
    ACCREDITATION_APP: 'تقديم اعتماد',
    ACCREDITATION_FEE: 'رسوم تقديم اعتماد',
    ACCREDITATION: 'اعتماد',
    COHORT_TRANSFER_FEE: 'رسوم نقل دفعة',
    COHORT_DEFERRAL_FEE: 'رسوم تأجيل دفعة',
    SERVICE_FEE: 'رسوم خدمة',
    AI_LIVE_CREDIT: 'باقة دقائق صوت للمشرف الذكي',
    OTHER: 'أخرى',
  }

  return (
    <div className="mt-4 space-y-5">
      {actionDialog}
      <Dialog open={Boolean(grantQuoteDialog)} onOpenChange={(open) => { if (!open && !grantSaving) setGrantQuoteDialog(null) }}>
        <DialogContent dir="rtl" className="w-[calc(100%-2rem)] max-w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] min-w-0 overflow-y-auto overflow-x-hidden sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>معاينة المنحة قبل إصدار الكود</DialogTitle>
            <DialogDescription>يُعاد حساب الأهلية والمبلغ من الخادم لحظة الإصدار، دون تغيير نظام المنح المالي.</DialogDescription>
          </DialogHeader>
          {grantQuoteDialog && (
            <div className="min-w-0 space-y-3 text-sm">
              <p className="break-words font-black">{grantQuoteDialog.quote.policy.title}</p>
              <p className="break-words">{grantQuoteDialog.payment.agent?.orgName || grantQuoteDialog.payment.admission?.fullName || grantQuoteDialog.payment.payerName || 'طالب'}</p>
              <p className="break-words text-slate-600">{grantQuoteDialog.payment.agent ? (ACCREDITATION_TYPE_LABELS[grantQuoteDialog.payment.agent.accreditationType || ''] || 'اعتماد') : (grantQuoteDialog.payment.admission?.program || 'تخصص غير محدد')}</p>
              <p className="rounded-xl bg-slate-50 p-3 font-bold leading-6">{grantQuoteDialog.quote.summary}</p>
              <p className="text-xs text-slate-500">قيمة السياسة: {grantQuoteDialog.quote.policy.valueMode === 'FULL' ? '100%' : String(grantQuoteDialog.quote.policy.value) + (grantQuoteDialog.quote.policy.valueMode === 'PERCENT' ? '%' : ' دولار')} — أساس الحساب: {(grantQuoteDialog.quote.baseCents / 100).toFixed(2)} دولار.</p>
              <p className="text-xs text-slate-600">كود واحد لفاتورة {grantQuoteDialog.payment.invoiceNo}، بنفس إجراءات الأكواد والتحقق والاعتماد الموجودة.</p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="outline" disabled={grantSaving} onClick={() => setGrantQuoteDialog(null)}>إلغاء</Button>
                <Button type="button" disabled={grantSaving || !grantOrganizationReady} onClick={() => void issueOrganizedGrant()}>{grantSaving ? 'جارٍ الإصدار…' : 'تأكيد وإصدار الكود'}</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      {/* KPIs المالية */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="border-[#0f2b46]/10"><CardContent className="p-4 text-center">
          <p className="text-xl font-black text-emerald-700">{totals.collected}$</p>
          <p className="text-[10px] font-bold text-slate-500">إجمالي المحصّل</p>
        </CardContent></Card>
        <Card className="border-[#0f2b46]/10"><CardContent className="p-4 text-center">
          <p className="text-xl font-black text-amber-600">{totals.pending}$</p>
          <p className="text-[10px] font-bold text-slate-500">مستحق غير مسدد (الفواتير القابلة للتحصيل)</p>
        </CardContent></Card>
        <Card className="border-[#0f2b46]/10"><CardContent className="p-4 text-center">
          <p className="text-xl font-black text-[#0f2b46]">{totals.paidCount}/{totals.count}</p>
          <p className="text-[10px] font-bold text-slate-500">فواتير مسددة</p>
        </CardContent></Card>
        <Card className="border-[#0f2b46]/10"><CardContent className="p-4 text-center">
          <p className="text-xl font-black text-[#0f2b46]">{report?.admissionStats.certified || 0}</p>
          <p className="text-[10px] font-bold text-slate-500">شهادات صادرة (طلبات)</p>
        </CardContent></Card>
      </div>

      {(manualPendingCount > 0 || manualAiLiveCreditCount > 0) && (
        <Card className="border-amber-200 bg-amber-50/70">
          <CardContent className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
            <div>
              <h3 className="text-sm font-black text-[#0f2b46]">طلبات دفع مباشر بانتظار تأكيد وصول المبلغ</h3>
              <p className="mt-1 text-xs font-bold leading-6 text-slate-600">
                يوجد {manualPendingCount} طلب دفع مباشر/USDT بمبلغ {manualPendingAmount}$، منها {manualAiLiveCreditCount} طلب لباقات دقائق صوت بمبلغ {manualAiLiveCreditAmount}$. مبالغ باقات الصوت خدمة إضافية ولا تُخصم من متبقي الرسوم الدراسية.
              </p>
            </div>
            <Button
              size="sm"
              onClick={() => { invalidatePaymentScope(); setPaymentStatusFilter('MANUAL_PENDING'); setPaymentPage(1) }}
              className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]"
            >
              عرض طلبات الدفع المباشر
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-2 rounded-2xl border border-[#0f2b46]/10 bg-white p-3 sm:grid-cols-2" aria-label="مساحات عمل المالية والفواتير">
        {([
          ['payments', 'الفواتير والإثباتات والإعفاءات', `${paymentTotal} فاتورة ضمن الفلتر الحالي`],
          ['grants', 'تنظيم المنح', `${grantPolicies.length} تعريف منحة · عامة وتخصصات وفردية`],
          ['reports', 'التقارير والتحليلات', report ? `${report.admissionStats.total} طلب · ${report.agentPerformance.length} وكيل` : 'التقارير غير محملة بعد'],
        ] as const).map(([value, title, summary]) => {
          const active = openFinanceSection === value
          return (
            <button
              key={value}
              type="button"
              aria-expanded={active}
              aria-controls={`finance-section-${value}`}
              onClick={() => toggleFinanceSection(value)}
              className={`rounded-xl border px-3 py-2 text-right transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a227] focus-visible:ring-offset-2 ${active ? 'border-[#c9a227]/60 bg-[#fffaf0] text-[#0f2b46]' : 'border-slate-100 bg-slate-50 text-slate-500 hover:bg-slate-100'}`}
            >
              <span className="block text-xs font-black">{title}</span>
              <span className="mt-1 block truncate text-[10px] font-bold opacity-80">{summary}</span>
            </button>
          )
        })}
      </div>

      <div id="finance-section-grants" role="region" aria-label="تنظيم المنح" hidden={openFinanceSection !== 'grants'} className="space-y-3">
        <Card className="min-w-0 border-[#0f2b46]/10">
          <CardContent className="space-y-4 p-3 sm:p-4">
            <div ref={grantFormRef} className="scroll-mt-24" />
            <div>
              <h3 className="text-base font-black text-[#0f2b46]">{grantEdit ? 'تعديل المنحة: ' + grantEdit.title : 'تنظيم المنح العامة والتخصصية والفردية'}</h3>
              {grantFinancialLocked && <p role="status" className="mt-2 rounded-lg bg-amber-50 p-2 text-xs font-bold text-amber-900">لهذه المنحة سجل إصدار أو انتظار. يُسمح بتعديل الاسم والسبب وفترة الإصدار فقط، وتبقى الشروط المالية والمستفيدون والمقاعد محفوظة.</p>}
              <p className="mt-1 text-xs font-bold leading-6 text-slate-600">هذه الطبقة تنظم من يستحق الإعفاء وقيمته، ثم تسلمه لنظام الأكواد والفواتير الحالي. حملات المقاعد ومواعيد التقديم منفصلة عن هذه الإدارة.</p>
              {!grantOrganizationReady && (
                <p role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-black leading-6 text-amber-900">
                  تنظيم المنح والحملات قيد التحصين. إنشاء تعريفات جديدة وإصدار أكواد من التنظيم موقوفان حتى اكتمال الجداول المستقلة والتحقق من سلامة المقاعد. إصدار الإعفاءات الحالي وإعادة الإرسال والاعتماد في المالية مستمر كما كان.
                </p>
              )}
            </div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="grant-title">اسم المنحة</Label>
                <Input id="grant-title" disabled={grantSaving} value={grantForm.title} onChange={(e) => setGrantForm((p) => ({ ...p, title: e.target.value }))} placeholder="مثال: منحة تخصص الإدارة" />
              </div>
              <fieldset disabled={grantFinancialLocked || grantSaving} className="contents">
              <div className="space-y-1.5">
                <Label htmlFor="grant-kind">المنحة لـ</Label>
                <select id="grant-kind" className="h-10 w-full min-w-0 rounded-lg border bg-white px-3 text-sm"
                  value={grantKind} onChange={(e) => {
                    const next = e.target.value as 'STUDENT' | 'ACCREDITATION' | 'RESEARCHER'
                    setGrantKind(next)
                    setGrantForm((p) => ({
                      ...p,
                      scope: next === 'RESEARCHER' && p.scope === 'PROGRAM' ? 'GENERAL' : p.scope,
                      coverage: next === 'RESEARCHER'
                        ? (['TUITION', 'PEER_REVIEW', 'RESEARCH_BOTH'].includes(p.coverage) ? p.coverage : 'RESEARCH_BOTH')
                        : (['REGISTRATION', 'TUITION', 'BOTH'].includes(p.coverage) ? p.coverage : 'TUITION'),
                      programIds: [], seatLimits: {}, admissionId: '', accreditationTypes: next === 'RESEARCHER' ? ['ACADEMIC_RESEARCHER'] : [], agentId: '',
                    }))
                    setGrantStudentSearch('')
                    setGrantAgentSearch('')
                    setGrantAgents([])
                  }}>
                  <option value="STUDENT">طالب (دراسة)</option>
                  <option value="ACCREDITATION">طلب اعتماد (مدرب / مستشار / هيئة)</option>
                  <option value="RESEARCHER">الباحث الأكاديمي وتحكيم البحوث</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="grant-scope">نوع المنحة</Label>
                <select id="grant-scope" className="h-10 w-full min-w-0 rounded-lg border bg-white px-3 text-sm"
                  value={grantForm.scope} onChange={(e) => setGrantForm((p) => ({ ...p, scope: e.target.value, programIds: [], seatLimits: {}, admissionId: '', agentId: '', accreditationTypes: grantKind === 'RESEARCHER' ? ['ACADEMIC_RESEARCHER'] : [] }))}>
                  {grantKind !== 'RESEARCHER' && (
                    <option value="PROGRAM">{grantKind === 'ACCREDITATION' ? 'نوع اعتماد أو أكثر' : 'تخصص أو تخصصات محددة'}</option>
                  )}
                  <option value="INDIVIDUAL">{grantKind === 'ACCREDITATION' ? 'طلب اعتماد محدد لأي سبب' : grantKind === 'RESEARCHER' ? 'باحث أكاديمي محدد لأي سبب' : 'طالب محدد لأي سبب'}</option>
                  <option value="GENERAL">{grantKind === 'ACCREDITATION' ? 'عامة لكل أنواع الاعتماد' : grantKind === 'RESEARCHER' ? 'عامة لجميع الباحثين الأكاديميين' : 'عامة لكل التخصصات'}</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="grant-coverage">الرسوم المشمولة</Label>
                <select id="grant-coverage" className="h-10 w-full min-w-0 rounded-lg border bg-white px-3 text-sm"
                  value={grantForm.coverage} onChange={(e) => setGrantForm((p) => ({ ...p, coverage: e.target.value, valueMode: e.target.value === 'REGISTRATION' ? 'FULL' : p.valueMode }))}>
                  {grantKind === 'RESEARCHER' ? (
                    <>
                      <option value="TUITION">رسوم اعتماد الباحث الأكاديمي فقط</option>
                      <option value="PEER_REVIEW">رسوم تحكيم البحث العلمي فقط</option>
                      <option value="RESEARCH_BOTH">رسوم اعتماد الباحث ورسوم التحكيم معًا</option>
                    </>
                  ) : (
                    <>
                      <option value="REGISTRATION">{grantKind === 'ACCREDITATION' ? 'رسوم تقديم الاعتماد فقط' : 'رسوم التسجيل فقط'}</option>
                      <option value="TUITION">{grantKind === 'ACCREDITATION' ? 'رسوم فئة الاعتماد فقط' : 'الرسوم الدراسية فقط'}</option>
                      <option value="BOTH">{grantKind === 'ACCREDITATION' ? 'رسوم التقديم ورسوم الفئة' : 'رسوم التسجيل والرسوم الدراسية'}</option>
                    </>
                  )}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="grant-value-mode">قيمة المنحة</Label>
                <select id="grant-value-mode" className="h-10 w-full min-w-0 rounded-lg border bg-white px-3 text-sm"
                  value={grantForm.valueMode} onChange={(e) => setGrantForm((p) => ({ ...p, valueMode: e.target.value }))}>
                  <option value="FULL">كاملة 100%</option>
                  <option value="PERCENT" disabled={grantForm.coverage === 'REGISTRATION'}>جزئية بالنسبة المئوية</option>
                  <option value="AMOUNT" disabled={grantForm.coverage === 'REGISTRATION'}>جزئية بمبلغ بالدولار</option>
                </select>
              </div>
              {grantForm.valueMode !== 'FULL' && (
                <div className="space-y-1.5">
                  <Label htmlFor="grant-value">القيمة {grantForm.valueMode === 'PERCENT' ? '(%)' : '($)'}</Label>
                  <Input id="grant-value" dir="ltr" type="number" min="0.01" step={grantForm.valueMode === 'PERCENT' ? '0.1' : '0.01'}
                    value={grantForm.value} onChange={(e) => setGrantForm((p) => ({ ...p, value: e.target.value }))} />
                </div>
              )}
              </fieldset>
              <div className="space-y-1.5">
                <Label htmlFor="grant-starts-at">بداية فترة المنحة (اختياري)</Label>
                <GrantDateTimeField id="grant-starts-at" value={grantForm.startsAt} disabled={grantSaving}
                  onChange={value => setGrantForm(prev => ({ ...prev, startsAt: value }))} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="grant-ends-at">نهاية فترة المنحة (اختياري)</Label>
                <GrantDateTimeField id="grant-ends-at" value={grantForm.endsAt} disabled={grantSaving}
                  onChange={value => setGrantForm(prev => ({ ...prev, endsAt: value }))} />
              </div>
              <p className="text-xs text-slate-500 sm:col-span-2">يعرض التقويم التواريخ الميلادية بالعربية، والتوقيت بحسب المنطقة الزمنية لجهازك.</p>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="grant-reason">سبب المنحة ومرجع القرار</Label>
                <Textarea id="grant-reason" rows={2} disabled={grantSaving} value={grantForm.reason}
                  onChange={(e) => setGrantForm((p) => ({ ...p, reason: e.target.value }))}
                  placeholder="ظروف إنسانية، قرار لجنة، تفوق، أو أي سبب خاص تقرره الإدارة" />
              </div>
            </div>
            <fieldset disabled={grantFinancialLocked || grantSaving} className="min-w-0 space-y-3">
            {grantForm.scope === 'PROGRAM' && grantKind === 'ACCREDITATION' && (
              <div className="space-y-2">
                <Label>أنواع الاعتماد المشمولة (يمكن اختيار أكثر من نوع)</Label>
                <div className="grid min-w-0 gap-2 rounded-xl border p-3 sm:grid-cols-2">
                  {(['COMPANY', 'CONSULTANT', 'TRAINER', 'QUALITY'] as const).map((type) => (
                    <label key={type} className="flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border bg-white p-2 text-xs font-bold">
                      <input type="checkbox" className="mt-1" checked={grantForm.accreditationTypes.includes(type)}
                        onChange={(e) => setGrantForm((p) => ({ ...p, accreditationTypes: e.target.checked
                          ? [...p.accreditationTypes, type] : p.accreditationTypes.filter((t) => t !== type) }))} />
                      <span className="min-w-0 break-words">{ACCREDITATION_TYPE_LABELS[type]}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {grantForm.scope === 'PROGRAM' && grantKind === 'STUDENT' && (
              <div className="space-y-2">
                <Label>التخصصات المشمولة (يمكن اختيار أكثر من تخصص)</Label>
                <div className="grid max-h-52 min-w-0 gap-2 overflow-y-auto rounded-xl border p-3 sm:grid-cols-2">
                  {grantPrograms.map((program) => (
                    <div key={program.id} className="min-w-0 space-y-1.5 rounded-lg border bg-white p-2">
                      <label className="flex min-w-0 cursor-pointer items-start gap-2 text-xs font-bold">
                        <input type="checkbox" className="mt-1" checked={grantForm.programIds.includes(program.id)}
                          onChange={(e) => setGrantForm((p) => ({ ...p, programIds: e.target.checked
                            ? [...p.programIds, program.id] : p.programIds.filter((id) => id !== program.id) }))} />
                        <span className="min-w-0 break-words">{program.titleAr}</span>
                      </label>
                      {grantForm.programIds.includes(program.id) && (
                        <Input type="number" inputMode="numeric" min={1} max={100000} step={1} dir="ltr"
                          aria-label={'عدد مقاعد منحة ' + program.titleAr}
                          placeholder="عدد المقاعد (فارغ = غير محدود)"
                          value={grantForm.seatLimits[program.id] || ''}
                          onChange={(e) => setGrantForm((p) => ({
                            ...p, seatLimits: { ...p.seatLimits, [program.id]: e.target.value },
                          }))} />
                      )}
                    </div>
                  ))}
                  {grantPrograms.length === 0 && <p className="text-xs text-red-600">لم تُحمّل قائمة التخصصات؛ لا يمكن حفظ منحة تخصصية الآن.</p>}
                </div>
              </div>
            )}
            {grantForm.scope === 'INDIVIDUAL' && grantKind === 'ACCREDITATION' && (
              <div className="space-y-2 rounded-xl border bg-slate-50 p-3">
                <Label htmlFor="grant-agent">طلب الاعتماد المستفيد من المنحة الفردية</Label>
                <Input id="grant-agent" value={grantAgentSearch} onChange={(e) => {
                  setGrantAgentSearch(e.target.value)
                  setGrantAgents([])
                  setGrantForm((p) => ({ ...p, agentId: '' }))
                }} placeholder="ابحث باسم الجهة أو الممثل أو البريد…" />
                {grantForm.agentId ? (
                  <p className="text-xs font-bold text-emerald-700">تم تحديد طلب الاعتماد. المنحة خاصة بهذا الطلب.</p>
                ) : (
                  <div className="max-h-48 space-y-1 overflow-y-auto">
                    {grantAgents.map((agent) => (
                      <button key={agent.id} type="button" className="block w-full min-w-0 rounded-lg border bg-white px-3 py-2 text-right text-xs hover:bg-blue-50"
                        onClick={() => {
                          setGrantForm((p) => ({ ...p, agentId: agent.id, accreditationTypes: agent.accreditationType ? [agent.accreditationType] : p.accreditationTypes }))
                          setGrantAgentSearch(`${agent.orgName} — ${agent.repName} — ${agent.email}`)
                        }}>
                        <span className="block break-words font-black">{agent.orgName} — {agent.repName}</span>
                        <span className="block break-words text-slate-500">{agent.email}{agent.accreditationType ? ' · ' + (ACCREDITATION_TYPE_LABELS[agent.accreditationType] || agent.accreditationType) : ''}</span>
                      </button>
                    ))}
                    {grantAgentSearch.length >= 2 && grantAgents.length === 0 && <p className="text-xs text-slate-500">لا توجد نتائج مطابقة في الصفحة الأولى من طلبات الاعتماد.</p>}
                  </div>
                )}
              </div>
            )}
            {grantForm.scope === 'INDIVIDUAL' && (grantKind === 'STUDENT' || grantKind === 'RESEARCHER') && (
              <div className="space-y-2 rounded-xl border bg-slate-50 p-3">
                <Label htmlFor="grant-student">{grantKind === 'RESEARCHER' ? 'طلب الباحث الأكاديمي المستفيد من المنحة الفردية' : 'الطالب المستفيد من المنحة الفردية'}</Label>
                <Input id="grant-student" value={grantStudentSearch} onChange={(e) => {
                  setGrantStudentSearch(e.target.value)
                  setGrantAdmissions([])
                  setGrantForm((p) => ({ ...p, admissionId: '' }))
                }} placeholder={grantKind === 'RESEARCHER' ? 'ابحث باسم الباحث أو رقم طلب الباحث الأكاديمي…' : 'ابحث بالاسم أو رقم طلب الالتحاق…'} />
                {grantForm.admissionId ? (
                  <p className="text-xs font-bold text-emerald-700">تم تحديد الطلب المستفيد. المنحة خاصة بهذا الطلب.</p>
                ) : (
                  <div className="max-h-48 space-y-1 overflow-y-auto">
                    {grantAdmissions.map((admission) => (
                      <button key={admission.id} type="button" className="block w-full min-w-0 rounded-lg border bg-white px-3 py-2 text-right text-xs hover:bg-blue-50"
                        onClick={() => { setGrantForm((p) => ({ ...p, admissionId: admission.id })); setGrantStudentSearch(`${admission.fullName} — ${admission.reference} — ${admission.program}`) }}>
                        <span className="block break-words font-black">{admission.fullName} — {admission.reference}</span>
                        <span className="block break-words text-slate-500">{admission.program}</span>
                      </button>
                    ))}
                    {grantStudentSearch.length >= 2 && grantAdmissions.length === 0 && <p className="text-xs text-slate-500">لا توجد نتائج مطابقة في الصفحة الأولى من الطلبات.</p>}
                  </div>
                )}
              </div>
            )}
            </fieldset>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="max-w-xl text-[11px] font-bold leading-5 text-slate-500">النسبة تُحوّل إلى سنتات على الخادم وقت إصدار الكود. الإعفاء الجزئي من رسوم التسجيل وحدها غير مدعوم حاليًا، لذلك لا يُعرض كخيار قابل للإصدار.</p>
              <div className="flex flex-wrap gap-2">
                {grantEdit && <Button type="button" variant="outline" disabled={grantSaving} onClick={resetGrantForm}>إلغاء التعديل</Button>}
                <Button type="button" disabled={grantSaving || !grantOrganizationReady} onClick={() => void saveGrantPolicy()}>
                  {grantSaving ? 'جارٍ الحفظ…' : grantEdit ? 'حفظ تعديلات المنحة' : 'حفظ تعريف المنحة'}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="min-w-0 border-[#0f2b46]/10">
          <CardContent className="space-y-3 p-4">
            {stuckGrantOperations.length > 0 && (
              <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
                <h5 className="text-xs font-black text-amber-900">عمليات إصدار عالقة تحتاج تسوية ({stuckGrantOperations.length})</h5>
                <p className="text-[11px] font-bold text-amber-800">هذه العمليات تحجز مقاعد رغم أن إصدارها لم يكتمل. «تحرير المقعد» يلغي العملية ويعيد المقعد — ويرفضه النظام إذا وُجد كود حي مرتبط بها. «استعادة» تعيد العملية المكتملة الروابط إلى حالة مُصدَرة.</p>
                {stuckGrantOperations.map((operation) => (
                  <div key={operation.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white p-2">
                    <div className="min-w-0 text-[11px] font-bold text-slate-600">
                      <span className="font-black text-[#0f2b46]">{operation.definition?.title || 'منحة'}</span>
                      {' · '}{operation.status === 'INCOMPLETE' ? 'غير مكتملة' : 'قيد الإصدار'}
                      {' · منذ '}{new Date(operation.createdAt).toLocaleString('ar-EG')}
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <Button size="sm" variant="outline" className="h-7 text-[11px] font-black" disabled={resolvingGrantOperationId === operation.id} onClick={() => resolveStuckGrantOperation(operation.id, 'RELEASE')}>تحرير المقعد</Button>
                      {operation.status === 'INCOMPLETE' && (
                        <Button size="sm" className="h-7 text-[11px] font-black" disabled={resolvingGrantOperationId === operation.id} onClick={() => resolveStuckGrantOperation(operation.id, 'RESTORE')}>استعادة كمُصدَرة</Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <h4 className="text-sm font-black text-[#0f2b46]">تعريفات المنح المحفوظة ({grantPolicies.length})</h4>
            {grantPolicies.length === 0 ? (
              <p className="text-xs font-bold text-slate-500">لا توجد منح منظمة بعد. أضف تعريفًا من النموذج أعلاه.</p>
            ) : grantPolicies.map((policy) => {
              const isResearcherPolicy = Boolean(policy.accreditationTypes?.includes('ACADEMIC_RESEARCHER'))
              const isAccPolicy = !isResearcherPolicy && (policy.accreditationTypes?.length || 0) > 0
              const coverageLabel = isResearcherPolicy
                ? (policy.coverage === 'PEER_REVIEW' ? 'رسوم التحكيم فقط' : policy.coverage === 'RESEARCH_BOTH' ? 'اعتماد الباحث والتحكيم معًا' : 'رسوم اعتماد الباحث فقط')
                : policy.coverage === 'REGISTRATION'
                  ? (isAccPolicy ? 'تقديم اعتماد' : 'تسجيل')
                  : policy.coverage === 'TUITION'
                    ? (isAccPolicy ? 'فئة اعتماد' : 'دراسة')
                    : (isAccPolicy ? 'تقديم وفئة اعتماد' : 'تسجيل ودراسة')
              return (
              <div key={policy.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border bg-slate-50 p-3">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-black">{policy.title}</p>
                  <p className="mt-1 break-words text-xs text-slate-600">
                    {isResearcherPolicy
                      ? (policy.scope === 'INDIVIDUAL' ? 'باحث أكاديمي محدد' : 'الباحث الأكاديمي (عامة)')
                      : isAccPolicy
                        ? 'اعتماد: ' + policy.accreditationTypes.map((t) => ACCREDITATION_TYPE_LABELS[t] || t).join('، ')
                        : policy.scope === 'INDIVIDUAL' ? 'طالب محدد' : policy.scope === 'GENERAL' ? 'عامة' : 'تخصصات محددة: ' + policy.programIds.length}
                    {' · '}{coverageLabel}
                    {' · '}{policy.valueMode === 'FULL' ? '100%' : String(policy.value) + (policy.valueMode === 'PERCENT' ? '%' : ' دولار')}
                  </p>
                  {policy.scope === 'PROGRAM' && (
                    <div className="mt-2 space-y-1 text-[11px] text-slate-600">
                      {policy.programIds.map((id) => {
                        const capacity = policy.programAvailability?.find((item) => item.programId === id)
                        const title = grantPrograms.find((program) => program.id === id)?.titleAr || id
                        return (
                          <p key={id} className="break-words">
                            {title}
                            {' — '}
                            {capacity?.seats == null
                              ? 'بدون حد مقاعد'
                              : 'متبقي ' + capacity.remaining + ' من ' + capacity.seats + ' مقعد (' + capacity.occupied + ' محجوز)'}
                          </p>
                        )
                      })}
                    </div>
                  )}
                  {(policy.startsAt || policy.endsAt) && (
                    <p className="mt-1 break-words text-[11px] text-slate-500">
                      {policy.startsAt ? 'تبدأ: ' + new Date(policy.startsAt).toLocaleString('ar-PS') : 'بداية مفتوحة'}
                      {' · '}
                      {policy.endsAt ? 'تنتهي: ' + new Date(policy.endsAt).toLocaleString('ar-PS') : 'بدون تاريخ نهاية'}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2">
                  <Badge className={grantOrganizationReady && policy.active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-700'}>{!grantOrganizationReady ? 'معلّقة لحين جاهزية التنظيم' : policy.active ? 'نشطة' : 'غير مفعّلة'}</Badge>
                  <Button size="sm" type="button" variant="outline" disabled={grantSaving || !grantOrganizationReady} onClick={() => void toggleGrantPolicy(policy)}>
                    {policy.active ? 'إيقاف إصدار جديد' : 'تفعيل المنحة'}
                  </Button>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button size="sm" type="button" variant="outline" disabled={grantSaving || !grantOrganizationReady} onClick={() => startGrantEdit(policy)}>تعديل</Button>
                    <Button size="sm" type="button" variant="outline" className="text-red-700" disabled={grantSaving || !grantOrganizationReady || policy.canDelete !== true}
                      title={policy.canDelete === true ? 'حذف تعريف غير مستخدم' : policy.active ? 'أوقف المنحة أولًا' : 'سجل المنحة محمي من الحذف'}
                      onClick={() => void deleteGrantPolicy(policy)}>حذف</Button>
                  </div>
                  {policy.financialLocked && <span className="text-[10px] font-bold text-amber-800">السجل المالي محمي</span>}
                </div>
              </div>
            )})}
          </CardContent>
        </Card>
        {grantPolicyError && <p role="alert" className="rounded-xl bg-red-50 p-3 text-xs font-bold text-red-700">{grantPolicyError}</p>}
      </div>

      <div id="finance-section-reports" role="region" aria-label="التقارير والتحليلات المالية" hidden={openFinanceSection !== 'reports'} className="space-y-3">
      {/* معدلات القبول */}
      {report && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-black text-[#0f2b46]"><TrendingUp className="h-4.5 w-4.5 text-[#c9a227]" /> معدلات القبول</h3>
              <div className="space-y-2 text-xs font-bold text-slate-600">
                <div className="flex justify-between"><span>إجمالي الطلبات</span><span className="text-[#0f2b46]">{report.admissionStats.total}</span></div>
                <div className="flex justify-between"><span>معتمدة (قيد الدراسة والسداد والمناقشة)</span><span className="text-emerald-600">{report.admissionStats.approved}</span></div>
                <div className="flex justify-between"><span>بانتظار المراجعة</span><span className="text-amber-600">{report.admissionStats.pending}</span></div>
                <div className="flex justify-between"><span>مرفوضة</span><span className="text-red-500">{report.admissionStats.rejected}</span></div>
                <div className="flex justify-between"><span>شهادات صادرة</span><span className="text-[#a8841a]">{report.admissionStats.certified}</span></div>
              </div>
            </CardContent>
          </Card>
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-black text-[#0f2b46]"><Globe2 className="h-4.5 w-4.5 text-[#c9a227]" /> الإيرادات حسب الدولة</h3>
              {Object.keys(report.byCountry).length === 0 ? (
                <p className="text-xs text-slate-400">لا إيرادات بعد</p>
              ) : (
                <div className="space-y-2 text-xs font-bold text-slate-600">
                  {Object.entries(report.byCountry).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c, v]) => (
                    <div key={c} className="flex justify-between"><span>{c}</span><span className="text-[#0f2b46]">{v}$</span></div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* أداء الوكلاء */}
      {report && report.agentPerformance.length > 0 && (
        <Card className="border-[#0f2b46]/10">
          <CardContent className="p-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-black text-[#0f2b46]"><Users2 className="h-4.5 w-4.5 text-[#c9a227]" /> أداء الوكلاء (عمولات 25% + لجان 100$)</h3>
            <div className="space-y-2.5 text-xs font-bold">
              {report.agentPerformance.map((a) => (
                <div key={a.orgName} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3">
                  <div>
                    <span className="text-[#0f2b46]">{a.orgName}</span>
                    <span className="mr-2 text-[10px] text-slate-400">نطاق: {a.territory} ({a.entries} سجلات)</span>
                  </div>
                  <div className="flex gap-3">
                    <span className="text-amber-600">معلق: {a.due}$</span>
                    <span className="text-emerald-600">محوّل: {a.paid}$</span>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      </div>

      <div id="finance-section-payments" role="region" aria-label="الفواتير والإثباتات والإعفاءات" hidden={openFinanceSection !== 'payments'} className="space-y-3">
      {/* جدول الفواتير */}
      <div className="space-y-3">
        <AdminListToolbar
          search={paymentSearch}
          onSearchChange={(v) => { invalidatePaymentScope(); setPaymentSearch(v); setPaymentPage(1) }}
          searchPlaceholder="ابحث برقم الفاتورة أو الاسم أو الوصف أو البرنامج..."
          status={paymentStatusFilter}
          onStatusChange={(v) => { invalidatePaymentScope(); setPaymentStatusFilter(v); setPaymentPage(1) }}
          statusOptions={[
            { value: 'ALL', label: 'كل الفواتير' },
            { value: 'UNPAID', label: 'غير مسددة' },
            { value: 'PAID', label: 'مسددة' },
            { value: 'WAIVED', label: 'معفاة' },
            { value: 'MANUAL_PENDING', label: 'دفع مباشر بانتظار التأكيد' },
            { value: 'WAIVER_AWAITING_ENTRY', label: 'بانتظار إدخال الطالب' },
            { value: 'WAIVER_AWAITING_APPROVAL', label: 'بانتظار اعتمادك' },
            { value: 'APPLICATION_FEE', label: 'رسوم تقديم' },
            { value: 'TUITION', label: 'رسوم دراسية' },
            { value: 'TUITION_INSTALLMENT', label: 'دفعات تقسيط' },
            { value: 'TUITION_RECONCILIATION', label: 'قبض خارجي يحتاج مصالحة' },
            { value: 'SERVICE_FEE', label: 'رسوم خدمات' },
            { value: 'AI_LIVE_CREDIT', label: 'باقات دقائق صوت' },
          ]}
          pageSize={paymentPageSize}
          onPageSizeChange={(v) => { invalidatePaymentScope(); setPaymentPageSize(v); setPaymentPage(1) }}
          total={paymentTotal}
          filtered={paymentTotal}
          label="فاتورة"
        />
      <Card className="border-[#0f2b46]/10">
        <CardContent className="p-0">
          <h3 className="border-b border-slate-100 p-4 text-sm font-black text-[#0f2b46]">كل الفواتير والإيصالات</h3>
          <div className="aact-scroll max-h-96 overflow-y-auto">
            {paymentTotal === 0 && !paymentSearch && paymentStatusFilter === 'ALL' ? (
              <p className="p-8 text-center text-xs text-slate-400">لا توجد فواتير بعد</p>
            ) : payments.length === 0 ? (
              <p className="p-8 text-center text-xs text-slate-400">لا توجد فواتير مطابقة للبحث أو الفلتر الحالي.</p>
            ) : (
              <table className="w-full text-right text-xs">
                <thead className="sticky top-0 bg-[#f7edd0] text-[#0f2b46]">
                  <tr>
                    <th className="p-3 font-black">الفاتورة</th>
                    <th className="p-3 font-black">الوصف</th>
                    <th className="p-3 font-black">المبلغ</th>
                    <th className="p-3 font-black">الحالة</th>
                    <th className="p-3 font-black">PDF</th>
                    <th className="p-3 font-black">تحديث المبلغ</th>
                    <th className="p-3 font-black">تأكيد يدوي</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedPayments.map((p) => (
                    <tr key={p.id} className={`border-t border-slate-100 ${!p.tuitionReferenceOnly && p.status === 'UNPAID' && ['DIRECT_PAYMENT', 'USDT'].includes(String(p.method || p.provider || '')) ? 'bg-amber-50/60' : ''}`}>
                      <td className="p-3">
                        <div className="font-mono text-[10px] font-bold text-[#0f2b46]" dir="ltr">{p.invoiceNo}</div>
                        <div className="text-[10px] text-slate-400">{p.payerName || p.admission?.fullName || '—'}</div>
                      </td>
                      <td className="max-w-48 p-3">
                        <div className="truncate font-bold text-slate-600">{p.description}</div>
                        <div className="text-[10px] text-slate-400">{PURPOSE_L[p.purpose] || p.purpose}{p.admission ? ` — ${p.admission.reference}` : ''}</div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {!p.tuitionReferenceOnly && p.status === 'UNPAID' && ['DIRECT_PAYMENT', 'USDT'].includes(String(p.method || p.provider || '')) && (
                            <Badge className="bg-amber-100 text-[9px] font-black text-amber-700 hover:bg-amber-100">بانتظار تأكيد وصول المبلغ</Badge>
                          )}
                          {p.purpose === 'AI_LIVE_CREDIT' && (
                            <Badge className="bg-indigo-100 text-[9px] font-black text-indigo-700 hover:bg-indigo-100">خدمة إضافية — لا تخصم من الرسوم الدراسية</Badge>
                          )}
                          {p.waiverStatus && (
                            <Badge className="bg-blue-100 text-[9px] font-black text-blue-700 hover:bg-blue-100">{waiverLabel(p.waiverType)} — {p.waiverStatus}</Badge>
                          )}
                        </div>
                        {p.tuitionManualReconciliation && <div className="mt-1 rounded-lg bg-amber-50 p-2 text-[10px] font-bold text-amber-900">إثبات يدوي مقبول أو تحويل USDT متحقق سابقًا؛ يحتاج مصالحة قبل إصدار إيصال جديد.</div>}
                        {!!p.tuitionReconciliation?.length && (
                          <div className="mt-1 space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-[10px] font-bold text-amber-900">
                            <div>قبض مؤكد لدى المزود — يحتاج مصالحة إدارية؛ لم يضف إلى السداد.</div>
                            {p.tuitionReconciliation.map(evidence => (
                              <div key={evidence.sessionId}>{evidence.amountCents / 100} {evidence.currency} · {evidence.provider} <span dir="ltr">{evidence.sessionId}</span></div>
                            ))}
                          </div>
                        )}
                        {p.waiverCodes?.length ? (
                          <div className="mt-1 rounded-lg border border-blue-100 bg-blue-50 p-2 text-[10px] font-bold text-blue-900">
                            آخر كود: {p.waiverCodes[0].codePreview} — {waiverLabel(p.waiverCodes[0].waiverType)} — {p.waiverCodes[0].status}
                            {p.waivedAmount ? <span> — المعفى: {p.waivedAmount}$</span> : null}
                          </div>
                        ) : null}
                        {(p.method === 'USDT' || p.provider === 'USDT') && (
                          <div className="mt-1 space-y-0.5 rounded-lg bg-slate-50 p-2 text-[10px] font-bold text-slate-500">
                            <div>USDT: {p.cryptoNetwork || '—'} · {p.cryptoVerificationStatus || 'WAITING_TX'}</div>
                            {p.cryptoTxHash && <div className="font-mono" dir="ltr">Tx: {p.cryptoTxHash.slice(0, 12)}…{p.cryptoTxHash.slice(-8)}</div>}
                            {p.cryptoVerificationNote && <div className="line-clamp-2 text-slate-400">{p.cryptoVerificationNote}</div>}
                          </div>
                        )}
                        {p.proofs?.length ? (
                          <div className="mt-1 space-y-1 rounded-lg border border-emerald-100 bg-emerald-50 p-2 text-[10px] font-bold text-emerald-800">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span>إثباتات الدفع: {p.proofs.length}</span>
                              <Badge className="bg-white text-emerald-700 hover:bg-white">{p.proofs[0].status === 'PENDING' ? 'قيد المراجعة' : p.proofs[0].status}</Badge>
                            </div>
                            {p.proofs.slice(0, 1).map((proof) => (
                              <div key={proof.id} className="space-y-1">
                                <a href={proof.fileUrl || proof.downloadUrl || `/api/admin/payments/proofs/${encodeURIComponent(proof.id)}/download`} target="_blank" rel="noreferrer" className="inline-flex font-black text-emerald-700 underline">
                                  فتح الإيصال: {proof.fileName}
                                </a>
                                {proof.uploadedBy?.name ? <div className="text-emerald-700">رفعه: {proof.uploadedBy.name}</div> : null}
                                <div className="text-emerald-700">المبلغ المحوّل: {proof.declaredAmount ?? (proof.declaredAmountCents ? proof.declaredAmountCents / 100 : 0)}$ — المطلوب: {p.amount}$</div>
                                {proof.adminNote ? <div className="text-slate-500">ملاحظة الإدارة: {proof.adminNote}</div> : null}
                                {proof.status === 'PENDING' && (
                                  <div className="flex flex-wrap gap-1 pt-1">
                                    <Button type="button" size="sm" disabled={p.tuitionOriginConflict || p.tuitionReferenceOnly || !!p.tuitionReconciliation?.length || proofReviewBusy === proof.id} onClick={() => reviewPaymentProof(p, proof, 'ACCEPT')} className="h-7 bg-emerald-600 px-2 text-[10px] font-black text-white hover:bg-emerald-700">قبول الإثبات</Button>
                                    <Button type="button" size="sm" variant="outline" disabled={proofReviewBusy === proof.id} onClick={() => reviewPaymentProof(p, proof, 'REJECT')} className="h-7 border-red-200 px-2 text-[10px] font-black text-red-600 hover:bg-red-50">رفض بسبب</Button>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </td>
                      <td className="p-3 font-black text-[#0f2b46]">
                        <div>{p.amount}$</div>
                        {p.tuitionReferenceOnly && p.tuitionBalance && (
                          <div className="text-[10px] font-bold text-slate-600">المسوى: {p.tuitionBalance.paid}$ · المتبقي: {p.tuitionBalance.remaining}$</div>
                        )}
                        {p.waivedAmount ? <div className="text-[10px] font-bold text-blue-600">معفى: {p.waivedAmount}$ من أصل {p.originalAmount || p.amount + p.waivedAmount}$</div> : null}
                      </td>
                      <td className="p-3">
                        {p.tuitionOriginConflict ? (
                          <Badge className="bg-red-100 text-red-800 hover:bg-red-100">مرجع مالي متعارض — لا تحصيل</Badge>
                        ) : p.tuitionReconciliation?.length ? (
                          <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">قبض خارجي يحتاج مصالحة</Badge>
                        ) : p.tuitionReferenceOnly ? (
                          <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">أصل مرجعي — غير قابل للتحصيل</Badge>
                        ) : p.status === 'PAID' ? (
                          <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">مسددة {p.receiptNo ? `(${p.receiptNo})` : ''}</Badge>
                        ) : p.status === 'WAIVED' ? (
                          <Badge className="bg-blue-100 text-blue-700 hover:bg-blue-100">معفاة — ليست دفعاً</Badge>
                        ) : ['DIRECT_PAYMENT', 'BANK_TRANSFER', 'USDT', 'CASH'].includes(String(p.method || p.provider || '')) ? (
                          <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100">دفع يدوي بانتظار التأكيد</Badge>
                        ) : (
                          <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100">معلقة</Badge>
                        )}
                      </td>
                      <td className="p-3">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={pdfBusy === p.id}
                          onClick={() => openInvoicePdf(p.id)}
                          className="border-[#c9a227]/40 font-bold text-[#a8841a]"
                        >
                          {pdfBusy === p.id ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : <FileDown className="ml-1 h-3 w-3" />}
                          PDF
                        </Button>
                      </td>
                      <td className="p-3">
                        {!p.tuitionOriginConflict && !p.tuitionReferenceOnly && !p.tuitionReconciliation?.length && <RefreshPaymentAmountButton payment={p} onDone={load} />}
                      </td>
                      <td className="p-3">
                        {p.status === 'UNPAID' ? (
                          <div className="flex flex-col gap-1">
                            {!p.tuitionOriginConflict && !p.tuitionReferenceOnly && !p.tuitionReconciliation?.length && <Button size="sm" variant="outline" disabled={paymentResultsPending || !!paymentConfirmationBlock(p)} onClick={() => confirm(p)}
                              className="border-emerald-200 font-bold text-emerald-600">
                              <Banknote className="ml-1 h-3 w-3" /> {p.purpose === 'AI_LIVE_CREDIT' ? 'تأكيد وصول مبلغ باقة الصوت' : 'تأكيد وصول المبلغ'}
                            </Button>}
                            {(() => {
                              const activeWaiver = activeWaiverForPayment(p)
                              const generatedCode = generatedWaiverCodes[p.id]
                              const busy = waiverBusy === p.id
                              if (activeWaiver?.status === 'VERIFIED') {
                                return (
                                  <Button size="sm" variant="outline" onClick={() => approveWaiver(p)} className="border-blue-200 font-bold text-blue-700">
                                    <ShieldCheck className="ml-1 h-3 w-3" /> اعتماد الإعفاء
                                  </Button>
                                )
                              }
                              if (activeWaiver?.status === 'ISSUED') {
                                return (
                                  <div className="flex flex-col gap-1 rounded-lg border border-blue-100 bg-blue-50 p-2 text-[10px] font-black text-blue-800">
                                    <span>كود إعفاء نشط: {generatedCode || activeWaiver.codePreview}</span>
                                    {generatedCode ? (
                                      <Button type="button" size="sm" variant="outline" onClick={() => copyWaiverCode(p.id, generatedCode)} className="h-7 border-blue-200 bg-white text-[10px] font-black text-blue-700">
                                        {copiedWaiverPaymentId === p.id ? <Check className="ml-1 h-3 w-3" /> : <Copy className="ml-1 h-3 w-3" />}
                                        {copiedWaiverPaymentId === p.id ? 'تم النسخ' : 'نسخ الكود'}
                                      </Button>
                                    ) : (
                                      <span className="text-[9px] text-blue-600">بعد التحديث يظهر رمز مختصر فقط، ولا يرجع الكود الخام.</span>
                                    )}
                                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => resendWaiver(p)} className="h-7 border-blue-200 bg-white text-[10px] font-black text-blue-700">
                                      {busy ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                                      إعادة إرسال تحقق
                                    </Button>
                                  </div>
                                )
                              }
                              if (grantOrganizationReady && p.agent && ['ACCREDITATION_FEE', 'ACCREDITATION'].includes(p.purpose)) {
                                return (
                                  <div className="flex min-w-0 max-w-[260px] flex-col gap-2">
                                    <label htmlFor={`grant-for-${p.id}`} className="text-[10px] font-black text-[#0f2b46]">منحة منظمة لطلب الاعتماد</label>
                                    <select id={`grant-for-${p.id}`} className="h-9 w-full min-w-0 rounded-lg border bg-white px-2 text-[11px]"
                                      value={grantSelection[p.id] || ''} onChange={(e) => setGrantSelection((prev) => ({ ...prev, [p.id]: e.target.value }))}>
                                      <option value="">اختر منحة</option>
                                      {grantPolicies.filter((policy) => policy.active && (policy.accreditationTypes?.length || 0) > 0 && !policy.accreditationTypes.includes('ACADEMIC_RESEARCHER')).map((policy) => (
                                        <option key={policy.id} value={policy.id}>{policy.title} — {policy.scope === 'INDIVIDUAL' ? 'فردية' : policy.scope === 'PROGRAM' ? 'نوع اعتماد' : 'عامة'}</option>
                                      ))}
                                    </select>
                                    <Button size="sm" type="button" variant="outline" disabled={busy || !grantSelection[p.id]}
                                      onClick={() => void previewOrganizedGrant(p)} className="border-emerald-200 text-[11px] font-black text-emerald-700">
                                      فحص الأهلية ومعاينة المنحة
                                    </Button>
                                  </div>
                                )
                              }
                              const isResearcherInvoice = p.purpose === 'RESEARCH_PEER_REVIEW'
                                || p.purpose === 'RESEARCHER_RENEWAL'
                                || (p.purpose === 'SERVICE_FEE' && Boolean(p.admission?.program?.includes('الباحث الأكاديمي')))
                              if (grantOrganizationReady && isResearcherInvoice) {
                                return (
                                  <div className="flex min-w-0 max-w-[260px] flex-col gap-2">
                                    <label htmlFor={`grant-for-${p.id}`} className="text-[10px] font-black text-[#0f2b46]">
                                      {p.purpose === 'RESEARCH_PEER_REVIEW'
                                        ? 'منحة تحكيم بحث علمي'
                                        : p.purpose === 'RESEARCHER_RENEWAL'
                                          ? 'منحة تجديد اعتماد باحث أكاديمي'
                                          : 'منحة اعتماد باحث أكاديمي'}
                                    </label>
                                    <select id={`grant-for-${p.id}`} className="h-9 w-full min-w-0 rounded-lg border bg-white px-2 text-[11px]"
                                      value={grantSelection[p.id] || ''} onChange={(e) => setGrantSelection((prev) => ({ ...prev, [p.id]: e.target.value }))}>
                                      <option value="">اختر منحة</option>
                                      {grantPolicies.filter((policy) => policy.active && policy.accreditationTypes?.includes('ACADEMIC_RESEARCHER')).map((policy) => (
                                        <option key={policy.id} value={policy.id}>{policy.title} — {policy.scope === 'INDIVIDUAL' ? 'فردية' : 'عامة'}</option>
                                      ))}
                                    </select>
                                    <Button size="sm" type="button" variant="outline" disabled={busy || !grantSelection[p.id]}
                                      onClick={() => void previewOrganizedGrant(p)} className="border-emerald-200 text-[11px] font-black text-emerald-700">
                                      فحص الأهلية ومعاينة المنحة
                                    </Button>
                                  </div>
                                )
                              }
                              if (grantOrganizationReady && !p.admission) {
                                return <span className="text-xs font-bold text-amber-700">لا يمكن إصدار منحة قبل ربط الفاتورة بطلب قبول موثّق</span>
                              }
                              if (grantOrganizationReady && p.admission && ['APPLICATION_FEE', 'TUITION', 'TUITION_INSTALLMENT'].includes(p.purpose)) {
                                return (
                                  <div className="flex min-w-0 max-w-[260px] flex-col gap-2">
                                    <label htmlFor={`grant-for-${p.id}`} className="text-[10px] font-black text-[#0f2b46]">منحة منظمة لهذا الطالب</label>
                                    <select id={`grant-for-${p.id}`} className="h-9 w-full min-w-0 rounded-lg border bg-white px-2 text-[11px]"
                                      value={grantSelection[p.id] || ''} onChange={(e) => setGrantSelection((prev) => ({ ...prev, [p.id]: e.target.value }))}>
                                      <option value="">اختر منحة</option>
                                      {grantPolicies.filter((policy) => policy.active && !(policy.accreditationTypes?.length || 0)).map((policy) => (
                                        <option key={policy.id} value={policy.id}>{policy.title} — {policy.scope === 'INDIVIDUAL' ? 'فردية' : policy.scope === 'PROGRAM' ? 'تخصصية' : 'عامة'}</option>
                                      ))}
                                    </select>
                                    <Button size="sm" type="button" variant="outline" disabled={busy || !grantSelection[p.id]}
                                      onClick={() => void previewOrganizedGrant(p)} className="border-emerald-200 text-[11px] font-black text-emerald-700">
                                      فحص الأهلية ومعاينة المنحة
                                    </Button>
                                  </div>
                                )
                              }
                              if (!grantOrganizationReady) {
                                // Transitional bridge (owner decision 2026-11-09):
                                // while the organized-grants system is not yet
                                // enabled, legacy waiver issuance stays available
                                // here and runs on the unchanged waiver engine.
                                // The moment the organization is enabled, this
                                // block disappears and issuance is organized-only;
                                // the server independently refuses legacy
                                // creation while enabled (GRANT_POLICY_REQUIRED).
                                const allowLegacyResearcher = p.purpose === 'RESEARCH_PEER_REVIEW'
                                  || p.purpose === 'RESEARCHER_RENEWAL'
                                  || (p.purpose === 'SERVICE_FEE' && Boolean(p.admission?.program?.includes('الباحث الأكاديمي')))
                                const allowLegacyStudy = ['APPLICATION_FEE', 'TUITION', 'TUITION_INSTALLMENT'].includes(p.purpose)
                                return (
                                  <div className="flex flex-wrap gap-1">
                                    {p.purpose === 'APPLICATION_FEE' && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => generateWaiver(p, 'APPLICATION_FEE')} className="h-7 border-blue-200 text-[10px] font-black text-blue-700">{busy ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}كود إعفاء التسجيل</Button>}
                                    {(allowLegacyStudy || allowLegacyResearcher) && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => generateWaiver(p, 'PARTIAL_TUITION')} className="h-7 border-amber-200 text-[10px] font-black text-amber-700">{busy ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}إعفاء جزئي</Button>}
                                    {(allowLegacyStudy || allowLegacyResearcher) && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => generateWaiver(p, 'FULL_SCHOLARSHIP')} className="h-7 border-emerald-200 text-[10px] font-black text-emerald-700">{busy ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}منحة كاملة</Button>}
                                  </div>
                                )
                              }
                              return (
                                <span className="block max-w-[260px] text-xs font-bold leading-5 text-slate-600">
                                  إصدار المنح الجديدة متاح حصريًا من تنظيم المنح. تبقى إعادة الإرسال والاعتماد والإلغاء متاحة للأكواد الحالية.
                                </span>
                              )
                            })()}
                          </div>
                        ) : p.status === 'WAIVED' && p.purpose === 'APPLICATION_FEE' && p.waiverCodes?.length && p.waiverStatus !== 'PROGRAM_APPLIED' ? (
                          <Button size="sm" variant="outline" onClick={() => approveWaiver(p)} className="border-blue-200 font-bold text-blue-700">
                            <ShieldCheck className="ml-1 h-3 w-3" /> تطبيق الإعفاء على البرنامج
                          </Button>
                        ) : p.status === 'WAIVED' ? 'معفاة' : '—'}
                        {p.purpose === 'ACCREDITATION' && p.agent?.status === 'APPROVED' &&
                          ['PAID', 'WAIVED'].includes(p.status) && p.waiverCodes?.some(code => code.status === 'APPROVED') && (
                            <Button type="button" size="sm" variant="outline" disabled={waiverBusy === p.id}
                              className="mt-2 h-auto min-h-9 whitespace-normal border-blue-200 text-xs font-bold text-blue-700"
                              onClick={() => void approveWaiver(p, true)}>
                              استكمال إصدار شهادة الاعتماد
                            </Button>
                        )}
                        {['PAID', 'WAIVED'].includes(p.status) && (
                          p.purpose === 'RESEARCH_PEER_REVIEW'
                          || p.purpose === 'RESEARCHER_RENEWAL'
                          || (p.purpose === 'SERVICE_FEE' && Boolean(p.admission?.program?.includes('الباحث الأكاديمي')))
                        ) && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={waiverBusy === p.id}
                            className="mt-2 h-auto min-h-8 whitespace-normal border-indigo-200 px-2 py-1 text-[11px] font-black text-indigo-700"
                            onClick={async () => {
                              setWaiverBusy(p.id)
                              try {
                                const res = await fetch('/api/admin/academic-research', {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ action: 'RETRY_SETTLEMENT_ACTIVATION', paymentId: p.id }),
                                })
                                const json = await res.json().catch(() => ({}))
                                if (!res.ok) throw new Error(json?.error || 'تعذر إعادة التفعيل')
                                toast({ title: 'تمت إعادة التفعيل', description: json?.message || 'تم التحقق وإعادة تفعيل أثر الفاتورة بنجاح' })
                                await load()
                              } catch (err: any) {
                                toast({ title: 'تعذر إعادة التفعيل', description: err?.message || 'حدث خطأ غير متوقع', variant: 'destructive' })
                              } finally {
                                setWaiverBusy(null)
                              }
                            }}
                          >
                            {waiverBusy === p.id ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                            إعادة تفعيل / تسوية الأثر
                          </Button>
                        )}
                        {p.status !== 'PAID' && (() => {
                          const cancellable = p.waiverCodes?.find((code) => ['ISSUED', 'VERIFIED', 'APPROVED'].includes(code.status))
                          if (!cancellable) return null
                          return (
                            <Button type="button" size="sm" variant="outline"
                              className="mt-2 h-auto min-h-8 border-red-200 px-2 py-1 text-[11px] font-black text-red-700"
                              disabled={waiverBusy === p.id}
                              onClick={() => void cancelStudentWaiver(p, cancellable)}>
                              {waiverBusy === p.id ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                              إلغاء المنحة عن الطالب
                            </Button>
                          )
                        })()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </CardContent>
      </Card>
      <AdminPager page={currentPaymentPage} pageSize={paymentPageSize} total={paymentTotal} onPageChange={(page) => { invalidatePaymentScope(); setPaymentPage(page) }} label="فاتورة" />
      </div>
      </div>
    </div>
  )
}

// ============ إدارة الشهادات ============

interface CertificateCandidate {
  id: string
  reference: string
  fullName: string
  email: string
  country: string
  program: string
  status: string
  ready: boolean
  missing: string[]
  userId?: string | null
  programId?: string | null
  eligibility: { ok: boolean; score: number | null; gradeLabel: string | null; error: string; components?: any[] }
  payments: { tuitionTotal: number; tuitionPaid: number; tuitionOk: boolean; nonTuitionUnpaid: number; missing: string[] }
}

interface GraduationRequestItem {
  id: string
  enrollmentId: string
  userId: string
  programId: string
  admissionId: string | null
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ISSUED'
  ready: boolean
  score: number | null
  snapshot: { ready?: boolean; score?: number | null; gradeLabel?: string | null; missing?: string[]; financeError?: string | null; academicError?: string | null; checkedAt?: string } | null
  decidedById: string | null
  decidedAt: string | null
  decisionNote: string | null
  issuedAt: string | null
  studentName: string | null
  studentEmail: string | null
  programTitle: string | null
  raiseGate?: 'DECIDED' | 'RAISED' | 'PERIOD_ENDED' | 'INTENT_PENDING' | 'AWAITING_STUDENT' | null
  createdAt: string
  updatedAt: string
}

interface SemesterReviewItem {
  enrollmentId: string
  userId: string
  programId: string
  semester: number
  raiseSource: string | null
  raisedAt: string | null
  scoreAtRaise: number | null
  studentName: string | null
  studentEmail: string | null
  programTitle: string | null
}

// موانع اعتماد نتيجة الفصل كما يرجعها الحارس الخادمي — تسميات عربية للشاشة.
const SEMESTER_BLOCKER_LABELS: Record<string, string> = {
  UNIT_GRADING_PENDING: 'محاولات وحدات مقدّمة بانتظار التصحيح',
  UNIT_GRADED_SCORE_MISSING: 'محاولات وحدات مصحّحة بلا درجة رقمية',
  UNIT_ANSWER_POINTS_MISSING: 'محاولات وحدات فيها إجابات بلا نقاط',
  UNIT_REVIEW_PENDING: 'محاولات وحدات بانتظار تأكيد المراجعة',
  UNIT_APPEAL_PENDING: 'التماسات درجات وحدات معلّقة',
  UNIT_GRADES_UNAPPROVED: 'درجات وحدات نهائية بلا اعتماد رسمي',
  PROGRAM_EXAM_GRADING_PENDING: 'محاولات امتحان فصل بانتظار التصحيح',
  PROGRAM_EXAM_GRADED_SCORE_MISSING: 'محاولات امتحان فصل مصحّحة بلا درجة رقمية',
  PROGRAM_EXAM_ANSWER_POINTS_MISSING: 'محاولات امتحان فصل فيها إجابات بلا نقاط',
  PROGRAM_EXAM_REVIEW_PENDING: 'محاولات امتحان فصل بانتظار تأكيد المراجعة',
  PROGRAM_EXAM_APPEAL_PENDING: 'التماسات امتحان فصل معلّقة',
  PROGRAM_EXAM_GRADES_UNAPPROVED: 'درجات امتحان فصل نهائية بلا اعتماد رسمي',
  ASSIGNMENT_GRADING_PENDING: 'واجبات مقدّمة بانتظار التصحيح',
  REOPEN_APPEALS_PENDING: 'التماسات إعادة فتح معلّقة لهذا الفصل',
  RENEWAL_REQUESTS_PENDING: 'التماسات تجديد معلّقة تؤثر على هذا الفصل',
  INVALID_SEMESTER: 'فصل غير صالح لهذا البرنامج',
}

interface SemesterCheckState {
  loading?: boolean
  error?: string
  blockers?: { code: string; count: number }[]
  approvalActive?: boolean
  canApprove?: boolean
  flexibleRecommendationRequired?: boolean
  recommendation?: { id: string; recommendedAt: string; note: string | null } | null
  hasApproval?: boolean
  gradeApprovals?: { id: string; targetType: string; score: number }[]
  averages?: {
    semesters: { semester: number; average: number | null; passed: boolean | null; complete: boolean }[]
    composedFinal: number | null
  } | null
  snapshot?: { basis: string; weightSource: string } | null
  standing?: {
    enrollment: { status: string; deadlineAt: string | null; daysLeft: number | null; periodEnded: boolean }
    units: { total: number; scorable: number; graded: number; missingTitles: string[]; rows: { unitId: string; title: string; state: string; windowEnded: boolean | null }[] }
    assignments: { total: number; submitted: number; missingTitles: string[] }
    programExams: { ready: number; satCount: number; rows: { examId: string; title: string; status: string; sat: boolean; bestScore: number | null; passed: boolean }[] }
    semesterPeriod: { endAt: string | null; ended: boolean | null }
  } | null
  decisionSummary?: {
    decision: {
      intent: string | null
      status: string
      raiseSource: string | null
      raisedAt: string | null
      scoreAtRaise: number | null
    } | null
    periodEndAt: string | null
    periodEnded: boolean
    closure: { allowed: boolean; source: 'STUDENT' | 'DEADLINE' | null; reason: string }
  } | null
}

interface CertificateTemplateItem {
  id: string
  name: string
  certificateType: string
  active: boolean
  fileName: string
  mimeType: string
  fileSize: number
  layoutJson?: any
  imageUrl: string
  createdAt: string
}

const TEMPLATE_FIELD_LABELS: Record<string, string> = {
  holderName: 'اسم الطالب',
  program: 'البرنامج',
  grade: 'التقدير',
  issuedAt: 'تاريخ الإصدار',
  serial: 'الرقم التسلسلي',
  qr: 'رمز QR',
}
const TEMPLATE_TEXT_FIELDS = ['holderName', 'program', 'grade', 'issuedAt', 'serial']
const TEMPLATE_LATIN_FONTS = ['Arial', 'Helvetica', 'TimesRoman', 'Courier']
const TEMPLATE_ARABIC_FONTS = ['Noto Naskh Arabic', 'DejaVu Sans', 'Arial']

const TEMPLATE_TEXT_DEFAULT = { width: 70, fontSize: 2.2, align: 'center', color: '#0f2b46', fontFamily: 'Arial', lang: 'en', visible: true }
const TEMPLATE_DEFAULT_LAYOUT: any = {
  holderName: { ...TEMPLATE_TEXT_DEFAULT, x: 50, y: 36, width: 72, fontSize: 4.2 },
  program: { ...TEMPLATE_TEXT_DEFAULT, x: 50, y: 51, width: 76, fontSize: 2.5, color: '#a8841a' },
  grade: { ...TEMPLATE_TEXT_DEFAULT, x: 50, y: 62, width: 44, fontSize: 1.7 },
  issuedAt: { ...TEMPLATE_TEXT_DEFAULT, x: 18, y: 90, width: 26, fontSize: 1.15, align: 'left' },
  serial: { ...TEMPLATE_TEXT_DEFAULT, x: 84, y: 90, width: 24, fontSize: 1.2, align: 'right' },
  qr: { x: 50, y: 86, size: 12, visible: true },
}

function templateLayout(raw: any) {
  return { ...TEMPLATE_DEFAULT_LAYOUT, ...(raw && typeof raw === 'object' ? raw : {}) }
}

export function AdminCertificatesTab() {
  const { toast } = useToast()
  const { promptAction, dialog: actionDialog } = useAdminActionDialog()
  const [certs, setCerts] = useState<CertificateData[]>([])
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<CertificateData | null>(null)
  const [open, setOpen] = useState(false)
  const [issueOpen, setIssueOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [section, setSection] = useState<'READY' | 'BLOCKED' | 'ISSUED'>('READY')
  const [certificatePhase, setCertificatePhase] = useState<'IN_PROGRESS' | 'COMPLETED'>('IN_PROGRESS')
  const [expandedGraduationRequestId, setExpandedGraduationRequestId] = useState<string | null>(null)
  const [expandedCandidateId, setExpandedCandidateId] = useState<string | null>(null)
  const [expandedCertificateId, setExpandedCertificateId] = useState<string | null>(null)
  const [readyCandidates, setReadyCandidates] = useState<CertificateCandidate[]>([])
  const [blockedCandidates, setBlockedCandidates] = useState<CertificateCandidate[]>([])
  const [candidatesLoading, setCandidatesLoading] = useState(true)
  const [candidateRefresh, setCandidateRefresh] = useState(0)
  const [financialOverrideReasons, setFinancialOverrideReasons] = useState<Record<string, string>>({})
  const [templates, setTemplates] = useState<CertificateTemplateItem[]>([])
  const [templateBusy, setTemplateBusy] = useState(false)
  const [templateFile, setTemplateFile] = useState<File | null>(null)
  const [templateForm, setTemplateForm] = useState({ name: '', certificateType: 'PROGRAM_COMPLETION' })
  const [templatePendingDelete, setTemplatePendingDelete] = useState<CertificateTemplateItem | null>(null)
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null)
  const [selectedTemplateField, setSelectedTemplateField] = useState('serial')
  const templateCanvasRef = useRef<HTMLDivElement | null>(null)
  const templateDragFieldRef = useRef<string | null>(null)
  const templateResizeRef = useRef<{ field: string; startX: number; startY: number; startSize: number; startWidth: number; startFontSize: number } | null>(null)
  const [form, setForm] = useState({ holderName: '', program: '', grade: '', country: '' })
  const [certSearch, setCertSearch] = useState('')
  const [certPage, setCertPage] = useState(1)
  const [certPageSize, setCertPageSize] = useState(25)
  const [certTotal, setCertTotal] = useState(0)
  const [certRefresh, setCertRefresh] = useState(0)
  // ---- رفع/ختم ملف شهادة الخريج العادي (مطابق لشاشة الخريجين السابقين
  // وقسم شهادة المعادلة): الملف الأصلي لا يُعاد رسمه؛ يُضاف QR والرقم
  // التسلسلي فقط فوق الملف كما رُفع. الحالة لكل شهادة برقمها التسلسلي.
  const [certUploadFileBySerial, setCertUploadFileBySerial] = useState<Record<string, File | null>>({})
  // Pin both selected bytes and layout-only drafts to the row the admin saw,
  // even when background pagination/refresh replaces the certificate object.
  const [certDraftSnapshotBySerial, setCertDraftSnapshotBySerial] = useState<Record<string, string | undefined>>({})
  const [certUploadDirectBySerial, setCertUploadDirectBySerial] = useState<Record<string, { file: File; key: string } | undefined>>({})
  const [certUploadStampLayoutBySerial, setCertUploadStampLayoutBySerial] = useState<Record<string, CertificateStampLayout>>({})
  const [certUploadSelectedStampFieldBySerial, setCertUploadSelectedStampFieldBySerial] = useState<Record<string, CertificateStampField>>({})
  const [certUploadBackdropUrlBySerial, setCertUploadBackdropUrlBySerial] = useState<Record<string, string | null>>({})
  const [certUploadPreviewUrlBySerial, setCertUploadPreviewUrlBySerial] = useState<Record<string, string | null>>({})
  const [certUploadBusy, setCertUploadBusy] = useState<string | null>(null)
  const [consultantCardDrafts, setConsultantCardDrafts] = useState<Record<string, { file: File; expectedCardFileKey: string | null } | undefined>>({})
  const [consultantCardBusy, setConsultantCardBusy] = useState<string | null>(null)

  const load = () => setCertRefresh((v) => v + 1)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ page: String(certPage), pageSize: String(certPageSize) })
      if (certSearch.trim()) params.set('search', certSearch.trim())
      api<{ certificates: CertificateData[]; total: number }>(`/api/admin/certificates?${params.toString()}`)
        .then((d) => {
          if (cancelled) return
          setCerts(Array.isArray(d.certificates) ? d.certificates : [])
          setCertTotal(Number(d.total || 0))
        })
        .catch(() => { if (!cancelled) setCerts([]) })
        .finally(() => { if (!cancelled) setLoading(false) })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [certSearch, certPage, certPageSize, certRefresh])

  useEffect(() => {
    let cancelled = false
    setCandidatesLoading(true)
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ limit: '120' })
      if (certSearch.trim()) params.set('search', certSearch.trim())
      api<{ ready: CertificateCandidate[]; blocked: CertificateCandidate[] }>(`/api/admin/certificates/candidates?${params.toString()}`)
        .then((d) => {
          if (cancelled) return
          setReadyCandidates(Array.isArray(d.ready) ? d.ready : [])
          setBlockedCandidates(Array.isArray(d.blocked) ? d.blocked : [])
        })
        .catch(() => {
          if (cancelled) return
          setReadyCandidates([])
          setBlockedCandidates([])
        })
        .finally(() => { if (!cancelled) setCandidatesLoading(false) })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [certSearch, candidateRefresh, certRefresh])

  const [gradRequests, setGradRequests] = useState<GraduationRequestItem[]>([])
  const [semesterReviews, setSemesterReviews] = useState<SemesterReviewItem[]>([])
  const [semesterReviewNextCursor, setSemesterReviewNextCursor] = useState<string | null>(null)
  const [semesterReviewsUnavailable, setSemesterReviewsUnavailable] = useState(false)
  const [loadingMoreSemesterReviews, setLoadingMoreSemesterReviews] = useState(false)
  const [highlightedSemesterReview, setHighlightedSemesterReview] = useState<string | null>(null)
  const [targetSemesterReview, setTargetSemesterReview] = useState<SemesterReviewItem | null>(null)
  const reviewPageGeneration = useRef(0)
  const semesterReviewLoadingLock = useRef(false)
  const reviewKey = (r: SemesterReviewItem) => `${r.enrollmentId}:${r.semester}`
  const visibleSemesterReviews = targetSemesterReview && reviewKey(targetSemesterReview) === highlightedSemesterReview
    && !semesterReviews.some(r => reviewKey(r) === highlightedSemesterReview)
    ? [targetSemesterReview, ...semesterReviews] : semesterReviews
  const [gradLoading, setGradLoading] = useState(true)
  const [gradRefresh, setGradRefresh] = useState(0)
  const [semesterChecks, setSemesterChecks] = useState<Record<string, SemesterCheckState>>({})

  useEffect(() => {
    let cancelled = false
    reviewPageGeneration.current += 1
    semesterReviewLoadingLock.current = false
    setLoadingMoreSemesterReviews(false)
    setGradLoading(true)
    api<{ requests: GraduationRequestItem[]; semesterReviews?: SemesterReviewItem[]; semesterReviewNextCursor?: string | null; semesterReviewsUnavailable?: boolean }>('/api/admin/graduation-requests')
      .then((d) => {
        if (cancelled) return
        setGradRequests(Array.isArray(d.requests) ? d.requests : [])
        setSemesterReviews(Array.isArray(d.semesterReviews) ? d.semesterReviews : [])
        setSemesterReviewNextCursor(d.semesterReviewNextCursor ?? null)
        setSemesterReviewsUnavailable(d.semesterReviewsUnavailable === true)
      })
      .catch(() => {
        if (cancelled) return
        setGradRequests([])
        setSemesterReviews([])
        setSemesterReviewNextCursor(null)
        setSemesterReviewsUnavailable(true)
      })
      .finally(() => { if (!cancelled) setGradLoading(false) })
    return () => { cancelled = true; reviewPageGeneration.current += 1 }
  }, [gradRefresh, certRefresh])

  const loadMoreSemesterReviews = async () => {
    if (!semesterReviewNextCursor || semesterReviewLoadingLock.current || gradLoading) return
    const generation = reviewPageGeneration.current
    semesterReviewLoadingLock.current = true
    setLoadingMoreSemesterReviews(true)
    try {
      const d = await api<{ semesterReviews: SemesterReviewItem[]; semesterReviewNextCursor: string | null }>(
        `/api/admin/graduation-requests?semesterReviewCursor=${encodeURIComponent(semesterReviewNextCursor)}`,
      )
      if (generation !== reviewPageGeneration.current) return
      setSemesterReviews(previous => {
        const byKey = new Map(previous.map(r => [reviewKey(r), r]))
        for (const r of d.semesterReviews) byKey.set(reviewKey(r), r)
        return Array.from(byKey.values())
      })
      setSemesterReviewNextCursor(d.semesterReviewNextCursor)
    } catch {
      if (generation === reviewPageGeneration.current)
        toast({ title: 'تعذّر تحميل المزيد من نتائج الفصول', description: 'أعد المحاولة من نفس الصفحة.', variant: 'destructive' })
    } finally {
      if (generation === reviewPageGeneration.current) {
        semesterReviewLoadingLock.current = false
        setLoadingMoreSemesterReviews(false)
      }
    }
  }

  const decideGraduation = async (request: GraduationRequestItem, action: 'APPROVE' | 'REJECT') => {
    let note: string | undefined
    if (action === 'REJECT') {
      const reason = await promptAction({ title: 'رفض طلب التخرج', description: 'يصل سبب الرفض إلى الطالب ويُحفظ مع قرار الإدارة.', fieldLabel: 'سبب الرفض', defaultValue: '', multiline: true, confirmLabel: 'اعتماد السبب', tone: 'warning' })
      if (reason === null) return
      note = reason.trim() || undefined
    }
    setBusy(true)
    try {
      await api('/api/admin/graduation-requests', { method: 'POST', body: JSON.stringify({ action, requestId: request.id, note }) })
      toast({ title: action === 'APPROVE' ? 'تم اعتماد الطلب' : 'تم رفض الطلب', description: action === 'APPROVE' ? 'الاعتماد محفوظ — الإصدار يتم من زر إصدار الشهادة بعد إعادة فحص الشروط.' : 'سُجّل الرفض وأُشعر الطالب.' })
      setGradRefresh((v) => v + 1)
    } catch (e: any) {
      toast({ title: 'تعذر تنفيذ القرار', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const refreshGraduation = async (request: GraduationRequestItem) => {
    setBusy(true)
    try {
      await api('/api/admin/graduation-requests', { method: 'POST', body: JSON.stringify({ action: 'REFRESH', requestId: request.id }) })
      toast({ title: 'تم تحديث الفحص', description: 'أُعيد تقييم الأهلية والدرجة الآن — راجع حالة المعاملة قبل القرار.' })
      setGradRefresh((v) => v + 1)
    } catch (e: any) {
      toast({ title: 'تعذر تحديث الفحص', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  // شاشة مصادقة نتيجة الفصل: الشروط تأتي من الحارس الخادمي نفسه، والزر
  // معطّل حتى اكتمال القائمة وتفعيل الاعتماد (المرحلتان 3 و4) — التعطيل
  // هنا عرضٌ لقرار الخادم، لا بديل عنه.
  const loadSemesterCheck = async (request: Pick<GraduationRequestItem, 'enrollmentId' | 'userId' | 'programId'>, semester: number) => {
    const key = `${request.enrollmentId}:${semester}`
    setSemesterChecks((prev) => ({ ...prev, [key]: { ...prev[key], loading: true, error: undefined } }))
    try {
      const data = await api<{ blockers?: { code: string; count: number }[]; approvalActive?: boolean; canApprove?: boolean; flexibleRecommendationRequired?: boolean; recommendation?: SemesterCheckState['recommendation']; approval?: unknown; averages?: SemesterCheckState['averages']; snapshot?: SemesterCheckState['snapshot']; standing?: SemesterCheckState['standing']; decisionSummary?: SemesterCheckState['decisionSummary'] }>(`/api/admin/semester-approvals?enrollmentId=${encodeURIComponent(request.enrollmentId)}&semester=${semester}`)
      let gradeApprovals: { id: string; targetType: string; score: number }[] = []
      try {
        const g = await api<{ approvals?: { id: string; targetType: string; score: number }[] }>(`/api/admin/grade-approvals?userId=${encodeURIComponent(request.userId)}&programId=${encodeURIComponent(request.programId)}&semester=${semester}`)
        gradeApprovals = Array.isArray(g?.approvals) ? g.approvals : []
      } catch { gradeApprovals = [] }
      setSemesterChecks((prev) => ({
        ...prev,
        [key]: {
          loading: false,
          blockers: Array.isArray(data?.blockers) ? data.blockers : [],
          approvalActive: Boolean(data?.approvalActive),
          canApprove: data?.canApprove === true,
          flexibleRecommendationRequired: data?.flexibleRecommendationRequired,
          recommendation: data?.recommendation,
          hasApproval: Boolean(data?.approval),
          gradeApprovals,
          averages: data?.averages ?? null,
          snapshot: data?.snapshot ?? null,
          standing: data?.standing ?? null,
          decisionSummary: data?.decisionSummary ?? null,
        },
      }))
    } catch (e: any) {
      setSemesterChecks((prev) => ({ ...prev, [key]: { loading: false, error: e?.message || 'تعذر تحميل شروط الفصل' } }))
    }
  }

  const decideSemester = async (request: Pick<GraduationRequestItem, 'enrollmentId' | 'userId' | 'programId'>, semester: number) => {
    setBusy(true)
    try {
      await api('/api/admin/semester-approvals', { method: 'POST', body: JSON.stringify({ enrollmentId: request.enrollmentId, semester, recommendationId: semesterChecks[`${request.enrollmentId}:${semester}`]?.recommendation?.id }) })
      toast({ title: 'تم اعتماد نتيجة الفصل', description: 'الاعتماد محفوظ في قاعدة البيانات بسجلّه.' })
      void loadSemesterCheck(request, semester)
      setGradRefresh((v) => v + 1)
    } catch (e: any) {
      toast({ title: 'تعذر اعتماد نتيجة الفصل', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  // رابط إشعار انتهاء فترة الفصل يحمل semesterReview=<enrollmentId>:<semester>:
  // تُبرز بطاقة الطالب في قائمة المراجعة وتُفتح شروط فصله مباشرة.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('semesterReview')
    if (fromUrl) setHighlightedSemesterReview(fromUrl)
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail || {}
      if (detail.tab === 'certs' && typeof detail.semesterReview === 'string') {
        setCertificatePhase('IN_PROGRESS')
        setHighlightedSemesterReview(detail.semesterReview)
      }
    }
    window.addEventListener('aact-admin-tab', handler as EventListener)
    return () => window.removeEventListener('aact-admin-tab', handler as EventListener)
  }, [])

  useEffect(() => {
    if (!highlightedSemesterReview) return
    let cancelled = false
    api<{ semesterReview: SemesterReviewItem | null }>(
      `/api/admin/graduation-requests?semesterReviewTarget=${encodeURIComponent(highlightedSemesterReview)}`,
    ).then(d => { if (!cancelled) setTargetSemesterReview(d.semesterReview) })
      .catch(() => { if (!cancelled) setTargetSemesterReview(null) })
    return () => { cancelled = true }
  }, [highlightedSemesterReview, gradRefresh, certRefresh])

  const autoOpenedSemesterReview = useRef<string | null>(null)
  useEffect(() => {
    if (!highlightedSemesterReview || autoOpenedSemesterReview.current === highlightedSemesterReview) return
    const target = semesterReviews.find((r) => `${r.enrollmentId}:${r.semester}` === highlightedSemesterReview)
      ?? (targetSemesterReview && `${targetSemesterReview.enrollmentId}:${targetSemesterReview.semester}` === highlightedSemesterReview
        ? targetSemesterReview : null)
    if (!target) return
    autoOpenedSemesterReview.current = highlightedSemesterReview
    void loadSemesterCheck(target, target.semester)
  }, [highlightedSemesterReview, semesterReviews, targetSemesterReview])

  const registerGraduationForCandidate = async (candidate: CertificateCandidate) => {
    setBusy(true)
    try {
      await api('/api/admin/graduation-requests', { method: 'POST', body: JSON.stringify({ action: 'REGISTER', userId: candidate.userId || null, programId: candidate.programId || null, admissionId: candidate.id }) })
      toast({ title: 'أُنشئت معاملة التخرج', description: `معاملة ${candidate.fullName} ظاهرة الآن في قائمة المصادقة.` })
      setGradRefresh((v) => v + 1)
    } catch (e: any) {
      toast({ title: 'تعذر إنشاء المعاملة', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const issueForRequest = async (request: GraduationRequestItem) => {
    if (!request.admissionId) {
      toast({ title: 'تعذر الإصدار', description: 'لا يوجد طلب التحاق مرتبط بهذه المعاملة.', variant: 'destructive' })
      return
    }
    setBusy(true)
    try {
      await api('/api/admin/certificates', { method: 'POST', body: JSON.stringify({ admissionId: request.admissionId }) })
      toast({ title: 'تم إصدار الشهادة', description: `أُصدرت شهادة ${request.studentName || 'الطالب'} بعد اعتماد معاملته وإعادة فحص الشروط.` })
      load()
      setGradRefresh((v) => v + 1)
      setCandidateRefresh((v) => v + 1)
      setCertificatePhase('COMPLETED')
    } catch (e: any) {
      toast({ title: 'تعذر إصدار الشهادة', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const loadTemplates = () => {
    api<{ templates: CertificateTemplateItem[] }>('/api/admin/certificates/templates')
      .then((d) => setTemplates(Array.isArray(d.templates) ? d.templates : []))
      .catch(() => setTemplates([]))
  }

  useEffect(() => {
    loadTemplates()
  }, [])

  const issue = async () => {
    setBusy(true)
    try {
      await api('/api/admin/certificates', { method: 'POST', body: JSON.stringify(form) })
      toast({ title: 'تم الإصدار', description: `أُصدرت الشهادة برقم متسلسل وQR — ظاهرة الآن في صفحة التحقق` })
      setIssueOpen(false)
      setForm({ holderName: '', program: '', grade: '', country: '' })
      load()
      setCandidateRefresh((v) => v + 1)
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const issueCandidate = async (candidate: CertificateCandidate) => {
    if (!candidate.ready) return
    setBusy(true)
    try {
      await api('/api/admin/certificates', { method: 'POST', body: JSON.stringify({ admissionId: candidate.id }) })
      toast({ title: 'تم إصدار الشهادة', description: `أُصدرت شهادة ${candidate.fullName} وربطت بطلبه وبرنامجه.` })
      load()
      setCandidateRefresh((v) => v + 1)
      setCertificatePhase('COMPLETED')
    } catch (e: any) {
      toast({ title: 'تعذر إصدار الشهادة', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  // ---- رفع/ختم ملف شهادة الخريج العادي ----
  const regularCertUploadUrl = (certificate: CertificateData) => `/api/admin/certificates/${certificate.id}/upload`
  const regularCertStampLayout = (certificate: CertificateData) => certUploadStampLayoutBySerial[certificate.serial] || parseCertificateStampLayout(certificate.qrPosition, certificate.qrSize)
  const regularCertStampLayoutJson = (certificate: CertificateData) => serializeStampLayout(regularCertStampLayout(certificate))
  const regularCertSelectedStampField = (certificate: CertificateData) => certUploadSelectedStampFieldBySerial[certificate.serial] || 'qr'

  // Prefer the already-configured S3 direct-upload path. A 10MB file
  // cannot travel through a normal Vercel Function request (4.5MB by
  // default). Small files (≤4MB) fall back to multipart when direct
  // upload is unavailable — including when the browser PUT to storage
  // is blocked (CORS/network, «Failed to fetch» on preview origins,
  // proven live 2026-12-08) — instead of failing the stamp save.
  const directRegularCertFile = async (
    certificate: CertificateData,
    file: File,
    cardUpload?: { url: string; expectedCardFileKey: string | null },
  ) => {
    const cached = cardUpload ? undefined : certUploadDirectBySerial[certificate.serial]
    if (cached?.file === file) return cached.key
    if (file.size <= 0 || file.size > 10 * 1024 * 1024) throw new Error('حجم الشهادة يجب أن يكون بين 1 بايت و10MB')
    const ext = file.name.toLowerCase().split('.').pop()
    const mimeType = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ['jpg', 'jpeg'].includes(ext || '') ? 'image/jpeg' : ''
    if (!mimeType) throw new Error('الصيغة المسموحة PDF أو JPG أو PNG فقط')
    const res = await fetch(cardUpload?.url ?? regularCertUploadUrl(certificate), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'PRESIGN', size: file.size, mimeType,
        ...(cardUpload ? { expectedCardFileKey: cardUpload.expectedCardFileKey } : {}),
      }),
    })
    if (!res.ok) {
      if (res.status === 422 && shouldFallbackToMultipartUpload(file.size)) return null
      const error = await res.json().catch(() => ({}))
      throw Object.assign(
        new Error(String(error?.error || 'تعذر تجهيز الرفع المباشر للتخزين')), { status: res.status },
      )
    }
    const { uploadUrl, key } = await res.json()
    let put: Response
    try {
      put = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: file })
    } catch {
      // حجب المتصفح النقل المباشر إلى التخزين (CORS/شبكة): الملف
      // الصغير يسقط إلى multipart بدل فشل حفظ المختوم كله.
      if (shouldFallbackToMultipartUpload(file.size)) return null
      throw new Error('تعذر نقل الملف إلى التخزين مباشرة، والملف أكبر من 4MB فلا يمكن رفعه عبر المسار البديل. جرّب ملفاً أصغر أو أعد المحاولة.')
    }
    if (!put.ok) {
      if (shouldFallbackToMultipartUpload(file.size)) return null
      throw new Error(`فشل نقل الملف إلى التخزين (HTTP ${put.status})، والملف أكبر من 4MB فلا يمكن رفعه عبر المسار البديل.`)
    }
    if (!cardUpload) setCertUploadDirectBySerial((prev) => ({ ...prev, [certificate.serial]: { file, key } }))
    return String(key)
  }

  const previewRegularCertFile = async (certificate: CertificateData) => {
    const id = certificate.id
    if (!id) return toast({ title: 'تعذر المعاينة', description: 'معرّف الشهادة غير متوفر.', variant: 'destructive' })
    const file = certUploadFileBySerial[certificate.serial] || null
    setCertUploadBusy(`cert-preview-${certificate.serial}`)
    try {
      if (file) {
        const key = await directRegularCertFile(certificate, file)
        if (key) {
          const result = await api<{ previewUrl: string }>(regularCertUploadUrl(certificate), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'PREVIEW', key, size: file.size, fileName: file.name,
              stampLayout: regularCertStampLayoutJson(certificate) }),
          })
          const prev = certUploadPreviewUrlBySerial[certificate.serial]
          if (prev?.startsWith('blob:')) URL.revokeObjectURL(prev)
          setCertUploadPreviewUrlBySerial((old) => ({ ...old, [certificate.serial]: result.previewUrl }))
          return
        }
        // ملف جديد لم يُحفظ بعد: المعاينة تمر عبر POST (مثل شاشة الخريجين
        // السابقين) لأن متصفحات الهواتف ترفض عرض blob: PDF داخل الإطارات.
        const fd = new FormData()
        fd.append('file', file)
        fd.append('stampLayout', regularCertStampLayoutJson(certificate))
        const res = await fetch(`${regularCertUploadUrl(certificate)}?preview=true`, { method: 'POST', body: fd })
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          throw new Error(String(data?.error || 'تعذر إنشاء المعاينة'))
        }
        const blob = await res.blob()
        const prev = certUploadPreviewUrlBySerial[certificate.serial]
        if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev)
        setCertUploadPreviewUrlBySerial((prevState) => ({ ...prevState, [certificate.serial]: URL.createObjectURL(blob) }))
      } else {
        if (!certificate.uploadedFileKey) return toast({ title: 'ارفع ملف الشهادة أولاً', variant: 'destructive' })
        // الملف المخزّن يُعاين برابط GET نظامي حتى يعرضه متصفح التلفون
        // داخل الإطار.
        setCertUploadPreviewUrlBySerial((prevState) => ({
          ...prevState,
          [certificate.serial]: `${regularCertUploadUrl(certificate)}?layout=${encodeURIComponent(regularCertStampLayoutJson(certificate))}&t=${Date.now()}`,
        }))
      }
    } catch (e: any) {
      toast({ title: 'فشل إنشاء المعاينة', description: e.message || 'حدث خطأ', variant: 'destructive' })
    } finally {
      setCertUploadBusy(null)
    }
  }

  const uploadRegularCertFile = async (certificate: CertificateData, replacementHolderName?: string) => {
    const id = certificate.id
    if (!id) return toast({ title: 'تعذر الحفظ', description: 'معرّف الشهادة غير متوفر.', variant: 'destructive' })
    const file = certUploadFileBySerial[certificate.serial] || null
    if (!file && replacementHolderName) return toast({ title: 'اختر ملف الشهادة بالاسم المصحح أولاً', variant: 'destructive' })
    if (!file && !certificate.uploadedFileKey) return toast({ title: 'ارفع ملف الشهادة أولاً', variant: 'destructive' })
    const certificateSnapshot = certDraftSnapshotBySerial[certificate.serial] ?? regularCertificateSnapshot(certificate)
    setCertUploadBusy(`cert-upload-${certificate.serial}`)
    try {
      const key = file ? await directRegularCertFile(certificate, file) : null
      let data: { stampedFileKey?: string }
      if (key && file) {
        data = await api<{ stampedFileKey?: string }>(regularCertUploadUrl(certificate), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'SAVE', key, size: file.size, fileName: file.name, certificateSnapshot,
            stampLayout: regularCertStampLayoutJson(certificate),
            ...(replacementHolderName ? { replacementHolderName, expectedHolderName: certificate.holderName } : {}) }),
        })
      } else {
        const fd = new FormData()
        fd.append('certificateSnapshot', certificateSnapshot)
        if (file) fd.append('file', file)
        fd.append('stampLayout', regularCertStampLayoutJson(certificate))
        if (replacementHolderName) {
          fd.append('replacementHolderName', replacementHolderName)
          fd.append('expectedHolderName', certificate.holderName || '')
        }
        data = await api<{ stampedFileKey?: string }>(regularCertUploadUrl(certificate), { method: 'POST', body: fd })
      }
      toast({ title: replacementHolderName ? 'تم تصحيح الاسم وحفظ الشهادة المطابقة' : 'تم حفظ الشهادة المختومة', description: certificate.serial || data.stampedFileKey })
      setCertDraftSnapshotBySerial((prev) => ({ ...prev, [certificate.serial]: undefined }))
      setCertUploadStampLayoutBySerial((prev) => { const next = { ...prev }; delete next[certificate.serial]; return next })
      setCertUploadFileBySerial((prev) => ({ ...prev, [certificate.serial]: null }))
      setCertUploadDirectBySerial((prev) => ({ ...prev, [certificate.serial]: undefined }))
      setCertUploadPreviewUrlBySerial((prev) => ({ ...prev, [certificate.serial]: null }))
      const backdrop = certUploadBackdropUrlBySerial[certificate.serial]
      if (backdrop) URL.revokeObjectURL(backdrop)
      setCertUploadBackdropUrlBySerial((prev) => ({ ...prev, [certificate.serial]: null }))
      load()
    } catch (e: any) {
      toast({ title: 'فشل حفظ الملف المختوم', description: e.message || 'حدث خطأ', variant: 'destructive' })
    } finally {
      setCertUploadBusy(null)
    }
  }

  const editCertificateEnglishFields = async (certificate: CertificateData) => {
    const id = certificate.id
    if (!id) return toast({ title: 'تعذر التعديل', description: 'معرّف الشهادة غير متوفر.', variant: 'destructive' })
    const holderNameEn = await promptAction({ title: 'تعديل بيانات الشهادة', fieldLabel: 'الاسم بالإنجليزي', defaultValue: certificate.holderNameEn || '', confirmLabel: 'التالي' })
    if (holderNameEn === null) return
    const programEn = await promptAction({ title: 'تعديل بيانات الشهادة', fieldLabel: 'البرنامج بالإنجليزي', defaultValue: certificate.programEn || '', confirmLabel: 'التالي' })
    if (programEn === null) return
    const gradeEn = await promptAction({ title: 'تعديل بيانات الشهادة', fieldLabel: 'التقدير بالإنجليزي', defaultValue: certificate.gradeEn || '', confirmLabel: 'حفظ التغييرات' })
    if (gradeEn === null) return
    setBusy(true)
    try {
      await api('/api/admin/certificates', { method: 'PATCH', body: JSON.stringify({ action: 'update', id, holderNameEn, programEn, gradeEn }) })
      toast({ title: 'تم حفظ الحقول الإنجليزية', description: certificate.serial })
      load()
    } catch (e: any) {
      toast({ title: 'تعذر حفظ الحقول الإنجليزية', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const editCertificateHolderName = async (certificate: CertificateData) => {
    const id = certificate.id
    if (!id) return toast({ title: 'تعذر التعديل', description: 'معرّف الشهادة غير متوفر.', variant: 'destructive' })
    const requiresReplacement = Boolean(certificate.uploadedFileKey || certificate.stampedFileKey)
    if (requiresReplacement && (!canUploadCertificateFile(certificate) || !certUploadFileBySerial[certificate.serial])) {
      return toast({
        title: 'يلزم ملف مطابق للاسم الجديد',
        description: canUploadCertificateFile(certificate) ? 'اختر النسخة المصححة من أدوات رفع الشهادة ثم اضغط «تعديل الاسم».' : 'لا يمكن تغيير اسم شهادة مؤرشفة من مسار الشهادات العادية.',
        variant: 'destructive',
      })
    }
    const expectedHolderName = certificate.holderName || ''
    const holderName = await promptAction({
      title: 'تعديل اسم صاحب الشهادة',
      description: requiresReplacement
        ? 'تأكد من أن الاسم الجديد مطابق للملف الذي اخترته. يُحفظان معاً من دون تغيير الرقم أو رمز التحقق.'
        : 'يتصحح الاسم على نفس الشهادة وبنفس الرقم التسلسلي ورمز التحقق، ويُوثق التغيير في سجل التدقيق.',
      fieldLabel: 'اسم صاحب الشهادة',
      defaultValue: expectedHolderName,
      confirmLabel: 'حفظ الاسم',
      required: true,
    })
    if (holderName === null) return
    if (!holderName.trim()) return toast({ title: 'الاسم مطلوب', variant: 'destructive' })
    if (requiresReplacement) {
      await uploadRegularCertFile(certificate, holderName.trim())
      return
    }
    setBusy(true)
    try {
      await api('/api/admin/certificates', { method: 'PATCH', body: JSON.stringify({ action: 'update', id, holderName: holderName.trim(), expectedHolderName }) })
      toast({ title: holderName.trim() === expectedHolderName ? 'لم يتغيّر اسم صاحب الشهادة' : 'تم تصحيح اسم صاحب الشهادة', description: certificate.serial })
      load()
    } catch (e: any) {
      toast({ title: 'تعذر تصحيح الاسم', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  // رفع كارنيه المستشار بجانب شهادة الاعتماد (نفس الرفع المباشر للشهادة).
  const uploadConsultantCard = async (certificate: CertificateData) => {
    const id = certificate.id
    if (!id) return toast({ title: 'تعذر الرفع', description: 'معرّف الشهادة غير متوفر.', variant: 'destructive' })
    const draft = consultantCardDrafts[certificate.serial]
    if (!draft) return toast({ title: 'اختر ملف الكارنيه أولاً', variant: 'destructive' })
    const { file, expectedCardFileKey } = draft
    if (expectedCardFileKey !== (certificate.consultantCardFileKey ?? null)) {
      return toast({ title: 'تغيّر الكارنيه. اختر الملف من جديد.', variant: 'destructive' })
    }
    const url = `/api/admin/certificates/${id}/consultant-card`
    setConsultantCardBusy(certificate.serial)
    try {
      const key = await directRegularCertFile(certificate, file, { url, expectedCardFileKey })
      if (key) {
        await api(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'SAVE', key, size: file.size, fileName: file.name, expectedCardFileKey }),
        })
      } else {
        const fd = new FormData()
        fd.append('file', file)
        fd.append('expectedCardFileKey', expectedCardFileKey ?? '')
        await api(url, { method: 'POST', body: fd })
      }
      toast({ title: certificate.agent?.accreditationType === 'TRAINER' ? 'تم رفع كارنيه المدرّب' : 'تم رفع كارنيه المستشار', description: certificate.serial })
      setConsultantCardDrafts((prev) => ({ ...prev, [certificate.serial]: undefined }))
      load()
    } catch (error: unknown) {
      if (error instanceof Error && 'status' in error && error.status === 409) load()
      toast({ title: 'تعذر رفع الكارنيه', description: error instanceof Error ? error.message : undefined, variant: 'destructive' })
    } finally {
      setConsultantCardBusy(null)
    }
  }

  const changeCertificateValidity = async (certificate: CertificateData, restoring = false) => {
    const id = certificate.id
    if (!id) {
      toast({ title: 'تعذر تغيير حالة الشهادة', description: 'معرّف الشهادة غير متوفر في السجل الحالي.', variant: 'destructive' })
      return
    }
    const reasonInput = await promptAction({
      title: restoring ? 'إلغاء قرار الإلغاء وإعادة اعتماد الشهادة' : 'إلغاء الشهادة',
      description: restoring ? `اكتب سبب إعادة اعتماد الشهادة ${certificate.serial}. سيبقى رقمها ورمز التحقق وتاريخ إصدارها كما هي، مع توثيق القرار في سجل التدقيق.` : `اكتب سبب إلغاء الشهادة ${certificate.serial}. ستبقى معلّمة كملغاة في صفحة التحقق.`,
      fieldLabel: restoring ? 'سبب إعادة الاعتماد' : 'سبب الإلغاء',
      defaultValue: '', multiline: true, required: true, minLength: 6,
      confirmLabel: restoring ? 'إعادة اعتماد الشهادة' : 'متابعة الإلغاء',
      tone: restoring ? 'success' : 'danger',
    })
    if (reasonInput === null) return
    const reason = reasonInput.trim()
    if (reason.length < 6) {
      toast({ title: 'السبب إلزامي', description: 'اكتب سبباً واضحاً لا يقل عن 6 أحرف.', variant: 'destructive' })
      return
    }
    setBusy(true)
    try {
      await api('/api/admin/certificates', { method: 'PATCH', body: JSON.stringify({ id, reason, action: restoring ? 'restore' : 'revoke' }) })
      toast({ title: restoring ? 'تمت إعادة اعتماد الشهادة' : 'تم إلغاء الشهادة', description: restoring ? 'تمت استعادة الشهادة الأصلية دون تغيير رقمها أو رمز التحقق.' : 'أصبحت صفحة التحقق تعرض أن الشهادة ملغاة مع تاريخ الإلغاء.' })
      await load()
    } catch (e: any) {
      toast({ title: restoring ? 'تعذرت إعادة اعتماد الشهادة' : 'تعذر إلغاء الشهادة', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const issueWithFinancialOverride = async (candidate: CertificateCandidate) => {
    const reason = String(financialOverrideReasons[candidate.id] || '').trim()
    if (!candidate.eligibility?.ok) {
      toast({ title: 'لا يمكن التجاوز', description: 'التجاوز مسموح مالياً فقط، ولا يسمح بتجاوز شروط النجاح الأكاديمي.', variant: 'destructive' })
      return
    }
    if (reason.length < 6) {
      toast({ title: 'سبب التجاوز مطلوب', description: 'اكتب سبباً واضحاً لا يقل عن 6 أحرف قبل الإصدار.', variant: 'destructive' })
      return
    }
    setBusy(true)
    try {
      await api('/api/admin/certificates', { method: 'POST', body: JSON.stringify({ admissionId: candidate.id, financialOverrideReason: reason }) })
      toast({ title: 'تم إصدار الشهادة بتجاوز مالي', description: `أُصدرت شهادة ${candidate.fullName} مع تسجيل سبب التجاوز في سجل التدقيق.` })
      setFinancialOverrideReasons((prev) => ({ ...prev, [candidate.id]: '' }))
      load()
      setCandidateRefresh((v) => v + 1)
      setCertificatePhase('COMPLETED')
    } catch (e: any) {
      toast({ title: 'تعذر إصدار الشهادة', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const uploadCertificateTemplate = async () => {
    if (!templateFile) {
      toast({ title: 'اختر صورة القالب أولاً', variant: 'destructive' })
      return
    }
    if (!templateForm.name.trim()) {
      toast({ title: 'اسم القالب مطلوب', variant: 'destructive' })
      return
    }
    setTemplateBusy(true)
    try {
      const formData = new FormData()
      formData.append('file', templateFile)
      formData.append('name', templateForm.name)
      formData.append('certificateType', templateForm.certificateType)
      await api('/api/admin/certificates/templates', { method: 'POST', body: formData })
      toast({ title: 'تم رفع قالب الشهادة', description: 'سيظهر القالب كما رُفع، ويضيف النظام QR والرقم التسلسلي فقط.' })
      setTemplateFile(null)
      setTemplateForm({ name: '', certificateType: 'PROGRAM_COMPLETION' })
      loadTemplates()
    } catch (e: any) {
      toast({ title: 'تعذر رفع القالب', description: e.message, variant: 'destructive' })
    } finally {
      setTemplateBusy(false)
    }
  }

  const updateCertificateTemplate = async (template: CertificateTemplateItem, patch: Partial<CertificateTemplateItem>) => {
    setTemplateBusy(true)
    try {
      await api(`/api/admin/certificates/templates/${encodeURIComponent(template.id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
      loadTemplates()
    } catch (e: any) {
      toast({ title: 'تعذر تحديث القالب', description: e.message, variant: 'destructive' })
    } finally {
      setTemplateBusy(false)
    }
  }

  const deleteCertificateTemplate = async (template: CertificateTemplateItem) => {
    setTemplateBusy(true)
    try {
      await api(`/api/admin/certificates/templates/${encodeURIComponent(template.id)}`, { method: 'DELETE' })
      setTemplatePendingDelete(null)
      if (selectedTemplateId === template.id) setSelectedTemplateId(null)
      loadTemplates()
      toast({ title: 'حُذف قالب الشهادة', description: `تم حذف قالب «${template.name}» من لوحة القوالب.` })
    } catch (e: any) {
      toast({ title: 'تعذر حذف القالب', description: e.message, variant: 'destructive' })
    } finally {
      setTemplateBusy(false)
    }
  }

  const patchTemplateLayout = (template: CertificateTemplateItem, field: string, patch: Record<string, any>) => {
    const nextLayout = templateLayout(template.layoutJson)
    const current = nextLayout[field] || {}
    const updated = { ...current, ...patch }
    setTemplates((prev) => prev.map((t) => t.id === template.id ? { ...t, layoutJson: { ...nextLayout, [field]: updated } } : t))
  }

  const moveTemplateField = (template: CertificateTemplateItem, field: string, clientX: number, clientY: number) => {
    const rect = templateCanvasRef.current?.getBoundingClientRect()
    if (!rect) return
    const x = Math.max(2, Math.min(98, ((clientX - rect.left) / rect.width) * 100))
    const y = Math.max(2, Math.min(98, ((clientY - rect.top) / rect.height) * 100))
    patchTemplateLayout(template, field, { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) })
  }

  const resizeTemplateField = (template: CertificateTemplateItem, clientX: number, clientY: number) => {
    const active = templateResizeRef.current
    const rect = templateCanvasRef.current?.getBoundingClientRect()
    if (!active || !rect) return
    const delta = (((clientX - active.startX) / rect.width) + ((clientY - active.startY) / rect.height)) * 50
    if (active.field === 'qr') {
      const size = Math.max(4, Math.min(45, active.startSize + delta))
      patchTemplateLayout(template, 'qr', { size: Number(size.toFixed(1)) })
      return
    }
    const width = Math.max(6, Math.min(95, active.startWidth + delta))
    const fontSize = Math.max(0.6, Math.min(8, active.startFontSize + delta * 0.08))
    patchTemplateLayout(template, active.field, { width: Number(width.toFixed(1)), fontSize: Number(fontSize.toFixed(1)) })
  }

  const saveTemplateLayout = async (template: CertificateTemplateItem) => {
    setTemplateBusy(true)
    try {
      await api(`/api/admin/certificates/templates/${encodeURIComponent(template.id)}`, { method: 'PATCH', body: JSON.stringify({ layoutJson: templateLayout(template.layoutJson) }) })
      toast({ title: 'تم حفظ أماكن حقول القالب', description: 'ستستخدم الشهادات هذا التخطيط في المعاينة والطباعة.' })
      loadTemplates()
    } catch (e: any) {
      toast({ title: 'تعذر حفظ التخطيط', description: e.message, variant: 'destructive' })
    } finally {
      setTemplateBusy(false)
    }
  }

  if (loading) return <div className="flex h-40 items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" /></div>

  const filteredCerts = certs
  const pagedCerts = certs
  const currentCertPage = certPage
  const selectedTemplate = templates.find((t) => t.id === selectedTemplateId) || templates[0] || null
  const selectedLayout = selectedTemplate ? templateLayout(selectedTemplate.layoutJson) : TEMPLATE_DEFAULT_LAYOUT
  const sampleValues: Record<string, string> = {
    holderName: 'John Smith',
    program: 'Professional Master in Business Administration',
    grade: 'Excellent',
    serial: 'AACT-C-2026-00001',
    issuedAt: 'June 30, 2024',
    qr: 'QR',
  }
  const designerFieldStyle = (field: string) => {
    const cfg = selectedLayout[field] || {}
    const isQr = field === 'qr'
    return {
      position: 'absolute' as const,
      left: `${Number(cfg.x ?? 50)}%`,
      top: `${Number(cfg.y ?? 50)}%`,
      width: isQr ? `${Number(cfg.size ?? 12)}%` : `${Number(cfg.width ?? 50)}%`,
      minHeight: isQr ? undefined : '22px',
      aspectRatio: isQr ? '1 / 1' : undefined,
      transform: 'translate(-50%, -50%)',
      textAlign: cfg.align || 'center',
      color: cfg.color || '#0f2b46',
      fontFamily: isQr ? undefined : (cfg.fontFamily || (cfg.lang === 'ar' ? 'Noto Naskh Arabic, Arial, sans-serif' : 'Arial, sans-serif')),
      direction: isQr ? undefined : (cfg.lang === 'ar' ? 'rtl' as const : 'ltr' as const),
      fontSize: isQr ? undefined : `clamp(10px, ${Number(cfg.fontSize ?? 2)}vw, 42px)`,
      lineHeight: 1.2,
      fontWeight: 900,
      cursor: 'move',
      touchAction: 'none' as const,
      overflow: 'visible' as const,
      border: selectedTemplateField === field ? '2px solid #c9a227' : '1px dashed rgba(15,43,70,.35)',
      background: isQr ? 'white' : 'rgba(255,255,255,.72)',
      padding: isQr ? '4px' : '4px 8px',
      borderRadius: '10px',
    }
  }

  return (
    <div className="mt-4 w-full min-w-0 max-w-full space-y-4 overflow-x-hidden [overflow-wrap:anywhere]">
      {actionDialog}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-lg font-black text-[#0f2b46]">مركز إصدار الشهادات</h3>
          <p className="text-xs font-bold text-slate-500">لا إصدار دون مصادقة إدارية محفوظة على معاملة التخرج، والخادم يعيد فحص الشروط وقت الإصدار نفسه.</p>
        </div>
        <Button onClick={() => setIssueOpen(true)} variant="outline" className="border-[#c9a227] font-extrabold text-[#a8841a]">
          <Plus className="ml-1 h-4 w-4" /> إصدار يدوي مقيد
        </Button>
      </div>

      <div role="tablist" aria-label="حالة معاملات الشهادات" className="grid w-full min-w-0 grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-2">
        <button type="button" role="tab" aria-selected={certificatePhase === 'IN_PROGRESS'} onClick={() => setCertificatePhase('IN_PROGRESS')} className={`min-w-0 rounded-xl px-2 py-3 text-center text-xs font-black sm:text-sm ${certificatePhase === 'IN_PROGRESS' ? 'bg-[#0f2b46] text-white' : 'bg-slate-50 text-[#0f2b46]'}`}>
          قيد الاستكمال ({gradRequests.filter((r) => r.status !== 'ISSUED').length + visibleSemesterReviews.length})
        </button>
        <button type="button" role="tab" aria-selected={certificatePhase === 'COMPLETED'} onClick={() => setCertificatePhase('COMPLETED')} className={`min-w-0 rounded-xl px-2 py-3 text-center text-xs font-black sm:text-sm ${certificatePhase === 'COMPLETED' ? 'bg-[#0f2b46] text-white' : 'bg-slate-50 text-[#0f2b46]'}`}>
          مكتمل / شهادات صادرة ({certTotal})
        </button>
      </div>

      {certificatePhase === 'IN_PROGRESS' && (
      <>
      {(visibleSemesterReviews.length > 0 || semesterReviewNextCursor || semesterReviewsUnavailable) && (
      <Card className="w-full min-w-0 overflow-hidden border-teal-300/60 bg-white">
        <CardContent className="min-w-0 space-y-3 p-3 sm:p-4">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h4 className="text-sm font-black text-[#0f2b46]">نتائج فصول مرفوعة للمراجعة</h4>
              <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">كل فصل رُفعت نتيجته — بطلب الطالب أو بانتهاء مدته — ولم تُعتمد بعد، حتى لو لم يفعل الطالب أي نشاط منذ التسجيل. الاعتماد من زر «اعتماد نتيجة الفصل» بعد فحص الشروط، والخادم يرفض الاعتماد قبل إنهاء تصحيح الأعمال المقدمة والمصادقات.</p>
            </div>
            <Badge className="bg-teal-100 text-teal-800">{visibleSemesterReviews.length} نتيجة معروضة</Badge>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            {visibleSemesterReviews.map((r) => {
              const key = `${r.enrollmentId}:${r.semester}`
              const chk = semesterChecks[key]
              const highlighted = highlightedSemesterReview === key
              return (
                <div key={key} className={`w-full min-w-0 space-y-2 overflow-hidden rounded-xl border bg-white p-3 ${highlighted ? 'border-teal-500 ring-2 ring-teal-200' : 'border-[#0f2b46]/10'}`}>
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h5 className="break-words text-sm font-black text-[#0f2b46]">{r.studentName || 'طالب'}</h5>
                      <p className="break-words text-xs font-bold text-slate-500">{r.programTitle || ''} — الفصل {r.semester}</p>
                      {r.studentEmail && <p className="mt-1 font-mono text-[10px] text-slate-400" dir="ltr">{r.studentEmail}</p>}
                    </div>
                    <Badge className={r.raiseSource === 'DEADLINE' ? 'bg-teal-100 text-teal-800' : 'bg-emerald-100 text-emerald-700'}>
                      {r.raiseSource === 'DEADLINE' ? 'انتهت فترة الفصل' : 'الطالب رفع نتيجته'}
                    </Badge>
                  </div>
                  <p className="text-[11px] font-bold text-slate-500">
                    {r.raisedAt ? `رُفعت للمراجعة بتاريخ ${new Date(r.raisedAt).toLocaleDateString('ar-EG')}` : 'مرفوعة للمراجعة'}
                    {r.scoreAtRaise != null ? ` — المعدل وقت الرفع ${r.scoreAtRaise}` : ''}
                  </p>
                  <Button variant="outline" disabled={busy || chk?.loading} onClick={() => loadSemesterCheck(r, r.semester)} className="border-[#0f2b46]/20 font-black text-[#0f2b46] hover:bg-slate-50">
                    {chk?.loading ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null} فحص شروط اعتماد الفصل {r.semester}
                  </Button>
                  {chk && !chk.loading && chk.error && <p className="text-xs font-bold text-red-700">{chk.error}</p>}
                  {chk && !chk.loading && !chk.error && chk.blockers && (
                    <div className="space-y-2 rounded-xl bg-slate-50 p-3 text-xs font-bold leading-6 text-slate-700">
                      {chk.blockers.length > 0 ? (
                        <ul className="list-inside list-disc space-y-1">
                          {chk.blockers.map((b, i) => <li key={i}>{SEMESTER_BLOCKER_LABELS[b.code] || b.code} — {b.count}</li>)}
                        </ul>
                      ) : (
                        <p className="text-emerald-700">كل شروط الدرجات مكتملة في هذا الفصل.</p>
                      )}
                      {chk.averages && (
                        <p className="font-bold text-[#0f2b46]">
                          معدلات الفصول من الخادم:{' '}
                          {chk.averages.semesters.map((x) => `الفصل ${x.semester}: ${x.average === null ? 'غير متاح بعد' : `${x.average} (${x.passed ? 'ناجح' : 'غير ناجح'})`}`).join(' · ')}
                        </p>
                      )}
                      {chk.hasApproval ? (
                        <p>يوجد اعتماد نتيجة محفوظ لهذا الفصل.</p>
                      ) : (
                        <>
                          <Button disabled={chk.canApprove !== true || busy} onClick={() => decideSemester(r, r.semester)} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c] disabled:opacity-40">اعتماد نتيجة الفصل</Button>
                          {chk.canApprove !== true && <p className="text-[11px] text-slate-500">زر الاعتماد معطّل حتى اكتمال كل الشروط — الخادم يرفض الاعتماد قبل ذلك ولو باستدعاء مباشر.</p>}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          {semesterReviewsUnavailable && (
            <Button variant="outline" disabled={gradLoading} onClick={() => setGradRefresh(v => v + 1)}>تعذّر تحميل نتائج الفصول — إعادة المحاولة</Button>
          )}
          {semesterReviewNextCursor && (
            <Button variant="outline" disabled={gradLoading || loadingMoreSemesterReviews} onClick={() => void loadMoreSemesterReviews()}>
              {loadingMoreSemesterReviews ? 'جارٍ تحميل نتائج الفصول…' : 'عرض المزيد من نتائج الفصول'}
            </Button>
          )}
        </CardContent>
      </Card>
      )}
      <Card className="w-full min-w-0 overflow-hidden border-[#c9a227]/40 bg-white">
        <CardContent className="min-w-0 space-y-3 p-3 sm:p-4">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h4 className="text-sm font-black text-[#0f2b46]">معاملات التخرج — المصادقة الإدارية</h4>
              <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">كل طالب أنهى حدثًا أكاديميًا تُنشأ له معاملة هنا مع نتيجة فحص الأهلية وأسباب النقص. الاعتماد محفوظ في قاعدة البيانات، والإصدار بعده يعيد فحص الشروط طازجة — فلا زرّ وحده ولا استدعاء مباشر يصدر شهادة دون اعتماد صالح.</p>
            </div>
            <Badge className="bg-[#c9a227]/15 text-[#a8841a]">{gradRequests.filter((r) => r.status === 'PENDING' && r.ready).length} مؤهلة وبانتظار المصادقة</Badge>
          </div>
          {gradLoading ? (
            <div className="flex h-20 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[#c9a227]" /></div>
          ) : (
            <>
              {gradRequests.filter((r) => r.status !== 'ISSUED').length === 0 && readyCandidates.filter((c) => !gradRequests.some((r) => r.status !== 'ISSUED' && ((r.admissionId && r.admissionId === c.id) || (c.userId && r.userId === c.userId && c.programId && r.programId === c.programId)))).length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-3 text-center text-xs font-bold text-slate-400">لا توجد معاملات تخرج مفتوحة حاليًا.</p>
              ) : (
                <>
                  {(() => {
                    const openRequests = gradRequests.filter((r) => r.status !== 'ISSUED')
                    const gateActionable = (r: GraduationRequestItem) => r.raiseGate == null || r.raiseGate === 'RAISED' || r.raiseGate === 'DECIDED' || r.raiseGate === 'PERIOD_ENDED'
                    const decisionQueue = openRequests.filter((r) => r.status === 'PENDING' && r.ready && gateActionable(r))
                    const inProgress = openRequests.filter((r) => !(r.status === 'PENDING' && r.ready && gateActionable(r)))
                    const renderRequestCard = (r: GraduationRequestItem) => {
                    const missing = Array.isArray(r.snapshot?.missing) ? r.snapshot!.missing! : []
                    // قرار المالك 2026-11-08: المعاملة المعلّقة التي لم تُرفع
                    // بعد (ولم تُقرَّر ولم تنتهِ مدتها) ظاهرة لكن غير قابلة
                    // للقرار — أزرار الاعتماد/الرفض معطّلة عليها، والحارس
                    // الخادمي يرفض أي قرار عليها أصلًا.
                    const gateBlocked = r.status === 'PENDING' && r.raiseGate != null && r.raiseGate !== 'RAISED' && r.raiseGate !== 'DECIDED' && r.raiseGate !== 'PERIOD_ENDED'
                    const statusMeta = r.status === 'APPROVED'
                      ? { label: 'معتمد — بانتظار الإصدار', cls: 'bg-sky-100 text-sky-700' }
                      : r.status === 'REJECTED'
                        ? { label: 'مرفوض', cls: 'bg-red-100 text-red-700' }
                        : r.ready
                          ? { label: 'مؤهل — بانتظار المصادقة', cls: 'bg-amber-100 text-amber-700' }
                          : { label: 'قيد استكمال متطلبات التخرج', cls: 'bg-slate-100 text-slate-700' }
                    return (
                      <div key={r.id} className="w-full min-w-0 overflow-hidden rounded-xl border border-[#0f2b46]/10 bg-white p-3">
                        <button type="button" aria-expanded={expandedGraduationRequestId === r.id} onClick={() => setExpandedGraduationRequestId((previous) => previous === r.id ? null : r.id)} className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 text-right">
                          <span className="min-w-0 flex-1">
                            <span className="block break-words text-sm font-black text-[#0f2b46]">{r.studentName || 'طالب'}</span>
                            <span className="block break-words text-xs font-bold text-slate-500">{r.programTitle || ''}</span>
                          </span>
                          <Badge className={statusMeta.cls}>{statusMeta.label}</Badge>
                        </button>
                        {expandedGraduationRequestId === r.id && (
                        <div className="min-w-0 space-y-3 border-t pt-3 [overflow-wrap:anywhere]">
                        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                          <div>
                            <h5 className="text-sm font-black text-[#0f2b46]">{r.studentName || 'طالب'}</h5>
                            <p className="text-xs font-bold text-slate-500">{r.programTitle || ''}</p>
                            {r.studentEmail && <p className="mt-1 font-mono text-[10px] text-slate-400" dir="ltr">{r.studentEmail}</p>}
                          </div>
                          <Badge className={statusMeta.cls}>{statusMeta.label}</Badge>
                          {r.raiseGate === 'RAISED' && <Badge className="bg-emerald-100 text-emerald-700">الطالب رفع ملفه</Badge>}
                          {r.raiseGate === 'DECIDED' && <Badge className="bg-sky-100 text-sky-700">نتيجة الفصل الأخير معتمدة</Badge>}
                          {r.raiseGate === 'PERIOD_ENDED' && <Badge className="bg-teal-100 text-teal-700">انتهت فترة البرنامج — الرفع بقوة المهلة</Badge>}
                          {r.raiseGate === 'INTENT_PENDING' && <Badge className="bg-amber-100 text-amber-700">طلب إنهاء مبكر محفوظ — بانتظار اكتمال التصحيح</Badge>}
                          {r.raiseGate === 'AWAITING_STUDENT' && <Badge className="bg-slate-100 text-slate-500">بانتظار رفع الطالب أو نهاية الفترة</Badge>}
                        </div>
                        <div className="grid gap-2 rounded-xl bg-slate-50 p-3 text-xs font-bold text-slate-700 sm:grid-cols-2">
                          <span>الدرجة التراكمية: {typeof r.score === 'number' ? `${r.score}%` : '—'}</span>
                          <span>{r.ready ? 'مستوفٍ للشروط عند آخر فحص' : 'غير مستوفٍ عند آخر فحص'}</span>
                        </div>
                        {!r.ready && missing.length > 0 && (
                          <div className="rounded-xl bg-red-50 p-3 text-xs font-bold leading-6 text-red-900"><p className="mb-1 font-black">أسباب عدم الاستحقاق:</p><ul className="list-inside list-disc space-y-1">{missing.slice(0, 6).map((m, i) => <li key={i}>{m}</li>)}</ul></div>
                        )}
                        {r.status !== 'PENDING' && r.decidedAt && (
                          <p className="text-[11px] font-bold text-slate-500">آخر قرار: {new Date(r.decidedAt).toLocaleString('ar-EG')}{r.decisionNote ? ` — ${r.decisionNote}` : ''}</p>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <Button disabled={busy} variant="outline" onClick={() => refreshGraduation(r)} className="border-[#0f2b46]/20 font-black text-[#0f2b46] hover:bg-slate-50">تحديث الفحص</Button>
                          {(r.status === 'PENDING' || r.status === 'REJECTED') && (
                            <Button disabled={busy || !r.ready || gateBlocked} onClick={() => decideGraduation(r, 'APPROVE')} className="bg-emerald-600 font-black text-white hover:bg-emerald-700">{busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="ml-2 h-4 w-4" />} اعتماد الطلب</Button>
                          )}
                          {(r.status === 'PENDING' || r.status === 'APPROVED') && (
                            <Button disabled={busy || gateBlocked} variant="outline" onClick={() => decideGraduation(r, 'REJECT')} className="border-red-200 font-black text-red-600 hover:bg-red-50">{busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <XCircle className="ml-2 h-4 w-4" />} رفض</Button>
                          )}
                          {r.status === 'APPROVED' && (
                            <Button disabled={busy} onClick={() => issueForRequest(r)} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">{busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Award className="ml-2 h-4 w-4" />} إصدار الشهادة</Button>
                          )}
                        </div>
                        <div className="space-y-2 rounded-xl border border-dashed border-[#0f2b46]/15 p-3">
                          <p className="text-xs font-black text-[#0f2b46]">مصادقة نتيجة الفصل — قائمة الشروط من الخادم</p>
                          <div className="flex flex-wrap gap-2">
                            {[1, 2].map((s) => (
                              <Button key={s} variant="outline" disabled={busy} onClick={() => loadSemesterCheck(r, s)} className="border-[#0f2b46]/20 font-black text-[#0f2b46] hover:bg-slate-50">شروط الفصل {s === 1 ? 'الأول' : 'الثاني'}</Button>
                            ))}
                          </div>
                          {[1, 2].map((s) => {
                            const chk = semesterChecks[`${r.enrollmentId}:${s}`]
                            if (!chk || (!chk.loading && !chk.blockers && !chk.error)) return null
                            const canDecide = chk.canApprove === true
                            return (
                              <div key={s} className="space-y-2 rounded-xl bg-slate-50 p-3 text-xs font-bold leading-6 text-slate-700">
                                <p className="font-black text-[#0f2b46]">الفصل {s === 1 ? 'الأول' : 'الثاني'}</p>
                                {chk.loading ? (
                                  <p>جارٍ فحص الشروط…</p>
                                ) : chk.error ? (
                                  <p className="text-red-700">{chk.error}</p>
                                ) : (
                                  <>
                                    {chk.flexibleRecommendationRequired && <p>توصية المشرف على نسخة النتيجة: {chk.recommendation ? `مستلمة (${new Date(chk.recommendation.recommendedAt).toLocaleDateString('ar-EG')})${chk.recommendation.note ? ' — ' + chk.recommendation.note : ''}` : 'مفقودة أو لم تعد مطابقة للنتيجة'}</p>}
                                    {!chk.approvalActive && <p className="text-amber-700">اعتماد نتيجة الفصل النهائي غير مفعّل بعد — يُفعَّل بعد اكتمال حساب معدلات الفصول ودورة حياة الفصل (المرحلتان 3 و4)، والخادم يرفض أي اعتماد حتى ذلك الحين ولو باستدعاء مباشر.</p>}
                                    {chk.blockers && chk.blockers.length > 0 ? (
                                      <ul className="list-inside list-disc space-y-1">
                                        {chk.blockers.map((b, i) => <li key={i}>{SEMESTER_BLOCKER_LABELS[b.code] || b.code} — {b.count}</li>)}
                                      </ul>
                                    ) : (
                                      <p className="text-emerald-700">كل شروط الدرجات مكتملة في هذا الفصل.</p>
                                    )}
                                    {chk.hasApproval && <p>يوجد اعتماد نتيجة محفوظ لهذا الفصل.</p>}
                                    {chk.decisionSummary && !chk.hasApproval && (
                                      <div className="rounded-lg border border-[#0f2b46]/10 bg-white p-2">
                                        <p className="font-black text-[#0f2b46]">قرار الطالب وحق الإغلاق — من سجل القرار على الخادم</p>
                                        {chk.decisionSummary.closure.allowed && chk.decisionSummary.closure.source === 'STUDENT' && (
                                          <>
                                            <p className="text-emerald-700">
                                              الطالب رفع نتيجته للاعتماد{chk.decisionSummary.decision?.raisedAt ? ` بتاريخ ${new Date(chk.decisionSummary.decision.raisedAt).toLocaleDateString('ar-EG')}` : ''}
                                              {chk.decisionSummary.decision?.scoreAtRaise != null ? ` — نتيجته وقت الرفع ${chk.decisionSummary.decision.scoreAtRaise}` : ''}.
                                            </p>
                                            {(() => {
                                              const live = chk.averages?.semesters.find((x) => x.semester === s)?.average
                                              const atRaise = chk.decisionSummary?.decision?.scoreAtRaise
                                              return live != null && atRaise != null && Math.abs(live - atRaise) > 0.05 ? (
                                                <p className="text-amber-700">تنبيه: درجات الطالب تغيّرت منذ الرفع — المعدل الحالي من الخادم ({live}) هو ما سيُعتمد، لا رقم الرفع القديم.</p>
                                              ) : null
                                            })()}
                                          </>
                                        )}
                                        {chk.decisionSummary.closure.allowed && chk.decisionSummary.closure.source === 'DEADLINE' && (
                                          <p className="text-emerald-700">انتهت فترة هذا الفصل — الاعتماد متاح بقوة انتهاء المهلة حتى دون طلب من الطالب.</p>
                                        )}
                                        {!chk.decisionSummary.closure.allowed && chk.decisionSummary.closure.reason === 'AWAITING_STUDENT' && (
                                          <p className="text-amber-700">بانتظار قرار الطالب: فترة الفصل مفتوحة{chk.decisionSummary.periodEndAt ? ` (تنتهي ${new Date(chk.decisionSummary.periodEndAt).toLocaleDateString('ar-EG')})` : ''} والطالب لم يرفع نتيجته — لا يمكن الاعتماد قبل رفعه أو انتهاء الفترة، والخادم يرفض أي محاولة.</p>
                                        )}
                                        {!chk.decisionSummary.closure.allowed && chk.decisionSummary.closure.reason === 'INTENT_NOT_MATURE' && (
                                          <p className="text-amber-700">الطالب طلب الإنهاء المبكر — الطلب لم ينضج بعد: بانتظار اكتمال تصحيح امتحان الفصل والدرجات المعلّقة.</p>
                                        )}
                                        {!chk.decisionSummary.closure.allowed && chk.decisionSummary.closure.reason === 'WITHDRAWN' && (
                                          <p className="text-amber-700">الطالب سحب طلب الرفع — الاعتماد عند انتهاء فترة الفصل أو بطلب جديد منه.</p>
                                        )}
                                      </div>
                                    )}
                                    {chk.averages && (
                                      <p className="font-bold text-[#0f2b46]">
                                        معدلات الفصول من الخادم:{' '}
                                        {chk.averages.semesters.map((s) => `الفصل ${s.semester}: ${s.average === null ? 'غير متاح بعد' : `${s.average} (${s.passed ? 'ناجح' : 'غير ناجح'}${s.complete ? '' : ' — غير مكتمل'})`}`).join(' · ')}
                                        {' · '}المعدل النهائي المركّب: {chk.averages.composedFinal === null ? 'غير متاح بعد' : chk.averages.composedFinal}
                                      </p>
                                    )}
                                    {chk.standing && (
                                      <div className="space-y-1 rounded-lg border border-[#0f2b46]/10 bg-white p-2">
                                        <p className="font-black text-[#0f2b46]">كشف وضع الطالب في هذا الفصل — وقائع التقديم والمواعيد من الخادم</p>
                                        <p>
                                          حالة التسجيل: {{ ACTIVE: 'نشط', EXPIRED: 'منتهية المدة', COMPLETED: 'مكتمل', CERTIFIED: 'شهادة صادرة', SUPERVISOR_ASSIGNED: 'مفعّل دراسيًا', THESIS: 'بحث التخرج' }[chk.standing.enrollment.status] || chk.standing.enrollment.status}
                                          {chk.standing.enrollment.deadlineAt && (
                                            <> · مهلة الدراسة {chk.standing.enrollment.periodEnded ? `انتهت بتاريخ ${new Date(chk.standing.enrollment.deadlineAt).toLocaleDateString('ar-EG')}` : `تنتهي ${new Date(chk.standing.enrollment.deadlineAt).toLocaleDateString('ar-EG')} (باقي ${chk.standing.enrollment.daysLeft} يوم)`}</>
                                          )}
                                        </p>
                                        <p>
                                          الوحدات: قُدّمت وصُحّحت {chk.standing.units.graded} من {chk.standing.units.scorable} وحدة لها امتحان جاهز (مجموع وحدات الفصل {chk.standing.units.total}).
                                          {chk.standing.units.missingTitles.length > 0 && <> الوحدات التي لم تُقدَّم: {chk.standing.units.missingTitles.join('، ')}.</>}
                                          {chk.standing.units.rows.some((u) => u.windowEnded != null) && <> نوافذ الوحدات: انتهى وقت {chk.standing.units.rows.filter((u) => u.windowEnded).length} من {chk.standing.units.rows.filter((u) => u.windowEnded != null).length} وحدة.</>}
                                        </p>
                                        {chk.standing.programExams.rows.length > 0 ? (
                                          <p>
                                            امتحان الفصل: {chk.standing.programExams.rows.map((x) => x.status !== 'READY' ? `«${x.title}» غير جاهز بعد (${x.status})` : x.sat ? `«${x.title}» قُدّم${x.bestScore != null ? ` — أفضل درجة ${x.bestScore}` : ''}${x.passed ? ' (ناجح)' : ''}` : `«${x.title}» لم يُقدَّم بعد`).join(' · ')}
                                            {chk.standing.semesterPeriod.endAt && <> · نهاية فترة الفصل {new Date(chk.standing.semesterPeriod.endAt).toLocaleDateString('ar-EG')} ({chk.standing.semesterPeriod.ended ? 'انتهت' : 'لم تنتهِ بعد'})</>}
                                          </p>
                                        ) : (
                                          <p>امتحان الفصل: لا يوجد امتحان فصل محفوظ لهذا الفصل.</p>
                                        )}
                                        {chk.standing.assignments.total > 0 && (
                                          <p>الواجبات: سُلّم {chk.standing.assignments.submitted} من {chk.standing.assignments.total}{chk.standing.assignments.missingTitles.length > 0 ? ` · لم تُسلَّم: ${chk.standing.assignments.missingTitles.join('، ')}` : ''}</p>
                                        )}
                                        <p className="font-black text-[#0f2b46]">
                                          شو ضايل عليه في هذا الفصل:{' '}
                                          {[
                                            ...chk.standing.units.missingTitles.map((t) => `وحدة «${t}»`),
                                            ...chk.standing.programExams.rows.filter((x) => x.status === 'READY' && !x.sat).map((x) => `امتحان الفصل «${x.title}»`),
                                            ...chk.standing.assignments.missingTitles.map((t) => `واجب «${t}»`),
                                          ].join('، ') || 'لا شيء — كل متطلبات التقديم في هذا الفصل مكتملة'}
                                        </p>
                                      </div>
                                    )}
                                    {chk.gradeApprovals && chk.gradeApprovals.length > 0 && (
                                      <p>الدرجات المعتمدة رسميًا: {chk.gradeApprovals.map((g) => `${g.targetType === 'UNIT_EXAM' ? 'وحدة' : 'امتحان فصل'} (${g.score})`).join('، ')}</p>
                                    )}
                                    {chk.snapshot && (
                                      <p className="text-[11px] text-slate-500">لقطة القواعد المجمّدة: محفوظة ({chk.snapshot.basis === 'ENROLLMENT' ? 'منذ الالتحاق' : 'استُكملت عند أول احتساب'}) — المعدلات محسوبة من قواعد الطالب المجمّدة، لا من إعدادات البرنامج الحالية.</p>
                                    )}
                                    <Button disabled={!canDecide || busy} onClick={() => decideSemester(r, s)} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c] disabled:opacity-40">اعتماد نتيجة الفصل</Button>
                                    {!canDecide && <p className="text-[11px] text-slate-500">زر الاعتماد معطّل بصريًا ووظيفيًا حتى اكتمال كل الشروط وتفعيل الاعتماد.</p>}
                                  </>
                                )}
                              </div>
                            )
                          })}
                        </div>
                        </div>
                        )}
                      </div>
                    )
                    }
                    return (
                      <div className="space-y-4">
                        {decisionQueue.length > 0 && (
                          <div className="space-y-2">
                            <p className="text-xs font-black text-emerald-700">جاهزة لقرار الإدارة ({decisionQueue.length}) — استوفت الشروط، وبانتظار مصادقتك</p>
                            <div className="grid gap-3 lg:grid-cols-2">{decisionQueue.map((r) => renderRequestCard(r))}</div>
                          </div>
                        )}
                        {inProgress.length > 0 && (
                          <div className="space-y-2">
                            <p className="text-xs font-black text-slate-500">قيد الاستكمال ({inProgress.length}) — سجلات حية تُحدَّث تلقائيًا مع كل حدث أكاديمي أو مالي، وليست قرارات بانتظارك</p>
                            <div className="grid gap-3 lg:grid-cols-2">{inProgress.map((r) => renderRequestCard(r))}</div>
                          </div>
                        )}
                      </div>
                    )
                  })()}
                <div className="grid gap-3 lg:grid-cols-2">
                  {readyCandidates.filter((c) => !gradRequests.some((r) => r.status !== 'ISSUED' && ((r.admissionId && r.admissionId === c.id) || (c.userId && r.userId === c.userId && c.programId && r.programId === c.programId)))).map((c) => (
                    <div key={`orphan-${c.id}`} className="space-y-3 rounded-xl border border-dashed border-[#c9a227]/60 p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h5 className="text-sm font-black text-[#0f2b46]">{c.fullName}</h5>
                          <p className="text-xs font-bold text-slate-500">{c.program}</p>
                        </div>
                        <Badge className="bg-slate-100 text-slate-600">لا توجد معاملة بعد</Badge>
                      </div>
                      <p className="text-[11px] font-bold leading-5 text-slate-500">هذا الطالب جاهز بحسب الفحص الحي، لكن لا توجد له معاملة تخرج محفوظة. أنشئ المعاملة أولًا لتوثيق الفحص والمصادقة.</p>
                      <Button disabled={busy} variant="outline" onClick={() => registerGraduationForCandidate(c)} className="border-[#c9a227] font-black text-[#a8841a]">{busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Plus className="ml-2 h-4 w-4" />} إنشاء معاملة التخرج</Button>
                    </div>
                  ))}
                </div>
                </>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-2 rounded-2xl border border-[#0f2b46]/10 bg-white p-2 sm:grid-cols-3">
        {[
          ['READY', 'جاهزة للإصدار', readyCandidates.length, CheckCircle2] as const,
          ['BLOCKED', 'ممنوعة حالياً', blockedCandidates.length, XCircle] as const,
         ].map(([key, label, count, Icon]) => (
          <button key={key} type="button" onClick={() => setSection(key)} className={`rounded-xl px-3 py-3 text-right text-xs font-black transition ${section === key ? 'bg-[#0f2b46] text-[#f5f0e1]' : 'bg-slate-50 text-[#0f2b46] hover:bg-slate-100'}`}>
            <span className="flex items-center justify-between gap-2"><span className="inline-flex items-center gap-2"><Icon className="h-4 w-4" />{label}</span><Badge className={section === key ? 'bg-white/15 text-white' : 'bg-[#c9a227]/15 text-[#a8841a]'}>{count}</Badge></span>
          </button>
        ))}
      </div>

      <AdminListToolbar
        search={certSearch}
        onSearchChange={(v) => { setCertSearch(v); setCertPage(1) }}
        searchPlaceholder="ابحث بالاسم أو الرقم التسلسلي أو البرنامج..."
        pageSize={certPageSize}
        onPageSizeChange={(v) => { setCertPageSize(v); setCertPage(1) }}
        total={section === 'ISSUED' ? certTotal : (section === 'READY' ? readyCandidates.length : blockedCandidates.length)}
        filtered={section === 'ISSUED' ? certTotal : (section === 'READY' ? readyCandidates.length : blockedCandidates.length)}
        label={section === 'ISSUED' ? 'شهادة' : 'طلب'}
      />

      {section === 'READY' && (
        candidatesLoading ? <div className="flex h-32 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-[#c9a227]" /></div> : readyCandidates.length === 0 ? (
          <Card className="border-[#0f2b46]/10"><CardContent className="p-10 text-center text-sm text-slate-400">لا توجد طلبات جاهزة للإصدار حالياً.</CardContent></Card>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {readyCandidates.map((c) => (
              <Card key={c.id} className="w-full min-w-0 overflow-hidden border-emerald-200 bg-white">
                <button type="button" aria-expanded={expandedCandidateId === c.id} onClick={() => setExpandedCandidateId((previous) => previous === c.id ? null : c.id)} className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 p-3 text-right">
                  <span className="min-w-0 flex-1"><span className="block break-words text-sm font-black text-[#0f2b46]">{c.fullName}</span><span className="block break-words text-xs font-bold text-slate-500">{c.program}</span></span>
                  <Badge className="bg-emerald-100 text-emerald-700">جاهز</Badge>
                </button>
                {expandedCandidateId === c.id && (
                <CardContent className="min-w-0 space-y-3 border-t p-3 sm:p-4 [overflow-wrap:anywhere]">
                  <div className="flex items-start justify-between gap-3"><div><h4 className="text-sm font-black text-[#0f2b46]">{c.fullName}</h4><p className="text-xs font-bold text-slate-500">{c.program}</p><p className="mt-1 font-mono text-[10px] text-slate-400" dir="ltr">{c.reference}</p></div><Badge className="bg-emerald-100 text-emerald-700">جاهز</Badge></div>
                  <div className="grid gap-2 rounded-xl bg-emerald-50 p-3 text-xs font-bold text-emerald-900 sm:grid-cols-2"><span>النتيجة: {c.eligibility.gradeLabel || 'جاهز أكاديمياً'}</span><span>الرسوم: {c.payments.tuitionPaid}$ / {c.payments.tuitionTotal}$</span></div>
                  <Button disabled={busy} onClick={() => issueCandidate(c)} className="w-full bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">{busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Award className="ml-2 h-4 w-4" />} إصدار الشهادة</Button>
                </CardContent>
                )}
              </Card>
            ))}
          </div>
        )
      )}

      {section === 'BLOCKED' && (
        candidatesLoading ? <div className="flex h-32 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-[#c9a227]" /></div> : blockedCandidates.length === 0 ? (
          <Card className="border-[#0f2b46]/10"><CardContent className="p-10 text-center text-sm text-slate-400">لا توجد طلبات ممنوعة حالياً.</CardContent></Card>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {blockedCandidates.map((c) => (
              <Card key={c.id} className="w-full min-w-0 overflow-hidden border-red-100 bg-white">
                <button type="button" aria-expanded={expandedCandidateId === c.id} onClick={() => setExpandedCandidateId((previous) => previous === c.id ? null : c.id)} className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 p-3 text-right">
                  <span className="min-w-0 flex-1"><span className="block break-words text-sm font-black text-[#0f2b46]">{c.fullName}</span><span className="block break-words text-xs font-bold text-slate-500">{c.program}</span></span>
                  <Badge className="bg-red-100 text-red-700">غير جاهز</Badge>
                </button>
                {expandedCandidateId === c.id && (
                <CardContent className="min-w-0 space-y-3 border-t p-3 sm:p-4 [overflow-wrap:anywhere]">
                  <div className="flex items-start justify-between gap-3"><div><h4 className="text-sm font-black text-[#0f2b46]">{c.fullName}</h4><p className="text-xs font-bold text-slate-500">{c.program}</p><p className="mt-1 font-mono text-[10px] text-slate-400" dir="ltr">{c.reference}</p></div><Badge className="bg-red-100 text-red-700">ممنوع</Badge></div>
                  <div className="rounded-xl bg-red-50 p-3 text-xs font-bold leading-6 text-red-900"><p className="mb-1 font-black">سبب المنع:</p><ul className="list-inside list-disc space-y-1">{c.missing.slice(0, 6).map((m, i) => <li key={i}>{m}</li>)}</ul></div>
                  {c.eligibility?.ok && (!c.payments.tuitionOk || c.payments.nonTuitionUnpaid > 0) ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                      <Label className="text-[11px] font-black text-amber-900">سبب التجاوز المالي *</Label>
                      <Textarea
                        rows={2}
                        value={financialOverrideReasons[c.id] || ''}
                        onChange={(e) => setFinancialOverrideReasons((prev) => ({ ...prev, [c.id]: e.target.value }))}
                        placeholder="مثال: منحة إدارية خاصة أو قرار تأجيل سداد موثق"
                        className="mt-2 bg-white text-xs font-bold leading-6"
                      />
                      <Button disabled={busy} onClick={() => issueWithFinancialOverride(c)} className="mt-2 w-full bg-amber-600 font-black text-white hover:bg-amber-700">
                        {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Award className="ml-2 h-4 w-4" />} إصدار بتجاوز مالي
                      </Button>
                      <p className="mt-2 text-[10px] font-bold leading-5 text-amber-900">يسمح هذا الزر بتجاوز المنع المالي فقط. لا يسمح بتجاوز الرسوب أو نقص المناقشة أو نقص التقييمات.</p>
                    </div>
                  ) : (
                    <p className="text-[11px] font-bold text-slate-500">لا يمكن الإصدار هنا لأن شروط النجاح الأكاديمي غير مكتملة. التجاوز المالي لا يتجاوز الرسوب أو نقص التقييمات.</p>
                  )}
                </CardContent>
                )}
              </Card>
            ))}
          </div>
        )
      )}
      </>
      )}

      {certificatePhase === 'COMPLETED' && (
        <AdminListToolbar
          search={certSearch}
          onSearchChange={(v) => { setCertSearch(v); setCertPage(1) }}
          searchPlaceholder="ابحث باسم صاحب الشهادة أو البرنامج أو الرقم التسلسلي..."
          pageSize={certPageSize}
          onPageSizeChange={(v) => { setCertPageSize(v); setCertPage(1) }}
          total={certTotal}
          filtered={certTotal}
          label="شهادة مكتملة"
        />
      )}

      {certificatePhase === 'COMPLETED' && (
        certTotal === 0 && !certSearch ? (
          <Card className="border-[#0f2b46]/10"><CardContent className="p-10 text-center text-sm text-slate-400">لا توجد شهادات صادرة بعد — تصدرها الإدارة بعد اكتمال النجاح الأكاديمي وسداد الرسوم.</CardContent></Card>
        ) : certs.length === 0 ? (
          <Card className="border-[#0f2b46]/10"><CardContent className="p-10 text-center text-sm text-slate-400">لا توجد شهادات مطابقة للبحث الحالي.</CardContent></Card>
        ) : (
          <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {pagedCerts.map((c) => (
              <Card key={c.serial} className={`w-full min-w-0 overflow-hidden bg-white ${expandedCertificateId === c.serial ? 'sm:col-span-2 lg:col-span-3' : ''} ${c.valid === false ? 'border-red-200' : 'border-[#c9a227]/30'}`}>
                <button type="button" aria-expanded={expandedCertificateId === c.serial} onClick={() => setExpandedCertificateId((previous) => previous === c.serial ? null : c.serial)} className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 p-3 text-right">
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-black text-[#0f2b46]">{c.holderName}</span>
                    <span className="block break-words text-xs font-bold text-slate-500">{c.program}</span>
                  </span>
                  <Badge className={c.valid === false ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'}>{c.valid === false ? 'ملغاة' : 'مكتملة'}</Badge>
                </button>
                {expandedCertificateId === c.serial && (
                <CardContent className="min-w-0 border-t p-3 sm:p-4 [overflow-wrap:anywhere]">
                  <div className="flex items-start justify-between"><Award className={`h-5 w-5 ${c.valid === false ? 'text-red-500' : 'text-[#a8841a]'}`} /><span className="font-mono text-[10px] text-slate-400" dir="ltr">{c.serial}</span></div>
                  <h4 className="mt-2 text-xs font-black text-[#0f2b46]">{c.holderName}</h4>
                  <p className="mt-0.5 line-clamp-1 text-[11px] font-bold text-slate-500">{c.program}</p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {c.valid === false && <Badge className="bg-red-100 text-red-700">ملغاة {c.revokedAt ? new Date(c.revokedAt).toLocaleDateString('ar') : ''}</Badge>}
                    {!c.holderNameEn && <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-700">الاسم الإنجليزي ناقص</Badge>}
                  </div>
                  {c.revokedReason && <p className="mt-1 line-clamp-2 text-[10px] font-bold text-red-600">سبب الإلغاء: {c.revokedReason}</p>}
                  <div className="mt-3 grid gap-2">
                    <Button size="sm" variant="outline" className="w-full border-[#c9a227] font-bold text-[#a8841a]" onClick={() => { setSelected(c); setOpen(true) }}><FileDown className="ml-1 h-3.5 w-3.5" /> عرض / طباعة</Button>
                    {!c.legacy && !c.comprehensiveExamId && c.type !== 'COMPREHENSIVE_EXAM' && (
                    <Button size="sm" variant="outline" disabled={busy} className="w-full border-slate-200 font-bold text-[#0f2b46]" onClick={() => editCertificateHolderName(c)}>تعديل الاسم</Button>
                    )}
                    <Button size="sm" variant="outline" disabled={busy} className="w-full border-slate-200 font-bold text-[#0f2b46]" onClick={() => editCertificateEnglishFields(c)}>تعديل الحقول الإنجليزية</Button>
                    {c.valid !== false && !c.revokedAt ? (
                      <Button size="sm" variant="outline" disabled={busy} className="w-full border-red-200 font-bold text-red-600" onClick={() => changeCertificateValidity(c)}><XCircle className="ml-1 h-3.5 w-3.5" /> إلغاء الشهادة</Button>
                    ) : c.restoreBlockedReason === null ? (
                      <Button size="sm" variant="outline" disabled={busy} className="w-full border-emerald-200 font-bold text-emerald-700" onClick={() => changeCertificateValidity(c, true)}>إلغاء قرار الإلغاء وإعادة اعتماد الشهادة</Button>
                    ) : c.restoreBlockedReason ? (
                      <p className="text-xs text-slate-600">{c.restoreBlockedReason}</p>
                    ) : null}
                  </div>
                  {!c.legacy && !c.comprehensiveExamId && (c.type === 'PROGRAM_COMPLETION' || c.type === 'ACCREDITATION') && (
                    <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-black">
                        <span>رفع شهادة جاهزة وختم QR والرقم</span>
                        <span className="font-bold text-slate-500">الرقم: <span dir="ltr">{c.serial}</span></span>
                        {c.stampedFileKey ? <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">ملف مختوم</Badge> : <Badge variant="outline">بلا ملف مختوم</Badge>}
                      </div>
                      <p className="rounded-xl border border-emerald-100 bg-emerald-50 p-2 text-[11px] font-bold leading-5 text-emerald-900">
                        الشهادة الأصلية لا يُعاد رسمها. يتم فقط إضافة QR والرقم التسلسلي فوق الملف كما رفعته.
                      </p>
                      <Input type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => {
                        const oldUrl = certUploadPreviewUrlBySerial[c.serial]
                        if (oldUrl?.startsWith('blob:')) URL.revokeObjectURL(oldUrl)
                        setCertUploadPreviewUrlBySerial((prev) => ({ ...prev, [c.serial]: null }))
                        setCertUploadDirectBySerial((prev) => ({ ...prev, [c.serial]: undefined }))
                        const file = e.target.files?.[0] || null
                        const oldBackdrop = certUploadBackdropUrlBySerial[c.serial]
                        if (oldBackdrop) URL.revokeObjectURL(oldBackdrop)
                        setCertUploadBackdropUrlBySerial((prev) => ({ ...prev, [c.serial]: file && file.type.startsWith('image/') ? URL.createObjectURL(file) : null }))
                        const currentSnapshot = regularCertificateSnapshot(c)
                        if (certDraftSnapshotBySerial[c.serial] !== currentSnapshot) {
                          setCertUploadStampLayoutBySerial((prev) => { const next = { ...prev }; delete next[c.serial]; return next })
                        }
                        setCertDraftSnapshotBySerial((prev) => ({ ...prev, [c.serial]: currentSnapshot }))
                        e.target.value = '' // permit deliberately reselecting the same file after a conflict
                        setCertUploadFileBySerial((prev) => ({ ...prev, [c.serial]: file }))
                      }} />
                      {certUploadFileBySerial[c.serial] && <p className="text-[11px] text-slate-500">{certUploadFileBySerial[c.serial]?.name}</p>}
                      <CertificateStampEditor
                        layout={regularCertStampLayout(c)}
                        onLayoutChange={(next) => {
                          setCertDraftSnapshotBySerial((prev) => ({ ...prev, [c.serial]: prev[c.serial] ?? regularCertificateSnapshot(c) }))
                          setCertUploadStampLayoutBySerial((prev) => ({ ...prev, [c.serial]: next }))
                        }}
                        fields={['qr', 'serial']}
                        fieldTexts={{ qr: 'QR', serial: c.serial }}
                        backdropUrl={certUploadBackdropUrlBySerial[c.serial] || null}
                        backdropEmptyText={c.uploadedFileKey
                          ? 'الملف الأصلي PDF — اضبط المواضع هنا ثم اضغط معاينة لرؤية النتيجة تحت المحرر مباشرة.'
                          : 'ارفع صورة للشهادة لعرضها هنا مباشرة، أو استخدم هذه المساحة لضبط الموضع ثم اضغط معاينة عند رفع PDF.'}
                        selectedField={regularCertSelectedStampField(c)}
                        onSelectedFieldChange={(field) => setCertUploadSelectedStampFieldBySerial((prev) => ({ ...prev, [c.serial]: field }))}
                        hint="اسحب أي عنصر لتحريكه، واسحب المقبض الذهبي الصغير لتكبيره أو تصغيره."
                      />
                      {certUploadPreviewUrlBySerial[c.serial] && (
                        <div className="space-y-1">
                          <Label className="text-[11px] font-black text-slate-600">معاينة بالمواضع الحالية — لم تُحفظ بعد</Label>
                          <iframe title="معاينة الشهادة المختومة" src={certUploadPreviewUrlBySerial[c.serial] || ''} className="h-96 w-full rounded-xl border border-slate-200 bg-white" />
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" onClick={() => previewRegularCertFile(c)} disabled={Boolean(certUploadBusy)}>
                          {certUploadBusy === `cert-preview-${c.serial}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} معاينة
                        </Button>
                        <Button size="sm" onClick={() => uploadRegularCertFile(c)} disabled={Boolean(certUploadBusy)}>
                          {certUploadBusy === `cert-upload-${c.serial}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} حفظ المختوم
                        </Button>
                        {c.id && c.type === 'PROGRAM_COMPLETION' && c.valid !== false && !c.revokedAt && c.uploadedFileKey && c.stampedFileKey && <CertificateStudentNotifyButton certificateId={c.id} source="regular" disabled={Boolean(certUploadBusy)} />}
                      </div>
                      {c.type === 'ACCREDITATION' && (
                        <div className="space-y-2 rounded-lg border border-[#c9a227]/40 bg-white p-2">
                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-black">
                            <span>{c.agent?.accreditationType === 'TRAINER' ? 'رفع كارنيه المدرّب' : 'رفع كارنيه مستشار'}</span>
                            {c.consultantCardFileKey
                              ? <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">كارنيه مرفوع{c.consultantCardFileName ? `: ${c.consultantCardFileName}` : ''}</Badge>
                              : <Badge variant="outline">بلا كارنيه</Badge>}
                          </div>
                          <Input type="file" aria-label={c.agent?.accreditationType === 'TRAINER' ? 'اختر ملف كارنيه المدرّب' : 'اختر ملف كارنيه المستشار'} accept="application/pdf,image/png,image/jpeg" disabled={Boolean(consultantCardBusy || loading)} onChange={(e) => {
                            const file = e.currentTarget.files?.[0]
                            if (!file) return
                            // A later row refresh must not update the selected file's snapshot.
                            setConsultantCardDrafts((prev) => ({
                              ...prev, [c.serial]: { file, expectedCardFileKey: c.consultantCardFileKey ?? null },
                            }))
                            e.currentTarget.value = ''
                          }} />
                          {consultantCardDrafts[c.serial] && (
                            <p className="text-[11px] text-slate-500">
                              {consultantCardDrafts[c.serial]?.file.name}
                              {consultantCardDrafts[c.serial]?.expectedCardFileKey !== (c.consultantCardFileKey ?? null) && (
                                <span role="status" className="block text-amber-800">تغيّر الكارنيه. اختر الملف من جديد.</span>
                              )}
                            </p>
                          )}
                          <div className="flex flex-wrap gap-2">
                            <Button size="sm" onClick={() => uploadConsultantCard(c)} disabled={Boolean(
                              consultantCardBusy || loading || !consultantCardDrafts[c.serial]
                              || consultantCardDrafts[c.serial]?.expectedCardFileKey !== (c.consultantCardFileKey ?? null)
                            )}>
                              {consultantCardBusy === c.serial ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} رفع الكارنيه
                            </Button>
                            {c.id && c.consultantCardFileKey && (
                              <Button size="sm" variant="outline" asChild>
                                <a href={`/api/admin/certificates/${c.id}/consultant-card`} target="_blank" rel="noreferrer">معاينة الكارنيه</a>
                              </Button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </CardContent>
                )}
              </Card>
            ))}
          </div>
        )
      )}
      {certificatePhase === 'COMPLETED' && <AdminPager page={currentCertPage} pageSize={certPageSize} total={certTotal} onPageChange={setCertPage} label="شهادة" />}

      <Card className="border-[#0f2b46]/10 bg-white">
        <CardContent className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-black text-[#0f2b46]">قوالب الشهادات الرسمية</h4>
              <p className="text-xs font-bold text-slate-500">ارفع صورة الشهادة كما تريد ظهورها، والنظام يضيف فوقها رقم الشهادة وQR فقط.</p>
            </div>
            <Badge className="bg-[#c9a227]/15 text-[#a8841a]">{templates.length} قالب</Badge>
          </div>
          <div className="grid gap-3 rounded-2xl border border-slate-100 bg-slate-50 p-3 lg:grid-cols-4">
            <Input value={templateForm.name} placeholder="اسم القالب" onChange={(e) => setTemplateForm((p) => ({ ...p, name: e.target.value }))} className="font-bold" />
            <Select value={templateForm.certificateType} onValueChange={(v) => setTemplateForm((p) => ({ ...p, certificateType: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="PROGRAM_COMPLETION">شهادات البرامج</SelectItem>
                <SelectItem value="ACCREDITATION">شهادات الاعتماد</SelectItem>
                <SelectItem value="AGENCY">شهادات الوكالة</SelectItem>
              </SelectContent>
            </Select>
            <Input type="file" accept="image/png,image/jpeg" onChange={(e) => setTemplateFile(e.target.files?.[0] || null)} className="lg:col-span-1" />
            <Button type="button" onClick={uploadCertificateTemplate} disabled={templateBusy} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">
              {templateBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Upload className="ml-2 h-4 w-4" />} رفع القالب
            </Button>
          </div>
          {templates.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-center text-xs font-bold text-slate-500">لا توجد قوالب مرفوعة بعد. ستبقى نافذة الشهادة تستخدم القالب الافتراضي.</div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {templates.map((t) => (
                <div key={t.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-black text-[#0f2b46]">{t.name}</p>
                      <p className="mt-1 font-mono text-[10px] text-slate-400" dir="ltr">{t.fileName}</p>
                      <Badge className={t.active ? 'mt-2 bg-emerald-100 text-emerald-700' : 'mt-2 bg-slate-200 text-slate-600'}>{t.active ? 'نشط' : 'معطل'}</Badge>
                    </div>
                    <img src={t.imageUrl} alt={t.name} className="h-16 w-24 rounded-lg border border-slate-200 object-cover" />
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button asChild type="button" size="sm" variant="outline" className="h-8 text-xs font-bold"><a href={t.imageUrl} target="_blank" rel="noreferrer"><Eye className="ml-1 h-3.5 w-3.5" /> معاينة</a></Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => updateCertificateTemplate(t, { active: !t.active })} disabled={templateBusy} className="h-8 text-xs font-bold">{t.active ? 'تعطيل' : 'تفعيل'}</Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => setTemplatePendingDelete(t)} disabled={templateBusy} className="h-8 text-xs font-bold text-red-600"><Trash2 className="ml-1 h-3.5 w-3.5" /> حذف</Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {selectedTemplate && (
            <div className="rounded-2xl border border-[#0f2b46]/10 bg-[#f8f5ed] p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h5 className="text-sm font-black text-[#0f2b46]">محرر أماكن الحقول على القالب</h5>
                  <p className="text-[11px] font-bold text-slate-500">اختر القالب، ثم اسحب QR أو الرقم التسلسلي فوق الصورة إلى مكانه الصحيح. بعد الضبط اضغط حفظ التخطيط.</p>
                </div>
                <Button type="button" onClick={() => saveTemplateLayout(selectedTemplate)} disabled={templateBusy} className="bg-[#c9a227] font-black text-[#0f2b46] hover:bg-[#e0b83a]">
                  {templateBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Settings2 className="ml-2 h-4 w-4" />} حفظ تخطيط القالب
                </Button>
              </div>
              <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label className="text-[11px] font-black text-slate-600">القالب الذي يتم ضبطه</Label>
                    <Select value={selectedTemplate.id} onValueChange={(v) => setSelectedTemplateId(v)}>
                      <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {templates.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-[11px] font-black text-slate-600">العنصر المحدد</Label>
                    <Select value={selectedTemplateField} onValueChange={setSelectedTemplateField}>
                      <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {Object.keys(TEMPLATE_FIELD_LABELS).map((key) => <SelectItem key={key} value={key}>{TEMPLATE_FIELD_LABELS[key]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button type="button" variant="outline" className="w-full bg-white text-xs font-black" onClick={() => patchTemplateLayout(selectedTemplate, selectedTemplateField, { visible: selectedLayout[selectedTemplateField]?.visible === false })}>
                    {selectedLayout[selectedTemplateField]?.visible === false ? 'إظهار العنصر' : 'إخفاء العنصر'}
                  </Button>
                  {TEMPLATE_TEXT_FIELDS.includes(selectedTemplateField) && (
                    <div className="grid grid-cols-2 gap-2 rounded-xl bg-white p-3">
                      <div className="space-y-1"><Label className="text-[10px] font-bold">حجم الخط</Label><Input type="number" step="0.1" min="0.5" max="8" value={selectedLayout[selectedTemplateField]?.fontSize ?? 2} onChange={(e) => patchTemplateLayout(selectedTemplate, selectedTemplateField, { fontSize: Number(e.target.value || 2) })} /></div>
                      <div className="space-y-1"><Label className="text-[10px] font-bold">العرض %</Label><Input type="number" min="6" max="95" value={selectedLayout[selectedTemplateField]?.width ?? 50} onChange={(e) => patchTemplateLayout(selectedTemplate, selectedTemplateField, { width: Number(e.target.value || 50) })} /></div>
                      <div className="space-y-1"><Label className="text-[10px] font-bold">اللون</Label><Input type="color" value={selectedLayout[selectedTemplateField]?.color || '#0f2b46'} onChange={(e) => patchTemplateLayout(selectedTemplate, selectedTemplateField, { color: e.target.value })} /></div>
                      <div className="space-y-1"><Label className="text-[10px] font-bold">اللغة</Label><Select value={selectedLayout[selectedTemplateField]?.lang || 'en'} onValueChange={(v) => patchTemplateLayout(selectedTemplate, selectedTemplateField, { lang: v, fontFamily: v === 'ar' ? TEMPLATE_ARABIC_FONTS[0] : TEMPLATE_LATIN_FONTS[0] })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="en">English</SelectItem><SelectItem value="ar">عربي</SelectItem></SelectContent></Select></div>
                      <div className="space-y-1"><Label className="text-[10px] font-bold">المحاذاة</Label><Select value={selectedLayout[selectedTemplateField]?.align || 'center'} onValueChange={(v) => patchTemplateLayout(selectedTemplate, selectedTemplateField, { align: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="left">Left</SelectItem><SelectItem value="center">Center</SelectItem><SelectItem value="right">Right</SelectItem></SelectContent></Select></div>
                      <div className="space-y-1"><Label className="text-[10px] font-bold">الخط</Label><Select value={selectedLayout[selectedTemplateField]?.fontFamily || 'Arial'} onValueChange={(v) => patchTemplateLayout(selectedTemplate, selectedTemplateField, { fontFamily: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(selectedLayout[selectedTemplateField]?.lang === 'ar' ? TEMPLATE_ARABIC_FONTS : TEMPLATE_LATIN_FONTS).map((font) => <SelectItem key={font} value={font}>{font}</SelectItem>)}</SelectContent></Select></div>
                    </div>
                  )}
                  <div className="rounded-xl border border-emerald-100 bg-white p-3 text-[11px] font-bold leading-5 text-emerald-900">
                    الصورة تُعرض بنسبة أبعادها الأصلية كما رُفعت. كل عنصر يمكن إظهاره أو إخفاؤه، والإنجليزي هو الافتراضي.
                  </div>
                  <div className="rounded-xl border border-amber-100 bg-amber-50 p-3 text-[11px] font-bold leading-5 text-amber-900">اسحب أي عنصر لتحريكه، واسحب المقبض الذهبي الصغير لتكبيره أو تصغيره.</div>
                </div>
                <div
                  ref={templateCanvasRef}
                  className="relative overflow-hidden rounded-2xl border border-[#0f2b46]/10 bg-white shadow-inner"
                  onPointerMove={(e) => {
                    if (!selectedTemplate) return
                    if (templateResizeRef.current) {
                      resizeTemplateField(selectedTemplate, e.clientX, e.clientY)
                      return
                    }
                    if (e.buttons !== 1) return
                    moveTemplateField(selectedTemplate, templateDragFieldRef.current || selectedTemplateField, e.clientX, e.clientY)
                  }}
                  onPointerDown={(e) => {
                    if (!selectedTemplate) return
                    templateDragFieldRef.current = selectedTemplateField
                    moveTemplateField(selectedTemplate, selectedTemplateField, e.clientX, e.clientY)
                  }}
                  onPointerUp={() => { templateDragFieldRef.current = null; templateResizeRef.current = null }}
                  onPointerLeave={() => { templateDragFieldRef.current = null; templateResizeRef.current = null }}
                >
                  <img src={selectedTemplate.imageUrl} alt={selectedTemplate.name} className="block h-auto w-full select-none" draggable={false} />
                  {Object.keys(TEMPLATE_FIELD_LABELS).map((field) => {
                    const cfg = selectedLayout[field]
                    if (cfg?.visible === false) return null
                    return (
                      <button
                        key={field}
                        type="button"
                        onPointerDown={(e) => {
                          e.stopPropagation()
                          templateDragFieldRef.current = field
                          setSelectedTemplateField(field)
                          if (selectedTemplate) moveTemplateField(selectedTemplate, field, e.clientX, e.clientY)
                        }}
                        style={designerFieldStyle(field)}
                        className="select-none touch-none"
                      >
                        {field === 'qr' ? 'QR' : sampleValues[field]}
                        <span
                          aria-hidden="true"
                          className="absolute -bottom-2 -left-2 h-5 w-5 cursor-nwse-resize rounded-full border-2 border-white bg-[#c9a227] shadow"
                          onPointerDown={(e) => {
                            e.stopPropagation()
                            setSelectedTemplateField(field)
                            templateResizeRef.current = {
                              field,
                              startX: e.clientX,
                              startY: e.clientY,
                              startSize: Number(selectedLayout[field]?.size ?? 12),
                              startWidth: Number(selectedLayout[field]?.width ?? 22),
                              startFontSize: Number(selectedLayout[field]?.fontSize ?? 1.2),
                            }
                          }}
                        />
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <CertificateDialog certificate={selected} open={open} onClose={() => setOpen(false)} />

      <Dialog open={!!templatePendingDelete} onOpenChange={(v) => !v && setTemplatePendingDelete(null)}>
        <DialogContent className="max-w-md rounded-[2rem] border border-red-100 bg-white p-0" dir="rtl">
          <div className="rounded-t-[2rem] bg-gradient-to-l from-red-700 to-[#0f2b46] px-5 py-5 text-[#f5f0e1]">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-lg font-black">
                <Trash2 className="h-5 w-5" /> حذف قالب الشهادة
              </DialogTitle>
              <DialogDescription className="text-xs font-bold leading-6 text-[#f5f0e1]/80">
                سيتم حذف القالب من لوحة القوالب ولن تستخدمه الشهادات الجديدة أو المعاينات القادمة.
              </DialogDescription>
            </DialogHeader>
          </div>
          <div className="space-y-4 p-5">
            <div className="rounded-2xl border border-red-100 bg-red-50 p-4 text-sm font-bold leading-7 text-red-900">
              هل تريد حذف قالب الشهادة
              <span className="mx-1 font-black">«{templatePendingDelete?.name || ''}»</span>
              ؟
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" onClick={() => setTemplatePendingDelete(null)} disabled={templateBusy} className="font-black">إلغاء</Button>
              <Button type="button" onClick={() => templatePendingDelete && deleteCertificateTemplate(templatePendingDelete)} disabled={templateBusy} className="bg-red-700 font-black text-white hover:bg-red-800">
                {templateBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Trash2 className="ml-2 h-4 w-4" />} نعم، احذف القالب
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={issueOpen} onOpenChange={setIssueOpen}>
        <DialogContent className="max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">إصدار شهادة جديدة</DialogTitle>
            <DialogDescription>يولد النظام الرقم التسلسلي ورمز QR تلقائياً</DialogDescription>
          </DialogHeader>
          <div className="space-y-3.5">
            <div className="space-y-1.5"><Label>اسم صاحب الشهادة *</Label>
              <Input value={form.holderName} onChange={(e) => setForm({ ...form, holderName: e.target.value })} /></div>
            <div className="space-y-1.5"><Label>البرنامج / نوع الاعتماد *</Label>
              <Input value={form.program} onChange={(e) => setForm({ ...form, program: e.target.value })}
                placeholder="مثال: الدبلوم المهني في إدارة الموارد البشرية" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label>الدرجة/التقدير</Label>
                <Input value={form.grade} onChange={(e) => setForm({ ...form, grade: e.target.value })} placeholder="مثال: 92% أو امتياز" /></div>
              <div className="space-y-1.5"><Label>الدولة</Label>
                <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} /></div>
            </div>
            <Button onClick={issue} disabled={busy || !form.holderName.trim() || !form.program.trim()}
              className="w-full bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
              {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Award className="ml-2 h-4 w-4" />} إصدار الشهادة
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ============ إدارة الرسوم ومدراء النظام (بدون كود) ============

interface SystemAdminAccount {
  id: string
  name: string
  email: string
  role: string
  status: string
  createdAt: string
  updatedAt: string
}

interface AccreditationAdminDocument {
  id: string
  kind: string
  title: string
  description: string
  verifyUrl: string
  fileName: string
  mimeType: string
  fileSize: number
  active: boolean
  partnershipId?: string | null
  previewUrl: string
  downloadUrl: string
}

interface AccreditationAdminPartnership {
  id?: string
  name: string
  type?: string
  description?: string
  verifyUrl?: string
  active?: boolean
  displayOrder?: number
  documents?: AccreditationAdminDocument[]
}

interface AccreditationAdminProfile {
  id?: string
  licenseNumber: string
  licenseVerifyUrl: string
  licensingAuthority: string
  trustNote: string
  partnerships: AccreditationAdminPartnership[]
  documents: AccreditationAdminDocument[]
}

export function AdminSettingsTab() {
  const { toast } = useToast()
  const { confirmAction, dialog: actionDialog } = useAdminActionDialog()
  const [values, setValues] = useState<Record<string, string>>({})
  const [defs, setDefs] = useState<{ key: string; label: string; group: string; suffix: string; inputType?: 'number' | 'text' | 'textarea' | 'json'; help?: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [admins, setAdmins] = useState<SystemAdminAccount[]>([])
  const [adminsLoading, setAdminsLoading] = useState(true)
  const [adminBusy, setAdminBusy] = useState<string | null>(null)
  const [accreditationProfile, setAccreditationProfile] = useState<AccreditationAdminProfile | null>(null)
  const [accreditationSaving, setAccreditationSaving] = useState(false)
  const [accreditationUploadBusy, setAccreditationUploadBusy] = useState(false)
  const [accreditationUploadFile, setAccreditationUploadFile] = useState<File | null>(null)
  const [accreditationUpload, setAccreditationUpload] = useState({ title: '', kind: 'LICENSE', description: '', verifyUrl: '', partnershipId: '' })
  const [aiCooldownProvider, setAiCooldownProvider] = useState('OPENAI')
  const [aiCooldownBusy, setAiCooldownBusy] = useState(false)
  const [adminForm, setAdminForm] = useState({
    name: 'QA Admin',
    email: 'qa-admin@aactacademy.com',
    password: '',
  })
  const [openSettingsSection, setOpenSettingsSection] = useState<'fees-ai' | 'rules' | 'content-contact' | 'admins' | null>('fees-ai')
  const toggleSettingsSection = (section: 'fees-ai' | 'rules' | 'content-contact' | 'admins') => {
    const y = typeof window !== 'undefined' ? window.scrollY : 0
    setOpenSettingsSection((current) => (current === section ? null : section))
    if (typeof window !== 'undefined') window.setTimeout(() => window.scrollTo({ top: y, behavior: 'auto' }), 0)
  }

  const loadSystemAdmins = () => {
    setAdminsLoading(true)
    api<{ admins: SystemAdminAccount[] }>('/api/admin/system-admins')
      .then((d) => setAdmins(Array.isArray(d.admins) ? d.admins : []))
      .catch((e: any) => toast({ title: 'تعذر تحميل مدراء النظام', description: e.message, variant: 'destructive' }))
      .finally(() => setAdminsLoading(false))
  }

  const loadAccreditationProfile = () => {
    api<{ profile: AccreditationAdminProfile }>('/api/admin/accreditation')
      .then((d) => setAccreditationProfile(d.profile))
      .catch((e: any) => toast({ title: 'تعذر تحميل بيانات الاعتماد', description: e.message, variant: 'destructive' }))
  }

  useEffect(() => {
    loadSystemAdmins()
    loadAccreditationProfile()
    api<{ values: any; defs?: any[] }>('/api/settings')
      .then((d) => {
        setValues(d.values)
        setDefs(d.defs || [])
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  const clearAiCooldown = async () => {
    setAiCooldownBusy(true)
    try {
      const res = await api<{ count: number }>('/api/settings/ai-cooldown', { method: 'POST', body: JSON.stringify({ provider: aiCooldownProvider }) })
      toast({ title: 'تم مسح تبريد المزود', description: `أزيلت ${res.count || 0} حالة تبريد أو نفاد رصيد.` })
    } catch (e: any) {
      toast({ title: 'تعذر مسح تبريد المزود', description: e.message, variant: 'destructive' })
    } finally {
      setAiCooldownBusy(false)
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      const currentValues = { ...values }
      for (const d of defs) {
        const input = document.getElementById(d.key) as HTMLInputElement | HTMLTextAreaElement | null
        if (input && 'value' in input) currentValues[d.key] = input.value
      }
      const res = await api<{ values?: Record<string, string> }>('/api/settings', { method: 'PUT', body: JSON.stringify({ values: currentValues }) })
      if (res.values) setValues((prev) => ({ ...prev, ...currentValues, ...res.values }))
      toast({ title: 'حُفظت الإعدادات العامة', description: 'تُطبق القيم الجديدة فوراً — سُجل الإجراء في سجل التدقيق' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setSaving(false)
    }
  }

  const createSystemAdmin = async () => {
    const email = adminForm.email.trim().toLowerCase()
    if (!email || !email.includes('@')) {
      toast({ title: 'البريد مطلوب', description: 'أدخل بريد حساب الإدارة الاختباري بشكل صحيح.', variant: 'destructive' })
      return
    }
    if (adminForm.password.length < 12) {
      toast({ title: 'كلمة المرور قصيرة', description: 'استخدم كلمة مرور من 12 حرفاً على الأقل.', variant: 'destructive' })
      return
    }
    setAdminBusy('create')
    try {
      await api('/api/admin/system-admins', {
        method: 'POST',
        body: JSON.stringify({ ...adminForm, email }),
      })
      setAdminForm((prev) => ({ ...prev, password: '' }))
      loadSystemAdmins()
      toast({ title: 'تم تجهيز حساب الإدارة', description: 'يمكن استخدام الحساب الآن لاختبارات لوحة الإدارة ثم تعطيله من نفس القسم.' })
    } catch (e: any) {
      toast({ title: 'تعذر إنشاء حساب الإدارة', description: e.message, variant: 'destructive' })
    } finally {
      setAdminBusy(null)
    }
  }

  const disableSystemAdmin = async (admin: SystemAdminAccount) => {
    const ok = await confirmAction({
      title: 'تعطيل حساب إدارة',
      description: `سيتم تعطيل حساب ${admin.email}، حذف جلساته، ومنعه من تسجيل الدخول مع الحفاظ على سجل التدقيق.`,
      confirmLabel: 'تعطيل الحساب',
      tone: 'danger',
    })
    if (!ok) return
    setAdminBusy(admin.id)
    try {
      await api(`/api/admin/system-admins?id=${encodeURIComponent(admin.id)}`, { method: 'DELETE' })
      loadSystemAdmins()
      toast({ title: 'تم تعطيل حساب الإدارة', description: 'لم يتم حذف السجل التاريخي، وتم إبطال جلسات الحساب.' })
    } catch (e: any) {
      toast({ title: 'تعذر تعطيل الحساب', description: e.message, variant: 'destructive' })
    } finally {
      setAdminBusy(null)
    }
  }

  if (loading) return <div className="flex h-40 items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" /></div>

  const groups: { key: string; label: string; note?: string }[] = [
    { key: 'FEES', label: 'الإعدادات المالية الافتراضية', note: 'سعر كل برنامج يُعدّل من قواعد القبول. هذه القيم تُستخدم فقط عند عدم وجود سعر محدد للبرنامج.' },
    { key: 'AI', label: 'باقات المحادثة الصوتية للمشرف الذكي' },
    { key: 'RULES', label: 'المهل الزمنية والنسب وفق دليل الإجراءات وعقد التمثيل' },
    { key: 'CONTENT', label: 'نصوص عامة تظهر للطلاب والزوار' },
    { key: 'CONTACT', label: 'بيانات التواصل الرسمية' },
  ]

  const readJsonSetting = <T extends Record<string, any>>(key: string, fallback: T): T => {
    try {
      const parsed = JSON.parse(values[key] || '{}')
      return { ...fallback, ...(parsed && typeof parsed === 'object' ? parsed : {}) }
    } catch (error) {
      console.warn(`Failed to parse structured setting ${key}; using fallback.`, error)
      return fallback
    }
  }

  const patchJsonSetting = (key: string, patch: Record<string, any>, fallback: Record<string, any>) => {
    setValues((prev) => {
      let current = fallback
      try {
        const parsed = JSON.parse(prev[key] || '{}')
        current = { ...fallback, ...(parsed && typeof parsed === 'object' ? parsed : {}) }
      } catch (error) {
        console.warn(`Failed to parse structured setting ${key} before patching; using fallback.`, error)
      }
      return { ...prev, [key]: JSON.stringify({ ...current, ...patch }) }
    })
  }

  const renderStructuredJsonSetting = (d: { key: string }) => {
    if (d.key === 'HOME_STATS') {
      const stats = readJsonSetting('HOME_STATS', { graduates: 2000, experts: 120, countries: 18 })
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label className="text-[11px] font-bold text-slate-600">عدد الخريجين والمتدربين</Label>
            <Input dir="ltr" type="number" className="text-left font-black" value={stats.graduates || ''} onChange={(e) => patchJsonSetting('HOME_STATS', { graduates: Number(e.target.value || 0) }, { graduates: 2000, experts: 120, countries: 18 })} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[11px] font-bold text-slate-600">عدد الخبراء والمستشارين</Label>
            <Input dir="ltr" type="number" className="text-left font-black" value={stats.experts || ''} onChange={(e) => patchJsonSetting('HOME_STATS', { experts: Number(e.target.value || 0) }, { graduates: 2000, experts: 120, countries: 18 })} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[11px] font-bold text-slate-600">عدد الدول / الشراكات</Label>
            <Input dir="ltr" type="number" className="text-left font-black" value={stats.countries || ''} onChange={(e) => patchJsonSetting('HOME_STATS', { countries: Number(e.target.value || 0) }, { graduates: 2000, experts: 120, countries: 18 })} />
          </div>
        </div>
      )
    }
    if (d.key === 'ACCREDITATION_PAGE') {
      {
      const emptyProfile: AccreditationAdminProfile = {
        licenseNumber: '',
        licenseVerifyUrl: '',
        licensingAuthority: '',
        trustNote: 'تُعرض هنا فقط بيانات الاعتماد والشراكات التي أدخلتها الإدارة وتملك لها رابط تحقق أو وثيقة منشورة.',
        partnerships: [],
        documents: [],
      }
      const profile = accreditationProfile || emptyProfile
      const partnerships = Array.isArray(profile.partnerships) ? profile.partnerships : []
      const documents = Array.isArray(profile.documents) ? profile.documents : []
      const updateAccreditationProfile = (patch: Partial<AccreditationAdminProfile>) => setAccreditationProfile((prev) => ({ ...(prev || emptyProfile), ...patch }))
      const updateAccreditationPartnership = (index: number, patch: Partial<AccreditationAdminPartnership>) => {
        const next = [...partnerships]
        next[index] = { ...(next[index] || { name: '' }), ...patch }
        updateAccreditationProfile({ partnerships: next })
      }
      const addAccreditationPartnership = () => updateAccreditationProfile({ partnerships: [...partnerships, { name: '', type: '', description: '', verifyUrl: '', active: true, displayOrder: partnerships.length }] })
      const removeAccreditationPartnership = (index: number) => updateAccreditationProfile({ partnerships: partnerships.filter((_, i) => i !== index) })
      const saveAccreditationProfile = async () => {
        if (!profile) return
        setAccreditationSaving(true)
        try {
          const res = await api<{ profile: AccreditationAdminProfile }>('/api/admin/accreditation', { method: 'PUT', body: JSON.stringify({ profile }) })
          setAccreditationProfile(res.profile)
          toast({ title: 'حُفظت صفحة الاعتماد والتحقق', description: 'تظهر البيانات والوثائق على الصفحة العامة بعد الحفظ.' })
        } catch (e: any) {
          toast({ title: 'تعذر حفظ بيانات الاعتماد', description: e.message, variant: 'destructive' })
        } finally {
          setAccreditationSaving(false)
        }
      }
      const uploadAccreditationDocument = async () => {
        if (!accreditationUploadFile) {
          toast({ title: 'اختر ملف الوثيقة أولاً', variant: 'destructive' })
          return
        }
        if (!accreditationUpload.title.trim()) {
          toast({ title: 'عنوان الوثيقة مطلوب', variant: 'destructive' })
          return
        }
        setAccreditationUploadBusy(true)
        try {
          const form = new FormData()
          form.append('file', accreditationUploadFile)
          form.append('title', accreditationUpload.title)
          form.append('kind', accreditationUpload.kind)
          form.append('description', accreditationUpload.description)
          form.append('verifyUrl', accreditationUpload.verifyUrl)
          form.append('partnershipId', accreditationUpload.partnershipId)
          const res = await api<{ profile: AccreditationAdminProfile }>('/api/admin/accreditation/documents', { method: 'POST', body: form })
          setAccreditationProfile(res.profile)
          setAccreditationUploadFile(null)
          setAccreditationUpload({ title: '', kind: 'LICENSE', description: '', verifyUrl: '', partnershipId: '' })
          toast({ title: 'تم رفع الوثيقة', description: 'يمكن معاينتها وتحميلها الآن من صفحة الاعتماد.' })
        } catch (e: any) {
          toast({ title: 'تعذر رفع الوثيقة', description: e.message, variant: 'destructive' })
        } finally {
          setAccreditationUploadBusy(false)
        }
      }
      const deleteAccreditationDocument = async (doc: AccreditationAdminDocument) => {
        const ok = await confirmAction({
          title: 'حذف وثيقة رسمية',
          description: `سيتم حذف الوثيقة «${doc.title}» من صفحة التراخيص والوثائق الرسمية.`,
          confirmLabel: 'حذف الوثيقة',
          tone: 'danger',
        })
        if (!ok) return
        setAccreditationUploadBusy(true)
        try {
          const res = await api<{ profile: AccreditationAdminProfile }>(`/api/admin/accreditation/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' })
          setAccreditationProfile(res.profile)
          toast({ title: 'حُذفت الوثيقة من صفحة الاعتماد' })
        } catch (e: any) {
          toast({ title: 'تعذر حذف الوثيقة', description: e.message, variant: 'destructive' })
        } finally {
          setAccreditationUploadBusy(false)
        }
      }
      return (
        <div className="space-y-4">
          <div className="rounded-2xl border border-amber-100 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-900">
            الوثائق تُرفع من هنا إلى التخزين الخارجي المضبوط في المشروع. إذا كانت متغيرات Cloudflare/R2 مضبوطة فسيتم الرفع هناك، ثم تظهر روابط معاينة وتحميل في صفحة /accreditation.
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label className="text-[11px] font-bold text-slate-600">رقم الترخيص / التسجيل</Label><Input value={profile.licenseNumber || ''} onChange={(e) => updateAccreditationProfile({ licenseNumber: e.target.value })} className="font-bold" /></div>
            <div className="space-y-1.5"><Label className="text-[11px] font-bold text-slate-600">جهة الترخيص</Label><Input value={profile.licensingAuthority || ''} onChange={(e) => updateAccreditationProfile({ licensingAuthority: e.target.value })} className="font-bold" /></div>
            <div className="space-y-1.5 sm:col-span-2"><Label className="text-[11px] font-bold text-slate-600">رابط التحقق الرسمي</Label><Input dir="ltr" value={profile.licenseVerifyUrl || ''} placeholder="https://..." onChange={(e) => updateAccreditationProfile({ licenseVerifyUrl: e.target.value })} className="text-left font-mono text-xs" /></div>
            <div className="space-y-1.5 sm:col-span-2"><Label className="text-[11px] font-bold text-slate-600">ملاحظة الثقة</Label><Textarea value={profile.trustNote || ''} rows={3} onChange={(e) => updateAccreditationProfile({ trustNote: e.target.value })} className="font-bold leading-7" /></div>
          </div>
          <div className="flex justify-end"><Button type="button" onClick={saveAccreditationProfile} disabled={accreditationSaving} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">{accreditationSaving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="ml-2 h-4 w-4" />} حفظ بيانات صفحة الاعتماد</Button></div>

          <div className="rounded-2xl border border-[#0f2b46]/10 bg-white p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div><Label className="text-sm font-black text-[#0f2b46]">الشراكات والاعتمادات</Label><p className="mt-1 text-[11px] font-bold text-slate-500">قائمة مرنة؛ أضف أي جهة موثقة، ثم ارفع وثائقها أو ضع رابط تحقق رسمي.</p></div><Button type="button" size="sm" variant="outline" onClick={addAccreditationPartnership} className="font-black">+ إضافة شراكة</Button></div>
            <div className="space-y-3">
              {partnerships.length === 0 && <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-xs font-bold text-slate-500">لا توجد شراكات بعد.</div>}
              {partnerships.map((partner, index) => (
                <div key={partner.id || index} className="rounded-2xl border border-slate-100 bg-slate-50 p-3">
                  <div className="mb-3 flex items-center justify-between gap-2"><p className="text-xs font-black text-[#0f2b46]">شراكة #{index + 1}</p><Button type="button" size="sm" variant="outline" onClick={() => removeAccreditationPartnership(index)} className="text-[10px] font-black text-red-600">حذف</Button></div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5"><Label className="text-[11px] font-bold text-slate-600">اسم الجهة</Label><Input value={partner.name || ''} onChange={(e) => updateAccreditationPartnership(index, { name: e.target.value })} className="font-bold" /></div>
                    <div className="space-y-1.5"><Label className="text-[11px] font-bold text-slate-600">نوع العلاقة</Label><Input value={partner.type || ''} onChange={(e) => updateAccreditationPartnership(index, { type: e.target.value })} className="font-bold" /></div>
                    <div className="space-y-1.5 sm:col-span-2"><Label className="text-[11px] font-bold text-slate-600">وصف مختصر</Label><Textarea rows={2} value={partner.description || ''} onChange={(e) => updateAccreditationPartnership(index, { description: e.target.value })} className="font-bold leading-7" /></div>
                    <div className="space-y-1.5 sm:col-span-2"><Label className="text-[11px] font-bold text-slate-600">رابط تحقق رسمي للشراكة</Label><Input dir="ltr" value={partner.verifyUrl || ''} onChange={(e) => updateAccreditationPartnership(index, { verifyUrl: e.target.value })} className="text-left font-mono text-xs" /></div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-[#0f2b46]/10 bg-white p-4">
            <Label className="text-sm font-black text-[#0f2b46]">رفع وثيقة اعتماد / شراكة</Label>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Input value={accreditationUpload.title} placeholder="عنوان الوثيقة" onChange={(e) => setAccreditationUpload((p) => ({ ...p, title: e.target.value }))} className="font-bold" />
              <Select value={accreditationUpload.kind} onValueChange={(v) => setAccreditationUpload((p) => ({ ...p, kind: v }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="LICENSE">وثيقة ترخيص</SelectItem><SelectItem value="PARTNERSHIP">وثيقة شراكة</SelectItem><SelectItem value="OTHER">وثيقة أخرى</SelectItem></SelectContent></Select>
              <Select value={accreditationUpload.partnershipId || 'none'} onValueChange={(v) => setAccreditationUpload((p) => ({ ...p, partnershipId: v === 'none' ? '' : v }))}><SelectTrigger><SelectValue placeholder="ربط بشراكة" /></SelectTrigger><SelectContent><SelectItem value="none">وثيقة عامة للترخيص</SelectItem>{partnerships.filter((p) => p.id).map((p) => <SelectItem key={p.id} value={p.id!}>{p.name || 'شراكة بدون اسم'}</SelectItem>)}</SelectContent></Select>
              <Input dir="ltr" value={accreditationUpload.verifyUrl} placeholder="رابط تحقق رسمي اختياري" onChange={(e) => setAccreditationUpload((p) => ({ ...p, verifyUrl: e.target.value }))} className="text-left font-mono text-xs" />
              <Textarea rows={2} value={accreditationUpload.description} placeholder="وصف الوثيقة" onChange={(e) => setAccreditationUpload((p) => ({ ...p, description: e.target.value }))} className="font-bold leading-7 sm:col-span-2" />
              <Input type="file" accept="application/pdf,image/*,.docx,.xlsx,.xls,.txt,.csv" onChange={(e) => setAccreditationUploadFile(e.target.files?.[0] || null)} className="sm:col-span-2" />
            </div>
            <Button type="button" onClick={uploadAccreditationDocument} disabled={accreditationUploadBusy} className="mt-3 bg-[#c9a227] font-black text-[#0f2b46] hover:bg-[#e0b83a]">{accreditationUploadBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Upload className="ml-2 h-4 w-4" />} رفع الوثيقة</Button>
            <div className="mt-4 space-y-2">
              {documents.length === 0 && partnerships.every((p) => !p.documents?.length) && <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-xs font-bold text-slate-500">لا توجد وثائق مرفوعة بعد.</div>}
              {[...documents, ...partnerships.flatMap((p) => p.documents || [])].map((doc) => (
                <div key={doc.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs font-bold text-slate-600">
                  <div><p className="font-black text-[#0f2b46]">{doc.title}</p><p dir="ltr" className="text-[10px] text-slate-400">{doc.fileName}</p></div>
                  <div className="flex flex-wrap gap-2"><a href={doc.previewUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg border bg-white px-2 py-1 text-[#0f2b46]"><Eye className="h-3.5 w-3.5" /> معاينة</a><a href={doc.downloadUrl} className="inline-flex items-center gap-1 rounded-lg border bg-white px-2 py-1 text-[#0f2b46]"><FileDown className="h-3.5 w-3.5" /> تحميل</a><Button type="button" size="sm" variant="outline" onClick={() => deleteAccreditationDocument(doc)} className="h-7 text-[10px] font-black text-red-600"><Trash2 className="ml-1 h-3.5 w-3.5" /> حذف</Button></div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )
      }
    }
    if (d.key === 'OFFICIAL_CONTACT') {
      const contactFallback = { legalEntity: '', registrationNumber: '', address: '', email: '', phone: '', phones: [] as string[], whatsapp: '', whatsapps: [] as string[], responsiblePerson: '' }
      const contact = readJsonSetting('OFFICIAL_CONTACT', contactFallback)
      const contactItems = (primary: string, list: string[]) => {
        const raw = [primary, ...(Array.isArray(list) ? list : [])].map((v) => String(v || '').trim())
        const clean = Array.from(new Set(raw.filter(Boolean)))
        const hasBlankRow = raw.some((v) => !v)
        return clean.length ? (hasBlankRow ? [...clean, ''] : clean) : ['']
      }
      const patchContactItems = (listKey: 'phones' | 'whatsapps', primaryKey: 'phone' | 'whatsapp', items: string[]) => {
        const raw = items.map((v) => String(v || '').trim())
        const clean = Array.from(new Set(raw.filter(Boolean)))
        patchJsonSetting('OFFICIAL_CONTACT', { [primaryKey]: clean[0] || '', [listKey]: raw.length ? raw : [] }, contactFallback)
      }
      const updateContactItem = (listKey: 'phones' | 'whatsapps', primaryKey: 'phone' | 'whatsapp', current: string[], index: number, value: string) => {
        const next = current.length ? [...current] : ['']
        next[index] = value
        patchContactItems(listKey, primaryKey, next)
      }
      const addContactItem = (listKey: 'phones' | 'whatsapps', primaryKey: 'phone' | 'whatsapp', current: string[]) => {
        patchContactItems(listKey, primaryKey, [...current, ''])
      }
      const removeContactItem = (listKey: 'phones' | 'whatsapps', primaryKey: 'phone' | 'whatsapp', current: string[], index: number) => {
        patchContactItems(listKey, primaryKey, current.filter((_, i) => i !== index))
      }
      const phoneItems = contactItems(contact.phone, contact.phones)
      const whatsappItems = contactItems(contact.whatsapp, contact.whatsapps)
      const fields: Array<[string, string, string, 'rtl' | 'ltr']> = [
        ['legalEntity', 'الكيان القانوني', 'الأكاديمية الأمريكية للاستشارات والتدريب', 'rtl'],
        ['registrationNumber', 'رقم التسجيل', '', 'rtl'],
        ['address', 'العنوان الرسمي', '', 'rtl'],
        ['email', 'الإيميل الرسمي', 'info@example.com', 'ltr'],
        ['responsiblePerson', 'الشخص المسؤول', '', 'rtl'],
      ]
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.map(([key, label, placeholder, dir]) => (
            <div key={key} className="space-y-1.5">
              <Label className="text-[11px] font-bold text-slate-600">{label}</Label>
              <Input
                dir={dir}
                className={dir === 'ltr' ? 'text-left font-bold' : 'font-bold'}
                value={contact[key] || ''}
                placeholder={placeholder}
                onChange={(e) => patchJsonSetting('OFFICIAL_CONTACT', { [key]: e.target.value }, contactFallback)}
              />
            </div>
          ))}
          <div className="space-y-2 sm:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <Label className="text-[11px] font-bold text-slate-600">أرقام الهاتف الرسمية</Label>
                <p className="text-[10px] font-bold text-slate-400">كل رقم في خانة مستقلة. أول رقم يُحفظ أيضاً كالهاتف الأساسي للتوافق.</p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => addContactItem('phones', 'phone', phoneItems)} className="text-[10px] font-black">
                + إضافة هاتف
              </Button>
            </div>
            {phoneItems.map((phone, index) => (
              <div key={`phone-${index}`} className="flex gap-2">
                <Input
                  dir="ltr"
                  className="text-left font-mono text-xs"
                  value={phone}
                  placeholder={index === 0 ? '+1 ...' : '+970 ...'}
                  onChange={(e) => updateContactItem('phones', 'phone', phoneItems, index, e.target.value)}
                />
                <Button type="button" size="sm" variant="outline" disabled={phoneItems.length === 1 && !phone} onClick={() => removeContactItem('phones', 'phone', phoneItems, index)} className="text-[10px] font-black text-red-600">
                  حذف
                </Button>
              </div>
            ))}
          </div>
          <div className="space-y-2 sm:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <Label className="text-[11px] font-bold text-slate-600">أرقام الواتساب الرسمية</Label>
                <p className="text-[10px] font-bold text-slate-400">كل رقم في خانة مستقلة. أول رقم يستخدمه زر الواتساب العائم كرابط مباشر.</p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => addContactItem('whatsapps', 'whatsapp', whatsappItems)} className="text-[10px] font-black">
                + إضافة واتساب
              </Button>
            </div>
            {whatsappItems.map((whatsapp, index) => (
              <div key={`whatsapp-${index}`} className="flex gap-2">
                <Input
                  dir="ltr"
                  className="text-left font-mono text-xs"
                  value={whatsapp}
                  placeholder={index === 0 ? '+1 ...' : '+970 ...'}
                  onChange={(e) => updateContactItem('whatsapps', 'whatsapp', whatsappItems, index, e.target.value)}
                />
                <Button type="button" size="sm" variant="outline" disabled={whatsappItems.length === 1 && !whatsapp} onClick={() => removeContactItem('whatsapps', 'whatsapp', whatsappItems, index)} className="text-[10px] font-black text-red-600">
                  حذف
                </Button>
              </div>
            ))}
          </div>
        </div>
      )
    }
    return null
  }

  return (
    <div className="mt-4 space-y-5">
      {actionDialog}
      <div className="rounded-3xl border border-[#0f2b46]/10 bg-white p-4 shadow-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="text-[11px] font-black text-[#a8841a]">الرسوم والقواعد</p>
            <h3 className="text-lg font-black text-[#0f2b46]">إعدادات النظام العامة بدون تكدس</h3>
            <p className="mt-1 text-xs font-bold leading-6 text-slate-500">كل الخانات محفوظة كما هي؛ اختر مساحة العمل فقط لتسهيل التصفح، وزر الحفظ في الأسفل يحفظ نفس القيم بنفس دالة save الحالية.</p>
          </div>
          <Button onClick={save} disabled={saving} className="w-full bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a] lg:w-auto">
            {saving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Settings2 className="ml-2 h-4 w-4" />}
            حفظ كل التعديلات
          </Button>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4" aria-label="مساحات عمل الرسوم والقواعد">
          {([
            ['fees-ai', 'الرسوم وباقات الذكاء', 'الإعدادات المالية الافتراضية وباقات الصوت'],
            ['rules', 'القواعد والمهل', 'المهل الزمنية والنسب والإجراءات'],
            ['content-contact', 'النصوص والتواصل والاعتماد', 'النصوص العامة وبيانات التواصل والوثائق'],
            ['admins', 'مدراء النظام', 'حسابات الإدارة الاختبارية والحالية'],
          ] as const).map(([value, title, summary]) => {
            const active = openSettingsSection === value
            return (
              <button
                key={value}
                type="button"
                aria-expanded={active}
                aria-controls={
                  value === 'fees-ai'
                    ? 'settings-group-FEES settings-group-AI'
                    : value === 'rules'
                      ? 'settings-group-RULES'
                      : value === 'content-contact'
                        ? 'settings-group-CONTENT settings-group-CONTACT'
                        : `settings-section-${value}`
                }
                onClick={() => toggleSettingsSection(value)}
                className={`rounded-2xl border px-3 py-3 text-right transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a227] focus-visible:ring-offset-2 ${active ? 'border-[#c9a227]/60 bg-[#fffaf0] text-[#0f2b46]' : 'border-slate-100 bg-slate-50 text-slate-500 hover:bg-slate-100'}`}
              >
                <span className="block text-xs font-black">{title}</span>
                <span className="mt-1 block text-[10px] font-bold leading-5 opacity-80">{summary}</span>
              </button>
            )
          })}
        </div>
      </div>
      <div id="settings-section-admins" role="region" aria-label="مدراء النظام" hidden={openSettingsSection !== 'admins'}>
      <Card className="border-[#c9a227]/30 bg-[#fdf8e7]">
        <CardContent className="p-5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                <ShieldCheck className="h-4.5 w-4.5 text-[#a8841a]" /> مدراء النظام وحساب الاختبار
              </h3>
              <p className="mt-1 max-w-3xl text-xs font-bold leading-6 text-slate-600">
                أنشئ حساب إدارة مؤقت لاختبارات الإطلاق من داخل المنصة. التعطيل هنا يحذف جلسات الحساب ويمنع دخوله مع الحفاظ على سجل التدقيق.
              </p>
            </div>
            <Badge className="w-fit bg-[#0f2b46] text-[#f5f0e1]">محمي بصلاحية ADMIN</Badge>
          </div>

          <div className="mt-4 grid gap-3 lg:grid-cols-[1fr_1fr_1fr_auto]">
            <div className="space-y-1.5">
              <Label htmlFor="admin-name" className="text-[11px] font-bold text-slate-600">الاسم</Label>
              <Input
                id="admin-name"
                value={adminForm.name}
                onChange={(e) => setAdminForm({ ...adminForm, name: e.target.value })}
                placeholder="QA Admin"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="admin-email" className="text-[11px] font-bold text-slate-600">البريد الإلكتروني</Label>
              <Input
                id="admin-email"
                dir="ltr"
                type="email"
                className="text-left"
                value={adminForm.email}
                onChange={(e) => setAdminForm({ ...adminForm, email: e.target.value })}
                placeholder="qa-admin@aactacademy.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="admin-password" className="text-[11px] font-bold text-slate-600">كلمة المرور المؤقتة</Label>
              <Input
                id="admin-password"
                dir="ltr"
                type="password"
                className="text-left"
                value={adminForm.password}
                onChange={(e) => setAdminForm({ ...adminForm, password: e.target.value })}
                placeholder="12+ characters"
              />
            </div>
            <Button
              onClick={createSystemAdmin}
              disabled={adminBusy === 'create'}
              className="self-end bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]"
            >
              {adminBusy === 'create' ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <KeyRound className="ml-2 h-4 w-4" />}
              إنشاء / تحديث
            </Button>
          </div>

          <div className="mt-5 rounded-2xl border border-[#0f2b46]/10 bg-white p-3">
            <div className="mb-3 flex items-center justify-between gap-2">
              <p className="text-xs font-black text-[#0f2b46]">الحسابات الإدارية الحالية</p>
              <Button type="button" variant="ghost" size="sm" onClick={loadSystemAdmins} disabled={adminsLoading} className="h-8 text-xs font-bold">
                {adminsLoading ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="ml-1 h-3.5 w-3.5" />}
                تحديث
              </Button>
            </div>
            {adminsLoading ? (
              <div className="flex h-20 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[#c9a227]" /></div>
            ) : admins.length === 0 ? (
              <div className="rounded-xl bg-slate-50 p-4 text-center text-xs font-bold text-slate-500">لا توجد حسابات إدارة ظاهرة.</div>
            ) : (
              <div className="space-y-2">
                {admins.map((admin) => {
                  const disabled = admin.status === 'DISABLED' || admin.status === 'ARCHIVED'
                  return (
                    <div key={admin.id} className="flex flex-col gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-sm font-black text-[#0f2b46]">{admin.name}</p>
                          <Badge variant={disabled ? 'outline' : 'default'} className={disabled ? 'border-slate-300 text-slate-500' : 'bg-emerald-600 text-white'}>
                            {disabled ? 'معطّل' : 'نشط'}
                          </Badge>
                        </div>
                        <p className="mt-1 truncate text-xs font-bold text-slate-500" dir="ltr">{admin.email}</p>
                        <p className="mt-1 text-[10px] font-bold text-slate-400">أُنشئ: {new Date(admin.createdAt).toLocaleDateString('ar-EG')}</p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={disabled || adminBusy === admin.id}
                        onClick={() => disableSystemAdmin(admin)}
                        className="border-red-200 font-extrabold text-red-600 hover:bg-red-50"
                      >
                        {adminBusy === admin.id ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Trash2 className="ml-1 h-3.5 w-3.5" />}
                        تعطيل / حذف آمن
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </CardContent>
      </Card>
      </div>

      {groups.map((g) => (
        <Card
          key={g.key}
          id={`settings-group-${g.key}`}
          hidden={
            openSettingsSection === 'fees-ai'
              ? !['FEES', 'AI'].includes(g.key)
              : openSettingsSection === 'rules'
                ? g.key !== 'RULES'
                : openSettingsSection === 'content-contact'
                  ? !['CONTENT', 'CONTACT'].includes(g.key)
                  : true
          }
          className="border-[#0f2b46]/10"
        >
          <CardContent className="p-5">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-black text-[#0f2b46]">
              <Settings2 className="h-4.5 w-4.5 text-[#c9a227]" /> {g.label}
            </h3>
            {g.note && <p className="mb-4 text-xs font-bold leading-6 text-slate-500">{g.note}</p>}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {g.key === 'AI' && <div className="rounded-xl border border-slate-100 bg-slate-50/60 p-3">
                <Label className="text-[11px] font-bold leading-snug text-slate-600">مسح تبريد مزود الذكاء</Label>
                <div className="mt-2 flex gap-2">
                  <Select value={aiCooldownProvider} onValueChange={setAiCooldownProvider}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{['GEMINI', 'OPENAI', 'ANTHROPIC', 'ZAI', 'GROQ', 'OPENROUTER', 'DEEPINFRA', 'TOGETHER', 'UNOROUTER', 'RELAYROUTER', 'TOPTOOLS', 'ALBORIHI', 'OPENAI_COMPAT'].map((provider) => <SelectItem key={provider} value={provider}>{provider}</SelectItem>)}</SelectContent></Select>
                  <Button type="button" variant="outline" disabled={aiCooldownBusy} onClick={clearAiCooldown} className="font-black">{aiCooldownBusy ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="ml-1 h-3.5 w-3.5" />} مسح</Button>
                </div>
              </div>}
              {defs.filter((d) => d.group === g.key).map((d) => {
                const inputType = d.inputType || 'number'
                const wide = inputType === 'textarea' || inputType === 'json'
                const structuredJsonControl = inputType === 'json' ? renderStructuredJsonSetting(d) : null
                return (
                  <div key={d.key} className={`rounded-xl border border-slate-100 bg-slate-50/60 p-3 ${wide ? 'sm:col-span-2 lg:col-span-3' : ''}`}>
                    <Label htmlFor={d.key} className="text-[11px] font-bold leading-snug text-slate-600">{d.label}</Label>
                    {d.help && <p className="mt-1 text-[10px] font-bold leading-5 text-slate-400">{d.help}</p>}
                    <div className="relative mt-2">
                      {structuredJsonControl ? (
                        structuredJsonControl
                      ) : inputType === 'textarea' || inputType === 'json' ? (
                        <Textarea
                          id={d.key}
                          dir={inputType === 'json' ? 'ltr' : 'rtl'}
                          rows={inputType === 'json' ? 7 : 4}
                          className={inputType === 'json' ? 'font-mono text-xs text-left' : 'text-xs font-bold leading-6'}
                          value={values[d.key] || ''}
                          onChange={(e) => setValues({ ...values, [d.key]: e.target.value })}
                        />
                      ) : (
                        <Input
                          id={d.key}
                          dir="ltr"
                          type={inputType === 'number' ? 'number' : 'text'}
                          className="pl-9 text-left font-black"
                          value={values[d.key] || ''}
                          onChange={(e) => setValues({ ...values, [d.key]: e.target.value })}
                        />
                      )}
                      {d.suffix && inputType !== 'textarea' && inputType !== 'json' && (
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-black text-[#a8841a]">{d.suffix}</span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </CardContent>
        </Card>
      ))}
      <Button onClick={save} disabled={saving} className="w-full max-w-md bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]">
        {saving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Settings2 className="ml-2 h-4 w-4" />}
        حفظ التعديلات (بدون كود — فوري)
      </Button>
    </div>
  )
}

export function AdminAdminsTab() {
  const { toast } = useToast()
  const { confirmAction, dialog: actionDialog } = useAdminActionDialog()
  const [admins, setAdmins] = useState<SystemAdminAccount[]>([])
  const [adminsLoading, setAdminsLoading] = useState(true)
  const [adminBusy, setAdminBusy] = useState<string | null>(null)
  const [adminForm, setAdminForm] = useState({
    name: 'QA Admin',
    email: 'qa-admin@aactacademy.com',
    password: '',
  })

  const loadSystemAdmins = () => {
    setAdminsLoading(true)
    api<{ admins: SystemAdminAccount[] }>('/api/admin/system-admins')
      .then((d) => setAdmins(Array.isArray(d.admins) ? d.admins : []))
      .catch((e: any) => toast({ title: 'تعذر تحميل مدراء النظام', description: e.message, variant: 'destructive' }))
      .finally(() => setAdminsLoading(false))
  }

  useEffect(() => {
    loadSystemAdmins()
  }, [])

  const createSystemAdmin = async () => {
    const email = adminForm.email.trim().toLowerCase()
    if (!email || !email.includes('@')) {
      toast({ title: 'البريد مطلوب', description: 'أدخل بريد حساب الإدارة الاختباري بشكل صحيح.', variant: 'destructive' })
      return
    }
    if (adminForm.password.length < 12) {
      toast({ title: 'كلمة المرور قصيرة', description: 'استخدم كلمة مرور من 12 حرفاً على الأقل.', variant: 'destructive' })
      return
    }
    setAdminBusy('create')
    try {
      await api('/api/admin/system-admins', {
        method: 'POST',
        body: JSON.stringify({ ...adminForm, email }),
      })
      setAdminForm((prev) => ({ ...prev, password: '' }))
      loadSystemAdmins()
      toast({ title: 'تم تجهيز حساب الإدارة', description: 'يمكن استخدام الحساب الآن لاختبارات لوحة الإدارة ثم تعطيله من نفس القسم.' })
    } catch (e: any) {
      toast({ title: 'تعذر إنشاء حساب الإدارة', description: e.message, variant: 'destructive' })
    } finally {
      setAdminBusy(null)
    }
  }

  const disableSystemAdmin = async (admin: SystemAdminAccount) => {
    const ok = await confirmAction({
      title: 'تعطيل حساب إدارة',
      description: `سيتم تعطيل حساب ${admin.email}، حذف جلساته، ومنعه من تسجيل الدخول مع الحفاظ على سجل التدقيق.`,
      confirmLabel: 'تعطيل الحساب',
      tone: 'danger',
    })
    if (!ok) return
    setAdminBusy(admin.id)
    try {
      await api(`/api/admin/system-admins?id=${encodeURIComponent(admin.id)}`, { method: 'DELETE' })
      loadSystemAdmins()
      toast({ title: 'تم تعطيل حساب الإدارة', description: 'لم يتم حذف السجل التاريخي، وتم إبطال جلسات الحساب.' })
    } catch (e: any) {
      toast({ title: 'تعذر تعطيل الحساب', description: e.message, variant: 'destructive' })
    } finally {
      setAdminBusy(null)
    }
  }

  return (
    <div className="mt-4 space-y-5">
      {actionDialog}
      <Card className="border-[#c9a227]/30 bg-[#fdf8e7]">
        <CardContent className="p-5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                <ShieldCheck className="h-4.5 w-4.5 text-[#a8841a]" /> مدراء النظام وحساب الاختبار
              </h3>
              <p className="mt-1 max-w-3xl text-xs font-bold leading-6 text-slate-600">
                أنشئ حساب إدارة مؤقت لاختبارات الإطلاق من داخل المنصة. التعطيل هنا يحذف جلسات الحساب ويمنع دخوله مع الحفاظ على سجل التدقيق.
              </p>
            </div>
            <Badge className="w-fit bg-[#0f2b46] text-[#f5f0e1]">محمي بصلاحية ADMIN</Badge>
          </div>

          <div className="mt-4 grid gap-3 lg:grid-cols-[1fr_1fr_1fr_auto]">
            <div className="space-y-1.5">
              <Label htmlFor="admins-tab-admin-name" className="text-[11px] font-bold text-slate-600">الاسم</Label>
              <Input
                id="admins-tab-admin-name"
                value={adminForm.name}
                onChange={(e) => setAdminForm({ ...adminForm, name: e.target.value })}
                placeholder="QA Admin"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="admins-tab-admin-email" className="text-[11px] font-bold text-slate-600">البريد الإلكتروني</Label>
              <Input
                id="admins-tab-admin-email"
                dir="ltr"
                type="email"
                className="text-left"
                value={adminForm.email}
                onChange={(e) => setAdminForm({ ...adminForm, email: e.target.value })}
                placeholder="qa-admin@aactacademy.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="admins-tab-admin-password" className="text-[11px] font-bold text-slate-600">كلمة المرور المؤقتة</Label>
              <Input
                id="admins-tab-admin-password"
                dir="ltr"
                type="password"
                className="text-left"
                value={adminForm.password}
                onChange={(e) => setAdminForm({ ...adminForm, password: e.target.value })}
                placeholder="12+ characters"
              />
            </div>
            <Button
              onClick={createSystemAdmin}
              disabled={adminBusy === 'create'}
              className="self-end bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]"
            >
              {adminBusy === 'create' ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <KeyRound className="ml-2 h-4 w-4" />}
              إنشاء / تحديث
            </Button>
          </div>

          <div className="mt-5 rounded-2xl border border-[#0f2b46]/10 bg-white p-3">
            <div className="mb-3 flex items-center justify-between gap-2">
              <p className="text-xs font-black text-[#0f2b46]">الحسابات الإدارية الحالية</p>
              <Button type="button" variant="ghost" size="sm" onClick={loadSystemAdmins} disabled={adminsLoading} className="h-8 text-xs font-bold">
                {adminsLoading ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="ml-1 h-3.5 w-3.5" />}
                تحديث
              </Button>
            </div>
            {adminsLoading ? (
              <div className="flex h-20 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[#c9a227]" /></div>
            ) : admins.length === 0 ? (
              <div className="rounded-xl bg-slate-50 p-4 text-center text-xs font-bold text-slate-500">لا توجد حسابات إدارة ظاهرة.</div>
            ) : (
              <div className="space-y-2">
                {admins.map((admin) => {
                  const disabled = admin.status === 'DISABLED' || admin.status === 'ARCHIVED'
                  return (
                    <div key={admin.id} className="flex flex-col gap-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-sm font-black text-[#0f2b46]">{admin.name}</p>
                          <Badge variant={disabled ? 'outline' : 'default'} className={disabled ? 'border-slate-300 text-slate-500' : 'bg-emerald-600 text-white'}>
                            {disabled ? 'معطّل' : 'نشط'}
                          </Badge>
                        </div>
                        <p className="mt-1 truncate text-xs font-bold text-slate-500" dir="ltr">{admin.email}</p>
                        <p className="mt-1 text-[10px] font-bold text-slate-400">أُنشئ: {new Date(admin.createdAt).toLocaleDateString('ar-EG')}</p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={disabled || adminBusy === admin.id}
                        onClick={() => disableSystemAdmin(admin)}
                        className="border-red-200 font-extrabold text-red-600 hover:bg-red-50"
                      >
                        {adminBusy === admin.id ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Trash2 className="ml-1 h-3.5 w-3.5" />}
                        تعطيل / حذف آمن
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

// ============ سجل التدقيق ============

interface AuditRow {
  id: string
  actorName: string
  action: string
  entity: string
  details?: string | null
  createdAt: string
}

const ACTION_L: Record<string, string> = {
  APPROVE_ADMISSION: 'قبول طلب التحاق', REJECT_ADMISSION: 'رفض طلب التحاق',
  REVIEW_ADMISSION: 'بدء دراسة طلب', UPDATE_ADMISSION_STATUS: 'تحديث حالة طلب',
  ASSIGN_SUPERVISOR: 'تعيين مشرف', APPROVE_AGENT: 'قبول وكالة/اعتماد',
  REJECT_AGENT: 'رفض وكالة/اعتماد', ISSUE_CERTIFICATE: 'إصدار شهادة',
  PAYMENT_RECEIVED: 'استلام دفعة', CONFIRM_PAYMENT: 'تأكيد دفعة يدوياً',
  SCHEDULE_DEFENSE: 'جدولة مناقشة', APPROVE_RESULT: 'اعتماد نتيجة',
  SUBMIT_THESIS: 'تسليم بحث', UPDATE_SETTINGS: 'تحديث الرسوم/الإعدادات',
  CREATE_ADMIN_ACCOUNT: 'إنشاء حساب إدارة', UPDATE_ADMIN_ACCOUNT: 'تحديث حساب إدارة',
  DISABLE_ADMIN_ACCOUNT: 'تعطيل حساب إدارة',
  CLEAR_AI_PROVIDER_COOLDOWN: 'مسح تبريد مزود ذكاء',
  ADD_REVENUE_SHARE: 'تسجيل مستحق وكيل', MARK_SHARE_PAID: 'تأكيد تحويل مستحقات',
  RESOLVE_MESSAGE: 'معالجة رسالة',
  LECTURE_SESSION_DELETED: 'حذف لقاء من جدول المحاضرات',
  LECTURE_SESSION_CANCELLED: 'إلغاء لقاء',
  LECTURE_SERIES_CREATED: 'إنشاء محاضرة أو سلسلة لقاءات',
  LECTURE_VIDEO_PUBLISHED: 'نشر فيديو',
  LECTURE_VIDEO_DELETED: 'حذف فيديو',
  GENERATE_CURRICULUM_UNITS: 'اقتراح وحدات المنهج من الكتب',
  UPDATE_CURRICULUM_UNIT: 'تعديل وحدة منهج',
  DELETE_CURRICULUM_UNIT: 'حذف وحدة منهج',
  UPDATE_PROGRAM_READINESS: 'تحديث جاهزية/اعتماد منهج برنامج',
  GENERATE_QUESTION_BANK: 'توليد أسئلة لبنك الأسئلة',
  ADD_QUESTION_BANK_ITEM: 'إضافة سؤال يدوي لبنك الأسئلة',
  IMPORT_QUESTION_BANK: 'استيراد أسئلة إلى بنك الأسئلة',
  COPY_EXAM_TO_QUESTION_BANK: 'نسخ أسئلة اختبار إلى بنك الأسئلة',
  REVIEW_QUESTION_BANK_ITEM: 'مراجعة سؤال في بنك الأسئلة',
  GENERATE_PROGRAM_EXAM_FROM_QUESTION_BANK: 'توليد امتحان من بنك الأسئلة',
  IMPORT_PROGRAM_CATALOG: 'استيراد كتالوج البرامج',
  AI_KNOWLEDGE_DIAGNOSTICS: 'تشخيص معرفة الذكاء',
  DB_BACKUP_SUCCESS: 'إنشاء نسخة احتياطية',
  DB_BACKUP_PARTIAL: 'إنشاء نسخة احتياطية مع تنبيهات',
  DB_RESTORE_SUCCESS: 'استيراد نسخة احتياطية',
  DB_RESTORE_PARTIAL: 'استيراد نسخة احتياطية مع أخطاء',
  UPLOAD_BINANCE_PAY_QR: 'رفع صورة QR للدفع عبر Binance Pay',
  LIST_ACADEMY_REPRESENTATIVES: 'استعراض ممثلي الأكاديمية',
  CREATE_ACADEMY_REPRESENTATIVE: 'إضافة ممثل أكاديمية',
  UPDATE_ACADEMY_REPRESENTATIVE: 'تحديث ممثل أكاديمية',
  DELETE_ACADEMY_REPRESENTATIVE: 'حذف ممثل أكاديمية',
  WHATSAPP_WEBHOOK_RECEIVED: 'واتساب — حدث وارد',
  WHATSAPP_IMMEDIATE_GREETING_SENT: 'واتساب — ترحيب فوري',
  WHATSAPP_WEBHOOK_REJECTED: 'واتساب — حدث مرفوض',
  WHATSAPP_WEBHOOK_VERIFIED: 'واتساب — تحقق ناجح',
  WHATSAPP_WEBHOOK_VERIFY_FAILED: 'واتساب — فشل التحقق',
}

function parseAuditDetails(details?: string | null): any | null {
  if (!details) return null
  try {
    return JSON.parse(details)
  } catch (error) {
    console.warn('Failed to parse audit details JSON.', error)
    return null
  }
}

function humanWhatsAppError(error: string): string {
  const text = String(error || '')
  if (text.includes('#131030')) return 'الرقم كان خارج قائمة الأرقام المسموحة في وضع الاختبار.'
  if (text.includes('#131005')) return 'تم رفض الإرسال من Meta بسبب صلاحيات رمز الوصول أو حساب واتساب.'
  if (text.includes('missing_cloud_api_environment')) return 'إعدادات واتساب في Vercel غير مكتملة.'
  if (text.includes('invalid_signature')) return 'توقيع الطلب غير صالح.'
  if (text.includes('invalid_json')) return 'بيانات الطلب من واتساب غير صالحة.'
  return text.replace(/[{}\[\]"]/g, '').slice(0, 180) || 'حدث خطأ أثناء معالجة واتساب.'
}

function WhatsAppAuditDisplay({ log }: { log: AuditRow }) {
  const details = parseAuditDetails(log.details)
  if (!details || !String(log.action || '').startsWith('WHATSAPP_')) return null

  const received = Number(details.received || 0)
  const sent = Number(details.sent || 0)
  const configured = details.configured !== false
  const messages = Array.isArray(details.messages) ? details.messages : []
  const firstMessage = messages[0] || {}
  const text = String(firstMessage.text || '').trim()
  const from = String(firstMessage.from || '').trim()
  const errors = Array.isArray(details.errors) ? details.errors.filter(Boolean) : []
  const isStatusOnly = log.action === 'WHATSAPP_WEBHOOK_RECEIVED' && received === 0
  const isImmediateGreeting = log.action === 'WHATSAPP_IMMEDIATE_GREETING_SENT'

  if (isImmediateGreeting) {
    return (
      <div className="mt-1 inline-flex max-w-full items-center gap-2 rounded-full border border-emerald-100 bg-emerald-50 px-3 py-1 text-[10px] font-bold text-emerald-700">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
        تم إرسال الترحيب الفوري مرة واحدة لهذه المحادثة
      </div>
    )
  }

  if (isStatusOnly) {
    const statusUpdates = Array.isArray(details.statusUpdates) ? details.statusUpdates : []
    const webhookErrors = Array.isArray(details.webhookErrors) ? details.webhookErrors : []
    const firstStatus = statusUpdates[0] || {}
    return (
      <div className="mt-2 rounded-2xl border border-slate-100 bg-slate-50 p-3 text-[11px] font-bold text-slate-500">
        <div className="flex flex-wrap items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-slate-300" />
          <span className="text-[#0f2b46]">تحديث حالة من واتساب — لا توجد رسالة جديدة</span>
        </div>
        {statusUpdates.length > 0 && (
          <div className="mt-2 grid gap-1 text-[10px] sm:grid-cols-2">
            <p><span className="text-slate-400">نوع الحالة:</span> {String(firstStatus.status || 'غير محدد')}</p>
            {firstStatus.recipient && <p><span className="text-slate-400">المستلم:</span> {firstStatus.recipient}</p>}
            {firstStatus.phoneNumberId && <p><span className="text-slate-400">رقم واتساب:</span> جاهز</p>}
            {firstStatus.conversationId && <p dir="ltr"><span className="text-slate-400">conversation:</span> {String(firstStatus.conversationId).slice(0, 18)}…</p>}
          </div>
        )}
        {webhookErrors.length > 0 && (
          <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[10px] text-amber-800">
            {String(webhookErrors[0]?.title || webhookErrors[0]?.message || 'يوجد خطأ من Meta في هذا الحدث')}
          </div>
        )}
      </div>
    )
  }

  const title = log.action === 'WHATSAPP_WEBHOOK_REJECTED'
    ? 'تم رفض حدث واتساب'
    : log.action === 'WHATSAPP_WEBHOOK_VERIFY_FAILED'
      ? 'فشل تحقق واتساب'
      : log.action === 'WHATSAPP_WEBHOOK_VERIFIED'
        ? 'تم تحقق واتساب بنجاح'
        : received > 0
          ? 'رسالة واتساب واردة'
          : 'حدث واتساب'

  const status = sent > 0
    ? 'تم رد الوكيل بنجاح'
    : errors.length
      ? 'وصلت الرسالة ولم يتم إرسال الرد'
      : configured
        ? 'تم الاستلام'
        : 'تحتاج إعدادات واتساب'

  return (
    <div className="mt-2 rounded-2xl border border-[#25d366]/15 bg-[#f3fff8] p-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={`flex h-9 w-9 items-center justify-center rounded-full text-white ${sent > 0 ? 'bg-[#25d366]' : errors.length ? 'bg-amber-500' : 'bg-[#0f2b46]'}`}>وات</span>
          <div>
            <p className="text-xs font-black text-[#0f2b46]">{title}</p>
            <p className="text-[10px] font-bold text-slate-500">{status}</p>
          </div>
        </div>
        <Badge className={sent > 0 ? 'bg-emerald-600 text-white' : errors.length ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}>
          {sent > 0 ? 'تم الرد' : errors.length ? 'بحاجة متابعة' : 'مستلم'}
        </Badge>
      </div>

      {received > 0 && (
        <div className="mt-3 grid gap-2 text-[11px] font-bold text-slate-600 sm:grid-cols-2">
          {from && <p><span className="text-slate-400">من:</span> {from}</p>}
          <p><span className="text-slate-400">الرسائل:</span> {received}</p>
          <p><span className="text-slate-400">ردود الوكيل:</span> {sent}</p>
          {firstMessage.phoneNumberId && <p><span className="text-slate-400">رقم واتساب:</span> جاهز</p>}
        </div>
      )}

      {text && (
        <div className="mt-3 rounded-xl border border-white bg-white px-3 py-2 text-sm font-black leading-7 text-[#0f2b46]">
          {text}
        </div>
      )}

      {errors.length > 0 && (
        <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-bold leading-6 text-amber-800">
          {humanWhatsAppError(String(errors[0]))}
        </div>
      )}
    </div>
  )
}

function parseAuditJson(details?: string | null): any | null {
  const raw = String(details || '').trim()
  if (!raw || !raw.startsWith('{')) return null
  try { return JSON.parse(raw) } catch (error) { console.warn('Failed to parse AI knowledge audit JSON.', error); return null }
}

function AiKnowledgeAuditDisplay({ log }: { log: AuditRow }) {
  if (log.action !== 'AI_KNOWLEDGE_DIAGNOSTICS' && log.entity !== 'AIKnowledge') return null
  const data = parseAuditJson(log.details)
  if (!data) return <span className="text-xs font-bold text-slate-600">{log.details || log.entity}</span>
  const selected = Array.isArray(data.selectedPrograms) ? data.selectedPrograms.slice(0, 5) : []
  const scopeLabel = String(data.scope || '')
    .replace('ADMIN_ASSISTANT', 'وكيل الإدارة')
    .replace('HUMAN_SUPERVISOR', 'المشرف البشري')
    .replace('STUDENT_SUPERVISOR', 'المشرف الذكي للطالب')
    .replace('PUBLIC_VISITOR', 'زائر الموقع')
    .replace('WHATSAPP_VISITOR', 'زائر واتساب')
    .replace('DEFENSE_EXAMINER', 'مناقش البحث')
    .replace('EXAM_ASSISTANT', 'وكيل الامتحانات')
  const sourceLabel = String(data.source || '')
    .replace('SCOPED_PROGRAM_CATALOG', 'كتالوج البرامج والكتب')
    .replace('GEMINI_LIVE_SESSION_CONTEXT', 'جلسة صوتية Gemini Live')
  const reasonLabel = String(data.reason || '')
    .replace('selected_programs_ready', 'تم اختيار برامج مطابقة')
    .replace('live_session_context_prepared', 'تم تجهيز سياق جلسة صوتية')
    .replace('no_selected_programs', 'لا توجد برامج مختارة')
    .replace('no_active_programs_loaded', 'لم يتم تحميل برامج نشطة')
    .replace('query_not_program_books', 'ليس سؤال كتب/برامج')
    .replace('scope_cannot_read_program_books', 'النطاق لا يملك صلاحية قراءة كتب البرامج')
  return (
    <div className="w-full rounded-2xl border border-blue-100 bg-blue-50/60 p-3 text-right">
      <div className="flex flex-wrap items-center gap-2">
        <Badge className="bg-blue-600 text-white hover:bg-blue-600">تشخيص معرفة الذكاء</Badge>
        {scopeLabel && <Badge variant="outline" className="bg-white text-[10px] font-black text-[#0f2b46]">{scopeLabel}</Badge>}
        {sourceLabel && <Badge variant="outline" className="bg-white text-[10px] font-black text-blue-700">{sourceLabel}</Badge>}
        {reasonLabel && <span className="text-[11px] font-bold text-blue-700">{reasonLabel}</span>}
      </div>
      <div className="mt-3 grid gap-2 text-[11px] font-bold text-slate-700 sm:grid-cols-4">
        {'totalPrograms' in data && <p><span className="text-slate-400">البرامج المحمّلة:</span> {data.totalPrograms}</p>}
        {'matchedPrograms' in data && <p><span className="text-slate-400">المطابقة:</span> {data.matchedPrograms}</p>}
        {'matchedProgramsWithBooks' in data && <p><span className="text-slate-400">مطابقة وفيها كتب:</span> {data.matchedProgramsWithBooks}</p>}
        {'returnedReply' in data && <p><span className="text-slate-400">رد مباشر:</span> {data.returnedReply ? 'نعم' : 'لا'}</p>}
        {'contextLength' in data && <p><span className="text-slate-400">طول السياق:</span> {data.contextLength}</p>}
        {'systemInstructionLength' in data && <p><span className="text-slate-400">تعليمات الصوت:</span> {data.systemInstructionLength}</p>}
        {data.purpose && <p><span className="text-slate-400">نوع الجلسة:</span> {String(data.purpose).replace('SUPERVISOR', 'مشرف صوتي').replace('DISCUSSION', 'مناقشة')}</p>}
        {data.model && <p><span className="text-slate-400">النموذج:</span> {data.model}</p>}
        {data.voice && <p><span className="text-slate-400">الصوت:</span> {data.voice}</p>}
      </div>
      {data.query && (
        <div className="mt-3 rounded-xl bg-white px-3 py-2 text-[11px] font-bold leading-6 text-slate-700">
          <span className="text-slate-400">السؤال:</span> {String(data.query).slice(0, 260)}
        </div>
      )}
      {selected.length > 0 && (
        <div className="mt-3 space-y-2">
          {selected.map((program: any, i: number) => (
            <div key={`${program.titleAr || program.titleEn || i}`} className="rounded-xl bg-white px-3 py-2 text-[11px] font-bold leading-6 text-[#0f2b46]">
              <p>{i + 1}. {program.titleAr || program.titleEn || 'برنامج بلا عنوان'}</p>
              <p className="text-slate-500">التصنيف: {program.category || 'غير محدد'} — درجة المطابقة: {program.score ?? 0} — عدد الكتب: {program.booksCount ?? 0}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const SETTING_KEY_LABELS: Record<string, string> = {
  SMTP_HOST: 'خادم البريد', SMTP_PORT: 'منفذ البريد', SMTP_USER: 'حساب البريد', SMTP_FROM: 'بريد الإرسال', SMTP_NAME: 'اسم المرسل', SMTP_ENABLED: 'تفعيل البريد',
  RESEND_API_KEY: 'مفتاح Resend', RESEND_FROM: 'مرسل Resend', MAIL_FROM: 'بريد الإرسال',
  PAYMENT_MODE: 'وضع الدفع', PAYPAL_CLIENT_ID: 'حساب PayPal', PAYPAL_API_BASE: 'بيئة PayPal',
  USDT_WALLET_ADDRESS: 'محفظة USDT', USDT_BINANCE_PAY_USER_ID: 'حساب Binance Pay', USDT_BINANCE_PAY_QR_IMAGE_URL: 'صورة QR للدفع', USDT_NETWORK: 'شبكة الدفع', USDT_PAYMENT_INSTRUCTIONS: 'تعليمات الدفع',
  TURN_URL: 'خادم TURN', TURN_TCP_URL: 'خادم TURN TCP', TURN_USERNAME: 'مستخدم TURN', TURN_CREDENTIAL: 'كلمة مرور TURN', STUN_URLS: 'خوادم STUN',
  GEMINI_API_KEY: 'مفتاح Gemini', GEMINI_TEXT_MODEL: 'نموذج النص', GEMINI_TTS_MODEL: 'نموذج الصوت', GEMINI_LIVE_MODEL: 'نموذج المحادثة الصوتية', GEMINI_SUPERVISOR_LIVE_MODEL: 'نموذج المشرف الصوتي', GEMINI_DISCUSSION_LIVE_MODEL: 'نموذج المناقشة الصوتية', GEMINI_DISCUSSION_THINKING_LEVEL: 'مستوى تفكير المناقشة', GEMINI_TTS_VOICE: 'صوت Gemini',
  TOPTOOLS_API_KEY: 'مفتاح Top Tools AI', TOPTOOLS_API_KEYS: 'مفاتيح Top Tools AI', TOPTOOLS_TEXT_MODEL: 'نموذج Top Tools AI', TOPTOOLS_BASE_URL: 'رابط Top Tools AI',
  ALBORIHI_API_KEY: 'مفتاح Alborihi AI', ALBORIHI_API_KEYS: 'مفاتيح Alborihi AI', ALBORIHI_TEXT_MODEL: 'نموذج Alborihi AI', ALBORIHI_BASE_URL: 'رابط Alborihi AI',
  AI_TEXT_PROVIDER: 'مزود النص الذكي', AI_ROUTER_POLICY: 'سياسة توجيه الذكاء',
}

function settingGroupLabel(key: string) {
  if (/^(SMTP_|RESEND_|MAIL_)/.test(key)) return 'إعدادات البريد'
  if (/^(PAYMENT_|PAYPAL_|STRIPE_|USDT_)/.test(key)) return 'إعدادات الدفع'
  if (/^(TURN_|STUN_)/.test(key)) return 'إعدادات الفيديو والمحادثة'
  if (/^(GEMINI_|AI_|OPENAI_|ANTHROPIC_|ZAI_|GROQ_|OPENROUTER_|DEEPINFRA_|TOGETHER_|UNOROUTER_|RELAYROUTER_|TOPTOOLS_|ALBORIHI_)/.test(key)) return 'إعدادات الذكاء الاصطناعي'
  if (/^(AACT_BACKUP_|CRON_)/.test(key)) return 'إعدادات النسخ الاحتياطي'
  return 'إعدادات النظام'
}

function SettingsAuditDisplay({ log }: { log: AuditRow }) {
  if (log.action !== 'UPDATE_SETTINGS') return null
  const raw = String(log.details || '')
  const keys = Array.from(new Set((raw.match(/[A-Z][A-Z0-9_]{2,}/g) || []).filter((key) => key.includes('_'))))
  if (!keys.length) return <span className="text-xs font-bold text-slate-600">تم تحديث إعدادات النظام.</span>
  const groups = Array.from(new Set(keys.map(settingGroupLabel)))
  const labels = keys.map((key) => SETTING_KEY_LABELS[key] || settingGroupLabel(key)).filter(Boolean)
  const visibleLabels = Array.from(new Set(labels)).slice(0, 10)
  const hiddenCount = Math.max(0, labels.length - visibleLabels.length)
  return (
    <div className="w-full rounded-2xl border border-slate-100 bg-slate-50 p-3 text-right">
      <div className="flex flex-wrap items-center gap-2">
        <Badge className="bg-[#0f2b46] text-white hover:bg-[#0f2b46]">تحديث إعدادات النظام</Badge>
        {groups.map((group) => (
          <Badge key={group} variant="outline" className="bg-white text-[10px] font-black text-[#0f2b46]">{group}</Badge>
        ))}
      </div>
      <p className="mt-2 text-[11px] font-bold leading-6 text-slate-600">
        تم تحديث {keys.length} بنداً من الإعدادات. تم تحويل أسماء الحقول التقنية إلى وصف إداري وإخفاء التفاصيل الحساسة.
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {visibleLabels.map((label) => (
          <span key={label} className="rounded-full bg-white px-2 py-1 text-[10px] font-bold text-slate-600 shadow-sm">{label}</span>
        ))}
        {hiddenCount > 0 && <span className="rounded-full bg-white px-2 py-1 text-[10px] font-bold text-slate-400 shadow-sm">+{hiddenCount} بند آخر</span>}
      </div>
    </div>
  )
}

function parseAuditPairs(details?: string | null) {
  const raw = String(details || '')
  const pairs: Record<string, string> = {}
  raw.split('|').map((part) => part.trim()).forEach((part) => {
    const index = part.indexOf('=')
    if (index > 0) pairs[part.slice(0, index).trim()] = part.slice(index + 1).trim()
  })
  return pairs
}

function OperationalAuditDisplay({ log }: { log: AuditRow }) {
  const pairs = parseAuditPairs(log.details)
  if (log.action === 'LIST_ACADEMY_REPRESENTATIVES') {
    return <span className="text-xs font-bold text-slate-600">تم فتح قائمة ممثلي الأكاديمية. عدد النتائج: {pairs.count || '0'}.</span>
  }
  if (log.action === 'UPLOAD_BINANCE_PAY_QR') {
    const key = String(log.details || '').replace(/^s3:/, '')
    const fileName = key.split('/').filter(Boolean).pop() || 'صورة QR'
    return (
      <div className="rounded-2xl border border-amber-100 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-900">
        تم رفع صورة QR للدفع عبر Binance Pay وحفظها في التخزين الآمن.
        <div className="mt-1 break-all rounded-lg bg-white/70 p-2 font-mono text-[10px] text-amber-800" dir="ltr">{fileName}</div>
      </div>
    )
  }
  if (log.action === 'DB_BACKUP_SUCCESS' || log.action === 'DB_BACKUP_PARTIAL') {
    return (
      <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-3 text-xs font-bold leading-6 text-emerald-900">
        تم إنشاء نسخة احتياطية مشفرة لقاعدة البيانات.
        <div className="mt-2 flex flex-wrap gap-1.5">
          <span className="rounded-full bg-white px-2 py-1 text-[10px]">المصدر: {pairs.trigger === 'manual-admin' ? 'يدوي من الإدارة' : pairs.trigger === 'cron' ? 'تلقائي مجدول' : pairs.trigger || 'غير محدد'}</span>
          <span className="rounded-full bg-white px-2 py-1 text-[10px]">التخزين: {pairs.provider === 's3' ? 'Cloudflare/R2' : pairs.provider || 'غير محدد'}</span>
          <span className="rounded-full bg-white px-2 py-1 text-[10px]">الجداول: {pairs.tables || '0'}</span>
          <span className="rounded-full bg-white px-2 py-1 text-[10px]">الأخطاء: {pairs.errors || '0'}</span>
          {pairs.bytes && <span className="rounded-full bg-white px-2 py-1 text-[10px]">الحجم: {(Number(pairs.bytes) / 1024).toFixed(1)} KB</span>}
        </div>
      </div>
    )
  }
  if (log.action === 'DB_RESTORE_SUCCESS' || log.action === 'DB_RESTORE_PARTIAL') {
    return (
      <div className="rounded-2xl border border-blue-100 bg-blue-50 p-3 text-xs font-bold leading-6 text-blue-900">
        تم استيراد نسخة احتياطية مشفرة من التخزين الآمن.
        <div className="mt-2 flex flex-wrap gap-1.5">
          <span className="rounded-full bg-white px-2 py-1 text-[10px]">التخزين: {pairs.provider === 's3' ? 'Cloudflare/R2' : pairs.provider || 'غير محدد'}</span>
          <span className="rounded-full bg-white px-2 py-1 text-[10px]">الجداول: {pairs.tables || '0'}</span>
          <span className="rounded-full bg-white px-2 py-1 text-[10px]">الأخطاء: {pairs.errors || '0'}</span>
        </div>
      </div>
    )
  }
  return null
}

function AuditDetailsDisplay({ log }: { log: AuditRow }) {
  const whatsApp = WhatsAppAuditDisplay({ log })
  if (whatsApp) return whatsApp
  const aiKnowledge = AiKnowledgeAuditDisplay({ log })
  if (aiKnowledge) return aiKnowledge
  const settings = SettingsAuditDisplay({ log })
  if (settings) return settings
  const operational = OperationalAuditDisplay({ log })
  if (operational) return operational
  return <span className="text-xs font-bold text-slate-600">{log.details || log.entity}</span>
}

function localAuditDate(date: Date) {
  const n = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${n(date.getMonth() + 1)}-${n(date.getDate())}`
}

export function AdminAuditTab() {
  const [logs, setLogs] = useState<AuditRow[]>([])
  const [loading, setLoading] = useState(true)
  const [filters, setFilters] = useState({ search: '', action: 'ALL', entity: 'ALL' })
  const [auditDay, setAuditDay] = useState(() => localAuditDate(new Date()))
  const [auditError, setAuditError] = useState('')
  const [auditPage, setAuditPage] = useState(1)
  const [auditPageSize, setAuditPageSize] = useState(50)
  const [auditTotal, setAuditTotal] = useState(0)
  const [actionOptions, setActionOptions] = useState<string[]>([])
  const [entityOptions, setEntityOptions] = useState<string[]>([])

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (!cancelled) setLoading(true)
      const params = new URLSearchParams({ page: String(auditPage), pageSize: String(auditPageSize) })
      if (filters.search.trim()) params.set('search', filters.search.trim())
      if (filters.action !== 'ALL') params.set('action', filters.action)
      if (filters.entity !== 'ALL') params.set('entity', filters.entity)
      if (auditDay !== 'ALL') {
        const from = new Date(`${auditDay}T00:00:00`)
        const to = new Date(from)
        to.setDate(to.getDate() + 1)
        params.set('from', from.toISOString())
        params.set('to', to.toISOString())
      }
      api<{ logs: AuditRow[]; total: number; actions: string[]; entities: string[] }>(`/api/admin/audit?${params.toString()}`)
        .then((d) => {
          if (cancelled) return
          setLogs(Array.isArray(d.logs) ? d.logs : [])
          setAuditTotal(Number(d.total || 0))
          setAuditError('')
          setActionOptions(Array.isArray(d.actions) ? d.actions : [])
          setEntityOptions(Array.isArray(d.entities) ? d.entities : [])
        })
        .catch(() => {
          if (!cancelled) {
            setLogs([])
            setAuditTotal(0)
            setAuditError('تعذر تحميل سجل التدقيق لهذا التاريخ. حاول مجددًا.')
          }
        })
        .finally(() => { if (!cancelled) setLoading(false) })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [filters, auditDay, auditPage, auditPageSize])

  const currentAuditPage = auditPage

  if (loading) return <div className="flex h-40 items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" /></div>

  return (
    <Card className="mt-4 border-[#0f2b46]/10">
      <CardContent className="p-0">
        <div className="border-b border-slate-100 p-4">
          <h3 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
            <ScrollText className="h-4.5 w-4.5 text-[#c9a227]" /> سجل التدقيق الكامل — كل إجراء إداري مسجل بمن قام به ومتى
          </h3>
          <div className="mt-3 space-y-2 rounded-xl border border-slate-100 bg-slate-50 p-3">
            <p className="text-xs font-black text-[#0f2b46]">سجل كل يوم — اختر التاريخ للاطلاع على جميع عملياته</p>
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: 7 }, (_, index) => {
                const date = new Date()
                date.setHours(12, 0, 0, 0)
                date.setDate(date.getDate() - index)
                const value = localAuditDate(date)
                return (
                  <button key={value} type="button" onClick={() => { setAuditDay(value); setAuditPage(1) }}
                    className={`rounded-lg border px-3 py-2 text-xs font-bold ${auditDay === value ? 'border-[#0f2b46] bg-[#0f2b46] text-white' : 'border-slate-200 bg-white text-slate-700'}`}>
                    {index === 0 ? 'اليوم' : index === 1 ? 'أمس' : date.toLocaleDateString('ar-EG', { weekday: 'short' })} — {date.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' })}
                  </button>
                )
              })}
              <button type="button" onClick={() => { setAuditDay('ALL'); setAuditPage(1) }}
                className={`rounded-lg border px-3 py-2 text-xs font-bold ${auditDay === 'ALL' ? 'border-[#0f2b46] bg-[#0f2b46] text-white' : 'border-slate-200 bg-white text-slate-700'}`}>
                كل التواريخ
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="audit-select-day" className="text-xs font-bold text-slate-600">تاريخ آخر:</label>
              <input id="audit-select-day" type="date" value={auditDay === 'ALL' ? '' : auditDay}
                onChange={(event) => { if (event.target.value) { setAuditDay(event.target.value); setAuditPage(1) } }}
                className="h-10 max-w-full rounded-lg border border-slate-200 bg-white px-3 text-sm" dir="ltr" />
            </div>
          </div>
          <div className="mt-3 grid gap-2 md:grid-cols-4">
            <Input
              value={filters.search}
              onChange={(e) => { setFilters((prev) => ({ ...prev, search: e.target.value })); setAuditPage(1) }}
              placeholder="بحث باسم المنفذ أو تفاصيل العملية"
              className="text-xs font-bold"
            />
            <select
              value={filters.action}
              onChange={(e) => { setFilters((prev) => ({ ...prev, action: e.target.value })); setAuditPage(1) }}
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 outline-none focus:border-[#c9a227]"
            >
              <option value="ALL">كل العمليات</option>
              {actionOptions.map((a) => <option key={a} value={a}>{ACTION_L[a] || a}</option>)}
            </select>
            <select
              value={filters.entity}
              onChange={(e) => { setFilters((prev) => ({ ...prev, entity: e.target.value })); setAuditPage(1) }}
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 outline-none focus:border-[#c9a227]"
            >
              <option value="ALL">كل الكيانات</option>
              {entityOptions.map((e) => <option key={e} value={e}>{e}</option>)}
            </select>
            <select
              value={String(auditPageSize)}
              onChange={(e) => { setAuditPageSize(Number(e.target.value)); setAuditPage(1) }}
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 outline-none focus:border-[#c9a227]"
            >
              <option value="25">عرض 25</option>
              <option value="50">عرض 50</option>
              <option value="100">عرض 100</option>
            </select>
          </div>
          <p className="mt-2 text-[11px] font-bold text-slate-400">المعروض: {logs.length} من {auditTotal} إجراء مطابق {auditDay !== 'ALL' ? `بتاريخ ${auditDay}` : 'في جميع الأيام'}</p>
          {auditError && <p role="alert" className="mt-2 text-xs font-bold text-red-600">{auditError}</p>}
        </div>
        <div className="aact-scroll w-full max-h-[560px] overflow-y-auto">
          {auditTotal === 0 && auditDay === 'ALL' && !filters.search && filters.action === 'ALL' && filters.entity === 'ALL' ? (
            <p className="p-10 text-center text-xs text-slate-400">لا إجراءات مسجلة بعد</p>
          ) : logs.length === 0 ? (
            <p className="p-10 text-center text-xs text-slate-400">لا توجد إجراءات مطابقة للبحث أو الفلاتر الحالية</p>
          ) : (
            <div className="w-full divide-y divide-slate-50">
              {logs.map((l) => (
                <div key={l.id} className="w-full p-3.5">
                  <div className="flex w-full min-w-0 flex-col gap-2 overflow-hidden rounded-2xl bg-white px-3 py-2 text-right sm:px-4">
                    <div className="flex w-full flex-wrap items-center justify-between gap-2">
                      <Badge variant="outline" className="text-[10px] font-bold text-[#0f2b46]">{ACTION_L[l.action] || l.action}</Badge>
                      <span className="text-[10px] font-bold text-slate-400">
                        بواسطة: {l.actorName} — {new Date(l.createdAt).toLocaleString('ar-EG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <div className="w-full min-w-0 break-words [overflow-wrap:anywhere]">
                      <AuditDetailsDisplay log={l} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="p-3">
          <AdminPager page={currentAuditPage} pageSize={auditPageSize} total={auditTotal} onPageChange={setAuditPage} label="إجراء" />
        </div>
      </CardContent>
    </Card>
  )
}

// ============ رسائل التواصل ============

interface Msg {
  waitingRequest?: { review: WaitingReview | null; settlement?: WaitingRequestSettlementObservation }
  id: string
  name: string
  email: string
  phone?: string | null
  subject: string
  message: string
  handled: boolean
  createdAt: string
}

export function AdminMessagesTab() {
  const { toast } = useToast()
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [loading, setLoading] = useState(true)
  const [msgSearch, setMsgSearch] = useState('')
  const [msgStatusFilter, setMsgStatusFilter] = useState('OPEN')
  const [msgPage, setMsgPage] = useState(1)
  const [msgPageSize, setMsgPageSize] = useState(25)
  const [msgTotal, setMsgTotal] = useState(0)
  const [reviewVersion, setReviewVersion] = useState(0)

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (!cancelled) setLoading(true)
      const params = new URLSearchParams({ page: String(msgPage), pageSize: String(msgPageSize), status: msgStatusFilter })
      if (msgSearch.trim()) params.set('search', msgSearch.trim())
      api<{ messages: Msg[]; total: number }>(`/api/admin/contact?${params.toString()}`)
        .then((d) => {
          if (cancelled) return
          setMsgs(Array.isArray(d.messages) ? d.messages : [])
          setMsgTotal(Number(d.total || 0))
        })
        .catch(() => { if (!cancelled) setMsgs([]) })
        .finally(() => { if (!cancelled) setLoading(false) })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [msgSearch, msgStatusFilter, msgPage, msgPageSize, reviewVersion])

  const mark = async (id: string, handled: boolean) => {
    try {
      await api('/api/admin/contact', { method: 'PATCH', body: JSON.stringify({ id, handled }) })
    } catch (error) {
      const title = error instanceof Error && 'status' in error && error.status === 409 && error.message
        ? error.message
        : 'تعذّر تحديث حالة الرسالة'
      toast({ title, variant: 'destructive' })
      return
    }
    setMsgs((prev) => prev.map((m) => (m.id === id ? { ...m, handled } : m)).filter((m) => {
      if (msgStatusFilter === 'OPEN') return !m.handled
      if (msgStatusFilter === 'HANDLED') return m.handled
      return true
    }))
    if ((msgStatusFilter === 'OPEN' && handled) || (msgStatusFilter === 'HANDLED' && !handled)) {
      setMsgTotal((prev) => Math.max(0, prev - 1))
    }
    toast({ title: handled ? 'أُعلّمت كمعالجة' : 'أُعيد فتحها' })
  }

  if (loading) return <div className="flex h-40 items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" /></div>

  const currentMsgPage = msgPage

  return (
    <div className="mt-4 space-y-3">
      <AdminListToolbar
        search={msgSearch}
        onSearchChange={(v) => { setMsgSearch(v); setMsgPage(1) }}
        searchPlaceholder="ابحث باسم المرسل أو البريد أو الموضوع أو نص الرسالة..."
        status={msgStatusFilter}
        onStatusChange={(v) => { setMsgStatusFilter(v); setMsgPage(1) }}
        statusOptions={[
          { value: 'OPEN', label: 'الجديدة/المفتوحة' },
          { value: 'HANDLED', label: 'المعالجة' },
          { value: 'ALL', label: 'كل الرسائل' },
        ]}
        pageSize={msgPageSize}
        onPageSizeChange={(v) => { setMsgPageSize(v); setMsgPage(1) }}
        total={msgTotal}
        filtered={msgTotal}
        label="رسالة"
      />
      {msgTotal === 0 && !msgSearch && msgStatusFilter === 'ALL' ? (
        <Card className="border-[#0f2b46]/10"><CardContent className="p-10 text-center text-sm text-slate-400">لا رسائل تواصل بعد</CardContent></Card>
      ) : msgs.length === 0 ? (
        <Card className="border-[#0f2b46]/10"><CardContent className="p-10 text-center text-sm text-slate-400">لا توجد رسائل مطابقة للبحث أو الفلتر الحالي.</CardContent></Card>
      ) : (
        msgs.map((m) => (
          <Card key={m.id} className={`border ${m.handled ? 'border-slate-100 opacity-60' : 'border-[#c9a227]/40 bg-[#f7edd0]/30'}`}>
            <CardContent className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Mail className="h-4 w-4 text-[#c9a227]" />
                    <h4 className="text-sm font-black text-[#0f2b46]">{m.subject}</h4>
                    {m.handled ? (
                      <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100"><CheckCircle2 className="ml-1 h-3 w-3" /> معالجة</Badge>
                    ) : (
                      <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100">جديدة</Badge>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] font-bold text-slate-500" dir="ltr">{m.name} · {m.email} {m.phone ? `· ${m.phone}` : ''}</p>
                  <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-600">{m.message}</p>
                  <p className="mt-1.5 text-[10px] text-slate-300">{new Date(m.createdAt).toLocaleString('ar-EG')}</p>
                </div>
                {!m.waitingRequest?.review && <Button size="sm" variant="outline"
                  onClick={() => mark(m.id, !m.handled)}
                  className={m.handled ? 'border-slate-200 font-bold text-slate-500' : 'border-emerald-200 font-bold text-emerald-600'}>
                  {m.handled ? <><XCircle className="ml-1 h-3.5 w-3.5" /> إعادة فتح</> : <><CheckCircle2 className="ml-1 h-3.5 w-3.5" /> تمت المعالجة</>}
                </Button>}
              </div>
              {m.waitingRequest?.review && <p className="mt-2 break-words text-sm">
                {waitingReviewLabels[m.waitingRequest.review.outcome]}: {m.waitingRequest.review.reason}
              </p>}
              {m.waitingRequest?.settlement && <div className="mt-2 rounded-lg border border-slate-200 bg-white p-3 text-xs leading-6 text-slate-700">
                <p className="font-bold">مراجعة سجل الرسوم قبل بدء الدراسة</p>
                <p>{m.waitingRequest.settlement === 'PAID_RECORD_PRESENT'
                  ? 'يوجد قيد سداد نقدي للرسوم الدراسية في السجل.'
                  : 'لم نجد قيد سداد نقدي مثبت للرسوم الدراسية في هذا الطلب.'}</p>
                <p>لم تتم مطابقة الاستردادات أو الأرصدة المنقولة السابقة. لا يمكن تأكيد مبلغ متاح، ولم يُعتمد أو يُنفّذ أي استرداد أو نقل بهذا الفحص.</p>
              </div>}
              {m.waitingRequest && !m.handled && <AdminWaitingReview messageId={m.id} onSaved={() => setReviewVersion(v => v + 1)} />}
            </CardContent>
          </Card>
        ))
      )}
      <AdminPager page={currentMsgPage} pageSize={msgPageSize} total={msgTotal} onPageChange={setMsgPage} label="رسالة" />
      {/* REAL_ADMIN_EXTRAS_END */}
    </div>
  )
}


function AdminWaitingReview({ messageId, onSaved }: { messageId: string; onSaved: () => void }) {
  const [outcome, setOutcome] = useState<WaitingReview['outcome']>('RETURNED')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  async function save() {
    if (pending.current || !reason.trim()) return
    pending.current = true
    setSaving(true)
    setError('')
    try {
      await api('/api/admin/contact', { method: 'PATCH', body: JSON.stringify({ id: messageId, review: { outcome, reason: reason.trim() } }) })
      onSaved()
    } catch (error) {
      setError(error instanceof Error && 'status' in error && error.status === 409 ? error.message : 'تعذّر تسجيل القرار')
      pending.current = false
      setSaving(false)
    }
  }
  return <form className="mt-3 min-w-0 space-y-2 border-t pt-3" onSubmit={event => { event.preventDefault(); void save() }}>
    <p className="text-xs">قرار مراجعة فقط؛ لا ينقل الطالب أو يغيّر التسجيل أو الرسوم تلقائيًا.</p>
    <label className="block text-sm">قرار المراجعة
      <select className="block max-w-full rounded border p-2" value={outcome} disabled={saving}
        onChange={event => setOutcome(event.target.value as WaitingReview['outcome'])}>
        {Object.entries(waitingReviewLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
    <label className="block text-sm">سبب القرار (يظهر للطالب)
      <textarea className="block w-full min-w-0 rounded border p-2" value={reason} disabled={saving}
        maxLength={500} required onChange={event => setReason(event.target.value)} />
    </label>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <Button type="submit" size="sm" disabled={saving || !reason.trim()}>تسجيل قرار المراجعة</Button>
  </form>
}
