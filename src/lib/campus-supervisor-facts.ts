import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { supervisorAppealScope } from '@/lib/supervisor-appeal-scope'
import { staffLectureScope } from '@/lib/campus-staff'
import { isLecturesEnabledForProgram } from '@/lib/lectures/config'
import { enrollmentArchiveMode, OPEN_ENROLLMENT_STATUSES, studyPeriodFields } from '@/lib/enrollment-status'

const STUDENT_LIMIT = 15
const THESIS_LIMIT = 10
const LECTURE_LIMIT = 8

type AssignedStudentFact = Readonly<{
  studentName: string
  programTitle: string
  studyState: 'CURRENT' | 'GRADUATED' | 'EXPIRED'
  completedUnitsCount: number
}>

type AssignedThesisFact = Readonly<{
  studentName: string
  programTitle: string
  title: string
  status: string
  defenseDate: string | null
}>

type StaffLectureFact = Readonly<{
  title: string
  startsAt: string
  endsAt: string
  status: 'SCHEDULED' | 'LIVE'
}>

export type CampusSupervisorSummary = Readonly<{
  currentStudents: number
  currentEnrollments: number
  graduatedEnrollments: number
  expiredEnrollments: number
  pendingAssignments: number
  pendingUnitGradeReviews: number
  pendingFinalGradeReviews: number
  pendingReopenAppeals: number
  pendingOfficeRequests: number
  assignedTheses: number
  upcomingLectures: number
}>

export type CampusSupervisorRead =
  | {
      status: 'ok'
      scope: 'account' | 'program'
      summary: CampusSupervisorSummary
      students: AssignedStudentFact[]
      theses: AssignedThesisFact[]
      lectures: StaffLectureFact[]
      truncated: { students: boolean; theses: boolean; lectures: boolean }
    }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

function safeArrayLength(raw: string | null | undefined): number {
  if (!raw) return 0
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string').length : 0
  } catch {
    return 0
  }
}

/**
 * Official read-only supervision overview for the signed-in active supervisor.
 * Identity and assignment scope come solely from the authenticated session and
 * `supervisorAppealScope`. Returns no email, phone, user IDs, enrollment IDs,
 * thesis abstracts, private review notes, or grading feedback.
 */
export async function readCampusSupervisorFacts(programId?: string): Promise<CampusSupervisorRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) {
    return { status: 'not_accessible' }
  }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || user.role !== 'SUPERVISOR') {
      return { status: 'not_accessible' }
    }

    const now = new Date()
    const rawScope = await supervisorAppealScope(user)
    const allPairs = rawScope && 'OR' in rawScope && Array.isArray(rawScope.OR) ? rawScope.OR : []
    const pairs = programId ? allPairs.filter((pair) => pair.programId === programId) : allPairs
    if (programId && !pairs.length) {
      return { status: 'not_accessible' }
    }

    const [lectureRows, pendingOfficeRequests] = await Promise.all([
      db.lectureSession.findMany({
        where: {
          ...staffLectureScope(user),
          status: { in: ['SCHEDULED', 'LIVE'] },
          endsAt: { gt: now },
          ...(programId ? { series: { programId } } : {}),
        },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        take: LECTURE_LIMIT + 1,
        select: {
          title: true,
          startsAt: true,
          endsAt: true,
          status: true,
          series: { select: { programId: true } },
        },
      }),
      db.campusOfficeLine.count({
        where: {
          host: user.id,
          OR: [
            { state: 'waiting', expires: { gt: now } },
            { booking: 'requested', appointment: { gt: now } },
          ],
        },
      }),
    ])

    const enabledLectures = lectureRows.filter((row) => isLecturesEnabledForProgram(row.series.programId))
    const lectures: StaffLectureFact[] = enabledLectures.slice(0, LECTURE_LIMIT).map((row) => ({
      title: row.title,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      status: row.status === 'LIVE' ? 'LIVE' : 'SCHEDULED',
    }))

    if (!pairs.length) {
      return {
        status: 'ok',
        scope: programId ? 'program' : 'account',
        summary: {
          currentStudents: 0,
          currentEnrollments: 0,
          graduatedEnrollments: 0,
          expiredEnrollments: 0,
          pendingAssignments: 0,
          pendingUnitGradeReviews: 0,
          pendingFinalGradeReviews: 0,
          pendingReopenAppeals: 0,
          pendingOfficeRequests,
          assignedTheses: 0,
          upcomingLectures: enabledLectures.length,
        },
        students: [],
        theses: [],
        lectures,
        truncated: {
          students: false,
          theses: false,
          lectures: enabledLectures.length > LECTURE_LIMIT,
        },
      }
    }

    const [
      enrollments,
      pendingAssignments,
      pendingUnitGradeReviews,
      pendingFinalGradeReviews,
      pendingReopenAppeals,
      thesisRows,
      assignedTheses,
    ] = await Promise.all([
      db.enrollment.findMany({
        where: {
          OR: pairs,
          status: { in: [...OPEN_ENROLLMENT_STATUSES, 'EXPIRED'] },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: STUDENT_LIMIT + 1,
        select: {
          userId: true,
          programId: true,
          status: true,
          createdAt: true,
          renewedUntil: true,
          extensionDays: true,
          certificateNo: true,
          completedUnits: true,
          user: { select: { name: true } },
          program: { select: { titleAr: true, ...studyPeriodFields } },
        },
      }),
      db.assignmentSubmission.count({
        where: {
          status: 'SUBMITTED',
          OR: pairs.map(({ userId, programId: pid }) => ({ userId, assignment: { programId: pid } })),
        },
      }),
      db.examAttempt.count({
        where: {
          appealStatus: 'PENDING',
          OR: pairs.map(({ userId, programId: pid }) => ({ userId, exam: { unit: { programId: pid } } })),
        },
      }),
      db.programExamAttempt.count({
        where: {
          appealStatus: 'PENDING',
          OR: pairs.map(({ userId, programId: pid }) => ({ userId, exam: { programId: pid } })),
        },
      }),
      db.reopenAppeal.count({
        where: { status: 'PENDING', OR: pairs },
      }),
      db.thesisSubmission.findMany({
        where: { admission: { is: { OR: pairs } } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: THESIS_LIMIT + 1,
        select: {
          title: true,
          status: true,
          defenseDate: true,
          user: { select: { name: true } },
          admission: { select: { program: true } },
        },
      }),
      db.thesisSubmission.count({
        where: { admission: { is: { OR: pairs } } },
      }),
    ])

    const visibleEnrollments = enrollments.slice(0, STUDENT_LIMIT)
    const students: AssignedStudentFact[] = visibleEnrollments.map((row) => ({
      studentName: row.user.name,
      programTitle: row.program.titleAr,
      studyState: enrollmentArchiveMode(row, now) ?? 'CURRENT',
      completedUnitsCount: safeArrayLength(row.completedUnits),
    }))

    const currentStudentIds = new Set<string>()
    let currentEnrollments = 0
    let graduatedEnrollments = 0
    let expiredEnrollments = 0
    for (const row of visibleEnrollments) {
      const state = enrollmentArchiveMode(row, now) ?? 'CURRENT'
      if (state === 'GRADUATED') graduatedEnrollments++
      else if (state === 'EXPIRED') expiredEnrollments++
      else {
        currentEnrollments++
        currentStudentIds.add(row.userId)
      }
    }

    const theses: AssignedThesisFact[] = thesisRows.slice(0, THESIS_LIMIT).map((row) => ({
      studentName: row.user.name,
      programTitle: row.admission?.program ?? '',
      title: row.title,
      status: row.status,
      defenseDate: row.defenseDate ? row.defenseDate.toISOString() : null,
    }))

    return {
      status: 'ok',
      scope: programId ? 'program' : 'account',
      summary: {
        currentStudents: currentStudentIds.size,
        currentEnrollments,
        graduatedEnrollments,
        expiredEnrollments,
        pendingAssignments,
        pendingUnitGradeReviews,
        pendingFinalGradeReviews,
        pendingReopenAppeals,
        pendingOfficeRequests,
        assignedTheses,
        upcomingLectures: enabledLectures.length,
      },
      students,
      theses,
      lectures,
      truncated: {
        students: enrollments.length > STUDENT_LIMIT,
        theses: thesisRows.length > THESIS_LIMIT,
        lectures: enabledLectures.length > LECTURE_LIMIT,
      },
    }
  } catch {
    return { status: 'unavailable' }
  }
}
