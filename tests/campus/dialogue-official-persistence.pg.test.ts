import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const opt = process.env.AACT_CAMPUS_DIALOGUE_PG_PROOF === '1'
const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (opt) {
  if (!url) throw Error('Disposably provisioned flexible_ci is required')
  const target = new URL(url)
  if (
    target.protocol !== 'postgresql:' ||
    target.hostname !== '127.0.0.1' ||
    target.port !== '5432' ||
    target.pathname !== '/flexible_ci'
  ) {
    throw Error('This dialogue persistence test accepts only loopback /flexible_ci')
  }
}

const db = new PrismaClient({
  datasources: { db: { url: opt && url ? url : 'postgresql://unused@127.0.0.1:1/flexible_ci' } },
})
const tag = 'dialogue-pg-' + crypto.randomUUID().slice(0, 12)
const p1 = tag + '-p1'
const p2 = tag + '-p2'
const u1 = tag + '-unit1'
const e1 = tag + '-exam1'
const b1 = tag + '-book1'

type TestActor = { id: string; name: string; role: string; status: string; email: string; emailVerifiedAt: Date }
const singleStudent: TestActor = {
  id: tag + '-student-single',
  name: 'Single Student QA',
  role: 'STUDENT',
  status: 'ACTIVE',
  email: tag + '-single@example.test',
  emailVerifiedAt: new Date(),
}
const multiStudent: TestActor = {
  id: tag + '-student-multi',
  name: 'Multi Student QA',
  role: 'STUDENT',
  status: 'ACTIVE',
  email: tag + '-multi@example.test',
  emailVerifiedAt: new Date(),
}
const actors = [singleStudent.id, multiStudent.id]
const session = new AsyncLocalStorage<TestActor>()
const modelPlan = new AsyncLocalStorage<(opts: { system: string; history: { role: string; text: string }[] }) => string>()

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({
  getCurrentUser: async () => session.getStore() ?? null,
  getSessionUserForStatus: async () => session.getStore() ?? null,
  requireUser: async () => {
    const actor = session.getStore()
    if (!actor) throw Error('UNAUTHORIZED')
    return actor
  },
}))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-hub', () => ({
  deskProfile: async () => ({ ai: true, voice: false, faq: [], instructions: '' }),
  countCampus: async () => null,
}))
mock.module('@/lib/platform-agent', () => ({
  buildCampusPublicKnowledge: async () => '',
  buildPlatformAgentSystem: () => 'نظام',
}))
mock.module('@/lib/text-ai', () => ({
  textAiComplete: async (opts: { system: string; history: { role: string; text: string }[] }) => {
    const handler = modelPlan.getStore()
    if (!handler) throw Error('NO_MODEL_PLAN')
    return handler(opts)
  },
}))

const talkRoute = await import('../../src/app/api/campus/talk/route')
const reopenRoute = await import('../../src/app/api/reopen-appeals/route')

let verified = false
let enrollment1Id = ''
let admissionSingleId = ''

beforeAll(async () => {
  if (!opt) return
  const [target] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (target?.name !== 'flexible_ci') throw Error('Wrong test database')
  verified = true

  await db.user.createMany({
    data: [singleStudent, multiStudent].map(u => ({ ...u, password: 'fixture-never-login' })),
  })
  await db.program.createMany({
    data: [
      { id: p1, slug: p1, titleAr: 'برنامج التدريب الإداري', category: 'DIPLOMA', description: 'Synthetic PG proof P1', active: true, registrationStatus: 'OPEN' },
      { id: p2, slug: p2, titleAr: 'برنامج القيادة الحديثة', category: 'MASTERS', description: 'Synthetic PG proof P2', active: true, registrationStatus: 'OPEN' },
    ],
  })
  const enr = await db.enrollment.create({
    data: {
      userId: singleStudent.id,
      programId: p1,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
      academicStartedAt: new Date(Date.now() - 86_400_000),
    },
  })
  enrollment1Id = enr.id
  await db.enrollmentSemesterState.create({
    data: {
      enrollmentId: enr.id,
      semester: 1,
      status: 'OPEN',
      openedAt: new Date(Date.now() - 86_400_000),
      submissionDeadline: new Date(Date.now() + 7 * 86_400_000),
    },
  })
  await db.unit.create({
    data: {
      id: u1,
      programId: p1,
      order: 1,
      semester: 1,
      status: 'APPROVED',
      title: 'وحدة التخطيط الاستراتيجي',
      content: JSON.stringify([{ heading: 'مقدمة', body: 'نص مرجعي محمي أثناء الامتحان' }]),
    },
  })
  await db.exam.create({
    data: {
      id: e1,
      unitId: u1,
      title: 'امتحان الوحدة الأولى',
      status: 'READY',
      passScore: 60,
    },
  })
  await db.book.create({
    data: {
      id: b1,
      programId: p1,
      title: 'مرجع الحوكمة السري',
      contentText: 'شرح مفصل عن الحوكمة والشفافية لا يجب ظهوره أثناء الامتحان',
    } as never,
  }).catch(async () => {
    await db.book.create({
      data: { id: b1, programId: p1, title: 'مرجع الحوكمة السري' },
    })
  })
  await db.setting.create({
    data: { key: 'CAMPUS_READ_' + b1, value: 'read' },
  }).catch(() => null)

  // Seed two open invoices (APPLICATION_FEE and TUITION) for singleStudent
  const adm1 = await db.admissionApplication.create({
    data: {
      userId: singleStudent.id,
      reference: tag + '-ADM-1',
      fullName: singleStudent.name,
      email: singleStudent.email,
      phone: '0590000001',
      country: 'PS',
      education: 'BACHELOR',
      program: 'برنامج التدريب الإداري',
      programId: p1,
      studyModeChoice: 'AI_SELF_STUDY',
      status: 'APPROVED',
    },
  })
  admissionSingleId = adm1.id
  await db.payment.createMany({
    data: [
      {
        userId: singleStudent.id,
        admissionId: adm1.id,
        enrollmentId: enr.id,
        invoiceNo: tag + '-INV-APP',
        purpose: 'APPLICATION_FEE',
        description: 'Application fee',
        amount: 50,
        amountCents: 5000,
        currency: 'USD',
        status: 'UNPAID',
      },
      {
        userId: singleStudent.id,
        admissionId: adm1.id,
        enrollmentId: enr.id,
        invoiceNo: tag + '-INV-TUITION',
        purpose: 'TUITION',
        description: 'Tuition fee',
        amount: 450,
        amountCents: 45000,
        currency: 'USD',
        status: 'UNPAID',
      },
    ],
  })

  // Seed two applications for multiStudent
  await db.admissionApplication.createMany({
    data: [
      {
        userId: multiStudent.id,
        reference: tag + '-ADM-M1',
        fullName: multiStudent.name,
        email: multiStudent.email,
        phone: '0590000002',
        country: 'PS',
        education: 'BACHELOR',
        program: 'برنامج التدريب الإداري',
        programId: p1,
        studyModeChoice: 'AI_SELF_STUDY',
        status: 'UNDER_REVIEW',
      },
      {
        userId: multiStudent.id,
        reference: tag + '-ADM-M2',
        fullName: multiStudent.name,
        email: multiStudent.email,
        phone: '0590000002',
        country: 'PS',
        education: 'BACHELOR',
        program: 'برنامج القيادة الحديثة',
        programId: p2,
        studyModeChoice: 'HUMAN_LECTURER',
        status: 'WAITLIST',
      },
    ],
  })
})

afterAll(async () => {
  if (verified) {
    await db.examAttempt.deleteMany({ where: { userId: { in: actors } } })
    await db.reopenAppeal.deleteMany({ where: { userId: { in: actors } } })
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { contains: tag } } }).catch(() => null)
    await db.notification.deleteMany({ where: { userId: { in: actors } } })
    await db.payment.deleteMany({ where: { userId: { in: actors } } })
    await db.admissionApplication.deleteMany({ where: { userId: { in: actors } } })
    await db.enrollmentSemesterState.deleteMany({ where: { enrollmentId: enrollment1Id } })
    await db.enrollment.deleteMany({ where: { userId: { in: actors } } })
    await db.setting.deleteMany({ where: { key: 'CAMPUS_READ_' + b1 } })
    await db.book.deleteMany({ where: { id: b1 } })
    await db.exam.deleteMany({ where: { id: e1 } })
    await db.unit.deleteMany({ where: { id: u1 } })
    await db.program.deleteMany({ where: { id: { in: [p1, p2] } } })
    await db.user.deleteMany({ where: { id: { in: actors } } })
  }
  await db.$disconnect()
})

const composeFromTokens = (opts: { history: { role: string; text: string }[] }) => {
  const frames = [...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
  return JSON.stringify({
    nonce: frames[0][2],
    parts: frames.map(f => ({
      index: Number(f[3]),
      text: 'من السجل الرسمي: ' + [...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m => m[0]).join(' | '),
    })),
  })
}

async function askCampus(actor: TestActor, question: string, decision: Record<string, unknown>, desk = 'reception') {
  return session.run(actor, () =>
    modelPlan.run(
      opts =>
        opts.system.includes('عقل فهم واحد مشترك')
          ? JSON.stringify({
              mode: 'tools',
              decisions: [{ index: 1, text: question, polarity: 'positive', owner: 'self', ...decision }],
            })
          : composeFromTokens(opts),
      async () => {
        const res = await talkRoute.POST(
          new NextRequest('http://localhost/api/campus/talk', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ desk, question }),
          }),
        )
        return { status: res.status, body: await res.json() }
      },
    ),
  )
}

const needed = opt ? test : test.skip

needed('action request never writes DB; explicit POST /api/reopen-appeals persists and reviews.status reads it back from PostgreSQL', async () => {
  // 1. Talk action returns confirmation_required with official appeals route and 0 DB writes
  const actionRes = await askCampus(
    singleStudent,
    'افتحلي صفحة الالتماسات',
    { scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'only' } },
    'exams-appeals',
  )
  expect(actionRes.status).toBe(200)
  expect(actionRes.body.outcome).toBe('confirmation_required')
  expect(actionRes.body.parts[0].actions).toEqual([
    { href: `/dashboard/program/${p1}?section=appeals`, label: 'فتح الالتماسات والمراجعات داخل المقر' },
  ])
  expect(await db.reopenAppeal.count({ where: { userId: singleStudent.id } })).toBe(0)

  // 2. Explicit user POST to the official service route persists the row in PostgreSQL
  const postRes = await session.run(singleStudent, () =>
    reopenRoute.POST(
      new NextRequest('http://localhost/api/reopen-appeals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          unitId: u1,
          programId: p1,
          semester: 1,
          reason: 'Synthetic persistence proof appeal',
        }),
      }),
    ),
  )
  const postBody = await postRes.json()
  expect(postRes.status, JSON.stringify(postBody)).toBe(200)
  expect(postBody.ok).toBe(true)
  expect(await db.reopenAppeal.count({ where: { userId: singleStudent.id, status: 'PENDING' } })).toBe(1)

  // 3. Subsequent campus dialogue read observes the newly persisted PostgreSQL row
  const readRes = await askCampus(
    singleStudent,
    'شو صار بالتماس إعادة الفتح بالفصل الأول؟',
    {
      scope: 'programme',
      service: 'reviews.status',
      parameters: { family: 'reopen', purpose: 'status', target: 'unique', semester: 1, programmeRef: 'only' },
    },
    'exams-appeals',
  )
  expect(readRes.status).toBe(200)
  expect(readRes.body.outcome, JSON.stringify(readRes.body)).toBe('answer')
  expect(readRes.body.answer).toMatch(/قيد|معلق|بانتظار/)
})

needed('multi-invoice finance.invoices clarifies on current_invoice, disambiguates by purpose, and overview lists both from PostgreSQL', async () => {
  expect(admissionSingleId.length).toBeGreaterThan(0)
  const ambig = await askCampus(
    singleStudent,
    'كم فاتورتي الحالية؟',
    { scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
    'finance-scholarships',
  )
  expect(ambig.body.outcome, JSON.stringify(ambig.body)).toBe('clarify')
  expect(ambig.body.answer).not.toContain('INV-APP')
  expect(ambig.body.answer).not.toContain('INV-TUITION')
  expect(ambig.body.answer).not.toContain('500')

  const tuition = await askCampus(
    singleStudent,
    'كم فاتورة الرسوم الدراسية؟',
    { scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', purpose: 'tuition', programmeRef: 'only' } },
    'finance-scholarships',
  )
  expect(tuition.body.outcome, JSON.stringify(tuition.body)).toBe('answer')
  expect(tuition.body.answer).toContain('450.00')
  expect(tuition.body.answer).not.toContain('INV-APP')
  expect(tuition.body.answer).not.toContain(' 50.00')

  const overview = await askCampus(
    singleStudent,
    'اعرض كل فواتيري',
    { scope: 'account', service: 'finance.invoices', parameters: { field: 'invoice_overview' } },
    'finance-scholarships',
  )
  expect(overview.body.outcome, JSON.stringify(overview.body)).toBe('answer')
  expect(overview.body.answer).toContain('50.00')
  expect(overview.body.answer).toContain('450.00')
})

needed('multi-application admissions.status clarifies for single-app fields and lists both on overview from PostgreSQL', async () => {
  for (const field of ['status', 'documents'] as const) {
    const res = await askCampus(
      multiStudent,
      'شو وضع طلبي؟',
      { scope: 'account', service: 'admissions.status', parameters: { field } },
      'admissions-officer',
    )
    expect(res.body.outcome, JSON.stringify(res.body)).toBe('clarify')
    expect(res.body.answer).not.toContain('برنامج التدريب الإداري')
    expect(res.body.answer).not.toContain('برنامج القيادة الحديثة')
  }

  const overview = await askCampus(
    multiStudent,
    'اعرض كل طلباتي',
    { scope: 'account', service: 'admissions.status', parameters: { field: 'overview' } },
    'admissions-officer',
  )
  expect(overview.body.outcome, JSON.stringify(overview.body)).toBe('answer')
  expect(overview.body.answer).toContain('برنامج التدريب الإداري')
  expect(overview.body.answer).toContain('برنامج القيادة الحديثة')
})

needed('active exam attempt in PostgreSQL locks both library.search and library.explain with zero excerpts leaked', async () => {
  const attempt = await db.examAttempt.create({
    data: { userId: singleStudent.id, examId: e1, status: 'STARTED' },
  })
  try {
    const searchRes = await askCampus(
      singleStudent,
      'ابحث عن الحوكمة بالمكتبة',
      { scope: 'account', service: 'library.search', parameters: { kind: 'all', topic: 'الحوكمة', programmeFilter: 'none' } },
      'reception',
    )
    expect(searchRes.body.outcome, JSON.stringify(searchRes.body)).toBe('denied')
    expect(searchRes.body.answer).not.toContain('مرجع الحوكمة السري')

    const explainRes = await askCampus(
      singleStudent,
      'اشرحلي الحوكمة',
      { scope: 'account', service: 'library.explain', parameters: { kind: 'all', topic: 'الحوكمة', programmeFilter: 'none' } },
      'reception',
    )
    expect(explainRes.body.outcome, JSON.stringify(explainRes.body)).toBe('denied')
    expect(explainRes.body.answer).not.toContain('مرجع الحوكمة السري')
  } finally {
    await db.examAttempt.delete({ where: { id: attempt.id } })
  }
})
