import { db } from './db'
import { deriveMeetingStatus, isMeetingJoinOpen, meetingInviteProblem } from './admin-meetings'

// Shared with "My meetings". A claimed invitation belongs to the account,
// not to whichever enrollment is currently selected in the campus.
export async function accountMeetings(userId: string, now = new Date()) {
  const invites = await db.adminMeetingInvite.findMany({
    where: { claimedByUserId: userId },
    select: {
      id: true, inviteeName: true, expiresAt: true, revokedAt: true,
      meeting: { select: {
        id: true, title: true, startsAt: true, endsAt: true, timezone: true,
        provider: true, hostName: true, status: true,
      } },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  })
  return invites.filter(i => !meetingInviteProblem(i, now)).map(({ id, inviteeName, meeting }) => ({
    inviteId: id, inviteeName,
    meeting: { ...meeting, effectiveStatus: deriveMeetingStatus(meeting, now), joinOpen: isMeetingJoinOpen(meeting, now) },
  }))
}
