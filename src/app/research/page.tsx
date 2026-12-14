'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  ArrowRight, Award, BookOpenCheck, Download, ExternalLink, FileText, Loader2, Search, UserCheck, Users,
} from 'lucide-react'

interface PublicResearchResponse {
  submissions: Array<{
    id: string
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
    researcher: {
      slug: string
      fullName: string
      titleAr?: string | null
      specialization?: string | null
      country?: string | null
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
    effectiveStatus: string
    publishedCount: number
  }>
}

export default function AcademicResearchPublicPage() {
  const [data, setData] = useState<PublicResearchResponse>({ submissions: [], researchers: [] })
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState('papers')

  const load = useCallback(async (q = '') => {
    setLoading(true)
    try {
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''
      const res = await fetch(`/api/public/academic-research${qs}`, { cache: 'no-store' })
      if (res.ok) {
        const json = await res.json()
        setData({ submissions: json.submissions || [], researchers: json.researchers || [] })
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load('') }, 0)
    return () => window.clearTimeout(timer)
  }, [load])

  const onSearch = (e: React.FormEvent) => {
    e.preventDefault()
    void load(query)
  }

  return (
    <div dir="rtl" className="min-h-screen bg-[#f5f7fa] text-[#0f2b46]">
      {/* Top Bar */}
      <header className="border-b border-[#0f2b46]/10 bg-[#0f2b46] text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <div className="flex items-center gap-3">
            <BookOpenCheck className="h-7 w-7 text-[#e0b83a]" />
            <div>
              <h1 className="text-lg font-black">قسم البحوث الأكاديمية المحكّمة</h1>
              <p className="text-xs text-slate-300">الأكاديمية الأمريكية للاستشارات والتدريب — AACT</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/apply">
              <Button size="sm" className="bg-[#c9a227] font-black text-[#0f2b46] hover:bg-[#d8b136]">
                تقديم طلب باحث أكاديمي
              </Button>
            </Link>
            <Link href="/">
              <Button size="sm" variant="outline" className="border-white/30 bg-white/10 font-bold text-white hover:bg-white/20">
                <ArrowRight className="ml-1 h-4 w-4" /> الرئيسية
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8">
        {/* Search Hero */}
        <Card className="border-[#0f2b46]/10 bg-white shadow-sm">
          <CardContent className="space-y-4 p-5 sm:p-6">
            <div className="space-y-1">
              <h2 className="text-xl font-black text-[#0f2b46]">استكشف البحوث العلمية المنشورة وزوايا الباحثين المعتمدين</h2>
              <p className="text-xs font-bold leading-6 text-slate-600">
                جميع البحوث المنشورة هنا خضعت للتحكيم العلمي أو مراجعة الإدارة الأكاديمية. يمكنك الدخول إلى زاوية كل باحث والاطلاع على بحوثه وتحميلها بمختلف الصيغ.
              </p>
            </div>
            <form onSubmit={onSearch} className="flex flex-wrap gap-2">
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="ابحث بعنوان البحث، الكلمات المفتاحية، التخصص، أو اسم الباحث..."
                className="min-w-[220px] flex-1 bg-slate-50 text-sm"
              />
              <Button type="submit" className="bg-[#0f2b46] font-black">
                <Search className="ml-1.5 h-4 w-4" /> بحث
              </Button>
            </form>
          </CardContent>
        </Card>

        <Tabs value={tab} onValueChange={setTab} dir="rtl">
          <TabsList className="bg-white p-1 shadow-xs">
            <TabsTrigger value="papers" className="gap-1.5 text-xs font-black">
              <FileText className="h-4 w-4" /> البحوث المنشورة ({data.submissions.length})
            </TabsTrigger>
            <TabsTrigger value="researchers" className="gap-1.5 text-xs font-black">
              <Users className="h-4 w-4" /> زوايا الباحثين الأكاديميين ({data.researchers.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="papers" className="mt-4 space-y-3">
            {loading ? (
              <div className="flex h-40 items-center justify-center gap-2 text-sm font-bold text-slate-500">
                <Loader2 className="h-5 w-5 animate-spin text-[#c9a227]" /> جاري تحميل البحوث...
              </div>
            ) : data.submissions.length === 0 ? (
              <Card><CardContent className="p-8 text-center text-sm font-bold text-slate-500">لا توجد بحوث منشورة مطابقة حالياً.</CardContent></Card>
            ) : data.submissions.map((sub) => (
              <Card key={sub.id} className="border-[#0f2b46]/10 bg-white transition hover:border-[#c9a227]/60">
                <CardContent className="space-y-3 p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-black text-[#0f2b46]">{sub.title}</h3>
                        <Badge className="bg-emerald-50 text-emerald-800">
                          {sub.track === 'PEER_REVIEW' ? 'محكّم عبر الأكاديمية ✓' : 'بحث محكّم منشور ✓'}
                        </Badge>
                        {sub.specialization && <Badge variant="secondary">{sub.specialization}</Badge>}
                      </div>
                      {sub.titleEn && <p dir="ltr" className="text-right text-xs font-semibold text-slate-500">{sub.titleEn}</p>}
                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs font-bold text-slate-600">
                        <Link href={`/researchers/${encodeURIComponent(sub.researcher.slug)}`} className="inline-flex items-center gap-1 text-[#0f2b46] underline decoration-[#c9a227] underline-offset-4 hover:text-[#1d4ed8]">
                          <UserCheck className="h-3.5 w-3.5 text-[#c9a227]" />
                          {sub.researcher.titleAr ? `${sub.researcher.titleAr} ` : ''}{sub.researcher.fullName}
                        </Link>
                        {sub.publishedAt && <span>· نُشر بتاريخ {new Date(sub.publishedAt).toLocaleDateString('ar-EG')}</span>}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {sub.mimeType === 'application/pdf' && (
                        <a href={`/api/public/academic-research?downloadSubmissionId=${encodeURIComponent(sub.id)}&inline=1`} target="_blank" rel="noopener noreferrer">
                          <Button size="sm" variant="outline" className="gap-1 text-xs font-black">
                            <ExternalLink className="h-3.5 w-3.5" /> قراءة PDF
                          </Button>
                        </a>
                      )}
                      <a href={`/api/public/academic-research?downloadSubmissionId=${encodeURIComponent(sub.id)}`} download>
                        <Button size="sm" className="gap-1 bg-[#0f2b46] text-xs font-black">
                          <Download className="h-3.5 w-3.5" /> تحميل البحث
                        </Button>
                      </a>
                    </div>
                  </div>
                  <p className="text-xs leading-6 text-slate-600">{sub.abstract}</p>
                  {sub.keywords && <p className="text-[11px] font-bold text-slate-400">الكلمات المفتاحية: {sub.keywords}</p>}
                </CardContent>
              </Card>
            ))}
          </TabsContent>

          <TabsContent value="researchers" className="mt-4">
            {loading ? (
              <div className="flex h-40 items-center justify-center gap-2 text-sm font-bold text-slate-500">
                <Loader2 className="h-5 w-5 animate-spin text-[#c9a227]" /> جاري تحميل الباحثين...
              </div>
            ) : data.researchers.length === 0 ? (
              <Card><CardContent className="p-8 text-center text-sm font-bold text-slate-500">لا يوجد باحثون معتمدون معروضون حالياً.</CardContent></Card>
            ) : (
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
            )}
          </TabsContent>
        </Tabs>
      </main>
    </div>
  )
}
