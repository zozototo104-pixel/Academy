'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { ResearchCitationBox, type AcademicCitations } from '@/components/aact/ResearchCitationBox'
import {
  ArrowRight, Award, BookOpenCheck, Download, ExternalLink, Eye, FileText, Globe, Loader2, Quote, ShieldCheck,
} from 'lucide-react'

interface ResearcherCornerResponse {
  researcher: {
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
    effectiveStatus: string
    accreditedAt: string
    expiresAt: string
    certificateSerial?: string | null
  }
  submissions: Array<{
    id: string
    paperSerial?: string | null
    track: string
    title: string
    titleEn?: string | null
    abstract: string
    keywords?: string | null
    specialization?: string | null
    fileName: string
    mimeType: string
    size: number
    committeeNames?: string | null
    publishedAt?: string | null
    viewsCount: number
    downloadsCount: number
    journalIssue?: { id: string; volumeNumber: number; issueNumber: number; year: number; titleAr: string } | null
    citations?: AcademicCitations
  }>
}

export default function ResearcherPublicCornerPage() {
  const params = useParams<{ slug: string }>()
  const slug = String(params?.slug || '')
  const [data, setData] = useState<ResearcherCornerResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [openCiteId, setOpenCiteId] = useState<string | null>(null)

  useEffect(() => {
    if (!slug) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/public/academic-research?slug=${encodeURIComponent(slug)}`, { cache: 'no-store' })
        const json = await res.json().catch(() => ({}))
        if (!cancelled) {
          if (!res.ok) setError(json?.error || 'صفحة الباحث غير متاحة')
          else setData(json)
        }
      } catch {
        if (!cancelled) setError('تعذر تحميل زاوية الباحث')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 0)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [slug])

  return (
    <div dir="rtl" className="min-h-screen bg-[#f5f7fa] text-[#0f2b46]">
      <header className="border-b border-[#0f2b46]/10 bg-[#0f2b46] text-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <div className="flex items-center gap-2.5">
            <BookOpenCheck className="h-6 w-6 text-[#e0b83a]" />
            <span className="text-base font-black">زاوية الباحث الأكاديمي — AACT</span>
          </div>
          <Link href="/research">
            <Button size="sm" variant="outline" className="border-white/30 bg-white/10 font-bold text-white hover:bg-white/20">
              <ArrowRight className="ml-1 h-4 w-4" /> كل البحوث الأكاديمية
            </Button>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-8">
        {loading ? (
          <div className="flex h-48 items-center justify-center gap-2 text-sm font-bold text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin text-[#c9a227]" /> جاري تحميل ملف الباحث...
          </div>
        ) : error || !data ? (
          <Card>
            <CardContent className="space-y-3 p-8 text-center">
              <p className="text-base font-black text-red-700">{error || 'صفحة الباحث غير متاحة'}</p>
              <Link href="/research">
                <Button size="sm" className="bg-[#0f2b46] font-black">العودة إلى قسم البحوث الأكاديمية</Button>
              </Link>
            </CardContent>
          </Card>
        ) : (
          <>
            {/* Researcher Profile Hero */}
            <Card className="overflow-hidden border-[#0f2b46]/15 bg-gradient-to-l from-[#0f2b46] to-[#1a4369] text-white">
              <CardContent className="space-y-3 p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge className={data.researcher.effectiveStatus === 'ACTIVE' ? 'border border-emerald-300/40 bg-emerald-400/20 text-emerald-200' : 'bg-amber-400/20 text-amber-100'}>
                    <Award className="ml-1 h-3.5 w-3.5" />
                    {data.researcher.effectiveStatus === 'ACTIVE' ? 'باحث أكاديمي معتمد لدى الأكاديمية الأمريكية' : 'عضو باحث في الأكاديمية الأمريكية'}
                  </Badge>
                  {data.researcher.certificateSerial && (
                    <Link href={`/verify?serial=${encodeURIComponent(data.researcher.certificateSerial)}`} className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 text-xs font-bold text-[#e0b83a] hover:bg-white/20">
                      <ShieldCheck className="h-3.5 w-3.5" /> رقم الاعتماد: {data.researcher.certificateSerial}
                    </Link>
                  )}
                </div>
                <h1 className="text-2xl font-black">
                  {data.researcher.titleAr ? `${data.researcher.titleAr} ` : ''}{data.researcher.fullName}
                </h1>
                {data.researcher.fullNameEn && <p dir="ltr" className="text-right text-sm font-semibold text-slate-300">{data.researcher.fullNameEn}</p>}
                <p className="text-xs font-bold text-slate-200">
                  {[data.researcher.specialization, data.researcher.institution, data.researcher.country].filter(Boolean).join(' · ')}
                </p>
                {(data.researcher.orcidId || data.researcher.googleScholarUrl) && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {data.researcher.orcidId && (
                      <a
                        href={`https://orcid.org/${encodeURIComponent(data.researcher.orcidId)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-1 font-mono text-xs font-bold text-emerald-200 hover:bg-white/25"
                      >
                        <Globe className="h-3.5 w-3.5" /> ORCID: {data.researcher.orcidId}
                      </a>
                    )}
                    {data.researcher.googleScholarUrl && (
                      <a
                        href={data.researcher.googleScholarUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-1 text-xs font-bold text-sky-200 hover:bg-white/25"
                      >
                        <ExternalLink className="h-3.5 w-3.5" /> Google Scholar
                      </a>
                    )}
                  </div>
                )}
                {data.researcher.bio && (
                  <p className="max-w-3xl whitespace-pre-wrap rounded-xl bg-white/10 p-3.5 text-xs leading-6 text-slate-100">
                    {data.researcher.bio}
                  </p>
                )}
              </CardContent>
            </Card>

            {/* Published Research List */}
            <div className="space-y-3">
              <h2 className="flex items-center gap-2 text-lg font-black text-[#0f2b46]">
                <FileText className="h-5 w-5 text-[#c9a227]" /> البحوث العلمية المنشورة ({data.submissions.length})
              </h2>
              {data.submissions.length === 0 ? (
                <Card><CardContent className="p-8 text-center text-sm font-bold text-slate-500">لا توجد بحوث منشورة في زاوية هذا الباحث بعد.</CardContent></Card>
              ) : data.submissions.map((sub) => {
                const paperSlug = sub.paperSerial || sub.id
                return (
                  <Card key={sub.id} className="border-[#0f2b46]/10 bg-white">
                    <CardContent className="space-y-3 p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link href={`/research/${encodeURIComponent(paperSlug)}`} className="text-base font-black text-[#0f2b46] hover:text-[#1d4ed8] hover:underline">
                              {sub.title}
                            </Link>
                            <Badge className="bg-emerald-50 text-emerald-800">
                              {sub.track === 'PEER_REVIEW' ? 'محكّم عبر الأكاديمية ✓' : 'بحث محكّم منشور ✓'}
                            </Badge>
                            {sub.paperSerial && (
                              <Badge variant="outline" className="border-[#c9a227]/60 bg-amber-50 font-mono text-[10px] font-black text-[#0f2b46]">
                                {sub.paperSerial}
                              </Badge>
                            )}
                            {sub.journalIssue && (
                              <Badge className="bg-[#0f2b46] text-[10px] text-white">
                                م{sub.journalIssue.volumeNumber} · ع{sub.journalIssue.issueNumber} ({sub.journalIssue.year})
                              </Badge>
                            )}
                            {sub.specialization && <Badge variant="secondary">{sub.specialization}</Badge>}
                          </div>
                          {sub.titleEn && <p dir="ltr" className="text-right text-xs font-semibold text-slate-500">{sub.titleEn}</p>}
                          <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold text-slate-500">
                            {sub.publishedAt && <span>تاريخ النشر: {new Date(sub.publishedAt).toLocaleDateString('ar-EG')} · {sub.fileName}</span>}
                            <span className="inline-flex items-center gap-1"><Eye className="h-3.5 w-3.5" /> {sub.viewsCount}</span>
                            <span className="inline-flex items-center gap-1"><Download className="h-3.5 w-3.5" /> {sub.downloadsCount}</span>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <Link href={`/research/${encodeURIComponent(paperSlug)}`}>
                            <Button size="sm" variant="outline" className="text-xs font-black">صفحة البحث</Button>
                          </Link>
                          {sub.citations && (
                            <Button size="sm" variant="outline" onClick={() => setOpenCiteId((prev) => prev === sub.id ? null : sub.id)} className="gap-1 border-[#c9a227]/50 text-xs font-black text-[#0f2b46]">
                              <Quote className="h-3.5 w-3.5 text-[#c9a227]" /> توثيق
                            </Button>
                          )}
                          {sub.mimeType === 'application/pdf' && (
                            <a href={`/api/public/academic-research?downloadSubmissionId=${encodeURIComponent(sub.id)}&inline=1`} target="_blank" rel="noopener noreferrer">
                              <Button size="sm" variant="outline" className="gap-1 text-xs font-black">
                                <ExternalLink className="h-3.5 w-3.5" /> PDF
                              </Button>
                            </a>
                          )}
                          <a href={`/api/public/academic-research?downloadSubmissionId=${encodeURIComponent(sub.id)}`} download>
                            <Button size="sm" className="gap-1 bg-[#0f2b46] text-xs font-black">
                              <Download className="h-3.5 w-3.5" /> تحميل
                            </Button>
                          </a>
                        </div>
                      </div>
                      <p className="text-xs leading-6 text-slate-600">{sub.abstract}</p>
                      {sub.committeeNames && (
                        <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] font-bold text-slate-600">لجنة التحكيم المعلنة: {sub.committeeNames}</p>
                      )}
                      {sub.keywords && <p className="text-[11px] font-bold text-slate-400">الكلمات المفتاحية: {sub.keywords}</p>}
                      {openCiteId === sub.id && sub.citations && <ResearchCitationBox citations={sub.citations} compact />}
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          </>
        )}
      </main>
    </div>
  )
}
