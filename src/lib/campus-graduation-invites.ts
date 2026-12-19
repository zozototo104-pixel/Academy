export type InviteCandidate = {
  certificateId: string
  name: string
  program: string
  email: string
  received: boolean
  sentAt: string | null
}
export type InviteStatus = 'unsent' | 'sent' | 'received'
export const inviteMarkerPrefix = 'CAMPUS_GRAD_INVITE_'
export const inviteStatus = (c: InviteCandidate): InviteStatus =>
  c.received ? 'received' : c.sentAt ? 'sent' : 'unsent'

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))

export function graduationInviteEmail(name: string, program: string, url: string) {
  const subject = 'دعوة إلى حفل تخرجك في مقر الأكاديمية الافتراضي'
  const text = [
    `عزيزي/عزيزتي ${name}،`,
    '',
    `يسرّ الأكاديمية الأمريكية للاستشارات والتدريب دعوتك إلى حفل التخرج الافتراضي الخاص بشهادتك في ${program}.`,
    'ادخل بحساب صاحب الشهادة السارية من الرابط التالي، ويمكنك استئناف الحفل حتى استلام الشهادة مرة واحدة:',
    url,
    '',
    'ننتظرك للاحتفاء بإنجازك.',
  ].join('\n')
  const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:1.9;color:#0f2b46">
    <h2>دعوة إلى حفل تخرجك 🎓</h2>
    <p>عزيزي/عزيزتي <strong>${esc(name)}</strong>،</p>
    <p>يسرّ الأكاديمية الأمريكية للاستشارات والتدريب دعوتك إلى حفل التخرج الافتراضي الخاص بشهادتك في <strong>${esc(program)}</strong>.</p>
    <p>ادخل بحساب صاحب الشهادة السارية، ويمكنك استئناف الحفل حتى استلام الشهادة مرة واحدة.</p>
    <p><a href="${esc(url)}" style="display:inline-block;background:#c9a227;color:#0f2b46;padding:12px 28px;border-radius:10px;font-weight:800;text-decoration:none">دخول حفل التخرج</a></p>
    <p>ننتظرك للاحتفاء بإنجازك.</p></div>`
  return { subject, text, html }
}

export type InviteDeps = {
  send: (c: InviteCandidate) => Promise<boolean>
  mark: (certificateId: string, sentAt: string) => Promise<void>
  now?: () => Date
}

/** Sends once per person: received/already-sent are skipped, duplicate
 *  certificates sharing one email get one email and all are marked. */
export async function sendGraduationInvites(candidates: InviteCandidate[], deps: InviteDeps) {
  const groups = new Map<string, InviteCandidate[]>()
  let skipped = 0
  for (const c of candidates) {
    if (inviteStatus(c) !== 'unsent' || !c.email) { skipped++; continue }
    const key = c.email.trim().toLowerCase()
    groups.set(key, [...(groups.get(key) || []), c])
  }
  let sent = 0, failed = 0
  const sentIds: string[] = []
  for (const group of groups.values()) {
    const ok = await deps.send(group[0]).catch(() => false)
    if (!ok) { failed += group.length; continue }
    const at = (deps.now?.() || new Date()).toISOString()
    for (const c of group) { await deps.mark(c.certificateId, at); sentIds.push(c.certificateId) }
    sent += group.length
  }
  return { sent, failed, skipped, sentIds }
}
