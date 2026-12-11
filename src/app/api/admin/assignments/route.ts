import { NextRequest, NextResponse } from 'next/server'
import { reviewedSubmissionWhere, prismaWriteCode, SubmissionChangedError, submissionChangedMessage } from '@/lib/assignment-submission-version'
import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { parseAssignmentScore } from '@/lib/assignment-score'
import { registerGraduationRequest } from '@/lib/enrollment-completion'
import { matureSemesterRaisesAfterGrading } from '@/lib/semester-raise-hooks'
import { getProgramMaxDays } from '@/lib/program-duration'
import { requireAdmin } from '@/lib/auth'
import { audit, notify } from '@/lib/notify'
import { emailAssignmentGraded, emailAssignmentPublished } from '@/lib/mailer'
import { cleanAcademicOutput, looksLikeBrokenGeneratedArabic } from '@/lib/academic-output-quality'
import { getStorageDownloadPathForKey } from '@/lib/storage'

function asString(value: unknown, max = 3000) {
  return String(value || '').trim().slice(0, max)
}

function asInt(value: unknown, fallback: number, min: number, max: number) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function asStatus(value: unknown) {
  const v = asString(value, 30).toUpperCase()
  return ['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(v) ? v : 'PUBLISHED'
}

function asType(value: unknown) {
  const v = asString(value, 40).toUpperCase()
  return ['REPORT', 'CASE_STUDY', 'SUMMARY', 'PROJECT', 'REFLECTION'].includes(v) ? v : 'REPORT'
}

function mapAssignment(a: any) {
  const title = cleanAcademicOutput(a.title, 220)
  const description = cleanAcademicOutput(a.description, 6000)
  const rubric = a.rubric ? cleanAcademicOutput(a.rubric, 4000) : null
  if (looksLikeBrokenGeneratedArabic(`${title}. ${description}`)) return null
  return {
    id: a.id,
    programId: a.programId,
    unitId: a.unitId || null,
    sourceKnowledgeIds: Array.isArray(a.sourceKnowledgeIds) ? a.sourceKnowledgeIds.filter((id: unknown): id is string => typeof id === 'string') : null,
    title,
    description,
    semester: a.semester,
    type: a.type,
    points: a.points,
    weight: a.weight,
    dueDays: a.dueDays,
    dueAt: (a as any).dueAt || null,
    rubric,
    status: a.status,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    submissionsCount: a._count?.submissions || 0,
    submissions: (a.submissions || []).map((s: any) => ({
      id: s.id,
      userId: s.userId,
      studentName: s.user?.name,
      studentEmail: s.user?.email,
      answerText: s.answerText,
      fileName: s.fileName,
      fileUrl: s.fileStorageKey ? getStorageDownloadPathForKey(s.fileStorageKey) : null,
      downloadUrl: s.fileStorageKey ? getStorageDownloadPathForKey(s.fileStorageKey) : null,
      mimeType: s.mimeType,
      size: s.size,
      status: s.status,
      score: s.score,
      feedback: s.feedback,
      submittedAt: s.submittedAt,
      gradedAt: s.gradedAt,
      updatedAt: s.updatedAt,
    })),
  }
}

// GET /api/admin/assignments?programId=xxx
export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const programId = req.nextUrl.searchParams.get('programId')
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })

    const assignments = await db.programAssignment.findMany({
      where: { programId },
      orderBy: [{ semester: 'asc' }, { createdAt: 'desc' }],
      include: {
        _count: { select: { submissions: true } },
        submissions: {
          orderBy: [{ submittedAt: 'desc' }, { id: 'asc' }],
          // No silent 200-item cutoff: the UI paginates students, not individual
          // submissions, and a missing row would hide that student's assignments.
          select: {
            id: true, userId: true, answerText: true,
            fileName: true, fileStorageKey: true, mimeType: true, size: true,
            status: true, score: true, feedback: true,
            submittedAt: true, gradedAt: true, updatedAt: true,
            user: { select: { id: true, name: true, email: true } },
          },
        },
      },
    })

    return NextResponse.json({ assignments: assignments.map(mapAssignment).filter(Boolean) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin assignments GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل الواجبات' }, { status: 500 })
  }
}

// POST /api/admin/assignments — إنشاء/تعديل واجب
export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json().catch(() => ({}))
    const id = asString(body.id, 80)
    const programId = asString(body.programId, 80)
    const title = asString(body.title, 220)
    const description = asString(body.description, 6000)
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })
    if (!title || !description) return NextResponse.json({ error: 'عنوان الواجب ووصفه مطلوبان' }, { status: 400 })
    if (looksLikeBrokenGeneratedArabic(`${title}. ${description}`)) {
      return NextResponse.json({ error: 'صياغة الواجب تبدو مشوهة أو مأخوذة من OCR غير صالح. أعد توليده أو حرره يدوياً.' }, { status: 400 })
    }

    const program = await db.program.findUnique({ where: { id: programId }, select: { id: true, titleAr: true, category: true, maxStudyDays: true } })
    if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })

    // Old clients omit unitId: preserve their existing assignment link on update.
    // An explicitly submitted empty value means the administrator cleared it.
    const requestedUnitId = Object.prototype.hasOwnProperty.call(body, 'unitId')
      ? (asString(body.unitId, 100) || null)
      : undefined
    if (requestedUnitId) {
      const matchingUnit = await db.unit.findFirst({ where: { id: requestedUnitId, programId }, select: { id: true, semester: true } })
      // Semester 3 research projects may cite a verified unit from either taught semester.
      if (!matchingUnit || (asInt(body.semester, 1, 1, 3) !== 3 && matchingUnit.semester !== asInt(body.semester, 1, 1, 3))) {
        return NextResponse.json({ error: 'وحدة الواجب لا تتبع البرنامج والفصل المحددين' }, { status: 400 })
      }
    }
    const existingScope = id ? await db.programAssignment.findUnique({
      where: { id }, select: { id: true, programId: true, unitId: true, sourceKnowledgeIds: true, dueAt: true },
    }) : null
    if (id && (!existingScope || existingScope.programId !== programId)) {
      return NextResponse.json({ error: 'الواجب غير موجود لهذا البرنامج' }, { status: 404 })
    }
    const effectiveUnitId = requestedUnitId === undefined ? (existingScope?.unitId || null) : requestedUnitId
    const hasSourceIds = Object.prototype.hasOwnProperty.call(body, 'sourceKnowledgeIds')
    let validatedSourceIds: string[] | null | undefined = undefined
    if (hasSourceIds) {
      if (body.sourceKnowledgeIds === null) {
        validatedSourceIds = null
      } else if (!Array.isArray(body.sourceKnowledgeIds) || body.sourceKnowledgeIds.length > 60 ||
        body.sourceKnowledgeIds.some((value: unknown) => typeof value !== 'string' || !String(value).trim() || String(value).length > 100)) {
        return NextResponse.json({ error: 'صيغة مراجع المعرفة غير صالحة' }, { status: 400 })
      } else {
        validatedSourceIds = [...new Set<string>(body.sourceKnowledgeIds.map((value: string) => value.trim()))]
        if (!validatedSourceIds.length) validatedSourceIds = null
      }
    } else if (id && requestedUnitId !== undefined && requestedUnitId !== existingScope?.unitId) {
      // A different unit invalidates previous evidence unless explicitly resubmitted and verified.
      validatedSourceIds = null
    }
    if (validatedSourceIds?.length) {
      if (!effectiveUnitId) return NextResponse.json({ error: 'اختر الوحدة المرجعية قبل ربط عناصر المعرفة' }, { status: 400 })
      const unit = await db.unit.findFirst({
        where: { id: effectiveUnitId, programId },
        select: { sourceBookId: true, chunkStartIndex: true, chunkEndIndex: true, semester: true },
      })
      if (!unit?.sourceBookId || unit.chunkStartIndex == null || unit.chunkEndIndex == null ||
        (asInt(body.semester, 1, 1, 3) !== 3 && unit.semester !== asInt(body.semester, 1, 1, 3))) {
        return NextResponse.json({ error: 'وحدة المصادر غير موثّقة في البرنامج والفصل' }, { status: 400 })
      }
      const chunks = await db.bookChunk.findMany({
        where: { bookId: unit.sourceBookId, index: { gte: unit.chunkStartIndex, lte: unit.chunkEndIndex } },
        select: { id: true },
      })
      const sources = await db.bookKnowledgeItem.findMany({
        where: { id: { in: validatedSourceIds }, programId, kbVersion: 2,
          chunkId: { in: chunks.map((chunk) => chunk.id) },
          category: { notIn: ['QUESTION_SEED', 'LEGACY'] } },
        select: { id: true },
      })
      if (sources.length !== validatedSourceIds.length) {
        return NextResponse.json({ error: 'بعض عناصر المعرفة لا تنتمي للوحدة والبرنامج المحددين' }, { status: 400 })
      }
    }
    // New assignments always use a per-enrollment day duration. Keep old
    // fixed deadlines only when editing a legacy assignment that still sends
    // its original dueAt; entering a new day duration clears dueAt in the UI.
    const durationRaw = body.dueDays
    const hasDuration = durationRaw !== '' && durationRaw !== null && durationRaw !== undefined
    const duration = hasDuration ? Number(durationRaw) : null
    if (hasDuration && (!Number.isInteger(duration) || duration! < 1 || duration! > 365)) {
      return NextResponse.json({ error: 'مدة تسليم الواجب يجب أن تكون عدد أيام صحيحًا من 1 إلى 365' }, { status: 400 })
    }
    const suppliedLegacyDate = body.dueAt !== '' && body.dueAt !== null && body.dueAt !== undefined
    const legacyFixed = !!id && suppliedLegacyDate && !!existingScope?.dueAt
      && String(body.dueAt).slice(0, 10) === existingScope.dueAt.toISOString().slice(0, 10)
    if (suppliedLegacyDate && !legacyFixed) {
      return NextResponse.json({ error: 'لا يمكن إنشاء موعد ثابت جديد؛ حدد مدة بالأيام بدل التاريخ' }, { status: 400 })
    }
    // Linked to a teaching unit? Its default deadline is the unit's end.
    // Semester-3 source references to older units do NOT impose that window.
    const semester = asInt(body.semester, 1, 1, 3)
    const teachingUnit = effectiveUnitId
      ? await db.unit.findFirst({ where: { id: effectiveUnitId, programId, semester }, select: { id: true } })
      : null
    if (duration == null && !legacyFixed && !teachingUnit) {
      return NextResponse.json({ error: 'حدد مدة تسليم الواجب بالأيام؛ الواجب المرتبط بوحدة دراسية يستخدم مدتها تلقائياً' }, { status: 400 })
    }
    if (teachingUnit && getProgramMaxDays(program) == null && !legacyFixed) {
      return NextResponse.json({ error: 'حدد مدة البرنامج الدراسية أولاً حتى يمكن حساب موعد فتح الوحدة ونهايتها للواجب' }, { status: 400 })
    }
    const data = {
      programId,
      unitId: requestedUnitId,
      sourceKnowledgeIds: validatedSourceIds === undefined ? undefined
        : validatedSourceIds === null ? Prisma.DbNull : validatedSourceIds,
      title,
      description,
      semester: asInt(body.semester, 1, 1, 3),
      type: asType(body.type),
      points: asInt(body.points, 10, 1, 100),
      weight: asInt(body.weight, 0, 0, 100),
      dueDays: duration,
      // Legacy edits retain their original fixed deadline until the admin
      // explicitly chooses a new duration. New assignments never get one.
      dueAt: legacyFixed ? existingScope!.dueAt : null,
      rubric: asString(body.rubric, 4000) || null,
      status: asStatus(body.status),
    }

    let assignment
    if (id) {
      const existing = await db.programAssignment.findUnique({ where: { id }, select: { id: true, programId: true, status: true } })
      if (!existing || existing.programId !== programId) return NextResponse.json({ error: 'الواجب غير موجود لهذا البرنامج' }, { status: 404 })
      assignment = await db.programAssignment.update({ where: { id }, data })
      await audit(admin, 'UPDATE_ASSIGNMENT', 'ProgramAssignment', assignment.id, `تعديل واجب: ${assignment.title}`)
      if (existing.status !== 'PUBLISHED' && assignment.status === 'PUBLISHED') {
        const enrollments = await db.enrollment.findMany({ where: { programId, status: 'ACTIVE' }, select: { userId: true, user: { select: { name: true, email: true } } } })
        await Promise.all(enrollments.map(async (e) => {
          await notify(e.userId, 'ASSIGNMENT', 'واجب جديد منشور', `تم نشر واجب «${assignment.title}» في ${program.titleAr}`, 'dashboard')
          if (e.user?.email) await emailAssignmentPublished(e.user.email, e.user.name || 'الطالب', program.titleAr, assignment.title, assignment.dueDays, (assignment as any).dueAt)
        }))
      }
    } else {
      assignment = await db.programAssignment.create({ data })
      await audit(admin, 'CREATE_ASSIGNMENT', 'ProgramAssignment', assignment.id, `إنشاء واجب: ${assignment.title}`)
      if (assignment.status === 'PUBLISHED') {
        const enrollments = await db.enrollment.findMany({ where: { programId, status: 'ACTIVE' }, select: { userId: true, user: { select: { name: true, email: true } } } })
        await Promise.all(enrollments.map(async (e) => {
          await notify(e.userId, 'ASSIGNMENT', 'واجب جديد', `تم إضافة واجب «${assignment.title}» ضمن ${program.titleAr}`, 'dashboard')
          if (e.user?.email) await emailAssignmentPublished(e.user.email, e.user.name || 'الطالب', program.titleAr, assignment.title, assignment.dueDays, (assignment as any).dueAt)
        }))
      }
    }

    return NextResponse.json({ assignment })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin assignments POST error:', e)
    return NextResponse.json({ error: 'تعذر حفظ الواجب' }, { status: 500 })
  }
}

// PATCH /api/admin/assignments — تصحيح تسليم طالب
export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json().catch(() => ({}))
    const submissionId = asString(body.submissionId, 80)
    if (!submissionId) return NextResponse.json({ error: 'معرف التسليم مطلوب' }, { status: 400 })
    const score = parseAssignmentScore(body.score)
    if (score != null && (!Number.isFinite(score) || score < 0)) return NextResponse.json({ error: 'درجة غير صالحة' }, { status: 400 })
    const feedback = asString(body.feedback, 4000)
    const status = asString(body.status, 30).toUpperCase()
    const finalStatus = ['GRADED', 'NEEDS_REVISION', 'SUBMITTED'].includes(status) ? status : 'GRADED'

    const existing = await db.assignmentSubmission.findUnique({
      where: { id: submissionId },
      include: { assignment: { include: { program: { select: { titleAr: true } } } }, user: { select: { id: true, name: true } } },
    })
    if (!existing) return NextResponse.json({ error: 'التسليم غير موجود' }, { status: 404 })
    if (finalStatus === 'GRADED' && score == null) return NextResponse.json({ error: 'يجب إدخال درجة الواجب قبل اعتماد تصحيحه' }, { status: 400 })
    if (score != null && score > existing.assignment.points) return NextResponse.json({ error: `درجة الواجب يجب ألا تتجاوز ${existing.assignment.points}` }, { status: 400 })
    const safeScore = score

    const version = reviewedSubmissionWhere(existing, body.expectedSubmittedAt)
    const submission = await db.assignmentSubmission.update({
      where: version,
      data: {
        score: safeScore,
        feedback: feedback || null,
        status: finalStatus,
        gradedBy: admin.name,
        gradedAt: finalStatus === 'SUBMITTED' ? null : new Date(),
      },
      include: { user: { select: { id: true, name: true, email: true } }, assignment: true },
    })

    // The grade is already committed. Delivery/audit/eligibility side effects
    // must not turn a successful save into a misleading HTTP 500.
    try {
      await notify(
        submission.userId,
        'ASSIGNMENT',
        finalStatus === 'NEEDS_REVISION' ? 'واجب يحتاج تعديل' : 'تم تصحيح واجبك',
        `واجب «${submission.assignment.title}»: ${safeScore == null ? 'تمت المراجعة' : `${safeScore}/${submission.assignment.points}`}${feedback ? ` — ${feedback.slice(0, 120)}` : ''}`,
        'dashboard'
      )
    } catch (error) { console.error('Admin assignment grade notification failed:', error) }
    if (submission.user?.email && finalStatus !== 'SUBMITTED') {
      try {
        await emailAssignmentGraded(
          submission.user.email,
          submission.user.name || 'الطالب',
          submission.assignment.title,
          finalStatus,
          safeScore,
          submission.assignment.points,
          feedback || null
        )
      } catch (error) { console.error('Admin assignment grade email failed:', error) }
    }
    try {
      await audit(admin, 'GRADE_ASSIGNMENT', 'AssignmentSubmission', submission.id, `تصحيح واجب ${submission.assignment.title} للطالب ${existing.user.name}`)
    } catch (error) { console.error('Admin assignment grade audit failed:', error) }
    if (finalStatus === 'GRADED') {
      try {
        await registerGraduationRequest({ userId: submission.userId, programId: submission.assignment.programId })
        await matureSemesterRaisesAfterGrading(db, { userId: submission.userId, programId: submission.assignment.programId })
      } catch (error) { console.error('Admin assignment graduation request registration failed:', error) }
    }

    return NextResponse.json({ submission })
  } catch (e: any) {
    if (e instanceof SubmissionChangedError || prismaWriteCode(e) === 'P2025') {
      return NextResponse.json({ error: submissionChangedMessage, code: 'SUBMISSION_CHANGED' }, { status: 409 })
    }
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin assignments PATCH error:', e)
    return NextResponse.json({ error: 'تعذر تصحيح الواجب' }, { status: 500 })
  }
}

// DELETE /api/admin/assignments?id=xxx
export async function DELETE(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const id = req.nextUrl.searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'معرف الواجب مطلوب' }, { status: 400 })
    const existing = await db.programAssignment.findUnique({ where: { id }, select: { title: true } })
    await db.programAssignment.delete({ where: { id } })
    await audit(admin, 'DELETE_ASSIGNMENT', 'ProgramAssignment', id, `حذف واجب: ${existing?.title || id}`)
    return NextResponse.json({ ok: true })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin assignments DELETE error:', e)
    return NextResponse.json({ error: 'تعذر حذف الواجب' }, { status: 500 })
  }
}
