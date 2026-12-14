'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { BookOpenCheck, CheckCircle2, Download, ExternalLink, Loader2, Send } from 'lucide-react'

interface ReviewPayload {
  assignment: {
    id: string
    status: string
    verdict?: string | null
    notes?: string | null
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
    createdAt: string
  }
}

export default function PeerReviewerPortalPage() {
  const params = useParams<{ token: string }>()
  const token = String(params?.token || '')
  const [data, setData] = useState<ReviewPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const [verdict, setVerdict] = useState<'APPROVED' | 'REVISIONS_REQUIRED' | 'REJECTED'>('APPROVED')
  const [notes, setNotes] = useState('')
  const [reportFile, setReportFile] = useState<File | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null)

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
    if (notes.trim().length < 10) {
      setError('يرجى كتابة ملاحظات وتقييم علمي واضح (10 أحرف على الأقل)')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const fd = new FormData()
      fd.append('verdict', verdict)
      fd.append('notes', notes.trim())
      if (reportFile) fd.append('reportFile', reportFile)
      const res = await fetch(`/api/research-review/${encodeURIComponent(token)}`, { method: 'POST', body: fd })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'تعذر إرسال نتيجة التحكيم')
      setSubmittedMessage(`تم استلام توصية التحكيم بنجاح (${json.verdictAr || verdict}). شكراً لتعاونكم العلمي مع الأكاديمية الأمريكية.`)
      setData((prev) => prev ? { ...prev, assignment: { ...prev.assignment, status: 'SUBMITTED', verdict, notes: notes.trim(), submittedAt: new Date().toISOString() } } : prev)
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
                  <Badge className={data.assignment.status === 'SUBMITTED' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}>
                    {data.assignment.status === 'SUBMITTED' ? 'تم تسليم التحكيم ✓' : 'بانتظار قرار التحكيم'}
                  </Badge>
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
                <CardContent className="space-y-2 p-6 text-sm">
                  <div className="flex items-center gap-2 font-black text-emerald-800">
                    <CheckCircle2 className="h-5 w-5" />
                    {submittedMessage || 'تم تسليم قرار التحكيم الخاص بكم لهذا البحث بنجاح.'}
                  </div>
                  {data.assignment.notes && (
                    <p className="whitespace-pre-wrap rounded-lg bg-white p-3 text-xs text-slate-700">{data.assignment.notes}</p>
                  )}
                </CardContent>
              </Card>
            ) : (
              <Card className="border-[#0f2b46]/15 bg-white">
                <CardContent className="p-6">
                  <form onSubmit={handleSubmit} className="space-y-4">
                    <h3 className="text-base font-black text-[#0f2b46]">تسجيل توصية التحكيم العلمي</h3>
                    {error && <p className="rounded-lg bg-red-50 p-3 text-xs font-bold text-red-700">{error}</p>}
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
