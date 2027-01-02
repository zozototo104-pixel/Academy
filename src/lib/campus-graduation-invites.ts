import { createHash } from 'node:crypto'

export type InviteCandidate = {
  certificateId: string
  name: string
  program: string
  email: string
  received: boolean
  sentAt: string | null
  deliveryUncertain?: boolean
}
export type InviteStatus = 'unsent' | 'sent' | 'received' | 'review'
export const inviteMarkerPrefix = 'CAMPUS_GRAD_INVITE_'
export const inviteDeliveryPrefix = 'CAMPUS_GRAD_DELIVERY_'
export const pendingInvitation = 'PENDING'
export const inviteAddress = (email: string) => email.trim().toLowerCase()
export const inviteDeliveryKey = (email: string) =>
  inviteDeliveryPrefix + createHash('sha256').update(inviteAddress(email)).digest('hex')
export const inviteStatus = (c: InviteCandidate): InviteStatus =>
  c.received ? 'received' : c.sentAt ? 'sent' : c.deliveryUncertain ? 'review' : 'unsent'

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
  claim: (key: string) => Promise<boolean>
  send: (c: InviteCandidate) => Promise<'SENT' | 'RETRYABLE' | 'UNKNOWN'>
  mark: (key: string, sentAt: string) => Promise<void>
  release: (key: string) => Promise<void>
  now?: () => Date
}

/** A unique persisted claim precedes delivery; ambiguous outcomes are never retried. */
export async function sendGraduationInvites(candidates: InviteCandidate[], deps: InviteDeps) {
  const people = new Map<string, InviteCandidate>()
  let skipped = 0
  for (const c of candidates) {
    const email = inviteAddress(c.email)
    if (!email || inviteStatus(c) !== 'unsent' || people.has(email)) { skipped++; continue }
    people.set(email, { ...c, email })
  }
  let sent = 0, failed = 0, unconfirmed = 0
  for (const c of people.values()) {
    const key = inviteDeliveryKey(c.email)
    if (!await deps.claim(key)) { skipped++; continue }
    const outcome = await deps.send(c).catch(() => 'UNKNOWN' as const)
    if (outcome === 'UNKNOWN') { unconfirmed++; continue }
    try {
      if (outcome === 'RETRYABLE') {
        await deps.release(key)
        failed++
      } else {
        await deps.mark(key, (deps.now?.() || new Date()).toISOString())
        sent++
      }
    } catch {
      // Do not retry the provider when acceptance or the recorded state is uncertain.
      unconfirmed++
    }
  }
  return { sent, failed, skipped, unconfirmed }
}
