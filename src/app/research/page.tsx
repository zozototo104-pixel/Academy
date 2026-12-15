'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ResearchCitationBox, type AcademicCitations } from '@/components/aact/ResearchCitationBox'
import {
  ArrowRight, Award, BookMarked, BookOpenCheck, Download, ExternalLink, Eye, FileText, Globe, Loader2, Quote, Search, UserCheck, Users,
} from 'lucide-react'

interface PublicResearchResponse {
  intakeOpen?: boolean
  pagination?: {
    page: number
    pageSize: number
    submissionsTotal: number
    researchersTotal: number
    issuesTotal: number
    hasMoreSubmissions: boolean
    hasMoreResearchers: boolean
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
    publishedAt?: string | null
    viewsCount: number
    downloadsCount: number
    journalIssue?: { id: string; volumeNumber: number; issueNumber: number; year: number; titleAr: string } | null
    citations?: AcademicCitations
    researcher: {
      slug: string
      fullName: string
      titleAr?: string | null
      specialization?: string | null
      country?: string | null
      orcidId?: string | null
      googleScholarUrl?: string | null
      effectiveStatus: string
    }
  }>
  researchers: Array<{
    id: string
    slug: string
    fullName: string
    titleAr?: string | null
    specialization?: string | null
    institution?: string | null
    country?: string | null
    orcidId?: string | null
    googleScholarUrl?: string | null
    effectiveStatus: string
    publishedCount: number
  }>
  journalIssues: Array<{
    id: string
    volumeNumber: number
    issueNumber: number
    year: number
    titleAr: string
    titleEn?: string | null
    description?: string | null
    publishedAt?: string | null
    papersCount: number
  }>
}

export default function AcademicResearchPublicPage() {
  const [data, setData] = useState<PublicResearchResponse>({ submissions: [], researchers: [], journalIssues: [] })
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [selectedIssueId, setSelectedIssueId] = useState('')
  const [selectedYear, setSelectedYear] = useState('')
  const [tab, setTab] = useState('papers')
  const [openCiteId, setOpenCiteId] = useState<string | null>(null)

  const load = useCallback(async (opts?: { q?: string; issueId?: string; year?: string; page?: number; append?: boolean }) => {
    const nextPage = opts?.page ?? 1
    if (opts?.append) setLoadingMore(true)
    else setLoading(true)
    setLoadError(null)
    try {
      const params = new URLSearchParams()
      if (opts?.q?.trim()) params.set('q', opts.q.trim())
      if (opts?.issueId) params.set('journalIssueId', opts.issueId)
      if (opts?.year) params.set('year', opts.year)
      params.set('page', String(nextPage))
      params.set('pageSize', '24')
      const res = await fetch(`/api/public/academic-research?${params.toString()}`, { cache: 'no-store' })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json) {
        throw new Error(json?.error || 'تعذر تحميل بيانات البحوث الأكاديمية حالياً')
      }
      setPage(nextPage)
      setData((prev) => opts?.append ? {
        pagination: json.pagination,
        submissions: [
          ...prev.submissions,
          ...(json.submissions || []).filter((s: any) => !prev.submissions.some((x) => x.id === s.id)),
        ],
        researchers: [
          ...prev.researchers,
          ...(json.researchers || []).filter((r: any) => !prev.researchers.some((x) => x.id === r.id)),
        ],
        journalIssues: prev.journalIssues.length > (json.journalIssues?.length ?? 0) ? prev.journalIssues : (json.journalIssues || prev.journalIssues),
      } : {
        pagination: json.pagination,
        submissions: json.submissions || [],
        researchers: json.researchers || [],
        journalIssues: json.journalIssues || [],
      })
    } catch (err: any) {
      setLoadError(err?.message || 'تعذر الاتصال بالخادم لتحميل البحوث الأكاديمية')
    } finally {
      setLoading(false)
      setLoadingMore(false)
    }
  }, [])

  const loadMoreIssues = useCallback(async () => {
    setLoadingMore(true)
    setLoadError(null)
    try {
      const nextIssuesPage = Math.floor(data.journalIssues.length / 100) + 1
      const res = await fetch(`/api/public/academic-research?issuesOnly=1&page=${nextIssuesPage}&pageSize=100`, { cache: 'no-store' })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json) throw new Error(json?.error || 'تعذر تحميل المزيد من أعداد المجلة')
      setData((prev) => ({
        ...prev,
        journalIssues: [
          ...prev.journalIssues,
          ...(json.journalIssues || []).filter((j: any) => !prev.journalIssues.some((x) => x.id === j.id)),
        ],
      }))
    } catch (err: any) {
      setLoadError(err?.message || 'تعذر الاتصال بالخادم لتحميل أعداد المجلة')
    } finally {
      setLoadingMore(false)
    }
  }, [data.journalIssues.length])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load({ page: 1 }) }, 0)
    return () => window.clearTimeout(timer)
  }, [load])

  const onSearch = (e: React.FormEvent) => {
    e.preventDefault()
    void load({ q: query, issueId: selectedIssueId, year: selectedYear, page: 1 })
  }

  const applyIssueFilter = (issueId: string) => {
    setSelectedIssueId(issueId)
    setTab('papers')
    void load({ q: query, issueId, year: selectedYear, page: 1 })
  }

  const applyYearFilter = (year: string) => {
    setSelectedYear(year)
    void load({ q: query, issueId: selectedIssueId, year, page: 1 })
  }

  const currentYear = new Date().getUTCFullYear()
  const yearOptions = [currentYear, currentYear - 1, currentYear - 2, currentYear - 3]

  return (
    <div dir="rtl" className="min-h-screen bg-[#f5f7fa] text-[#0f2b46]">
      {/* Top Bar */}
      <header className="border-b border-[#0f2b46]/10 bg-[#0f2b46] text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <div className="flex items-center gap-3">
            <BookOpenCheck className="h-7 w-7 text-[#e0b83a]" />
            <div>
              <h1 className="text-lg font-black">قسم البحوث الأكاديمية والمجلة المحكّمة</h1>
              <p className="text-xs text-slate-300">الأكاديمية الأمريكية للاستشارات والتدريب — AACT</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {data.intakeOpen === true ? (
              <Link href="/apply?program=academic-researcher-accreditation">
                <Button size="sm" className="bg-[#c9a227] font-black text-[#0f2b46] hover:bg-[#d8b136]">
                  تقديم طلب باحث أكاديمي
                </Button>
              </Link>
            ) : (
              <Button size="sm" disabled className="bg-slate-300 font-black text-slate-700">
                التقديم مغلق حتى اعتماد الإدارة
              </Button>
            )}
            <Link href="/">
              <Button size="sm" variant="outline" className="border-white/30 bg-white/10 font-bold text-white hover:bg-white/20">
                <ArrowRight className="ml-1 h-4 w-4" /> الرئيسية
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8">
        {/* Search & Filters Hero */}
        <Card className="border-[#0f2b46]/10 bg-white shadow-sm">
          <CardContent className="space-y-4 p-5 sm:p-6">
            <div className="space-y-1">
              <h2 className="text-xl font-black text-[#0f2b46]">استكشف البحوث العلمية المنشورة، أعداد المجلة، وزوايا الباحثين المعتمدين</h2>
              <p className="text-xs font-bold leading-6 text-slate-600">
                جميع البحوث المنشورة هنا خضعت للتحكيم العلمي أو مراجعة الإدارة الأكاديمية، ومفهرسة برقم بحثي موثّق وتوثيق علمي جاهز (APA / MLA / Chicago).
              </p>
            </div>
            <form onSubmit={onSearch} className="grid gap-2 sm:grid-cols-[1fr_auto_auto_auto]">
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="ابحث بعنوان البحث، الرقم البحثي (AACT-RES...)، الكلمات المفتاحية، التخصص، أو اسم الباحث..."
                className="bg-slate-50 text-sm"
              />
              <select
                value={selectedIssueId}
                onChange={(e) => applyIssueFilter(e.target.value)}
                className="h-9 rounded-md border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-[#0f2b46]"
              >
                <option value="">كل الأعداد والمجلدات</option>
                {data.journalIssues.map((j) => (
                  <option key={j.id} value={j.id}>
                    المجلد {j.volumeNumber} — العدد {j.issueNumber} ({j.year})
                  </option>
                ))}
              </select>
              <select
                value={selectedYear}
                onChange={(e) => applyYearFilter(e.target.value)}
                className="h-9 rounded-md border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-[#0f2b46]"
              >
                <option value="">كل السنوات</option>
                {yearOptions.map((y) => (
                  <option key={y} value={String(y)}>{y}</option>
                ))}
              </select>
              <Button type="submit" className="bg-[#0f2b46] font-black">
                <Search className="ml-1.5 h-4 w-4" /> بحث
              </Button>
            </form>
          </CardContent>
        </Card>

        {loadError && (
          <Card className="border-red-200 bg-red-50">
            <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs font-bold text-red-800">
              <span>{loadError}</span>
              <Button size="sm" variant="outline" className="border-red-300 bg-white font-black text-red-700" onClick={() => void load({ q: query, issueId: selectedIssueId, year: selectedYear, page: 1 })}>
                إعادة المحاولة
              </Button>
            </CardContent>
          </Card>
        )}

        <Tabs value={tab} onValueChange={setTab} dir="rtl">
          <TabsList className="flex h-auto flex-wrap bg-white p-1 shadow-xs">
            <TabsTrigger value="papers" className="gap-1.5 text-xs font-black">
              <FileText className="h-4 w-4" /> البحوث المنشورة ({data.pagination?.submissionsTotal ?? data.submissions.length})
            </TabsTrigger>
            <TabsTrigger value="issues" className="gap-1.5 text-xs font-black">
              <BookMarked className="h-4 w-4" /> أعداد المجلة العلمية ({data.pagination?.issuesTotal ?? data.journalIssues.length})
            </TabsTrigger>
            <TabsTrigger value="researchers" className="gap-1.5 text-xs font-black">
              <Users className="h-4 w-4" /> زوايا الباحثين الأكاديميين ({data.pagination?.researchersTotal ?? data.researchers.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="papers" className="mt-4 space-y-3">
            {loading ? (
              <div className="flex h-40 items-center justify-center gap-2 text-sm font-bold text-slate-500">
                <Loader2 className="h-5 w-5 animate-spin text-[#c9a227]" /> جاري تحميل البحوث...
              </div>
            ) : loadError && data.submissions.length === 0 ? null
            : data.submissions.length === 0 ? (
              <Card><CardContent className="p-8 text-center text-sm font-bold text-slate-500">لا توجد بحوث منشورة مطابقة حالياً.</CardContent></Card>
            ) : data.submissions.map((sub) => {
              const paperSlug = sub.paperSerial || sub.id
              return (
                <Card key={sub.id} className="border-[#0f2b46]/10 bg-white transition hover:border-[#c9a227]/60">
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
                        <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs font-bold text-slate-600">
                          <Link href={`/researchers/${encodeURIComponent(sub.researcher.slug)}`} className="inline-flex items-center gap-1 text-[#0f2b46] underline decoration-[#c9a227] underline-offset-4 hover:text-[#1d4ed8]">
                            <UserCheck className="h-3.5 w-3.5 text-[#c9a227]" />
                            {sub.researcher.titleAr ? `${sub.researcher.titleAr} ` : ''}{sub.researcher.fullName}
                          </Link>
                          {sub.publishedAt && <span>· {new Date(sub.publishedAt).toLocaleDateString('ar-EG')}</span>}
                          <span className="inline-flex items-center gap-1 text-slate-500"><Eye className="h-3.5 w-3.5" /> {sub.viewsCount}</span>
                          <span className="inline-flex items-center gap-1 text-slate-500"><Download className="h-3.5 w-3.5" /> {sub.downloadsCount}</span>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <Link href={`/research/${encodeURIComponent(paperSlug)}`}>
                          <Button size="sm" variant="outline" className="gap-1 text-xs font-black">
                            صفحة البحث
                          </Button>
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
                    {sub.keywords && <p className="text-[11px] font-bold text-slate-400">الكلمات المفتاحية: {sub.keywords}</p>}
                    {openCiteId === sub.id && sub.citations && <ResearchCitationBox citations={sub.citations} compact />}
                  </CardContent>
                </Card>
              )
            })}
            {data.pagination?.hasMoreSubmissions && (
              <div className="flex justify-center pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={loadingMore}
                  onClick={() => void load({ q: query, issueId: selectedIssueId, year: selectedYear, page: page + 1, append: true })}
                  className="border-[#0f2b46]/25 font-black text-[#0f2b46]"
                >
                  {loadingMore ? <Loader2 className="ml-1.5 h-4 w-4 animate-spin" /> : null}
                  عرض المزيد من البحوث ({data.submissions.length} من {data.pagination.submissionsTotal})
                </Button>
              </div>
            )}
          </TabsContent>

          <TabsContent value="issues" className="mt-4">
            {data.journalIssues.length === 0 ? (
              <Card><CardContent className="p-8 text-center text-sm font-bold text-slate-500">لم تُصدر أعداد مجلة علمية بعد.</CardContent></Card>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {data.journalIssues.map((issue) => (
                  <Card key={issue.id} className="border-[#0f2b46]/15 bg-white transition hover:border-[#c9a227]">
                    <CardContent className="flex h-full flex-col justify-between space-y-3 p-5">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <Badge className="bg-[#0f2b46] text-white">المجلد {issue.volumeNumber} · العدد {issue.issueNumber}</Badge>
                          <span className="text-xs font-black text-slate-500">{issue.year}</span>
                        </div>
                        <h3 className="text-base font-black text-[#0f2b46]">{issue.titleAr}</h3>
                        {issue.titleEn && <p dir="ltr" className="text-right text-xs font-semibold text-slate-500">{issue.titleEn}</p>}
                        {issue.description && <p className="text-xs leading-6 text-slate-600">{issue.description}</p>}
                      </div>
                      <div className="flex items-center justify-between border-t pt-3">
                        <span className="text-xs font-black text-emerald-700">{issue.papersCount} بحث منشور</span>
                        <Button size="sm" variant="outline" onClick={() => applyIssueFilter(issue.id)} className="text-xs font-black">
                          تصفح بحوث العدد
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
            {(data.pagination?.issuesTotal ?? 0) > data.journalIssues.length && (
              <div className="flex justify-center pt-4">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={loadingMore}
                  onClick={() => void loadMoreIssues()}
                  className="border-[#0f2b46]/25 font-black text-[#0f2b46]"
                >
                  {loadingMore ? <Loader2 className="ml-1.5 h-4 w-4 animate-spin" /> : null}
                  عرض المزيد من أعداد المجلة ({data.journalIssues.length} من {data.pagination?.issuesTotal})
                </Button>
              </div>
            )}
          </TabsContent>

          <TabsContent value="researchers" className="mt-4 space-y-4">
            {loading ? (
              <div className="flex h-40 items-center justify-center gap-2 text-sm font-bold text-slate-500">
                <Loader2 className="h-5 w-5 animate-spin text-[#c9a227]" /> جاري تحميل الباحثين...
              </div>
            ) : loadError && data.researchers.length === 0 ? null
            : data.researchers.length === 0 ? (
              <Card><CardContent className="p-8 text-center text-sm font-bold text-slate-500">لا يوجد باحثون معتمدون معروضون حالياً.</CardContent></Card>
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {data.researchers.map((r) => (
                    <Card key={r.id} className="border-[#0f2b46]/10 bg-white transition hover:border-[#c9a227]">
                      <CardContent className="flex h-full flex-col justify-between space-y-4 p-5">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <Badge className={r.effectiveStatus === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}>
                              <Award className="ml-1 h-3 w-3" />
                              {r.effectiveStatus === 'ACTIVE' ? 'باحث أكاديمي معتمد' : 'عضو باحث'}
                            </Badge>
                            <span className="text-xs font-black text-slate-500">{r.publishedCount} بحث منشور</span>
                          </div>
                          <h3 className="text-base font-black text-[#0f2b46]">{r.titleAr ? `${r.titleAr} ` : ''}{r.fullName}</h3>
                          <p className="text-xs font-bold text-slate-600">{[r.specialization, r.institution, r.country].filter(Boolean).join(' · ') || 'الأكاديمية الأمريكية'}</p>
                          {(r.orcidId || r.googleScholarUrl) && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {r.orcidId && (
                                <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
                                  <Globe className="h-3 w-3" /> ORCID
                                </span>
                              )}
                              {r.googleScholarUrl && (
                                <span className="inline-flex items-center gap-1 rounded bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-800">
                                  Google Scholar
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <Link href={`/researchers/${encodeURIComponent(r.slug)}`}>
                          <Button size="sm" variant="outline" className="w-full border-[#0f2b46]/20 text-xs font-black text-[#0f2b46]">
                            دخول زاوية الباحث وبحوثه
                          </Button>
                        </Link>
                      </CardContent>
                    </Card>
                  ))}
                </div>
                {data.pagination?.hasMoreResearchers && (
                  <div className="flex justify-center pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={loadingMore}
                      onClick={() => void load({ q: query, issueId: selectedIssueId, year: selectedYear, page: page + 1, append: true })}
                      className="border-[#0f2b46]/25 font-black text-[#0f2b46]"
                    >
                      {loadingMore ? <Loader2 className="ml-1.5 h-4 w-4 animate-spin" /> : null}
                      عرض المزيد من الباحثين ({data.researchers.length} من {data.pagination.researchersTotal})
                    </Button>
                  </div>
                )}
              </>
            )}
          </TabsContent>
        </Tabs>
      </main>
    </div>
  )
}
