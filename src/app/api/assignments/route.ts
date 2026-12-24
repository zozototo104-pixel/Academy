import { enrollmentAcademicStart } from '@/lib/program-duration'
import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { getAcademicCohortScopeForEnrollment, getCurrentCohortContentScope } from '@/lib/cohort-curriculum-scope'
import { readableProgressiveAssignments } from '@/lib/cohort-study-resource-visibility'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { notify } from '@/lib/notify'
import { prismaWriteCode, submissionChangedMessage } from '@/lib/assignment-submission-version'
import { cleanAcademicOutput, looksLikeBrokenGeneratedArabic } from '@/lib/academic-output-quality'
import { deleteStoredFile, getStorageDownloadPathForKey, storeFileBuffer, storageErrorMessage } from '@/lib/storage'
import { assignmentDueAtWithRenewal, assignmentWindow, semesterOpenedAtFromApproval } from '@/lib/assignment-due-date'
import { storedSemesterApproval } from '@/lib/semester-approval'
import { validateAdmissionFileSignature } from '@/lib/file-signature'
import { submissionWindowCheck, windowContextFor } from '@/lib/semester-lifecycle'
import { hasApprovedReopenGrant } from '@/lib/reopen-appeals'
import { STUDY_READ_ENROLLMENT_STATUSES, enrollmentArchiveMode } from '@/lib/enrollment-status'

const MAX_FILE_SIZE = 6 * 1024 * 1024
const ALLOWED_MIME = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'image/png',
  'image/jpeg',
])
const ALLOWED_EXT = /\.(pdf|doc|docx|xls|xlsx|txt|png|jpe?g)$/i

type AssignmentEnrollment = { createdAt: Date; academicStartedAt: Date | null; extensionDays: number }
type AssignmentUnit = { id: string; semester: number; order: number }

const submissionProgramSelect = {
  id: true, titleAr: true, category: true, maxStudyDays: true, semestersCount: true,
  learningPlan: { select: { progressiveMaterialsEnabled: true } },
} as const
type SubmissionAssignment = Prisma.ProgramAssignmentGetPayload<{ include: { program: { select: typeof submissionProgramSelect } } }>

type AssignmentCurriculum = Pick<SubmissionAssignment, 'programId' | 'cohortCurriculumVersionId'>
type LinkedUnitCurriculum = { programId: string; cohortCurriculumVersionId: string | null; status: string }

function inCurrentCurriculum(assignment: AssignmentCurriculum, unit: LinkedUnitCurriculum | undefined, versionId: string | null) {
  if (assignment.cohortCurriculumVersionId && assignment.cohortCurriculumVersionId !== versionId) return false
  // A linked cohort unit is also an audience boundary, even for assignments
  // with no explicit version or with a source book shared by both cohorts.
  return !unit?.cohortCurriculumVersionId || (unit.programId === assignment.programId
    && unit.cohortCurriculumVersionId === versionId && unit.status === 'APPROVED')
}

const linkedUnitSelect = { id: true, programId: true, cohortCurriculumVersionId: true, status: true } as const

async function visibleForFirstSubmission(client: Prisma.TransactionClient, userId: string, assignment: SubmissionAssignment) {
  const unit = assignment.unitId
    ? await client.unit.findUnique({ where: { id: assignment.unitId }, select: linkedUnitSelect }) : null
  const versionId = assignment.cohortCurriculumVersionId || unit?.cohortCurriculumVersionId
    ? (await getCurrentCohortContentScope(client, userId, assignment.programId)).versionId : null
  if (!inCurrentCurriculum(assignment, unit ?? undefined, versionId)) return false
  return !assignment.program.learningPlan?.progressiveMaterialsEnabled
    || (await readableProgressiveAssignments(client, userId, [assignment])).has(assignment.id)
}

function unavailableAssignmentSource() {
  return NextResponse.json({ error: 'مصدر هذا الواجب غير متاح لك حاليًا.', code: 'ASSIGNMENT_SOURCE_NOT_RELEASED' }, { status: 403 })
}

function mapAssignment(a: any, enrollment: AssignmentEnrollment, units: AssignmentUnit[], semesterOpenedAt?: Date | null, showPrompt = true) {
  const window = assignmentWindow({
    enrolledAt: enrollmentAcademicStart(enrollment), extensionDays: enrollment.extensionDays,
    semester: a.semester, unitId: a.unitId, dueDays: a.dueDays,
    dueAtFixed: a.dueAt, program: a.program, units, semesterOpenedAt,
  })
  const submission = a.submissions?.[0] || null
  const title = showPrompt ? cleanAcademicOutput(a.title, 220) : 'تسليم واجب محفوظ'
  const description = showPrompt ? cleanAcademicOutput(a.description, 6000) : 'محتوى هذا الواجب غير متاح حاليًا. يمكنك الاطلاع على تسليمك السابق.'
  const rubric = showPrompt && a.rubric ? cleanAcademicOutput(a.rubric, 2200) : null
  if (looksLikeBrokenGeneratedArabic(`${title}. ${description}`)) return null
  return {
    id: a.id,
    programId: a.programId,
    programTitle: a.program?.titleAr,
    title,
    description,
    semester: a.semester,
    unitId: showPrompt ? a.unitId ?? null : null,
    type: a.type,
    points: a.points,
    weight: a.weight,
    dueDays: a.dueDays,
    dueAt: window.dueAt,
    opensAt: window.opensAt,
    dueMode: window.mode,
    rubric,
    status: a.status,
    submitted: !!submission,
    submission: submission ? {
      id: submission.id,
      answerText: submission.answerText,
      fileName: submission.fileName,
      fileUrl: submission.fileStorageKey ? getStorageDownloadPathForKey(submission.fileStorageKey) : null,
      downloadUrl: submission.fileStorageKey ? getStorageDownloadPathForKey(submission.fileStorageKey) : null,
      mimeType: submission.mimeType,
      size: submission.size,
      status: submission.status,
      score: submission.score,
      feedback: submission.feedback,
      submittedAt: submission.submittedAt,
      gradedAt: submission.gradedAt,
    } : null,
  }
}

// GET /api/assignments?programId=xxx — واجبات الطالب المنشورة في برامجه
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    const programId = req.nextUrl.searchParams.get('programId') || undefined
    const enrollments = await db.enrollment.findMany({
      where: { userId: user.id, status: { in: [...STUDY_READ_ENROLLMENT_STATUSES] }, ...(programId ? { programId } : {}) },
      select: { id: true, programId: true, createdAt: true, academicStartedAt: true, extensionDays: true, cohortCurriculumVersionId: true },
    })
    const enrollmentMap = new Map(enrollments.map((e) => [e.programId, e]))
    const programIds = enrollments.map((e) => e.programId)
    if (programIds.length === 0) return NextResponse.json({ assignments: [] })

    // Previous-semester approval dates anchor advanced-semester deadlines:
    // one bulk read for every enrollment, keyed by enrollment + semester.
    const approvalRows = await db.semesterResultApproval.findMany({
      where: { enrollmentId: { in: enrollments.map((e) => e.id) } },
      select: { enrollmentId: true, semester: true, decidedAt: true, updatedAt: true, createdAt: true },
    })
    const renewals = await db.programExtensionRequest.findMany({
      where: { enrollmentId: { in: enrollments.map(e => e.id) }, status: 'APPROVED', validUntil: { gt: new Date() } },
      orderBy: { validUntil: 'desc' }, select: { enrollmentId: true, semester: true, validUntil: true },
    })
    const openedAtByKey = new Map(approvalRows.map((ap) => [`${ap.enrollmentId}:${ap.semester}`, semesterOpenedAtFromApproval(ap)]))

    const scopes = await Promise.all(enrollments.map(async enrollment => {
      const [academic, current] = await Promise.all([
        getAcademicCohortScopeForEnrollment(db, enrollment),
        enrollment.cohortCurriculumVersionId
          ? getCurrentCohortContentScope(db, user.id, enrollment.programId) : null,
      ])
      return { programId: enrollment.programId, academic, currentVersionId: current?.versionId ?? null }
    }))
    const scopeByProgram = new Map(scopes.map(s => [s.programId, s] as const))
    const units = await db.unit.findMany({
      where: { OR: scopes.map(s => ({ programId: s.programId, ...s.academic.unit })) },
      select: { id: true, programId: true, semester: true, order: true },
    })
    const unitsByProgram = new Map<string, AssignmentUnit[]>()
    for (const unit of units) unitsByProgram.set(unit.programId, [...(unitsByProgram.get(unit.programId) || []), unit])

    const assignments = await db.programAssignment.findMany({
      where: { programId: { in: programIds }, status: 'PUBLISHED' },
      orderBy: [{ semester: 'asc' }, { createdAt: 'asc' }],
      include: {
        program: { select: { titleAr: true, category: true, maxStudyDays: true, semestersCount: true, learningPlan: { select: { progressiveMaterialsEnabled: true } } } },
        submissions: { where: { userId: user.id }, take: 1 },
      },
    })

    const linkedUnitIds = [...new Set(assignments.flatMap(a => a.unitId ? [a.unitId] : []))]
    const linkedUnits = linkedUnitIds.length ? await db.unit.findMany({
      where: { id: { in: linkedUnitIds } }, select: linkedUnitSelect,
    }) : []
    const linkedUnitsById = new Map(linkedUnits.map(u => [u.id, u] as const))
    const audienceAllows = (a: (typeof assignments)[number]) => inCurrentCurriculum(
      a, a.unitId ? linkedUnitsById.get(a.unitId) : undefined, scopeByProgram.get(a.programId)?.currentVersionId ?? null,
    )
    const progressive = assignments.filter(a => a.program.learningPlan?.progressiveMaterialsEnabled && audienceAllows(a))
    const readable = await readableProgressiveAssignments(db, user.id, progressive)

    return NextResponse.json({ assignments: assignments.map((a) => {
      const showPrompt = audienceAllows(a) && (!a.program.learningPlan?.progressiveMaterialsEnabled || readable.has(a.id))
      // Existing submissions are the student's record, not an entitlement to
      // the current prompt or source. Keep their history and deadline rules.
      if (!showPrompt && !a.submissions.length) return null
      const enrollment = enrollmentMap.get(a.programId)!
      const openedAt = openedAtByKey.get(`${enrollment.id}:${a.semester - 1}`) ?? null
      const mapped = mapAssignment(a, enrollment, unitsByProgram.get(a.programId) || [], openedAt, showPrompt)
      const renewal = renewals.find(g => g.enrollmentId === enrollment.id && (g.semester === null || g.semester === a.semester))
      return mapped ? { ...mapped, dueAt: assignmentDueAtWithRenewal(mapped.dueAt, renewal?.validUntil) } : mapped
    }).filter(Boolean) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    console.error('student assignments GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل الواجبات' }, { status: 500 })
  }
}

// POST /api/assignments — تسليم واجب، يدعم FormData أو JSON
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    const limited = enforceApiRateLimit(req, 'assignment-submit', 8, 60 * 1000, user.id)
    if (limited) return limited
    const contentType = req.headers.get('content-type') || ''
    let assignmentId = ''
    let answerText = ''
    let fileName: string | null = null
    let mimeType: string | null = null
    let size: number | null = null
    let data: string | null = null
    let fileStorageProvider: string | null = null
    let fileStorageKey: string | null = null
    let fileUrl: string | null = null
    let pendingFileBuffer: Buffer | null = null

    if (contentType.includes('multipart/form-data')) {
      const fd = await req.formData()
      assignmentId = String(fd.get('assignmentId') || '')
      answerText = String(fd.get('answerText') || '').trim().slice(0, 12000)
      const file = fd.get('file')
      if (file instanceof File && file.size > 0) {
        if (file.size > MAX_FILE_SIZE) return NextResponse.json({ error: 'حجم ملف الواجب كبير جداً؛ الحد الأقصى 6 ميجابايت' }, { status: 400 })
        pendingFileBuffer = Buffer.from(await file.arrayBuffer())
        const signature = validateAdmissionFileSignature({ buffer: pendingFileBuffer, fileName: file.name, mimeType: file.type })
        if (!signature.ok) return NextResponse.json({ error: signature.error }, { status: 400 })
        const supported = ALLOWED_MIME.has(signature.mimeType) || ALLOWED_EXT.test(file.name)
        if (!supported) return NextResponse.json({ error: 'صيغة الملف غير مدعومة للواجبات' }, { status: 400 })
        fileName = file.name.slice(0, 220)
        mimeType = signature.mimeType
        size = pendingFileBuffer.byteLength
      }
    } else {
      const body = await req.json().catch(() => ({}))
      assignmentId = String(body.assignmentId || '')
      answerText = String(body.answerText || '').trim().slice(0, 12000)
    }

    if (!assignmentId) return NextResponse.json({ error: 'معرف الواجب مطلوب' }, { status: 400 })
    if (!answerText && !fileStorageKey && !pendingFileBuffer && !data) return NextResponse.json({ error: 'اكتب إجابتك أو أرفق ملف الواجب قبل التسليم' }, { status: 400 })

    const assignment = await db.programAssignment.findUnique({
      where: { id: assignmentId },
      include: { program: { select: submissionProgramSelect } },
    })
    if (!assignment || assignment.status !== 'PUBLISHED') return NextResponse.json({ error: 'الواجب غير متاح للتسليم' }, { status: 404 })

    const enrollment = await db.enrollment.findFirst({ where: { userId: user.id, programId: assignment.programId, status: { in: ['ACTIVE', 'COMPLETED'] } } })
    if (!enrollment) return NextResponse.json({ error: 'هذا الواجب خاص ببرنامج غير مسجل في حسابك' }, { status: 403 })
    if (enrollmentArchiveMode({ ...enrollment, program: assignment.program })) return NextResponse.json({ error: 'هذا التسجيل مؤرشف ولا يقبل تسليم واجبات جديدة.', code: 'ENROLLMENT_ARCHIVED' }, { status: 403 })
    const academic = assignment.unitId ? await getAcademicCohortScopeForEnrollment(db, enrollment) : null
    const units = academic ? await db.unit.findMany({
      where: { programId: assignment.programId, ...academic.unit },
      select: { id: true, semester: true, order: true },
    }) : []
    const unitIsTeaching = units.some((u) => u.id === assignment.unitId && u.semester === assignment.semester)
    // Advanced-semester deadlines anchor to the previous semester's
    // approval date (see assignment-due-date.ts); without an approval
    // record the enrollment anchor applies.
    const prevApproval = assignment.semester > 1
      ? await storedSemesterApproval(db, enrollment.id, assignment.semester - 1)
      : null
    const semesterOpenedAt = semesterOpenedAtFromApproval(prevApproval)
    const window = assignmentWindow({
      enrolledAt: enrollmentAcademicStart(enrollment), extensionDays: enrollment.extensionDays,
      semester: assignment.semester, unitId: assignment.unitId,
      dueDays: assignment.dueDays, dueAtFixed: assignment.dueAt,
      program: assignment.program, units, semesterOpenedAt,
    })
    // The unit start anchors this student's assignment deadline; it is not
    // a submission gate. Unit content and exams likewise allow early work.
    // Existing end-of-unit, semester and progression guards still apply.
    if (window.dueAt && Date.now() > window.dueAt.getTime()) {
      // منحة إعادة فتح معتمدة ترفع جدار الموعد عن صاحبها وحده
      // (التماس إعادة الفتح، المرحلة 4) — فترة الفصل تبقى هي الحد
      // الخارجي ويفحصها حارس النوافذ أدناه.
      const granted = await hasApprovedReopenGrant(db, {
        enrollmentId: enrollment.id,
        unitId: (assignment as any).unitId ?? null,
        semester: assignment.semester,
      }).catch(() => false)
      if (!granted) return NextResponse.json({ error: 'انتهى موعد التسليم' }, { status: 400 })
    }
    // دورة حياة الفصل (المرحلة 4): نافذة الفصل حدّ خارجي فوق موعد الواجب
    // نفسه — فصل مغلق أو منتهي الفترة لا يقبل تسليمًا.
    {
      const ctx = await windowContextFor(db, user.id, assignment.programId)
      if (ctx) {
        const verdict = await submissionWindowCheck(db, {
          enrollment: ctx.enrollment,
          program: ctx.program,
          semester: assignment.semester,
          unitId: unitIsTeaching ? assignment.unitId : null,
        })
        if (!verdict.ok) return NextResponse.json({ error: verdict.message, code: verdict.code }, { status: 403 })
      }
    }
    const existingSubmission = await db.assignmentSubmission.findUnique({ where: { assignmentId_userId: { assignmentId, userId: user.id } }, select: { id: true, status: true, fileStorageKey: true, submittedAt: true, updatedAt: true } })
    if (existingSubmission?.status === 'GRADED') return NextResponse.json({ error: 'لا يمكن إعادة تسليم واجب تم تقييمه' }, { status: 409 })

    // Keep existing submission revisions (and their prior permissions) intact;
    // a new submission may only begin while the assignment is available.
    if (!existingSubmission && !await visibleForFirstSubmission(db, user.id, assignment)) {
      return unavailableAssignmentSource()
    }

    if (pendingFileBuffer && fileName) {
      try {
        const stored = await storeFileBuffer({
          namespace: `assignments/${user.id}`,
          buffer: pendingFileBuffer,
          fileName,
          mimeType,
        })
        fileStorageProvider = stored.provider
        fileStorageKey = stored.key
        fileUrl = stored.url
        data = null
      } catch (storageError) {
        return NextResponse.json({ error: storageErrorMessage(storageError) }, { status: 500 })
      }
    }

    const attachment = { fileName, mimeType, size, data: null, fileStorageProvider, fileStorageKey, fileUrl }
    let submission
    // seq2281: a serialization conflict (P2010/40001, deadlock 40P01,
    // P2034) during the locked save is retried with a full re-check
    // inside the enrollment lock — never surfaced as a bare 500. The
    // academic start captured before the upload must still match: a
    // recovery + fresh launch during a long upload restarts the clocks,
    // so the old window verdict cannot authorize this save.
    const academicStartedAtSnapshot = enrollment.academicStartedAt
      ? new Date(enrollment.academicStartedAt).getTime() : null
    const isSerializationConflict = (error: any) => {
      const code = prismaWriteCode(error)
      if (code === 'P2034') return true
      const pgCode = error?.meta?.code || error?.cause?.code
      if (pgCode === '40001' || pgCode === '40P01') return true
      return /could not serialize|deadlock detected/i.test(String(error?.message || ''))
    }
    try {
      let saved: any = null
      for (let attempt = 1; ; attempt++) {
        try {
          saved = await db.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "Enrollment" WHERE "id" = ${enrollment.id} FOR UPDATE`
            const freshEnrollment = await tx.enrollment.findUnique({ where: { id: enrollment.id } })
            if (!freshEnrollment || !['ACTIVE', 'COMPLETED'].includes(freshEnrollment.status)
              || freshEnrollment.userId !== user.id || freshEnrollment.programId !== assignment.programId) {
              return { state: 'enrollment-inactive' } as const
            }
            const freshStart = freshEnrollment.academicStartedAt
              ? new Date(freshEnrollment.academicStartedAt).getTime() : null
            if (freshStart !== academicStartedAtSnapshot) {
              return { state: 'enrollment-restarted' } as const
            }
            const current = await tx.programAssignment.findUnique({
              where: { id: assignmentId }, include: { program: { select: submissionProgramSelect } },
            })
            if (!current || current.status !== 'PUBLISHED' || current.programId !== assignment.programId
              || current.unitId !== assignment.unitId || current.semester !== assignment.semester) {
              return { state: 'unpublished' } as const
            }
            if (enrollmentArchiveMode({ ...freshEnrollment, program: current.program })) {
              return { state: 'archived' } as const
            }
            const verdict = await submissionWindowCheck(tx, {
              enrollment: freshEnrollment,
              program: current.program,
              semester: current.semester,
              unitId: unitIsTeaching ? current.unitId : null,
            })
            if (!verdict.ok) return { state: 'window-closed', verdict } as const
            if (existingSubmission) {
              const submittedAt = new Date(Math.max(Date.now(), existingSubmission.submittedAt.getTime() + 1))
              return { state: 'saved', submission: await tx.assignmentSubmission.update({
                where: { id: existingSubmission.id, status: existingSubmission.status, updatedAt: existingSubmission.updatedAt, submittedAt: existingSubmission.submittedAt },
                data: { answerText: answerText || null, ...(fileName ? attachment : {}),
                  status: 'SUBMITTED', score: null, feedback: null, gradedAt: null, gradedBy: null, submittedAt },
              }) } as const
            }
            if (!await visibleForFirstSubmission(tx, user.id, current)) return { state: 'source-withdrawn' } as const
            return { state: 'saved', submission: await tx.assignmentSubmission.create({
              data: { assignmentId, userId: user.id, answerText: answerText || null, ...attachment, status: 'SUBMITTED' },
            }) } as const
          }, { isolationLevel: 'Serializable' })
          break
        } catch (error) {
          if (!isSerializationConflict(error) || attempt >= 3) throw error
        }
      }
      if (saved.state !== 'saved') {
        if (fileStorageKey) await deleteStoredFile(fileStorageKey).catch(() => false)
        if (saved.state === 'source-withdrawn') return unavailableAssignmentSource()
        if (saved.state === 'enrollment-inactive' || saved.state === 'enrollment-restarted') {
          return NextResponse.json({ error: 'هذا التسجيل لا يقبل تسليم واجبات جديدة حاليًا', code: 'ENROLLMENT_NOT_ACTIVE' }, { status: 403 })
        }
        if (saved.state === 'archived') {
          return NextResponse.json({ error: 'هذا التسجيل مؤرشف ولا يقبل تسليم واجبات جديدة.', code: 'ENROLLMENT_ARCHIVED' }, { status: 403 })
        }
        if (saved.state === 'window-closed') {
          return NextResponse.json({ error: saved.verdict.message, code: saved.verdict.code }, { status: 403 })
        }
        return NextResponse.json({ error: 'الواجب غير متاح للتسليم' }, { status: 404 })
      }
      submission = saved.submission
    } catch (error) {
      const code = prismaWriteCode(error)
      if (code !== 'P2002' && code !== 'P2025' && !isSerializationConflict(error)) {
        if (fileStorageKey) await deleteStoredFile(fileStorageKey).catch(() => false)
        throw error
      }
      if (fileStorageKey) await deleteStoredFile(fileStorageKey).catch(() => false)
      return NextResponse.json({ error: submissionChangedMessage, code: 'SUBMISSION_CHANGED' }, { status: 409 })
    }

    // ملف التسليم السابق يُحذف من التخزين عند استبداله بملف جديد —
    // تنظيف جانبي آمن لا يُفشل التسليم إن تعذر.
    if (fileStorageKey && existingSubmission?.fileStorageKey && existingSubmission.fileStorageKey !== fileStorageKey) {
      await deleteStoredFile(existingSubmission.fileStorageKey).catch(() => false)
    }

    const admins = await db.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
    await Promise.all(admins.map((a) => notify(a.id, 'ASSIGNMENT', 'تسليم واجب جديد', `${user.name} سلّم واجب «${assignment.title}» في ${assignment.program.titleAr}`, 'admin')))

    return NextResponse.json({ submission })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    console.error('student assignments POST error:', e)
    return NextResponse.json({ error: 'تعذر تسليم الواجب' }, { status: 500 })
  }
}
