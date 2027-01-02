import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows,campusEnrollmentIdWhere} from '@/lib/campus-record-scope'
import type { Prisma } from '@prisma/client'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { getAcademicCohortScopeForEnrollment, getCurrentCohortContentScope } from '@/lib/cohort-curriculum-scope'
import { enrollmentArchiveMode, STUDY_READ_ENROLLMENT_STATUSES, studyPeriodFields } from '@/lib/enrollment-status'
import { visibleStudyBooks } from '@/lib/learning-material-policy'
import { progressionGate } from '@/lib/progression'
import { isVerifiedStudent } from '@/lib/student-record-ownership'
import { unitProgress } from '@/lib/unit-progress'

const PROGRAM_LIMIT = 5
const UNIT_LIMIT = 15
type UnitFact = Readonly<{ title: string; semester: number; complete: boolean }>
type ProgramFact = Readonly<{
  programTitle: string
  studyState: 'CURRENT' | 'GRADUATED' | 'EXPIRED'
  progress: { completed: number; total: number; percent: number }
  visibleUnits?: { rows: UnitFact[]; truncated: boolean }
}>
export type CampusStudyRead =
  | { status: 'ok'; scope: 'account' | 'program'; programs: ProgramFact[]; truncated: boolean }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

/** Academic progress keeps the original cohort denominator even when a
 * source is withdrawn. Unit descriptions never come from that aggregate:
 * only titles verified against the current release, version and semester
 * gate are returned. This does not mark progress or open a unit.
 */
export async function readCampusStudyFacts(
  programId?: string,
  includeUnitTitles = false,
  boundScope?:CampusBoundScope,
): Promise<CampusStudyRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if(!campusStudentScopeAllows(boundScope,user,programId))return {status:'not_accessible'}
    if(boundScope?.kind==='programme'&&!boundScope.enrollmentIds.length)return {status:'not_accessible'}
    const enrollments = await db.enrollment.findMany({
      where: { userId: user.id,...campusEnrollmentIdWhere(boundScope), status: { in: [...STUDY_READ_ENROLLMENT_STATUSES] }, ...(programId ? { programId } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: PROGRAM_LIMIT + 1,
      select: {
        id: true, programId: true, status: true, createdAt: true, academicStartedAt: true, extensionDays: true, renewedUntil: true,
        certificateNo: true, completedUnits: true, cohortCurriculumVersionId: true,
      },
    })
    if (programId && !enrollments.length) return { status: 'not_accessible' }
    const programs = await Promise.all(enrollments.slice(0, PROGRAM_LIMIT).map(async enrollment => {
      const academic = await getAcademicCohortScopeForEnrollment(db, enrollment)
      const selected = await db.program.findUniqueOrThrow({
        where: { id: enrollment.programId },
        select: {
          titleAr: true, ...studyPeriodFields,
          units: {
            where: academic.versionId ? { OR: [{ cohortCurriculumVersionId: null }, { cohortCurriculumVersionId: academic.versionId }] }
              : { cohortCurriculumVersionId: null },
            orderBy: [{ order: 'asc' }, { id: 'asc' }],
            select: { id: true, cohortCurriculumVersionId: true },
          },
        },
      })
      const stored: unknown = JSON.parse(enrollment.completedUnits || '[]')
      if (!Array.isArray(stored) || !stored.every((id): id is string => typeof id === 'string')) throw Error('INVALID_STUDY_PROGRESS')
      const measured = unitProgress(selected.units, academic.versionId, stored)
      const studyState = enrollmentArchiveMode({ ...enrollment, program: selected }) ?? 'CURRENT'
      const progress = { completed: measured.completedCount, total: measured.totalUnits, percent: measured.progress }
      const result: ProgramFact = { programTitle: selected.titleAr, studyState, progress }
      if (!includeUnitTitles) return result
      const visible = await db.program.findUniqueOrThrow({
        where: { id: enrollment.programId },
        select: {
          learningPlan: { select: { progressiveMaterialsEnabled: true } },
          books: { where: visibleStudyBooks(user.id), select: { id: true } },
        },
      })
      const current = await getCurrentCohortContentScope(db, user.id, enrollment.programId,new Date(),boundScope?enrollment.id:undefined)
      const bookIds = visible.books.map(book => book.id)
      const scope = current.versionId ? { OR: [{ cohortCurriculumVersionId: null }, { cohortCurriculumVersionId: current.versionId }] }
        : { cohortCurriculumVersionId: null }
      const restricted = visible.learningPlan?.progressiveMaterialsEnabled === true
      const audience: Prisma.UnitWhereInput = {
        programId: enrollment.programId, status: 'APPROVED', ...scope,
        ...(restricted ? { sourceBookId: { in: bookIds } } : {}),
      }
      // Gate on semester numbers before reading titles at all.
      const semesters = await db.unit.groupBy({ by: ['semester'], where: audience })
      const gate = await Promise.all(semesters.map(async ({ semester }) => ({
        semester, open: semester === 1 || (semester > 1 && (await progressionGate(db,
          { id: enrollment.id, userId: user.id, programId: enrollment.programId }, semester, selected.category)).open),
      })))
      const permittedSemesters = gate.filter(row => row.open).map(row => row.semester)
      const units = permittedSemesters.length ? await db.unit.findMany({
        where: { ...audience, semester: { in: permittedSemesters } },
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        select: { id: true, title: true, semester: true }, take: UNIT_LIMIT + 1,
      }) : []
      const completed = new Set(stored)
      return { ...result, visibleUnits: {
        rows: units.slice(0, UNIT_LIMIT).map(unit => ({
          title: unit.title, semester: unit.semester, complete: completed.has(unit.id),
        })),
        truncated: units.length > UNIT_LIMIT,
      } }
    }))
    if(boundScope){
      const ids=enrollments.slice(0,PROGRAM_LIMIT).map(e=>e.id)
      const current=await db.enrollment.findMany({where:{userId:user.id,id:{in:ids},status:{in:[...STUDY_READ_ENROLLMENT_STATUSES]}},select:{id:true}})
      if(current.length!==ids.length)return {status:'not_accessible'}
    }
    return { status: 'ok', scope: programId ? 'program' : 'account', programs, truncated: enrollments.length > PROGRAM_LIMIT }
  } catch {
    return { status: 'unavailable' }
  }
}

export async function verifyCampusStudyFacts(
  snapshot: string,
  programId?: string,
  includeUnits = false,
  boundScope?: CampusBoundScope,
): Promise<'ok' | 'denied' | 'changed' | 'unavailable'> {
  const fresh = await readCampusStudyFacts(programId, includeUnits, boundScope)
  if (fresh.status === 'not_accessible') return 'denied'
  if (fresh.status !== 'ok') return 'unavailable'
  return JSON.stringify(fresh.programs) === snapshot ? 'ok' : 'changed'
}
