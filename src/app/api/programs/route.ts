import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { visibleStudyBooks } from '@/lib/learning-material-policy'
import { getCurrentUser } from '@/lib/auth'
import { canReadEnrollmentStudy } from '@/lib/enrollment-status'
import { ensureCoreSeed } from '@/lib/bootstrap'
import { academicProfileFromRules, isGenericAllSpecializationsProgram, PROGRAM_CATEGORY_ORDER, PROGRAM_CATEGORY_AR, programSpecialtyLabel } from '@/lib/program-tracks'
import { resolveRules } from '@/lib/admission-ai'
import { parseAdmissionRules } from '@/lib/admission-required-documents'
import { buildServiceAdmissionDefaults, getServiceFlow } from '@/lib/service-flows'
import { getPublicProgramsCountCache, getPublicProgramsSummaryCache, setPublicProgramsCountCache, setPublicProgramsSummaryCache } from '@/lib/programs-public-cache'

function publicCacheHeaders() {
  return { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=1800' }
}

function isInternalQaProgram(p: { slug?: string | null; titleAr?: string | null; titleEn?: string | null }) {
  const slug = String(p.slug || '')
  const titleAr = String(p.titleAr || '')
  const titleEn = String(p.titleEn || '')
  return slug.startsWith('qa-full-journey-')
    || slug === 'launch-quality-diagnostic-program'
    || titleAr.startsWith('برنامج جودة رحلة كاملة QA')
    || titleEn.startsWith('QA Full Journey Program')
}

function safeParseProgramFeatures(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((item) => String(item).trim()).filter(Boolean).slice(0, 12)
  const value = String(raw || '').trim()
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean).slice(0, 12)
  } catch (error) {
    console.warn('Failed to parse public program features JSON; falling back to delimited text.', error)
  }
  return value
    .split(/\r?\n|[،,]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 12)
}

function buildCatalogVersion(programs: any[]) {
  const signature = programs
    .map((p) => [
      p.id,
      p.slug,
      p.titleAr,
      p.titleEn,
      p.description,
      p.category,
      p.hours,
      p.price,
      p.icon,
      p.features,
      p.active,
      p.order,
      p.credentialType,
      p.trademarkNotice,
      p.disclosureConsentText,
      p.registrationStatus,
      ...(p.learningPlan?.deferredEnrollmentEnabled ? ['DEFERRED_STUDY'] : []),
      JSON.stringify(p.admissionRules || null),
    ].join('|'))
    .sort()
    .join('::')
  let hash = 0
  for (let i = 0; i < signature.length; i += 1) {
    hash = ((hash << 5) - hash + signature.charCodeAt(i)) | 0
  }
  return `${programs.length}-${Math.abs(hash).toString(36)}`
}

export async function GET(req: NextRequest) {
  try {
    const summaryOnly = req.nextUrl.searchParams.get('summary') === '1'
    const publicOnly = req.nextUrl.searchParams.get('public') === '1'
    const countOnly = req.nextUrl.searchParams.get('count') === '1'
    const detailId = req.nextUrl.searchParams.get('detail') || req.nextUrl.searchParams.get('id') || req.nextUrl.searchParams.get('slug')
    const liteOnly = !detailId && (summaryOnly || publicOnly || countOnly)
    if (!liteOnly && !detailId) await ensureCoreSeed()

    if (publicOnly && countOnly) {
      const now = Date.now()
      const countCache = getPublicProgramsCountCache()
      if (countCache && countCache.expiresAt > now) {
        return NextResponse.json({ count: countCache.count, catalogVersion: countCache.catalogVersion || null }, { headers: publicCacheHeaders() })
      }
      const summaryCache = getPublicProgramsSummaryCache()
      if (summaryCache && summaryCache.expiresAt > now) {
        const count = summaryCache.payload.programs.length
        setPublicProgramsCountCache(count, summaryCache.payload.catalogVersion || null)
        return NextResponse.json({ count, catalogVersion: summaryCache.payload.catalogVersion || null }, { headers: publicCacheHeaders() })
      }
      const countRows = await db.program.findMany({
        where: { active: true },
        select: {
          id: true,
          slug: true,
          titleAr: true,
          titleEn: true,
          description: true,
          category: true,
          hours: true,
          price: true,
          icon: true,
          features: true,
          active: true,
          order: true,
          credentialType: true,
          trademarkNotice: true,
          disclosureConsentText: true,
          registrationStatus: true,
          admissionRules: true,
          learningPlan: { select: { deferredEnrollmentEnabled: true } },
        },
      })
      const visibleCountRows = countRows.filter((p) => !isGenericAllSpecializationsProgram(p) && !isInternalQaProgram(p))
      const count = visibleCountRows.length
      const catalogVersion = buildCatalogVersion(visibleCountRows)
      setPublicProgramsCountCache(count, catalogVersion)
      return NextResponse.json({ count, catalogVersion }, { headers: publicCacheHeaders() })
    }

    const summaryCache = getPublicProgramsSummaryCache()
    if (publicOnly && summaryOnly && summaryCache && summaryCache.expiresAt > Date.now()) {
      return NextResponse.json(summaryCache.payload, { headers: publicCacheHeaders() })
    }

    const programWhere = detailId
      ? { active: true, OR: [{ id: detailId }, { slug: detailId }] }
      : { active: true }

    const user = publicOnly ? null : await getCurrentUser()
    const rows: any[] = liteOnly
      ? await db.program.findMany({
          where: programWhere,
          orderBy: [{ category: 'asc' }, { order: 'asc' }, { titleAr: 'asc' }],
          select: {
            id: true,
            slug: true,
            titleAr: true,
            titleEn: true,
            description: true,
            category: true,
            hours: true,
            price: true,
            icon: true,
            features: true,
            order: true,
            active: true,
            credentialType: true,
            trademarkNotice: true,
            disclosureConsentText: true,
            registrationStatus: true,
            admissionRules: true,
            learningPlan: { select: { deferredEnrollmentEnabled: true, progressiveMaterialsEnabled: true, supervisorId: true } },
            _count: { select: { units: true } },
          },
        })
      : await db.program.findMany({
          where: programWhere,
          orderBy: [{ category: 'asc' }, { order: 'asc' }, { titleAr: 'asc' }],
          include: {
            learningPlan: { select: { deferredEnrollmentEnabled: true, progressiveMaterialsEnabled: true, supervisorId: true } },
            units: { orderBy: { order: 'asc' }, select: { id: true, order: true, title: true } },
            books: { where: visibleStudyBooks(user?.id), orderBy: { createdAt: 'asc' }, select: { id: true, title: true, titleEn: true, semester: true, source: true } },
            assignments: { where: { status: 'PUBLISHED' }, orderBy: [{ semester: 'asc' }, { createdAt: 'asc' }], select: { id: true, title: true, semester: true, points: true, status: true } },
            studyGuides: { where: { status: 'PUBLISHED' }, orderBy: [{ semester: 'asc' }, { updatedAt: 'desc' }], select: { id: true, title: true, semester: true, overview: true } },
            programExams: { orderBy: [{ semester: 'asc' }, { createdAt: 'desc' }], select: { id: true, title: true, semester: true, status: true, _count: { select: { questions: true } } } },
          },
        })

    const programs = rows
      .filter((p) => !isGenericAllSpecializationsProgram(p) && !isInternalQaProgram(p))
      .sort((a, b) => {
        const ca = PROGRAM_CATEGORY_ORDER.indexOf(a.category)
        const cb = PROGRAM_CATEGORY_ORDER.indexOf(b.category)
        const oa = ca === -1 ? 999 : ca
        const ob = cb === -1 ? 999 : cb
        return oa - ob || a.order - b.order || a.titleAr.localeCompare(b.titleAr, 'ar')
      })

    let enrolledProgramIds: string[] = []
    const legacyBookProgramIds = new Set<string>()
    const activatedStudyProgramIds = new Set<string>()
    if (user) {
      const enrolls = await db.enrollment.findMany({
        where: { userId: user.id },
        select: {
          programId: true,
          status: true,
          legacyBookAccess: true,
          cohortMemberships: {
            where: { releasedAt: null, cohort: { activatedAt: { not: null }, status: { not: 'CANCELLED' } } },
            select: { cohort: { select: { programId: true } } },
          },
        },
      })
      enrolledProgramIds = enrolls.map((e) => e.programId)
      for (const enrollment of enrolls) {
        if (enrollment.legacyBookAccess && canReadEnrollmentStudy(enrollment)) legacyBookProgramIds.add(enrollment.programId)
        if (canReadEnrollmentStudy(enrollment) && enrollment.cohortMemberships.some((membership) => membership.cohort.programId === enrollment.programId)) {
          activatedStudyProgramIds.add(enrollment.programId)
        }
      }
    }

    const catalogVersion = buildCatalogVersion(programs as any[])

    const payload = {
      catalogVersion,
      programs: programs.map((p) => {
        const row = p as any
        // Keep the public catalogue and traditional programme previews intact.
        // Deferred/progressive study details require a released, active cohort
        // membership and a readable enrollment, or authorized planning staff.
        const restrictedStudy = Boolean(row.learningPlan?.deferredEnrollmentEnabled || row.learningPlan?.progressiveMaterialsEnabled)
        const canSeeStudyDetails = !restrictedStudy || user?.role === 'ADMIN'
          || (user?.role === 'SUPERVISOR' && user.id === row.learningPlan?.supervisorId)
          || (user?.role === 'STUDENT' && activatedStudyProgramIds.has(row.id))
        const units = canSeeStudyDetails && Array.isArray(row.units) ? row.units : []
        const canSeeBooks = canSeeStudyDetails || (row.learningPlan?.progressiveMaterialsEnabled && legacyBookProgramIds.has(row.id))
        const books = canSeeBooks && Array.isArray(row.books) ? row.books : []
        const assignments = canSeeStudyDetails && Array.isArray(row.assignments) ? row.assignments : []
        const studyGuides = canSeeStudyDetails && Array.isArray(row.studyGuides) ? row.studyGuides : []
        const programExams = canSeeStudyDetails && Array.isArray(row.programExams) ? row.programExams : []
        const flow = getServiceFlow(row.slug)
        const isStudyProgram = flow ? flow.isStudyProgram : row.category !== 'SERVICE'
        const parsedAdmissionRules = parseAdmissionRules(row.admissionRules)
        const admissionRules = parsedAdmissionRules
          ? resolveRules(row.category, parsedAdmissionRules, isStudyProgram)
          : (buildServiceAdmissionDefaults(flow) || resolveRules(row.category, parsedAdmissionRules, isStudyProgram))
        return {
          id: row.id,
          slug: row.slug,
          titleAr: row.titleAr,
          titleEn: row.titleEn,
          description: row.description,
          category: row.category,
          credentialType: row.credentialType || null,
          trademarkNotice: row.trademarkNotice || null,
          disclosureConsentText: row.disclosureConsentText || null,
          registrationStatus: row.registrationStatus || 'OPEN',
          ...(isStudyProgram&&row.learningPlan?.deferredEnrollmentEnabled?{deferredStudy:true}:{}),
          categoryLabel: PROGRAM_CATEGORY_AR[row.category] || row.category,
          specialty: programSpecialtyLabel(row),
          hours: row.hours,
          price: row.price,
          icon: row.icon,
          features: safeParseProgramFeatures(row.features),
          unitsCount: canSeeStudyDetails ? (liteOnly ? Number(row._count?.units || 0) : units.length) : 0,
          units,
          books,
          assignments,
          studyGuides,
          exams: programExams.map((e: any) => ({ id: e.id, title: e.title, semester: e.semester, status: e.status, questionCount: e._count?.questions || 0 })),
          enrolled: enrolledProgramIds.includes(row.id),
          // قواعد قبول/متطلبات خدمة يعرضها نموذج التقديم للمتقدم.
          admissionRules,
          // الملف الرسمي المخصص الذي تضبطه الإدارة لكل برنامج أو خدمة، إن وجد.
          academicProfile: academicProfileFromRules(admissionRules),
        }
      }),
    }

    if (publicOnly && summaryOnly) {
      setPublicProgramsSummaryCache(payload)
      setPublicProgramsCountCache(payload.programs.length, catalogVersion)
    }

    const responsePayload = detailId
      ? { ...payload, program: payload.programs[0] || null }
      : payload

    return NextResponse.json(responsePayload, {
      headers: detailId
        ? { 'Cache-Control': 'private, no-store' }
        : publicOnly
          ? publicCacheHeaders()
          : { 'Cache-Control': 'private, no-store' },
    })
  } catch (e) {
    console.error('Programs error:', e)
    return NextResponse.json({ error: 'خطأ في تحميل البرامج' }, { status: 500 })
  }
}
