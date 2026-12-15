import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { db } from '@/lib/db'
import { getCurrentUser, requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { clearAdmissionAiReviewCacheForProgram, resolveRules, type AdmissionRules } from '@/lib/admission-ai'
import { normalizeAcademicProfileOverride } from '@/lib/program-tracks'
import { clearPublicProgramsCache } from '@/lib/programs-public-cache'
import { compactChangeSummary, pickChangedFields } from '@/lib/program-rules-audit'
import { buildOfficialStudyAdmissionDefaults, buildServiceAdmissionDefaults, getServiceFlow } from '@/lib/service-flows'
import { ACADEMIC_RESEARCHER_SLUG, ensureAcademicResearcherProgram } from '@/lib/academic-research'
import { withTimedResponse, withTiming } from '@/lib/timing'

function isInternalQaProgram(p: { slug?: string | null; titleAr?: string | null; titleEn?: string | null }) {
  const slug = String(p.slug || '')
  const titleAr = String(p.titleAr || '')
  const titleEn = String(p.titleEn || '')
  return slug.startsWith('qa-full-journey-')
    || slug === 'launch-quality-diagnostic-program'
    || titleAr.startsWith('برنامج جودة رحلة كاملة QA')
    || titleEn.startsWith('QA Full Journey Program')
}

const PROGRAM_CATEGORIES = ['DIPLOMA', 'DOCTORATE', 'MASTERS', 'ACCREDITATION', 'INTL_CERT', 'SERVICE'] as const
const CREDENTIAL_TYPES = ['PROFESSIONAL_MASTER', 'PROFESSIONAL_DOCTORATE', 'DIPLOMA', 'PROFESSIONAL_CERTIFICATE', 'SERVICE'] as const

const programPatchSchema = z.object({
  titleAr: z.string().trim().min(1, 'اسم البرنامج العربي مطلوب').max(220).optional(),
  titleEn: z.string().trim().max(220).nullable().optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  category: z.enum(PROGRAM_CATEGORIES).optional(),
  icon: z.string().trim().max(80).optional(),
  features: z.array(z.string().trim().min(1).max(180)).max(12, 'الميزات بحد أقصى 12').optional(),
  active: z.boolean().optional(),
  sortOrder: z.coerce.number().int().min(0).max(100000).optional(),
  price: z.coerce.number().min(0, 'السعر يجب أن يكون صفراً أو أكثر').nullable().optional(),
  hours: z.coerce.number().int().min(1, 'الساعات يجب أن تكون أكبر من صفر').max(10000).optional(),
  maxStudyDays: z.coerce.number().int().min(1, 'المدة القصوى يجب أن تكون يومًا واحدًا على الأقل').max(3650).nullable().optional(),
  credentialType: z.enum(CREDENTIAL_TYPES).nullable().optional(),
  trademarkNotice: z.string().trim().max(1200).nullable().optional(),
  disclosureConsentText: z.string().trim().max(2000).nullable().optional(),
})

type ProgramPatchInput = z.infer<typeof programPatchSchema>

const bulkApplyPriceHoursSchema = z.object({
  category: z.enum(PROGRAM_CATEGORIES),
  price: z.coerce.number().int().min(0, 'السعر يجب أن يكون رقماً صحيحاً صفراً أو أكثر'),
  hours: z.coerce.number().int().min(1, 'الساعات يجب أن تكون أكبر من صفر').max(10000),
})

function normalizeFeaturesForDb(features?: string[]) {
  if (!features) return undefined
  return JSON.stringify(features.map((item) => item.trim()).filter(Boolean).slice(0, 12))
}

function baseSlugFromText(text: string, fallback: string) {
  const slug = String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70)
  return slug || fallback
}

async function uniqueProgramSlug(titleAr: string, titleEn: string | null | undefined, category: string) {
  const fallback = `${String(category || 'program').toLowerCase()}-${Date.now().toString(36)}`
  const base = baseSlugFromText(titleEn || titleAr, fallback)
  let candidate = base
  let i = 2
  while (await withTiming('db_program_rules_slug_exists', () => db.program.findUnique({ where: { slug: candidate }, select: { id: true } }))) {
    candidate = `${base}-${i}`
    i += 1
  }
  return candidate
}

const programCreateSchema = programPatchSchema.extend({
  titleAr: z.string().trim().min(1, 'اسم البرنامج العربي مطلوب').max(220),
  category: z.enum(PROGRAM_CATEGORIES),
})

function defaultCredentialType(category: string) {
  if (category === 'MASTERS') return 'PROFESSIONAL_MASTER'
  if (category === 'DOCTORATE') return 'PROFESSIONAL_DOCTORATE'
  if (category === 'DIPLOMA') return 'DIPLOMA'
  if (category === 'SERVICE') return 'SERVICE'
  return 'PROFESSIONAL_CERTIFICATE'
}

function parseProgramFeatures(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()).slice(0, 12)
  const text = String(raw || '').trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) return parsed.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()).slice(0, 12)
  } catch (error) {
    console.warn('Failed to parse program features JSON; falling back to delimited text.', error)
  }
  return text.split(/\r?\n|،|,/).map((item) => item.trim()).filter(Boolean).slice(0, 12)
}

function programSnapshot(program: any) {
  return {
    titleAr: program.titleAr,
    titleEn: program.titleEn,
    description: program.description,
    category: program.category,
    icon: program.icon,
    features: parseProgramFeatures(program.features),
    active: program.active,
    sortOrder: program.order,
    price: program.price,
    hours: program.hours,
    maxStudyDays: program.maxStudyDays ?? null,
    credentialType: program.credentialType || null,
    trademarkNotice: program.trademarkNotice || null,
    disclosureConsentText: program.disclosureConsentText || null,
    admissionRules: program.admissionRules || null,
  }
}

function revalidatePublicProgramSurfaces(slugs: Array<string | null | undefined> = []) {
  const paths = new Set(['/', '/programs', '/apply', '/accreditation', '/sitemap.xml'])
  slugs.map((slug) => String(slug || '').trim()).filter(Boolean).forEach((slug) => paths.add(`/programs/${slug}`))
  for (const path of paths) {
    try {
      revalidatePath(path)
    } catch (error) {
      console.warn('program revalidatePath failed:', path, error)
    }
  }
}

// GET  /api/admin/program-rules — قائمة البرامج بقواعد قبولها، بما فيها غير النشطة حتى يمكن إعادة تفعيلها
// PUT  /api/admin/program-rules — حفظ قواعد قبول مخصصة لبرنامج بعينه
// القواعد المخصصة يقرأها خبير القبول الذكي ويطبقها على كل طلب قبل زر الاعتماد
export async function GET() {
  return withTimedResponse(async () => {
  const user = await withTiming('db_program_rules_current_user', () => getCurrentUser())
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
  }
  await ensureAcademicResearcherProgram(db).catch(() => null)
  const programs = await withTiming('db_program_rules_programs', () => db.program.findMany({
    orderBy: [{ category: 'asc' }, { order: 'asc' }],
    select: {
      id: true,
      slug: true,
      titleAr: true,
      titleEn: true,
      category: true,
      hours: true,
      maxStudyDays: true,
      price: true,
      active: true,
      order: true,
      credentialType: true,
      _count: { select: { units: true } },
    },
  }))
  const customRows = await withTiming('db_program_rules_custom_ids', () => db.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Program" WHERE "admissionRules" IS NOT NULL`)
  const customIds = new Set(customRows.map((row) => row.id))
  const visiblePrograms = programs.filter((p) => !isInternalQaProgram(p))
  return NextResponse.json({
    programs: visiblePrograms.map((p) => ({
      ...p,
      sortOrder: p.order,
      custom: customIds.has(p.id),
    })),
  })
  })
}

export async function POST(req: NextRequest) {
  return withTimedResponse(async () => {
  try {
    const body = await req.json().catch(() => ({}))
    if (body?.action === 'renumber-units') {
      const admin = await withTiming('db_require_admin', () => requireAdmin())
      const programId = String(body?.programId || '').trim()
      if (!programId) return NextResponse.json({ error: 'معرّف البرنامج مطلوب' }, { status: 400 })

      const program = await withTiming('db_program_rules_renumber_program', () => db.program.findUnique({
        where: { id: programId },
        select: { id: true, titleAr: true, units: { select: { id: true, order: true, semester: true }, orderBy: [{ semester: 'asc' }, { order: 'asc' }, { id: 'asc' }] } },
      }))
      if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })

      const bySemester = new Map<number, typeof program.units>()
      for (const unit of program.units) {
        const list = bySemester.get(unit.semester) || []
        list.push(unit)
        bySemester.set(unit.semester, list)
      }
      const changes = [...bySemester.entries()].flatMap(([semester, units]) =>
        units.map((unit, index) => ({ id: unit.id, semester, from: unit.order, to: index + 1 })).filter((change) => change.from !== change.to),
      )
      if (changes.length) {
        await withTiming('db_program_rules_renumber_transaction', () => db.$transaction(changes.map((change) => db.unit.update({ where: { id: change.id }, data: { order: change.to } }))))
      }
      await withTiming('db_program_rules_renumber_audit', () => db.auditLog.create({
        data: {
          actorId: admin.id,
          actorName: admin.name,
          action: 'PROGRAM_UNITS_RENUMBERED',
          entity: 'Program',
          entityId: program.id,
          details: JSON.stringify({ titleAr: program.titleAr, changes }),
        },
      }))
      return NextResponse.json({ ok: true, changed: changes.length, changes })
    }

    const user = await withTiming('db_program_rules_current_user', () => getCurrentUser())
    if (!user || user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }

    const payload = programCreateSchema.parse(body.program || body)
    const lastProgram = await withTiming('db_program_rules_last_order', () => db.program.findFirst({ orderBy: { order: 'desc' }, select: { order: true } }))
    const sortOrder = payload.sortOrder ?? Number(lastProgram?.order || 0) + 10
    const slug = await uniqueProgramSlug(payload.titleAr, payload.titleEn, payload.category)
    const saved = await withTiming('db_program_rules_program_create', () => db.program.create({
      data: {
        slug,
        titleAr: payload.titleAr,
        titleEn: payload.titleEn || null,
        description: payload.description || '',
        category: payload.category,
        hours: payload.hours === undefined ? 1 : Number(payload.hours),
        price: payload.price === undefined ? null : payload.price === null ? null : Number(payload.price),
        icon: payload.icon || 'graduation-cap',
        features: normalizeFeaturesForDb(payload.features) || '[]',
        active: payload.active ?? false,
        order: sortOrder,
        credentialType: payload.credentialType || defaultCredentialType(payload.category),
        trademarkNotice: payload.trademarkNotice || null,
        disclosureConsentText: payload.disclosureConsentText || null,
      },
    }))

    clearPublicProgramsCache()
    revalidatePublicProgramSurfaces([saved.slug])
    await withTiming('db_audit_program_rules_create', () => audit(user, 'PROGRAM_CREATED', 'Program', saved.id, `أنشأ برنامجاً جديداً من محرر قواعد القبول: ${saved.titleAr} — slug: ${saved.slug} — الحالة: ${saved.active ? 'منشور' : 'مسودة غير منشورة'}`))

    const flow = getServiceFlow(saved.slug)
    const isStudyProgram = flow ? flow.isStudyProgram : saved.category !== 'SERVICE'
    return NextResponse.json({
      ok: true,
      program: programSnapshot(saved),
      item: {
        ...saved,
        features: parseProgramFeatures(saved.features),
        sortOrder: saved.order,
        program: programSnapshot(saved),
        rules: buildServiceAdmissionDefaults(flow) || (isStudyProgram ? buildOfficialStudyAdmissionDefaults(saved) : resolveRules(saved.category, saved.admissionRules, isStudyProgram)),
        custom: false,
      },
    }, { status: 201 })
  } catch (e: any) {
    console.error('program create error:', e)
    return NextResponse.json({ error: e?.message || 'تعذر إنشاء البرنامج' }, { status: 500 })
  }
  })
}

export async function PATCH(req: NextRequest) {
  return withTimedResponse(async () => {
  try {
    const user = await withTiming('db_program_rules_current_user', () => getCurrentUser())
    if (!user || user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }

    const body = await req.json().catch(() => ({}))
    const action = String(body.action || '')
    if (action !== 'APPLY_CATEGORY_PRICE_HOURS') {
      return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })
    }

    const payload = bulkApplyPriceHoursSchema.parse(body)
    const programs = await withTiming('db_program_rules_bulk_programs', () => db.program.findMany({
      where: { category: payload.category, active: true },
      orderBy: [{ order: 'asc' }, { titleAr: 'asc' }],
      select: { id: true, slug: true, titleAr: true, titleEn: true, category: true, price: true, hours: true },
    }))
    const visiblePrograms = programs.filter((p) => !isInternalQaProgram(p))
    if (!visiblePrograms.length) {
      return NextResponse.json({ error: 'لا توجد برامج منشورة ضمن هذا التصنيف' }, { status: 404 })
    }

    const ids = visiblePrograms.map((p) => p.id)
    await withTiming('db_program_rules_bulk_update_many', () => db.program.updateMany({
      where: { id: { in: ids } },
      data: { price: payload.price, hours: payload.hours },
    }))
    clearPublicProgramsCache()
    revalidatePublicProgramSurfaces(visiblePrograms.map((p) => p.slug))

    const changedSummary = visiblePrograms
      .map((p) => `${p.titleAr}: السعر ${p.price ?? 'فارغ'} ← ${payload.price}، الساعات ${p.hours ?? 'فارغ'} ← ${payload.hours}`)
      .join('؛ ')
    await withTiming('db_audit_program_rules_bulk_apply', () => audit(user, 'PROGRAM_CATEGORY_PRICE_HOURS_APPLIED', 'Program', payload.category, `تطبيق السعر/الساعات على تصنيف ${payload.category}: ${changedSummary}`))

    return NextResponse.json({
      ok: true,
      count: visiblePrograms.length,
      programs: visiblePrograms.map((p) => ({ id: p.id, titleAr: p.titleAr, titleEn: p.titleEn, oldPrice: p.price, oldHours: p.hours })),
      price: payload.price,
      hours: payload.hours,
    })
  } catch (e: any) {
    console.error('program-rules bulk apply error:', e)
    return NextResponse.json({ error: e?.message || 'تعذر تطبيق السعر والساعات على التصنيف' }, { status: 500 })
  }
  })
}

export async function PUT(req: NextRequest) {
  return withTimedResponse(async () => {
  try {
    const user = await withTiming('db_program_rules_current_user', () => getCurrentUser())
    if (!user || user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    const body = await req.json().catch(() => ({}))
    const { programId } = body as { programId?: string }
    const rules = body.rules === undefined ? undefined : body.rules as (AdmissionRules & { reset?: boolean }) | undefined
    const programPatchRaw = body.programPatch || body.program || null
    const programPatch: ProgramPatchInput | null = programPatchRaw ? programPatchSchema.parse(programPatchRaw) : null
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })

    const program = await withTiming('db_program_rules_program', () => db.program.findUnique({
      where: { id: programId },
      select: {
        id: true,
        slug: true,
        titleAr: true,
        titleEn: true,
        description: true,
        category: true,
        hours: true,
        maxStudyDays: true,
        price: true,
        icon: true,
        features: true,
        active: true,
        order: true,
        credentialType: true,
        trademarkNotice: true,
        disclosureConsentText: true,
        admissionRules: true,
        _count: { select: { units: true } },
      },
    }))
    if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })
    const flow = getServiceFlow(program.slug)
    const isStudyProgram = flow ? flow.isStudyProgram : program.category !== 'SERVICE'

    // reset=true يعيد القواعد الافتراضية (يمسح التخصيص)
    if (rules?.reset) {
      await withTiming('db_program_rules_reset_update', () => db.program.update({ where: { id: programId }, data: { admissionRules: Prisma.DbNull, ...(program.slug === ACADEMIC_RESEARCHER_SLUG ? { registrationStatus: 'CLOSED' } : {}) } }))
      clearPublicProgramsCache()
      revalidatePublicProgramSurfaces([program.slug])
      const invalidated = await withTiming('db_program_rules_reset_cache_clear', () => clearAdmissionAiReviewCacheForProgram(programId))
      await withTiming('db_audit_program_rules_reset', () => audit(user, 'PROGRAM_RULES_RESET', 'Program', programId, `أعاد الإدارة قواعد قبول «${program.titleAr}» للافتراضية — أُبطلت مراجعات قبول ذكية: ${invalidated.count}`))
      return NextResponse.json({ ok: true, rules: buildServiceAdmissionDefaults(flow) || (isStudyProgram ? buildOfficialStudyAdmissionDefaults(program) : resolveRules(program.category, null, isStudyProgram)), custom: false, invalidatedAdmissionAiReviews: invalidated.count })
    }

    if (rules && Object.keys(rules).length === 0 && program.admissionRules) {
      return NextResponse.json({ error: 'رفض الحفظ: لا يمكن استبدال قواعد مخصصة موجودة بقواعد فارغة قبل تحميل تفاصيل البرنامج.' }, { status: 400 })
    }

    const before = programSnapshot(program)
    const data: Prisma.ProgramUpdateInput = {}
    let clean: AdmissionRules | null = null

    // تنقية القواعد الواردة، مع الحفاظ على القواعد القديمة إذا لم تُرسل rules في الطلب.
    if (rules) {
      const EDU = ['HIGH_SCHOOL', 'BACHELOR', 'MASTER', 'NONE']
      const r: AdmissionRules = rules || {}
      clean = {}
      if (r.minEducation && EDU.includes(r.minEducation)) clean.minEducation = r.minEducation
      if (typeof r.requireMasterForDoctorate === 'boolean') clean.requireMasterForDoctorate = r.requireMasterForDoctorate
      if (typeof r.allowExperienceEquivalency === 'boolean') clean.allowExperienceEquivalency = r.allowExperienceEquivalency
      if (Number.isFinite(Number(r.minYearsExperience))) clean.minYearsExperience = Math.max(0, Math.min(40, Math.round(Number(r.minYearsExperience))))
      if (Array.isArray(r.requiredDocuments)) clean.requiredDocuments = r.requiredDocuments.filter((d) => typeof d === 'string' && d.length <= 40).slice(0, 10)
      if (Array.isArray((r as any).customDocuments)) {
        clean.customDocuments = (r as any).customDocuments
          .filter((d: any) => d && typeof d.type === 'string' && typeof d.label === 'string' && d.type.trim() && d.label.trim())
          .map((d: any) => ({ type: d.type.trim().slice(0, 40), label: d.label.trim().slice(0, 120) }))
          .slice(0, 10)
      }
      if (Number.isFinite(Number(r.minAge))) clean.minAge = Math.max(12, Math.min(80, Math.round(Number(r.minAge))))
      if (typeof r.customRules === 'string') clean.customRules = r.customRules.slice(0, 3000)
      if (typeof r.displayNote === 'string') clean.displayNote = r.displayNote.slice(0, 600)
      if (r.peerReviewFeeUsd !== undefined && r.peerReviewFeeUsd !== null && Number.isFinite(Number(r.peerReviewFeeUsd))) {
        clean.peerReviewFeeUsd = Math.max(0, Math.min(100000, Math.round(Number(r.peerReviewFeeUsd) * 100) / 100))
      }
      if (r.fastTrackReviewFeeUsd !== undefined && r.fastTrackReviewFeeUsd !== null && Number.isFinite(Number(r.fastTrackReviewFeeUsd))) {
        clean.fastTrackReviewFeeUsd = Math.max(0, Math.min(100000, Math.round(Number(r.fastTrackReviewFeeUsd) * 100) / 100))
      }
      if (r.standardReviewDays !== undefined && r.standardReviewDays !== null && Number.isFinite(Number(r.standardReviewDays))) {
        clean.standardReviewDays = Math.max(2, Math.min(90, Math.round(Number(r.standardReviewDays))))
      }
      if (r.fastTrackReviewDays !== undefined && r.fastTrackReviewDays !== null && Number.isFinite(Number(r.fastTrackReviewDays))) {
        clean.fastTrackReviewDays = Math.max(1, Math.min(30, Math.round(Number(r.fastTrackReviewDays))))
      }
      if (r.annualValidityMonths !== undefined && r.annualValidityMonths !== null && Number.isFinite(Number(r.annualValidityMonths))) {
        clean.annualValidityMonths = Math.max(1, Math.min(60, Math.round(Number(r.annualValidityMonths))))
      }
      if (r.minReviewersForPublish !== undefined && r.minReviewersForPublish !== null && Number.isFinite(Number(r.minReviewersForPublish))) {
        clean.minReviewersForPublish = Math.max(1, Math.min(5, Math.round(Number(r.minReviewersForPublish))))
      }
      if (r.renewalFeeUsd !== undefined && r.renewalFeeUsd !== null && Number.isFinite(Number(r.renewalFeeUsd))) {
        clean.renewalFeeUsd = Math.max(0, Math.min(100000, Math.round(Number(r.renewalFeeUsd) * 100) / 100))
      }
      if (r.reviewAcceptanceThreshold !== undefined && r.reviewAcceptanceThreshold !== null && Number.isFinite(Number(r.reviewAcceptanceThreshold))) {
        clean.reviewAcceptanceThreshold = Math.max(5, Math.min(50, Math.round(Number(r.reviewAcceptanceThreshold))))
      }
      if (program.slug === ACADEMIC_RESEARCHER_SLUG) {
        const previous = resolveRules(program.category, program.admissionRules, false)
        if (typeof r.researchIntakeApproved === 'boolean') {
          clean.researchIntakeApproved = r.researchIntakeApproved
          data.registrationStatus = r.researchIntakeApproved ? 'OPEN' : 'CLOSED'
        } else if (previous.researchIntakeApproved === true) {
          clean.researchIntakeApproved = true
        }
      }
      const academicProfile = normalizeAcademicProfileOverride(r.academicProfile)
      if (academicProfile) clean.academicProfile = academicProfile
      data.admissionRules = JSON.parse(JSON.stringify(clean))
    }

    if (programPatch) {
      if (programPatch.titleAr !== undefined) data.titleAr = programPatch.titleAr
      if (programPatch.titleEn !== undefined) data.titleEn = programPatch.titleEn || null
      if (programPatch.description !== undefined) data.description = programPatch.description || ''
      if (programPatch.category !== undefined) data.category = programPatch.category as any
      if (programPatch.icon !== undefined) data.icon = programPatch.icon || 'graduation-cap'
      if (programPatch.features !== undefined) data.features = normalizeFeaturesForDb(programPatch.features)
      if (programPatch.active !== undefined) data.active = programPatch.active
      if (programPatch.sortOrder !== undefined) data.order = programPatch.sortOrder
      if (programPatch.price !== undefined) data.price = programPatch.price === null ? null : Number(programPatch.price)
      if (programPatch.hours !== undefined) data.hours = Number(programPatch.hours)
      if (programPatch.maxStudyDays !== undefined) data.maxStudyDays = programPatch.maxStudyDays === null ? null : Number(programPatch.maxStudyDays)
      if (programPatch.credentialType !== undefined) data.credentialType = programPatch.credentialType || null
      if (programPatch.trademarkNotice !== undefined) data.trademarkNotice = programPatch.trademarkNotice || null
      if (programPatch.disclosureConsentText !== undefined) data.disclosureConsentText = programPatch.disclosureConsentText || null
    }

    if (!Object.keys(data).length) {
      return NextResponse.json({ error: 'لا توجد بيانات للحفظ' }, { status: 400 })
    }

    const saved = await withTiming('db_program_rules_update', () => db.program.update({ where: { id: programId }, data }))
    clearPublicProgramsCache()
    revalidatePublicProgramSurfaces([program.slug, saved.slug])
    const invalidated = await withTiming('db_program_rules_cache_clear', () => clearAdmissionAiReviewCacheForProgram(programId))
    const after = programSnapshot(saved)
    const changes = pickChangedFields(before, after)
    await withTiming('db_audit_program_rules_save', () => audit(user, 'PROGRAM_RULES_SAVED', 'Program', programId, `حفظ محرر البرنامج «${saved.titleAr}» — ${compactChangeSummary(changes)} — أُبطلت مراجعات قبول ذكية: ${invalidated.count}`))
    const savedFlow = getServiceFlow(saved.slug)
    const savedIsStudyProgram = savedFlow ? savedFlow.isStudyProgram : saved.category !== 'SERVICE'
    return NextResponse.json({
      ok: true,
      program: programSnapshot(saved),
      rules: resolveRules(saved.category, saved.admissionRules, savedIsStudyProgram),
      custom: !!saved.admissionRules,
      invalidatedAdmissionAiReviews: invalidated.count,
    })
  } catch (e: any) {
    console.error('program-rules error:', e)
    return NextResponse.json({ error: e?.message || 'تعذر حفظ القواعد' }, { status: 500 })
  }
  })
}
