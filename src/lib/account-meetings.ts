import { db } from './db'
import { deriveMeetingStatus, isMeetingJoinOpen, meetingInviteProblem } from './admin-meetings'

// Shared with "My meetings". A claimed invitation belongs to the account,
// not to whichever enrollment is currently selected in the campus.
export async function accountMeetings(userId: string, now = new Date(), startsThrough?: Date) {
  const invites = await db.adminMeetingInvite.findMany({
    where: {
      claimedByUserId: userId,
      // Campus reminders need current invitations before applying the list cap.
      ...(startsThrough ? {
        revokedAt: null,
        expiresAt: { gt: now },
        meeting: { status: { not: 'CANCELLED' as const }, startsAt: { lte: startsThrough }, endsAt: { gt: now } },
      } : {}),
    },
    select: {
      id: true, inviteeName: true, expiresAt: true, revokedAt: true,
      meeting: { select: {
        id: true, title: true, startsAt: true, endsAt: true, timezone: true,
        provider: true, hostName: true, status: true,
      } },
    },
    orderBy: startsThrough
      ? [{ meeting: { startsAt: 'asc' } }, { id: 'asc' }]
      : { createdAt: 'desc' },
    take: 100,
  })
  return invites.filter(i => !meetingInviteProblem(i, now)).map(({ id, inviteeName, meeting }) => ({
    inviteId: id, inviteeName,
    meeting: { ...meeting, effectiveStatus: deriveMeetingStatus(meeting, now), joinOpen: isMeetingJoinOpen(meeting, now) },
  }))
}
