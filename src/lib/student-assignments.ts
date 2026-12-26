import { db } from './db'
import { getAcademicCohortScopeForEnrollment, getCurrentCohortContentScope } from './cohort-curriculum-scope'
import { readableProgressiveAssignments } from './cohort-study-resource-visibility'
import { cleanAcademicOutput, looksLikeBrokenGeneratedArabic } from './academic-output-quality'
import { assignmentDueAtWithRenewal, assignmentWindow, semesterOpenedAtFromApproval } from './assignment-due-date'
import { STUDY_READ_ENROLLMENT_STATUSES } from './enrollment-status'
import { enrollmentAcademicStart } from './program-duration'

type AssignmentEnrollment = { createdAt: Date; academicStartedAt: Date | null; extensionDays: number }
type AssignmentUnit = { id: string; semester: number; order: number }

type AssignmentCurriculum = { programId: string; cohortCurriculumVersionId: string | null }
type LinkedUnitCurriculum = { programId: string; cohortCurriculumVersionId: string | null; status: string }

export function inCurrentCurriculum(assignment: AssignmentCurriculum, unit: LinkedUnitCurriculum | undefined, versionId: string | null) {
  if (assignment.cohortCurriculumVersionId && assignment.cohortCurriculumVersionId !== versionId) return false
  // A linked cohort unit is also an audience boundary, even for assignments
  // with no explicit version or with a source book shared by both cohorts.
  return !unit?.cohortCurriculumVersionId || (unit.programId === assignment.programId
    && unit.cohortCurriculumVersionId === versionId && unit.status === 'APPROVED')
}

export const linkedUnitSelect = { id: true, programId: true, cohortCurriculumVersionId: true, status: true } as const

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
    promptVisible: showPrompt,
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
      fileStorageKey: submission.fileStorageKey,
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

export async function studentAssignments(user: {id:string}, programId?:string, options?: { submissionStatusOnly: true; enrollmentIds?:readonly string[] }) {
    const enrollments = await db.enrollment.findMany({
      where: { userId: user.id, status: { in: [...STUDY_READ_ENROLLMENT_STATUSES] }, ...(programId ? { programId } : {}),...(options?.enrollmentIds?{id:{in:[...options.enrollmentIds]}}:{}) },
      select: { id: true, programId: true, createdAt: true, academicStartedAt: true, extensionDays: true, cohortCurriculumVersionId: true },
    })
    const enrollmentMap = new Map(enrollments.map((e) => [e.programId, e]))
    const programIds = enrollments.map((e) => e.programId)
    if (programIds.length === 0) return []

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
          ? getCurrentCohortContentScope(db, user.id, enrollment.programId,new Date(),options?.enrollmentIds?enrollment.id:undefined) : null,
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
        submissions: {
          where: { userId: user.id }, take: 1,
          ...(options?.submissionStatusOnly ? { select: { status: true } } : {}),
        },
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

    if(options?.enrollmentIds){
      // Catch a removed/replaced registration before returning material
      // metadata read through the official current audience checks.
      const current=await db.enrollment.findMany({where:{userId:user.id,id:{in:enrollments.map(e=>e.id)},
        status:{in:[...STUDY_READ_ENROLLMENT_STATUSES]}},select:{id:true}})
      if(current.length!==enrollments.length)throw Error('CAMPUS_BOUND_ENROLLMENT_CHANGED')
    }
    return assignments.map((a) => {
      const showPrompt = audienceAllows(a) && (!a.program.learningPlan?.progressiveMaterialsEnabled || readable.has(a.id))
      // Existing submissions are the student's record, not an entitlement to
      // the current prompt or source. Keep their history and deadline rules.
      if (!showPrompt && !a.submissions.length) return null
      const enrollment = enrollmentMap.get(a.programId)!
      const openedAt = openedAtByKey.get(`${enrollment.id}:${a.semester - 1}`) ?? null
      const mapped = mapAssignment(a, enrollment, unitsByProgram.get(a.programId) || [], openedAt, showPrompt)
      const renewal = renewals.find(g => g.enrollmentId === enrollment.id && (g.semester === null || g.semester === a.semester))
      return mapped ? { ...mapped, dueAt: assignmentDueAtWithRenewal(mapped.dueAt, renewal?.validUntil) } : mapped
    }).filter(a=>a!==null)
}
