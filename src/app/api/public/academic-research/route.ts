import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { readStoredFile } from '@/lib/storage'
import { effectiveResearcherStatus } from '@/lib/academic-research'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function contentDisposition(disposition: 'inline' | 'attachment', fileName: string): string {
  const safeAscii = fileName.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 100) || 'research-paper'
  return `${disposition}; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

// GET /api/public/academic-research
//  - ?downloadSubmissionId=... (&inline=1 للـ PDF) — تنزيل أو عرض بحث منشور
//  - ?slug=... — زاوية الباحث الأكاديمي العامة مع بحوثه المنشورة
//  - بدون slug — دليل البحوث الأكاديمية المنشورة والباحثين المعتمدين
export async function GET(req: NextRequest) {
  try {
    const downloadId = String(req.nextUrl.searchParams.get('downloadSubmissionId') || '').trim()
    if (downloadId) {
      const submission = await db.academicResearchSubmission.findUnique({
        where: { id: downloadId },
        include: { researcher: { select: { status: true, deletedAt: true, revokedAt: true } } },
      })
      if (
        !submission
        || submission.status !== 'PUBLISHED'
        || submission.researcher.status === 'DELETED'
        || submission.researcher.status === 'REVOKED'
        || submission.researcher.deletedAt
        || submission.researcher.revokedAt
      ) {
        return NextResponse.json({ error: 'البحث غير متاح للعرض العام' }, { status: 404 })
      }
      const stored = await readStoredFile({
        provider: submission.storageProvider,
        key: submission.fileKey,
        mimeType: submission.mimeType,
      })
      if (!stored) return NextResponse.json({ error: 'تعذر قراءة ملف البحث' }, { status: 404 })
      const inline = req.nextUrl.searchParams.get('inline') === '1' && submission.mimeType === 'application/pdf'
      return new NextResponse(new Uint8Array(stored.buffer), {
        headers: {
          'Content-Type': submission.mimeType,
          'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', submission.fileName),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'public, max-age=300',
        },
      })
    }

    const slug = String(req.nextUrl.searchParams.get('slug') || '').trim()
    if (slug) {
      const profile = await db.academicResearcherProfile.findUnique({
        where: { slug },
        include: {
          certificate: { select: { serial: true, valid: true, issuedAt: true } },
          submissions: {
            where: { status: 'PUBLISHED' },
            orderBy: { publishedAt: 'desc' },
            select: {
              id: true, track: true, title: true, titleEn: true, abstract: true, keywords: true,
              specialization: true, fileName: true, mimeType: true, size: true, revisionNumber: true,
              committeeNames: true, publishedAt: true, createdAt: true,
            },
          },
        },
      })
      if (!profile || profile.status === 'DELETED' || profile.status === 'REVOKED' || profile.deletedAt || profile.revokedAt) {
        return NextResponse.json({ error: 'صفحة الباحث غير متاحة' }, { status: 404 })
      }
      return NextResponse.json({
        researcher: {
          id: profile.id,
          slug: profile.slug,
          fullName: profile.fullName,
          fullNameEn: profile.fullNameEn,
          titleAr: profile.titleAr,
          specialization: profile.specialization,
          institution: profile.institution,
          bio: profile.bio,
          country: profile.country,
          effectiveStatus: effectiveResearcherStatus(profile),
          accreditedAt: profile.accreditedAt,
          expiresAt: profile.expiresAt,
          certificateSerial: profile.certificate?.valid ? profile.certificate.serial : null,
        },
        submissions: profile.submissions,
      })
    }

    const q = String(req.nextUrl.searchParams.get('q') || '').trim()
    const specialization = String(req.nextUrl.searchParams.get('specialization') || '').trim()

    const [submissions, researchers] = await Promise.all([
      db.academicResearchSubmission.findMany({
        where: {
          status: 'PUBLISHED',
          researcher: { status: { notIn: ['REVOKED', 'DELETED'] }, deletedAt: null, revokedAt: null },
          ...(specialization ? { specialization: { contains: specialization, mode: 'insensitive' } } : {}),
          ...(q ? {
            OR: [
              { title: { contains: q, mode: 'insensitive' } },
              { titleEn: { contains: q, mode: 'insensitive' } },
              { abstract: { contains: q, mode: 'insensitive' } },
              { keywords: { contains: q, mode: 'insensitive' } },
              { researcher: { fullName: { contains: q, mode: 'insensitive' } } },
            ],
          } : {}),
        },
        include: {
          researcher: {
            select: { id: true, slug: true, fullName: true, titleAr: true, specialization: true, country: true, status: true, expiresAt: true },
          },
        },
        orderBy: { publishedAt: 'desc' },
        take: 100,
      }),
      db.academicResearcherProfile.findMany({
        where: {
          status: { notIn: ['REVOKED', 'DELETED'] },
          deletedAt: null,
          revokedAt: null,
          ...(q ? {
            OR: [
              { fullName: { contains: q, mode: 'insensitive' } },
              { specialization: { contains: q, mode: 'insensitive' } },
              { institution: { contains: q, mode: 'insensitive' } },
            ],
          } : {}),
        },
        include: {
          _count: { select: { submissions: { where: { status: 'PUBLISHED' } } } },
        },
        orderBy: { accreditedAt: 'desc' },
        take: 100,
      }),
    ])

    return NextResponse.json({
      submissions: submissions.map((s) => ({
        id: s.id,
        track: s.track,
        title: s.title,
        titleEn: s.titleEn,
        abstract: s.abstract,
        keywords: s.keywords,
        specialization: s.specialization,
        fileName: s.fileName,
        mimeType: s.mimeType,
        size: s.size,
        publishedAt: s.publishedAt,
        researcher: {
          slug: s.researcher.slug,
          fullName: s.researcher.fullName,
          titleAr: s.researcher.titleAr,
          specialization: s.researcher.specialization,
          country: s.researcher.country,
          effectiveStatus: effectiveResearcherStatus(s.researcher),
        },
      })),
      researchers: researchers.map((r) => ({
        id: r.id,
        slug: r.slug,
        fullName: r.fullName,
        titleAr: r.titleAr,
        specialization: r.specialization,
        institution: r.institution,
        country: r.country,
        effectiveStatus: effectiveResearcherStatus(r),
        publishedCount: r._count.submissions,
      })),
    })
  } catch (error) {
    console.error('public academic-research GET error:', error)
    return NextResponse.json({ error: 'تعذر تحميل البحوث الأكاديمية' }, { status: 500 })
  }
}
