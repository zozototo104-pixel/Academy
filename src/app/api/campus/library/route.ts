import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { publicCurriculumProgram } from '@/lib/learning-material-policy'
import { historicLocalBookKey } from '@/lib/legacy-local-book'
import { getFileStreamFromStorageOrBase64 } from '@/lib/storage'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
const unavailable = () => new NextResponse('المادة غير متاحة للنشر في المكتبة حاليًا.', { status: 404, headers })
const failure = () => new NextResponse('تعذّر تحميل المادة الآن. ارجع للمكتبة وحاول مرة أخرى.', { status: 503, headers })
const active = { active: true, NOT: [
  { slug: { startsWith: 'qa-full-journey-' } }, { slug: 'launch-quality-diagnostic-program' },
  { titleAr: { startsWith: 'برنامج جودة رحلة كاملة QA' } },
] }
const publicProgram = { ...active, AND: [publicCurriculumProgram] }
// Unreleased intakes and cohort-specific work are never public. A book
// in an ordinary catalogue has no separate publication flag.
const books = {
  program: active,
  OR: [
    { program: publicProgram, learningMilestones: { none: {} }, materialIntakes: { none: {} } },
    { learningMilestones: { some: { status: 'CONFIRMED' as const, releasedAt: { not: null }, releaseCohortId: null } } },
  ],
}
const units = { program: publicProgram, cohortCurriculumVersionId: null, status: 'APPROVED' }
const guides = { program: publicProgram, status: 'PUBLISHED', OR: [{ unitId: null }, { unit: { is: units } }] }
const program = { select: { titleAr: true } }
const base = { id: true, title: true, semester: true, programId: true, program } as const

export async function GET(request: NextRequest) {
  const limited = await campusRateLimitResponse(request, 'library', headers)
  if (limited) return limited
  try {
    const params = request.nextUrl.searchParams
    const kind = params.get('kind') || 'book'
    const q = (params.get('q') || '').trim().slice(0, 100)
    const page = Math.max(1, Math.min(10000, Math.floor(Number(params.get('page')) || 1)))
    const programId = params.get('program')?.slice(0, 128)
    const semester = Number(params.get('semester'))
    const keyword = { contains: q, mode: 'insensitive' as const }
    const filter = { ...(programId ? { programId } : {}), ...(Number.isInteger(semester) && semester > 0 ? { semester } : {}) }
    const paging = { skip: (page - 1) * 18, take: 19 }
    const search = [{ title: keyword }, { program: { titleAr: keyword } }]
    const orderBy = [{ createdAt: 'desc' as const }, { id: 'asc' as const }]
    const items = kind === 'book' ? await db.book.findMany({
      where: { ...filter, AND: [books, { OR: [...search, { author: keyword }, { titleEn: keyword }] }] },
      select: { ...base, author: true, year: true }, orderBy, ...paging,
    }) : kind === 'unit' ? await db.unit.findMany({
      where: { ...filter, ...units, OR: search, ...(params.get('book') ? { sourceBookId: params.get('book') } : {}) },
      select: base, orderBy: [{ programId: 'asc' }, { semester: 'asc' }, { order: 'asc' }, { id: 'asc' }], ...paging,
    }) : kind === 'guide' ? await db.programStudyGuide.findMany({
      where: { ...filter, AND: [guides, { OR: search }] }, select: base, orderBy, ...paging,
    }) : null
    if (!items) return unavailable()
    const programs = await db.program.findMany({
      where: { ...active, OR: [{ books: { some: books } }, { units: { some: units } }, { studyGuides: { some: guides } }] },
      select: { id: true, titleAr: true }, orderBy: { titleAr: 'asc' },
    })
    return NextResponse.json({ programs, items: items.slice(0, 18), more: items.length > 18 }, { headers })
  } catch { return failure() }
}

function array(raw: string | null) {
  try { const rows: unknown = JSON.parse(raw || '[]'); return Array.isArray(rows) ? rows : [] } catch { return [] }
}
function sections(raw: string | null) {
  return array(raw).flatMap(row => typeof row === 'string' ? [row] :
    [row?.heading || row?.title, row?.body || row?.summary || row?.content].filter(value => typeof value === 'string'))
}

// No reusable public file URL and no change to /api/books/:id/download.
// The library form submits an identifier only; re-check publication on every read.
export async function POST(request: NextRequest) {
  if (request.headers.get('sec-fetch-site') !== 'same-origin' ||
      !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))
    return new NextResponse('افتح المادة من المكتبة العامة.', { status: 403, headers })
  const limited = await campusRateLimitResponse(request, 'library', headers)
  if (limited) return limited
  try {
    const data = await request.formData()
    const id = String(data.get('id') || '')
    if (!id || id.length > 128) return unavailable()
    const kind = data.get('kind')
    const download = data.get('action') === 'download'
    const fileHeaders = (name: string, type: string, allowInline: boolean) => ({
      ...headers, 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'",
      'Content-Disposition': (download || !allowInline ? 'attachment' : 'inline') +
        "; filename*=UTF-8''" + encodeURIComponent(name.replace(/[\\/\r\n]/g, '-')).replace(/'/g, '%27'),
    })
    if (kind === 'book') {
      const book = await db.book.findFirst({ where: { ...books, id }, select: {
        title: true, storageKey: true, storageProvider: true, fileUrl: true, link: true, fileName: true, data: true, mimeType: true,
      } })
      if (!book) return unavailable()
      const legacy = !book.storageKey && (historicLocalBookKey(book.fileUrl) || historicLocalBookKey(book.link))
      const key = book.storageKey || legacy || null
      if (key && (key.startsWith('/') || key.includes('..') || key.includes('\\'))) return unavailable()
      let file = await getFileStreamFromStorageOrBase64({ provider: legacy ? 'local' : book.storageProvider,
        key, url: book.fileUrl, data: book.data, mimeType: book.mimeType })
      if (!file && book.data) file = await getFileStreamFromStorageOrBase64({ data: book.data, mimeType: book.mimeType })
      if (!file) {
        if (book.link && /^https:\/\//i.test(book.link)) return NextResponse.redirect(book.link, { status: 303, headers })
        return unavailable()
      }
      const pdf = (file.mimeType || book.mimeType)?.split(';')[0] === 'application/pdf'
      return new NextResponse(file.stream, { headers: fileHeaders(book.fileName || book.title + (pdf ? '.pdf' : ''), pdf ? 'application/pdf' : 'application/octet-stream', pdf) })
    }
    if (kind === 'unit') {
      const unit = await db.unit.findFirst({ where: { ...units, id }, select: { title: true, summary: true, content: true, objectives: true } })
      if (!unit) return unavailable()
      const lines = [unit.title, unit.summary, ...sections(unit.objectives), ...sections(unit.content)].filter(Boolean)
      if (lines.length < 2) return unavailable()
      return new NextResponse(lines.join('\n\n'), { headers: fileHeaders(unit.title + '.txt', 'text/plain; charset=utf-8', true) })
    }
    if (kind === 'guide') {
      const guide = await db.programStudyGuide.findFirst({ where: { ...guides, id }, select: {
        title: true, overview: true, objectives: true, sections: true, activities: true, discussionQuestions: true, keyTerms: true,
      } })
      if (!guide) return unavailable()
      const lines = [guide.title, guide.overview, ...sections(guide.objectives), ...sections(guide.keyTerms),
        ...sections(guide.sections), ...sections(guide.activities), ...sections(guide.discussionQuestions)]
      return new NextResponse(lines.join('\n\n'), { headers: fileHeaders(guide.title + '.txt', 'text/plain; charset=utf-8', true) })
    }
    return unavailable()
  } catch { return failure() }
}
