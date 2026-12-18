// Derive the same local appointment for
// inbox, email and hall even when the clock changes overnight.
const local = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Gaza', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
})
const date = new Intl.DateTimeFormat('ar', { timeZone: 'UTC', dateStyle: 'full' })
export function graduationInvitation(cert: { id: string; issuedAt: Date }) {
  const parts = Object.fromEntries(local.formatToParts(cert.issuedAt).map(p => [p.type, Number(p.value)]))
  const day = Date.UTC(parts.year, parts.month - 1, parts.day + (parts.hour >= 18 ? 1 : 0))
  const appointment = 'الموعد المقترح يوم ' + date.format(day) + '، الساعة ٦ مساءً بتوقيت غزة، ويمكنك الدخول قبله'
  return {
    appointment, href: '/campus/graduation/' + encodeURIComponent(cert.id),
    message: 'ندعوك لحفل تخرّجك الافتراضي. ' + appointment + '. ادخل بحساب الطالب. يُتاح الحفل مرة واحدة لكل شهادة وينتهي بالاستلام.',
  }
}
