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
    createdAt: new Date(Date.now() - age * day), academicStartedAt: null, extensionDays: 0, renewedUntil: null as Date | null, finalScore: 73, program,
  })
  const a = enroll('a', 60), b = enroll('b', 60), c = enroll('c', 60), e = enroll('e', 60)
  const d = { ...enroll('d', 100, 'COMPLETED'), certificateNo: 'ISSUED-1' }
  const early = enroll('early', 20)
  const rows = [a, b, c, d, e, early]
  const requests: any[] = []
  const notices: string[] = []
  const matches = (r: any, w: any) =>
    (w.id === undefined || r.id === w.id) &&
    (w.enrollmentId === undefined || r.enrollmentId === w.enrollmentId) &&
    (w.status === undefined || (w.status?.not!==undefined?r.status!==w.status.not:r.status === w.status)) &&
    (w.userId===undefined||r.userId===w.userId) &&
    (w.programId===undefined||r.programId===w.programId) &&
    (w.semester === undefined || (w.semester?.not === null ? r.semester !== null : r.semester === w.semester)) &&
    (!w.validUntil?.gt || r.validUntil > w.validUntil.gt) &&
    (w.validUntil?.not !== null || !!r.validUntil) &&
    (!w.OR || w.OR.some((s: any) => r.semester === s.semester))
  const client: any = {
    $queryRaw: async () => [], $executeRaw: async () => 0,
    $transaction: async (work: any) => work(client),
    user:{
      findUnique:async({where}:any)=>[student,admin].filter(u=>u.id===where.id).map(u=>({...u,status:'ACTIVE',email:null}))[0]??null,
      findMany:async()=>[{...admin,status:'ACTIVE',email:null}],
    },
    program:{findUnique:async()=>program},
    notification:{
      create:async({data}:any)=>{notices.push(data.title);return data},
      createMany:async({data}:any)=>{notices.push(...data.map((d:any)=>d.title));return {count:data.length}},
    },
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
  const directRoute = await import('../../src/app/api/admin/enrollments/extend/route')
  const { submissionWindowCheck, studyDeadline } = await import('../../src/lib/semester-lifecycle')
  const { addDays } = await import('../../src/lib/program-duration')
  const originalEnd = studyDeadline(a as any)
  if (!originalEnd) throw new Error('Duration fixture must have a program deadline')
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
  if (!originalEnd) throw new Error('Timed program must have an original study deadline')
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
  // A pending semester request becomes stale when its program expires.
  const stale = await submit(c.id, 1)
  expect(stale.status).toBe(200)
  const staleId = (await stale.json()).request.id
  const other = await submit(b.id, 1)
  expect(other.status).toBe(200)
  const otherId = (await other.json()).request.id
  const directStale = await submit(e.id, 1)
  expect(directStale.status).toBe(200)
  const directStaleId = (await directStale.json()).request.id
  c.createdAt = new Date(Date.now() - 100 * day); c.status = 'EXPIRED'
  e.createdAt = new Date(Date.now() - 100 * day); e.status = 'EXPIRED'
  const whole = await submit(c.id, null)
  expect(whole.status).toBe(200)
  const wholeId = (await whole.json()).request.id
  expect((await check(c)).ok).toBe(false)
  actor = admin
  expect((await decide(staleId, 'APPROVE')).status).toBe(409)
  expect(requests.find(r => r.id === staleId).status).toBe('PENDING')
  const wholeDecision = await decide(wholeId, 'APPROVE')
  expect(wholeDecision.status).toBe(200)
  const wholeEnd = new Date((await wholeDecision.json()).validUntil)
  expect(c.status).toBe('ACTIVE')
  expect(c.renewedUntil).toEqual(wholeEnd)
  expect(c.finalScore).toBe(73)
  expect((await check(c)).ok).toBe(true)
  expect((await check(c, wholeEnd)).ok).toBe(false)
  const superseded = requests.find(r => r.id === staleId)
  expect(superseded.status).toBe('SUPERSEDED')
  expect(superseded.decidedById).toBe(admin.id)
  expect(superseded.reason).toBe('سبب دراسي موثق للتجديد')
  expect(superseded.requestedDays).toBe(7)
  expect((await decide(staleId, 'APPROVE')).status).toBe(409)
  expect(requests.find(r => r.id === otherId).status).toBe('PENDING')
  expect(requests.find(r => r.id === rejectedId).status).toBe('REJECTED')
  expect(requests.find(r => r.id === id).status).toBe('APPROVED')
  expect(requests.find(r => r.id === directStaleId).status).toBe('PENDING')
  expect((await directRoute.POST(post({ enrollmentId: e.id, semester: null, days: 7 }))).status).toBe(200)
  expect(requests.find(r => r.id === directStaleId).status).toBe('SUPERSEDED')
  expect(e.status).toBe('ACTIVE')
  expect((await check(e)).ok).toBe(true)
  expect((await (await list()).json()).requests.map((r: any) => r.id)).toEqual([otherId])

  // The student may request a whole-program extension before expiry.
  // Both admin approval and repeated direct extensions add to the existing
  // end date, never replace remaining days with a shorter interval from today.
  const earlyEnd = studyDeadline(early as any)
  if (!earlyEnd) throw new Error('Expected a timed early renewal fixture')
  actor = student
  const earlyRequest = await submit(early.id, null)
  expect(earlyRequest.status).toBe(200)
  const earlyId = (await earlyRequest.json()).request.id
  expect(early.renewedUntil).toBeNull()
  actor = admin
  const earlyApproval = await decide(earlyId, 'APPROVE', 7)
  expect(earlyApproval.status).toBe(200)
  const extendedEnd = addDays(earlyEnd, 7)
  expect(new Date((await earlyApproval.json()).validUntil)).toEqual(extendedEnd)
  expect(early.renewedUntil).toEqual(extendedEnd)
  expect((await directRoute.POST(post({ enrollmentId: early.id, semester: null, days: 3 }))).status).toBe(200)
  expect(early.renewedUntil).toEqual(addDays(extendedEnd, 3))
  expect(early.status).toBe('ACTIVE')
  expect(early.finalScore).toBe(73)
  expect(early.extensionDays).toBe(0)
  expect((await check(early, addDays(extendedEnd, 3))).ok).toBe(false)

  // An unlimited program must never become time-limited due to an extension.
  const unlimited = { ...enroll('unlimited', 10), program: { ...program, category: 'CERTIFICATE', maxStudyDays: 0 } }
  rows.push(unlimited)
  expect(studyDeadline(unlimited as any)).toBeNull()
  const beforeUnlimited = requests.length
  actor = student
  expect((await submit(unlimited.id, null)).status).toBe(409)
  actor = admin
  expect((await directRoute.POST(post({ enrollmentId: unlimited.id, semester: null, days: 7 }))).status).toBe(409)
  expect(requests.length).toBe(beforeUnlimited)
  expect(unlimited.renewedUntil).toBeNull()
  expect(studyDeadline(unlimited as any)).toBeNull()
  expect((await (await list()).json()).requests.map((r: any) => r.id)).toEqual([otherId])
})
