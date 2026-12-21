import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { isStudyAdmission } from '@/lib/admission-stats'
import { humanRecipientAvailable } from '@/lib/campus-meeting'
import { isVerifiedStudent, studentAdmissionOwnershipWhere } from '@/lib/student-record-ownership'

const LIMIT = 6
type SupervisionFact = Readonly<{
  programTitle: string
  scopeState: 'verified' | 'ambiguous'
  mode: 'AI' | 'HUMAN' | 'HYBRID' | 'UNVERIFIED'
  supervisor: { state: 'verified'; name: string; messages: number } | { state: 'unverified' }
  visibleResearchMessages: number | null
}>
export type CampusSupervisionRead =
  | { status: 'ok'; scope: 'account' | 'program'; supervision: SupervisionFact[]; truncated: boolean }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

/** A student's own supervision projection. Thread counts are not unread
 * counts. No note text, staff notes, proposed grades/dates, or admin thread
 * fields are read or made available to campus dialogue.
 */
export async function readCampusSupervisionFacts(programId?: string): Promise<CampusSupervisionRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    const ownerScope = { ...studentAdmissionOwnershipWhere(user),
      status: { in: ['SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED'] } }
    const admissions = await db.admissionApplication.findMany({
      where: { ...ownerScope, programId: programId ?? { not: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LIMIT + 1,
      select: {
        id: true, program: true, programId: true, supervisionMode: true, status: true,
        programRef: { select: { slug: true, category: true } },
        supervisor: { select: { id: true, name: true, role: true, status: true } },
      },
    })
    const records = admissions.slice(0, LIMIT).filter(app => !!app.programId && !!app.programRef && isStudyAdmission(app))
    const seen = new Set<string | null>()
    if (programId && !records.length) return { status: 'not_accessible' }
    const distinct = records.filter(app => {
      if (seen.has(app.programId)) return false
      seen.add(app.programId)
      return true
    })
    const supervision = await Promise.all(distinct.map(async (app): Promise<SupervisionFact> => {
      // Do not choose a supervisor between competing records of one program,
      // including a second record outside the display cap.
      if (await db.admissionApplication.count({ where: { ...ownerScope, programId: app.programId } }) !== 1) {
        return { programTitle: app.program, scopeState: 'ambiguous', mode: 'UNVERIFIED',
          visibleResearchMessages: null, supervisor: { state: 'unverified' } }
      }
      const mode = app.supervisionMode === 'AI' || app.supervisionMode === 'HUMAN' || app.supervisionMode === 'HYBRID'
        ? app.supervisionMode : 'UNVERIFIED'
      const active = app.supervisor && humanRecipientAvailable(app, app.supervisor.id) ? app.supervisor : null
      const [messages, theses] = await Promise.all([
        active ? db.supervisorChannelMessage.count({ where: {
          admissionId: app.id, studentId: user.id, scope: 'SUPERVISION',
          senderRole: 'SUPERVISOR', senderId: active.id, supervisorId: active.id,
        } }) : null,
        db.thesisSubmission.findMany({
          where: { admissionId: app.id, userId: user.id },
          select: { id: true }, take: 2,
        }),
      ])
      const visibleResearchMessages = theses.length === 1 ? await db.thesisSupervisionEntry.count({ where: {
        thesisId: theses[0].id, visibleToStudent: true, kind: 'MESSAGE', authorRole: 'SUPERVISOR',
      } }) : null
      return {
        programTitle: app.program, scopeState: 'verified', mode, visibleResearchMessages,
        supervisor: active && messages !== null
          ? { state: 'verified', name: active.name, messages }
          : { state: 'unverified' },
      }
    }))
    return { status: 'ok', scope: programId ? 'program' : 'account', supervision, truncated: admissions.length > LIMIT }
  } catch {
    return { status: 'unavailable' }
  }
}
