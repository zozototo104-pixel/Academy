import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { visibleStudyBooks } from '@/lib/learning-material-policy'
import { readableProgressiveAssignments, readableProgressiveGuides } from '@/lib/cohort-study-resource-visibility'
import { getCurrentUser } from '@/lib/auth'
import { canReadEnrollmentStudy } from '@/lib/enrollment-status'
import { ensureCoreSeed } from '@/lib/bootstrap'
import { academicProfileFromRules, isGenericAllSpecializationsProgram, PROGRAM_CATEGORY_ORDER, PROGRAM_CATEGORY_AR, programSpecialtyLabel } from '@/lib/program-tracks'
import { resolveRules } from '@/lib/admission-ai'
import { parseAdmissionRules } from '@/lib/admission-required-documents'
import { buildServiceAdmissionDefaults, getServiceFlow } from '@/lib/service-flows'
import { ACADEMIC_RESEARCHER_SLUG, isAcademicResearchIntakeOpen } from '@/lib/academic-research'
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
      ...(p.learningPlan?.status ? [`LP:${p.learningPlan.status}:${p.learningPlan.teachingMode || ''}:${p.learningPlan.supervisorId ? 'SUP' : 'NOSUP'}:${p.learningPlan.revision ?? 0}`] : []),
      ...(p.humanTrackStatus ? [`HT:${JSON.stringify(p.humanTrackStatus)}`] : []),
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

const COHORT_READINESS_PRIORITY: Record<string, number> = {
  SCHEDULE_APPROVED: 3,
  RECOMMENDED: 2,
  COLLECTING: 1,
}

async function loadHumanTrackStatusMap(programs: any[]) {
  const readyPrograms = programs.filter((p) =>
    p.learningPlan?.status === 'APPROVED' &&
    p.learningPlan?.teachingMode !== 'SELF_STUDY' &&
    Boolean(p.learningPlan?.supervisorId)
  )
  const map = new Map<string, {
    planReady: boolean
    hasSupervisor: boolean
    teachingMode: string | null
    cohortReady: boolean
    cohortStatus: string | null
    scheduledStartAt: string | null
    maximumStudents: number | null
    availableSeats: number | null
  }>()
  if (!readyPrograms.length) return map

  const readyIds = readyPrograms.map((p) => p.id)
  const cohorts = await db.learningCohort.findMany({
    where: {
      programId: { in: readyIds },
      activatedAt: null,
      status: { in: ['COLLECTING', 'RECOMMENDED', 'SCHEDULE_APPROVED'] },
    },
    select: {
      id: true,
      programId: true,
      planRevision: true,
      status: true,
      scheduledStartAt: true,
      maximumStudents: true,
      createdAt: true,
    },
  })
  const cohortIds = cohorts.map((c) => c.id)
  const [waitingCounts, memberCounts] = cohortIds.length
    ? await Promise.all([
        db.learningWaitingRegistration.groupBy({
          by: ['cohortId'],
          where: { cohortId: { in: cohortIds }, activatedAt: null, releasedAt: null },
          _count: { _all: true },
        }),
        db.learningCohortMember.groupBy({
          by: ['cohortId'],
          where: { cohortId: { in: cohortIds }, releasedAt: null },
          _count: { _all: true },
        }),
      ])
    : [[], []]
  const countByCohort = new Map<string, number>()
  for (const row of waitingCounts) {
    if (row.cohortId) countByCohort.set(row.cohortId, (countByCohort.get(row.cohortId) || 0) + row._count._all)
  }
  const memberCountByCohort = new Map(memberCounts.map(row => [row.cohortId, row._count._all]))

  for (const p of readyPrograms) {
    const rev = Number(p.learningPlan?.revision ?? 1)
    const matching = cohorts
      .filter((c) => c.programId === p.id && c.planRevision === rev)
      .sort((a, b) => {
        const pa = COHORT_READINESS_PRIORITY[a.status] || 0
        const pb = COHORT_READINESS_PRIORITY[b.status] || 0
        if (pb !== pa) return pb - pa
        const ta = a.scheduledStartAt ? a.scheduledStartAt.getTime() : Number.MAX_SAFE_INTEGER
        const tb = b.scheduledStartAt ? b.scheduledStartAt.getTime() : Number.MAX_SAFE_INTEGER
        if (ta !== tb) return ta - tb
        return a.createdAt.getTime() - b.createdAt.getTime()
      })
    const best = matching[0] || null
    const maxSeats = best && typeof best.maximumStudents === 'number' ? best.maximumStudents : null
    // The cohort with an approved schedule is informational: its roster is
    // closed to new additions. Seats refer only to a collecting waiting cohort.
    const intake = p.learningPlan?.deferredEnrollmentEnabled === true
      ? matching.find(c => c.status === 'COLLECTING' && !memberCountByCohort.get(c.id) &&
        (c.maximumStudents == null || (countByCohort.get(c.id) ?? 0) < c.maximumStudents))
      : undefined
    const availableSeats = typeof intake?.maximumStudents === 'number'
      ? intake.maximumStudents - (countByCohort.get(intake.id) ?? 0)
      : null
    const hasApprovedSchedule = Boolean(best && best.status === 'SCHEDULE_APPROVED' && best.scheduledStartAt)
    map.set(p.id, {
      planReady: true,
      hasSupervisor: true,
      teachingMode: p.learningPlan?.teachingMode || null,
      cohortReady: hasApprovedSchedule,
      cohortStatus: best?.status ?? null,
      scheduledStartAt: hasApprovedSchedule && best?.scheduledStartAt ? best.scheduledStartAt.toISOString() : null,
      maximumStudents: maxSeats,
      availableSeats,
    })
  }
  return map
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
          learningPlan: { select: { status: true, teachingMode: true, deferredEnrollmentEnabled: true, supervisorId: true, revision: true } },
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
            learningPlan: { select: { status: true, teachingMode: true, deferredEnrollmentEnabled: true, progressiveMaterialsEnabled: true, supervisorId: true, revision: true } },
            _count: { select: { units: { where: { cohortCurriculumVersionId: null } } } },
          },
        })
      : await db.program.findMany({
          where: programWhere,
          orderBy: [{ category: 'asc' }, { order: 'asc' }, { titleAr: 'asc' }],
          include: {
            learningPlan: { select: { status: true, teachingMode: true, deferredEnrollmentEnabled: true, progressiveMaterialsEnabled: true, supervisorId: true, revision: true } },
            units: { where: { cohortCurriculumVersionId: null }, orderBy: { order: 'asc' }, select: { id: true, order: true, title: true, sourceBookId: true } },
            books: { where: visibleStudyBooks(user?.id), orderBy: { createdAt: 'asc' }, select: { id: true, title: true, titleEn: true, semester: true, source: true } },
            assignments: { where: { status: 'PUBLISHED', cohortCurriculumVersionId: null }, orderBy: [{ semester: 'asc' }, { createdAt: 'asc' }], select: { id: true, programId: true, unitId: true, sourceKnowledgeIds: true, title: true, semester: true, points: true, status: true } },
            studyGuides: { where: { status: 'PUBLISHED', OR: [{ unitId: null }, { unit: { is: { cohortCurriculumVersionId: null } } }] }, orderBy: [{ semester: 'asc' }, { updatedAt: 'desc' }], select: { id: true, programId: true, unitId: true, sourceKnowledgeIds: true, sections: true, title: true, semester: true, overview: true } },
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

    const humanTrackStatusMap = await loadHumanTrackStatusMap(programs)

    let enrolledProgramIds: string[] = []
    const legacyBookProgramIds = new Set<string>()
    const activatedStudyProgramIds = new Set<string>()
    const traditionalLegacyProgramIds = new Set<string>()
    if (user) {
      const enrolls = await db.enrollment.findMany({
        where: { userId: user.id },
        select: {
          programId: true,
          status: true,
          studyMode: true,
          legacyBookAccess: true,
          _count: { select: { cohortMemberships: true } },
          cohortMemberships: {
            where: { releasedAt: null, cohort: { activatedAt: { not: null }, status: { not: 'CANCELLED' } } },
            select: { cohort: { select: { programId: true } } },
          },
        },
      })
      enrolledProgramIds = enrolls.map((e) => e.programId)
      for (const enrollment of enrolls) {
        if (enrollment.legacyBookAccess && canReadEnrollmentStudy(enrollment)) legacyBookProgramIds.add(enrollment.programId)
        if (canReadEnrollmentStudy(enrollment) && enrollment.studyMode == null && enrollment._count.cohortMemberships === 0) traditionalLegacyProgramIds.add(enrollment.programId)
        if (
          canReadEnrollmentStudy(enrollment) &&
          (enrollment.studyMode === 'AI_SELF_STUDY' ||
            enrollment.cohortMemberships.some((membership) => membership.cohort.programId === enrollment.programId))
        ) {
          activatedStudyProgramIds.add(enrollment.programId)
        }
      }
    }

    // The catalogue carries common programme content only. For a progressive
    // student view, use the same release check as the actual study and assignment routes.
    const progressiveRows = !liteOnly && user?.role === 'STUDENT'
      ? programs.filter(p => p.learningPlan?.progressiveMaterialsEnabled && activatedStudyProgramIds.has(p.id))
      : []
    const [readableAssignments, readableGuides] = user?.role === 'STUDENT' && progressiveRows.length
      ? await Promise.all([
          readableProgressiveAssignments(db, user.id, progressiveRows.flatMap(p => 'assignments' in p ? p.assignments : [])),
          readableProgressiveGuides(db, user.id, progressiveRows.flatMap(p => 'studyGuides' in p ? p.studyGuides : [])),
        ])
      : [new Set<string>(), new Set<string>()]

    const enrichedForVersion = programs.map((p) => ({
      ...p,
      humanTrackStatus: humanTrackStatusMap.get(p.id) || null,
    }))
    const catalogVersion = buildCatalogVersion(enrichedForVersion as any[])

    const payload = {
      catalogVersion,
      programs: programs.map((p) => {
        const row = p as any
        // Keep the public catalogue and traditional programme previews intact.
        // Deferred/progressive study details require a released, active cohort
        // membership (or an explicit active AI self-study enrollment, whose books
        // are independently filtered by visibleStudyBooks) or authorized staff.
        const restrictedStudy = Boolean(row.learningPlan?.deferredEnrollmentEnabled || row.learningPlan?.progressiveMaterialsEnabled)
        const canSeeStudyDetails = !restrictedStudy || user?.role === 'ADMIN'
          || (user?.role === 'SUPERVISOR' && user.id === row.learningPlan?.supervisorId)
          || (user?.role === 'STUDENT' && (activatedStudyProgramIds.has(row.id) ||
            (!row.learningPlan?.progressiveMaterialsEnabled && traditionalLegacyProgramIds.has(row.id))))
        const legacyScopedStudy = user?.role === 'STUDENT' && row.learningPlan?.progressiveMaterialsEnabled &&
          traditionalLegacyProgramIds.has(row.id) && legacyBookProgramIds.has(row.id)
        const canSeeBooks = canSeeStudyDetails || (row.learningPlan?.progressiveMaterialsEnabled && legacyBookProgramIds.has(row.id))
        const books = canSeeBooks && Array.isArray(row.books) ? row.books : []
        const bookIds = new Set(books.map((book: any) => book.id))
        // A traditional enrollment present at the snapshot can see its proven
        // units without gaining a later cohort's unpublished material.
        const units = (Array.isArray(row.units) ? (canSeeStudyDetails ? (user?.role === 'STUDENT' && row.learningPlan?.progressiveMaterialsEnabled
          ? row.units.filter((unit: any) => bookIds.has(unit.sourceBookId)) : row.units) :
          legacyScopedStudy ? row.units.filter((unit: any) => bookIds.has(unit.sourceBookId)) : []) : [])
          .map(({ id, order, title }: any) => ({ id, order, title }))
        const restrictSources = user?.role === 'STUDENT' && row.learningPlan?.progressiveMaterialsEnabled
        const assignments = (canSeeStudyDetails && Array.isArray(row.assignments) ? row.assignments : [])
          .filter(({ id }) => !restrictSources || readableAssignments.has(id))
          .map(({ id, title, semester, points, status }) => ({ id, title, semester, points, status }))
        const studyGuides = (canSeeStudyDetails && Array.isArray(row.studyGuides) ? row.studyGuides : [])
          .filter(({ id }) => !restrictSources || readableGuides.has(id))
          .map(({ id, title, semester, overview }) => ({ id, title, semester, overview }))
        const programExams = canSeeStudyDetails && Array.isArray(row.programExams) ? row.programExams : []
        const flow = getServiceFlow(row.slug)
        const isStudyProgram = flow ? flow.isStudyProgram : row.category !== 'SERVICE'
        const parsedAdmissionRules = parseAdmissionRules(row.admissionRules)
        const admissionRules = parsedAdmissionRules
          ? resolveRules(row.category, parsedAdmissionRules, isStudyProgram)
          : (buildServiceAdmissionDefaults(flow) || resolveRules(row.category, parsedAdmissionRules, isStudyProgram))
        const humanTrackStatus = isStudyProgram
          ? (humanTrackStatusMap.get(row.id) || {
              planReady: false,
              hasSupervisor: Boolean(row.learningPlan?.supervisorId),
              teachingMode: null,
              cohortReady: false,
              cohortStatus: null,
              scheduledStartAt: null,
              maximumStudents: null,
              availableSeats: null,
            })
          : null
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
          researchIntakeOpen: row.slug === ACADEMIC_RESEARCHER_SLUG ? isAcademicResearchIntakeOpen(row) : null,
          ...(isStudyProgram && row.learningPlan?.deferredEnrollmentEnabled ? { deferredStudy: true } : {}),
          ...(isStudyProgram ? { humanTrackStatus } : {}),
          categoryLabel: PROGRAM_CATEGORY_AR[row.category] || row.category,
          specialty: programSpecialtyLabel(row),
          hours: row.hours,
          price: row.price,
          icon: row.icon,
          features: safeParseProgramFeatures(row.features),
          unitsCount: canSeeStudyDetails && liteOnly ? Number(row._count?.units || 0) : units.length,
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
