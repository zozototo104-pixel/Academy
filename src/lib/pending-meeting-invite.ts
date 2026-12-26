// مؤشر «دعوة اجتماع بانتظار الإكمال» — يُحفظ في متصفح الضيف نفسه
// (localStorage لأنه يجب أن ينجو من رحلة تأكيد البريد وتسجيل الدخول
// عبر تبويبات مختلفة). الرمز نفسه ليس سرًا إضافيًا: رابط الدعوة هو
// الاعتماد أصلًا ويتنقّل بالرسائل. صلاحية المؤشر 24 ساعة، ويُمسح
// عند إتمام الاستلام. يستعمله: صفحة الدعوة (ضبطًا واستلامًا
// تلقائيًا) وشاشتا الدخول (العودة بالضيف إلى اجتماعه بعد الدخول).

import { meetingInvitePath, type MeetingInvitePresentation } from './meeting-invite-destinations'

const KEY = 'aact_pending_meeting_invite'
const MAX_AGE_MS = 24 * 60 * 60 * 1000

export function setPendingMeetingInvite(token: string, presentation: MeetingInvitePresentation = 'platform') {
  try {
    if (token) localStorage.setItem(KEY, JSON.stringify({ token, presentation, at: Date.now() }))
  } catch { /* ignore */ }
}

function getPendingMeetingInvite(): { token: string; presentation: MeetingInvitePresentation } | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed?.token || Date.now() - Number(parsed.at || 0) > MAX_AGE_MS) {
      localStorage.removeItem(KEY)
      return null
    }
    return { token: String(parsed.token), presentation: parsed.presentation === 'campus' ? 'campus' : 'platform' }
  } catch {
    return null
  }
}

export function peekPendingMeetingInvite() {
  return getPendingMeetingInvite()?.token ?? null
}

export function pendingMeetingInvitePath(token: string) {
  const invite = getPendingMeetingInvite()
  return meetingInvitePath(token, invite?.token === token ? invite.presentation : 'platform')
}

export function clearPendingMeetingInvite() {
  try {
    localStorage.removeItem(KEY)
  } catch { /* ignore */ }
}
