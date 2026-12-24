import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { getServiceFlow } from '@/lib/service-flows'
import { textAiDiagnostics } from '@/lib/text-ai'
import { getProgramKnowledgeItems } from '@/lib/knowledge-bank'
import { cohortRefundBlockedUsers, eligibleAiSelfStudyAdmissions, eligibleWaitingAdmissions } from '@/lib/learning-waiting-registration'
import { isHumanLecturerAdmission, STUDENT_STUDY_MODES } from '@/lib/study-mode-choice'

const READINESS_STATUSES = new Set(['NEEDS_PREPARATION', 'IN_PREPARATION', 'READY_FOR_REVIEW', 'APPROVED'])
const REGISTRATION_STATUSES = new Set(['OPEN', 'CLOSED'])
const ACTIVE_ADMISSION_STATUSES = new Set([
  'AWAITING_FEE',
  'UNDER_REVIEW',
  'DOCUMENTS_NEED_REPLACEMENT',
  'AWAITING_TUITION',
  'SUPERVISOR_ASSIGNED',
  'THESIS',
  'SCHEDULED',
  'RESULT_APPROVED',
  'CERTIFIED',
  'PENDING',
])

function cleanText(value: unknown, max = 1000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max) || null
}

function isCurriculumProgram(program: { slug?: string | null; category?: string | null }) {
  const flow = getServiceFlow(program.slug || undefined)
  if (flow && flow.isStudyProgram === false) return false
  if (program.category === 'SERVICE') return false
  return true
}

function safeJsonHasRules(value: any) {
  if (!value) return false
  const rules = typeof value === 'string' ? (() => { try { return JSON.parse(value) } catch { return null } })() : value
  if (!rules || typeof rules !== 'object') return false
  return Boolean(
    rules.displayNote || rules.customRules || rules.minEducation ||
    (Array.isArray(rules.requiredDocuments) && rules.requiredDocuments.length > 0) ||
    rules.requireMasterForDoctorate != null || rules.allowExperienceEquivalency != null
  )
}

function hasUnitObjectives(objectives?: string | null) {
  if (!objectives) return false
  try {
    const parsed = JSON.parse(objectives)
    return Array.isArray(parsed) && parsed.some((x) => String(x || '').trim().length > 6)
  } catch {
    return String(objectives || '').trim().length > 10
  }
}

function readableTextLength(value?: string | null) {
  return String(value || '').replace(/\s+/g, ' ').trim().length
}

function bookReadStatusLabel(status?: string | null) {
  switch (String(status || '').toUpperCase()) {
    case 'TEXT_EXTRACTED': return 'نص مستخرج من الرابط'
    case 'FILE_EXTRACTED': return 'نص مستخرج من الملف'
    case 'SEARCH_LINK_ONLY': return 'رابط فقط بدون قراءة كاملة'
    case 'FAILED': return 'فشل استخراج النص'
    case 'UNSUPPORTED': return 'نوع غير مدعوم'
    default: return 'لم تبدأ القراءة'
  }
}

function aiModelForProvider(diag: any, provider?: string | null) {
  const p = String(provider || '').toUpperCase()
  if (p === 'GEMINI') return diag?.geminiModel || 'gemini-auto'
  if (p === 'OPENAI') return diag?.openaiModel || 'openai-auto'
  if (p === 'ANTHROPIC') return diag?.anthropicModel || 'anthropic-auto'
  if (p === 'ZAI') return diag?.zaiModel || 'zai-auto'
  if (p === 'GROQ') return diag?.groqModel || 'groq-auto'
  if (p === 'OPENROUTER') return diag?.openrouterModel || 'openrouter-auto'
  if (p === 'DEEPINFRA') return diag?.deepinfraModel || 'deepinfra-auto'
  if (p === 'TOGETHER') return diag?.togetherModel || 'together-auto'
  if (p === 'UNOROUTER') return diag?.unorouterModel || 'unorouter-auto'
  if (p === 'RELAYROUTER') return diag?.relayrouterModel || 'relayrouter-auto'
  if (p === 'TOPTOOLS') return diag?.topToolsModel || 'top-tools-ai'
  if (p === 'OPENAI_COMPAT') return diag?.openaiCompatModel || 'openai-compatible-auto'
  return 'غير محدد'
}

function curriculumGenerationAudit(note?: string | null) {
  if (!note) return null
  try {
    const parsed = JSON.parse(note)
    if (parsed?.kind !== 'CURRICULUM_GENERATION_AUDIT') return null
    return parsed
  } catch {
    return null
  }
}

function objectArray<T extends Record<string, any> = Record<string, any>>(value: unknown): T[] {
  return Array.isArray(value)
    ? value.filter((item): item is T => !!item && typeof item === 'object' && !Array.isArray(item))
    : []
}

function daysFromNow(days: number) {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return d
}

async function buildProgramReadiness(programId: string, aiDiag?: any) {
  const [program, upcomingCohorts] = await Promise.all([
    db.program.findUnique({
      where: { id: programId },
      include: {
        books: {
          select: {
            id: true,
            title: true,
            semester: true,
            textContent: true,
            linkReadStatus: true,
            linkReadNote: true,
            readingDepth: true,
            levelPolicy: true,
            assessmentOrientation: true,
          },
        },
        units: { select: { id: true, objectives: true, exam: { select: { id: true } } } },
        assignments: { select: { id: true, status: true } },
        programExams: { select: { id: true, status: true, _count: { select: { questions: true } } } },
        learningPlan: {
          select: {
            status: true,
            teachingMode: true,
            deferredEnrollmentEnabled: true,
            supervisorId: true,
            revision: true,
            supervisor: { select: { name: true, role: true, status: true } },
          },
        },
        admissions: {
          select: {
            id: true,
            userId: true,
            status: true,
            approvedAt: true,
            studyModeChoice: true,
            deferredStudyProgramId: true,
            programId: true,
            user: { select: { role: true, status: true } },
          },
        },
        enrollments: {
          select: {
            id: true,
            userId: true,
            status: true,
            studyMode: true,
            admissionId: true,
            academicStartedAt: true,
            cohortMemberships: {
              where: { releasedAt: null, cohort: { status: { not: 'CANCELLED' } } },
              select: { id: true },
            },
          },
        },
        _count: { select: { enrollments: true, admissions: true } },
      },
    }),
    db.learningCohort?.findMany
      ? db.learningCohort.findMany({
          where: { programId, activatedAt: null, status: { not: 'CANCELLED' } },
          select: {
            id: true,
            status: true,
            planRevision: true,
            maximumStudents: true,
            minimumStudents: true,
            scheduledStartAt: true,
            members: {
              where: { releasedAt: null },
              select: { enrollmentId: true },
            },
            waitingRegistrations: {
              where: { activatedAt: null, releasedAt: null },
              select: { admissionId: true },
            },
          },
        })
      : Promise.resolve([]),
  ])
  if (!program) return null
  if (!isCurriculumProgram(program)) return null

  const semestersCount = Math.max(1, Number(program.semestersCount || 2))
  const booksBySemester = Array.from({ length: semestersCount }, (_, i) => i + 1).map((semester) => ({
    semester,
    count: program.books.filter((b) => b.semester == null || Number(b.semester || 0) <= 0 || Number(b.semester) === semester).length,
  }))
  const [storedKnowledgeItems, usableRows] = await Promise.all([
    db.bookKnowledgeItem.count({ where: { programId } }),
    getProgramKnowledgeItems(programId),
  ])
  const knowledgeItems = usableRows.length
  const usableByBook = new Map<string, number>()
  for (const { bookId } of usableRows) if (bookId) usableByBook.set(bookId, (usableByBook.get(bookId) ?? 0) + 1)
  const readableBooks = program.books.filter((book) => readableTextLength(book.textContent) >= 800).length
  const analyzedBooks = program.books.filter((book) => readableTextLength(book.textContent) >= 800 && usableByBook.has(book.id)).length
  const booksWithKnowledge = program.books.filter((book) => usableByBook.has(book.id)).length
  const totalExtractedTextChars = program.books.reduce((sum, book) => sum + readableTextLength(book.textContent), 0)
  const sourceReady = program.books.length > 0 && (readableBooks > 0 || knowledgeItems >= Math.max(3, program.books.length))
  const generationAudit = curriculumGenerationAudit(program.curriculumPreparationNote)
  const actualAi = generationAudit?.actualAi || null
  const selectedAiProvider = String(aiDiag?.selectedProvider || '').toUpperCase()
  const configuredProvider = aiDiag?.activeProvider || (selectedAiProvider && selectedAiProvider !== 'AUTO' ? selectedAiProvider : 'GEMINI')
  const configuredModel = aiModelForProvider(aiDiag, configuredProvider)
  const readyExams = program.programExams.filter((e) => e.status === 'READY' && e._count.questions > 0).length
  const publishedAssignments = program.assignments.filter((a) => a.status === 'PUBLISHED').length
  const unitExams = program.units.filter((u) => !!u.exam).length
  const assessments = readyExams + publishedAssignments + unitExams

  // Distinct per-student metrics separated cleanly into AI track vs Human track
  // without double-counting an admission and enrollment for the same student.
  const programAdmissions = Array.isArray(program.admissions) ? program.admissions : []
  const programEnrollments = Array.isArray(program.enrollments) ? program.enrollments : []
  const activeAdmissions = programAdmissions.filter((a) => ACTIVE_ADMISSION_STATUSES.has(a.status))
  const enrollmentByUser = new Map(programEnrollments.map((e) => [e.userId, e]))
  const humanAdmissions = activeAdmissions.filter((a) => isHumanLecturerAdmission(a))
  // Documented AI only: an empty choice awaiting clarification belongs to
  // neither track and must not inflate AI financial readiness.
  const aiAdmissions = activeAdmissions.filter((a) => a.studyModeChoice === STUDENT_STUDY_MODES.AI_SELF_STUDY)
  const clarificationAdmissions = activeAdmissions.filter((a) => !a.studyModeChoice && !isHumanLecturerAdmission(a))

  const humanUserIdsFromAdmissions = new Set(humanAdmissions.map((a) => a.userId).filter((v): v is string => Boolean(v)))
  const humanApplicantKeys = new Set<string>()
  const aiApplicantKeys = new Set<string>()
  const aiEnrolledKeys = new Set<string>()
  const humanEnrolledKeys = new Set<string>()

  for (const a of humanAdmissions) humanApplicantKeys.add(a.userId ? `u:${a.userId}` : `a:${a.id}`)
  for (const a of aiAdmissions) aiApplicantKeys.add(a.userId ? `u:${a.userId}` : `a:${a.id}`)

  for (const e of programEnrollments) {
    const key = `u:${e.userId}`
    const isActiveOrDone = ['ACTIVE', 'COMPLETED'].includes(e.status)
    const isHumanEnrollment =
      e.studyMode === STUDENT_STUDY_MODES.HUMAN_LECTURER ||
      (e.studyMode == null && (humanUserIdsFromAdmissions.has(e.userId) || (e.cohortMemberships?.length ?? 0) > 0))
    if (isHumanEnrollment) {
      humanApplicantKeys.add(key)
      if (isActiveOrDone) humanEnrolledKeys.add(key)
    } else {
      aiApplicantKeys.add(key)
      if (isActiveOrDone) aiEnrolledKeys.add(key)
    }
  }

  const awaitingHumanCandidates = humanAdmissions
    .filter((a): a is typeof a & { userId: string } => Boolean(a.userId && a.status === 'AWAITING_TUITION'))
    .map((a) => ({ admissionId: a.id, userId: a.userId, programId: program.id, approvedAt: a.approvedAt, user: a.user }))
  const awaitingAiCandidates = aiAdmissions
    .filter((a): a is typeof a & { userId: string } => Boolean(a.userId && a.status === 'AWAITING_TUITION'))
    .map((a) => ({ admissionId: a.id, userId: a.userId, programId: program.id }))

  const allAwaitingUserIds = Array.from(new Set([...awaitingHumanCandidates, ...awaitingAiCandidates].map((c) => c.userId)))
  const [eligibleHumanMap, eligibleAiMap, blockedUsers] = await Promise.all([
    awaitingHumanCandidates.length ? eligibleWaitingAdmissions(db, program.id, awaitingHumanCandidates) : new Map(),
    awaitingAiCandidates.length ? eligibleAiSelfStudyAdmissions(db, program.id, awaitingAiCandidates) : new Map(),
    allAwaitingUserIds.length ? cohortRefundBlockedUsers(db, program.id, allAwaitingUserIds) : new Set<string>(),
  ])

  const humanFinanciallyReadyKeys = new Set<string>(humanEnrolledKeys)
  const humanLaunchEligibleKeys = new Set<string>()
  for (const c of awaitingHumanCandidates) {
    if (blockedUsers.has(c.userId) || !eligibleHumanMap.has(c.admissionId)) continue
    const key = `u:${c.userId}`
    humanFinanciallyReadyKeys.add(key)
    const existingEnrollment = enrollmentByUser.get(c.userId)
    const alreadyEnrolled = Boolean(existingEnrollment && existingEnrollment.status !== 'WAITING_HUMAN_COHORT')
    if (c.approvedAt && !alreadyEnrolled && c.user?.role === 'STUDENT' && c.user?.status === 'ACTIVE') {
      humanLaunchEligibleKeys.add(key)
    }
  }

  const aiFinanciallyReadyKeys = new Set<string>(aiEnrolledKeys)
  for (const c of awaitingAiCandidates) {
    if (blockedUsers.has(c.userId) || !eligibleAiMap.has(c.admissionId)) continue
    aiFinanciallyReadyKeys.add(`u:${c.userId}`)
  }

  const plan = program.learningPlan
  const planReady = Boolean(
    plan &&
      plan.status === 'APPROVED' &&
      plan.teachingMode !== 'SELF_STUDY' &&
      plan.supervisorId &&
      plan.supervisor.role === 'SUPERVISOR' &&
      plan.supervisor.status === 'ACTIVE',
  )
  const matchingUpcomingCohorts = planReady && plan
    ? upcomingCohorts.filter((c) => c.planRevision === plan.revision)
    : []
  const cappedCohorts = matchingUpcomingCohorts.filter((c) => typeof c.maximumStudents === 'number')
  const availableSeats = cappedCohorts.length > 0
    ? cappedCohorts.reduce((sum, c) => sum + Math.max(0, Number(c.maximumStudents) - c.members.length - c.waitingRegistrations.length), 0)
    : null

  const clarificationKeys = new Set(clarificationAdmissions.map((a) => a.userId ? `u:${a.userId}` : `a:${a.id}`))
  const distinctTotalApplicants = new Set([...aiApplicantKeys, ...humanApplicantKeys, ...clarificationKeys]).size
  const demandCount = distinctTotalApplicants

  const checks = {
    description: String(program.description || '').trim().length >= 40,
    admissionRules: safeJsonHasRules(program.admissionRules),
    semesters: semestersCount > 0,
    booksPerSemester: booksBySemester.every((s) => s.count >= 1),
    sourcesReady: sourceReady,
    units: program.units.length > 0,
    unitObjectives: program.units.length > 0 && program.units.every((u) => hasUnitObjectives(u.objectives)),
    knowledge: knowledgeItems > 0,
    assessments: assessments > 0,
    manualApproval: !!program.academicApproved && program.academicReadinessStatus === 'APPROVED',
  }
  const missing = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k)
  const readyWithoutManualApproval = missing.filter((k) => k !== 'manualApproval').length === 0
  const isCurriculumReady = missing.length === 0

  return {
    id: program.id,
    slug: program.slug,
    titleAr: program.titleAr,
    titleEn: program.titleEn,
    category: program.category,
    demandCount,
    enrollments: program._count.enrollments,
    admissions: program._count.admissions,
    registrationStatus: program.registrationStatus,
    academicReadinessStatus: program.academicReadinessStatus,
    academicApproved: program.academicApproved,
    academicApprovedAt: program.academicApprovedAt,
    curriculumDueAt: program.curriculumDueAt,
    curriculumPreparationNote: program.curriculumPreparationNote,
    semestersCount,
    aiTrack: {
      applicantsCount: aiApplicantKeys.size,
      enrolledCount: aiEnrolledKeys.size,
      financiallyReadyCount: aiFinanciallyReadyKeys.size,
      hasDemand: aiApplicantKeys.size > 0,
    },
    clarificationTrack: {
      applicantsCount: clarificationKeys.size,
    },
    humanTrack: {
      applicantsCount: humanApplicantKeys.size,
      enrolledCount: humanEnrolledKeys.size,
      financiallyReadyCount: humanFinanciallyReadyKeys.size,
      launchEligibleCount: humanLaunchEligibleKeys.size,
      availableSeats,
      planStatus: plan?.status ?? 'NONE',
      teachingMode: plan?.teachingMode ?? null,
      deferredEnrollmentEnabled: Boolean(plan?.deferredEnrollmentEnabled),
      hasSupervisor: Boolean(plan?.supervisorId),
      supervisorName: plan?.supervisor?.name ?? null,
      planReady,
      upcomingCohortsCount: matchingUpcomingCohorts.length,
      hasDemand: humanApplicantKeys.size > 0 || Boolean(plan && plan.teachingMode !== 'SELF_STUDY'),
    },
    counts: {
      books: program.books.length,
      readableBooks,
      analyzedBooks,
      booksWithKnowledge,
      extractedTextChars: totalExtractedTextChars,
      units: program.units.length,
      unitsWithObjectives: program.units.filter((u) => hasUnitObjectives(u.objectives)).length,
      knowledgeItems,
      storedKnowledgeItems,
      exams: program.programExams.length + unitExams,
      readyExams,
      assignments: publishedAssignments,
      assessments,
    },
    targets: {
      books: semestersCount,
      units: Math.max(semestersCount * 4, 4),
      knowledgeItems: Math.max(program.books.length * 5, 1),
      assessments: 1,
    },
    booksBySemester,
    sourceReadiness: {
      ready: sourceReady,
      readableBooks,
      analyzedBooks,
      booksWithKnowledge,
      knowledgeItems,
      storedKnowledgeItems,
      extractedTextChars: totalExtractedTextChars,
      aiProvider: cleanText(actualAi?.provider, 80) || null,
      aiModel: cleanText(actualAi?.model, 160) || null,
      aiStage: cleanText(actualAi?.stage, 80) || null,
      aiGeneratedAt: cleanText(actualAi?.at || generationAudit?.generatedAt, 80) || null,
      aiTrace: objectArray(generationAudit?.executionTrace).map((trace) => ({
        stage: cleanText(trace.stage, 80),
        ok: trace.ok === true,
        provider: cleanText(trace.provider, 80),
        model: cleanText(trace.model, 160),
        at: cleanText(trace.at, 80),
        ms: Number(trace.ms || 0),
        bookTitle: cleanText(trace.bookTitle, 180),
        error: cleanText(trace.error, 500),
      })),
      generationMode: cleanText(generationAudit?.mode, 80) || null,
      generationSourceBooks: objectArray(generationAudit?.sourceBooks).map((book) => ({
        bookTitle: cleanText(book.bookTitle, 220),
        semester: book.semester == null ? null : Number(book.semester),
        hasTextContent: book.hasTextContent === true,
        knowledgeCount: Number(book.knowledgeCount || 0),
        coverageNote: cleanText(book.coverageNote, 500),
      })),
      configuredProvider,
      configuredModel,
      routerPolicy: aiDiag?.policy || 'غير محدد',
      books: program.books.map((book) => {
        const textChars = readableTextLength(book.textContent)
        const knowledgeCount = usableByBook.get(book.id) ?? 0
        return {
          id: book.id,
          title: book.title,
          semester: book.semester,
          readStatus: book.linkReadStatus,
          readStatusLabel: bookReadStatusLabel(book.linkReadStatus),
          readNote: book.linkReadNote,
          textChars,
          hasReadableText: textChars >= 800,
          knowledgeItems: knowledgeCount,
          analyzed: textChars >= 800 && knowledgeCount > 0,
          readingDepth: book.readingDepth,
          levelPolicy: book.levelPolicy,
          assessmentOrientation: book.assessmentOrientation,
        }
      }),
      message: sourceReady
        ? `مصادر التوليد متاحة: ${readableBooks} كتاب مقروء، وعناصر معرفة قابلة للاستخدام: ${knowledgeItems} من ${storedKnowledgeItems} محفوظة.`
        : `مصادر التوليد غير جاهزة. عناصر المعرفة القابلة للاستخدام: ${knowledgeItems} من ${storedKnowledgeItems} محفوظة.`,
    },
    checks,
    missing,
    readyWithoutManualApproval,
    isCurriculumReady,
  }
}

// GET /api/admin/program-readiness — البرامج المسجل بها أو برنامج محدد عند الطلب
export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const programId = cleanText(req.nextUrl.searchParams.get('programId'), 80)
    const aiDiag = await textAiDiagnostics().catch(() => null)
    if (programId) {
      const item = await buildProgramReadiness(programId, aiDiag)
      if (!item) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })
      return NextResponse.json({ item, generatedAt: new Date() })
    }

    const demanded = await db.program.findMany({
      where: {
        active: true,
        OR: [
          { enrollments: { some: {} } },
          { admissions: { some: {} } },
          { learningPlan: { isNot: null } },
        ],
      },
      select: { id: true, slug: true, category: true },
      orderBy: { order: 'asc' },
    })

    const curriculumDemanded = demanded.filter((p) => isCurriculumProgram(p))
    const items = (await Promise.all(curriculumDemanded.map((p) => buildProgramReadiness(p.id, aiDiag)))).filter(Boolean) as any[]
    const needsPreparation = items.filter((item) => !item.isCurriculumReady || item.registrationStatus !== 'OPEN')
    const aiReadinessItems = items
      .filter((item) => item.aiTrack.hasDemand && (!item.isCurriculumReady || item.registrationStatus !== 'OPEN' || item.aiTrack.applicantsCount > 0))
      .sort((a, b) => b.aiTrack.applicantsCount - a.aiTrack.applicantsCount || a.titleAr.localeCompare(b.titleAr, 'ar'))
    const humanReadinessItems = items
      .filter((item) => item.humanTrack.hasDemand)
      .sort((a, b) => b.humanTrack.applicantsCount - a.humanTrack.applicantsCount || a.titleAr.localeCompare(b.titleAr, 'ar'))
    return NextResponse.json({
      items: needsPreparation,
      aiReadinessItems,
      humanReadinessItems,
      generatedAt: new Date(),
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('program readiness GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل جاهزية البرامج' }, { status: 500 })
  }
}

// PATCH /api/admin/program-readiness — تحديث حالة المنهج/التسجيل أو اعتماد المنهج يدوياً
export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json()
    const programId = cleanText(body?.programId, 80)
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })

    const data: any = {}
    const readinessStatus = String(body?.academicReadinessStatus || '').trim().toUpperCase()
    const registrationStatus = String(body?.registrationStatus || '').trim().toUpperCase()
    if (READINESS_STATUSES.has(readinessStatus)) data.academicReadinessStatus = readinessStatus
    if (REGISTRATION_STATUSES.has(registrationStatus)) data.registrationStatus = registrationStatus
    if (body?.semestersCount != null) data.semestersCount = Math.max(1, Math.min(12, Number(body.semestersCount || 1)))
    if (body?.curriculumPreparationNote !== undefined) data.curriculumPreparationNote = cleanText(body.curriculumPreparationNote, 800)
    if (body?.setDue24h === true) data.curriculumDueAt = daysFromNow(1)

    if (body?.approve === true) {
      data.academicReadinessStatus = 'APPROVED'
      data.academicApproved = true
      data.academicApprovedAt = new Date()
      data.academicApprovedById = admin.id
      if (!data.registrationStatus) data.registrationStatus = 'OPEN'
    }
    if (body?.reopenPreparation === true) {
      data.academicReadinessStatus = 'IN_PREPARATION'
      data.academicApproved = false
      data.academicApprovedAt = null
      data.academicApprovedById = null
      if (!data.curriculumDueAt) data.curriculumDueAt = daysFromNow(1)
    }

    if (Object.keys(data).length === 0) return NextResponse.json({ error: 'لا توجد تغييرات للحفظ' }, { status: 400 })
    await db.program.update({ where: { id: programId }, data })
    await audit({ id: admin.id, name: admin.name }, 'UPDATE_PROGRAM_READINESS', 'Program', programId, `تحديث جاهزية/اعتماد البرنامج: ${Object.keys(data).join(', ')}`)
    const aiDiag = await textAiDiagnostics().catch(() => null)
    const item = await buildProgramReadiness(programId, aiDiag)
    return NextResponse.json({ ok: true, item })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('program readiness PATCH error:', e)
    return NextResponse.json({ error: 'تعذر تحديث جاهزية البرنامج' }, { status: 500 })
  }
}
