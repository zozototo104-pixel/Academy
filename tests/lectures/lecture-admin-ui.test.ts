import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const cronRoute = readFileSync('src/app/api/cron/lecture-reminders/route.ts', 'utf8')
const adminUi = readFileSync('src/components/aact/AdminLectures.tsx', 'utf8')
const supervisorUi = readFileSync('src/components/aact/SupervisorView.tsx', 'utf8')
const vercelJson = readFileSync('vercel.json', 'utf8')

describe('lecture reminders cron route source guards', () => {
  test('requires the CRON_SECRET bearer token and the feature flag', () => {
    expect(cronRoute).toContain('process.env.CRON_SECRET')
    expect(cronRoute).toContain('`Bearer ${secret}`')
    expect(cronRoute).toContain('isLecturesEnabled()')
  })

  test('persists unique recipient events before sending and confirms only delivered reminders', () => {
    expect(cronRoute).toContain('reminder24hSentAt: null')
    expect(cronRoute).toContain('reminder15mSentAt: null')
    expect(cronRoute).toContain('FOR UPDATE')
    expect(cronRoute).toContain('skipDuplicates: true')
    expect(cronRoute.indexOf('notificationOutbox.createMany')).toBeLessThan(cronRoute.indexOf('await dispatchOutboxBatch'))
    expect(cronRoute.indexOf('await dispatchOutboxBatch')).toBeLessThan(cronRoute.indexOf('lectureSession.updateMany'))
    expect(cronRoute).toContain("row.status !== 'SENT' && !row.recipients.some(r => r.status === 'SENT')")
    expect(cronRoute).toContain('return claim.count === 1')
  })

  test('is registered in vercel.json on a 5-minute schedule', () => {
    expect(vercelJson).toContain('/api/cron/lecture-reminders')
    expect(vercelJson).toContain('"*/5 * * * *"')
  })
})

describe('lectures admin UI source guards', () => {
  test('all series-scope load branches supply typed assigned program ids', () => {
    expect(adminUi).toContain(".catch(() => ({ series: [] as SeriesScopeRow[], assignedProgramIds: [] as string[], cohortProgramIds: [] as string[] }))")
    expect(adminUi).toContain("Promise.resolve({ series: [] as SeriesScopeRow[], assignedProgramIds: [] as string[], cohortProgramIds: [] as string[] })")
  })

  test('talks only to the admin lectures endpoints', () => {
    for (const path of ['/api/admin/lectures/sessions/list', '/api/admin/lectures/videos/list', '/api/admin/lectures/series', '/api/admin/lectures/videos']) {
      expect(adminUi).toContain(path)
    }
    expect(adminUi).not.toContain('/api/my/')
  })

  test('carries the fixed provider-security notice and the unlisted advice', () => {
    expect(adminUi).toContain('غرفة الانتظار وكلمة المرور')
    expect(adminUi).toContain('غير المدرجة')
  })

  test('postpone converts the entered time in the series timezone', () => {
    expect(adminUi).toContain('zonedTimeToUtc')
  })

  test('admin and supervisor list returns the effective time-derived lecture status and filters it', () => {
    const list = readFileSync('src/app/api/admin/lectures/sessions/list/route.ts', 'utf8')
    expect(list).toContain('deriveEffectiveStatus(session, now)')
    expect(list).toContain('statusWhere')
    expect(list).toContain("status === 'ENDED'")
    expect(list).toContain('endsAt: { lt: now }')
    expect(list).toContain("status === 'LIVE'")
    expect(list).toContain('endsAt: { gte: now }')
    expect(list).toContain("status === 'RESCHEDULED'")
    expect(list).toContain('lecturerId: actor.id')
    expect(list).toContain('requireLectureManager()')
  })

  test('management view refreshes the effective status on the clock for admin and supervisor', () => {
    expect(adminUi).toContain('deriveEffectiveStatus(')
    expect(adminUi).toContain('setStatusClock(Date.now())')
    expect(adminUi).toContain('30_000')
    expect(adminUi).toContain('STATUS_META[actualStatus]')
    expect(supervisorUi).toContain('<AdminLectures surface="supervisor" />')
  })

  test('times cannot be edited directly; attendance confirm uses the PATCH endpoint', () => {
    expect(adminUi).toContain('تغيير الموعد يتم من زر «تأجيل» حصرًا')
    expect(adminUi).toContain('/attendance')
    expect(adminUi).toContain("'PRESENT'")
    expect(adminUi).toContain("'ABSENT'")
  })

  test('supervisor portal mounts the same guarded lectures screen in supervisor scope', () => {
    expect(supervisorUi).toContain('value="lectures"')
    expect(supervisorUi).toContain('<AdminLectures surface="supervisor" />')
    expect(adminUi).toContain("surface === 'supervisor'")
    expect(adminUi).toContain('/api/admin/lectures/series')
    expect(adminUi).toContain('showSupervisorSelect={surface === \'admin\'}')
    // 2026-11-13 (Haris, option B): first-series creation in an assigned
    // program is no longer admin-only — the old sentence below was replaced
    // by the new rule; the UI must say the supervisor CAN create there.
    expect(adminUi).toContain('يمكنك إنشاء سلسلة جديدة في أي من هذه البرامج')
    expect(adminUi).not.toContain('إنشاء أول سلسلة في أي برنامج يبقى من صلاحيات الإدارة')
  })
})
