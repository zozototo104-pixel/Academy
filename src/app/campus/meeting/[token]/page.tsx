import type { Metadata } from 'next'
import { MeetingInviteView } from '@/components/aact/MeetingInviteView'

export const metadata: Metadata = {
  title: 'دعوة إلى اجتماع في مقر الأكاديمية',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default async function CampusMeetingInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return <MeetingInviteView token={token} presentation="campus" />
}
