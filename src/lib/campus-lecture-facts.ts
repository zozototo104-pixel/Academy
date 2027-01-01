import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows} from '@/lib/campus-record-scope'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { getActiveLectureProgramIds } from '@/lib/lectures/access'
import { studentLectureAudience } from '@/lib/lectures/cohort-audience'
import { isLecturesEnabled, isLecturesEnabledForProgram } from '@/lib/lectures/config'
import { isVerifiedStudent } from '@/lib/student-record-ownership'

const LIMIT = 12
type LectureFact = Readonly<{
  programTitle: string; title: string; lecturerName: string
  startsAt: string; endsAt: string; status: 'SCHEDULED' | 'LIVE'
}>
export type CampusLectureRead =
  | { status: 'ok'; scope: 'account' | 'program'; sessions: LectureFact[]; truncated: boolean }
  | { status: 'not_accessible' }
  | { status: 'disabled' }
  | { status: 'unavailable' }

type CampusLectureAccess =
  | { status: 'ok'; actorId: string; programIds: string[] }
  | { status: 'not_accessible' | 'disabled' | 'unavailable' }

/** Same live entitlement as the official embedded student lecture board,
 * intersected with the already verified dialogue scope. No schedule read or
 * change of enrollment, mode, entitlement or attendance. */
export async function readCampusLectureAccess(programId?: string, boundScope?: CampusBoundScope): Promise<CampusLectureAccess> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser({ propagateLookupFailure: true })
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if (!campusStudentScopeAllows(boundScope,user,programId)) return { status: 'not_accessible' }
    if (boundScope && !boundScope.enrollmentIds.length) return { status: 'not_accessible' }
    if (!isLecturesEnabled() || (programId && !isLecturesEnabledForProgram(programId))) return { status: 'disabled' }
    const programIds = (await getActiveLectureProgramIds(user.id,false,true,boundScope?.enrollmentIds)).filter(id => !programId || id === programId)
    return programIds.length ? { status: 'ok', actorId:user.id, programIds } : { status: 'not_accessible' }
  } catch {
    return { status: 'unavailable' }
  }
}

/** A local navigation decision only; an eligible account still must use the
 * independent official destination. No model selection grants access. */
export function campusLectureLinkBlock(status: CampusLectureAccess['status']):
  {outcome:'denied'|'unavailable';reason:string}|undefined {
  if (status === 'ok') return undefined
  if (status === 'disabled') return { outcome:'denied', reason:'ميزة المحاضرات المباشرة غير مفعّلة حاليًا في هذا النطاق.' }
  if (status === 'not_accessible') return { outcome:'denied', reason:'لا يظهر تسجيل نشط مؤهل للمحاضرات البشرية لهذا الحساب في البرنامج المطلوب.' }
  return { outcome:'unavailable', reason:'تعذّر التحقق من إتاحة خدمة المحاضرات الآن؛ أعد السؤال.' }
}

/** The official, currently entitled student schedule, not meeting entry.
 * Personal links, passcodes, recordings and attendance are never queried.
 * A scheduled or live flag is not confirmation of participation.
 */
export async function readCampusLectureFacts(programId?: string,boundScope?:CampusBoundScope): Promise<CampusLectureRead> {
  const access = await readCampusLectureAccess(programId,boundScope)
  if (access.status !== 'ok') return {status:access.status}
  try {
    const rows = await db.lectureSession.findMany({
      where: {
        series: studentLectureAudience(access.actorId, access.programIds,boundScope?.enrollmentIds), status: { in: ['SCHEDULED', 'LIVE'] },
        endsAt: { gt: new Date() },
      },
      select: {
        title: true, startsAt: true, endsAt: true, status: true,
        lecturer: { select: { name: true } },
        series: { select: { program: { select: { titleAr: true } }, supervisor: { select: { name: true } } } },
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: LIMIT + 1,
    })
    return { status: 'ok', scope: programId ? 'program' : 'account', truncated: rows.length > LIMIT,
      sessions: rows.slice(0, LIMIT).flatMap((session): LectureFact[] => {
        if (session.status !== 'SCHEDULED' && session.status !== 'LIVE') return []
        if (session.endsAt <= session.startsAt) return []
        return [{
          programTitle: session.series.program.titleAr, title: session.title,
          lecturerName: session.lecturer?.name ?? session.series.supervisor.name,
          startsAt: session.startsAt.toISOString(), endsAt: session.endsAt.toISOString(), status: session.status,
        }]
      }),
    }
  } catch {
    return { status: 'unavailable' }
  }
}

export async function verifyCampusLectureFacts(
  snapshot: string,
  programId?: string,
  boundScope?: CampusBoundScope,
): Promise<'ok' | 'denied' | 'changed' | 'unavailable'> {
  const fresh = await readCampusLectureFacts(programId, boundScope)
  if (fresh.status === 'not_accessible' || fresh.status === 'disabled') return 'denied'
  if (fresh.status !== 'ok') return 'unavailable'
  return JSON.stringify(fresh.sessions) === snapshot ? 'ok' : 'changed'
}
