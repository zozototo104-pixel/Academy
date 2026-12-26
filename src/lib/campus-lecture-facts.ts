import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows} from '@/lib/campus-record-scope'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { getActiveLectureProgramIds } from '@/lib/lectures/access'
import { studentLectureAudience } from '@/lib/lectures/cohort-audience'
import { isLecturesEnabled } from '@/lib/lectures/config'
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

/** The official, currently entitled student schedule, not meeting entry.
 * Personal links, passcodes, recordings and attendance are never queried.
 * A scheduled or live flag is not confirmation of participation.
 */
export async function readCampusLectureFacts(programId?: string,boundScope?:CampusBoundScope): Promise<CampusLectureRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if(!campusStudentScopeAllows(boundScope,user,programId))return {status:'not_accessible'}
    if(boundScope&&!boundScope.enrollmentIds.length)return {status:'not_accessible'}
    if (!isLecturesEnabled()) return { status: 'disabled' }
    const entitled = (await getActiveLectureProgramIds(user.id,false,false,boundScope?.enrollmentIds)).filter(id => !programId || id === programId)
    if (!entitled.length) return { status: 'not_accessible' }

    const rows = await db.lectureSession.findMany({
      where: {
        series: studentLectureAudience(user.id, entitled,boundScope?.enrollmentIds), status: { in: ['SCHEDULED', 'LIVE'] },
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
  if (fresh.status === 'not_accessible') return 'denied'
  if (fresh.status !== 'ok') return 'unavailable'
  return JSON.stringify(fresh.sessions) === snapshot ? 'ok' : 'changed'
}
