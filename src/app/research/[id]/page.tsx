import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { db } from '@/lib/db'
import { buildAcademicCitations, effectiveResearcherStatus } from '@/lib/academic-research'
import { ResearchCitationBox } from '@/components/aact/ResearchCitationBox'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  ArrowRight, Award, BookOpenCheck, Download, ExternalLink, Eye, FileText, Globe, ShieldCheck, UserCheck,
} from 'lucide-react'

export const dynamic = 'force-dynamic'

type PageProps = { params: Promise<{ id: string }> }

function getBaseUrl(): string {
  return String(process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || 'https://aact-edu.com').trim().replace(/\/+$/, '')
}

async function fetchPublishedPaper(idOrSerial: string) {
  const key = decodeURIComponent(String(idOrSerial || '').trim())
  if (!key) return null
  const submission = await db.academicResearchSubmission.findFirst({
    where: {
      status: 'PUBLISHED',
      OR: [{ id: key }, { paperSerial: key }],
      researcher: { status: { notIn: ['REVOKED', 'DELETED'] }, deletedAt: null, revokedAt: null },
    },
    include: {
      researcher: {
        select: {
          id: true, slug: true, fullName: true, fullNameEn: true, titleAr: true,
          specialization: true, institution: true, country: true, orcidId: true, googleScholarUrl: true,
          status: true, expiresAt: true,
          certificate: { select: { serial: true, valid: true } },
        },
      },
      journalIssue: {
        select: { id: true, volumeNumber: true, issueNumber: true, year: true, titleAr: true, titleEn: true, status: true },
      },
    },
  })
  if (submission && submission.journalIssue?.status !== 'PUBLISHED') submission.journalIssue = null
  return submission
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params
  const paper = await fetchPublishedPaper(id)
  if (!paper) {
    return { title: 'بحث علمي غير متاح — الأكاديمية الأمريكية' }
  }
  const baseUrl = getBaseUrl()
  const slug = paper.paperSerial || paper.id
  const canonicalUrl = `${baseUrl}/research/${encodeURIComponent(slug)}`
  const pdfUrl = `${baseUrl}/api/public/academic-research?downloadSubmissionId=${encodeURIComponent(paper.id)}`
  const pubDate = (paper.publishedAt || paper.createdAt).toISOString().slice(0, 10).replace(/-/g, '/')
  const other: Record<string, string> = {
    citation_title: paper.title,
    citation_author: paper.researcher.fullName,
    citation_publication_date: pubDate,
    citation_journal_title: 'مجلة الأكاديمية الأمريكية للبحوث المحكّمة (AACT)',
    citation_publisher: 'American Academy for Consulting & Training (AACT)',
    citation_abstract_html_url: canonicalUrl,
    citation_language: 'ar',
  }
  if (paper.mimeType === 'application/pdf') {
    other.citation_pdf_url = pdfUrl
  }
  if (paper.journalIssue) {
    other.citation_volume = String(paper.journalIssue.volumeNumber)
    other.citation_issue = String(paper.journalIssue.issueNumber)
  }
  if (paper.keywords) {
    other.citation_keywords = paper.keywords
  }
  if (paper.paperSerial) {
    other.citation_id = paper.paperSerial
  }

  return {
    title: `${paper.title} — البحوث الأكاديمية | AACT`,
    description: paper.abstract.slice(0, 160),
    alternates: { canonical: canonicalUrl },
    openGraph: {
      title: paper.title,
      description: paper.abstract.slice(0, 200),
      type: 'article',
      url: canonicalUrl,
    },
    other,
  }
}

export default async function PublishedResearchPaperPage({ params }: PageProps) {
  const { id } = await params
  const paper = await fetchPublishedPaper(id)
  if (!paper) notFound()

  // Increment real views atomically
  const bumped = await db.academicResearchSubmission.update({
    where: { id: paper.id },
    data: { viewsCount: { increment: 1 } },
    select: { viewsCount: true },
  }).catch(() => null)
  const viewsCount = bumped?.viewsCount ?? paper.viewsCount

  const baseUrl = getBaseUrl()
  const paperSlug = paper.paperSerial || paper.id
  const paperUrl = `${baseUrl}/research/${encodeURIComponent(paperSlug)}`
  const citations = buildAcademicCitations({
    title: paper.title,
    titleEn: paper.titleEn,
    authorName: paper.researcher.fullName,
    authorNameEn: paper.researcher.fullNameEn,
    publishedAt: paper.publishedAt || paper.createdAt,
    paperSerial: paper.paperSerial,
    journalVolume: paper.journalIssue?.volumeNumber ?? null,
    journalIssue: paper.journalIssue?.issueNumber ?? null,
    url: paperUrl,
  })
  const effResearcher = effectiveResearcherStatus(paper.researcher)

  return (
    <div dir="rtl" className="min-h-screen bg-[#f5f7fa] text-[#0f2b46]">
      <header className="border-b border-[#0f2b46]/10 bg-[#0f2b46] text-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <div className="flex items-center gap-2.5">
            <BookOpenCheck className="h-6 w-6 text-[#e0b83a]" />
            <div>
              <p className="text-sm font-black">مجلة وبحوث الأكاديمية الأمريكية — AACT</p>
              <p className="text-[11px] text-slate-300">صفحة بحث علمي مفهرسة وقابلة للتوثيق الأكاديمي</p>
            </div>
          </div>
          <Link href="/research">
            <Button size="sm" variant="outline" className="border-white/30 bg-white/10 font-bold text-white hover:bg-white/20">
              <ArrowRight className="ml-1 h-4 w-4" /> كل البحوث الأكاديمية
            </Button>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-4 py-8">
        <Card className="border-[#0f2b46]/15 bg-white shadow-sm">
          <CardContent className="space-y-5 p-6">
            {/* Badges & Paper Serial */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className="bg-emerald-50 text-emerald-800">
                  {paper.track === 'PEER_REVIEW' ? 'محكّم عبر الأكاديمية الأمريكية ✓' : 'بحث علمي محكّم منشور ✓'}
                </Badge>
                {paper.paperSerial && (
                  <Badge variant="outline" className="border-[#c9a227] bg-amber-50 font-mono text-xs font-black text-[#0f2b46]">
                    {paper.paperSerial}
                  </Badge>
                )}
                {paper.journalIssue && (
                  <Badge className="bg-[#0f2b46] text-white">
                    المجلد {paper.journalIssue.volumeNumber} · العدد {paper.journalIssue.issueNumber} ({paper.journalIssue.year})
                  </Badge>
                )}
                {paper.specialization && <Badge variant="secondary">{paper.specialization}</Badge>}
              </div>
              <div className="flex items-center gap-3 text-xs font-bold text-slate-500">
                <span className="inline-flex items-center gap-1"><Eye className="h-3.5 w-3.5 text-[#c9a227]" /> {viewsCount} مشاهدة</span>
                <span className="inline-flex items-center gap-1"><Download className="h-3.5 w-3.5 text-[#c9a227]" /> {paper.downloadsCount} تحميل</span>
              </div>
            </div>

            {/* Titles */}
            <div className="space-y-1.5">
              <h1 className="text-2xl font-black leading-snug text-[#0f2b46]">{paper.title}</h1>
              {paper.titleEn && <p dir="ltr" className="text-right text-sm font-semibold text-slate-500">{paper.titleEn}</p>}
              {paper.publishedAt && (
                <p className="text-xs font-bold text-slate-500">
                  تاريخ النشر: {new Date(paper.publishedAt).toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' })}
                  {' · '}صيغة الملف: {paper.fileName}
                </p>
              )}
            </div>

            {/* Researcher Card */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-slate-50 p-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/researchers/${encodeURIComponent(paper.researcher.slug)}`}
                    className="inline-flex items-center gap-1.5 text-sm font-black text-[#0f2b46] underline decoration-[#c9a227] underline-offset-4 hover:text-[#1d4ed8]"
                  >
                    <UserCheck className="h-4 w-4 text-[#c9a227]" />
                    {paper.researcher.titleAr ? `${paper.researcher.titleAr} ` : ''}{paper.researcher.fullName}
                  </Link>
                  {effResearcher === 'ACTIVE' && (
                    <Badge className="bg-emerald-100 text-[10px] text-emerald-800">
                      <Award className="ml-1 h-3 w-3" /> باحث معتمد
                    </Badge>
                  )}
                </div>
                <p className="text-xs font-bold text-slate-600">
                  {[paper.researcher.institution, paper.researcher.specialization, paper.researcher.country].filter(Boolean).join(' · ')}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {paper.researcher.orcidId && (
                    <a
                      href={`https://orcid.org/${encodeURIComponent(paper.researcher.orcidId)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-white px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-800 hover:bg-emerald-50"
                    >
                      <Globe className="h-3 w-3" /> ORCID: {paper.researcher.orcidId}
                    </a>
                  )}
                  {paper.researcher.googleScholarUrl && (
                    <a
                      href={paper.researcher.googleScholarUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2 py-0.5 text-[11px] font-bold text-blue-800 hover:bg-blue-50"
                    >
                      <ExternalLink className="h-3 w-3" /> Google Scholar
                    </a>
                  )}
                  {paper.researcher.certificate?.valid && paper.researcher.certificate.serial && (
                    <Link
                      href={`/verify?serial=${encodeURIComponent(paper.researcher.certificate.serial)}`}
                      className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-white px-2 py-0.5 text-[11px] font-bold text-[#0f2b46] hover:bg-amber-50"
                    >
                      <ShieldCheck className="h-3 w-3 text-[#c9a227]" /> التحقق من اعتماد الباحث
                    </Link>
                  )}
                </div>
              </div>
              <Link href={`/researchers/${encodeURIComponent(paper.researcher.slug)}`}>
                <Button size="sm" variant="outline" className="text-xs font-black">
                  زاوية الباحث وكل بحوثه
                </Button>
              </Link>
            </div>

            {/* Abstract & Keywords */}
            <div className="space-y-2">
              <h2 className="flex items-center gap-1.5 text-sm font-black text-[#0f2b46]">
                <FileText className="h-4 w-4 text-[#c9a227]" /> الملخص العلمي
              </h2>
              <p className="whitespace-pre-wrap text-sm leading-7 text-slate-700">{paper.abstract}</p>
              {paper.committeeNames && (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700">
                  لجنة التحكيم المعلنة: {paper.committeeNames}
                </p>
              )}
              {paper.keywords && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-xs font-black text-slate-500">الكلمات المفتاحية:</span>
                  {paper.keywords.split(/[،,]/).map((kw) => kw.trim()).filter(Boolean).map((kw, idx) => (
                    <Badge key={idx} variant="outline" className="text-[11px]">{kw}</Badge>
                  ))}
                </div>
              )}
            </div>

            {/* Download / Read Actions */}
            <div className="flex flex-wrap gap-2 border-t pt-4">
              {paper.mimeType === 'application/pdf' && (
                <a href={`/api/public/academic-research?downloadSubmissionId=${encodeURIComponent(paper.id)}&inline=1`} target="_blank" rel="noopener noreferrer">
                  <Button variant="outline" className="gap-1.5 font-black">
                    <ExternalLink className="h-4 w-4" /> قراءة مباشرة (PDF)
                  </Button>
                </a>
              )}
              <a href={`/api/public/academic-research?downloadSubmissionId=${encodeURIComponent(paper.id)}`} download>
                <Button className="gap-1.5 bg-[#0f2b46] font-black">
                  <Download className="h-4 w-4" /> تحميل ملف البحث ({paper.fileName})
                </Button>
              </a>
            </div>

            {/* Citation Box (APA / MLA / Chicago) */}
            <ResearchCitationBox citations={citations} />
          </CardContent>
        </Card>
      </main>
    </div>
  )
}
