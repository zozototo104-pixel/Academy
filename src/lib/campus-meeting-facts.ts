import { deriveMeetingStatus } from '@/lib/admin-meetings'
import { getCurrentUser } from '@/lib/auth'
import { humanRecipientAvailable } from '@/lib/campus-meeting'
import { meetingAllowed } from '@/lib/campus-membership'
import { bookingStatus, officeSlotMs } from '@/lib/campus-office'
import { db } from '@/lib/db'
import { isVerifiedStudent, studentAdmissionOwnershipWhere } from '@/lib/student-record-ownership'

const LIMIT = 12
type CampusMeetingKind = 'all' | 'personal' | 'advisor'
type PersonalMeeting = Readonly<{ title: string; startsAt: string; endsAt: string; state: 'SCHEDULED' | 'LIVE' }>
type AdvisorMeeting = Readonly<{
  programTitle: string; startsAt: string; state: 'requested' | 'confirmed' | 'current'
}>
export type CampusMeetingRead =
  | { status: 'ok'; personal?: { meetings: PersonalMeeting[]; truncated: boolean }
      advisor?: { appointments: AdvisorMeeting[]; truncated: boolean } }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

/** The classroom program never filters or grants a claimed personal invite.
 * Advisor times instead need the verified student's exact current assignment.
 * Reading either calendar does not join a room or expose an entry token.
 */
export async function readCampusMeetingFacts(programId?: string, kind: CampusMeetingKind = 'all'): Promise<CampusMeetingRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE') return { status: 'not_accessible' }
    const wantsAdvisor = kind !== 'personal' && isVerifiedStudent(user)
    if (kind === 'advisor' && !wantsAdvisor) return { status: 'not_accessible' }
    const now = new Date()
    const [personal, advisor] = await Promise.all([
      kind === 'advisor' ? undefined : (async () => {
        const rows = await db.adminMeetingInvite.findMany({
          where: {
            claimedByUserId: user.id, revokedAt: null, expiresAt: { gt: now },
            meeting: { status: 'SCHEDULED', endsAt: { gte: now } },
          },
          select: { meeting: { select: { title: true, status: true, startsAt: true, endsAt: true } } },
          // Multiple valid claims for one meeting consume a single calendar slot.
          distinct: ['meetingId'],
          orderBy: [{ meeting: { startsAt: 'asc' } }, { meetingId: 'asc' }, { id: 'asc' }], take: LIMIT + 1,
        })
        return { meetings: rows.slice(0, LIMIT).flatMap(({ meeting }): PersonalMeeting[] => {
          if (meeting.endsAt <= meeting.startsAt) return []
          const state = deriveMeetingStatus(meeting, now)
          return state === 'SCHEDULED' || state === 'LIVE'
            ? [{ title: meeting.title, startsAt: meeting.startsAt.toISOString(), endsAt: meeting.endsAt.toISOString(), state }]
            : []
        }), truncated: rows.length > LIMIT }
      })(),
      !wantsAdvisor ? undefined : (async () => {
        const scope = {
          ...studentAdmissionOwnershipWhere(user),
          ...(programId ? { programId } : { programId: { not: null } }),
        }
        const rows = await db.admissionApplication.findMany({
          where: scope, select: {
            id: true, programId: true, program: true, status: true, supervisionMode: true,
            supervisor: { select: { id: true, status: true, role: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LIMIT + 1,
        })
        const current = rows.slice(0, LIMIT).filter((row, index) => row.programId &&
          rows.findIndex(candidate => candidate.programId === row.programId) === index)
        const owners = current.flatMap(app => app.programId && app.supervisor && humanRecipientAvailable(app, app.supervisor.id)
          ? [{ ...app, programId: app.programId, host: app.supervisor.id }] : [])
        const found = owners.length ? await db.campusOfficeLine.findMany({
          where: {
            visitor: user.id, scope: 'advisor', booking: { in: ['confirmed', 'requested'] },
            appointment: { gt: new Date(+now - officeSlotMs) },
            OR: owners.map(row => ({ reference: row.id, host: row.host })),
          },
          select: { reference: true, host: true, appointment: true, booking: true },
          orderBy: [{ appointment: 'asc' }, { id: 'asc' }], take: LIMIT + 1,
        }) : []
        const byReference = new Map(owners.map(app => [app.id, app]))
        const appointments = await Promise.all(found.slice(0, LIMIT).map(async (slot): Promise<AdvisorMeeting | null> => {
          const app = byReference.get(slot.reference)
          const state = bookingStatus(slot, now)
          if (!app || app.host !== slot.host || !slot.appointment || !state || state === 'expired') return null
          if (!await meetingAllowed({ userId: user.id, programId: app.programId, supervisorId: app.host })) return null
          return { programTitle: app.program, startsAt: slot.appointment.toISOString(), state }
        }))
        return { appointments: appointments.filter((row): row is AdvisorMeeting => row !== null),
          truncated: rows.length > LIMIT || found.length > LIMIT }
      })(),
    ])
    return { status: 'ok', ...(personal ? { personal } : {}), ...(advisor ? { advisor } : {}) }
  } catch {
    return { status: 'unavailable' }
  }
}
