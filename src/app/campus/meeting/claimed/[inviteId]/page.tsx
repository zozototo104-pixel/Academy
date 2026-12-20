import { MeetingInviteView } from '@/components/aact/MeetingInviteView'

export const metadata = { robots: { index: false, follow: false }, referrer: 'no-referrer' as const }

// The official claimed-invitation endpoint rechecks the session and join window.
export default async function ClaimedMeeting({ params }: { params: Promise<{ inviteId: string }> }) {
  const { inviteId } = await params
  return <MeetingInviteView inviteId={inviteId} presentation="campus" />
}
