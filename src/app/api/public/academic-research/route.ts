import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { readStoredFile } from '@/lib/storage'
import { ACADEMIC_RESEARCHER_SLUG, buildAcademicCitations, effectiveResearcherStatus, isAcademicResearchIntakeOpen } from '@/lib/academic-research'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function contentDisposition(disposition: 'inline' | 'attachment', fileName: string): string {
  const safeAscii = fileName.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 100) || 'research-paper'
  return `${disposition}; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

function resolveOrigin(req: NextRequest): string {
  const configured = String(process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || '').trim().replace(/\/+$/, '')
  if (configured) return configured
  return req.nextUrl.origin
}

// GET /api/public/academic-research
//  - ?downloadSubmissionId=... (&inline=1 للـ PDF) — تنزيل أو عرض بحث منشور مع تحديث عدّاد التحميلات
//  - ?paperId=... — تفاصيل بحث منشور واحد (بالمعرّف أو paperSerial) مع تحديث عدّاد المشاهدات
//  - ?slug=... — زاوية الباحث الأكاديمي العامة مع بحوثه المنشورة
//  - بدون slug — دليل البحوث المنشورة والأعداد العلمية والباحثين المعتمدين مع فلاتر العدد/السنة/التخصص
export async function GET(req: NextRequest) {
  try {
    const origin = resolveOrigin(req)
    const downloadId = String(req.nextUrl.searchParams.get('downloadSubmissionId') || '').trim()
    if (downloadId) {
      const submission = await db.academicResearchSubmission.findFirst({
        where: { OR: [{ id: downloadId }, { paperSerial: downloadId }] },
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

      // تحديث عدّاد التحميلات ذرياً دون تعطيل الاستجابة
      await db.academicResearchSubmission.update({
        where: { id: submission.id },
        data: { downloadsCount: { increment: 1 } },
      }).catch(() => {})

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

    const paperId = String(req.nextUrl.searchParams.get('paperId') || '').trim()
    if (paperId) {
      const submission = await db.academicResearchSubmission.findFirst({
        where: { OR: [{ id: paperId }, { paperSerial: paperId }] },
        include: {
          researcher: {
            select: {
              id: true, slug: true, fullName: true, fullNameEn: true, titleAr: true,
              specialization: true, institution: true, country: true, orcidId: true, googleScholarUrl: true,
              status: true, expiresAt: true, deletedAt: true, revokedAt: true,
            },
          },
          journalIssue: {
            select: { id: true, volumeNumber: true, issueNumber: true, year: true, titleAr: true, titleEn: true, status: true },
          },
        },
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

      let viewsCount = submission.viewsCount
      if (req.nextUrl.searchParams.get('noTrack') !== '1') {
        const bumped = await db.academicResearchSubmission.update({
          where: { id: submission.id },
          data: { viewsCount: { increment: 1 } },
          select: { viewsCount: true },
        }).catch(() => null)
        if (bumped) viewsCount = bumped.viewsCount
      }

      if (submission.journalIssue?.status !== 'PUBLISHED') submission.journalIssue = null
      const paperSlug = submission.paperSerial || submission.id
      const paperUrl = `${origin}/research/${encodeURIComponent(paperSlug)}`
      const citations = buildAcademicCitations({
        title: submission.title,
        titleEn: submission.titleEn,
        authorName: submission.researcher.fullName,
        authorNameEn: submission.researcher.fullNameEn,
        publishedAt: submission.publishedAt || submission.createdAt,
        paperSerial: submission.paperSerial,
        journalVolume: submission.journalIssue?.volumeNumber ?? null,
        journalIssue: submission.journalIssue?.issueNumber ?? null,
        url: paperUrl,
      })

      return NextResponse.json({
        paper: {
          id: submission.id,
          paperSerial: submission.paperSerial,
          track: submission.track,
          title: submission.title,
          titleEn: submission.titleEn,
          abstract: submission.abstract,
          keywords: submission.keywords,
          specialization: submission.specialization,
          fileName: submission.fileName,
          mimeType: submission.mimeType,
          size: submission.size,
          committeeNames: submission.committeeNames,
          publishedAt: submission.publishedAt,
          viewsCount,
          downloadsCount: submission.downloadsCount,
          journalIssue: submission.journalIssue,
          citations,
          paperUrl,
          researcher: {
            slug: submission.researcher.slug,
            fullName: submission.researcher.fullName,
            fullNameEn: submission.researcher.fullNameEn,
            titleAr: submission.researcher.titleAr,
            specialization: submission.researcher.specialization,
            institution: submission.researcher.institution,
            country: submission.researcher.country,
            orcidId: submission.researcher.orcidId,
            googleScholarUrl: submission.researcher.googleScholarUrl,
            effectiveStatus: effectiveResearcherStatus(submission.researcher),
          },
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
              id: true, paperSerial: true, track: true, title: true, titleEn: true, abstract: true, keywords: true,
              specialization: true, fileName: true, mimeType: true, size: true, revisionNumber: true,
              committeeNames: true, publishedAt: true, createdAt: true, viewsCount: true, downloadsCount: true,
              journalIssue: { select: { id: true, volumeNumber: true, issueNumber: true, year: true, titleAr: true, status: true } },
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
          orcidId: profile.orcidId,
          googleScholarUrl: profile.googleScholarUrl,
          effectiveStatus: effectiveResearcherStatus(profile),
          accreditedAt: profile.accreditedAt,
          expiresAt: profile.expiresAt,
          certificateSerial: profile.certificate?.valid ? profile.certificate.serial : null,
        },
        submissions: profile.submissions.map((s) => {
          if (s.journalIssue?.status !== 'PUBLISHED') s.journalIssue = null
          const paperSlug = s.paperSerial || s.id
          return {
            ...s,
            citations: buildAcademicCitations({
              title: s.title,
              titleEn: s.titleEn,
              authorName: profile.fullName,
              authorNameEn: profile.fullNameEn,
              publishedAt: s.publishedAt || s.createdAt,
              paperSerial: s.paperSerial,
              journalVolume: s.journalIssue?.volumeNumber ?? null,
              journalIssue: s.journalIssue?.issueNumber ?? null,
              url: `${origin}/research/${encodeURIComponent(paperSlug)}`,
            }),
          }
        }),
      })
    }

    const q = String(req.nextUrl.searchParams.get('q') || '').trim()
    const specialization = String(req.nextUrl.searchParams.get('specialization') || '').trim()
    const journalIssueId = String(req.nextUrl.searchParams.get('journalIssueId') || '').trim()
    const yearParam = Number(req.nextUrl.searchParams.get('year') || '')
    const yearFilter = Number.isInteger(yearParam) && yearParam >= 2000 && yearParam <= 2100 ? yearParam : null
    const pageRaw = Number(req.nextUrl.searchParams.get('page') || 1)
    const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.min(1000, Math.floor(pageRaw)) : 1
    const pageSizeRaw = Number(req.nextUrl.searchParams.get('pageSize') || 24)
    const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw >= 1 ? Math.min(60, Math.floor(pageSizeRaw)) : 24
    const skip = (page - 1) * pageSize

    const submissionWhere = {
      status: 'PUBLISHED' as const,
      researcher: { status: { notIn: ['REVOKED', 'DELETED'] }, deletedAt: null, revokedAt: null },
      ...(specialization ? { specialization: { contains: specialization, mode: 'insensitive' as const } } : {}),
      ...(journalIssueId ? { journalIssueId, journalIssue: { status: 'PUBLISHED' as const } } : {}),
      ...(yearFilter ? {
        publishedAt: {
          gte: new Date(Date.UTC(yearFilter, 0, 1)),
          lt: new Date(Date.UTC(yearFilter + 1, 0, 1)),
        },
      } : {}),
      ...(q ? {
        OR: [
          { title: { contains: q, mode: 'insensitive' as const } },
          { titleEn: { contains: q, mode: 'insensitive' as const } },
          { abstract: { contains: q, mode: 'insensitive' as const } },
          { keywords: { contains: q, mode: 'insensitive' as const } },
          { paperSerial: { contains: q, mode: 'insensitive' as const } },
          { researcher: { fullName: { contains: q, mode: 'insensitive' as const } } },
        ],
      } : {}),
    }

    const researcherWhere = {
      status: { notIn: ['REVOKED', 'DELETED'] },
      deletedAt: null,
      revokedAt: null,
      ...(q ? {
        OR: [
          { fullName: { contains: q, mode: 'insensitive' as const } },
          { specialization: { contains: q, mode: 'insensitive' as const } },
          { institution: { contains: q, mode: 'insensitive' as const } },
        ],
      } : {}),
    }

    const issueWhere = { status: 'PUBLISHED' as const }
    const issuePapersWhere = {
      status: 'PUBLISHED' as const,
      researcher: { status: { notIn: ['REVOKED', 'DELETED'] }, deletedAt: null, revokedAt: null },
    }
    const issueDto = (j: {
      id: string; volumeNumber: number; issueNumber: number; year: number; titleAr: string
      titleEn: string | null; description: string | null; publishedAt: Date | null
      _count: { submissions: number }
    }) => ({
      id: j.id,
      volumeNumber: j.volumeNumber,
      issueNumber: j.issueNumber,
      year: j.year,
      titleAr: j.titleAr,
      titleEn: j.titleEn,
      description: j.description,
      publishedAt: j.publishedAt,
      papersCount: j._count.submissions,
    })

    // Issues beyond the first page stay reachable without re-loading papers.
    if (req.nextUrl.searchParams.get('issuesOnly') === '1') {
      const issuesPageSizeRaw = Number(req.nextUrl.searchParams.get('pageSize') || 100)
      const issuesPageSize = Number.isFinite(issuesPageSizeRaw) && issuesPageSizeRaw >= 1
        ? Math.min(100, Math.floor(issuesPageSizeRaw)) : 100
      const [issues, issuesTotalOnly] = await Promise.all([
        db.academicJournalIssue.findMany({
          where: issueWhere,
          include: { _count: { select: { submissions: { where: issuePapersWhere } } } },
          orderBy: [{ year: 'desc' }, { volumeNumber: 'desc' }, { issueNumber: 'desc' }, { id: 'asc' }],
          skip: (page - 1) * issuesPageSize,
          take: issuesPageSize,
        }),
        db.academicJournalIssue.count({ where: issueWhere }),
      ])
      return NextResponse.json({ journalIssues: issues.map(issueDto), issuesTotal: issuesTotalOnly, page })
    }

    const [submissions, submissionsTotal, researchers, researchersTotal, journalIssues, issuesTotal] = await Promise.all([
      db.academicResearchSubmission.findMany({
        where: submissionWhere,
        include: {
          researcher: {
            select: { id: true, slug: true, fullName: true, fullNameEn: true, titleAr: true, specialization: true, country: true, orcidId: true, googleScholarUrl: true, status: true, expiresAt: true },
          },
          journalIssue: {
            select: { id: true, volumeNumber: true, issueNumber: true, year: true, titleAr: true, status: true },
          },
        },
        orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
        skip,
        take: pageSize,
      }),
      db.academicResearchSubmission.count({ where: submissionWhere }),
      db.academicResearcherProfile.findMany({
        where: researcherWhere,
        include: {
          _count: { select: { submissions: { where: { status: 'PUBLISHED' } } } },
        },
        orderBy: [{ accreditedAt: 'desc' }, { id: 'asc' }],
        skip,
        take: pageSize,
      }),
      db.academicResearcherProfile.count({ where: researcherWhere }),
      db.academicJournalIssue.findMany({
        where: issueWhere,
        include: {
          _count: { select: { submissions: { where: issuePapersWhere } } },
        },
        orderBy: [{ year: 'desc' }, { volumeNumber: 'desc' }, { issueNumber: 'desc' }, { id: 'asc' }],
        take: 100,
      }),
      db.academicJournalIssue.count({ where: issueWhere }),
    ])

    const researcherProgram = await db.program.findUnique({
      where: { slug: ACADEMIC_RESEARCHER_SLUG },
      select: { active: true, registrationStatus: true, admissionRules: true },
    })
    return NextResponse.json({
      intakeOpen: researcherProgram ? isAcademicResearchIntakeOpen(researcherProgram) : false,
      pagination: {
        page,
        pageSize,
        submissionsTotal,
        researchersTotal,
        issuesTotal,
        hasMoreSubmissions: skip + submissions.length < submissionsTotal,
        hasMoreResearchers: skip + researchers.length < researchersTotal,
      },
      submissions: submissions.map((s) => {
        if (s.journalIssue?.status !== 'PUBLISHED') s.journalIssue = null
        const paperSlug = s.paperSerial || s.id
        return {
          id: s.id,
          paperSerial: s.paperSerial,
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
          viewsCount: s.viewsCount,
          downloadsCount: s.downloadsCount,
          journalIssue: s.journalIssue,
          citations: buildAcademicCitations({
            title: s.title,
            titleEn: s.titleEn,
            authorName: s.researcher.fullName,
            authorNameEn: s.researcher.fullNameEn,
            publishedAt: s.publishedAt || s.createdAt,
            paperSerial: s.paperSerial,
            journalVolume: s.journalIssue?.volumeNumber ?? null,
            journalIssue: s.journalIssue?.issueNumber ?? null,
            url: `${origin}/research/${encodeURIComponent(paperSlug)}`,
          }),
          researcher: {
            slug: s.researcher.slug,
            fullName: s.researcher.fullName,
            titleAr: s.researcher.titleAr,
            specialization: s.researcher.specialization,
            country: s.researcher.country,
            orcidId: s.researcher.orcidId,
            googleScholarUrl: s.researcher.googleScholarUrl,
            effectiveStatus: effectiveResearcherStatus(s.researcher),
          },
        }
      }),
      researchers: researchers.map((r) => ({
        id: r.id,
        slug: r.slug,
        fullName: r.fullName,
        titleAr: r.titleAr,
        specialization: r.specialization,
        institution: r.institution,
        country: r.country,
        orcidId: r.orcidId,
        googleScholarUrl: r.googleScholarUrl,
        effectiveStatus: effectiveResearcherStatus(r),
        publishedCount: r._count.submissions,
      })),
      journalIssues: journalIssues.map(issueDto),
    })
  } catch (error) {
    console.error('public academic-research GET error:', error)
    return NextResponse.json({ error: 'تعذر تحميل البحوث الأكاديمية' }, { status: 500 })
  }
}
