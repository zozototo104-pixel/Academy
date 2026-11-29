import { describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const read = (p: string) => readFileSync(join(root, p), 'utf8')

describe('duration + reminder guard', () => {
  test('schema: per-program max days, extension days, extension requests', () => {
    const schema = read('prisma/schema.prisma')
    expect(schema).toContain('maxStudyDays')
    expect(schema).toContain('extensionDays')
    expect(schema).toContain('model ProgramExtensionRequest')
    expect(schema).toContain('lastReminderAt')
    expect(existsSync(join(root, 'prisma/migrations/20261025140000_program_duration/migration.sql'))).toBe(true)
  })
  test('thesis settings are untouched by this package', () => {
    const settings = read('src/lib/settings.ts')
    expect(settings).toContain('THESIS_MIN_MONTHS')
    expect(settings).toContain('THESIS_MAX_MONTHS')
    const durationLib = read('src/lib/program-duration.ts')
    expect(durationLib).not.toContain('THESIS')
  })
  test('daily cron exists and is registered', () => {
    expect(existsSync(join(root, 'src/app/api/cron/student-reminders/route.ts'))).toBe(true)
    expect(read('vercel.json')).toContain('/api/cron/student-reminders')
    expect(read('src/app/api/cron/student-reminders/route.ts')).toContain('processDailyReminders')
  })
  test('reminder channels are platform + email only — never WhatsApp', () => {
    const lib = read('src/lib/student-reminders.ts')
    expect(lib.toLowerCase()).not.toContain('whatsapp')
    expect(lib).toContain('sendEmail')
    expect(lib).toContain('notify(')
  })
  test('close path uses EXPIRED and the platform final-grade formula', () => {
    const lib = read('src/lib/student-reminders.ts')
    expect(lib).toContain("status: 'EXPIRED'")
    expect(lib).toContain('calculateFinalGrade')
    expect(lib).not.toContain('CERTIFIED')
  })
  test('study schedule is sequential by semester and dashboard groups by semester', () => {
    expect(read('src/app/api/study-schedule/route.ts')).toContain('semesterBaseOffsets')
    const dashboard = read('src/components/aact/DashboardView.tsx')
    expect(dashboard).toContain('`${item.semester}:${item.week}`')
    expect(dashboard).toContain('الفصل {week.semester} — الأسبوع {week.week}')
  })
  test('reminder banner is red, pulsing, with the voice button next to it', () => {
    const banner = read('src/components/aact/StudentReminderBanner.tsx')
    expect(banner).toContain('border-red-500')
    expect(banner).toContain('animate-ping')
    expect(banner).toContain('استمع للتذكير')
    expect(banner).toContain('/api/ai/tts')
    expect(read('src/components/aact/DashboardView.tsx')).toContain('StudentReminderBanner')
  })
  test('manual refresh reloads the renewal list and selected program', () => {
    const banner = read('src/components/aact/StudentReminderBanner.tsx')
    expect(banner).toContain('onClick={() => void load(true)}')
    expect(banner).toContain('setRequests(nextRequests)')
    expect(banner).toContain('if (forceRefreshStudy) refreshRef.current?.()')
  })
  test('admin rules panel has the per-program max-days field', () => {
    const rules = read('src/components/aact/AdminRulesTab.tsx')
    expect(rules).toContain('المدة القصوى للدراسة (بالأيام)')
    expect(rules).toContain('maxStudyDays')
    expect(read('src/app/api/admin/program-rules/route.ts')).toContain('maxStudyDays')
  })
  test('extension request + decision APIs exist', () => {
    expect(existsSync(join(root, 'src/app/api/student/extension-requests/route.ts'))).toBe(true)
    expect(existsSync(join(root, 'src/app/api/admin/extension-requests/route.ts'))).toBe(true)
    expect(read('src/app/api/student/extension-requests/route.ts')).toContain('PENDING')
    expect(read('src/app/api/admin/extension-requests/route.ts')).toContain('validateRenewalScope(tx, enrollment, request.semester, now)')
    expect(read('src/lib/semester-lifecycle.ts')).toContain("enrollment.status === 'EXPIRED'")
  })
})

// Integration at the real route handlers and academic access guard,
// using an isolated database double; no production account or data.
test('scoped renewal HTTP journey: submit, list, approve, reject, reopen and expire', async () => {
  const day = 86_400_000
  const program = { category: 'DIPLOMA', maxStudyDays: 90, semestersCount: 2, titleAr: 'برنامج اختبار' }
  const student = { id: 'student-renewal', role: 'STUDENT', name: 'طالب اختبار' }
  const admin = { id: 'admin-renewal', role: 'ADMIN', name: 'إدارة اختبار' }
  let actor = student
  const enroll = (id: string, age: number, status = 'ACTIVE') => ({
    id, programId: 'program-' + id, userId: student.id, status, certificateNo: null,
    createdAt: new Date(Date.now() - age * day), extensionDays: 0, renewedUntil: null as Date | null, finalScore: 73, program,
  })
  const a = enroll('a', 60), b = enroll('b', 60), c = enroll('c', 100, 'EXPIRED')
  const d = { ...enroll('d', 100, 'COMPLETED'), certificateNo: 'ISSUED-1' }
  const rows = [a, b, c, d]
  const requests: any[] = []
  const notices: string[] = []
  const matches = (r: any, w: any) =>
    (w.id === undefined || r.id === w.id) &&
    (w.enrollmentId === undefined || r.enrollmentId === w.enrollmentId) &&
    (w.status === undefined || r.status === w.status) &&
    (w.semester === undefined || r.semester === w.semester) &&
    (!w.validUntil?.gt || r.validUntil > w.validUntil.gt) &&
    (w.validUntil?.not !== null || !!r.validUntil) &&
    (!w.OR || w.OR.some((s: any) => r.semester === s.semester))
  const client: any = {
    $queryRaw: async () => [], $executeRaw: async () => 0,
    $transaction: async (work: any) => work(client),
    enrollment: {
      findUnique: async ({ where }: any) => rows.find(e => e.id === where.id) || null,
      update: async ({ where, data }: any) => Object.assign(rows.find(e => e.id === where.id)!, data),
    },
    unit: { findMany: async () => [{ id: 'u1', semester: 1, order: 1 }, { id: 'u2', semester: 2, order: 2 }] },
    enrollmentSemesterState: { findMany: async () => [], findUnique: async () => null },
    semesterResultApproval: { findMany: async () => [], findUnique: async () => null },
    semesterDecision: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
    programExtensionRequest: {
      create: async ({ data }: any) => {
        const row = { id: 'request-' + (requests.length + 1), status: 'PENDING', validUntil: null, ...data }
        requests.push(row); return row
      },
      findFirst: async ({ where }: any) => requests.filter(r => matches(r, where)).sort((x, y) => Number(y.validUntil || 0) - Number(x.validUntil || 0))[0] || null,
      findMany: async ({ where }: any) => requests.filter(r => matches(r, where)).map(r => ({ ...r, user: { name: student.name, email: null }, program, enrollment: rows.find(e => e.id === r.enrollmentId) })),
      findUnique: async ({ where }: any) => {
        const r = requests.find(x => x.id === where.id)
        return r ? { ...r, user: { name: student.name, email: null }, program, enrollment: rows.find(e => e.id === r.enrollmentId) } : null
      },
      updateMany: async ({ where, data }: any) => {
        const found = requests.filter(r => matches(r, where))
        found.forEach(r => Object.assign(r, data))
        return { count: found.length }
      },
    },
  }
  mock.module('@/lib/db', () => ({ db: client }))
  mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor }))
  mock.module('@/lib/notify', () => ({
    audit: async () => {}, notify: async () => {},
    notifyAdmins: async (_type: string, title: string) => { notices.push(title) },
  }))
  mock.module('@/lib/mailer', () => ({
    sendEmail: async () => true,
    sendEmailDetailed: async () => 'SENT' as const,
    emailTemplate: () => '',
  }))
  const studentRoute = await import('../../src/app/api/student/extension-requests/route')
  const adminRoute = await import('../../src/app/api/admin/extension-requests/route')
  const { submissionWindowCheck, studyDeadline } = await import('../../src/lib/semester-lifecycle')
  const originalEnd = studyDeadline(a as any)
  const post = (body: object) => new NextRequest('http://localhost/api/renewal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const submit = (enrollmentId: string, semester: number | null) => studentRoute.POST(post({ enrollmentId, semester, requestedDays: 7, reason: 'سبب دراسي موثق للتجديد' }))
  const check = (e: typeof a, now = new Date()) => submissionWindowCheck(client, { enrollment: e, program, semester: 1, unitId: 'u1', now })
  const decide = (requestId: string, action: string, grantedDays = 7) => adminRoute.POST(post({ requestId, action, grantedDays }))
  expect((await check(a)).ok).toBe(false)
  expect((await submit(d.id, null)).status).toBe(409)
  const sent = await submit(a.id, 1)
  expect(sent.status).toBe(200)
  const id = (await sent.json()).request.id
  expect((await submit(a.id, 1)).status).toBe(200)
  expect(requests.length).toBe(1)
  expect(notices.filter(t => t === 'التماس تجديد جديد').length).toBe(1)
  expect((await check(a)).ok).toBe(false)
  const list = () => adminRoute.GET(new NextRequest('http://localhost/api/admin/extension-requests?status=PENDING'))
  expect((await list()).status).toBe(403)
  actor = admin
  expect((await (await list()).json()).requests.map((r: any) => r.id)).toEqual([id])
  const approval = await decide(id, 'APPROVE', 60)
  expect(approval.status).toBe(200)
  const end = new Date((await approval.json()).validUntil)
  expect(end).toEqual(originalEnd)
  expect(requests.find(r => r.id === id).grantedDays).toBe(60)
  expect((await check(a)).ok).toBe(true)
  expect((await check(b)).ok).toBe(false)
  expect((await check(a, end)).ok).toBe(false)
  expect(studyDeadline(a as any)).toEqual(originalEnd)
  expect(a.extensionDays).toBe(0)
  expect(a.finalScore).toBe(73)
  expect((await decide(id, 'APPROVE')).status).toBe(409)
  actor = student
  const rejected = await submit(b.id, 1)
  expect(rejected.status).toBe(200)
  const rejectedId = (await rejected.json()).request.id
  actor = admin
  expect((await decide(rejectedId, 'REJECT')).status).toBe(200)
  expect(requests.find(r => r.id === rejectedId).status).toBe('REJECTED')
  expect((await check(b)).ok).toBe(false)
  actor = student
  const whole = await submit(c.id, null)
  expect(whole.status).toBe(200)
  const wholeId = (await whole.json()).request.id
  expect((await check(c)).ok).toBe(false)
  actor = admin
  const wholeDecision = await decide(wholeId, 'APPROVE')
  expect(wholeDecision.status).toBe(200)
  const wholeEnd = new Date((await wholeDecision.json()).validUntil)
  expect(c.status).toBe('ACTIVE')
  expect(c.renewedUntil).toEqual(wholeEnd)
  expect(c.finalScore).toBe(73)
  expect((await check(c)).ok).toBe(true)
  expect((await check(c, wholeEnd)).ok).toBe(false)
})
