'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/lib/store'
import { useToast } from '@/hooks/use-toast'
import { useAdminActionDialog } from '@/components/aact/AdminActionDialog'
import CertificateStampEditor, {
  parseCertificateStampLayout,
  serializeCertificateStampLayout,
  type CertificateStampField,
  type CertificateStampLayout,
} from '@/components/aact/CertificateStampEditor'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  Award, BookOpenCheck, CheckCircle2, CreditCard, Download, ExternalLink, Eye, FileText,
  IdCard, Layers, Loader2, Mail, Plus, RefreshCw, RotateCcw, Send, ShieldAlert, Sparkles, Trash2, Upload, UserCheck, Users, XCircle, Zap,
} from 'lucide-react'

const ADMIN_RUBRIC_CRITERIA = [
  { key: 'originality', labelAr: 'الأصالة والإضافة العلمية' },
  { key: 'methodology', labelAr: 'سلامة المنهجية البحثية' },
  { key: 'references', labelAr: 'حداثة التوثيق والمراجع' },
  { key: 'resultsClarity', labelAr: 'وضوح النتائج والتحليل' },
  { key: 'language', labelAr: 'السلامة اللغوية والتنظيم' },
] as const

interface AiPreScreenData {
  score: number
  readinessLabel: string
  provider: 'ai' | 'heuristic'
  summary: string
  manuscriptReader?: string
  manuscriptWordCount?: number
  rubricTotal?: number
  acceptanceThreshold?: number
  submissionRevision?: number
  manuscriptTruncated?: boolean
  coverageNoteAr?: string
  advisoryNoteAr?: string
  recommendationAr?: string
  criteria?: Array<{ key: string; labelAr: string; score: number; max: number; justification: string; evidence: string }>
  strengths?: string[]
  weaknesses?: string[]
  requiredRevisions?: string[]
  checklist: Array<{ item: string; passed: boolean; note: string }>
  recommendedReviewerIds: string[]
  recommendedReviewers: Array<{ id: string; name: string; specialty: string | null; reason: string }>
  screenedAt: string
}

interface AdminResearchData {
  page: number
  hasMore: boolean
  program: {
    id: string
    slug: string
    titleAr: string
    accreditationFeeUsd: number
    peerReviewFeeUsd: number
    fastTrackReviewFeeUsd?: number
    standardReviewDays?: number
    fastTrackReviewDays?: number
    annualValidityMonths: number
    minReviewersForPublish?: number
    renewalFeeUsd?: number
    reviewAcceptanceThreshold?: number
  }
  stats: {
    pendingApplications: number
    awaitingPaymentApplications: number
    activeResearchers: number
    expiredResearchers: number
    pendingPublications: number
    pendingPeerReviews: number
    publishedResearch: number
    activeReviewers: number
    publishedIssues?: number
  }
  applications: Array<{
    id: string
    reference: string
    fullName: string
    fullNameEn?: string | null
    email: string
    phone: string
    country: string
    status: string
    createdAt: string
    files: Array<{ id: string; docType: string; fileName: string; downloadUrl?: string | null }>
    payments: Array<{ id: string; invoiceNo: string; purpose: string; status: string; amount: number; waivedAmount?: number; receiptNo?: string | null }>
    academicResearcherProfile?: { id: string; status: string; expiresAt: string; slug: string } | null
  }>
  researchers: Array<{
    id: string
    userId: string
    slug: string
    fullName: string
    fullNameEn?: string | null
    titleAr?: string | null
    specialization?: string | null
    institution?: string | null
    country?: string | null
    orcidId?: string | null
    googleScholarUrl?: string | null
    status: string
    effectiveStatus: 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'DELETED'
    accreditedAt: string
    expiresAt: string
    revokedAt?: string | null
    revokedReason?: string | null
    deletedAt?: string | null
    deletedReason?: string | null
    hasStampedCertificate: boolean
    hasUploadedCertificate: boolean
    hasIdCard: boolean
    idCardFileName?: string | null
    user: { id: string; name: string; email: string; phone?: string | null }
    certificate?: {
      id: string
      serial: string
      qrToken: string
      valid: boolean
      qrPosition?: string | null
      qrSize?: string | null
      uploadedFileKey?: string | null
      stampedFileKey?: string | null
    } | null
    _count: { submissions: number }
  }>
  submissions: Array<{
    id: string
    track: 'PUBLICATION' | 'PEER_REVIEW'
    reviewSpeed?: 'STANDARD' | 'FAST_TRACK' | string
    paperSerial?: string | null
    viewsCount?: number
    downloadsCount?: number
    title: string
    titleEn?: string | null
    abstract: string
    keywords?: string | null
    specialization?: string | null
    fileName: string
    mimeType: string
    size: number
    revisionNumber: number
    declaredPeerReviewed: boolean
    committeeNames?: string | null
    committeeProofFileName?: string | null
    reviewFeeCents: number
    status: string
    adminNote?: string | null
    decisionReason?: string | null
    resubmission?: { resubmissionOfId: string; resubmissionOfTitle: string; changeStatement: string } | null
    publishedAt?: string | null
    pubCertFileName?: string | null
    journalIssueId?: string | null
    journalIssue?: { id: string; volumeNumber: number; issueNumber: number; year: number; titleAr: string; status: string } | null
    aiPreScreen?: AiPreScreenData | null
    createdAt: string
    researcher: { id: string; fullName: string; slug: string; titleAr?: string | null; specialization?: string | null; status: string }
    reviewPayment?: { id: string; invoiceNo: string; status: string; amount: number; waivedAmount?: number; receiptNo?: string | null } | null
    peerReviewReadiness?: {
      canPublish: boolean
      code: string
      reason: string
      currentRevision: number
      currentActiveAssignmentsCount: number
      currentPendingCount: number
      currentSubmittedCount: number
      currentApprovedCount: number
      currentNonApprovedCount: number
      previousVersionSubmittedCount: number
    }
    assignments: Array<{
      id: string
      status: string
      verdict?: string | null
      notes?: string | null
      parsedRubricScores?: Record<string, number> | null
      rubricTotal?: number | null
      hasAppreciationCert?: boolean
      appreciationCertFileName?: string | null
      submissionRevision?: number
      isCurrentVersion?: boolean
      reportFileName?: string | null
      invitedAt: string
      submittedAt?: string | null
      expiresAt: string
      reviewer: { id: string; name: string; email: string; specialty?: string | null }
    }>
  }>
  reviewers: Array<{
    id: string
    name: string
    email: string
    specialty?: string | null
    institution?: string | null
    phone?: string | null
    active: boolean
    _count: { assignments: number }
  }>
  journalIssues?: Array<{
    id: string
    volumeNumber: number
    issueNumber: number
    year: number
    titleAr: string
    titleEn?: string | null
    description?: string | null
    status: 'DRAFT' | 'PUBLISHED' | string
    publishedAt?: string | null
    _count: { submissions: number }
  }>
}

const APP_STATUS_AR: Record<string, { label: string; cls: string }> = {
  UNDER_REVIEW: { label: 'قيد الدراسة', cls: 'bg-amber-100 text-amber-800' },
  PENDING: { label: 'جديد', cls: 'bg-blue-100 text-blue-800' },
  AWAITING_TUITION: { label: 'مقبول — بانتظار السداد', cls: 'bg-indigo-100 text-indigo-800' },
  CERTIFIED: { label: 'معتمد ومفعّل', cls: 'bg-emerald-100 text-emerald-800' },
  REJECTED: { label: 'مرفوض', cls: 'bg-red-100 text-red-700' },
  DOCUMENTS_NEED_REPLACEMENT: { label: 'بانتظار استبدال مرفقات', cls: 'bg-orange-100 text-orange-800' },
}

const RESEARCHER_STATUS_AR: Record<string, { label: string; cls: string }> = {
  ACTIVE: { label: 'اعتماد سنوي سارٍ', cls: 'bg-emerald-100 text-emerald-800' },
  EXPIRED: { label: 'منتهي الصلاحية', cls: 'bg-amber-100 text-amber-800' },
  REVOKED: { label: 'اعتماد ملغى', cls: 'bg-red-100 text-red-700' },
  DELETED: { label: 'محذوف', cls: 'bg-slate-200 text-slate-700' },
}

const SUB_STATUS_AR: Record<string, { label: string; cls: string }> = {
  SUBMITTED: { label: 'بانتظار مراجعة الإدارة', cls: 'bg-amber-100 text-amber-800' },
  AWAITING_REVIEW_FEE: { label: 'بانتظار سداد رسوم التحكيم', cls: 'bg-orange-100 text-orange-800' },
  IN_REVIEW: { label: 'قيد التحكيم العلمي', cls: 'bg-blue-100 text-blue-800' },
  REVISIONS_REQUIRED: { label: 'مطلوب تعديلات من الباحث', cls: 'bg-purple-100 text-purple-800' },
  PUBLISHED: { label: 'منشور للجمهور', cls: 'bg-emerald-100 text-emerald-800' },
  REJECTED: { label: 'مرفوض', cls: 'bg-red-100 text-red-700' },
  DELETED: { label: 'محذوف', cls: 'bg-slate-200 text-slate-700' },
}

const VERDICT_AR: Record<string, { label: string; cls: string }> = {
  APPROVED: { label: 'توصية بالقبول والنشر', cls: 'bg-emerald-100 text-emerald-800' },
  REVISIONS_REQUIRED: { label: 'توصية بالتعديل', cls: 'bg-amber-100 text-amber-800' },
  REJECTED: { label: 'توصية بالرفض', cls: 'bg-red-100 text-red-700' },
}

const RESEARCHER_STAMP_FIELDS: CertificateStampField[] = ['qr', 'serial']

export function AdminAcademicResearchTab() {
  const { toast } = useToast()
  const { confirmAction, promptAction, dialog: actionDialog } = useAdminActionDialog()
  const [data, setData] = useState<AdminResearchData | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [includeDeleted, setIncludeDeleted] = useState(false)
  const [subTab, setSubTab] = useState('applications')
  const [search, setSearch] = useState('')

  // Reviewers form
  const [newReviewer, setNewReviewer] = useState({ name: '', email: '', specialty: '', institution: '', phone: '' })
  const [addingReviewer, setAddingReviewer] = useState(false)

  // Journal Issue form
  const [newIssue, setNewIssue] = useState({
    volumeNumber: '1',
    issueNumber: '1',
    year: String(new Date().getFullYear()),
    titleAr: '',
    titleEn: '',
    description: '',
    publishNow: true,
  })
  const [creatingIssue, setCreatingIssue] = useState(false)

  // Assign reviewers modal
  const [assignModalSub, setAssignModalSub] = useState<AdminResearchData['submissions'][number] | null>(null)
  const [selectedReviewerIds, setSelectedReviewerIds] = useState<string[]>([])
  const [assigning, setAssigning] = useState(false)
  const [lastReviewLinks, setLastReviewLinks] = useState<Array<{ reviewerName: string; reviewerEmail: string; reviewPath: string; emailSent: boolean }>>([])

  // Certificate QR Stamp Editor modal (reuses exact platform stamp editor)
  const [certModalResearcher, setCertModalResearcher] = useState<AdminResearchData['researchers'][number] | null>(null)
  const [certFile, setCertFile] = useState<File | null>(null)
  const [certBackdropUrl, setCertBackdropUrl] = useState<string | null>(null)
  const [certLayout, setCertLayout] = useState<CertificateStampLayout>(() => parseCertificateStampLayout('BOTTOM_LEFT', 'M'))
  const [certSelectedField, setCertSelectedField] = useState<CertificateStampField>('qr')
  const [certUploading, setCertUploading] = useState(false)

  const loadSeq = useRef(0)
  const loadData = useCallback(async (page = 0) => {
    const seq = ++loadSeq.current
    setLoading(true)
    try {
      const res = await api<AdminResearchData>(`/api/admin/academic-research?page=${page}&includeDeleted=${includeDeleted ? 1 : 0}`)
      if (seq !== loadSeq.current) return
      const merge = <T extends { id: string },>(a: T[], b: T[]) =>
        Array.from(new Map([...a, ...b].map(item => [item.id, item] as const)).values())
      setData(prev => !prev || !page ? res : {
        ...res,
        applications: merge(prev.applications, res.applications),
        researchers: merge(prev.researchers, res.researchers),
        submissions: merge(prev.submissions, res.submissions),
        reviewers: merge(prev.reviewers, res.reviewers),
        journalIssues: merge(prev.journalIssues || [], res.journalIssues || []),
      })
    } catch (e: any) {
      toast({ title: 'تعذر تحميل قسم البحوث الأكاديمية', description: e?.message || 'حاول مجدداً', variant: 'destructive' })
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [includeDeleted, toast])

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadData() }, 0)
    return () => window.clearTimeout(timer)
  }, [loadData])

  const openCertStampModal = (r: AdminResearchData['researchers'][number]) => {
    setCertModalResearcher(r)
    setCertFile(null)
    setCertBackdropUrl(null)
    setCertLayout(parseCertificateStampLayout(r.certificate?.qrPosition || 'BOTTOM_LEFT', r.certificate?.qrSize || 'M'))
    setCertSelectedField('qr')
  }

  const handleCertFileChange = (file: File | null) => {
    setCertFile(file)
    if (certBackdropUrl) URL.revokeObjectURL(certBackdropUrl)
    if (file && file.type.startsWith('image/')) {
      setCertBackdropUrl(URL.createObjectURL(file))
    } else {
      setCertBackdropUrl(null)
    }
  }

  const submitCertUpload = async () => {
    if (!certModalResearcher?.certificate) return
    setCertUploading(true)
    try {
      const fd = new FormData()
      if (certFile) fd.append('file', certFile)
      fd.append('stampLayout', serializeCertificateStampLayout(certLayout))
      const res = await fetch(`/api/admin/academic-research/certificates/${encodeURIComponent(certModalResearcher.certificate.id)}/upload`, {
        method: 'POST',
        body: fd,
        credentials: 'same-origin',
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'تعذر رفع وختم الشهادة')
      toast({ title: 'تم رفع وختم شهادة الباحث الأكاديمي بنجاح ✅' })
      setCertModalResearcher(null)
      await loadData()
    } catch (e: any) {
      toast({ title: 'تعذر حفظ الشهادة', description: e?.message, variant: 'destructive' })
    } finally {
      setCertUploading(false)
    }
  }

  const uploadResearcherFile = async (kind: 'ID_CARD' | 'PUB_CERT' | 'REVIEWER_CERT', targetId: string, file: File) => {
    setBusyId(`${kind}:${targetId}`)
    try {
      const fd = new FormData()
      fd.append('kind', kind)
      fd.append('id', targetId)
      fd.append('file', file)
      const res = await fetch('/api/admin/academic-research/files', {
        method: 'POST',
        body: fd,
        credentials: 'same-origin',
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'تعذر رفع الملف')
      const msg = kind === 'ID_CARD'
        ? 'تم رفع كارنيه الباحث الأكاديمي ✅'
        : kind === 'REVIEWER_CERT'
          ? 'تم رفع شهادة شكر المحكّم وإشعاره بالبريد ✅'
          : 'تم رفع شهادة البحث ✅'
      toast({ title: msg })
      await loadData()
    } catch (e: any) {
      toast({ title: 'فشل رفع الملف', description: e?.message, variant: 'destructive' })
    } finally {
      setBusyId(null)
    }
  }

  const postAction = async (payload: Record<string, unknown>, busyKey: string, successTitle: string) => {
    setBusyId(busyKey)
    try {
      await api('/api/admin/academic-research', { method: 'POST', body: JSON.stringify(payload) })
      toast({ title: successTitle })
      await loadData()
    } catch (e: any) {
      toast({ title: 'تعذر تنفيذ الإجراء', description: e?.message || 'حاول مجدداً', variant: 'destructive' })
    } finally {
      setBusyId(null)
    }
  }

  const handleCreateIssue = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newIssue.titleAr.trim()) return
    setCreatingIssue(true)
    try {
      await api('/api/admin/academic-research', {
        method: 'POST',
        body: JSON.stringify({
          action: 'CREATE_JOURNAL_ISSUE',
          volumeNumber: Number(newIssue.volumeNumber),
          issueNumber: Number(newIssue.issueNumber),
          year: Number(newIssue.year),
          titleAr: newIssue.titleAr.trim(),
          titleEn: newIssue.titleEn.trim() || undefined,
          description: newIssue.description.trim() || undefined,
          publishNow: newIssue.publishNow,
        }),
      })
      toast({ title: 'تم إنشاء عدد المجلة العلمية بنجاح ✅' })
      setNewIssue((prev) => ({
        ...prev,
        issueNumber: String(Math.max(1, Number(prev.issueNumber || 1) + 1)),
        titleAr: '',
        titleEn: '',
        description: '',
      }))
      await loadData()
    } catch (err: any) {
      toast({ title: 'تعذر إنشاء العدد', description: err?.message, variant: 'destructive' })
    } finally {
      setCreatingIssue(false)
    }
  }

  const handleApproveApplication = async (app: AdminResearchData['applications'][number]) => {
    const ok = await confirmAction({
      title: `الموافقة على طلب الباحث «${app.fullName}»؟`,
      description: `سيتم اعتماد الطلب (${app.reference}) وإصدار فاتورة رسوم الاعتماد السنوي (${data?.program.accreditationFeeUsd ?? 150}$) وإرسال بريد إلكتروني فوري للمتقدم لإتمام السداد.`,
      confirmLabel: 'موافقة وإرسال إشعار الدفع',
    })
    if (!ok) return
    await postAction({ action: 'APPROVE_APPLICATION', admissionId: app.id }, `app:${app.id}`, 'تمت الموافقة وإرسال رسالة الدفع للمتقدم ✅')
  }

  const handleRejectApplication = async (app: AdminResearchData['applications'][number]) => {
    const reason = await promptAction({
      title: `رفض طلب الباحث «${app.fullName}»`,
      description: 'اذكر سبب الرفض ليُحفظ في سجل التدقيق ويُبلغ به المتقدم.',
      fieldLabel: 'سبب الرفض (إلزامي)',
      placeholder: 'مثال: عدم استيفاء المرفقات الأكاديمية المطلوبة...',
      confirmLabel: 'تأكيد الرفض',
      tone: 'danger',
      required: true,
      minLength: 6,
      multiline: true,
    })
    if (!reason || reason.trim().length < 6) return
    await postAction({ action: 'REJECT_APPLICATION', admissionId: app.id, reason: reason.trim() }, `app:${app.id}`, 'تم رفض الطلب وإشعار المتقدم')
  }

  const handleRevokeResearcher = async (r: AdminResearchData['researchers'][number]) => {
    const reason = await promptAction({
      title: `إلغاء اعتماد الباحث «${r.fullName}»`,
      description: 'سيتم إبطال شهادة الباحث وإيقاف صلاحية رفع البحوث وإخفاء زاويته العامة مع حفظ سجل التدقيق.',
      fieldLabel: 'سبب إلغاء الاعتماد (إلزامي)',
      placeholder: 'اذكر سبب إلغاء الاعتماد بالتفصيل...',
      confirmLabel: 'إلغاء الاعتماد',
      tone: 'danger',
      required: true,
      minLength: 6,
      multiline: true,
    })
    if (!reason || reason.trim().length < 6) return
    await postAction({ action: 'REVOKE_RESEARCHER', researcherId: r.id, reason: reason.trim() }, `res:${r.id}`, 'تم إلغاء اعتماد الباحث وتوثيق السبب')
  }

  const handleDeleteResearcher = async (r: AdminResearchData['researchers'][number]) => {
    const reason = await promptAction({
      title: `حذف ملف الباحث «${r.fullName}»`,
      description: 'سيتم حذف ملف الباحث من الواجهة العامة وإبطال شهادته وإخفاء بحوثه مع حفظ سجل التدقيق والمدفوعات التاريخية.',
      fieldLabel: 'سبب الحذف (إلزامي)',
      placeholder: 'اذكر سبب الحذف بوضوح...',
      confirmLabel: 'تأكيد الحذف',
      tone: 'danger',
      required: true,
      minLength: 6,
      multiline: true,
    })
    if (!reason || reason.trim().length < 6) return
    await postAction({ action: 'DELETE_RESEARCHER', researcherId: r.id, reason: reason.trim() }, `res:${r.id}`, 'تم حذف ملف الباحث وتوثيق السبب')
  }

  const handleRenewResearcher = async (r: AdminResearchData['researchers'][number]) => {
    const isRevoked = r.effectiveStatus === 'REVOKED'
    const reason = await promptAction({
      title: isRevoked ? `استعادة وتجديد اعتماد باحث ملغى: ${r.fullName}` : `تجديد الاعتماد السنوي إدارياً: ${r.fullName}`,
      description: isRevoked
        ? 'تنبيه: هذا الباحث تم إلغاء اعتماده مسبقاً. متابعة هذا الإجراء ستعيد تفعيل الاعتماد والشهادة لمدة جديدة وتوثّق القرار في سجل التدقيق.'
        : 'سيتم تمديد صلاحية اعتماد الباحث إدارياً دون دفع فاتورة جديدة مع توثيق السبب في سجل التدقيق.',
      fieldLabel: isRevoked ? 'سبب الاستعادة والتجديد (إلزامي)' : 'سبب التجديد الإداري اليدوي (إلزامي)',
      placeholder: 'اذكر المبرر الإداري بوضوح (6 أحرف على الأقل)...',
      confirmLabel: isRevoked ? 'تأكيد الاستعادة والتجديد' : 'تأكيد التجديد',
      tone: isRevoked ? 'warning' : 'info',
      required: true,
      minLength: 6,
      multiline: true,
    })
    if (!reason || reason.trim().length < 6) return
    await postAction(
      {
        action: 'RENEW_RESEARCHER',
        researcherId: r.id,
        reason: reason.trim(),
        ...(isRevoked ? { allowReactivateRevoked: true } : {}),
      },
      `res:${r.id}`,
      isRevoked ? 'تمت استعادة وتجديد اعتماد الباحث وتوثيق السبب ✅' : 'تم تجديد الاعتماد السنوي وتوثيق السبب ✅',
    )
  }

  const handleSubmissionDecision = async (sub: AdminResearchData['submissions'][number], mode: 'PUBLISH' | 'UNPUBLISH' | 'REVISIONS' | 'REJECT' | 'DELETE') => {
    if (mode === 'PUBLISH') {
      const ok = await confirmAction({
        title: `اعتماد ونشر البحث «${sub.title}»؟`,
        description: 'سيُعرض البحث فورًا في قسم البحوث الأكاديمية وزاوية الباحث العامة مع توليد رقم تسلسلي موثّق وإشعار الباحث بالبريد.',
        confirmLabel: 'اعتماد ونشر الآن',
      })
      if (!ok) return
      await postAction({ action: 'APPROVE_PUBLISH_SUBMISSION', submissionId: sub.id, revisionNumber: sub.revisionNumber }, `sub:${sub.id}`, 'تم اعتماد ونشر البحث بنجاح 🎉')
      return
    }
    const labels = {
      UNPUBLISH: { title: 'سحب نشر البحث من العرض العام', fieldLabel: 'سبب سحب النشر (إلزامي)', confirm: 'تأكيد سحب النشر', action: 'UNPUBLISH_SUBMISSION', tone: 'warning' as const },
      REVISIONS: { title: 'طلب تعديلات على البحث', fieldLabel: 'التعديلات المطلوبة من الباحث (إلزامي)', confirm: 'إرسال طلب التعديلات', action: 'REQUEST_REVISIONS_SUBMISSION', tone: 'warning' as const },
      REJECT: { title: 'رفض البحث', fieldLabel: 'سبب رفض البحث (إلزامي)', confirm: 'تأكيد الرفض', action: 'REJECT_SUBMISSION', tone: 'danger' as const },
      DELETE: { title: 'حذف البحث', fieldLabel: 'سبب حذف البحث (إلزامي)', confirm: 'تأكيد الحذف', action: 'DELETE_SUBMISSION', tone: 'danger' as const },
    }[mode]
    const reason = await promptAction({
      title: `${labels.title}: ${sub.title}`,
      description: 'سيُحفظ السبب في سجل التدقيق ويظهر للإدارة.',
      fieldLabel: labels.fieldLabel,
      confirmLabel: labels.confirm,
      tone: labels.tone,
      required: true,
      minLength: 6,
      multiline: true,
    })
    if (!reason || reason.trim().length < 6) return
    await postAction({ action: labels.action, submissionId: sub.id, revisionNumber: sub.revisionNumber, reason: reason.trim() }, `sub:${sub.id}`, 'تم تحديث حالة البحث')
  }

  const handleCreateReviewer = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newReviewer.name.trim() || !newReviewer.email.trim()) return
    setAddingReviewer(true)
    try {
      await api('/api/admin/academic-research', {
        method: 'POST',
        body: JSON.stringify({ action: 'CREATE_REVIEWER', ...newReviewer }),
      })
      setNewReviewer({ name: '', email: '', specialty: '', institution: '', phone: '' })
      toast({ title: 'تمت إضافة المحكّم إلى دليل المحكّمين ✅' })
      await loadData()
    } catch (err: any) {
      toast({ title: 'تعذرت إضافة المحكّم', description: err?.message, variant: 'destructive' })
    } finally {
      setAddingReviewer(false)
    }
  }

  const handleAssignReviewers = async () => {
    if (!assignModalSub || selectedReviewerIds.length === 0) return
    setAssigning(true)
    try {
      const res = await api<{ assignments: Array<{ reviewerName: string; reviewerEmail: string; reviewPath: string; emailSent: boolean }> }>(
        '/api/admin/academic-research',
        { method: 'POST', body: JSON.stringify({ action: 'ASSIGN_REVIEWERS', submissionId: assignModalSub.id, reviewerIds: selectedReviewerIds }) },
      )
      const assignments = res.assignments || []
      const emailSentCount = assignments.filter((assignment) => assignment.emailSent === true).length
      const notSentCount = assignments.length - emailSentCount
      setLastReviewLinks(assignments)
      toast({
        title: `تم تعيين ${assignments.length} محكّم`,
        description: notSentCount
          ? `أُرسل ${emailSentCount} من ${assignments.length} رابط بالبريد. انسخ الروابط التي لم تُرسل من قائمة المحكّمين.`
          : emailSentCount ? `تم إرسال ${emailSentCount} رابط بالبريد.` : undefined,
      })
      setSelectedReviewerIds([])
      await loadData()
    } catch (err: any) {
      toast({ title: 'تعذر تعيين المحكّمين', description: err?.message, variant: 'destructive' })
    } finally {
      setAssigning(false)
    }
  }

  const q = search.trim().toLowerCase()
  const filteredApps = useMemo(
    () => (data?.applications || []).filter((a) => !q || [a.fullName, a.email, a.reference, a.country].some((v) => String(v || '').toLowerCase().includes(q))),
    [data, q],
  )
  const filteredResearchers = useMemo(
    () => (data?.researchers || []).filter((r) => !q || [r.fullName, r.user.email, r.specialization, r.slug, r.certificate?.serial, r.orcidId].some((v) => String(v || '').toLowerCase().includes(q))),
    [data, q],
  )
  const publicationSubs = useMemo(
    () => (data?.submissions || []).filter((s) => s.track === 'PUBLICATION' && (!q || [s.title, s.paperSerial, s.researcher.fullName, s.committeeNames].some((v) => String(v || '').toLowerCase().includes(q)))),
    [data, q],
  )
  const peerReviewSubs = useMemo(
    () => (data?.submissions || []).filter((s) => s.track === 'PEER_REVIEW' && (!q || [s.title, s.paperSerial, s.researcher.fullName, s.specialization].some((v) => String(v || '').toLowerCase().includes(q)))),
    [data, q],
  )
  const journalIssues = data?.journalIssues || []

  if (loading && !data) {
    return (
      <Card className="mt-4 border-[#0f2b46]/10">
        <CardContent className="flex h-48 items-center justify-center gap-2 text-sm font-bold text-slate-500">
          <Loader2 className="h-5 w-5 animate-spin text-[#c9a227]" />
          جاري تحميل قسم البحوث الأكاديمية والتحكيم...
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      {actionDialog}

      {/* Header & Summary */}
      <Card className="border-[#0f2b46]/10 bg-gradient-to-l from-[#0f2b46] to-[#173a5e] text-white">
        <CardContent className="p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="flex items-center gap-2 text-lg font-black text-white">
                <BookOpenCheck className="h-5 w-5 text-[#e0b83a]" />
                البحوث الأكاديمية وتحكيمها
              </h2>
              <p className="text-xs font-bold text-slate-200">
                إدارة طلبات الباحثين الأكاديميين، الاعتماد السنوي، رفع الشهادات والكارنيه، نشر البحوث المحكّمة، والتحكيم العلمي عبر المحكّمين.
              </p>
              {data && (
                <div className="flex flex-wrap gap-2 pt-1 text-[11px] font-bold">
                  <span className="rounded-lg bg-white/10 px-2.5 py-1">رسوم الاعتماد السنوي: {data.program.accreditationFeeUsd}$</span>
                  <span className="rounded-lg bg-white/10 px-2.5 py-1">التحكيم العادي: {data.program.peerReviewFeeUsd}$ ({data.program.standardReviewDays ?? 14} يوماً)</span>
                  <span className="rounded-lg bg-amber-400/20 px-2.5 py-1 text-amber-100">التحكيم السريع: {data.program.fastTrackReviewFeeUsd ?? 200}$ ({data.program.fastTrackReviewDays ?? 5} أيام)</span>
                  <span className="rounded-lg bg-white/10 px-2.5 py-1">مدة الصلاحية: {data.program.annualValidityMonths} شهراً</span>
                  <span className="rounded-lg bg-white/10 px-2.5 py-1">الحد الأدنى للمحكّمين: {data.program.minReviewersForPublish ?? 2}</span>
                  <span className="rounded-lg bg-white/10 px-2.5 py-1">تجديد الاعتماد: {data.program.renewalFeeUsd ?? data.program.accreditationFeeUsd}$</span>
                  <span className="rounded-lg bg-white/10 px-2.5 py-1">عتبة قبول التحكيم: {data.program.reviewAcceptanceThreshold ?? 30}/50</span>
                  <a href="/?view=admin&tab=rules&program=academic-researcher-accreditation" className="rounded-lg bg-[#c9a227] px-2.5 py-1 font-black text-[#0f2b46] underline-offset-2 hover:underline">تُضبط كل المبالغ والمدد والعتبة من إعدادات قواعد القبول — افتحها هنا</a>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a href="/research" target="_blank" rel="noopener noreferrer">
                <Button size="sm" variant="secondary" className="gap-1.5 text-xs font-black">
                  <ExternalLink className="h-3.5 w-3.5" /> القسم العام للبحوث
                </Button>
              </a>
              <Button size="sm" variant="outline" className="border-white/30 bg-white/10 text-xs font-black text-white hover:bg-white/20" onClick={() => void loadData()}>
                <RefreshCw className="ml-1 h-3.5 w-3.5" /> تحديث
              </Button>
            </div>
          </div>

          {data && (
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-xl bg-white/10 p-3">
                <p className="text-[11px] text-slate-200">طلبات قيد الدراسة</p>
                <p className="text-xl font-black text-[#e0b83a]">{data.stats.pendingApplications}</p>
              </div>
              <div className="rounded-xl bg-white/10 p-3">
                <p className="text-[11px] text-slate-200">باحثون معتمدون (سارٍ)</p>
                <p className="text-xl font-black text-emerald-300">{data.stats.activeResearchers}</p>
              </div>
              <div className="rounded-xl bg-white/10 p-3">
                <p className="text-[11px] text-slate-200">طلبات نشر وتحكيم نشطة</p>
                <p className="text-xl font-black text-sky-200">{data.stats.pendingPublications + data.stats.pendingPeerReviews}</p>
              </div>
              <div className="rounded-xl bg-white/10 p-3">
                <p className="text-[11px] text-slate-200">بحوث منشورة · أعداد المجلة</p>
                <p className="text-xl font-black text-white">{data.stats.publishedResearch} <span className="text-xs font-bold text-slate-300">({data.stats.publishedIssues ?? 0} عدد)</span></p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Search & Deleted filter */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="ابحث باسم الباحث، عنوان البحث، الرقم التسلسلي، البريد أو المرجع..."
          className="max-w-md bg-white text-xs"
        />
        {data?.hasMore && (
          <Button size="sm" variant="outline" disabled={loading} onClick={() => void loadData(data.page + 1)}>
            تحميل المزيد للعرض والبحث
          </Button>
        )}
        <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-slate-600">
          <input type="checkbox" checked={includeDeleted} onChange={(e) => setIncludeDeleted(e.target.checked)} />
          عرض السجلات المحذوفة (للتدقيق)
        </label>
      </div>

      {/* 5 Clean Sub-tabs */}
      <Tabs value={subTab} onValueChange={setSubTab} dir="rtl">
        <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 bg-slate-100 p-1">
          <TabsTrigger value="applications" className="gap-1.5 text-xs font-black">
            <UserCheck className="h-3.5 w-3.5" /> طلبات الباحثين ({filteredApps.length})
          </TabsTrigger>
          <TabsTrigger value="researchers" className="gap-1.5 text-xs font-black">
            <Award className="h-3.5 w-3.5" /> الباحثون والشهادات والكارنيه ({filteredResearchers.length})
          </TabsTrigger>
          <TabsTrigger value="publications" className="gap-1.5 text-xs font-black">
            <FileText className="h-3.5 w-3.5" /> طلبات نشر البحوث ({publicationSubs.length})
          </TabsTrigger>
          <TabsTrigger value="peer-review" className="gap-1.5 text-xs font-black">
            <Users className="h-3.5 w-3.5" /> التحكيم والمحكّمون ({peerReviewSubs.length})
          </TabsTrigger>
          <TabsTrigger value="issues" className="gap-1.5 text-xs font-black">
            <Layers className="h-3.5 w-3.5" /> أعداد المجلة العلمية ({journalIssues.length})
          </TabsTrigger>
        </TabsList>

        {/* Sub-tab 1: Researcher Applications */}
        <TabsContent value="applications" className="mt-4 space-y-3">
          {filteredApps.length === 0 ? (
            <Card><CardContent className="p-6 text-center text-xs font-bold text-slate-500">لا توجد طلبات باحث أكاديمي بعد.</CardContent></Card>
          ) : filteredApps.map((app) => {
            const st = APP_STATUS_AR[app.status] || { label: app.status, cls: 'bg-slate-100 text-slate-700' }
            const feeInv = app.payments.find((p) => p.purpose === 'SERVICE_FEE')
            return (
              <Card key={app.id} className="border-[#0f2b46]/10">
                <CardContent className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-black text-[#0f2b46]">{app.fullName}</h3>
                        <Badge className={st.cls}>{st.label}</Badge>
                        <span className="font-mono text-[11px] font-bold text-slate-500">{app.reference}</span>
                      </div>
                      <p className="mt-1 text-xs font-bold text-slate-600">{app.email} · {app.phone} · {app.country}</p>
                      <p className="text-[11px] text-slate-400">تاريخ التقديم: {new Date(app.createdAt).toLocaleDateString('ar-EG')}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {['UNDER_REVIEW', 'PENDING', 'DOCUMENTS_NEED_REPLACEMENT'].includes(app.status) && (
                        <>
                          <Button size="sm" disabled={busyId === `app:${app.id}`} onClick={() => void handleApproveApplication(app)} className="bg-emerald-600 text-xs font-black hover:bg-emerald-700">
                            <CheckCircle2 className="ml-1 h-3.5 w-3.5" /> موافقة وإرسال طلب السداد
                          </Button>
                          <Button size="sm" variant="outline" disabled={busyId === `app:${app.id}`} onClick={() => void handleRejectApplication(app)} className="border-red-200 text-xs font-black text-red-700">
                            <XCircle className="ml-1 h-3.5 w-3.5" /> رفض بسبب
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                  {app.files.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {app.files.map((f) => (
                        <a key={f.id} href={f.downloadUrl || '#'} target="_blank" rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-[#0f2b46] hover:bg-slate-100">
                          <Download className="h-3 w-3" /> {f.fileName}
                        </a>
                      ))}
                    </div>
                  )}
                  {feeInv && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700">
                      <CreditCard className="h-3.5 w-3.5 text-[#c9a227]" />
                      <span>فاتورة الاعتماد: {feeInv.invoiceNo}</span>
                      <span>· {feeInv.amount}$</span>
                      <Badge className={feeInv.status === 'PAID' || feeInv.status === 'WAIVED' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}>
                        {feeInv.status === 'PAID' ? 'مدفوعة' : feeInv.status === 'WAIVED' ? 'منحة / معفاة' : 'بانتظار السداد'}
                      </Badge>
                    </div>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </TabsContent>

        {/* Sub-tab 2: Accredited Researchers, Certificates & ID Cards */}
        <TabsContent value="researchers" className="mt-4 space-y-3">
          {filteredResearchers.length === 0 ? (
            <Card><CardContent className="p-6 text-center text-xs font-bold text-slate-500">لا يوجد باحثون معتمدون بعد.</CardContent></Card>
          ) : filteredResearchers.map((r) => {
            const st = RESEARCHER_STATUS_AR[r.effectiveStatus] || { label: r.effectiveStatus, cls: 'bg-slate-100 text-slate-700' }
            return (
              <Card key={r.id} className="border-[#0f2b46]/10">
                <CardContent className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-black text-[#0f2b46]">{r.titleAr ? `${r.titleAr} ` : ''}{r.fullName}</h3>
                        <Badge className={st.cls}>{st.label}</Badge>
                        {r.certificate?.serial && <span className="font-mono text-[11px] font-bold text-slate-500">{r.certificate.serial}</span>}
                      </div>
                      <p className="text-xs font-bold text-slate-600">
                        {r.user.email}{r.specialization ? ` · ${r.specialization}` : ''}{r.institution ? ` · ${r.institution}` : ''}
                      </p>
                      <p className="text-[11px] font-bold text-slate-500">
                        تاريخ الاعتماد: {new Date(r.accreditedAt).toLocaleDateString('ar-EG')} · ينتهي في: {new Date(r.expiresAt).toLocaleDateString('ar-EG')} · بحوثه: {r._count.submissions}
                      </p>
                      {r.revokedReason && (
                        <p className="rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-bold text-red-700">سبب إلغاء الاعتماد: {r.revokedReason}</p>
                      )}
                      {r.deletedReason && (
                        <p className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-slate-700">سبب الحذف: {r.deletedReason}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {r.effectiveStatus !== 'DELETED' && r.effectiveStatus !== 'REVOKED' && (
                        <a href={`/researchers/${encodeURIComponent(r.slug)}`} target="_blank" rel="noopener noreferrer">
                          <Button size="sm" variant="outline" className="h-8 gap-1 text-xs font-bold">
                            <ExternalLink className="h-3.5 w-3.5" /> زاوية الباحث
                          </Button>
                        </a>
                      )}
                      {r.certificate && r.effectiveStatus !== 'DELETED' && (
                        <Button size="sm" variant="outline" onClick={() => openCertStampModal(r)} className="h-8 gap-1 border-[#c9a227]/60 text-xs font-black text-[#0f2b46]">
                          <Upload className="h-3.5 w-3.5" /> {r.hasStampedCertificate ? 'تحديث الشهادة وختم QR' : 'رفع وختم الشهادة'}
                        </Button>
                      )}
                      {r.hasStampedCertificate && (
                        <a href={`/api/admin/academic-research/files?kind=CERT&id=${encodeURIComponent(r.id)}&inline=1`} target="_blank" rel="noopener noreferrer">
                          <Button size="sm" variant="outline" className="h-8 gap-1 text-xs font-bold text-emerald-700">
                            <Download className="h-3.5 w-3.5" /> عرض الشهادة
                          </Button>
                        </a>
                      )}
                      {r.effectiveStatus !== 'DELETED' && (
                        <label className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-black text-[#0f2b46] hover:bg-slate-50">
                          <IdCard className="h-3.5 w-3.5 text-[#c9a227]" />
                          {busyId === `ID_CARD:${r.id}` ? 'جارٍ الرفع...' : r.hasIdCard ? 'تحديث الكارنيه' : 'رفع الكارنيه'}
                          <input
                            type="file"
                            accept=".pdf,.png,.jpg,.jpeg,.webp"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0]
                              if (file) void uploadResearcherFile('ID_CARD', r.id, file)
                              e.target.value = ''
                            }}
                          />
                        </label>
                      )}
                      {r.hasIdCard && (
                        <a href={`/api/admin/academic-research/files?kind=ID_CARD&id=${encodeURIComponent(r.id)}&inline=1`} target="_blank" rel="noopener noreferrer">
                          <Button size="sm" variant="outline" className="h-8 gap-1 text-xs font-bold text-blue-700">
                            <Download className="h-3.5 w-3.5" /> عرض الكارنيه
                          </Button>
                        </a>
                      )}
                    </div>
                  </div>

                  {r.effectiveStatus !== 'DELETED' && (
                    <div className="flex flex-wrap gap-2 border-t pt-2.5">
                      <Button size="sm" variant="outline" disabled={busyId === `res:${r.id}`}
                        onClick={() => void handleRenewResearcher(r)}
                        className={`h-8 gap-1 text-xs font-black ${r.effectiveStatus === 'REVOKED' ? 'border-amber-300 text-amber-800' : 'border-emerald-200 text-emerald-700'}`}>
                        <RotateCcw className="h-3.5 w-3.5" /> {r.effectiveStatus === 'REVOKED' ? 'استعادة وتجديد (بسبب)' : 'تجديد إداري (بسبب)'}
                      </Button>
                      {r.effectiveStatus !== 'REVOKED' && (
                        <Button size="sm" variant="outline" disabled={busyId === `res:${r.id}`}
                          onClick={() => void handleRevokeResearcher(r)}
                          className="h-8 gap-1 border-amber-300 text-xs font-black text-amber-800">
                          <ShieldAlert className="h-3.5 w-3.5" /> إلغاء الاعتماد (بسبب)
                        </Button>
                      )}
                      <Button size="sm" variant="outline" disabled={busyId === `res:${r.id}`}
                        onClick={() => void handleDeleteResearcher(r)}
                        className="h-8 gap-1 border-red-200 text-xs font-black text-red-700">
                        <Trash2 className="h-3.5 w-3.5" /> حذف (بسبب)
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </TabsContent>

        {/* Sub-tab 3: Direct Publication Requests (Pre-Peer-Reviewed) */}
        <TabsContent value="publications" className="mt-4 space-y-3">
          {publicationSubs.length === 0 ? (
            <Card><CardContent className="p-6 text-center text-xs font-bold text-slate-500">لا توجد طلبات نشر بحوث محكّمة حالياً.</CardContent></Card>
          ) : publicationSubs.map((sub) => {
            const st = SUB_STATUS_AR[sub.status] || { label: sub.status, cls: 'bg-slate-100 text-slate-700' }
            return (
              <Card key={sub.id} className="border-[#0f2b46]/10">
                <CardContent className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-black text-[#0f2b46]">{sub.title}</h3>
                        <Badge className={st.cls}>{st.label}</Badge>
                        {sub.declaredPeerReviewed && <Badge className="bg-emerald-50 text-emerald-800">إقرار تحكيم مسبق ✓</Badge>}
                        {sub.paperSerial && (
                          <span className="rounded bg-[#0f2b46]/10 px-2 py-0.5 font-mono text-[10px] font-black text-[#0f2b46]">{sub.paperSerial}</span>
                        )}
                      </div>
                      <p className="text-xs font-bold text-slate-600">
                        الباحث: {sub.researcher.fullName}{sub.specialization ? ` · ${sub.specialization}` : ''} · النسخة #{sub.revisionNumber}
                        {sub.status === 'PUBLISHED' && (
                          <> · <span className="inline-flex items-center gap-0.5"><Eye className="h-3 w-3" /> {sub.viewsCount ?? 0}</span> · <span className="inline-flex items-center gap-0.5"><Download className="h-3 w-3" /> {sub.downloadsCount ?? 0}</span></>
                        )}
                      </p>
                      <p className="text-xs leading-6 text-slate-600">{sub.abstract}</p>
                      {sub.resubmission && (
                        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold leading-6 text-amber-900">
                          إعادة تقديم لبحث مرفوض «{sub.resubmission.resubmissionOfTitle}» — بيان التعديلات: {sub.resubmission.changeStatement}
                        </p>
                      )}
                      {sub.committeeNames && (
                        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs font-bold text-[#0f2b46]">
                          أسماء لجنة التحكيم: {sub.committeeNames}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <a href={`/api/admin/academic-research/files?kind=SUBMISSION&id=${encodeURIComponent(sub.id)}`} target="_blank" rel="noopener noreferrer">
                        <Button size="sm" variant="outline" className="h-8 gap-1 text-xs font-bold">
                          <Download className="h-3.5 w-3.5" /> ملف البحث ({sub.fileName})
                        </Button>
                      </a>
                      {sub.status === 'PUBLISHED' && (
                        <a href={`/research/${encodeURIComponent(sub.paperSerial || sub.id)}`} target="_blank" rel="noopener noreferrer">
                          <Button size="sm" variant="outline" className="h-8 gap-1 border-emerald-200 text-xs font-bold text-emerald-700">
                            <ExternalLink className="h-3.5 w-3.5" /> صفحة البحث
                          </Button>
                        </a>
                      )}
                      {sub.committeeProofFileName && (
                        <a href={`/api/admin/academic-research/files?kind=COMMITTEE_PROOF&id=${encodeURIComponent(sub.id)}`} target="_blank" rel="noopener noreferrer">
                          <Button size="sm" variant="outline" className="h-8 gap-1 border-blue-200 text-xs font-bold text-blue-700">
                            <Download className="h-3.5 w-3.5" /> ورقة لجنة التحكيم
                          </Button>
                        </a>
                      )}
                      {sub.status !== 'DELETED' && (
                        <label className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-bold text-[#0f2b46] hover:bg-slate-50">
                          <Upload className="h-3.5 w-3.5 text-[#c9a227]" />
                          {sub.pubCertFileName ? 'تحديث شهادة النشر' : 'رفع شهادة نشر'}
                          <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" className="hidden" onChange={(e) => {
                            const f = e.target.files?.[0]
                            if (f) void uploadResearcherFile('PUB_CERT', sub.id, f)
                            e.target.value = ''
                          }} />
                        </label>
                      )}
                    </div>
                  </div>
                  {sub.status !== 'DELETED' && (
                    <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
                      {sub.status === 'SUBMITTED' && (
                        <Button size="sm" disabled={busyId === `sub:${sub.id}`} onClick={() => void handleSubmissionDecision(sub, 'PUBLISH')} className="h-8 bg-emerald-600 text-xs font-black hover:bg-emerald-700">
                          <CheckCircle2 className="ml-1 h-3.5 w-3.5" /> موافقة ونشر في القسم العام
                        </Button>
                      )}
                      {journalIssues.length > 0 && (
                        <select
                          aria-label="تعيين عدد المجلة العلمية"
                          value={sub.journalIssueId || ''}
                          disabled={busyId === `issue-assign:${sub.id}`}
                          onChange={(e) => void postAction(
                            { action: 'ASSIGN_SUBMISSION_ISSUE', submissionId: sub.id, journalIssueId: e.target.value || null },
                            `issue-assign:${sub.id}`,
                            'تم تحديث عدد المجلة المرتبط بالبحث ✅',
                          )}
                          className="h-8 rounded-md border border-slate-200 bg-white px-2 text-xs font-bold text-[#0f2b46]"
                        >
                          <option value="">بدون عدد مجلة</option>
                          {journalIssues.map((iss) => (
                            <option key={iss.id} value={iss.id}>
                              مجلد {iss.volumeNumber} — عدد {iss.issueNumber} ({iss.year}): {iss.titleAr}
                            </option>
                          ))}
                        </select>
                      )}
                      <Button size="sm" variant="outline" disabled={busyId === `sub:${sub.id}` || !['SUBMITTED', 'IN_REVIEW'].includes(sub.status)} onClick={() => void handleSubmissionDecision(sub, 'REVISIONS')} className="h-8 text-xs font-black text-amber-800">
                        طلب تعديلات
                      </Button>
                      <Button size="sm" variant="outline" disabled={busyId === `sub:${sub.id}` || !['SUBMITTED', 'IN_REVIEW'].includes(sub.status)} onClick={() => void handleSubmissionDecision(sub, 'REJECT')} className="h-8 border-red-200 text-xs font-black text-red-700">
                        رفض
                      </Button>
                      {sub.status === 'PUBLISHED' && (
                        <Button size="sm" variant="outline" disabled={busyId === `sub:${sub.id}`} onClick={() => void handleSubmissionDecision(sub, 'UNPUBLISH')} className="h-8 border-amber-300 text-xs font-black text-amber-800">
                          سحب النشر (بسبب)
                        </Button>
                      )}
                      <Button size="sm" variant="outline" disabled={busyId === `sub:${sub.id}`} onClick={() => void handleSubmissionDecision(sub, 'DELETE')} className="h-8 border-slate-300 text-xs font-bold text-slate-600">
                        <Trash2 className="ml-1 h-3.5 w-3.5" /> حذف بسبب
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </TabsContent>

        {/* Sub-tab 4: Peer Review Queue + Reviewers Directory */}
        <TabsContent value="peer-review" className="mt-4 space-y-4">
          {/* Reviewers Directory Card */}
          <Card className="border-[#0f2b46]/10 bg-slate-50/70">
            <CardContent className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-black text-[#0f2b46]">
                  <Users className="h-4 w-4 text-[#c9a227]" /> دليل المحكّمين المعتمدين ({data?.reviewers.length || 0})
                </h3>
                <span className="text-[11px] font-bold text-slate-500">أضف المحكّمين هنا لتعيينهم على البحوث وإرسال رابط التحكيم تلقائياً بالبريد.</span>
              </div>
              <form onSubmit={handleCreateReviewer} className="grid gap-2 sm:grid-cols-5">
                <Input placeholder="اسم المحكّم *" value={newReviewer.name} onChange={(e) => setNewReviewer((p) => ({ ...p, name: e.target.value }))} className="bg-white text-xs" required />
                <Input placeholder="البريد الإلكتروني *" type="email" dir="ltr" value={newReviewer.email} onChange={(e) => setNewReviewer((p) => ({ ...p, email: e.target.value }))} className="bg-white text-xs" required />
                <Input placeholder="التخصص العلمي" value={newReviewer.specialty} onChange={(e) => setNewReviewer((p) => ({ ...p, specialty: e.target.value }))} className="bg-white text-xs" />
                <Input placeholder="الجامعة / الجهة" value={newReviewer.institution} onChange={(e) => setNewReviewer((p) => ({ ...p, institution: e.target.value }))} className="bg-white text-xs" />
                <Button type="submit" disabled={addingReviewer} className="bg-[#0f2b46] text-xs font-black">
                  <Plus className="ml-1 h-3.5 w-3.5" /> إضافة محكّم
                </Button>
              </form>
              {(data?.reviewers.length || 0) > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {data?.reviewers.map((rev) => (
                    <div key={rev.id} className="flex items-center gap-2 rounded-lg border bg-white px-2.5 py-1.5 text-xs">
                      <span className="font-black text-[#0f2b46]">{rev.name}</span>
                      <span dir="ltr" className="text-[11px] text-slate-500">{rev.email}</span>
                      {rev.specialty && <Badge variant="secondary" className="text-[10px]">{rev.specialty}</Badge>}
                      <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px] font-bold"
                        onClick={() => void postAction({ action: 'TOGGLE_REVIEWER', reviewerId: rev.id }, `rev:${rev.id}`, 'تم تحديث حالة المحكّم')}>
                        {rev.active ? 'نشط' : 'موقوف'}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Peer Review Submissions */}
          {peerReviewSubs.length === 0 ? (
            <Card><CardContent className="p-6 text-center text-xs font-bold text-slate-500">لا توجد طلبات تحكيم بحوث حالياً.</CardContent></Card>
          ) : peerReviewSubs.map((sub) => {
            const st = SUB_STATUS_AR[sub.status] || { label: sub.status, cls: 'bg-slate-100 text-slate-700' }
            const feeSettled = sub.reviewFeeCents === 0 || ['PAID', 'WAIVED'].includes(sub.reviewPayment?.status || '')
            const readiness = sub.peerReviewReadiness
            const canPublishPeerReviewed = Boolean(readiness?.canPublish)
            const canAssignReviewers = feeSettled && !['DELETED', 'PUBLISHED', 'REJECTED', 'REVISIONS_REQUIRED'].includes(sub.status)
            return (
              <Card key={sub.id} className="border-[#0f2b46]/10">
                <CardContent className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-black text-[#0f2b46]">{sub.title}</h3>
                        <Badge className={st.cls}>{st.label}</Badge>
                        {sub.reviewSpeed === 'FAST_TRACK' && (
                          <Badge className="gap-1 bg-amber-100 text-amber-900">
                            <Zap className="h-3 w-3" /> تحكيم سريع
                          </Badge>
                        )}
                        <Badge className={feeSettled ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}>
                          رسوم التحكيم: {(sub.reviewFeeCents / 100).toFixed(2)}$ — {feeSettled ? (sub.reviewPayment?.status === 'WAIVED' ? 'منحة / معفاة' : 'مسددة') : 'غير مسددة'}
                        </Badge>
                        {sub.paperSerial && (
                          <span className="rounded bg-[#0f2b46]/10 px-2 py-0.5 font-mono text-[10px] font-black text-[#0f2b46]">{sub.paperSerial}</span>
                        )}
                      </div>
                      <p className="text-xs font-bold text-slate-600">
                        الباحث: {sub.researcher.fullName}{sub.specialization ? ` · ${sub.specialization}` : ''} · النسخة الحالية #{sub.revisionNumber}
                        {sub.reviewPayment?.invoiceNo ? ` · الفاتورة: ${sub.reviewPayment.invoiceNo}` : ''}
                        {sub.status === 'PUBLISHED' && (
                          <> · <span className="inline-flex items-center gap-0.5"><Eye className="h-3 w-3" /> {sub.viewsCount ?? 0}</span> · <span className="inline-flex items-center gap-0.5"><Download className="h-3 w-3" /> {sub.downloadsCount ?? 0}</span></>
                        )}
                      </p>
                      <p className="text-xs leading-6 text-slate-600">{sub.abstract}</p>
                      {sub.resubmission && (
                        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold leading-6 text-amber-900">
                          إعادة تقديم لبحث مرفوض «{sub.resubmission.resubmissionOfTitle}» — بيان التعديلات: {sub.resubmission.changeStatement}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <a href={`/api/admin/academic-research/files?kind=SUBMISSION&id=${encodeURIComponent(sub.id)}`} target="_blank" rel="noopener noreferrer">
                        <Button size="sm" variant="outline" className="h-8 gap-1 text-xs font-bold">
                          <Download className="h-3.5 w-3.5" /> ملف البحث (#{sub.revisionNumber})
                        </Button>
                      </a>
                      {sub.status === 'PUBLISHED' && (
                        <a href={`/research/${encodeURIComponent(sub.paperSerial || sub.id)}`} target="_blank" rel="noopener noreferrer">
                          <Button size="sm" variant="outline" className="h-8 gap-1 border-emerald-200 text-xs font-bold text-emerald-700">
                            <ExternalLink className="h-3.5 w-3.5" /> صفحة البحث
                          </Button>
                        </a>
                      )}
                      {['SUBMITTED', 'IN_REVIEW', 'AWAITING_REVIEW_FEE'].includes(sub.status) && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busyId === `prescreen:${sub.id}`}
                          onClick={() => void postAction({ action: 'AI_PRESCREEN_SUBMISSION', submissionId: sub.id }, `prescreen:${sub.id}`, 'تم إتمام الفحص المبدئي الذكي وترشيح المحكّمين ✅')}
                          className="h-8 gap-1 border-indigo-200 bg-indigo-50/70 text-xs font-black text-indigo-800 hover:bg-indigo-100"
                        >
                          {busyId === `prescreen:${sub.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                          {sub.aiPreScreen ? 'تحديث الفحص الذكي' : 'فحص مبدئي ذكي (AI)'}
                        </Button>
                      )}
                      {canAssignReviewers && (
                        <Button size="sm" onClick={() => { setAssignModalSub(sub); setSelectedReviewerIds([]); setLastReviewLinks([]) }}
                          className="h-8 gap-1 bg-[#0f2b46] text-xs font-black">
                          <Mail className="h-3.5 w-3.5" /> تحديد محكّمي النسخة #{sub.revisionNumber} وإرسال بالبريد
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Optional On-Demand AI Pre-Screening Result Card */}
                  {sub.aiPreScreen && (
                    <div className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="flex items-center gap-1 font-black text-indigo-900">
                            <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
                            الفحص المبدئي المساعد للإدارة
                          </span>
                          <Badge className={sub.aiPreScreen.score >= 70 ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}>
                            الجاهزية: {sub.aiPreScreen.score}/100 ({sub.aiPreScreen.readinessLabel})
                          </Badge>
                          <Badge variant="outline" className="text-[10px]">
                            {sub.aiPreScreen.manuscriptReader
                              ? `قراءة المتن (${sub.aiPreScreen.manuscriptReader}${sub.aiPreScreen.manuscriptWordCount ? ` · ${sub.aiPreScreen.manuscriptWordCount} كلمة` : ''})`
                              : sub.aiPreScreen.provider === 'ai' ? 'تحليل AI' : 'تحليل معياري'}
                          </Badge>
                        </div>
                        {canAssignReviewers && sub.aiPreScreen.recommendedReviewerIds.length > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setAssignModalSub(sub)
                              setSelectedReviewerIds(sub.aiPreScreen?.recommendedReviewerIds || [])
                              setLastReviewLinks([])
                            }}
                            className="h-7 gap-1 border-indigo-300 bg-white text-[11px] font-black text-indigo-900 hover:bg-indigo-50"
                          >
                            <UserCheck className="h-3 w-3" /> تعيين المحكّمين المرشّحين ({sub.aiPreScreen.recommendedReviewerIds.length})
                          </Button>
                        )}
                      </div>
                      <p className="text-slate-700">{sub.aiPreScreen.summary}</p>
                      {(sub.aiPreScreen.rubricTotal !== undefined || sub.aiPreScreen.recommendationAr) && (
                        <p className="font-black text-indigo-900">
                          تقرير تحكيم ذكي للنسخة #{sub.aiPreScreen.submissionRevision ?? sub.revisionNumber}
                          {sub.aiPreScreen.rubricTotal !== undefined ? ` — المجموع ${sub.aiPreScreen.rubricTotal}/50 (عتبة الإدارة ${sub.aiPreScreen.acceptanceThreshold ?? 30}/50)` : ''}
                          {sub.aiPreScreen.recommendationAr ? ` — التوصية: ${sub.aiPreScreen.recommendationAr}` : ''}
                        </p>
                      )}
                      {sub.aiPreScreen.coverageNoteAr && (
                        <p className={`rounded-lg border p-2 text-[11px] font-bold ${sub.aiPreScreen.manuscriptTruncated ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-indigo-200 bg-white text-slate-600'}`}>
                          {sub.aiPreScreen.coverageNoteAr}
                        </p>
                      )}
                      {(sub.aiPreScreen.criteria?.length ?? 0) > 0 && (
                        <div className="space-y-1.5">
                          {sub.aiPreScreen.criteria!.map((c) => (
                            <div key={c.key} className="rounded-lg border border-indigo-200 bg-white p-2.5">
                              <p className="font-black text-[#0f2b46]">{c.labelAr}: {c.score}/{c.max}</p>
                              <p className="mt-0.5 text-slate-700">{c.justification}</p>
                              <p className="mt-1 border-r-2 border-[#c9a227] pr-2 text-[11px] font-bold text-slate-500">من المتن: «{c.evidence}»</p>
                            </div>
                          ))}
                        </div>
                      )}
                      {([
                        ['نقاط القوة', sub.aiPreScreen.strengths],
                        ['نقاط الضعف', sub.aiPreScreen.weaknesses],
                        ['التعديلات المطلوبة', sub.aiPreScreen.requiredRevisions],
                      ] as const).map(([label, items]) => (items?.length ?? 0) > 0 && (
                        <div key={label}>
                          <p className="font-black text-indigo-900">{label}</p>
                          <ul className="list-disc space-y-0.5 pr-5 text-slate-700">
                            {items!.map((item, idx) => <li key={idx}>{item}</li>)}
                          </ul>
                        </div>
                      ))}
                      {sub.aiPreScreen.advisoryNoteAr && (
                        <p className="text-[11px] font-black text-slate-500">{sub.aiPreScreen.advisoryNoteAr}</p>
                      )}
                      {sub.aiPreScreen.checklist.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {sub.aiPreScreen.checklist.map((item, idx) => (
                            <span
                              key={idx}
                              className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${item.passed ? 'bg-emerald-100/80 text-emerald-900' : 'bg-amber-100/80 text-amber-900'}`}
                            >
                              {item.passed ? '✓' : '!'} {item.item}
                            </span>
                          ))}
                        </div>
                      )}
                      {sub.aiPreScreen.recommendedReviewers.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                          <span className="font-black text-indigo-900">المحكّمون المرشّحون:</span>
                          {sub.aiPreScreen.recommendedReviewers.map((r) => (
                            <span key={r.id} className="rounded bg-white px-2 py-0.5 font-bold text-[#0f2b46] border border-indigo-200">
                              {r.name}{r.specialty ? ` (${r.specialty})` : ''}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Peer-Review Version Readiness Banner */}
                  {readiness && !['PUBLISHED', 'DELETED', 'REJECTED'].includes(sub.status) && (
                    <div className={`rounded-xl border px-3 py-2 text-xs font-bold ${readiness.canPublish ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                      {readiness.reason}
                    </div>
                  )}

                  {/* Assigned Reviewers & Verdicts */}
                  {sub.assignments.length > 0 && (
                    <div className="space-y-2 rounded-xl border bg-slate-50 p-3">
                      <p className="text-xs font-black text-[#0f2b46]">لجنة التحكيم المعيّنة ({sub.assignments.length})</p>
                      {sub.assignments.map((a) => {
                        const v = a.verdict ? VERDICT_AR[a.verdict] : null
                        const revNum = a.submissionRevision ?? 1
                        const isCurrent = a.isCurrentVersion !== false && revNum === sub.revisionNumber
                        return (
                          <div key={a.id} className={`rounded-lg border p-2.5 text-xs ${isCurrent ? 'bg-white' : 'border-dashed bg-slate-100/70 opacity-85'}`}>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-black text-[#0f2b46]">{a.reviewer.name}</span>
                                <span dir="ltr" className="text-[11px] text-slate-500">{a.reviewer.email}</span>
                                <Badge variant="outline" className={isCurrent ? 'border-sky-300 bg-sky-50 text-[10px] text-sky-900' : 'border-slate-300 bg-slate-200/70 text-[10px] text-slate-700'}>
                                  {isCurrent ? `النسخة الحالية #${revNum}` : `نسخة سابقة #${revNum}`}
                                </Badge>
                                {a.rubricTotal != null && (
                                  <Badge className="bg-[#0f2b46] text-[10px] font-black text-white">
                                    التقييم: {a.rubricTotal}/50
                                  </Badge>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {v ? <Badge className={v.cls}>{v.label}</Badge> : (
                                  <Badge className={a.status === 'REVOKED' || a.status === 'SUPERSEDED' ? 'bg-slate-200 text-slate-600' : 'bg-amber-100 text-amber-800'}>
                                    {a.status === 'REVOKED'
                                      ? 'دعوة مسحوبة'
                                      : a.status === 'SUPERSEDED'
                                        ? 'ملغاة (نسخة أحدث)'
                                        : 'بانتظار رد المحكّم'}
                                  </Badge>
                                )}
                                {a.reportFileName && (
                                  <a href={`/api/admin/academic-research/files?kind=REVIEW_REPORT&id=${encodeURIComponent(a.id)}`} target="_blank" rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-bold text-blue-700 hover:bg-blue-50">
                                    <Download className="h-3 w-3" /> التقرير
                                  </a>
                                )}
                                {a.status === 'SUBMITTED' && (
                                  <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#c9a227]/60 bg-[#fffdf7] px-2 py-0.5 text-[11px] font-black text-[#0f2b46] hover:bg-amber-50">
                                    <Award className="h-3 w-3 text-[#c9a227]" />
                                    {busyId === `REVIEWER_CERT:${a.id}` ? 'جارٍ الرفع...' : a.hasAppreciationCert ? 'تحديث شهادة الشكر' : 'رفع شهادة شكر المحكّم'}
                                    <input
                                      type="file"
                                      accept=".pdf,.png,.jpg,.jpeg,.webp"
                                      className="hidden"
                                      onChange={(e) => {
                                        const f = e.target.files?.[0]
                                        if (f) void uploadResearcherFile('REVIEWER_CERT', a.id, f)
                                        e.target.value = ''
                                      }}
                                    />
                                  </label>
                                )}
                                {a.hasAppreciationCert && (
                                  <a href={`/api/admin/academic-research/files?kind=REVIEWER_CERT&id=${encodeURIComponent(a.id)}&inline=1`} target="_blank" rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 rounded border border-emerald-200 px-2 py-0.5 text-[11px] font-bold text-emerald-700 hover:bg-emerald-50">
                                    <ExternalLink className="h-3 w-3" /> عرض شهادة الشكر
                                  </a>
                                )}
                                {a.status === 'PENDING' && (
                                  <Button size="sm" variant="ghost" className="h-6 text-[10px] text-red-700"
                                    onClick={() => void postAction({ action: 'REVOKE_REVIEW_ASSIGNMENT', assignmentId: a.id }, `unassign:${a.id}`, 'تم سحب دعوة التحكيم')}>
                                    سحب الدعوة
                                  </Button>
                                )}
                              </div>
                            </div>
                            {a.parsedRubricScores && (
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {ADMIN_RUBRIC_CRITERIA.map((c) => (
                                  <span key={c.key} className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                                    {c.labelAr}: <strong className="text-[#0f2b46]">{a.parsedRubricScores?.[c.key] ?? '—'}/10</strong>
                                  </span>
                                ))}
                              </div>
                            )}
                            {a.notes && <p className="mt-1.5 whitespace-pre-wrap rounded bg-slate-50 p-2 text-slate-700">{a.notes}</p>}
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {sub.status !== 'DELETED' && (
                    <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
                      {['SUBMITTED', 'IN_REVIEW'].includes(sub.status) && (
                        <Button
                          size="sm"
                          disabled={busyId === `sub:${sub.id}` || !canPublishPeerReviewed}
                          title={canPublishPeerReviewed ? 'اعتماد ونشر النسخة المحكّمة' : (readiness?.reason || 'يلزم اكتمال تحكيم النسخة الحالية قبل النشر')}
                          onClick={() => void handleSubmissionDecision(sub, 'PUBLISH')}
                          className="h-8 bg-emerald-600 text-xs font-black hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <CheckCircle2 className="ml-1 h-3.5 w-3.5" /> اعتماد التحكيم ونشر البحث
                        </Button>
                      )}
                      {journalIssues.length > 0 && (
                        <select
                          aria-label="تعيين عدد المجلة العلمية"
                          value={sub.journalIssueId || ''}
                          disabled={busyId === `issue-assign:${sub.id}`}
                          onChange={(e) => void postAction(
                            { action: 'ASSIGN_SUBMISSION_ISSUE', submissionId: sub.id, journalIssueId: e.target.value || null },
                            `issue-assign:${sub.id}`,
                            'تم تحديث عدد المجلة المرتبط بالبحث ✅',
                          )}
                          className="h-8 rounded-md border border-slate-200 bg-white px-2 text-xs font-bold text-[#0f2b46]"
                        >
                          <option value="">بدون عدد مجلة</option>
                          {journalIssues.map((iss) => (
                            <option key={iss.id} value={iss.id}>
                              مجلد {iss.volumeNumber} — عدد {iss.issueNumber} ({iss.year}): {iss.titleAr}
                            </option>
                          ))}
                        </select>
                      )}
                      <Button size="sm" variant="outline" disabled={busyId === `sub:${sub.id}` || !['SUBMITTED', 'IN_REVIEW'].includes(sub.status)} onClick={() => void handleSubmissionDecision(sub, 'REVISIONS')} className="h-8 text-xs font-black text-amber-800">
                        طلب تعديلات
                      </Button>
                      <Button size="sm" variant="outline" disabled={busyId === `sub:${sub.id}` || !['SUBMITTED', 'IN_REVIEW'].includes(sub.status)} onClick={() => void handleSubmissionDecision(sub, 'REJECT')} className="h-8 border-red-200 text-xs font-black text-red-700">
                        رفض
                      </Button>
                      <label className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-bold text-[#0f2b46] hover:bg-slate-50">
                        <Upload className="h-3.5 w-3.5 text-[#c9a227]" />
                        {sub.pubCertFileName ? 'تحديث شهادة التحكيم' : 'رفع شهادة تحكيم'}
                        <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" className="hidden" onChange={(e) => {
                          const f = e.target.files?.[0]
                          if (f) void uploadResearcherFile('PUB_CERT', sub.id, f)
                          e.target.value = ''
                        }} />
                      </label>
                      {sub.status === 'AWAITING_REVIEW_FEE' && sub.reviewPayment && ['PAID', 'WAIVED'].includes(sub.reviewPayment.status) && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busyId === `retry:${sub.reviewPayment.id}`}
                          onClick={() => void postAction({ action: 'RETRY_SETTLEMENT_ACTIVATION', paymentId: sub.reviewPayment!.id }, `retry:${sub.reviewPayment!.id}`, 'تم التحقق وإعادة تفعيل طلب التحكيم ✅')}
                          className="h-8 border-indigo-200 text-xs font-black text-indigo-700"
                        >
                          <RefreshCw className="ml-1 h-3.5 w-3.5" /> إعادة تفعيل أثر الفاتورة
                        </Button>
                      )}
                      {sub.status === 'PUBLISHED' && (
                        <Button size="sm" variant="outline" disabled={busyId === `sub:${sub.id}`} onClick={() => void handleSubmissionDecision(sub, 'UNPUBLISH')} className="h-8 border-amber-300 text-xs font-black text-amber-800">
                          سحب النشر (بسبب)
                        </Button>
                      )}
                      <Button size="sm" variant="outline" disabled={busyId === `sub:${sub.id}`} onClick={() => void handleSubmissionDecision(sub, 'DELETE')} className="h-8 border-slate-300 text-xs font-bold text-slate-600">
                        <Trash2 className="ml-1 h-3.5 w-3.5" /> حذف بسبب
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </TabsContent>

        {/* Sub-tab 5: Academic Journal Volumes & Issues */}
        <TabsContent value="issues" className="mt-4 space-y-4">
          <Card className="border-[#0f2b46]/10 bg-slate-50/70">
            <CardContent className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-black text-[#0f2b46]">
                  <Layers className="h-4 w-4 text-[#c9a227]" /> إنشاء مجلد / عدد جديد للمجلة العلمية
                </h3>
                <span className="text-[11px] font-bold text-slate-500">تُستخدم الأعداد لتبويب البحوث المنشورة في صفحة البحوث العامة ووسوم Google Scholar.</span>
              </div>
              <form onSubmit={handleCreateIssue} className="grid gap-2 sm:grid-cols-6">
                <Input
                  type="number"
                  min={1}
                  placeholder="المجلد *"
                  value={newIssue.volumeNumber}
                  onChange={(e) => setNewIssue((p) => ({ ...p, volumeNumber: e.target.value }))}
                  className="bg-white text-xs"
                  required
                />
                <Input
                  type="number"
                  min={1}
                  placeholder="العدد *"
                  value={newIssue.issueNumber}
                  onChange={(e) => setNewIssue((p) => ({ ...p, issueNumber: e.target.value }))}
                  className="bg-white text-xs"
                  required
                />
                <Input
                  type="number"
                  min={2000}
                  max={2100}
                  placeholder="السنة *"
                  value={newIssue.year}
                  onChange={(e) => setNewIssue((p) => ({ ...p, year: e.target.value }))}
                  className="bg-white text-xs"
                  required
                />
                <Input
                  placeholder="عنوان العدد بالعربية *"
                  value={newIssue.titleAr}
                  onChange={(e) => setNewIssue((p) => ({ ...p, titleAr: e.target.value }))}
                  className="bg-white text-xs sm:col-span-2"
                  required
                />
                <Button type="submit" disabled={creatingIssue} className="bg-[#0f2b46] text-xs font-black">
                  {creatingIssue ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Plus className="ml-1 h-3.5 w-3.5" />}
                  إنشاء العدد
                </Button>
                <Input
                  dir="ltr"
                  placeholder="Issue Title in English (optional)"
                  value={newIssue.titleEn}
                  onChange={(e) => setNewIssue((p) => ({ ...p, titleEn: e.target.value }))}
                  className="bg-white text-xs sm:col-span-3"
                />
                <Input
                  placeholder="وصف موجز للعدد (اختياري)"
                  value={newIssue.description}
                  onChange={(e) => setNewIssue((p) => ({ ...p, description: e.target.value }))}
                  className="bg-white text-xs sm:col-span-2"
                />
                <label className="flex cursor-pointer items-center gap-2 rounded-md border bg-white px-2.5 text-xs font-bold text-[#0f2b46]">
                  <input
                    type="checkbox"
                    checked={newIssue.publishNow}
                    onChange={(e) => setNewIssue((p) => ({ ...p, publishNow: e.target.checked }))}
                  />
                  نشر العدد فوراً
                </label>
              </form>
            </CardContent>
          </Card>

          {journalIssues.length === 0 ? (
            <Card><CardContent className="p-6 text-center text-xs font-bold text-slate-500">لم يتم إنشاء أعداد للمجلة العلمية بعد.</CardContent></Card>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {journalIssues.map((iss) => (
                <Card key={iss.id} className="border-[#0f2b46]/10">
                  <CardContent className="flex flex-wrap items-start justify-between gap-3 p-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge className="bg-[#0f2b46] text-xs font-black text-white">
                          المجلد {iss.volumeNumber} — العدد {iss.issueNumber} ({iss.year})
                        </Badge>
                        <Badge className={iss.status === 'PUBLISHED' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}>
                          {iss.status === 'PUBLISHED' ? 'منشور للجمهور' : 'مسودة'}
                        </Badge>
                      </div>
                      <h4 className="text-sm font-black text-[#0f2b46]">{iss.titleAr}</h4>
                      {iss.titleEn && <p dir="ltr" className="text-right text-[11px] font-semibold text-slate-500">{iss.titleEn}</p>}
                      {iss.description && <p className="text-xs text-slate-600">{iss.description}</p>}
                      <p className="text-[11px] font-bold text-slate-500">عدد البحوث المنشورة في هذا العدد: {iss._count.submissions}</p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyId === `issue:${iss.id}`}
                      onClick={() => void postAction({ action: 'TOGGLE_JOURNAL_ISSUE_STATUS', issueId: iss.id }, `issue:${iss.id}`, 'تم تحديث حالة عدد المجلة ✅')}
                      className="h-8 text-xs font-black"
                    >
                      {iss.status === 'PUBLISHED' ? 'تحويل لمسودة' : 'نشر للجمهور'}
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Assign Reviewers Dialog */}
      <Dialog open={Boolean(assignModalSub)} onOpenChange={(open) => { if (!open) setAssignModalSub(null) }}>
        <DialogContent className="max-w-lg" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-base font-black text-[#0f2b46]">تحديد المحكّمين وإرسال البحث بالبريد</DialogTitle>
            <DialogDescription className="text-xs">
              البحث: {assignModalSub?.title}. سيُرسل لكل محكّم بريد إلكتروني فوري يحتوي الموضوع والملخص ورابط تحكيم خاص ومباشر.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-64 space-y-2 overflow-y-auto py-2">
            {(data?.reviewers || []).filter((r) => r.active).map((rev) => (
              <label key={rev.id} className="flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-xs hover:bg-slate-50">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={selectedReviewerIds.includes(rev.id)}
                  onChange={(e) => setSelectedReviewerIds((prev) => e.target.checked ? [...prev, rev.id] : prev.filter((id) => id !== rev.id))}
                />
                <div>
                  <p className="font-black text-[#0f2b46]">{rev.name}</p>
                  <p className="text-[11px] text-slate-500">{rev.email}{rev.specialty ? ` · ${rev.specialty}` : ''}</p>
                </div>
              </label>
            ))}
            {(data?.reviewers || []).filter((r) => r.active).length === 0 && (
              <p className="text-xs font-bold text-amber-800">أضف محكّماً واحداً على الأقل في دليل المحكّمين أعلاه أولاً.</p>
            )}
          </div>
          {lastReviewLinks.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs">
              <p className="font-black text-emerald-900">روابط التحكيم الصادرة:</p>
              {lastReviewLinks.map((item, idx) => (
                <div key={idx} className="space-y-0.5">
                  <p className="font-bold text-emerald-800">{item.reviewerName} ({item.emailSent ? 'تم إرسال البريد ✓' : 'احفظ الرابط للمشاركة'})</p>
                  <p dir="ltr" className="break-all font-mono text-[11px] text-slate-700">{typeof window !== 'undefined' ? window.location.origin : ''}{item.reviewPath}</p>
                </div>
              ))}
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setAssignModalSub(null)}>إغلاق</Button>
            <Button disabled={assigning || selectedReviewerIds.length === 0} onClick={() => void handleAssignReviewers()} className="bg-[#0f2b46] font-black">
              {assigning ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <Send className="ml-1 h-4 w-4" />}
              تعيين وإرسال البريد ({selectedReviewerIds.length})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Researcher Certificate QR Stamp Editor Dialog */}
      <Dialog open={Boolean(certModalResearcher)} onOpenChange={(open) => { if (!open) setCertModalResearcher(null) }}>
        <DialogContent className="max-h-[92vh] max-w-4xl overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-base font-black text-[#0f2b46]">
              رفع وختم شهادة اعتماد الباحث — {certModalResearcher?.fullName}
            </DialogTitle>
            <DialogDescription className="text-xs">
              نفس محرر ختم الشهادات المعتمد في المنصة: ارفع تصميم الشهادة (PDF أو صورة)، حدد موضع QR والرقم التسلسلي ({certModalResearcher?.certificate?.serial}) ثم احفظ.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="researcher-cert-file">ملف الشهادة (PDF أو PNG أو JPG)</Label>
              <Input
                id="researcher-cert-file"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg"
                onChange={(e) => handleCertFileChange(e.target.files?.[0] || null)}
              />
            </div>
            <CertificateStampEditor
              layout={certLayout}
              onLayoutChange={setCertLayout}
              fields={RESEARCHER_STAMP_FIELDS}
              fieldTexts={{ serial: certModalResearcher?.certificate?.serial || 'AACT-C-2026-00001' }}
              backdropUrl={certBackdropUrl}
              backdropEmptyText="اختر صورة شهادة للمعاينة المباشرة أو ملف PDF (يُختم ويُحفظ تلقائياً بالموضع المختار)"
              selectedField={certSelectedField}
              onSelectedFieldChange={setCertSelectedField}
            />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setCertModalResearcher(null)}>إلغاء</Button>
            <Button disabled={certUploading || (!certFile && !certModalResearcher?.hasUploadedCertificate)} onClick={() => void submitCertUpload()} className="bg-[#0f2b46] font-black">
              {certUploading ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <Upload className="ml-1 h-4 w-4" />}
              حفظ وختم الشهادة
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
