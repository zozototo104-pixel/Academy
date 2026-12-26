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
const stage7Student: TestActor = {
  id: tag + '-student-stage7',
  name: 'Stage7 Student QA',
  role: 'STUDENT',
  status: 'ACTIVE',
  email: tag + '-stage7@example.test',
  emailVerifiedAt: new Date(),
}
const actors = [singleStudent.id, multiStudent.id, stage7Student.id]
const session = new AsyncLocalStorage<TestActor>()
const modelPlan = new AsyncLocalStorage<(opts: { system: string; history: { role: string; text: string }[] }) => string | Promise<string>>()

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
// The readers import official domain modules with AI helpers. Those helpers
// must never reach a real provider in a disposable database proof.
const unexpectedProvider = () => { throw Error('UNEXPECTED_PROVIDER_ACCESS_IN_PG_PROOF') }
mock.module('@/lib/text-ai', () => ({
  textAiCompleteJson: unexpectedProvider,
  textAiCompleteJsonWithMetadata: unexpectedProvider,
  textAiCompleteWithMetadata: unexpectedProvider,
  textAiStreamText: unexpectedProvider,
  hasExternalTextAi: unexpectedProvider,
  isTextAiAutoModeEnabled: unexpectedProvider,
  pipelineConfigSnapshot: unexpectedProvider,
  modelFamily: unexpectedProvider,
  resolvedTextAiModelFamily: unexpectedProvider,
  textAiDiagnostics: unexpectedProvider,
  textAiModelHealthSnapshot: unexpectedProvider,
  autoRankingForPurpose: unexpectedProvider,
  autoAsrRanking: unexpectedProvider,
  parseCustomTextAiProviders: unexpectedProvider,
  CUSTOM_AI_PROVIDERS_SETTING: 'CUSTOM_TEXT_AI_PROVIDERS',
  textAiComplete: async (opts: { system: string; history: { role: string; text: string }[] }) => {
    const handler = modelPlan.getStore()
    if (!handler) throw Error('NO_MODEL_PLAN')
    return handler(opts)
  },
}))

const talkRoute = await import('../../src/app/api/campus/talk/route')
const reopenRoute = await import('../../src/app/api/reopen-appeals/route')
const unitExamAppealRoute = await import('../../src/app/api/unit-exam/appeal/route')
const extensionRoute = await import('../../src/app/api/student/extension-requests/route')
const { readCampusFinanceFacts } = await import('../../src/lib/campus-finance-facts')
const { financeFactsToTypedFacts, libraryToTypedFacts } = await import('../../src/lib/campus-agent')
const { readBoundCampusAccount, verifyCampusAccountScope } = await import('../../src/lib/campus-account-status')
const { readBoundAcademicRecord, verifyBoundAcademicRecordRead } = await import('../../src/lib/campus-academic-record-reader')
const { readCampusLibraryFacts } = await import('../../src/lib/campus-library-facts')
const { getAdmissionTuitionPlan } = await import('../../src/lib/tuition-installments')
const { readCampusCatalogFacts } = await import('../../src/lib/campus-catalog-facts')
const { readCampusAdminFields } = await import('../../src/lib/campus-admin-facts')
const { readCampusThesisFacts } = await import('../../src/lib/campus-thesis-facts')

let verified = false
let enrollment1Id = ''
let admissionSingleId = ''
let stage7EnrollmentId = ''
let stage7AdmAppOnlyId = ''
let stage7AdmTuitionId = ''
let stage7GradedAttemptId = ''

beforeAll(async () => {
  if (!opt) return
  const [target] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (target?.name !== 'flexible_ci') throw Error('Wrong test database')
  verified = true

  await db.user.createMany({
    data: [singleStudent, multiStudent, stage7Student].map(u => ({ ...u, password: 'fixture-never-login' })),
  })
  await db.program.createMany({
    data: [
      { id: p1, slug: p1, titleAr: 'برنامج التدريب الإداري', category: 'DIPLOMA', description: 'Synthetic PG proof P1', active: true, registrationStatus: 'OPEN', price: 600 },
      { id: p2, slug: p2, titleAr: 'برنامج القيادة الحديثة', category: 'MASTERS', description: 'Synthetic PG proof P2', active: true, registrationStatus: 'OPEN', price: 800 },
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

  // Seed Stage 7 student: active enrollment on P1 (with graded attempt), waiting human cohort on P2,
  // APPLICATION_FEE-only admission on P2, TUITION_INSTALLMENT + ACCREDITATION_FEE on P1
  const s7Enr = await db.enrollment.create({
    data: {
      userId: stage7Student.id,
      programId: p1,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
      academicStartedAt: new Date(Date.now() - 86_400_000),
      finalScore: 87,
    },
  })
  stage7EnrollmentId = s7Enr.id
  await db.enrollmentSemesterState.create({
    data: {
      enrollmentId: s7Enr.id,
      semester: 1,
      status: 'OPEN',
      openedAt: new Date(Date.now() - 86_400_000),
      submissionDeadline: new Date(Date.now() + 7 * 86_400_000),
    },
  })
  const s7Graded = await db.examAttempt.create({
    data: {
      userId: stage7Student.id,
      examId: e1,
      status: 'GRADED',
      score: 74,
      submittedAt: new Date(),
    },
  })
  stage7GradedAttemptId = s7Graded.id
  const s7AdmP1 = await db.admissionApplication.create({
    data: {
      userId: stage7Student.id,
      reference: tag + '-S7-P1',
      fullName: stage7Student.name,
      email: stage7Student.email,
      phone: '0590000003',
      country: 'PS',
      education: 'BACHELOR',
      program: 'برنامج التدريب الإداري',
      programId: p1,
      studyModeChoice: 'AI_SELF_STUDY',
      status: 'APPROVED',
    },
  })
  stage7AdmTuitionId = s7AdmP1.id
  const s7AdmP2 = await db.admissionApplication.create({
    data: {
      userId: stage7Student.id,
      reference: tag + '-S7-P2',
      fullName: stage7Student.name,
      email: stage7Student.email,
      phone: '0590000003',
      country: 'PS',
      education: 'BACHELOR',
      program: 'برنامج القيادة الحديثة',
      programId: p2,
      studyModeChoice: 'HUMAN_LECTURER',
      status: 'AWAITING_TUITION',
    },
  })
  stage7AdmAppOnlyId = s7AdmP2.id
  await db.payment.createMany({
    data: [
      {
        userId: stage7Student.id,
        admissionId: s7AdmP1.id,
        enrollmentId: s7Enr.id,
        invoiceNo: tag + '-S7-INST',
        purpose: 'TUITION_INSTALLMENT',
        description: 'Installment 1',
        amount: 200,
        amountCents: 20000,
        currency: 'USD',
        status: 'UNPAID',
      },
      {
        userId: stage7Student.id,
        admissionId: s7AdmP1.id,
        invoiceNo: tag + '-S7-ACCFEE',
        purpose: 'ACCREDITATION_FEE',
        description: 'Accreditation application fee',
        amount: 100,
        amountCents: 10000,
        currency: 'USD',
        status: 'PAID',
      },
      {
        userId: stage7Student.id,
        admissionId: s7AdmP2.id,
        invoiceNo: tag + '-S7-APPONLY',
        purpose: 'APPLICATION_FEE',
        description: 'Application fee P2',
        amount: 50,
        amountCents: 5000,
        currency: 'USD',
        status: 'PAID',
      },
    ],
  })
})

afterAll(async () => {
  if (verified) {
    await db.programExtensionRequest.deleteMany({ where: { userId: { in: actors } } })
    await db.examAttempt.deleteMany({ where: { userId: { in: actors } } })
    await db.reopenAppeal.deleteMany({ where: { userId: { in: actors } } })
    await db.auditLog.deleteMany({ where: { actorId: { in: actors } } }).catch(() => null)
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { contains: tag } } }).catch(() => null)
    await db.notification.deleteMany({ where: { userId: { in: actors } } })
    await db.payment.deleteMany({ where: { userId: { in: actors } } })
    await db.admissionApplication.deleteMany({ where: { userId: { in: actors } } })
    await db.enrollmentSemesterState.deleteMany({ where: { enrollmentId: { in: [enrollment1Id, stage7EnrollmentId].filter(Boolean) } } })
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

async function askCampus(
  actor: TestActor,
  question: string,
  decision: Record<string, unknown>,
  desk = 'reception',
  onDuringCompose?: () => Promise<void>,
) {
  return session.run(actor, () =>
    modelPlan.run(
      async opts => {
        if (opts.system.includes('عقل فهم واحد مشترك')) {
          return JSON.stringify({
            mode: 'tools',
            decisions: [{ index: 1, text: question, polarity: 'positive', owner: 'self', ...decision }],
          })
        }
        if (onDuringCompose) await onDuringCompose()
        return composeFromTokens(opts)
      },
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

needed('separated action requests never write DB; official grade appeal, reopen appeal, and extension routes persist and read back cleanly; wrong account is rejected', async () => {
  // 1. open_appeals targets grade appeals route and never writes DB
  const gradeAction = await askCampus(
    stage7Student,
    'افتحلي اعتراضات الدرجات',
    { scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'named' } },
    'exams-appeals',
  )
  // Using named programme via exact title inside question
  const gradeActionNamed = await askCampus(
    stage7Student,
    'افتحلي اعتراضات الدرجات في برنامج التدريب الإداري',
    { scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'named' } },
    'exams-appeals',
  )
  expect(gradeAction.status).toBe(200)
  expect(gradeActionNamed.status).toBe(200)
  expect(gradeActionNamed.body.outcome, JSON.stringify(gradeActionNamed.body)).toBe('confirmation_required')
  expect(gradeActionNamed.body.parts[0].actions).toEqual([
    { href: `/dashboard/program/${p1}?section=appeals`, label: 'فتح اعتراضات الدرجات داخل المقر' },
  ])
  expect((await db.examAttempt.findUnique({ where: { id: stage7GradedAttemptId } }))?.appealStatus).toBe('NONE')

  // Wrong account cannot submit grade appeal on stage7Student's graded attempt
  const wrongGrade = await session.run(singleStudent, () =>
    unitExamAppealRoute.POST(
      new NextRequest('http://localhost/api/unit-exam/appeal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ attemptId: stage7GradedAttemptId, reason: 'Cross-account attempt should fail' }),
      }),
    ),
  )
  expect(wrongGrade.status).toBe(404)
  expect((await db.examAttempt.findUnique({ where: { id: stage7GradedAttemptId } }))?.appealStatus).toBe('NONE')

  // Owner submits grade appeal via official route -> persists PENDING
  const okGrade = await session.run(stage7Student, () =>
    unitExamAppealRoute.POST(
      new NextRequest('http://localhost/api/unit-exam/appeal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ attemptId: stage7GradedAttemptId, reason: 'أرجو مراجعة درجة الامتحان بناءً على الإجابة المسجلة.' }),
      }),
    ),
  )
  expect(okGrade.status).toBe(200)
  expect((await db.examAttempt.findUnique({ where: { id: stage7GradedAttemptId } }))?.appealStatus).toBe('PENDING')

  // 2. open_reopen_exam_appeal targets exams route (ReopenAppeal) and never writes DB
  const reopenAction = await askCampus(
    singleStudent,
    'افتحلي التماس إعادة فتح الامتحان',
    { scope: 'programme', action: { kind: 'open_reopen_exam_appeal', programmeRef: 'only' } },
    'exams-appeals',
  )
  expect(reopenAction.status).toBe(200)
  expect(reopenAction.body.outcome).toBe('confirmation_required')
  expect(reopenAction.body.parts[0].actions).toEqual([
    { href: `/dashboard/program/${p1}?section=exams`, label: 'فتح التماس إعادة فتح الامتحان داخل المقر' },
  ])
  expect(await db.reopenAppeal.count({ where: { userId: singleStudent.id } })).toBe(0)

  // Explicit user POST to the official reopen route persists the row in PostgreSQL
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

  // 4. open_extension_request targets schedule route; wrong account cannot create extension request
  const extAction = await askCampus(
    singleStudent,
    'افتحلي طلب تمديد المهلة',
    { scope: 'programme', action: { kind: 'open_extension_request', programmeRef: 'only' } },
    'exams-appeals',
  )
  expect(extAction.body.parts[0].actions).toEqual([
    { href: `/dashboard/program/${p1}?section=schedule`, label: 'فتح طلب تمديد المهلة داخل المقر' },
  ])
  const wrongExt = await session.run(stage7Student, () =>
    extensionRoute.POST(
      new NextRequest('http://localhost/api/student/extension-requests', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enrollmentId: enrollment1Id, semester: 1, requestedDays: 7, reason: 'Cross-account extension request should fail' }),
      }),
    ),
  )
  expect(wrongExt.status).toBe(403)
  expect(await db.programExtensionRequest.count({ where: { enrollmentId: enrollment1Id } })).toBe(0)
})

needed('Stage 7 finance PG proof: TUITION_INSTALLMENT, ACCREDITATION_FEE, official programTitle, and APPLICATION_FEE does not block tuition plan', async () => {
  expect(stage7AdmTuitionId.length).toBeGreaterThan(0)
  expect(stage7AdmAppOnlyId.length).toBeGreaterThan(0)
  const fin = await session.run(stage7Student, () => readCampusFinanceFacts())
  expect(fin.status).toBe('ok')
  if (fin.status !== 'ok') return
  const inst = fin.invoices.find(i => i.purpose === 'TUITION_INSTALLMENT')
  const acc = fin.invoices.find(i => i.purpose === 'ACCREDITATION_FEE')
  const appOnly = fin.invoices.find(i => i.purpose === 'APPLICATION_FEE')
  expect(inst?.programTitle).toBe('برنامج التدريب الإداري')
  expect(acc?.programTitle).toBe('برنامج التدريب الإداري')
  expect(appOnly?.programTitle).toBe('برنامج القيادة الحديثة')

  const plan = { tools: [{ name: 'finance.invoices' as const }], excluded: [], strictSource: true }
  const tuitionFacts = financeFactsToTypedFacts(fin, plan, { field: 'current_invoice', purpose: 'tuition' })
  expect(tuitionFacts).toHaveLength(1)
  expect(tuitionFacts[0].value).toContain('قسط رسوم دراسية')
  expect(tuitionFacts[0].value).toContain('برنامج التدريب الإداري')
  expect(tuitionFacts[0].value).not.toContain(p1)

  const accFacts = financeFactsToTypedFacts(fin, plan, { field: 'invoice_overview', purpose: 'accreditation' })
  expect(accFacts).toHaveLength(1)
  expect(accFacts[0].value).toContain('رسوم تقديم الاعتماد')
  expect(accFacts[0].value).not.toContain(p1)

  // APPLICATION_FEE on P2 must NOT prevent reading P2's tuition plan
  const p2Plan = await getAdmissionTuitionPlan(stage7AdmAppOnlyId, {
    email: stage7Student.email,
    scope: {
      kind: 'programme',
      role: 'STUDENT',
      actorId: stage7Student.id,
      programId: p2,
      enrollmentIds: [],
      enrollmentPairs: [],
      admissionIds: [stage7AdmAppOnlyId],
    },
  })
  expect(p2Plan?.admissionId).toBe(stage7AdmAppOnlyId)

  const planViaTalk = await askCampus(
    stage7Student,
    'دفعت الرسوم في برنامج القيادة الحديثة؟',
    {
      scope: 'programme',
      service: 'finance.invoices',
      parameters: { field: 'payment_status', purpose: 'tuition', programmeRef: 'named' },
    },
    'finance-scholarships',
  )
  expect(planViaTalk.status).toBe(200)
  expect(planViaTalk.body.outcome, JSON.stringify(planViaTalk.body)).toBe('answer')
  expect(planViaTalk.body.answer).toMatch(/المسدّد أو المعفى|800/)
})

needed('Stage 7 account.context & transcript focus slicing + stale scope rejection + library explain honesty in PostgreSQL', async () => {
  const scope = {
    kind: 'account' as const,
    role: 'STUDENT',
    actorId: stage7Student.id,
    enrollmentIds: [stage7EnrollmentId],
    enrollmentPairs: [{ enrollmentId: stage7EnrollmentId, programId: p1 }],
    admissionIds: [stage7AdmTuitionId, stage7AdmAppOnlyId],
  }
  const ctx = { role: 'STUDENT' as const, name: stage7Student.name, programs: [], cards: [] }
  const identity = await session.run(stage7Student, () => readBoundCampusAccount(scope, ctx, 'identity'))
  const programs = await session.run(stage7Student, () => readBoundCampusAccount(scope, ctx, 'programs'))
  const studyState = await session.run(stage7Student, () => readBoundCampusAccount(scope, ctx, 'study_state'))
  const waiting = await session.run(stage7Student, () => readBoundCampusAccount(scope, ctx, 'waiting_duration'))
  expect(identity).toHaveLength(1)
  expect(identity[0].value).toContain('نوع الحساب')
  expect(programs.some(f => f.value.includes('برنامج التدريب الإداري'))).toBe(true)
  expect(programs.every(f => !f.value.includes('لا تُحتسب'))).toBe(true)
  expect(studyState.some(f => f.value.includes('دراسة ذاتية'))).toBe(true)
  expect(waiting.every(f => f.value.includes('انتظار'))).toBe(true)
  expect(await session.run(stage7Student, () => verifyCampusAccountScope(scope, identity.map(f => f.value), 'identity'))).toBe('allowed')
  expect(await session.run(singleStudent, () => verifyCampusAccountScope(scope, identity.map(f => f.value), 'identity'))).toBe('denied')

  const p1Scope = {
    kind: 'programme' as const,
    role: 'STUDENT',
    actorId: stage7Student.id,
    programId: p1,
    enrollmentIds: [stage7EnrollmentId],
    enrollmentPairs: [{ enrollmentId: stage7EnrollmentId, programId: p1 }],
    admissionIds: [stage7AdmTuitionId],
  }
  const trStatus = await session.run(stage7Student, () => readBoundAcademicRecord(p1Scope, 'http://localhost', 'status'))
  const trGrade = await session.run(stage7Student, () => readBoundAcademicRecord(p1Scope, 'http://localhost', 'grade'))
  expect(trStatus.facts[0].value).toContain('الحالة نشط')
  expect(trStatus.facts[0].value).not.toContain('الدرجة')
  expect(trStatus.facts[0].value).not.toContain('قيد الاكتمال')
  expect(trGrade.facts[0].value).toContain('الدرجة')
  expect(trGrade.facts[0].value).toContain('قيد الاكتمال')
  expect(trGrade.facts[0].value).not.toContain('الحالة نشط')

  // The same owned enrollment can change grade/status while phrasing.
  // Real official transcript re-read must reject the older selected facts,
  // not merely re-confirm that the enrollment ID still belongs to the actor.
  expect(await session.run(stage7Student, () => verifyBoundAcademicRecordRead(p1Scope, 'http://localhost', JSON.stringify(trStatus.facts), 'status'))).toBe('ok')
  expect(await session.run(singleStudent, () => verifyBoundAcademicRecordRead(p1Scope, 'http://localhost', JSON.stringify(trStatus.facts), 'status'))).toBe('denied')
  const originalEnrollment = await db.enrollment.findUniqueOrThrow({
    where: { id: stage7EnrollmentId }, select: { status: true, finalScore: true, studyMode: true },
  })
  try {
    await db.enrollment.update({ where: { id: stage7EnrollmentId }, data: { status: 'COMPLETED', finalScore: 87 } })
    expect(await session.run(stage7Student, () => verifyBoundAcademicRecordRead(p1Scope, 'http://localhost', JSON.stringify(trStatus.facts), 'status'))).toBe('changed')
    const historical = await session.run(stage7Student, () => readBoundAcademicRecord(p1Scope, 'http://localhost', 'grade'))
    expect(historical.facts.some(f => f.value.includes('87'))).toBe(true)
    expect(await session.run(stage7Student, () => verifyBoundAcademicRecordRead(p1Scope, 'http://localhost', JSON.stringify(historical.facts), 'grade'))).toBe('ok')
    await db.enrollment.update({ where: { id: stage7EnrollmentId }, data: { finalScore: 91 } })
    expect(await session.run(stage7Student, () => verifyBoundAcademicRecordRead(p1Scope, 'http://localhost', JSON.stringify(historical.facts), 'grade'))).toBe('changed')
    await db.enrollment.update({ where: { id: stage7EnrollmentId }, data: { status: 'WAITING_HUMAN_COHORT', studyMode: 'HUMAN_LECTURER' } })
    const waitingNow = await session.run(stage7Student, () => readBoundCampusAccount(p1Scope, ctx, 'waiting_duration'))
    expect(waitingNow[0].value).toContain('لم يبدأ التسجيل الدراسي')
    expect(waitingNow[0].value).toContain('لا تُحتسب فترة الانتظار')
    expect(await session.run(stage7Student, () => verifyCampusAccountScope(p1Scope, waitingNow.map(f=>f.value), 'waiting_duration'))).toBe('allowed')
    expect(await session.run(stage7Student, () => verifyCampusAccountScope(scope, programs.map(f=>f.value), 'programs'))).toBe('allowed')
    await db.enrollment.update({ where: { id: stage7EnrollmentId }, data: { status: originalEnrollment.status, studyMode: originalEnrollment.studyMode } })
    expect(await session.run(stage7Student, () => verifyCampusAccountScope(p1Scope, waitingNow.map(f=>f.value), 'waiting_duration'))).toBe('unavailable')
  } finally {
    await db.enrollment.update({ where: { id: stage7EnrollmentId }, data: originalEnrollment })
  }

  // Zero-excerpt explain mode never invents an explanation from title alone
  const libRead = await session.run(stage7Student, () =>
    readCampusLibraryFacts({ query: 'موضوع غير موجود إطلاقًا في المرجع', kind: 'all', mode: 'explain' }),
  )
  const libFacts = libraryToTypedFacts(libRead, { tools: [{ name: 'library.explain' }], excluded: [], strictSource: true })
  if (libRead.status === 'ok' && !libRead.items.some(i => i.readable && i.excerpts?.length)) {
    expect(['denied', 'empty']).toContain(libFacts[0].outcome ?? '')
  }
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

needed('Stage 8 PostgreSQL: mid-flight admission change and library withdrawal block stale answers; authorized body search works', async () => {
  const { materialKey, textEdition } = await import('../../src/lib/campus-materials')
  const unitKey = materialKey('unit', u1)
  const originalUnit = await db.unit.findUniqueOrThrow({
    where: { id: u1 },
    select: { title: true, summary: true, content: true, objectives: true, status: true },
  })
  const publishedSummary = 'تشرح هذه الوحدة مصفوفة المخاطر المؤسسية وأسلوب تحليل الفجوات بوضوح.'
  await db.unit.update({
    where: { id: u1 },
    data: { status: 'APPROVED', summary: publishedSummary, content: '[]', objectives: null },
  })
  const edition = textEdition({ title: originalUnit.title, summary: publishedSummary, content: '[]', objectives: null })
  await db.setting.upsert({
    where: { key: unitKey },
    create: { key: unitKey, value: 'read:' + edition },
    update: { value: 'read:' + edition },
  })
  try {
    // 1. Authorized body-content search finds the unit by its published summary even though title does not mention it.
    const bodyExplain = await askCampus(
      singleStudent,
      'اشرحلي مصفوفة المخاطر المؤسسية',
      { scope: 'account', service: 'library.explain', parameters: { kind: 'unit', topic: 'مصفوفة المخاطر المؤسسية', programmeFilter: 'none' } },
      'reception',
    )
    expect(bodyExplain.body.outcome, JSON.stringify(bodyExplain.body)).toBe('answer')
    expect(bodyExplain.body.answer).toContain('مصفوفة المخاطر المؤسسية')

    // 2. Withdrawing the library publication permission mid-flight (during phrasing) blocks the withdrawn excerpt before delivery.
    const withdrawnRes = await askCampus(
      singleStudent,
      'اشرحلي مصفوفة المخاطر المؤسسية',
      { scope: 'account', service: 'library.explain', parameters: { kind: 'unit', topic: 'مصفوفة المخاطر المؤسسية', programmeFilter: 'none' } },
      'reception',
      async () => {
        await db.setting.deleteMany({ where: { key: unitKey } })
      },
    )
    expect(withdrawnRes.body.outcome, JSON.stringify(withdrawnRes.body)).toBe('unavailable')
    expect(withdrawnRes.body.answer).not.toContain('مصفوفة المخاطر المؤسسية')

    // 3. Changing an admission decision mid-flight (during phrasing) blocks the stale decision before delivery.
    const beforeAdm = await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionSingleId }, select: { status: true } })
    try {
      const staleAdm = await askCampus(
        singleStudent,
        'شو حالة طلبي؟',
        { scope: 'account', service: 'admissions.status', parameters: { field: 'status' } },
        'admissions-officer',
        async () => {
          await db.admissionApplication.update({ where: { id: admissionSingleId }, data: { status: 'REJECTED' } })
        },
      )
      expect(staleAdm.body.outcome, JSON.stringify(staleAdm.body)).toBe('unavailable')
      expect(staleAdm.body.answer).not.toContain('قيد الدراسة')
    } finally {
      await db.admissionApplication.update({ where: { id: admissionSingleId }, data: { status: beforeAdm.status } })
    }

    // 4. Suspending an active enrollment mid-flight (during phrasing) blocks stale study progress before delivery.
    try {
      const staleStudy = await askCampus(
        singleStudent,
        'قديش وصلت بالتقدم في برنامجي؟',
        { scope: 'programme', service: 'program.progress', parameters: { programmeRef: 'only' } },
        'academic-supervisor',
        async () => {
          await db.enrollment.update({ where: { id: enrollment1Id }, data: { status: 'SUSPENDED' } })
        },
      )
      expect(staleStudy.body.outcome, JSON.stringify(staleStudy.body)).toBe('denied')
      expect(staleStudy.body.answer).not.toContain('برنامج التدريب الإداري')
    } finally {
      await db.enrollment.update({ where: { id: enrollment1Id }, data: { status: 'ACTIVE' } })
    }
  } finally {
    await db.setting.deleteMany({ where: { key: unitKey } })
    await db.unit.update({
      where: { id: u1 },
      data: {
        status: originalUnit.status,
        summary: originalUnit.summary,
        content: originalUnit.content,
        objectives: originalUnit.objectives,
      },
    })
  }
})

needed('Stage 8 PostgreSQL: explicit wrong invoice or admission reference returns empty and never substitutes another owned record', async () => {
  const wrongInv = await askCampus(
    singleStudent,
    'شو حالة الفاتورة AACT-INV-2026-999999؟',
    { scope: 'account', service: 'finance.invoices', parameters: { field: 'invoice_overview' } },
    'finance-scholarships',
  )
  expect(wrongInv.body.outcome, JSON.stringify(wrongInv.body)).toBe('empty')
  expect(wrongInv.body.answer).not.toContain('450.00')
  expect(wrongInv.body.answer).not.toContain('50.00')

  const wrongAdm = await askCampus(
    singleStudent,
    'شو وضع الطلب AACT-2026-999999؟',
    { scope: 'account', service: 'admissions.status', parameters: { field: 'overview' } },
    'admissions-officer',
  )
  expect(wrongAdm.body.outcome, JSON.stringify(wrongAdm.body)).toBe('empty')
  expect(wrongAdm.body.answer).not.toContain('برنامج التدريب الإداري')
})

needed('public catalog structured fields and combined filters work against actual PostgreSQL', async () => {
  const result = await readCampusCatalogFacts({
    aspect: 'fees', focusProgramId: p1, focusCategories: ['DIPLOMA'], focusTitles: ['التدريب الإداري'],
  })
  expect(result.status).toBe('ok')
  if (result.status !== 'ok') throw Error('public catalogue query failed')
  expect(result.programs).toEqual([{ title: 'برنامج التدريب الإداري', category: 'DIPLOMA', publishedPriceUsd: 600 }])
  const wrongCategory = await readCampusCatalogFacts({
    aspect: 'fees', focusProgramId: p1, focusCategories: ['MASTERS'], focusTitles: ['التدريب الإداري'],
  })
  expect(wrongCategory.status).toBe('ok')
  if (wrongCategory.status !== 'ok') throw Error('public catalogue filter failed')
  expect(wrongCategory.programs).toEqual([])
  expect(wrongCategory.search).toEqual({ matched: 0, unmatched: 1 })
})
needed('official graduated enrollment and replacement application counts and certified research history use actual PostgreSQL', async () => {
  const admin = { ...singleStudent, role: 'ADMIN' }
  const originalEnrollment = await db.enrollment.findUniqueOrThrow({
    where: { id: enrollment1Id }, select: { status: true, certificateNo: true },
  })
  const originalAdmission = await db.admissionApplication.findUniqueOrThrow({
    where: { id: admissionSingleId }, select: { status: true },
  })
  const counts = () => session.run(admin, () => readCampusAdminFields(['graduatedEnrollments', 'documentsNeedReplacement']))
  try {
    await db.enrollment.update({ where: { id: enrollment1Id }, data: { status: 'ACTIVE', certificateNo: null } })
    await db.admissionApplication.update({ where: { id: admissionSingleId }, data: { status: 'UNDER_REVIEW' } })
    const before = await counts()
    expect(before.status).toBe('ok')
    if (before.status !== 'ok') throw Error('admin count unavailable')
    await db.enrollment.update({ where: { id: enrollment1Id }, data: { status: 'CERTIFIED' } })
    await db.admissionApplication.update({ where: { id: admissionSingleId }, data: { status: 'DOCUMENTS_NEED_REPLACEMENT' } })
    const after = await counts()
    expect(after.status).toBe('ok')
    if (after.status !== 'ok') throw Error('updated admin count unavailable')
    expect(after.counts.graduatedEnrollments).toBe((before.counts.graduatedEnrollments ?? 0) + 1)
    expect(after.counts.documentsNeedReplacement).toBe((before.counts.documentsNeedReplacement ?? 0) + 1)
    const scope = { kind: 'programme' as const, role: 'STUDENT', actorId: singleStudent.id, programId: p1,
      enrollmentIds: [enrollment1Id], admissionIds: [admissionSingleId] }
    const history = await session.run(singleStudent, () => readCampusThesisFacts(p1, scope))
    expect(history.status).toBe('ok')
    if (history.status !== 'ok') throw Error('certified history unavailable')
    expect(history.research).toContainEqual({ programTitle: 'برنامج التدريب الإداري', state: 'CERTIFIED', certifiedSource: 'enrollment' })
  } finally {
    await db.enrollment.update({ where: { id: enrollment1Id }, data: originalEnrollment })
    await db.admissionApplication.update({ where: { id: admissionSingleId }, data: originalAdmission })
  }
})
