'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Award, BookOpenCheck, CheckCircle2, Download, ExternalLink, Loader2, Send, Zap } from 'lucide-react'

const RUBRIC_CRITERIA = [
  { key: 'originality', labelAr: 'الأصالة والإضافة العلمية' },
  { key: 'methodology', labelAr: 'سلامة المنهجية البحثية' },
  { key: 'references', labelAr: 'حداثة التوثيق والمراجع' },
  { key: 'resultsClarity', labelAr: 'وضوح النتائج والتحليل' },
  { key: 'language', labelAr: 'السلامة اللغوية والتنظيم' },
] as const

type RubricKey = (typeof RUBRIC_CRITERIA)[number]['key']
type RubricScores = Record<RubricKey, number>
type DraftRubricScores = Record<RubricKey, number | null>

const EMPTY_RUBRIC: DraftRubricScores = {
  originality: null,
  methodology: null,
  references: null,
  resultsClarity: null,
  language: null,
}

interface ReviewPayload {
  reviewAcceptanceThreshold?: number
  assignment: {
    id: string
    status: string
    verdict?: string | null
    notes?: string | null
    rubricScores?: RubricScores | null
    rubricTotal?: number | null
    hasAppreciationCert?: boolean
    appreciationCertFileName?: string | null
    submissionRevision?: number
    isCurrentVersion?: boolean
    submittedAt?: string | null
    expiresAt: string
    reviewerName: string
    reviewerSpecialty?: string | null
  }
  submission: {
    id: string
    title: string
    titleEn?: string | null
    abstract: string
    keywords?: string | null
    specialization?: string | null
    fileName: string
    mimeType: string
    size: number
    revisionNumber: number
    reviewSpeed?: 'STANDARD' | 'FAST_TRACK' | string
    createdAt: string
  }
}

export default function PeerReviewerPortalPage() {
  const params = useParams<{ token: string }>()
  const token = String(params?.token || '')
  const [data, setData] = useState<ReviewPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const [verdict, setVerdict] = useState<'' | 'APPROVED' | 'REVISIONS_REQUIRED' | 'REJECTED'>('')
  const [rubricScores, setRubricScores] = useState<DraftRubricScores>({ ...EMPTY_RUBRIC })
  const [notes, setNotes] = useState('')
  const [reportFile, setReportFile] = useState<File | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null)

  const completedCriteriaCount = RUBRIC_CRITERIA.filter((c) => rubricScores[c.key] !== null).length
  const allCriteriaSelected = completedCriteriaCount === RUBRIC_CRITERIA.length
  const currentRubricTotal = RUBRIC_CRITERIA.reduce((sum, c) => sum + (rubricScores[c.key] ?? 0), 0)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/research-review/${encodeURIComponent(token)}`, { cache: 'no-store' })
        const json = await res.json().catch(() => ({}))
        if (!cancelled) {
          if (!res.ok) setError(json?.error || 'رابط التحكيم غير صالح أو منتهي الصلاحية')
          else setData(json)
        }
      } catch {
        if (!cancelled) setError('تعذر الاتصال بخدمة التحكيم')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 0)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [token])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!allCriteriaSelected) {
      setError('يرجى تحديد درجة من 1 إلى 10 لجميع المعايير العلمية الخمسة قبل إرسال القرار')
      return
    }
    if (!verdict) {
      setError('يرجى اختيار توصية التحكيم النهائية (قبول / تعديلات مطلوبة / رفض)')
      return
    }
    const threshold = data?.reviewAcceptanceThreshold ?? 30
    if (verdict === 'APPROVED' && currentRubricTotal < threshold) {
      setError(`لا تتطابق توصية القبول مع درجاتك: المجموع ${currentRubricTotal}/50 أقل من عتبة القبول المضبوطة من الإدارة (${threshold}/50)`)
      return
    }
    if (verdict === 'REJECTED' && currentRubricTotal >= threshold) {
      setError(`لا تتطابق توصية الرفض مع درجاتك: المجموع ${currentRubricTotal}/50 يبلغ عتبة القبول (${threshold}/50) أو يتجاوزها — راجع الدرجات أو اختر تعديلات مطلوبة`)
      return
    }
    if (notes.trim().length < 10) {
      setError('يرجى كتابة ملاحظات وتقييم علمي واضح (10 أحرف على الأقل)')
      return
    }
    const finalRubric = rubricScores as RubricScores
    setSubmitting(true)
    setError(null)
    try {
      const fd = new FormData()
      fd.append('verdict', verdict)
      fd.append('notes', notes.trim())
      fd.append('rubricScores', JSON.stringify(finalRubric))
      if (reportFile) fd.append('reportFile', reportFile)
      const res = await fetch(`/api/research-review/${encodeURIComponent(token)}`, { method: 'POST', body: fd })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'تعذر إرسال نتيجة التحكيم')
      setSubmittedMessage(`تم استلام توصية التحكيم بنجاح (${json.verdictAr || verdict}). شكراً لتعاونكم العلمي مع الأكاديمية الأمريكية.`)
      setData((prev) => prev ? {
        ...prev,
        assignment: {
          ...prev.assignment,
          status: 'SUBMITTED',
          verdict,
          notes: notes.trim(),
          rubricScores: { ...finalRubric },
          rubricTotal: currentRubricTotal,
          submittedAt: new Date().toISOString(),
        },
      } : prev)
    } catch (err: any) {
      setError(err?.message || 'تعذر إرسال التقييم')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div dir="rtl" className="min-h-screen bg-[#f5f7fa] text-[#0f2b46]">
      <header className="bg-[#0f2b46] text-white">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-4 py-4">
          <BookOpenCheck className="h-7 w-7 text-[#e0b83a]" />
          <div>
            <h1 className="text-base font-black">بوابة التحكيم العلمي للبحوث — AACT</h1>
            <p className="text-xs text-slate-300">رابط تحكيم خاص ومؤمّن للمحكّم دون الحاجة لتسجيل الدخول</p>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-5 px-4 py-8">
        {loading ? (
          <div className="flex h-48 items-center justify-center gap-2 text-sm font-bold text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin text-[#c9a227]" /> جاري التحقق من رابط التحكيم...
          </div>
        ) : !data ? (
          <Card className="border-red-200 bg-red-50">
            <CardContent className="p-6 text-center text-sm font-black text-red-700">
              {error || 'رابط التحكيم غير متاح'}
            </CardContent>
          </Card>
        ) : (
          <>
            <Card className="border-[#0f2b46]/15 bg-white">
              <CardContent className="space-y-4 p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-slate-500">مرحباً بالمحكّم الكريم: <strong className="text-[#0f2b46]">{data.assignment.reviewerName}</strong></p>
                    <p className="text-[11px] text-slate-400">صالح حتى: {new Date(data.assignment.expiresAt).toLocaleDateString('ar-EG')}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {data.submission.reviewSpeed === 'FAST_TRACK' && (
                      <Badge className="gap-1 bg-amber-100 text-amber-900">
                        <Zap className="h-3 w-3" /> تحكيم سريع
                      </Badge>
                    )}
                    <Badge className={data.assignment.status === 'SUBMITTED' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}>
                      {data.assignment.status === 'SUBMITTED' ? 'تم تسليم التحكيم ✓' : 'بانتظار قرار التحكيم'}
                    </Badge>
                  </div>
                </div>

                <div className="space-y-2 rounded-xl border bg-slate-50 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-black text-[#0f2b46]">{data.submission.title}</h2>
                    {data.submission.specialization && <Badge variant="secondary">{data.submission.specialization}</Badge>}
                    <Badge variant="outline">النسخة #{data.assignment.submissionRevision ?? data.submission.revisionNumber}</Badge>
                  </div>
                  {data.submission.titleEn && <p dir="ltr" className="text-right text-xs font-semibold text-slate-500">{data.submission.titleEn}</p>}
                  <p className="whitespace-pre-wrap text-xs leading-6 text-slate-700">{data.submission.abstract}</p>
                  {data.submission.keywords && <p className="text-[11px] font-bold text-slate-500">الكلمات المفتاحية: {data.submission.keywords}</p>}
                  <div className="flex flex-wrap gap-2 pt-2">
                    {data.submission.mimeType === 'application/pdf' && (
                      <a href={`/api/research-review/${encodeURIComponent(token)}?download=1&inline=1`} target="_blank" rel="noopener noreferrer">
                        <Button size="sm" variant="outline" className="gap-1.5 text-xs font-black">
                          <ExternalLink className="h-3.5 w-3.5" /> معاينة ملف البحث (PDF)
                        </Button>
                      </a>
                    )}
                    <a href={`/api/research-review/${encodeURIComponent(token)}?download=1`} download>
                      <Button size="sm" className="gap-1.5 bg-[#0f2b46] text-xs font-black">
                        <Download className="h-3.5 w-3.5" /> تحميل ملف البحث ({data.submission.fileName})
                      </Button>
                    </a>
                  </div>
                </div>
              </CardContent>
            </Card>

            {submittedMessage || data.assignment.status === 'SUBMITTED' ? (
              <Card className="border-emerald-200 bg-emerald-50">
                <CardContent className="space-y-3 p-6 text-sm">
                  <div className="flex items-center gap-2 font-black text-emerald-800">
                    <CheckCircle2 className="h-5 w-5" />
                    {submittedMessage || 'تم تسليم قرار التحكيم الخاص بكم لهذا البحث بنجاح.'}
                  </div>
                  {data.assignment.rubricTotal != null && data.assignment.rubricScores && (
                    <div className="rounded-xl border border-emerald-200 bg-white p-3.5 text-xs">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="font-black text-[#0f2b46]">درجات التقييم العلمي المعياري</span>
                        <Badge className="bg-emerald-100 font-black text-emerald-900">المجموع: {data.assignment.rubricTotal} / 50</Badge>
                      </div>
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {RUBRIC_CRITERIA.map((c) => (
                          <div key={c.key} className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5">
                            <span className="font-bold text-slate-600">{c.labelAr}</span>
                            <span className="font-black text-[#0f2b46]">{data.assignment.rubricScores?.[c.key] ?? '—'} / 10</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {data.assignment.notes && (
                    <p className="whitespace-pre-wrap rounded-lg bg-white p-3 text-xs text-slate-700">{data.assignment.notes}</p>
                  )}
                  {data.assignment.hasAppreciationCert ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#c9a227]/40 bg-[#fffdf5] p-3.5">
                      <div className="flex items-center gap-2 text-xs font-black text-[#0f2b46]">
                        <Award className="h-5 w-5 text-[#c9a227]" />
                        شهادة الشكر والتقدير الرسمية للتحكيم جاهزة للتحميل
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <a href={`/api/research-review/${encodeURIComponent(token)}?download=appreciation&inline=1`} target="_blank" rel="noopener noreferrer">
                          <Button size="sm" variant="outline" className="h-8 gap-1 text-xs font-black">
                            <ExternalLink className="h-3.5 w-3.5" /> معاينة الشهادة
                          </Button>
                        </a>
                        <a href={`/api/research-review/${encodeURIComponent(token)}?download=appreciation`} download>
                          <Button size="sm" className="h-8 gap-1 bg-[#0f2b46] text-xs font-black">
                            <Download className="h-3.5 w-3.5" /> تحميل شهادة الشكر
                          </Button>
                        </a>
                      </div>
                    </div>
                  ) : (
                    <p className="rounded-lg border border-slate-200 bg-white/80 px-3 py-2 text-[11px] font-bold text-slate-600">
                      ستتوفر شهادة الشكر والتقدير الرسمية للتحكيم (بتصميم الأكاديمية المعتمد) عبر هذا الرابط فور رفعها من الإدارة.
                    </p>
                  )}
                </CardContent>
              </Card>
            ) : (
              <Card className="border-[#0f2b46]/15 bg-white">
                <CardContent className="p-6">
                  <form onSubmit={handleSubmit} className="space-y-5">
                    <h3 className="text-base font-black text-[#0f2b46]">تسجيل توصية التحكيم العلمي</h3>
                    {error && <p className="rounded-lg bg-red-50 p-3 text-xs font-bold text-red-700">{error}</p>}

                    {/* 5-Criteria Structured Academic Rubric */}
                    <div className="space-y-3 rounded-xl border border-[#0f2b46]/15 bg-slate-50/70 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-black text-[#0f2b46]">بطاقة التحكيم العلمي المعيارية (5 معايير × 10 درجات) *</p>
                          <p className="text-[11px] font-bold text-slate-500">اختر درجة من 1 إلى 10 لكل معيار بشكل صريح (المكتمل: {completedCriteriaCount} من 5). عتبة القبول المضبوطة من الإدارة: {data.reviewAcceptanceThreshold ?? 30}/50، والتوصية يجب أن تتطابق مع مجموع درجاتك.</p>
                        </div>
                        <Badge className={allCriteriaSelected ? 'bg-[#0f2b46] text-xs font-black text-white' : 'bg-amber-100 text-xs font-black text-amber-900'}>
                          {allCriteriaSelected ? `المجموع: ${currentRubricTotal} / 50` : `بانتظار استكمال ${5 - completedCriteriaCount} معايير`}
                        </Badge>
                      </div>
                      <div className="space-y-2.5">
                        {RUBRIC_CRITERIA.map((c) => {
                          const val = rubricScores[c.key]
                          return (
                            <div key={c.key} className="flex flex-col gap-2 rounded-lg border bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
                              <Label className="text-xs font-black text-[#0f2b46]">{c.labelAr}</Label>
                              <div className="flex flex-wrap items-center gap-1">
                                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((scoreOpt) => (
                                  <button
                                    key={scoreOpt}
                                    type="button"
                                    onClick={() => setRubricScores((prev) => ({ ...prev, [c.key]: scoreOpt }))}
                                    className={`h-7 w-7 rounded-md border font-mono text-xs font-black transition ${
                                      val === scoreOpt
                                        ? 'border-[#0f2b46] bg-[#0f2b46] text-white'
                                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-[#0f2b46]/40 hover:bg-slate-100'
                                    }`}
                                    aria-label={`${c.labelAr}: ${scoreOpt} من 10`}
                                  >
                                    {scoreOpt}
                                  </button>
                                ))}
                                <span className="mr-1 min-w-[3.2rem] rounded-md bg-slate-100 py-1 text-center font-mono text-xs font-black text-[#0f2b46]">
                                  {val !== null ? `${val}/10` : '—/10'}
                                </span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-xs font-black text-[#0f2b46]">التوصية العلمية النهائية * {!verdict && <span className="font-bold text-amber-700">(اختر توصية واحدة)</span>}</Label>
                      <div className="grid gap-2 sm:grid-cols-3">
                        {([
                          { value: 'APPROVED', label: 'قبول البحث للنشر', cls: 'border-emerald-500 bg-emerald-50 text-emerald-900' },
                          { value: 'REVISIONS_REQUIRED', label: 'قبول مشروط بتعديلات', cls: 'border-amber-500 bg-amber-50 text-amber-900' },
                          { value: 'REJECTED', label: 'عدم صلاحية للنشر (رفض)', cls: 'border-red-500 bg-red-50 text-red-900' },
                        ] as const).map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setVerdict(opt.value)}
                            className={`rounded-xl border-2 p-3 text-xs font-black transition ${verdict === opt.value ? opt.cls : 'border-slate-200 hover:bg-slate-50'}`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs font-black">تقرير وملاحظات المحكّم العلمية *</Label>
                      <Textarea
                        rows={5}
                        required
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="اكتب تقييمك العلمي لأصالة البحث، المنهجية، النتائج، وأي تعديلات مطلوبة..."
                        className="text-xs"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs font-black">إرفاق تقرير تحكيم مفصّل (اختياري — PDF / Word)</Label>
                      <Input type="file" accept=".pdf,.doc,.docx,.rtf,.odt,.zip" onChange={(e) => setReportFile(e.target.files?.[0] || null)} className="text-xs" />
                    </div>
                    <Button type="submit" disabled={submitting} className="bg-[#0f2b46] font-black">
                      {submitting ? <Loader2 className="ml-1.5 h-4 w-4 animate-spin" /> : <Send className="ml-1.5 h-4 w-4" />}
                      اعتماد وإرسال نتيجة التحكيم للإدارة
                    </Button>
                  </form>
                </CardContent>
              </Card>
            )}
          </>
        )}
      </main>
    </div>
  )
}
