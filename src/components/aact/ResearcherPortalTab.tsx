'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Award, BookOpenCheck, CheckCircle2, CreditCard, Download, ExternalLink, Eye, FileCheck2,
  IdCard, Loader2, RotateCcw, Save, ShieldCheck, Upload, AlertTriangle, FileUp, Zap,
} from 'lucide-react'

interface MyResearchPortalData {
  program: {
    id: string
    slug: string
    titleAr: string
    accreditationFeeUsd: number
    intakeOpen?: boolean
    peerReviewFeeUsd: number
    fastTrackReviewFeeUsd?: number
    standardReviewDays?: number
    fastTrackReviewDays?: number
    annualValidityMonths: number
    minReviewersForPublish?: number
    renewalFeeUsd?: number
    reviewAcceptanceThreshold?: number
  }
  profile: {
    id: string
    slug: string
    fullName: string
    fullNameEn?: string | null
    titleAr?: string | null
    specialization?: string | null
    institution?: string | null
    bio?: string | null
    country?: string | null
    orcidId?: string | null
    googleScholarUrl?: string | null
    status: string
    effectiveStatus: 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'DELETED'
    isAccreditationActive: boolean
    daysRemaining?: number
    canRequestRenewal?: boolean
    openRenewalInvoice?: { id: string; invoiceNo: string; status: string; amount: number; waivedAmount?: number } | null
    accreditedAt: string
    expiresAt: string
    revokedReason?: string | null
    hasCertificatePdf: boolean
    hasIdCard: boolean
    idCardFileName?: string | null
    certificate?: {
      id: string
      serial: string
      valid: boolean
      issuedAt: string
    } | null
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
      revisionNumber: number
      declaredPeerReviewed: boolean
      committeeNames?: string | null
      reviewFeeCents: number
      status: string
      decisionReason?: string | null
      publishedAt?: string | null
      pubCertFileName?: string | null
      createdAt: string
      journalIssue?: { id: string; volumeNumber: number; issueNumber: number; year: number; titleAr: string } | null
      reviewPayment?: { id: string; invoiceNo: string; status: string; amount: number; waivedAmount?: number } | null
    }>
  } | null
  deletedNotice?: { deletedAt?: string | null; reason?: string | null } | null
  applications: Array<{
    id: string
    reference: string
    status: string
    rejectionReason?: string | null
    documentReplacement?: { note: string; docTypes: string[] } | null
    createdAt: string
    payments: Array<{ id: string; invoiceNo: string; purpose: string; status: string; amount: number }>
  }>
}

const SUB_STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  SUBMITTED: { label: 'قيد مراجعة الإدارة للنشر', cls: 'bg-amber-100 text-amber-800' },
  AWAITING_REVIEW_FEE: { label: 'بانتظار سداد رسوم التحكيم', cls: 'bg-orange-100 text-orange-800' },
  IN_REVIEW: { label: 'قيد التحكيم العلمي', cls: 'bg-blue-100 text-blue-800' },
  REVISIONS_REQUIRED: { label: 'مطلوب تعديلات — ارفع النسخة المعدّلة', cls: 'bg-purple-100 text-purple-800' },
  PUBLISHED: { label: 'منشور في البحوث الأكاديمية ✓', cls: 'bg-emerald-100 text-emerald-800' },
  REJECTED: { label: 'مرفوض', cls: 'bg-red-100 text-red-700' },
}

export function ResearcherPortalTab({ onOpenPayments }: { onOpenPayments?: (invoiceNo?: string) => void }) {
  const { toast } = useToast()
  const [data, setData] = useState<MyResearchPortalData | null>(null)
  const [loading, setLoading] = useState(true)

  // Profile editor state
  const [editingProfile, setEditingProfile] = useState(false)
  const [profileForm, setProfileForm] = useState({
    titleAr: '',
    specialization: '',
    institution: '',
    bio: '',
    fullNameEn: '',
    orcidId: '',
    googleScholarUrl: '',
  })
  const [savingProfile, setSavingProfile] = useState(false)
  const [requestingRenewal, setRequestingRenewal] = useState(false)

  // Research submission form state
  const [track, setTrack] = useState<'PUBLICATION' | 'PEER_REVIEW'>('PUBLICATION')
  const [reviewSpeed, setReviewSpeed] = useState<'STANDARD' | 'FAST_TRACK'>('STANDARD')
  const [title, setTitle] = useState('')
  const [titleEn, setTitleEn] = useState('')
  const [abstract, setAbstract] = useState('')
  const [keywords, setKeywords] = useState('')
  const [specialization, setSpecialization] = useState('')
  const [paperFile, setPaperFile] = useState<File | null>(null)
  const [declaredPeerReviewed, setDeclaredPeerReviewed] = useState(false)
  const [committeeNames, setCommitteeNames] = useState('')
  const [committeeProofFile, setCommitteeProofFile] = useState<File | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [revisingId, setRevisingId] = useState<string | null>(null)
  const [resubmissionOf, setResubmissionOf] = useState<{ id: string; title: string } | null>(null)
  const [changeStatement, setChangeStatement] = useState('')
  const [revisionOpenId, setRevisionOpenId] = useState<string | null>(null)
  const [revisionDraft, setRevisionDraft] = useState<{
    title: string
    titleEn: string
    abstract: string
    keywords: string
    specialization: string
    committeeNames: string
    file: File | null
  }>({
    title: '',
    titleEn: '',
    abstract: '',
    keywords: '',
    specialization: '',
    committeeNames: '',
    file: null,
  })

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api<MyResearchPortalData>('/api/my/academic-research')
      setData(res)
      if (res.profile) {
        setProfileForm({
          titleAr: res.profile.titleAr || '',
          specialization: res.profile.specialization || '',
          institution: res.profile.institution || '',
          bio: res.profile.bio || '',
          fullNameEn: res.profile.fullNameEn || '',
          orcidId: res.profile.orcidId || '',
          googleScholarUrl: res.profile.googleScholarUrl || '',
        })
        setSpecialization((prev) => prev || res.profile?.specialization || '')
      }
    } catch (e: any) {
      toast({ title: 'تعذر تحميل صفحة الباحث الأكاديمي', description: e?.message, variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadData() }, 0)
    return () => window.clearTimeout(timer)
  }, [loadData])

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    setSavingProfile(true)
    try {
      await api('/api/my/academic-research', {
        method: 'POST',
        body: JSON.stringify({ action: 'UPDATE_PROFILE', ...profileForm }),
      })
      toast({ title: 'تم تحديث بيانات الباحث الأكاديمي ✅' })
      setEditingProfile(false)
      await loadData()
    } catch (err: any) {
      toast({ title: 'تعذر حفظ البيانات', description: err?.message, variant: 'destructive' })
    } finally {
      setSavingProfile(false)
    }
  }

  const handleRequestRenewal = async () => {
    if (data?.profile?.openRenewalInvoice?.invoiceNo) {
      onOpenPayments?.(data.profile.openRenewalInvoice.invoiceNo)
      return
    }
    setRequestingRenewal(true)
    try {
      const res = await api<{ ok: boolean; invoice?: { invoiceNo: string; amount: number }; freeRenewed?: boolean }>(
        '/api/my/academic-research',
        { method: 'POST', body: JSON.stringify({ action: 'REQUEST_RENEWAL' }) },
      )
      if (res.freeRenewed) {
        toast({ title: 'تم تجديد اعتمادك السنوي بنجاح ✅' })
        await loadData()
      } else if (res.invoice?.invoiceNo) {
        toast({
          title: 'تم إصدار فاتورة تجديد الاعتماد السنوي',
          description: `رقم الفاتورة ${res.invoice.invoiceNo} بمبلغ ${res.invoice.amount}$ (قابلة للمنح والإعفاءات).`,
        })
        await loadData()
        onOpenPayments?.(res.invoice.invoiceNo)
      }
    } catch (err: any) {
      toast({ title: 'تعذر طلب التجديد', description: err?.message, variant: 'destructive' })
    } finally {
      setRequestingRenewal(false)
    }
  }

  const selectedReviewFeeUsd = reviewSpeed === 'FAST_TRACK'
    ? (data?.program.fastTrackReviewFeeUsd ?? 200)
    : (data?.program.peerReviewFeeUsd ?? 100)

  const handleSubmitResearch = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!paperFile) {
      toast({ title: 'يرجى إرفاق ملف البحث العلمي', variant: 'destructive' })
      return
    }
    if (resubmissionOf && changeStatement.trim().length < 20) {
      toast({ title: 'اكتب بيان تعديلات (20 حرفاً على الأقل) يوضح ما عدّلته بناءً على سبب الرفض', variant: 'destructive' })
      return
    }
    if (track === 'PUBLICATION' && (!declaredPeerReviewed || committeeNames.trim().length < 4)) {
      toast({ title: 'لطلب النشر يجب الإقرار بتحكيم البحث وذكر أسماء لجنة التحكيم', variant: 'destructive' })
      return
    }
    setSubmitting(true)
    try {
      const fd = new FormData()
      fd.append('action', 'SUBMIT_RESEARCH')
      fd.append('track', track)
      if (track === 'PEER_REVIEW') fd.append('reviewSpeed', reviewSpeed)
      fd.append('title', title.trim())
      if (titleEn.trim()) fd.append('titleEn', titleEn.trim())
      fd.append('abstract', abstract.trim())
      if (keywords.trim()) fd.append('keywords', keywords.trim())
      if (specialization.trim()) fd.append('specialization', specialization.trim())
      fd.append('file', paperFile)
      if (resubmissionOf) {
        fd.append('resubmissionOfId', resubmissionOf.id)
        fd.append('changeStatement', changeStatement.trim())
      }
      if (track === 'PUBLICATION') {
        fd.append('declaredPeerReviewed', 'true')
        fd.append('committeeNames', committeeNames.trim())
        if (committeeProofFile) fd.append('committeeProof', committeeProofFile)
      }
      const res = await fetch('/api/my/academic-research', { method: 'POST', body: fd, credentials: 'same-origin' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'تعذر رفع البحث')

      setTitle('')
      setTitleEn('')
      setAbstract('')
      setKeywords('')
      setPaperFile(null)
      setDeclaredPeerReviewed(false)
      setCommitteeNames('')
      setCommitteeProofFile(null)
      setResubmissionOf(null)
      setChangeStatement('')

      if (json?.duplicate) {
        toast({
          title: 'هذا البحث مقدّم مسبقاً',
          description: json.message || 'نفس الملف والبيانات موجودة عندنا؛ لم ننشئ بحثاً أو فاتورة ثانية. إن أردت نسخة مختلفة غيّر الملف أو البيانات.',
        })
        await loadData()
      } else if (track === 'PEER_REVIEW' && json?.invoice?.invoiceNo) {
        toast({
          title: 'تم رفع البحث وإصدار فاتورة التحكيم العلمي',
          description: `رقم الفاتورة ${json.invoice.invoiceNo} بمبلغ ${json.invoice.amount}$ — أكمل السداد لإحالة البحث للتحكيم.`,
        })
        await loadData()
        onOpenPayments?.(json.invoice.invoiceNo)
      } else {
        toast({ title: 'تم إرسال البحث بنجاح وهو الآن قيد مراجعة الإدارة ✅' })
        await loadData()
      }
    } catch (err: any) {
      toast({ title: 'تعذر رفع البحث', description: err?.message, variant: 'destructive' })
    } finally {
      setSubmitting(false)
    }
  }

  const handleUploadRevision = async (
    submissionId: string,
    file: File,
    meta?: { title?: string; titleEn?: string; abstract?: string; keywords?: string; specialization?: string; committeeNames?: string },
  ) => {
    setRevisingId(submissionId)
    try {
      const fd = new FormData()
      fd.append('action', 'REVISE_SUBMISSION')
      fd.append('submissionId', submissionId)
      fd.append('file', file)
      if (meta?.title !== undefined) fd.append('title', meta.title.trim())
      if (meta?.titleEn !== undefined) fd.append('titleEn', meta.titleEn.trim())
      if (meta?.abstract !== undefined) fd.append('abstract', meta.abstract.trim())
      if (meta?.keywords !== undefined) fd.append('keywords', meta.keywords.trim())
      if (meta?.specialization !== undefined) fd.append('specialization', meta.specialization.trim())
      if (meta?.committeeNames !== undefined) fd.append('committeeNames', meta.committeeNames.trim())
      const res = await fetch('/api/my/academic-research', { method: 'POST', body: fd, credentials: 'same-origin' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'تعذر رفع النسخة المعدّلة')
      toast({ title: 'تم رفع النسخة المعدّلة وإرسالها للمراجعة دون رسوم إضافية ✅' })
      setRevisionOpenId(null)
      setRevisionDraft({ title: '', titleEn: '', abstract: '', keywords: '', specialization: '', committeeNames: '', file: null })
      await loadData()
    } catch (err: any) {
      toast({ title: 'تعذر رفع النسخة المعدّلة', description: err?.message, variant: 'destructive' })
    } finally {
      setRevisingId(null)
    }
  }

  if (loading && !data) {
    return (
      <Card className="border-[#0f2b46]/10">
        <CardContent className="flex h-44 items-center justify-center gap-2 text-xs font-bold text-slate-500">
          <Loader2 className="h-5 w-5 animate-spin text-[#c9a227]" />
          جاري تحميل صفحة الباحث الأكاديمي...
        </CardContent>
      </Card>
    )
  }

  if (data?.deletedNotice) {
    return (
      <Card className="border-red-200 bg-red-50">
        <CardContent className="space-y-2 p-5 text-sm">
          <p className="font-black text-red-800">تم إغلاق وحذف ملف الباحث الأكاديمي</p>
          {data.deletedNotice.reason && <p className="text-xs font-bold text-red-700">السبب: {data.deletedNotice.reason}</p>}
        </CardContent>
      </Card>
    )
  }

  const profile = data?.profile
  const intakeOpen = data?.program.intakeOpen === true
  const pendingApp = !profile ? data?.applications?.[0] : null

  if (!profile) {
    const unpaidInv = pendingApp?.payments?.find((p) => p.purpose === 'SERVICE_FEE' && p.status === 'UNPAID')
    return (
      <Card className="border-[#0f2b46]/10">
        <CardContent className="space-y-4 p-6">
          <div className="flex items-center gap-2 text-[#0f2b46]">
            <BookOpenCheck className="h-6 w-6 text-[#c9a227]" />
            <h2 className="text-lg font-black">برنامج الباحث الأكاديمي والبحوث المحكّمة</h2>
          </div>
          {pendingApp ? (
            <div className="space-y-3 rounded-xl border bg-slate-50 p-4 text-xs">
              <p className="font-black text-[#0f2b46]">حالة طلبك ({pendingApp.reference}):</p>
              {pendingApp.status === 'AWAITING_TUITION' && unpaidInv ? (
                <div className="space-y-2">
                  <p className="font-bold text-emerald-800">تمت الموافقة على طلبك من الإدارة! يرجى إتمام سداد رسوم الاعتماد السنوي ({unpaidInv.amount}$) لتفعيل صفحة الباحث الأكاديمي.</p>
                  <Button size="sm" onClick={() => onOpenPayments?.(unpaidInv.invoiceNo)} className="bg-[#0f2b46] font-black">
                    <CreditCard className="ml-1.5 h-4 w-4" /> سداد الفاتورة ({unpaidInv.invoiceNo})
                  </Button>
                </div>
              ) : pendingApp.status === 'REJECTED' ? (
                <div className="space-y-2.5">
                  <p className="font-bold text-red-700">تعذّر قبول الطلب الحالي من الإدارة.</p>
                  {pendingApp.rejectionReason && (
                    <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-bold text-red-800">
                      سبب الرفض: {pendingApp.rejectionReason}
                    </div>
                  )}
                  {intakeOpen ? (
                    <a href="/apply?program=academic-researcher-accreditation">
                      <Button size="sm" className="bg-[#0f2b46] font-black">
                        <RotateCcw className="ml-1.5 h-3.5 w-3.5" /> إعادة تقديم طلب باحث أكاديمي
                      </Button>
                    </a>
                  ) : <p>التقديم مغلق حتى اعتماد الإدارة للإعدادات.</p>}
                </div>
              ) : pendingApp.status === 'DOCUMENTS_NEED_REPLACEMENT' ? (
                <div className="space-y-2.5">
                  <p className="font-bold text-red-700">الإدارة طلبت استبدال مرفقات محددة قبل متابعة طلب الباحث.</p>
                  {pendingApp.documentReplacement?.note && (
                    <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-bold text-red-800">
                      {pendingApp.documentReplacement.note}
                    </div>
                  )}
                  <p className="text-[11px] font-bold text-slate-600">المسموح تعديله الآن هو المرفقات المطلوبة فقط، من صفحة التقديم والتتبع؛ بقية الطلب تبقى كما هي حتى تعيد الإدارة دراسته.</p>
                  <a href="/apply?program=academic-researcher-accreditation">
                    <Button size="sm" className="bg-[#0f2b46] font-black">
                      <Upload className="ml-1.5 h-3.5 w-3.5" /> رفع المرفقات البديلة
                    </Button>
                  </a>
                </div>
              ) : pendingApp.status === 'CERTIFIED' ? (
                <p className="font-bold text-amber-800">طلبك معتمد في السجل لكن ملف الباحث لم يظهر بعد؛ حدّث الصفحة، وإن بقي مختفياً تواصل مع الإدارة لتشغيل إعادة تفعيل الأثر — لا تقدّم طلباً ثانياً ولا تسدد ثانية.</p>
              ) : pendingApp.status === 'AWAITING_TUITION' ? (
                <p className="font-bold text-amber-800">طلبك بانتظار السداد لكن لا توجد فاتورة مفتوحة ظاهرة هنا؛ راجع تبويب المدفوعات، وإن لم تجدها تواصل مع الإدارة قبل أي دفع.</p>
              ) : (
                <p className="font-bold text-amber-800">طلبك ومرفقاتك قيد الدراسة حالياً من قبل الإدارة، وسيصلك إشعار عبر البريد الإلكتروني فور الموافقة.</p>
              )}
            </div>
          ) : (
            <div className="space-y-3 text-xs font-bold text-slate-600">
              <p>انضم كباحث أكاديمي معتمد للحصول على شهادة اعتماد سنوية وكارنيه باحث وزاوية بحثية عامة لنشر بحوثك العلمية أو إرسالها للتحكيم.</p>
              {intakeOpen ? (
                <a href="/apply?program=academic-researcher-accreditation">
                  <Button size="sm" className="bg-[#0f2b46] font-black">تقديم طلب باحث أكاديمي</Button>
                </a>
              ) : <p>التقديم مغلق حتى اعتماد الإدارة للإعدادات.</p>}
            </div>
          )}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-5">
      {/* Professional Researcher Hero */}
      <Card className="overflow-hidden border-[#0f2b46]/15 bg-gradient-to-l from-[#0f2b46] via-[#143758] to-[#1b466f] text-white">
        <CardContent className="space-y-4 p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className={profile.isAccreditationActive ? 'border border-emerald-300/30 bg-emerald-400/20 text-emerald-200' : 'border border-red-300/30 bg-red-500/20 text-red-200'}>
                  {profile.effectiveStatus === 'ACTIVE' ? 'باحث أكاديمي معتمد ✓' : profile.effectiveStatus === 'EXPIRED' ? 'انتهت صلاحية الاعتماد السنوي' : 'الاعتماد ملغى'}
                </Badge>
                {profile.certificate?.serial && (
                  <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[11px] font-bold text-[#e0b83a]">{profile.certificate.serial}</span>
                )}
              </div>
              <h2 className="text-xl font-black text-white">
                {profile.titleAr ? `${profile.titleAr} ` : ''}{profile.fullName}
              </h2>
              <p className="text-xs font-bold text-slate-200">
                {[profile.specialization, profile.institution, profile.country].filter(Boolean).join(' · ') || 'باحث أكاديمي في الأكاديمية الأمريكية'}
              </p>
              <p className="text-[11px] text-slate-300">
                تاريخ الاعتماد: {new Date(profile.accreditedAt).toLocaleDateString('ar-EG')} · صالح حتى: {new Date(profile.expiresAt).toLocaleDateString('ar-EG')}
              </p>
              {(profile.orcidId || profile.googleScholarUrl) && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {profile.orcidId && (
                    <a
                      href={`https://orcid.org/${encodeURIComponent(profile.orcidId)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-full bg-emerald-400/15 px-2.5 py-0.5 font-mono text-[11px] font-bold text-emerald-200 hover:bg-emerald-400/25"
                    >
                      ORCID: {profile.orcidId} <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {profile.googleScholarUrl && (
                    <a
                      href={profile.googleScholarUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-full bg-sky-400/15 px-2.5 py-0.5 text-[11px] font-bold text-sky-200 hover:bg-sky-400/25"
                    >
                      Google Scholar <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {profile.effectiveStatus !== 'REVOKED' && (
                <a href={`/researchers/${encodeURIComponent(profile.slug)}`} target="_blank" rel="noopener noreferrer">
                  <Button size="sm" className="bg-[#c9a227] font-black text-[#0f2b46] hover:bg-[#d8b136]">
                    <ExternalLink className="ml-1.5 h-3.5 w-3.5" /> زاويتي البحثية العامة
                  </Button>
                </a>
              )}
              <Button size="sm" variant="outline" onClick={() => setEditingProfile((v) => !v)} className="border-white/30 bg-white/10 font-bold text-white hover:bg-white/20">
                تعديل الملف التعريفي
              </Button>
            </div>
          </div>

          {profile.effectiveStatus === 'REVOKED' && (
            <div className="rounded-xl border border-red-300/40 bg-red-900/40 p-3 text-xs font-bold text-red-100">
              <AlertTriangle className="ml-1 inline h-4 w-4" />
              تم إلغاء اعتمادك كباحث أكاديمي{profile.revokedReason ? ` — السبب: ${profile.revokedReason}` : ''}.
              {profile.openRenewalInvoice && ` لا تسدد فاتورة التجديد المفتوحة (${profile.openRenewalInvoice.invoiceNo}): لن تمدّد الاعتماد ما دام ملغى، وراجع الإدارة أولاً.`}
            </div>
          )}

          {profile.canRequestRenewal && profile.effectiveStatus !== 'REVOKED' && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/40 bg-amber-900/40 p-3 text-xs font-bold text-amber-100">
              <div>
                <AlertTriangle className="ml-1 inline h-4 w-4" />
                {profile.effectiveStatus === 'EXPIRED'
                  ? 'انتهت صلاحية اعتمادك السنوي. جدّد اعتمادك ذاتياً الآن لإعادة فتح رفع البحوث الجديدة.'
                  : `تبقى على انتهاء اعتمادك السنوي ${Math.max(0, profile.daysRemaining ?? 0)} يوماً. يمكنك التجديد الذاتي الآن دون انقطاع.`}
              </div>
              <Button
                size="sm"
                disabled={requestingRenewal}
                onClick={() => void handleRequestRenewal()}
                className="bg-[#c9a227] text-xs font-black text-[#0f2b46] hover:bg-[#d8b136]"
              >
                {requestingRenewal ? <Loader2 className="ml-1.5 h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="ml-1.5 h-3.5 w-3.5" />}
                {profile.openRenewalInvoice
                  ? `سداد فاتورة التجديد (${profile.openRenewalInvoice.invoiceNo} — ${profile.openRenewalInvoice.amount}$)`
                  : `تجديد الاعتماد السنوي (${data?.program.renewalFeeUsd ?? data?.program.accreditationFeeUsd ?? 150}$)`}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Profile Editor */}
      {editingProfile && (
        <Card className="border-[#c9a227]/40 bg-[#fffdf7]">
          <CardContent className="p-4">
            <form onSubmit={saveProfile} className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs font-black">اللقب العلمي (مثال: د. / أ.د. / باحث)</Label>
                <Input value={profileForm.titleAr} onChange={(e) => setProfileForm((p) => ({ ...p, titleAr: e.target.value }))} className="bg-white text-xs" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-black">الاسم بالإنجليزية (اختياري)</Label>
                <Input dir="ltr" value={profileForm.fullNameEn} onChange={(e) => setProfileForm((p) => ({ ...p, fullNameEn: e.target.value }))} className="bg-white text-xs" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-black">التخصص البحثي</Label>
                <Input value={profileForm.specialization} onChange={(e) => setProfileForm((p) => ({ ...p, specialization: e.target.value }))} className="bg-white text-xs" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-black">المؤسسة / الجامعة</Label>
                <Input value={profileForm.institution} onChange={(e) => setProfileForm((p) => ({ ...p, institution: e.target.value }))} className="bg-white text-xs" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-black">معرّف ORCID iD (اختياري)</Label>
                <Input dir="ltr" placeholder="0000-0002-1825-0097" value={profileForm.orcidId} onChange={(e) => setProfileForm((p) => ({ ...p, orcidId: e.target.value }))} className="bg-white text-xs" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-black">رابط Google Scholar (اختياري)</Label>
                <Input dir="ltr" placeholder="https://scholar.google.com/citations?user=..." value={profileForm.googleScholarUrl} onChange={(e) => setProfileForm((p) => ({ ...p, googleScholarUrl: e.target.value }))} className="bg-white text-xs" />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs font-black">نبذة تعريفية عن الباحث (تظهر في الزاوية العامة)</Label>
                <Textarea rows={3} value={profileForm.bio} onChange={(e) => setProfileForm((p) => ({ ...p, bio: e.target.value }))} className="bg-white text-xs" />
              </div>
              <div className="flex justify-end gap-2 sm:col-span-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setEditingProfile(false)}>إلغاء</Button>
                <Button type="submit" size="sm" disabled={savingProfile} className="bg-[#0f2b46] font-black">
                  <Save className="ml-1 h-3.5 w-3.5" /> حفظ الملف
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Credentials Row: Certificate + ID Card (Admin-Uploaded Design Only) */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="border-[#0f2b46]/10">
          <CardContent className="space-y-3 p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Award className="h-5 w-5 text-[#c9a227]" />
                <h3 className="text-sm font-black text-[#0f2b46]">شهادة اعتماد الباحث الأكاديمي</h3>
              </div>
              {profile.certificate?.serial && <Badge variant="secondary" className="font-mono text-[10px]">{profile.certificate.serial}</Badge>}
            </div>
            {profile.hasCertificatePdf ? (
              <div className="flex flex-wrap gap-2">
                <a href="/api/my/academic-research/file?kind=CERT&inline=1" target="_blank" rel="noopener noreferrer">
                  <Button size="sm" className="bg-[#0f2b46] text-xs font-black">
                    <ExternalLink className="ml-1.5 h-3.5 w-3.5" /> عرض الشهادة
                  </Button>
                </a>
                <a href="/api/my/academic-research/file?kind=CERT" download>
                  <Button size="sm" variant="outline" className="text-xs font-bold">
                    <Download className="ml-1.5 h-3.5 w-3.5" /> تحميل PDF
                  </Button>
                </a>
                {profile.certificate?.serial && (
                  <a href={`/verify?serial=${encodeURIComponent(profile.certificate.serial)}`} target="_blank" rel="noopener noreferrer">
                    <Button size="sm" variant="outline" className="text-xs font-bold text-emerald-700">
                      <ShieldCheck className="ml-1 h-3.5 w-3.5" /> التحقق الإلكتروني
                    </Button>
                  </a>
                )}
              </div>
            ) : (
              <p className="rounded-lg bg-slate-50 p-3 text-xs font-bold text-slate-500">
                شهادتك مسجلة بالنظام برقم ({profile.certificate?.serial || '—'}) وبانتظار رفع النسخة الرسمية بتصميم الأكاديمية من الإدارة.
              </p>
            )}
          </CardContent>
        </Card>

        <Card className="border-[#0f2b46]/10">
          <CardContent className="space-y-3 p-4">
            <div className="flex items-center gap-2">
              <IdCard className="h-5 w-5 text-[#c9a227]" />
              <h3 className="text-sm font-black text-[#0f2b46]">كارنيه الباحث الأكاديمي</h3>
            </div>
            {profile.hasIdCard ? (
              <div className="flex flex-wrap gap-2">
                <a href="/api/my/academic-research/file?kind=ID_CARD&inline=1" target="_blank" rel="noopener noreferrer">
                  <Button size="sm" className="bg-[#0f2b46] text-xs font-black">
                    <ExternalLink className="ml-1.5 h-3.5 w-3.5" /> عرض الكارنيه
                  </Button>
                </a>
                <a href="/api/my/academic-research/file?kind=ID_CARD" download>
                  <Button size="sm" variant="outline" className="text-xs font-bold">
                    <Download className="ml-1.5 h-3.5 w-3.5" /> تحميل الكارنيه
                  </Button>
                </a>
              </div>
            ) : (
              <p className="rounded-lg bg-slate-50 p-3 text-xs font-bold text-slate-500">
                سيظهر هنا كارنيه الباحث الأكاديمي فور رفعه من قبل الأكاديمية.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Submit Scientific Research Form */}
      {profile.isAccreditationActive && !intakeOpen && (
        <p className="rounded-lg bg-slate-50 p-3 text-xs font-bold text-slate-600">استقبال الأبحاث الجديدة مغلق حتى اعتماد الإدارة للإعدادات. طلباتك القائمة تظل متاحة أدناه.</p>
      )}
      {profile.isAccreditationActive && intakeOpen && (
        <Card className="border-[#0f2b46]/15">
          <CardContent className="space-y-4 p-5">
            <div>
              <h3 className="flex items-center gap-2 text-base font-black text-[#0f2b46]">
                <FileUp className="h-5 w-5 text-[#c9a227]" /> رفع بحث علمي جديد (نشر أو تحكيم)
              </h3>
              <p className="mt-1 text-xs font-bold text-slate-500">
                يدعم جميع الصيغ الأكاديمية: PDF, Word (DOC/DOCX), RTF, ODT, PowerPoint, Excel, ZIP.
              </p>
            </div>

            {/* Track Switcher */}
            <div className="grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setTrack('PUBLICATION')}
                className={`rounded-xl border-2 p-3.5 text-right transition ${track === 'PUBLICATION' ? 'border-[#0f2b46] bg-[#0f2b46]/5' : 'border-slate-200 hover:bg-slate-50'}`}
              >
                <p className="text-sm font-black text-[#0f2b46]">1. طلب نشر بحث محكّم مسبقاً</p>
                <p className="mt-1 text-xs text-slate-600">يتطلب إقراراً بأن البحث محكّم وذكر أسماء لجنة التحكيم (مع إمكانية إرفاق ورقة اللجنة). مجاني بعد موافقة الإدارة.</p>
              </button>
              <button
                type="button"
                onClick={() => setTrack('PEER_REVIEW')}
                className={`rounded-xl border-2 p-3.5 text-right transition ${track === 'PEER_REVIEW' ? 'border-[#c9a227] bg-[#fffaf0]' : 'border-slate-200 hover:bg-slate-50'}`}
              >
                <p className="text-sm font-black text-[#0f2b46]">2. طلب تحكيم علمي عبر الأكاديمية</p>
                <p className="mt-1 text-xs text-slate-600">
                  تحكيم عادي ({data?.program.peerReviewFeeUsd ?? 100}$) أو سريع ({data?.program.fastTrackReviewFeeUsd ?? 200}$) — قابلة للمنح والإعفاءات الجزئية.
                </p>
              </button>
            </div>

            {track === 'PEER_REVIEW' && (
              <div className="grid gap-2.5 rounded-xl border border-[#c9a227]/30 bg-[#fffdf7] p-3.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setReviewSpeed('STANDARD')}
                  className={`rounded-lg border-2 p-3 text-right transition ${reviewSpeed === 'STANDARD' ? 'border-[#0f2b46] bg-white shadow-xs' : 'border-slate-200 bg-white/60 hover:bg-white'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black text-[#0f2b46]">التحكيم العلمي العادي</span>
                    <Badge variant="secondary" className="text-[11px] font-black">{data?.program.peerReviewFeeUsd ?? 100}$</Badge>
                  </div>
                  <p className="mt-1 text-[11px] font-bold text-slate-500">مهلة التحكيم القياسية: {data?.program.standardReviewDays ?? 14} يوماً</p>
                </button>
                <button
                  type="button"
                  onClick={() => setReviewSpeed('FAST_TRACK')}
                  className={`rounded-lg border-2 p-3 text-right transition ${reviewSpeed === 'FAST_TRACK' ? 'border-[#c9a227] bg-amber-50/70 shadow-xs' : 'border-slate-200 bg-white/60 hover:bg-white'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1 text-xs font-black text-[#0f2b46]">
                      <Zap className="h-3.5 w-3.5 text-[#c9a227]" /> التحكيم العلمي السريع (Fast-Track)
                    </span>
                    <Badge className="bg-[#c9a227] text-[11px] font-black text-[#0f2b46]">{data?.program.fastTrackReviewFeeUsd ?? 200}$</Badge>
                  </div>
                  <p className="mt-1 text-[11px] font-bold text-slate-600">أولوية في الإحالة ومهلة تحكيم مستعجلة: {data?.program.fastTrackReviewDays ?? 5} أيام</p>
                </button>
              </div>
            )}

            <form onSubmit={handleSubmitResearch} className="space-y-3">
              {resubmissionOf && (
                <div className="space-y-2 rounded-xl border-2 border-amber-200 bg-amber-50/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-black text-[#0f2b46]">إعادة تقديم البحث المرفوض «{resubmissionOf.title}» — يجب أن يختلف الملف عن المرفوض، والخادم يتحقق من بصمته.</p>
                    <Button size="sm" type="button" variant="outline" className="h-7 text-[11px] font-bold" onClick={() => { setResubmissionOf(null); setChangeStatement('') }}>إلغاء الربط وتقديم بحث جديد</Button>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs font-black">بيان التعديلات بناءً على سبب الرفض *</Label>
                    <Textarea rows={3} value={changeStatement} onChange={(e) => setChangeStatement(e.target.value)} placeholder="مثال: أعدت كتابة المنهجية، وأضفت مراجع 2024-2025، وصححت جداول النتائج... (20 حرفاً على الأقل)" required className="bg-white text-xs" />
                  </div>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs font-black">عنوان البحث *</Label>
                  <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="اكتب عنوان البحث العلمي..." required className="text-xs" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-black">العنوان بالإنجليزية (اختياري)</Label>
                  <Input dir="ltr" value={titleEn} onChange={(e) => setTitleEn(e.target.value)} placeholder="Research Title in English" className="text-xs" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-black">التخصص العلمي</Label>
                  <Input value={specialization} onChange={(e) => setSpecialization(e.target.value)} placeholder="مثال: إدارة الأعمال، القانون، التربية..." className="text-xs" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-black">الكلمات المفتاحية (اختياري)</Label>
                  <Input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="مثال: التحول الرقمي، القيادة، الحوكمة" className="text-xs" />
                </div>
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-black">ملخص البحث العلمي *</Label>
                <Textarea rows={4} value={abstract} onChange={(e) => setAbstract(e.target.value)} placeholder="اكتب ملخص البحث (20 حرفاً على الأقل)..." required className="text-xs" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-black">ملف البحث (PDF, DOCX, DOC, RTF, ODT, PPTX, XLSX, ZIP) *</Label>
                <Input type="file" accept=".pdf,.doc,.docx,.rtf,.odt,.ppt,.pptx,.xls,.xlsx,.txt,.zip" onChange={(e) => setPaperFile(e.target.files?.[0] || null)} required className="text-xs" />
                {track === 'PEER_REVIEW' && (
                  <p className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] font-bold text-blue-900">
                    ملاحظة لسرية التحكيم (التحكيم الأعمى): يُفضّل إزالة اسم الباحث وانتمائه المؤسسي من داخل ملف البحث قبل الرفع للحفاظ على حيادية التحكيم العلمي.
                  </p>
                )}
              </div>

              {track === 'PUBLICATION' && (
                <div className="space-y-3 rounded-xl border-2 border-amber-200 bg-amber-50/70 p-4">
                  <label className="flex cursor-pointer items-start gap-2.5 text-xs font-black text-[#0f2b46]">
                    <input type="checkbox" className="mt-1" checked={declaredPeerReviewed} onChange={(e) => setDeclaredPeerReviewed(e.target.checked)} required />
                    <span>أقرّ إقراراً صريحاً بأن هذا البحث قد خضع لتحكيم علمي معتمد ومستوفٍ للمعايير الأكاديمية، وأتحمل كامل المسؤولية العلمية عن صحة بيانات لجنة التحكيم المذكورة أدناه.</span>
                  </label>
                  <div className="space-y-1">
                    <Label className="text-xs font-black">أسماء أعضاء لجنة التحكيم *</Label>
                    <Textarea rows={2} value={committeeNames} onChange={(e) => setCommitteeNames(e.target.value)} placeholder="اذكر أسماء المحكّمين وصفاتهم العلمية..." required className="bg-white text-xs" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs font-black">ورقة / شهادة لجنة التحكيم (اختياري — يُوصى برفعها لتسريع الموافقة)</Label>
                    <Input type="file" accept=".pdf,.doc,.docx,.rtf,.zip" onChange={(e) => setCommitteeProofFile(e.target.files?.[0] || null)} className="bg-white text-xs" />
                  </div>
                </div>
              )}

              <Button type="submit" disabled={submitting} className="bg-[#0f2b46] text-xs font-black">
                {submitting ? <Loader2 className="ml-1.5 h-4 w-4 animate-spin" /> : <Upload className="ml-1.5 h-4 w-4" />}
                {track === 'PUBLICATION'
                  ? 'إرسال طلب نشر البحث للإدارة'
                  : `إرسال طلب ${reviewSpeed === 'FAST_TRACK' ? 'التحكيم السريع' : 'التحكيم العلمي'} (${selectedReviewFeeUsd}$)`}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      {/* My Submitted Research Papers */}
      <Card className="border-[#0f2b46]/10">
        <CardContent className="space-y-3 p-5">
          <h3 className="flex items-center gap-2 text-base font-black text-[#0f2b46]">
            <FileCheck2 className="h-5 w-5 text-[#c9a227]" /> بحوثي المرفوعة ({profile.submissions.length})
          </h3>
          {profile.submissions.length === 0 ? (
            <p className="text-xs font-bold text-slate-500">لم ترفع أي بحوث علمية بعد.</p>
          ) : profile.submissions.map((sub) => {
            const st = SUB_STATUS_BADGE[sub.status] || { label: sub.status, cls: 'bg-slate-100 text-slate-700' }
            const isRevisionOpen = revisionOpenId === sub.id
            return (
              <div key={sub.id} className="space-y-2.5 rounded-xl border bg-slate-50/60 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-black text-[#0f2b46]">{sub.title}</h4>
                      <Badge variant="outline" className="text-[10px] font-black">{sub.track === 'PEER_REVIEW' ? 'تحكيم علمي' : 'طلب نشر'}</Badge>
                      {sub.reviewSpeed === 'FAST_TRACK' && (
                        <Badge className="gap-1 bg-amber-100 text-[10px] font-black text-amber-900">
                          <Zap className="h-3 w-3" /> سريع
                        </Badge>
                      )}
                      <Badge className={st.cls}>{st.label}</Badge>
                      {sub.paperSerial && (
                        <span className="rounded bg-[#0f2b46]/10 px-2 py-0.5 font-mono text-[10px] font-black text-[#0f2b46]">{sub.paperSerial}</span>
                      )}
                    </div>
                    <p className="text-[11px] font-bold text-slate-500">
                      الملف: {sub.fileName} · النسخة #{sub.revisionNumber} · {new Date(sub.createdAt).toLocaleDateString('ar-EG')}
                      {sub.journalIssue && ` · المجلد ${sub.journalIssue.volumeNumber} — العدد ${sub.journalIssue.issueNumber} (${sub.journalIssue.year})`}
                    </p>
                    {sub.status === 'PUBLISHED' && (
                      <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold text-slate-500">
                        <span className="inline-flex items-center gap-1"><Eye className="h-3.5 w-3.5" /> {sub.viewsCount ?? 0} مشاهدة</span>
                        <span className="inline-flex items-center gap-1"><Download className="h-3.5 w-3.5" /> {sub.downloadsCount ?? 0} تحميل</span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <a href={`/api/my/academic-research/file?kind=SUBMISSION&id=${encodeURIComponent(sub.id)}`} download>
                      <Button size="sm" variant="outline" className="h-8 gap-1 text-xs font-bold">
                        <Download className="h-3.5 w-3.5" /> ملف البحث
                      </Button>
                    </a>
                    {sub.pubCertFileName && (
                      <a href={`/api/my/academic-research/file?kind=PUB_CERT&id=${encodeURIComponent(sub.id)}&inline=1`} target="_blank" rel="noopener noreferrer">
                        <Button size="sm" variant="outline" className="h-8 gap-1 border-emerald-200 text-xs font-black text-emerald-700">
                          <Award className="h-3.5 w-3.5" /> شهادة البحث
                        </Button>
                      </a>
                    )}
                    {sub.status === 'AWAITING_REVIEW_FEE' && sub.reviewPayment?.invoiceNo && (
                      <Button size="sm" onClick={() => onOpenPayments?.(sub.reviewPayment?.invoiceNo)} className="h-8 bg-[#c9a227] text-xs font-black text-[#0f2b46] hover:bg-[#d8b136]">
                        <CreditCard className="ml-1 h-3.5 w-3.5" /> سداد رسوم التحكيم ({sub.reviewPayment.amount}$)
                      </Button>
                    )}
                    {sub.status === 'REVISIONS_REQUIRED' && profile.isAccreditationActive && (
                      <Button
                        size="sm"
                        type="button"
                        onClick={() => {
                          if (isRevisionOpen) {
                            setRevisionOpenId(null)
                          } else {
                            setRevisionOpenId(sub.id)
                            setRevisionDraft({
                              title: sub.title,
                              titleEn: sub.titleEn || '',
                              abstract: sub.abstract,
                              keywords: sub.keywords || '',
                              specialization: sub.specialization || '',
                              committeeNames: sub.committeeNames || '',
                              file: null,
                            })
                          }
                        }}
                        className="h-8 gap-1 bg-[#0f2b46] text-xs font-black text-white hover:bg-[#173a5e]"
                      >
                        <Upload className="h-3.5 w-3.5" /> {isRevisionOpen ? 'إغلاق نموذج التعديل' : 'تعديل ورفع النسخة المعدّلة'}
                      </Button>
                    )}
                    {sub.status === 'REJECTED' && profile.isAccreditationActive && intakeOpen && (
                      <Button
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setTrack(sub.track)
                          setReviewSpeed(sub.reviewSpeed === 'FAST_TRACK' ? 'FAST_TRACK' : 'STANDARD')
                          setDeclaredPeerReviewed(false)
                          setPaperFile(null)
                          setTitle(sub.title)
                          setTitleEn(sub.titleEn || '')
                          setAbstract(sub.abstract)
                          setKeywords(sub.keywords || '')
                          setSpecialization(sub.specialization || '')
                          if (sub.committeeNames) setCommitteeNames(sub.committeeNames)
                          setResubmissionOf({ id: sub.id, title: sub.title })
                          setChangeStatement('')
                          toast({ title: 'تم تعبئة بيانات البحث في نموذج الرفع أعلاه', description: 'عدّل الملاحظات المطلوبة وأرفق الملف المحدّث لإعادة التقديم.' })
                        }}
                        className="h-8 gap-1 border-[#0f2b46]/25 text-xs font-black text-[#0f2b46]"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> إعادة التقديم كبحث محدّث
                      </Button>
                    )}
                    {sub.status === 'PUBLISHED' && (
                      <a href={`/research/${encodeURIComponent(sub.paperSerial || sub.id)}`} target="_blank" rel="noopener noreferrer">
                        <Button size="sm" variant="outline" className="h-8 gap-1 text-xs font-bold text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5" /> صفحة البحث الرسمية
                        </Button>
                      </a>
                    )}
                  </div>
                </div>
                {sub.decisionReason && (
                  <p className="rounded-lg border bg-white p-2.5 text-xs font-bold text-slate-700">
                    {sub.status === 'REJECTED' ? 'سبب الرفض: ' : sub.status === 'REVISIONS_REQUIRED' ? 'التعديلات المطلوبة: ' : 'ملاحظة الإدارة: '}
                    {sub.decisionReason}
                    {sub.status === 'REVISIONS_REQUIRED' && ' — المسموح تعديله: العنوان والملخص والكلمات والتخصص واللجنة (للنشر) وملف النسخة المعدّلة، بلا رسوم إضافية وبلا تغيير المسار.'}
                    {sub.status === 'REJECTED' && ' — إعادة التقديم طلب جديد: عدّل الملف أو البيانات بحسب السبب، ويجوز تغيير المسار والسرعة، وتُحسب رسوم التحكيم المضبوطة من الإدارة من جديد.'}
                  </p>
                )}
                {isRevisionOpen && sub.status === 'REVISIONS_REQUIRED' && profile.isAccreditationActive && (
                  <div className="space-y-3 rounded-xl border border-purple-200 bg-white p-4">
                    <p className="text-xs font-black text-[#0f2b46]">تحديث بيانات البحث ورفع النسخة المعدّلة (#{sub.revisionNumber + 1}) دون رسوم إضافية</p>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-[11px] font-black">عنوان البحث *</Label>
                        <Input value={revisionDraft.title} onChange={(e) => setRevisionDraft((d) => ({ ...d, title: e.target.value }))} className="h-8 text-xs" />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] font-black">العنوان بالإنجليزية</Label>
                        <Input dir="ltr" value={revisionDraft.titleEn} onChange={(e) => setRevisionDraft((d) => ({ ...d, titleEn: e.target.value }))} className="h-8 text-xs" />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] font-black">التخصص</Label>
                        <Input value={revisionDraft.specialization} onChange={(e) => setRevisionDraft((d) => ({ ...d, specialization: e.target.value }))} className="h-8 text-xs" />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] font-black">الكلمات المفتاحية</Label>
                        <Input value={revisionDraft.keywords} onChange={(e) => setRevisionDraft((d) => ({ ...d, keywords: e.target.value }))} className="h-8 text-xs" />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px] font-black">ملخص البحث *</Label>
                      <Textarea rows={3} value={revisionDraft.abstract} onChange={(e) => setRevisionDraft((d) => ({ ...d, abstract: e.target.value }))} className="text-xs" />
                    </div>
                    {sub.track === 'PUBLICATION' && (
                      <div className="space-y-1">
                        <Label className="text-[11px] font-black">أسماء أعضاء لجنة التحكيم *</Label>
                        <Textarea rows={2} value={revisionDraft.committeeNames} onChange={(e) => setRevisionDraft((d) => ({ ...d, committeeNames: e.target.value }))} className="text-xs" />
                      </div>
                    )}
                    <div className="space-y-1">
                      <Label className="text-[11px] font-black">ملف النسخة المعدّلة *</Label>
                      <Input
                        type="file"
                        accept=".pdf,.doc,.docx,.rtf,.odt,.ppt,.pptx,.xls,.xlsx,.txt,.zip"
                        onChange={(e) => setRevisionDraft((d) => ({ ...d, file: e.target.files?.[0] || null }))}
                        className="text-xs"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        type="button"
                        disabled={revisingId === sub.id || !revisionDraft.file}
                        onClick={() => {
                          if (!revisionDraft.file) {
                            toast({ title: 'يرجى اختيار ملف النسخة المعدّلة أولاً', variant: 'destructive' })
                            return
                          }
                          void handleUploadRevision(sub.id, revisionDraft.file, {
                            title: revisionDraft.title,
                            titleEn: revisionDraft.titleEn,
                            abstract: revisionDraft.abstract,
                            keywords: revisionDraft.keywords,
                            specialization: revisionDraft.specialization,
                            ...(sub.track === 'PUBLICATION' ? { committeeNames: revisionDraft.committeeNames } : {}),
                          })
                        }}
                        className="bg-[#0f2b46] text-xs font-black"
                      >
                        {revisingId === sub.id ? <Loader2 className="ml-1.5 h-3.5 w-3.5 animate-spin" /> : <Upload className="ml-1.5 h-3.5 w-3.5" />}
                        حفظ وإرسال النسخة المعدّلة
                      </Button>
                      <Button size="sm" type="button" variant="outline" onClick={() => setRevisionOpenId(null)} className="text-xs font-bold">
                        إلغاء
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </CardContent>
      </Card>
    </div>
  )
}
