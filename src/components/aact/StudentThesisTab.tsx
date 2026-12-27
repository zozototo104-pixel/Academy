'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { api } from '@/lib/store'
import { DefenseZoomJoin } from '@/components/aact/DefenseZoomJoin'
import { ThesisFileReport, type ArchivedThesisFile } from '@/components/aact/ThesisFileReport'
import { StudentThesisExtensionPanel, type ThesisDeadlineInfo, type ThesisExtensionItem } from '@/components/aact/ThesisExtensions'
import { deriveThesisJourney, thesisResultLabel, type JourneyState } from '@/lib/thesis-journey'
import { ThesisTitleAssistance } from '@/components/aact/ThesisTitleAssistance'
import { ThesisPlanHistory } from '@/components/aact/ThesisPlanHistory'
import { ThesisDrafts } from '@/components/aact/ThesisDrafts'
import { ThesisSupervision } from '@/components/aact/ThesisSupervision'
import { isMandatoryThesisTitle, isReleasedMandatoryTitle } from '@/lib/thesis-title-authority'
import { writtenScoreLabel, defenseModes, type DefenseMode } from '@/lib/thesis-meeting'
import { useToast } from '@/hooks/use-toast'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  AlertTriangle, BookOpenCheck, CalendarClock, CheckCircle2, ExternalLink, FileText,
  FileUp, Gavel, Loader2, RefreshCw, ScrollText, Sparkles, User2, Users2, Video,
} from 'lucide-react'

const DefenseRoom = dynamic(
  () => import('@/components/aact/DefenseRoom').then((mod) => mod.DefenseRoom),
  { ssr: false }
)

interface ThesisData {
  id: string
  title: string
  abstract: string
  planVersion?: number
  fileNote?: string | null
  status: string
  reviewNote?: string | null
  reviewNotes?: Array<{ id: string; stage: string; action: string; note: string; authorName?: string | null; createdAt: string }>
  defenseDate?: string | null
  committee?: string | null
  agentMember?: string | null
  digest?: ArchivedThesisFile['digest']
  revisionRequestedVersion?: number | null
  fileVersion?: number
  supervisorReadyVersion?: number | null
  versions?: ArchivedThesisFile[]
  defenseMode?: DefenseMode
  defenseSessions?: { id: string; state: string; outcomeDecisions?: { kind: string; phase: string; studentInstructions: string; fileVersion: number; createdAt: string }[] }[]
  defenseLocation?: string | null
  defenseAttendance?: string | null
  writtenScoreCommitteeRecorded?: boolean
  writtenScore?: number | null
  defenseMeetingUrl?: string | null
  defenseStatus?: string | null
  aiScore?: number | null
  aiRecommendation?: string | null
  defenseMinutes?: string | null
  defenseCompletedAt?: string | null
  recordingUrl?: string | null
  resultScore?: number | null
  passed?: boolean | null
  fileName?: string | null
  fileMime?: string | null
  fileSize?: number | null
  downloadUrl?: string | null
  extractionStatus?: string | null
  extractionError?: string | null
  extractionPagesDone?: number | null
  extractionTotalPages?: number | null
  pageCount?: number | null
  wordCount?: number | null
  extractedAt?: string | null
  createdAt: string
  updatedAt: string
}

interface ResearchTopic {
  id: string
  title: string
  description?: string | null
  methodology?: string | null
  source: string
}
interface ResearchTitleSuggestion {
  id: string
  title: string
  rationale: string
  proposedByName: string
  proposedByRole: string
}
interface ResearchTitleRequest {
  id: string
  proposedTitle: string
  rationale?: string | null
  status: string
  adminNote?: string | null
  createdAt: string
  reviewedAt?: string | null
  mandatoryPolicyRef?: string | null
  mandatoryRevokedAt?: string | null
  mandatoryRevocationReason?: string | null
  changeFromThesisId?: string | null
  changeFromFileVersion?: number | null
  changeFromTitle?: string | null
}

interface ThesisPayload {
  deadline?: ThesisDeadlineInfo | null
  extensionRequests?: ThesisExtensionItem[]
  topics: ResearchTopic[]
  titleRequests: ResearchTitleRequest[]
  titleSuggestions?: ResearchTitleSuggestion[]
  titleScopeClear: boolean
  canRequestUploadedTitleChange?: boolean
  thesis: ThesisData | null
  thesisPlan: {
    title: string
    overview?: string | null
    objectives: string[]
    sections: string[]
    activities: string[]
    discussionQuestions: string[]
  } | null
  thesisGate: { required: boolean; open: boolean; reasons: string[]; cumulative: number | null } | null
  admissions: Array<{ id: string; reference?: string | null; programTitle: string; enrollmentStatus: string }>
  admission: {
    id: string
    programId: string
    reference?: string | null
    status: string
    thesisDeadline?: string | null
    supervisorName?: string | null
    program?: { title?: string; titleAr?: string } | null
  } | null
}

const STATUS_LABEL: Record<string, string> = {
  PLAN_SUBMITTED: 'خطة البحث قيد المراجعة',
  PLAN_NEEDS_REVISION: 'الخطة تحتاج تعديلاً',
  PLAN_APPROVED: 'الخطة معتمدة — بانتظار البحث النهائي',
  FINAL_NEEDS_REVISION: 'البحث النهائي يحتاج تعديلاً',
  SUBMITTED: 'البحث النهائي قيد المراجعة',
  SCHEDULED: 'مجدول للمناقشة',
  RESULT_APPROVED: 'تم اعتماد نتيجة المناقشة',
  NEEDS_REVISION: 'يحتاج تعديلاً',
}

const UPLOADABLE = ['PLAN_APPROVED', 'FINAL_NEEDS_REVISION', 'SUBMITTED']
const CHUNK_SIZE = 4 * 1024 * 1024
const MAX_FILE = 20 * 1024 * 1024

function committeeNames(raw?: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map((x) => String(x)).filter(Boolean)
  } catch {
    // نص مفصول بفواصل
  }
  return raw.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean)
}

function fmtDate(value?: string | null, withTime = false) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('ar-EG', withTime ? { dateStyle: 'full', timeStyle: 'short' } : { dateStyle: 'full' })
}

function fmtSize(bytes?: number | null) {
  if (!bytes) return ''
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// صفحة بحث التخرج للطالب: الخطة والتسليم ورفع الملف ومعالجته والمناقشة والنتيجة.
export function StudentThesisTab({ fixedAdmissionId }: { fixedAdmissionId?: string } = {}) {
  const [selectedAdmissionId, setSelectedAdmissionId] = useState('')
  return <StudentThesisWorkspace key={fixedAdmissionId || selectedAdmissionId || 'default'} admissionId={fixedAdmissionId || selectedAdmissionId} onSelectAdmission={fixedAdmissionId ? undefined : setSelectedAdmissionId} />
}

function StudentThesisWorkspace({ admissionId, onSelectAdmission }: { admissionId: string; onSelectAdmission?: (id: string) => void }) {
  const { toast } = useToast()
  const [data, setData] = useState<ThesisPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [roomOpen, setRoomOpen] = useState(false)
  const [uploadPct, setUploadPct] = useState<number | null>(null)
  const processingRef = useRef(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  // هوية السجل المعروض (طلب الالتحاق + البرنامج) كما أثبتتها آخر قراءة
  // رسمية ناجحة. تبديل الحساب في تبويب آخر أو تغيّر البرنامج يجب ألا
  // يعرض سجلًا قديمًا ولا سجل الحساب الجديد داخل جلسة العرض القديمة.
  const identityRef = useRef<{ admissionId: string; programId: string } | null>(null)
  // سباق القراءات المتداخلة (استطلاع + إعادة محاولة): الأحدث وحده يطبَّق،
  // وردّ قديم متأخر لا يستعيد سجلًا بعد فقد الصلاحية. وفقد الصلاحية أو
  // تغيّر الهوية حالة revoke ثابتة في هذا المكوّن حتى remount/تحديث
  // الصفحة: لا إعادة قراءة تُظهر الحساب الجديد أو القديم في جلسة العرض
  // نفسها.
  const generationRef = useRef(0)
  const revokedRef = useRef(false)
  const [revoked, setRevoked] = useState(false)

  const load = useCallback(() => {
    if (revokedRef.current) return
    const generation = ++generationRef.current
    const isCurrent = () => generation === generationRef.current && !revokedRef.current
    const revoke = (message: string) => {
      revokedRef.current = true
      setRevoked(true)
      setData(null)
      setRoomOpen(false)
      setLoadError(message)
    }
    api<ThesisPayload>('/api/thesis' + (admissionId ? '?admissionId=' + encodeURIComponent(admissionId) : ''))
      .then((d) => {
        if (!isCurrent()) return
        const next = d.admission ? { admissionId: d.admission.id, programId: d.admission.programId || '' } : null
        const prev = identityRef.current
        if (prev && (!next || next.admissionId !== prev.admissionId || next.programId !== prev.programId)) {
          // فقد صلاحية أو تغيّر حساب/برنامج: يُمحى السجل المعروض كله
          // ولا تُعرض بيانات الهوية الجديدة هنا؛ إعادة التحميل تفتحها
          // بجلستها الحالية.
          revoke('تغيّرت جلسة الحساب أو البرنامج؛ أعد تحميل الصفحة للمتابعة بالحساب الحالي.')
          return
        }
        if (next) identityRef.current = next
        if (['CANCELLED','POSTPONED','COMPLETED'].includes(d.thesis?.defenseSessions?.[0]?.state || '') || (d.thesis?.defenseMode && d.thesis.defenseMode !== 'ACADEMY')) setRoomOpen(false)
        setData(d)
        setLoadError('')
      })
      .catch((e: any) => {
        if (!isCurrent()) return
        // 401/403 فقد صلاحية، و404 يعني أن طلب الالتحاق المطلوب لم يعد
        // يخص هذا الحساب: لا يبقى أي سجل قديم أو زر إجراء منه. ما عداها
        // (شبكة/5xx) فشل مؤقت: يبقى آخر سجل للقراءة فقط مع تعطيل إجراءاته.
        if ([401, 403, 404].includes(Number(e?.status))) {
          revoke((e.message || 'تعذر تحميل بيانات البحث') + '؛ أعد تحميل الصفحة للمتابعة بالحساب الحالي.')
          return
        }
        // فشل مؤقت: أغلق القاعة فورًا. inert وحده لا يفصل أطفال
        // portal المستقلين (قاعة المناقشة وZoom) عن اتصالاتهم، فلا
        // يبقون مركّبين أثناء عرض آخر قراءة رسمية للاطلاع فقط، ولا
        // تُعاد القاعة تلقائيًا عند نجاح إعادة القراءة.
        setRoomOpen(false)
        setLoadError(e.message || 'تعذر تحميل بيانات البحث')
      })
      .finally(() => { if (generation === generationRef.current) setLoading(false) })
  }, [admissionId])
  useEffect(load, [load])

  const thesis = data?.thesis ?? null

  const extractionStatus = thesis?.extractionStatus
  useEffect(() => {
    if (!['UPLOADED', 'EXTRACTING', 'ANALYZING'].includes(extractionStatus || '') && !(thesis?.status === 'SCHEDULED' && thesis.defenseSessions?.length)) return
    const timer = window.setInterval(load, 15000)
    return () => window.clearInterval(timer)
  }, [extractionStatus, thesis?.status, thesis?.defenseSessions?.length, load])

  async function kickProcessing() {
    if (!thesis || processingRef.current) return
    processingRef.current = true
    try {
      await api(`/api/thesis/${thesis.id}/process-step`, { method: 'POST', body: JSON.stringify({ fileVersion: thesis.fileVersion }) })
    } catch {
      toast({ title: 'تعذر استئناف معالجة الملف', variant: 'destructive' })
    } finally { processingRef.current = false; load() }
  }

  const uploadFile = async (file: File) => {
    if (!thesis) return
    const lower = file.name.toLowerCase()
    if (!lower.endsWith('.pdf') && !lower.endsWith('.docx')) {
      toast({ title: 'صيغة غير مدعومة', description: 'يُقبل فقط ملف PDF أو DOCX', variant: 'destructive' })
      return
    }
    if (file.size > MAX_FILE) {
      toast({ title: 'الملف كبير جداً', description: 'الحد الأقصى 20MB', variant: 'destructive' })
      return
    }
    const uploadId = `up_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`
    const total = Math.max(1, Math.ceil(file.size / CHUNK_SIZE))
    setUploadPct(0)
    try {
      for (let i = 0; i < total; i++) {
        const slice = file.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE)
        const fd = new FormData()
        fd.set('thesisId', thesis.id)
        fd.set('fileVersion', String(thesis.fileVersion ?? 0))
        fd.set('uploadId', uploadId)
        fd.set('index', String(i))
        fd.set('total', String(total))
        fd.set('fileName', file.name)
        fd.set('mimeType', file.type || '')
        fd.set('chunk', new File([slice], file.name, { type: file.type }))
        await api('/api/thesis/upload-chunk', { method: 'POST', body: fd })
        setUploadPct(Math.round(((i + 1) / total) * 100))
      }
      const done = new FormData()
      done.set('thesisId', thesis.id)
      done.set('fileVersion', String(thesis.fileVersion ?? 0))
      done.set('uploadId', uploadId)
      done.set('total', String(total))
      done.set('fileName', file.name)
      done.set('mimeType', file.type || '')
      done.set('complete', '1')
      await api('/api/thesis/upload-chunk', { method: 'POST', body: done })
      toast({ title: 'رُفع ملف البحث', description: 'بدأت معالجة الملف (استخراج النص والتحليل) تلقائياً' })
      load()
    } catch (e: any) {
      toast({ title: 'تعذر رفع الملف', description: e.message, variant: 'destructive' })
    } finally {
      setUploadPct(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  if (loading) {
    return (
      <div className="flex h-48 items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" />
      </div>
    )
  }

  if (loadError && !data) {
    return (
      <Card className="border-red-200 bg-red-50">
        <CardContent className="flex flex-col items-center gap-3 p-6 text-center">
          <AlertTriangle className="h-7 w-7 text-red-500" />
          <p className="text-sm font-bold text-red-700">{loadError}</p>
          {revoked ? (
            <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
              <RefreshCw className="ml-1 h-4 w-4" /> إعادة تحميل الصفحة
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={load}>
              <RefreshCw className="ml-1 h-4 w-4" /> إعادة المحاولة
            </Button>
          )}
        </CardContent>
      </Card>
    )
  }

  const admission = data?.admission ?? null
  const gate = data?.thesisGate ?? null
  const plan = data?.thesisPlan ?? null
  const latestTitleRequest = data?.titleRequests?.[0] || null
  const approvedTitle = latestTitleRequest?.status === 'APPROVED' ? latestTitleRequest : null
  const planStageOpen = Boolean(gate?.open) && (!thesis || ['PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(thesis.status))
  const titleStageOpen = Boolean(gate?.open) && (!thesis || ['PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(thesis.status) || data?.canRequestUploadedTitleChange || latestTitleRequest?.changeFromThesisId)
  const canSubmitPlan = planStageOpen && latestTitleRequest?.status !== 'PENDING' && Boolean(approvedTitle || thesis?.title)
  const deadline = data?.deadline ?? null
  const canRequestExtension = Boolean(admission && ['SUPERVISOR_ASSIGNED', 'THESIS'].includes(admission.status) &&
    data?.admissions.some(item => item.id === admission.id && item.enrollmentStatus === 'ACTIVE') &&
    !['SCHEDULED', 'RESULT_APPROVED'].includes(thesis?.status || ''))
  const canSubmitFinal = Boolean(gate?.open && !deadline?.expired && thesis && ['PLAN_APPROVED', 'FINAL_NEEDS_REVISION'].includes(thesis.status))
  const committee = committeeNames(thesis?.committee)
  const outcomes = thesis?.defenseSessions?.[0]?.outcomeDecisions || []
  const lastOutcome = outcomes.at(-1)
  const pendingOutcome = !!lastOutcome && ['CONDITIONAL_PASS','REVISION_REQUIRED','REDEFENSE_REQUIRED'].includes(lastOutcome.kind)
  const showDefense = !!thesis && (!!thesis.defenseDate || thesis.status === 'SCHEDULED' || thesis.status === 'RESULT_APPROVED' || pendingOutcome)
  const inactiveDefense = pendingOutcome || ['CANCELLED','POSTPONED','COMPLETED'].includes(thesis?.defenseSessions?.[0]?.state || '')
  const extraction = thesis?.extractionStatus || null
  const processing = !!extraction && ['UPLOADED', 'EXTRACTING', 'ANALYZING'].includes(extraction)
  const journey = deriveThesisJourney({ admissionStatus: admission?.status, enrollmentStatus: data?.admissions?.find(item => item.id === admission?.id)?.enrollmentStatus, gate, titleRequest: latestTitleRequest, thesis, titleScopeClear: data?.titleScopeClear, deadlineExpired: deadline?.expired })
  const journeyLabels: Record<JourneyState, string> = { DONE: 'مكتمل', CURRENT: 'متاح / قيد الإجراء', BLOCKED: 'مغلق', ATTENTION: 'يحتاج إجراء', HISTORICAL: 'سجل سابق' }
  const journeyColors: Record<JourneyState, string> = { DONE: 'text-emerald-700 bg-emerald-50', CURRENT: 'text-blue-800 bg-blue-50', BLOCKED: 'text-slate-600 bg-slate-100', ATTENTION: 'text-amber-800 bg-amber-50', HISTORICAL: 'text-slate-700 bg-slate-100' }

  const stale = Boolean(loadError && data)
  return (
    <div className="space-y-4">
      {stale && (
        <Card className="border-amber-200 bg-amber-50">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="text-sm font-bold text-amber-800">تعذر تحديث بيانات البحث؛ المعروض أدناه آخر قراءة رسمية للاطلاع فقط، وقد لا يعكس أحدث حالة أو موعد مناقشة، وإجراءاته معطلة حتى تنجح إعادة القراءة.</p>
            <Button variant="outline" size="sm" onClick={load}>
              <RefreshCw className="ml-1 h-4 w-4" /> إعادة المحاولة
            </Button>
          </CardContent>
        </Card>
      )}
      {/* عند تعذر التحديث يبقى السجل للقراءة فقط: fieldset يعطّل كل
          أزرار/حقول الإجراءات، وحجب النقر يمنع روابط التحميل/الاجتماع
          من قراءة قديمة، حتى تنجح إعادة قراءة رسمية. */}
      <fieldset
        disabled={stale}
        inert={stale || undefined}
        aria-disabled={stale || undefined}
        onClickCapture={stale ? (e) => { e.preventDefault(); e.stopPropagation() } : undefined}
        className={stale ? 'pointer-events-none space-y-4 opacity-70' : 'space-y-4'}
      >
      {/* ترويسة المسار */}
      <Card className="border-[#0f2b46]/10 bg-white">
        <CardContent className="space-y-3 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-lg font-black text-[#0f2b46]">
                <ScrollText className="h-5 w-5 text-[#c9a227]" /> بحث التخرج والمناقشة
              </h3>
              <p className="mt-1 text-xs font-bold text-slate-500">
                {admission?.program?.titleAr || admission?.program?.title || 'برنامجك الدراسي'}
                {admission?.reference ? ` · طلب ${admission.reference}` : ''}
              </p>
            </div>
            {thesis && (
              <Badge className={thesis.status === 'RESULT_APPROVED' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]'}>
                {STATUS_LABEL[thesis.status] || thesis.status}
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs font-bold text-slate-600">
            {admission?.supervisorName && (
              <span className="flex items-center gap-1.5">
                <User2 className="h-3.5 w-3.5 text-[#a8841a]" /> المشرف: {admission.supervisorName}
              </span>
            )}
            {deadline?.effective && (
              <span className="flex items-center gap-1.5">
                <CalendarClock className="h-3.5 w-3.5 text-[#a8841a]" /> آخر مهلة لتسليم البحث: {fmtDate(deadline.effective, true)}
              </span>
            )}
          </div>
          {onSelectAdmission && (data?.admissions?.length || 0) > 1 && (
            <div className="space-y-1.5">
              <Label htmlFor="thesis-admission">التسجيل الدراسي</Label>
              <select id="thesis-admission" value={admission?.id || ''} onChange={e => onSelectAdmission(e.target.value)} disabled={uploadPct !== null || roomOpen} className="w-full rounded-lg border border-slate-200 bg-white p-2 text-sm">
                {data?.admissions.map(a => <option key={a.id} value={a.id}>{a.programTitle}{a.reference ? ' — ' + a.reference : ''}{a.enrollmentStatus === 'COMPLETED' ? ' (مكتمل)' : ''}</option>)}
              </select>
            </div>
          )}
          {!admission && (
            <p className="rounded-xl bg-amber-50 p-3 text-xs font-bold leading-relaxed text-amber-800 ring-1 ring-amber-200">
              يظهر مسار بحث التخرج بعد إتمام التسجيل النهائي في البرنامج (سداد الرسوم واعتماد الإدارة وتعيين المشرف).
            </p>
          )}
          {gate && !gate.open && (
            <div className="rounded-xl bg-amber-50 p-3 ring-1 ring-amber-200">
              <p className="flex items-center gap-1.5 text-xs font-black text-amber-800">
                <AlertTriangle className="h-4 w-4" /> مسار التسليم غير مفتوح حاليًا
              </p>
              {gate.reasons.map((reason, index) => <p key={index} className="mt-1 text-[11px] font-bold leading-relaxed text-amber-700">{reason}</p>)}
            </div>
          )}
          {gate?.open && <p className="text-xs font-bold text-emerald-700">استوفيت شروط فتح البحث — لا يُشترط نجاح المعدل التراكمي قبل البحث.</p>}
          {admission && deadline?.effective && <StudentThesisExtensionPanel key={admission.id} admissionId={admission.id} deadline={deadline} requests={data?.extensionRequests || []} canRequest={canRequestExtension} onDone={load} />}
        </CardContent>
      </Card>

      <Card className="border-[#0f2b46]/10 bg-white" dir="rtl">
        <CardContent className="space-y-3 p-4">
          <h4 className="text-sm font-black text-[#0f2b46]">رحلة بحث التخرج</h4>
          <p className="text-xs text-slate-600">تُعرض حالة المراحل لهذا التسجيل من بيانات الأكاديمية؛ لا يفتح هذا العرض صلاحيات التسليم أو المناقشة.</p>
          <ol className="grid gap-2 sm:grid-cols-2">
            {journey.map((stage, index) => (
              <li key={stage.id} className="rounded-lg border border-slate-200 p-3">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="text-xs font-black text-[#0f2b46]">{index + 1}. {stage.title}</span>
                  <span className={'rounded px-2 py-1 text-[10px] font-bold ' + journeyColors[stage.state]}>{journeyLabels[stage.state]}</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">{stage.detail}</p>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      {/* خطة البرنامج الإرشادية للبحث */}
      {plan && (
        <Card className="border-[#0f2b46]/10 bg-white">
          <CardContent className="space-y-2.5 p-5">
            <h4 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
              <BookOpenCheck className="h-4 w-4 text-[#a8841a]" /> دليل البحث الإرشادي: {plan.title}
            </h4>
            {plan.overview && <p className="text-xs font-semibold leading-relaxed text-slate-600">{plan.overview}</p>}
            {plan.objectives.length > 0 && (
              <div>
                <p className="text-[11px] font-black text-slate-500">الأهداف:</p>
                <ul className="mt-1 list-inside list-disc space-y-0.5 text-xs font-semibold text-slate-600">
                  {plan.objectives.map((o, i) => (
                    <li key={i}>{o}</li>
                  ))}
                </ul>
              </div>
            )}
            {plan.sections.length > 0 && (
              <div>
                <p className="text-[11px] font-black text-slate-500">الأقسام المتوقعة:</p>
                <ul className="mt-1 list-inside list-disc space-y-0.5 text-xs font-semibold text-slate-600">
                  {plan.sections.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* البحث الحالي */}
      {thesis && (
        <Card className="border-[#0f2b46]/10 bg-white">
          <CardContent className="space-y-3 p-5">
            <h4 className="text-base font-black text-[#0f2b46]">{thesis.title}</h4>
            <p className="whitespace-pre-wrap break-words text-xs font-semibold leading-relaxed text-slate-600">{thesis.abstract}</p>
            {thesis.fileNote && <p className="break-words text-[11px] font-bold text-slate-400">ملاحظتك عند التسليم: {thesis.fileNote}</p>}
            <p className="text-[11px] font-bold text-slate-400">آخر تحديث: {fmtDate(thesis.updatedAt, true)}</p>

            {/* ملاحظات المراجعة */}
            {(thesis.reviewNotes?.length || thesis.reviewNote) && (
              <div className="space-y-2 border-t border-dashed pt-3">
                <p className="text-xs font-black text-[#0f2b46]">ملاحظات الإدارة والمشرف</p>
                {(thesis.reviewNotes || []).map((n) => (
                  <div key={n.id} className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                    <p className="whitespace-pre-wrap break-words text-xs font-semibold leading-relaxed text-slate-700">{n.note}</p>
                    <p className="mt-1 text-[10px] font-bold text-slate-400">
                      {n.authorName || 'الإدارة'} · {fmtDate(n.createdAt, true)}
                    </p>
                  </div>
                ))}
                {!thesis.reviewNotes?.length && thesis.reviewNote && (
                  <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                    <p className="whitespace-pre-wrap break-words text-xs font-semibold leading-relaxed text-slate-700">{thesis.reviewNote}</p>
                  </div>
                )}
              </div>
            )}

            <ThesisPlanHistory key={thesis.id} thesisId={thesis.id} updatedAt={thesis.updatedAt} />
            <ThesisDrafts key={'draft-' + thesis.id} thesisId={thesis.id} updatedAt={thesis.updatedAt} />
            <ThesisSupervision key={'supervision-' + thesis.id} thesisId={thesis.id} updatedAt={thesis.updatedAt} />
            <ThesisFileReport {...thesis} />
            {/* ملف البحث والمعالجة */}
            {UPLOADABLE.includes(thesis.status) && (
              <div className="space-y-2.5 border-t border-dashed pt-3">
                <p className="flex items-center gap-1.5 text-xs font-black text-[#0f2b46]">
                  <FileText className="h-4 w-4 text-[#a8841a]" /> ملف البحث النهائي (PDF أو DOCX — حتى 20MB)
                </p>
                {thesis.fileName ? (
                  <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-xs font-bold text-slate-600">
                    <div className="min-w-0 max-w-full rounded-md bg-slate-100 px-2 py-1 text-slate-600">
                      <span className="block whitespace-normal [overflow-wrap:anywhere]" dir="auto">{thesis.fileName}</span>
                      {thesis.fileSize ? <span className="block text-[10px]" dir="ltr">{fmtSize(thesis.fileSize)}</span> : null}
                    </div>
                    {thesis.downloadUrl && (
                      <a href={thesis.downloadUrl} className="font-black text-[#a8841a] underline" target="_blank" rel="noreferrer">
                        تحميل الملف
                      </a>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] font-bold text-amber-700">لم يُرفع ملف البحث بعد — ارفعه ليتم تحليله قبل المناقشة.</p>
                )}
                {extraction === 'READY' && (
                  <p className="flex items-center gap-1.5 text-[11px] font-black text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    اكتملت معالجة الملف{thesis.pageCount ? ` — ${thesis.pageCount} صفحة` : ''}{thesis.wordCount ? ` · ${thesis.wordCount} كلمة` : ''}
                  </p>
                )}
                {processing && (
                  <p className="flex items-center gap-1.5 text-[11px] font-black text-[#a8841a]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    جارٍ استخراج نص الملف وتحليله…
                    {thesis.extractionTotalPages ? ` (${thesis.extractionPagesDone || 0}/${thesis.extractionTotalPages} صفحة)` : ''}
                  </p>
                )}
                {extraction === 'FAILED' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[11px] font-black text-red-600">فشلت معالجة الملف{thesis.extractionError ? `: ${thesis.extractionError}` : ''}</p>
                    <Button size="sm" variant="outline" onClick={() => void kickProcessing()}>
                      <RefreshCw className="ml-1 h-3.5 w-3.5" /> إعادة المحاولة
                    </Button>
                  </div>
                )}
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.docx"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (f) void uploadFile(f)
                    }}
                  />
                  <Button size="sm" variant="outline" disabled={uploadPct !== null || !gate?.open || (thesis.status === 'SUBMITTED' && (Boolean(thesis.fileName) || Boolean(deadline?.expired)))} onClick={() => fileInputRef.current?.click()} className="font-black">
                    {uploadPct !== null ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <FileUp className="ml-1 h-4 w-4" />}
                    {uploadPct !== null ? `جارٍ الرفع… ${uploadPct}%` : thesis.fileName ? 'استبدال الملف' : 'رفع ملف البحث'}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {isMandatoryThesisTitle(latestTitleRequest) && latestTitleRequest && <Card className="border-amber-200 bg-amber-50" dir="rtl">
        <CardContent className="space-y-1 p-4 text-sm">
          <h4 className="font-bold text-amber-900">عنوان معيّن بقرار أكاديمي إلزامي</h4>
          <p className="font-bold">{latestTitleRequest.proposedTitle}</p>
          <p>مرجع القرار: {latestTitleRequest.mandatoryPolicyRef}</p>
          <p>السبب: {latestTitleRequest.rationale}</p>
          <p className="text-xs">يمكنك إعداد الخطة بهذا العنوان. لمراجعة الإلزام، تواصل مع الإدارة؛ لا يلغيه اقتراح عنوان بديل.</p>
        </CardContent>
      </Card>}
      {/* اختيار العنوان واعتماده قبل خطة البحث */}
      {admission && titleStageOpen && (
        <ThesisTitleChoice
          key={admission.id + ':' + (latestTitleRequest?.id || 'new') + ':' + (latestTitleRequest?.status || '')}
          admissionId={admission.id}
          programId={admission.programId}
          topics={data?.topics || []}
          requests={data?.titleRequests || []}
          suggestions={data?.titleSuggestions || []}
          scopeClear={Boolean(data?.titleScopeClear)}
          fileLocked={Boolean(thesis?.fileName || thesis?.downloadUrl)}
          uploadedChange={data?.canRequestUploadedTitleChange && thesis ? { thesisId: thesis.id, fileVersion: thesis.fileVersion ?? 0 } : undefined}
          existingTitle={thesis?.title}
          onDone={load}
        />
      )}

      {/* نموذج التسليم */}
      {admission && (canSubmitPlan || canSubmitFinal) && (
        <ThesisSubmitForm
          key={`${thesis?.id || 'new'}-${canSubmitFinal ? 'FINAL' : 'PLAN'}-${thesis?.planVersion ?? 0}-${thesis?.fileVersion ?? 0}-${approvedTitle?.id || ''}-${approvedTitle?.proposedTitle || ''}`}
          stage={canSubmitFinal ? 'FINAL' : 'PLAN'}
          admissionId={admission.id}
          finalFileReady={!canSubmitFinal || Boolean(thesis?.downloadUrl && (thesis.revisionRequestedVersion == null || (thesis.fileVersion ?? 0) > thesis.revisionRequestedVersion))}
          topicRequestId={!canSubmitFinal ? approvedTitle?.id : undefined}
          planVersion={thesis?.planVersion ?? 0}
          thesisId={thesis?.id}
          fileVersion={thesis?.fileVersion}
          initialTitle={canSubmitFinal ? thesis?.title || '' : approvedTitle?.proposedTitle || thesis?.title || ''}
          initialAbstract={thesis?.abstract || ''}
          onDone={load}
        />
      )}
      {thesis?.status === 'PLAN_SUBMITTED' && (
        <Card className="border-[#0f2b46]/10 bg-[#fbf8ef]">
          <CardContent className="p-4 text-center text-xs font-bold leading-relaxed text-slate-600">
            خطتك بانتظار اعتماد الإدارة/المشرف — ستظهر هنا ملاحظاتهم وقرارهم فور صدوره، وبعد الاعتماد يمكنك رفع ملف البحث النهائي ثم تسليمه.
          </CardContent>
        </Card>
      )}
      {thesis?.status === 'SUBMITTED' && (
        <Card className="border-[#0f2b46]/10 bg-[#fbf8ef]">
          <CardContent className="p-4 text-center text-xs font-bold leading-relaxed text-slate-600">
            بحثك النهائي قيد مراجعة الإدارة — عند جدولة المناقشة سيصلك إشعار بالموعد واللجنة وستفتح هنا قاعة المناقشة.
          </CardContent>
        </Card>
      )}

      {/* المناقشة */}
      {showDefense && thesis && (
        <Card className="border-[#c9a227]/40 bg-[#0f2b46] text-white">
          <CardContent className="space-y-3 p-5">
            <h4 className="flex items-center gap-2 text-base font-black">
              <Gavel className="h-5 w-5 text-[#e0b83a]" /> مناقشة بحث التخرج
            </h4>
            <div className="space-y-1.5 text-xs font-bold text-white/85">
              <p className="flex items-center gap-1.5">
                <CalendarClock className="h-4 w-4 text-[#e0b83a]" /> {pendingOutcome ? 'المحاولة السابقة مكتملة؛ يلزم تنفيذ القرار أدناه' : thesis.defenseSessions?.[0]?.state === 'COMPLETED' ? 'انتهت المحاولة' : inactiveDefense ? (thesis.defenseSessions?.[0]?.state === 'CANCELLED' ? 'أُلغي الموعد السابق — لا يوجد موعد نافذ' : 'تأجلت المناقشة — بانتظار موعد جديد') : <>الموعد: {fmtDate(thesis.defenseDate, true)}</>}
              </p>
              <p>طريقة المناقشة: {defenseModes[thesis.defenseMode || 'ACADEMY']} {thesis.defenseLocation}</p>
              {committee.length > 0 && (
                <p className="flex items-start gap-1.5">
                  <Users2 className="mt-0.5 h-4 w-4 shrink-0 text-[#e0b83a]" /> اللجنة: {committee.join('، ')}
                </p>
              )}
              {thesis.agentMember && <p>عضو الوكيل الدولي: {thesis.agentMember}</p>}
              {thesis.defenseStatus === 'COMPLETED' && (
                <p className="flex items-center gap-1.5 text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" /> اكتملت المناقشة{thesis.defenseCompletedAt ? ` — ${fmtDate(thesis.defenseCompletedAt, true)}` : ''}
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {!inactiveDefense && (!thesis.defenseMode || thesis.defenseMode === 'ACADEMY') && <Button onClick={() => setRoomOpen(true)} className="bg-[#c9a227] font-black text-black hover:bg-[#e0b83a]">
                <Video className="ml-1 h-4 w-4" /> دخول قاعة المناقشة
              </Button>}
              {!stale && !inactiveDefense && thesis.status === 'SCHEDULED' && thesis.defenseMode === 'ZOOM' && thesis.defenseSessions?.[0]?.id && <DefenseZoomJoin key={thesis.defenseSessions[0].id} sessionId={thesis.defenseSessions[0].id} title={thesis.title} />}
              {!inactiveDefense && thesis.defenseMeetingUrl && (thesis.defenseMode !== 'ZOOM' || !thesis.defenseSessions?.length) && (
                <a
                  href={thesis.defenseMeetingUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/40 px-3 py-2 text-xs font-black text-white transition hover:bg-white/10">
                  <ExternalLink className="h-4 w-4" /> دخول الاجتماع الخارجي
                </a>
              )}
              {thesis.recordingUrl && (
                <a
                  href={thesis.recordingUrl}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/40 px-3 py-2 text-xs font-black text-white transition hover:bg-white/10">
                  <FileText className="h-4 w-4" /> تسجيل المناقشة
                </a>
              )}
            </div>
            {(thesis.aiScore != null || thesis.aiRecommendation) && (
              <div className="rounded-xl bg-white/10 p-3 text-xs font-bold leading-relaxed">
                <p className="flex items-center gap-1.5 font-black text-[#e0b83a]">
                  <Sparkles className="h-4 w-4" /> تقييم خبير الذكاء الاصطناعي{thesis.aiScore != null ? `: ${thesis.aiScore}/100` : ''}
                </p>
                {thesis.aiRecommendation && <p className="mt-1 whitespace-pre-wrap break-words text-white/85">{thesis.aiRecommendation}</p>}
              </div>
            )}
            {thesis.defenseMinutes && (
              <details className="rounded-xl bg-white/10 p-3">
                <summary className="cursor-pointer text-xs font-black text-[#e0b83a]">محضر جلسة المناقشة</summary>
                <p className="mt-2 whitespace-pre-wrap break-words text-xs font-semibold leading-relaxed text-white/85">{thesis.defenseMinutes}</p>
              </details>
            )}
            {pendingOutcome && lastOutcome && <div className="rounded-xl bg-white/10 p-3 text-xs leading-relaxed"><p className="font-black text-[#e0b83a]">{lastOutcome.kind === 'CONDITIONAL_PASS' ? 'اجتياز مشروط بإقرار التعديلات' : lastOutcome.kind === 'REVISION_REQUIRED' ? 'تعديلات جوهرية ثم إعادة المناقشة' : 'إعادة المناقشة مطلوبة'}</p><p className="whitespace-pre-wrap">{lastOutcome.studentInstructions}</p><p>ليست نتيجة تخرج نهائية. راجع إجراءات النسخة والموعد في المنصة.</p></div>}
            {thesis.status === 'RESULT_APPROVED' && thesis.resultScore != null && (
              <div className="flex items-center gap-3 rounded-xl bg-white/10 p-3">
                <span className="text-2xl font-black text-[#e0b83a]">{thesis.resultScore}</span>
                <span className="text-xs font-bold leading-relaxed">
                  الدرجة النهائية للمناقشة
                  {thesis.writtenScore != null && <p>{writtenScoreLabel(thesis.writtenScoreCommitteeRecorded)}: {thesis.writtenScore}/100</p>}
                  <br />
                  {thesisResultLabel(thesis.passed)}
                </span>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* نافذة قاعة المناقشة */}
      {/* عند الفشل المؤقت لا يُركَّب حوار القاعة أصلًا: portal الحوار يخرج
          من DOM الـfieldset، فإبقاؤه مركّبًا مع inert يترك DefenseRoom
          حيًا باتصالاته. فك التركيب يغلقه، وroomOpen أُغلق عند الفشل
          فلا يعيد الفتح تلقائيًا بعد العودة. */}
      {!stale && <Dialog open={roomOpen && !inactiveDefense && (!thesis?.defenseMode || thesis.defenseMode === 'ACADEMY')} onOpenChange={setRoomOpen}>
        <DialogContent className="max-h-[95vh] max-w-4xl overflow-y-auto" dir="rtl" inert={stale || undefined}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]">
              <Video className="h-5 w-5 text-[#a8841a]" /> قاعة مناقشة بحث التخرج
            </DialogTitle>
            <DialogDescription>{thesis?.title}</DialogDescription>
          </DialogHeader>
          {thesis && roomOpen && !stale && !inactiveDefense && (!thesis.defenseMode || thesis.defenseMode === 'ACADEMY') && (
            <DefenseRoom
              key={thesis.defenseSessions?.[0]?.id || thesis.id}
              expectedSessionId={thesis.defenseSessions?.[0]?.id}
              thesis={{
                id: thesis.id,
                title: thesis.title,
                abstract: thesis.abstract,
                defenseDate: thesis.defenseDate,
                committee: thesis.committee,
                agentMember: thesis.agentMember,
                defenseMeetingUrl: thesis.defenseMeetingUrl,
                defenseStatus: thesis.defenseStatus,
                aiScore: thesis.aiScore,
                aiRecommendation: thesis.aiRecommendation,
                defenseMinutes: thesis.defenseMinutes,
              }}
              mode="student"
              onFinished={load}
            />
          )}
        </DialogContent>
      </Dialog>}
      </fieldset>
    </div>
  )
}

function ThesisTitleChoice({ admissionId, programId, topics, requests, suggestions, scopeClear, fileLocked, uploadedChange, existingTitle, onDone }: {
  admissionId: string
  programId: string
  topics: ResearchTopic[]
  requests: ResearchTitleRequest[]
  suggestions: ResearchTitleSuggestion[]
  scopeClear: boolean
  fileLocked: boolean
  uploadedChange?: { thesisId: string; fileVersion: number }
  existingTitle?: string
  onDone: () => void
}) {
  const { toast } = useToast()
  const latest = requests[0]
  const [topicId, setTopicId] = useState('')
  const [proposedTitle, setProposedTitle] = useState('')
  const [rationale, setRationale] = useState('')
  const [busy, setBusy] = useState(false)
  const selectedTopic = topics.find(t => 'bank:' + t.id === topicId)
  const selectedSuggestion = suggestions.find(t => 'staff:' + t.id === topicId)
  const canPropose = scopeClear && (!fileLocked || Boolean(uploadedChange)) && !isMandatoryThesisTitle(latest) && latest?.status !== 'PENDING' && (latest?.status !== 'APPROVED' || Boolean(existingTitle) || isReleasedMandatoryTitle(latest))
  const labels: Record<string, string> = { PENDING: 'بانتظار الاعتماد', APPROVED: 'معتمد', NEEDS_REVISION: 'يحتاج تعديلًا', REJECTED: 'مرفوض' }
  const submit = async () => {
    if (!canPropose || (!selectedTopic && !selectedSuggestion && !proposedTitle.trim()) || !rationale.trim() || (uploadedChange && rationale.trim().length < 10)) return
    setBusy(true)
    try {
      await api('/api/thesis/topics', {
        method: 'POST', body: JSON.stringify({ admissionId, programId, topicId: selectedTopic?.id, suggestionId: selectedSuggestion?.id, proposedTitle: proposedTitle.trim(), rationale: rationale.trim(), ...(uploadedChange ? { postUploadChange: true, ...uploadedChange } : {}) }),
      })
      toast({ title: 'تم تقديم مقترح عنوان البحث', description: 'ستظهر نتيجة المراجعة هنا قبل إرسال الخطة.' })
      onDone()
    } catch (e: any) {
      toast({ title: 'تعذر تقديم العنوان', description: e.message, variant: 'destructive' })
    } finally { setBusy(false) }
  }
  return (
    <Card className="border-[#0f2b46]/10 bg-white">
      <CardContent className="space-y-3 p-5">
        <h4 className="text-sm font-black text-[#0f2b46]">اختيار واعتماد عنوان البحث</h4>
        <p className="text-xs font-semibold text-slate-600">عناوين الأكاديمية اختيارية افتراضيًا، إلا عند صدور قرار أكاديمي إلزامي صريح لهذا التسجيل.</p>
        {!scopeClear && <p className="text-xs font-bold text-amber-700">يوجد التباس في تسجيل البرنامج؛ راجع الإدارة قبل تغيير العنوان.</p>}
        {fileLocked && <p className="text-xs text-amber-700">{uploadedChange ? 'يمكن تقديم طلب رسمي لتغيير العنوان. تبقى النسخة الحالية كما هي حتى الموافقة؛ عند الاعتماد تُحفظ في الأرشيف وتُعاد مراجعة الخطة والملف الجديد.' : 'بعد رفع الملف، يظل العنوان ثابتًا لحماية النسخة المرفوعة.'}</p>}
        {existingTitle && !fileLocked && <p className="text-xs text-slate-600">طلب تغيير العنوان لا يغيّر الخطة المعتمدة إلا بعد موافقة الإدارة، وعندها تعاد مراجعة الخطة.</p>}
        {latest && <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-xs">
          <Badge variant="outline">{labels[latest.status] || latest.status}</Badge>
          <p className="font-bold text-[#0f2b46]">{latest.proposedTitle}</p>
          {latest.changeFromThesisId && <p>طلب تغيير من «{latest.changeFromTitle}» — نسخة {latest.changeFromFileVersion}</p>}
          {latest.adminNote && <p className="whitespace-pre-wrap text-slate-600">{latest.adminNote}</p>}
          {isReleasedMandatoryTitle(latest) && <p className="text-emerald-800">أُلغي الإلزام: {latest.mandatoryRevocationReason}. يبقى العنوان السابق معتمدًا واختياريًا، وأي تغيير يحتاج اعتمادًا.</p>}
        </div>}
        {canPropose && <>
          {!uploadedChange && <ThesisTitleAssistance admissionId={admissionId} disabled={busy} onChoose={topic => {
            setTopicId(''); setProposedTitle(topic.title)
          }} />}
          <div className="space-y-1">
            <Label htmlFor="research-topic">اختر عنوانًا مقترحًا أو اكتب عنوانك</Label>
            <select id="research-topic" value={topicId} onChange={e => setTopicId(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white p-2 text-sm">
              <option value="">اقتراح عنوان خاص بي</option>
              {topics.map(t => <option key={'bank:' + t.id} value={'bank:' + t.id}>{t.title}</option>)}
              {suggestions.map(t => <option key={'staff:' + t.id} value={'staff:' + t.id}>{t.title} — مقترح خاص من {t.proposedByName}</option>)}
            </select>
          </div>
          {selectedTopic ? <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
            {selectedTopic.description && <p>{selectedTopic.description}</p>}
            {selectedTopic.methodology && <p className="mt-1">المنهجية المقترحة: {selectedTopic.methodology}</p>}
          </div> : selectedSuggestion ? <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
            <p>مقترح اختياري من {selectedSuggestion.proposedByName} ({selectedSuggestion.proposedByRole === 'ADMIN' ? 'الإدارة' : 'المشرف'})</p>
            <p>{selectedSuggestion.rationale}</p>
          </div> : <Input value={proposedTitle} onChange={e => setProposedTitle(e.target.value)} maxLength={260} placeholder="عنوان البحث الذي تقترحه" />}
          <Label>سبب اختيار العنوان</Label>
          <Textarea value={rationale} onChange={e => setRationale(e.target.value)} maxLength={1500} rows={3} placeholder="وضح أهمية الموضوع وملاءمته لتخصصك" />
          <Button onClick={submit} disabled={busy || (!selectedTopic && !selectedSuggestion && !proposedTitle.trim()) || !rationale.trim() || (Boolean(uploadedChange) && rationale.trim().length < 10)} className="w-full bg-[#0f2b46] text-white">
            {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null}{existingTitle ? 'طلب اعتماد عنوان بديل' : 'إرسال العنوان للاعتماد'}
          </Button>
        </>}
        {latest?.status === 'PENDING' && <p className="text-xs text-amber-700">{latest.changeFromThesisId ? 'طلب التغيير قيد المراجعة؛ لم يتغير البحث المرفوع.' : 'انتظر قرار الإدارة قبل إرسال الخطة.'}</p>}
        {requests.length > 1 && <details className="text-xs text-slate-600">
          <summary className="cursor-pointer font-bold">سجل مقترحات العنوان السابقة</summary>
          {requests.slice(1).map(r => <div key={r.id} className="mt-2 rounded-lg bg-slate-50 p-2">
            <p className="font-bold">{r.proposedTitle} — {labels[r.status] || r.status}</p>
            {r.adminNote && <p>{r.adminNote}</p>}
            {r.mandatoryPolicyRef && <p>مرجع قرار الإلزام: {r.mandatoryPolicyRef}{r.mandatoryRevokedAt ? ' — أُلغي الإلزام: ' + (r.mandatoryRevocationReason || '') : ''}</p>}
          </div>)}
        </details>}
      </CardContent>
    </Card>
  )
}

function ThesisSubmitForm({
  stage,
  admissionId,
  finalFileReady,
  topicRequestId,
  planVersion,
  thesisId,
  fileVersion,
  initialTitle,
  initialAbstract,
  onDone,
}: {
  stage: 'PLAN' | 'FINAL'
  admissionId: string
  finalFileReady: boolean
  topicRequestId?: string
  planVersion: number
  thesisId?: string
  fileVersion?: number
  initialTitle: string
  initialAbstract: string
  onDone: () => void
}) {
  const { toast } = useToast()
  const title = initialTitle
  const [abstract, setAbstract] = useState(initialAbstract)
  const [fileNote, setFileNote] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!title.trim() || abstract.trim().length < 50) {
      toast({ title: 'بيانات ناقصة', description: 'العنوان مطلوب والملخص لا يقل عن 50 حرفاً', variant: 'destructive' })
      return
    }
    if (stage === 'FINAL' && !finalFileReady) return
    setBusy(true)
    try {
      await api('/api/thesis', {
        method: 'POST',
        body: JSON.stringify({ title: title.trim(), abstract: abstract.trim(), fileNote: fileNote.trim(), stage, admissionId, topicRequestId, ...(stage === 'PLAN' ? { planVersion } : { thesisId, fileVersion }) }),
      })
      toast({
        title: stage === 'PLAN' ? 'سُلّمت خطة البحث' : 'سُلّم البحث النهائي',
        description: 'وصلت الإدارة وستظهر ملاحظاتهم هنا فور مراجعتها',
      })
      onDone()
    } catch (e: any) {
      toast({ title: 'تعذر التسليم', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="border-[#0f2b46]/10 bg-white">
      <CardContent className="space-y-3 p-5">
        <h4 className="text-sm font-black text-[#0f2b46]">{stage === 'PLAN' ? 'تسليم خطة البحث' : 'تسليم البحث النهائي'}</h4>
        <div className="space-y-1.5">
          <Label>عنوان البحث *</Label>
          <Input value={title} readOnly placeholder="عنوان بحث التخرج" maxLength={300} />
          {stage === 'FINAL' && <p className="text-[11px] text-slate-500">العنوان المعتمد ثابت؛ اطلب من الإدارة إعادة فتح الخطة إذا احتجت تعديله.</p>}
        </div>
        <div className="space-y-1.5">
          <Label>ملخص البحث * (50 حرفاً على الأقل — {abstract.trim().length} حرف)</Label>
          <Textarea value={abstract} onChange={(e) => setAbstract(e.target.value)} rows={5} maxLength={4000} placeholder="اكتب ملخصاً واضحاً لمشكلة البحث وأهدافه ومنهجيته…" />
        </div>
        <div className="space-y-1.5">
          <Label>ملاحظة للإدارة (اختياري)</Label>
          <Input value={fileNote} onChange={(e) => setFileNote(e.target.value)} maxLength={600} />
        </div>
        <Button onClick={submit} disabled={busy || !finalFileReady} className="w-full bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
          {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <FileUp className="ml-2 h-4 w-4" />}
          {stage === 'PLAN' ? 'إرسال الخطة للاعتماد' : fileVersion ? `تأكيد تسليم النسخة ${fileVersion} من البحث` : 'إرسال البحث النهائي'}
        </Button>
        {stage === 'FINAL' && (
          <p className="text-[11px] font-bold leading-relaxed text-slate-400">ارفع ملف البحث النهائي (PDF/DOCX) قبل التسليم. لا يمكن استبدال النسخة المسلّمة إلا بطلب مراجعة من الإدارة.</p>
        )}
      </CardContent>
    </Card>
  )
}
