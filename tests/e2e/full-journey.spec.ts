import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { verifyLectureReminderDelivery } from './helpers/lecture-reminder-delivery'

const DAY_MS = 86_400_000

// Fixture writes are scoped to the synthetic student/program returned by the
// existing QA journey endpoint. Verify both identities before touching a row.
async function prepareExpiredUnitAppeals(prisma: PrismaClient, setup: any) {
  if (process.env.E2E_QA_ONLY !== '1') throw new Error('Reopen appeal journey requires E2E_QA_ONLY=1')
  const stamp = String(setup.stamp || '')
  if (!/^\d{14}$/.test(stamp)) throw new Error('Invalid QA journey stamp')
  const [student, program, enrollment] = await Promise.all([
    prisma.user.findUnique({ where: { id: setup.student.id }, select: { id: true, email: true } }),
    prisma.program.findUnique({ where: { id: setup.program.id }, select: { id: true, slug: true, category: true, semestersCount: true } }),
    prisma.enrollment.findUnique({ where: { id: setup.enrollment.id }, select: { id: true, userId: true, programId: true } }),
  ])
  if (student?.email !== `qa.fulljourney.${stamp}@aact.test` ||
      program?.slug !== `qa-full-journey-${stamp}` || program.category !== 'MASTERS' || program.semestersCount !== 2 ||
      enrollment?.userId !== student.id || enrollment.programId !== program.id) {
    throw new Error('Refusing to modify a non-QA student, program, or enrollment')
  }

  // Master's semester 1 lasts 90 days. Three semester-1 units get 30 days
  // each. Day 70 closes two units while the semester and last unit stay open.
  const otherEndedUnit = await prisma.unit.create({
    data: {
      programId: program.id, semester: 1, order: -1, status: 'APPROVED',
      title: `QA وحدة ثانية منتهية ${stamp}`, content: '[]',
    },
  })
  const endedUnit = await prisma.unit.create({
    data: {
      programId: program.id, semester: 1, order: 0, status: 'APPROVED',
      title: `QA وحدة انتهت مدتها ${stamp}`, summary: 'QA reopening guard', content: '[]',
      exam: {
        create: {
          status: 'READY', title: `QA امتحان وحدة منتهية ${stamp}`, passScore: 60,
          questions: {
            create: {
              order: 1, type: 'MCQ', text: 'ما الهدف من اختبار إعادة الفتح؟',
              options: JSON.stringify(['التحقق من صلاحية المنحة', 'تجاوز الإدارة']), correctAnswer: '0', points: 100,
            },
          },
        },
      },
    },
    include: { exam: { include: { questions: { select: { id: true } } } } },
  })
  const [semesterAssignment, unitAssignment, otherUnitAssignment] = await Promise.all([
    prisma.programAssignment.create({
      data: {
        programId: program.id, semester: 1, title: `QA واجب فصلي متأخر ${stamp}`,
        description: 'واجب تجريبي مرتبط بالفصل للتحقق من منحة إعادة الفتح بعد انتهاء الموعد.',
        type: 'REPORT', points: 10, weight: 0, status: 'PUBLISHED',
        dueAt: new Date(Date.now() - DAY_MS),
      },
    }),
    prisma.programAssignment.create({
      data: {
        programId: program.id, unitId: endedUnit.id, semester: 1,
        title: `QA واجب وحدة منتهية ${stamp}`, description: 'واجب تجريبي مرتبط بوحدة انتهت نافذتها للتحقق من الالتماس الخاص بها.',
        type: 'REPORT', points: 10, weight: 0, status: 'PUBLISHED',
      },
    }),
    prisma.programAssignment.create({
      data: {
        programId: program.id, unitId: otherEndedUnit.id, semester: 1,
        title: `QA واجب وحدة ثانية منتهية ${stamp}`,
        description: 'واجب تجريبي مرتبط بوحدة أخرى منتهية لا ينبغي أن تفتحها منحة الوحدة الأولى.',
        type: 'REPORT', points: 10, weight: 0, status: 'PUBLISHED',
      },
    }),
  ])
  // Preserve the original tuition evidence before moving the study clock back.
  // These are only settled installments for the synthetic admission above.
  await prisma.$transaction(async (tx) => {
    const admission = await tx.admissionApplication.findUnique({
      where: { id: String(setup.admission?.id || '') },
      select: { id: true, userId: true, programId: true, email: true },
    })
    if (!admission || admission.userId !== student.id || admission.programId !== program.id || admission.email !== student.email) {
      throw new Error('Refusing to link tuition for a non-QA admission')
    }
    const linked = await tx.payment.updateMany({
      where: {
        admissionId: admission.id,
        userId: student.id,
        purpose: 'TUITION_INSTALLMENT',
        status: 'PAID',
        OR: [{ enrollmentId: null }, { enrollmentId: enrollment.id }],
      },
      data: { enrollmentId: enrollment.id },
    })
    if (linked.count === 0) throw new Error('Reopen appeal QA fixture is missing settled tuition evidence')
    await tx.enrollment.update({
      where: { id: enrollment.id },
      data: { createdAt: new Date(Date.now() - 70 * DAY_MS) },
    })
  })
  if (!endedUnit.exam?.questions[0]) throw new Error('QA expired exam is missing its question')
  return {
    unitId: endedUnit.id,
    examId: endedUnit.exam.id,
    questionId: endedUnit.exam.questions[0].id,
    semesterAssignmentId: semesterAssignment.id,
    unitAssignmentId: unitAssignment.id,
    otherUnitAssignmentId: otherUnitAssignment.id,
  }
}

function requiredEnv(name: string) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing required environment variable: ${name}`)
  return value
}

function requiredAnyEnv(names: string[]) {
  for (const name of names) {
    const value = process.env[name]?.trim()
    if (value) return value
  }
  throw new Error(`Missing required environment variable. Expected one of: ${names.join(', ')}`)
}

// The login route is cookie-based: createSession sets the raw session token
// only as the httpOnly aact_session cookie, and the JSON body carries the
// user object, never a token. Session reading accepts Authorization: Bearer
// first, so the cookie value doubles as the bearer token used below.
function sessionTokenFromHeaders(headers: { name: string; value: string }[]) {
  const cookies = headers
    .filter((h) => h.name.toLowerCase() === 'set-cookie')
    .map((h) => h.value)
    .join('; ')
  const match = cookies.match(/aact_session=([^;]+)/)
  return match ? decodeURIComponent(match[1]) : ''
}

async function login(page: Page, email: string, password: string) {
  const response = await page.request.post('/api/auth/login', { data: { email, password } })
  const body = await response.json().catch(() => ({}))
  expect(response.ok(), `Login failed for ${email}: ${response.status()} ${JSON.stringify(body).slice(0, 700)}`).toBeTruthy()
  const token = sessionTokenFromHeaders(response.headersArray())
  expect(token, 'Login must set the aact_session session cookie').toBeTruthy()
  return { token, user: body.user }
}

async function loginAsAdmin(page: Page) {
  return login(page, requiredAnyEnv(['ADMIN_EMAIL', 'E2E_ADMIN_EMAIL']), requiredAnyEnv(['ADMIN_PASSWORD', 'E2E_ADMIN_PASSWORD']))
}

function norm(value: unknown) {
  return String(value || '')
    .toLowerCase()
    .replace(/[إأآا]/g, 'ا')
    .replace(/[ة]/g, 'ه')
    .replace(/[ىي]/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function scoreExamAlignment(exam: any, bookTitle: string, concepts: string[]) {
  const title = norm(bookTitle)
  const conceptNeedles = concepts.map(norm).filter(Boolean)
  const questions = Array.isArray(exam?.questions) ? exam.questions : []
  const rows = questions.map((q: any) => {
    const hay = norm(`${q.text || ''} ${q.sourceEvidence || ''} ${q.sourceBookTitle || ''} ${q.modelAnswer || ''}`)
    const titleHit = !!title && hay.includes(title)
    const conceptHits = conceptNeedles.filter((c) => hay.includes(c))
    return {
      id: q.id,
      type: q.type,
      aligned: titleHit || conceptHits.length > 0,
      titleHit,
      conceptHits,
      sourceBookTitle: q.sourceBookTitle,
      text: q.text,
      sourceEvidence: q.sourceEvidence,
    }
  })
  const aligned = rows.filter((r: any) => r.aligned).length
  return { total: rows.length, aligned, score: rows.length ? Math.round((aligned / rows.length) * 100) : 0, rows }
}

async function verifyReopenAppealJourney(page: Page, prisma: PrismaClient, setup: any, adminToken: string, studentToken: string) {
  const fixture = await prepareExpiredUnitAppeals(prisma, setup)
  const studentHeaders = { Authorization: `Bearer ${studentToken}` }
  const adminHeaders = { Authorization: `Bearer ${adminToken}` }
  const submit = (assignmentId: string) => page.request.post('/api/assignments', {
    headers: studentHeaders,
    data: { assignmentId, answerText: 'إجابة اختبارية للتأكد من السماح بالتسليم بعد الموافقة.' },
  })
  const examDetail = () => page.request.get(`/api/exam/detail?examId=${encodeURIComponent(fixture.examId)}`, { headers: studentHeaders })

  // Both overdue assignments and the exam must be blocked before an appeal.
  const beforeSemester = await submit(fixture.semesterAssignmentId)
  expect(beforeSemester.status(), 'Expired unlinked assignment must be blocked before the grant').toBe(400)
  const beforeUnit = await submit(fixture.unitAssignmentId)
  expect(beforeUnit.status(), 'Expired unit assignment must be blocked before the grant').toBe(400)
  const beforeExam = await examDetail()
  const beforeExamBody = await beforeExam.json().catch(() => ({}))
  expect(beforeExam.status(), `Ended unit exam should return 403: ${JSON.stringify(beforeExamBody)}`).toBe(403)
  expect(beforeExamBody.code).toBe('UNIT_WINDOW_ENDED')
  expect(beforeExamBody.data).toMatchObject({ programId: setup.program.id, semester: 1, unitId: fixture.unitId })

  const semesterAppeal = await page.request.post('/api/reopen-appeals', {
    headers: studentHeaders,
    data: { programId: setup.program.id, semester: 1, reason: 'QA: التماس فصل للواجب غير المرتبط بوحدة.' },
  })
  const semesterAppealBody = await semesterAppeal.json().catch(() => ({}))
  expect(semesterAppeal.ok(), `Semester appeal request failed: ${JSON.stringify(semesterAppealBody)}`).toBeTruthy()
  expect(semesterAppealBody.appeal.unitId).toBeNull()
  const semesterDecision = await page.request.post('/api/admin/reopen-appeals', {
    headers: adminHeaders, data: { appealId: semesterAppealBody.appeal.id, approve: true },
  })
  const semesterDecisionBody = await semesterDecision.json().catch(() => ({}))
  expect(semesterDecision.ok(), `Semester approval failed: ${JSON.stringify(semesterDecisionBody)}`).toBeTruthy()
  expect(semesterDecisionBody.appeal.status).toBe('APPROVED')

  const semesterSubmission = await submit(fixture.semesterAssignmentId)
  const semesterSubmissionBody = await semesterSubmission.json().catch(() => ({}))
  expect(semesterSubmission.ok(), `Approved semester grant must permit the unlinked assignment: ${JSON.stringify(semesterSubmissionBody)}`).toBeTruthy()
  expect(semesterSubmissionBody.submission.status).toBe('SUBMITTED')
  const stillBlockedUnit = await submit(fixture.unitAssignmentId)
  expect(stillBlockedUnit.status(), 'Semester grant must NOT reopen the expired unit assignment').toBe(400)
  const stillBlockedExam = await examDetail()
  const stillBlockedExamBody = await stillBlockedExam.json().catch(() => ({}))
  expect(stillBlockedExam.status(), `Semester grant must NOT reopen the unit exam: ${JSON.stringify(stillBlockedExamBody)}`).toBe(403)
  expect(stillBlockedExamBody.code).toBe('UNIT_WINDOW_ENDED')

  // Verify the student-facing warning, not only the server permissions.
  await page.goto(`/dashboard/program/${encodeURIComponent(setup.program.id)}`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'المحتوى والواجبات' }).click()
  await page.getByRole('tab', { name: /الواجبات/ }).click()
  await expect(page.getByText(/الوحدات التي انتهت مدتها ما زالت مغلقة/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'التماس إعادة فتح الوحدة' }).first()).toBeVisible()

  // The exam page must show an actionable appeal and submit it as a student.
  await page.goto(`/exam/${encodeURIComponent(fixture.examId)}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByText('انتهت نافذة هذا الامتحان', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'التماس إعادة فتح الامتحان' }).click()
  await page.getByPlaceholder('اكتب سبب التأخر باختصار ووضوح...').fill('QA: أطلب إعادة فتح الوحدة المنتهية لأداء امتحانها وتسليم واجبها.')
  await page.getByRole('button', { name: 'تقديم الالتماس', exact: true }).click()
  await expect(page.getByText(/التماس إعادة فتحك قيد البتّ/)).toBeVisible()

  const myAppeals = await page.request.get('/api/reopen-appeals', { headers: studentHeaders })
  const myAppealsBody = await myAppeals.json().catch(() => ({}))
  expect(myAppeals.ok()).toBeTruthy()
  const unitAppeal = (myAppealsBody.appeals || []).find((appeal: any) => appeal.unitId === fixture.unitId && appeal.status === 'PENDING')
  expect(unitAppeal, 'Student exam screen must persist an appeal for the exact unit').toBeTruthy()
  const unitDecision = await page.request.post('/api/admin/reopen-appeals', {
    headers: adminHeaders, data: { appealId: unitAppeal.id, approve: true },
  })
  const unitDecisionBody = await unitDecision.json().catch(() => ({}))
  expect(unitDecision.ok(), `Unit approval failed: ${JSON.stringify(unitDecisionBody)}`).toBeTruthy()
  expect(unitDecisionBody.appeal.status).toBe('APPROVED')

  const unitSubmission = await submit(fixture.unitAssignmentId)
  const unitSubmissionBody = await unitSubmission.json().catch(() => ({}))
  expect(unitSubmission.ok(), `Approved unit grant must permit its assignment: ${JSON.stringify(unitSubmissionBody)}`).toBeTruthy()
  expect(unitSubmissionBody.submission.status).toBe('SUBMITTED')
  const otherUnitStillBlocked = await submit(fixture.otherUnitAssignmentId)
  expect(otherUnitStillBlocked.status(), 'A unit grant must NOT reopen a different expired unit').toBe(400)

  const reopenedPreview = await examDetail()
  expect(reopenedPreview.status()).toBe(200)
  const reopenedPreviewBody = await reopenedPreview.json()
  expect(reopenedPreviewBody.questions).toEqual([])
  expect(reopenedPreviewBody.exam.draftScope).toBeNull()
  const reopenedExam = await page.request.post('/api/exam/detail', { headers: studentHeaders, data: { examId: fixture.examId } })
  const reopenedExamBody = await reopenedExam.json().catch(() => ({}))
  expect(reopenedExam.ok(), `Approved unit grant must permit the exam start: ${JSON.stringify(reopenedExamBody)}`).toBeTruthy()
  expect(reopenedExamBody.exam.id).toBe(fixture.examId)
  expect(reopenedExamBody.questions.some((question: any) => question.id === fixture.questionId)).toBe(true)
  const examSubmission = await page.request.post('/api/exam/submit', {
    headers: studentHeaders,
    data: { examId: fixture.examId, answers: [{ questionId: fixture.questionId, selectedOption: 0 }] },
    timeout: 90_000,
  })
  const examSubmissionBody = await examSubmission.json().catch(() => ({}))
  expect(examSubmission.ok(), `Approved grant must permit exam submission: ${JSON.stringify(examSubmissionBody).slice(0, 1200)}`).toBeTruthy()
  const persistedAttempt = await prisma.examAttempt.findFirst({ where: { examId: fixture.examId, userId: setup.student.id }, select: { status: true } })
  expect(persistedAttempt?.status, 'Submitted QA unit exam must be graded').toBe('GRADED')

  return {
    unlinkedAssignmentSubmitted: semesterSubmissionBody.submission.status === 'SUBMITTED',
    unitProtectedBySemesterGrant: stillBlockedUnit.status() === 400 && stillBlockedExamBody.code === 'UNIT_WINDOW_ENDED',
    unitAppealRequestedFromExamScreen: Boolean(unitAppeal.id),
    otherUnitProtectedByFirstUnitGrant: otherUnitStillBlocked.status() === 400,
    unitAssignmentSubmitted: unitSubmissionBody.submission.status === 'SUBMITTED',
    unitExamSubmitted: persistedAttempt?.status === 'GRADED',
  }
}

function md(report: any) {
  const stepRows = report.setup.steps.map((s: any) => `| ${s.name} | ${s.ok ? '✅' : '❌'} | ${String(s.detail || '').replace(/\|/g, '/')} |`).join('\n')
  const qRows = report.exam.alignment.rows.map((q: any) => `| ${q.type} | ${q.aligned ? '✅' : '❌'} | ${q.titleHit ? 'book' : q.conceptHits.join(', ')} | ${String(q.text || '').replace(/\|/g, '/').slice(0, 160)} |`).join('\n')
  const academic = report.setup.academicJourney || {}
  return `# AACT Platform Full Journey Report\n\nGenerated: ${new Date().toISOString()}\n\n## Setup and business operations\n\n| Step | Result | Detail |\n|---|---|---|\n${stepRows}\n\n## Academic + financial gates\n\n- Semester 1 before half tuition: **${report.setup.tuitionGates?.semester1BeforeInitialPayment?.ok === false ? 'BLOCKED ✅' : 'NOT BLOCKED ❌'}**\n- Semester 1 after half tuition: **${report.setup.tuitionGates?.semester1AfterInitialPayment?.ok ? 'OPEN ✅' : 'BLOCKED ❌'}**\n- Semester 1 average: **${academic.semesters?.semester1?.average ?? '—'}%**\n- Semester 2 average: **${academic.semesters?.semester2?.average ?? '—'}%**\n- Semester 2 before full installment: **${academic.tuitionGate?.semester2BeforeFinalPayment?.ok === false ? 'BLOCKED ✅' : 'NOT BLOCKED ❌'}**\n- Semester 2 after full installment: **${academic.tuitionGate?.semester2AfterFinalPayment?.ok ? 'OPEN ✅' : 'BLOCKED ❌'}**\n- Thesis eligible: **${academic.thesis?.eligible ? 'YES ✅' : 'NO ❌'}**\n- Final grade: **${academic.finalGrade?.score ?? '—'}%**\n- Enrollment status: **${report.setup.enrollment?.status || '—'}**\n\n## Student access\n\n- Student login: **${report.studentAccess.loginOk ? 'OK' : 'FAILED'}**\n- Dashboard visible: **${report.studentAccess.dashboardOk ? 'OK' : 'FAILED'}**\n- Program: ${report.setup.program.title}\n\n## Exam generation and book alignment\n\n- Exam generated: **${report.exam.generated ? 'YES' : 'NO'}**\n- Question count: **${report.exam.questionCount}**\n- Alignment score: **${report.exam.alignment.score}%**\n- Book: ${report.setup.book.title}\n\n| Type | Aligned | Evidence | Question |\n|---|---|---|---|\n${qRows}\n`
}

test.describe('AACT full platform journey suite', () => {
  test.setTimeout(300_000)

  test.beforeAll(async ({ request }) => {
    expect(process.env.E2E_QA_ONLY, 'QA-only browser test required').toBe('1')
    // Confirm the deployed application's actual connection before even logging in.
    const response = await request.get('/api/admin/full-journey?qaDbIdentity=1')
    expect(response.status(), 'Preview did not attest the exact isolated Neon QA branch').toBe(200)
    const attestation = await response.json()
    expect(attestation.qaDatabaseVerified).toBe(true)
    expect(attestation.fingerprint).toMatch(/^[a-f0-9]{64}$/)
    const prisma = new PrismaClient()
    try {
      const [identity] = await prisma.$queryRaw<Array<{ project_id: string | null; branch_id: string | null; database_name: string }>>`
        SELECT current_setting('neon.project_id', true) AS project_id,
               current_setting('neon.branch_id', true) AS branch_id,
               current_database() AS database_name
      `
      expect(identity?.project_id).toBeTruthy()
      expect(identity?.branch_id).toBeTruthy()
      expect(identity?.database_name).toBeTruthy()
      const actual = [identity.project_id, identity.branch_id, identity.database_name].join(':')
      expect(actual).toBe(requiredEnv('AACT_QA_DB_IDENTITY'))
      const { createHash } = await import('node:crypto')
      expect(createHash('sha256').update(actual).digest('hex'), 'Runner and preview database identities must match').toBe(attestation.fingerprint)
      console.log('QA_DB_IDENTITY_VERIFIED: preview runtime and GitHub runner share the isolated Neon QA branch')
    } finally {
      await prisma.$disconnect()
    }
  })

  test('unauthenticated visitors cannot create or delete academic journey fixtures', async ({ request }) => {
    const create = await request.post('/api/admin/full-journey', { data: {} })
    expect([401, 403], `Unauthenticated journey creation returned ${create.status()}`).toContain(create.status())
    const remove = await request.delete('/api/admin/full-journey', { data: { stamp: 'qa-unauthorized-probe' } })
    expect([401, 403], `Unauthenticated journey deletion returned ${remove.status()}`).toContain(remove.status())
  })

  test('admin cleanup rejects malformed and out-of-scope fixture identifiers without deleting records', async ({ page }) => {
    const admin = await loginAsAdmin(page)
    for (const stamp of ['', '20261109', '../../20261109123456', '20261109123456-extra']) {
      const response = await page.request.delete('/api/admin/full-journey', {
        headers: { Authorization: `Bearer ${admin.token}` },
        data: { stamp },
      })
      const body = await response.json().catch(() => ({}))
      expect(response.status(), `Invalid cleanup stamp ${JSON.stringify(stamp)} was accepted`).toBe(400)
      expect(body.ok, `Invalid cleanup stamp ${JSON.stringify(stamp)} returned success`).toBe(false)
    }
  })

  async function cleanupFullJourney(request: any, testInfo: TestInfo, target: { token: string; stamp: string }) {
    const cleanupRes = await request.delete('/api/admin/full-journey', {
      headers: { Authorization: `Bearer ${target.token}` },
      data: { stamp: target.stamp },
      timeout: 45_000,
    })
    const cleanupBody = await cleanupRes.json().catch(() => ({}))
    await mkdir('test-results/full-journey', { recursive: true }).catch(() => {})
    const cleanupPath = 'test-results/full-journey/cleanup.json'
    await writeFile(cleanupPath, JSON.stringify({ status: cleanupRes.status(), body: cleanupBody }, null, 2), 'utf8')
    await testInfo.attach('full-journey-cleanup-json', { path: cleanupPath, contentType: 'application/json' })
    const cleanupOk = cleanupRes.ok() && cleanupBody?.ok === true
    if (!cleanupOk && testInfo.status !== 'failed') {
      throw new Error(`Full journey cleanup failed after artifact generation: ${cleanupRes.status()} ${JSON.stringify(cleanupBody).slice(0, 1000)}`)
    }
  }

  test('student, service, payment, admin approval, installments, program access, and exam alignment work end-to-end', async ({ page }, testInfo: TestInfo) => {
    let cleanupTarget: { token: string; stamp: string } | null = null
    const prisma = new PrismaClient()
    try {
    if (process.env.E2E_QA_ONLY !== '1') throw new Error('Full student journey with database fixtures requires E2E_QA_ONLY=1')
    const admin = await loginAsAdmin(page)

    const setupRes = await page.request.post('/api/admin/full-journey', {
      headers: { Authorization: `Bearer ${admin.token}` },
      timeout: 90_000,
    })
    const setup = await setupRes.json().catch(() => ({}))
    if (setup?.stamp) cleanupTarget = { token: admin.token, stamp: String(setup.stamp) }
    expect(setupRes.ok(), `Full journey setup failed: ${setupRes.status()} ${JSON.stringify(setup).slice(0, 1200)}`).toBeTruthy()
    expect(setup.ok, `Full journey setup returned non-ok: ${JSON.stringify(setup.steps || setup).slice(0, 1200)}`).toBe(true)
    expect(setup.steps.every((s: any) => s.ok), `A setup step failed: ${JSON.stringify(setup.steps, null, 2)}`).toBe(true)
    expect(setup.tuitionGates?.semester1BeforeInitialPayment?.ok, 'Semester 1 exam must be blocked before half tuition payment').toBe(false)
    expect(setup.tuitionGates?.semester1BeforeInitialPayment?.code, 'Semester 1 block code must be TUITION_HALF_REQUIRED').toBe('TUITION_HALF_REQUIRED')
    expect(setup.tuitionGates?.semester1BeforeInitialPayment?.requiredAmount, 'Semester 1 required amount must equal half of total tuition').toBe((setup.tuitionGates?.semester1BeforeInitialPayment?.totalTuition || 0) / 2)
    expect(setup.tuitionGates?.semester1AfterInitialPayment?.ok, 'Semester 1 exam must open after half tuition payment').toBe(true)
    expect(setup.tuitionGates?.semester1AfterInitialPayment?.paidTuition, 'First installment must pay exactly half tuition').toBe((setup.tuitionGates?.semester1AfterInitialPayment?.totalTuition || 0) / 2)
    expect(setup.academicJourney?.tuitionGate?.semester2BeforeFinalPayment?.ok, 'Semester 2 exam must be blocked before full installment payment').toBe(false)
    expect(setup.academicJourney?.tuitionGate?.semester2BeforeFinalPayment?.code, 'Semester 2 block code must be TUITION_FULL_REQUIRED').toBe('TUITION_FULL_REQUIRED')
    expect(setup.academicJourney?.tuitionGate?.semester2AfterFinalPayment?.ok, 'Semester 2 exam must open after completing installment payment').toBe(true)
    for (const semester of ['semester1', 'semester2'] as const) {
      const state = setup.academicJourney?.semesters?.[semester]
      expect(state, `${semester}: missing semester journey`).toBeTruthy()
      for (const component of ['assignmentScore', 'unitQuizScore', 'examScore'] as const) {
        expect(typeof state?.[component], `${semester}: missing ${component}`).toBe('number')
        expect(Number.isFinite(state[component]), `${semester}: invalid ${component}`).toBe(true)
        expect(state[component], `${semester}: ${component} must be a passing QA fixture`).toBeGreaterThanOrEqual(60)
      }
      expect(state?.readinessAfterMark?.complete, `${semester}: unit/assignment/exam readiness incomplete`).toBe(true)
    }
    expect(setup.academicJourney?.semesters?.semester1?.passed, 'Semester 1 assignment/exam average must pass').toBe(true)
    expect(setup.academicJourney?.semesters?.semester1?.average || 0, 'Semester 1 average must be at least 60').toBeGreaterThanOrEqual(60)
    expect(setup.academicJourney?.semesters?.semester2?.passed, 'Semester 2 assignment/exam average must pass').toBe(true)
    expect(setup.academicJourney?.semesters?.semester2?.average || 0, 'Semester 2 average must be at least 60').toBeGreaterThanOrEqual(60)
    expect(setup.academicJourney?.thesis?.eligible, 'Student must become eligible for thesis after semesters and payment').toBe(true)
    expect(setup.academicJourney?.finalGrade?.score || 0, 'Final grade must be calculated and passing').toBeGreaterThanOrEqual(60)
    expect(setup.enrollment?.status, 'Enrollment should complete after final grade and thesis result').toBe('COMPLETED')

    const examsRes = await page.request.get(`/api/admin/program-exams?programId=${encodeURIComponent(setup.program.id)}&includeQuestions=1`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    })
    const examsBody = await examsRes.json().catch(() => ({}))
    expect(examsRes.ok(), `Loading generated exam diagnostics failed: ${examsRes.status()} ${JSON.stringify(examsBody).slice(0, 1200)}`).toBeTruthy()
    const exam = (examsBody.exams || []).find((e: any) => e.status === 'READY' && e.semester === 1) || (examsBody.exams || [])[0]
    expect(exam, 'Generated exam must be returned by admin program exams endpoint').toBeTruthy()
    expect(exam.questionCount, 'Generated exam must include at least six direct QA questions').toBeGreaterThanOrEqual(6)
    const alignment = scoreExamAlignment(exam, setup.book.title, setup.book.concepts || [])
    expect(alignment.total, 'Exam diagnostic must include at least six question details').toBeGreaterThanOrEqual(6)
    const examTypes = new Set(alignment.rows.map((q: any) => q.type))
    for (const requiredType of ['MCQ', 'TF', 'SHORT', 'ESSAY']) {
      expect(examTypes.has(requiredType), `Exam must include question type ${requiredType}`).toBeTruthy()
    }
    expect(alignment.score, `Exam questions are not sufficiently aligned to the book: ${JSON.stringify(alignment.rows, null, 2)}`).toBeGreaterThanOrEqual(80)
    const examGen = { ok: true, source: 'full-journey-setup', examId: exam.id, status: exam.status, questionCount: exam.questionCount }

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.evaluate((token) => {
      localStorage.setItem('aact_token', token)
      localStorage.setItem('aact_startup_seen_v2', '1')
      sessionStorage.setItem('aact_skip_startup', '1')
    }, admin.token)
    await page.goto('/?view=admin', { waitUntil: 'domcontentloaded', timeout: 30_000 })
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {})
    const admissionCard = page.locator(`#admission-${setup.admission.id}`)
    await expect(admissionCard, 'Admin admission card must be visible for the full journey student').toBeVisible({ timeout: 30_000 })
    await expect(admissionCard.getByText(/فواتير غير مسددة/), 'Covered tuition installments must not leave a stale unpaid tuition warning').toHaveCount(0)

    const studentLogin = await login(page, setup.student.email, setup.student.password)
    expect(studentLogin.user?.role, 'The journey account must be a STUDENT, not an admin fixture').toBe('STUDENT')
    const studentAdminExams = await page.request.get(`/api/admin/program-exams?programId=${encodeURIComponent(setup.program.id)}&includeQuestions=1`, {
      headers: { Authorization: `Bearer ${studentLogin.token}` },
    })
    expect([401, 403], `Student accessed admin exam question bank: ${studentAdminExams.status()}`).toContain(studentAdminExams.status())
    const studentAdminJourney = await page.request.post('/api/admin/full-journey', {
      headers: { Authorization: `Bearer ${studentLogin.token}` },
      data: {},
    })
    expect([401, 403], `Student created an admin journey fixture: ${studentAdminJourney.status()}`).toContain(studentAdminJourney.status())
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.evaluate((token) => {
      localStorage.setItem('aact_token', token)
      localStorage.setItem('aact_startup_seen_v2', '1')
      sessionStorage.setItem('aact_skip_startup', '1')
    }, studentLogin.token)
    await page.goto(`/dashboard/program/${encodeURIComponent(setup.program.id)}`, { waitUntil: 'domcontentloaded', timeout: 30_000 })
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {})
    const bodyText = await page.locator('body').innerText({ timeout: 10_000 }).catch(() => '')
    const dashboardOk = bodyText.includes(setup.program.title) || bodyText.includes('بوابة الطالب') || bodyText.includes('لوحة الطالب')
    expect(dashboardOk, `Student dashboard did not show program access. Body: ${bodyText.slice(0, 900)}`).toBeTruthy()

    const reopenAppeals = await verifyReopenAppealJourney(page, prisma, setup, admin.token, studentLogin.token)

    // This describe block already attests the runner and deployed QA Neon
    // identities before login. Recheck the exact synthetic fixture and commit
    // before creating a completed transport-only attempt. No real student,
    // grade, committee appointment or external notification is modified.
    expect(process.env.E2E_QA_ONLY).toBe('1')
    const deploymentInfo = await page.request.get('/api/deploy-info', { maxRedirects: 0 })
    expect(deploymentInfo.status()).toBe(200)
    const deployment = (await deploymentInfo.json()).version
    expect(deployment.env).toBe('preview')
    expect(deployment.commit).toBe(requiredEnv('GITHUB_SHA'))
    const stamp = String(setup.stamp)
    expect(stamp).toMatch(/^\d{14}$/)
    const research = await prisma.thesisSubmission.findUniqueOrThrow({
      where: { id: setup.academicJourney.thesis.id },
      include: { user: { select: { id: true, email: true } }, admission: { select: { id: true, userId: true, programId: true } } },
    })
    expect(research.user.id).toBe(setup.student.id)
    expect(research.user.email).toBe('qa.fulljourney.' + stamp + '@aact.test')
    expect(setup.program.slug).toBe('qa-full-journey-' + stamp)
    expect(research.admission).toMatchObject({ id: setup.admission.id, userId: setup.student.id, programId: setup.program.id })
    const { createHash, randomBytes, randomUUID } = await import('node:crypto')
    const sessionId = 'qa-recording-' + stamp + '-' + randomUUID()
    const startedAt = new Date(Date.now() - 120_000)
    const endedAt = new Date(Date.now() - 60_000)
    expect(await prisma.defenseSession.count({ where: { thesisId: research.id } })).toBe(0)
    await prisma.defenseSession.create({ data: {
      id: sessionId, thesisId: research.id, admissionId: research.admissionId,
      fileVersion: research.fileVersion, planVersion: research.planVersion, attempt: 1,
      title: research.title, scheduledAt: startedAt, mode: 'ZOOM', state: 'COMPLETED',
      startedAt, endedAt, committeeRevision: 1, lifecycleRevision: 2, createdById: admin.user.id,
    } })
    // Random bytes defeat response compression; the WebM magic is synthetic.
    // This is a byte-transport test, not a video-decoding or camera test.
    const size = 20 * 1024 * 1024, partSize = 2 * 1024 * 1024
    const bytes = randomBytes(size)
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(bytes)
    const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
    const digest = sha(bytes), requestId = randomUUID()
    const manifest = { sessionId, requestId, committeeRevision: '1', lifecycleRevision: '2',
      confirmed: 'true', total: '10', fileSize: String(size), fileSha256: digest }
    const put = (fields: Record<string, string>, token: string, data?: Buffer) =>
      page.request.put('/api/defense/archive?' + new URLSearchParams({ ...manifest, ...fields }), {
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'video/webm' },
        ...(data ? { data } : {}), maxRedirects: 0, timeout: 90_000,
      })
    const uploadPart = (index: number, token = admin.token, fields: Record<string, string> = {}) => {
      const data = bytes.subarray(index * partSize, (index + 1) * partSize)
      return put({ uploadAction: 'chunk', index: String(index), partSha256: sha(data), ...fields }, token, data)
    }
    const complete = () => put({ uploadAction: 'complete' }, admin.token)
    expect((await uploadPart(0, studentLogin.token)).status()).toBe(404)
    expect((await uploadPart(0, admin.token, { partSha256: '0'.repeat(64) })).status()).toBe(400)
    expect((await uploadPart(0)).status()).toBe(200)
    expect((await complete()).status()).toBe(409)
    const repeatedPart = await uploadPart(0)
    expect(repeatedPart.status()).toBe(200)
    expect((await repeatedPart.json()).duplicate).toBe(true)
    for (let index = 1; index < 10; index++) {
      const uploaded = await uploadPart(index)
      expect(uploaded.status(), 'Vercel recording part ' + (index + 1)).toBe(200)
    }
    const finalized = await complete()
    expect(finalized.status()).toBe(200)
    const archived = await finalized.json()
    expect(archived.ok).toBe(true)
    expect(archived.entryId).toBeTruthy()
    const repeat = await complete()
    expect(repeat.status()).toBe(200)
    expect(await repeat.json()).toMatchObject({ ok: true, entryId: archived.entryId, duplicate: true })
    const entry = await prisma.defenseSessionArchive.findUniqueOrThrow({ where: { id: archived.entryId } })
    expect(entry).toMatchObject({ sessionId, kind: 'RECORDING', size, storageProvider: 's3' })
    expect(entry.storageKey?.startsWith('defense-recordings/session/' + sessionId + '/')).toBe(true)
    expect(await prisma.defenseSessionArchive.count({ where: { sessionId, kind: 'RECORDING' } })).toBe(1)
    expect(await prisma.defenseRecordingUploadChunk.count({ where: { sessionId } })).toBe(0)
    const url = '/api/defense/archive?' + new URLSearchParams({ sessionId, entryId: archived.entryId })
    expect((await page.request.get(url, { headers: { Authorization: 'Bearer ' + studentLogin.token }, maxRedirects: 0 })).status()).toBe(404)
    const download = await page.request.get(url, { headers: { Authorization: 'Bearer ' + admin.token }, maxRedirects: 0, timeout: 90_000 })
    expect(download.status()).toBe(200)
    expect(download.headers()['cache-control']).toContain('no-store')
    const received = await download.body()
    expect(received.byteLength).toBe(size)
    expect(sha(received)).toBe(digest)
    await download.dispose()
    const recordingPreview = { bytes: size, parts: 10, matchedSha256: true, provider: 's3', duplicateSuppressed: true, studentDenied: true }
    console.log('VERCEL_RECORDING_20_MIB_VERIFIED: external object storage, exact bytes/hash, duplicate suppression and authorization')

    const report = {
      generatedAt: new Date().toISOString(),
      setup,
      reopenAppeals,
      recordingPreview,
      exam: {
        generated: true,
        generation: examGen,
        questionCount: exam.questionCount,
        alignment,
      },
      studentAccess: {
        loginOk: !!studentLogin.token,
        dashboardOk,
        bodySample: bodyText.slice(0, 700),
      },
    }

    await mkdir('test-results/full-journey', { recursive: true }).catch(() => {})
    const jsonPath = 'test-results/full-journey/report.json'
    const mdPath = 'test-results/full-journey/report.md'
    const reopenMarkdown = `\n\n## Expired assignment and unit appeal journey\n\n- Semester grant allowed an unlinked assignment: **${reopenAppeals.unlinkedAssignmentSubmitted ? 'PASS' : 'FAIL'}**\n- Semester grant kept the expired unit closed: **${reopenAppeals.unitProtectedBySemesterGrant ? 'PASS' : 'FAIL'}**\n- Student filed the unit appeal from the exam screen: **${reopenAppeals.unitAppealRequestedFromExamScreen ? 'PASS' : 'FAIL'}**\n- Unit approval allowed assignment submission: **${reopenAppeals.unitAssignmentSubmitted ? 'PASS' : 'FAIL'}**\n- Unit approval did not reopen a second expired unit: **${reopenAppeals.otherUnitProtectedByFirstUnitGrant ? 'PASS' : 'FAIL'}**\n- Unit approval allowed exam submission and grading: **${reopenAppeals.unitExamSubmitted ? 'PASS' : 'FAIL'}**\n`
    await writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf8')
    await writeFile(mdPath, md(report) + reopenMarkdown, 'utf8')
    await testInfo.attach('full-journey-report-json', { path: jsonPath, contentType: 'application/json' })
    await testInfo.attach('full-journey-report-md', { path: mdPath, contentType: 'text/markdown' })
    } finally {
      try {
        if (cleanupTarget) await cleanupFullJourney(page.request, testInfo, cleanupTarget)
      } finally {
        await prisma.$disconnect()
      }
    }
  })
})

  
// Targeted layout checks shared by the quick preflight and the real continuous
// academic journey. The preflight proves presentation only, not academic results.
const auditResponsiveSizes = [{ width: 360, height: 800 }, { width: 390, height: 844 },
  { width: 414, height: 896 }, { width: 768, height: 1024 }, { width: 1024, height: 768 },
  { width: 1280, height: 720 }, { width: 1366, height: 768 }]
const supervisorAuditSizes = [...auditResponsiveSizes, { width: 640, height: 900 }, { width: 820, height: 900 }]
const filenameAuditSizes = [...auditResponsiveSizes, { width: 320, height: 844 }, { width: 1920, height: 844 }]

async function fitWidth(locator: import('@playwright/test').Locator, label: string) {
  await expect(async () => {
    await expect(locator).toBeVisible({ timeout: 3000 })
    const size = await locator.evaluate(el => {
      const box = el.getBoundingClientRect()
      return { left: box.left, right: box.right, viewport: window.innerWidth, client: el.clientWidth, scroll: el.scrollWidth }
    }, undefined, { timeout: 3000 })
    expect(size.left, label + ' begins outside the viewport').toBeGreaterThanOrEqual(-2)
    expect(size.right, label + ' extends outside the viewport').toBeLessThanOrEqual(size.viewport + 2)
    expect(size.scroll, label + ' has clipped horizontal content').toBeLessThanOrEqual(size.client + 2)
  }).toPass({ timeout: 15000, intervals: [250, 500, 1000] })
}

async function verifySupervisorDropdown(page: Page, supervisorName: string, size: { width: number; height: number }) {
  await page.bringToFront()
  await page.setViewportSize(size)
  const control = page.getByRole('combobox', { name: 'المشرف الأكاديمي', exact: true })
  const listbox = page.getByRole('listbox')
  await expect(async () => {
    if (await listbox.isVisible()) {
      await page.keyboard.press('Escape')
      await expect(listbox).toBeHidden({ timeout: 5000 })
    }
    await expect(control, 'supervisor must stay on the selected admission at ' + size.width).toContainText(supervisorName, { timeout: 8000 })
    await fitWidth(control, 'admission supervisor at ' + size.width)
    const box = await control.boundingBox({ timeout: 5000 })
    expect(box, 'supervisor control must remain rendered at ' + size.width).not.toBeNull()
    expect(box!.width, 'supervisor control width at ' + size.width).toBeGreaterThanOrEqual(180)
    // Real opening and cancellation, never selecting or saving a different supervisor.
    await control.click({ timeout: 10000 })
    await expect(listbox).toBeVisible({ timeout: 8000 })
    await expect(listbox.getByRole('option').filter({ hasText: supervisorName })).toBeVisible({ timeout: 8000 })
    await page.keyboard.press('Escape')
    await expect(listbox).toBeHidden({ timeout: 5000 })
    await expect(control).toContainText(supervisorName)
  }).toPass({ timeout: 45000, intervals: [250, 500, 1000] })
}

async function captureResearchFilename(page: Page, filename: string, size: { width: number; height: number }, testInfo: TestInfo, outputName: string) {
  await page.bringToFront()
  await page.setViewportSize(size)
  const locator = page.locator('span[dir="auto"]').filter({ hasText: filename })
  const label = 'complete research filename at ' + size.width
  const geometry = () => locator.evaluate(el => {
    const box = el.getBoundingClientRect()
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height,
      viewportWidth: window.innerWidth, viewportHeight: window.innerHeight }
  }, undefined, { timeout: 5000 })
  await expect(async () => {
    await expect(locator).toHaveCount(1)
    await expect(locator).toHaveText(filename)
    await expect(locator).toHaveCSS('overflow-wrap', 'anywhere')
    await fitWidth(locator, label)
    // Scroll through the actual layout, not a forced click or modified CSS.
    // WebKit can stall locator.screenshot's internal actionability animation
    // frames after resize, especially when another role's page was foregrounded.
    await locator.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }), undefined, { timeout: 5000 })
    const before = await geometry()
    expect(before.width, label + ' width').toBeGreaterThan(0)
    expect(before.height, label + ' height').toBeGreaterThan(0)
    expect(before.left, label + ' left').toBeGreaterThanOrEqual(-2)
    expect(before.right, label + ' right').toBeLessThanOrEqual(before.viewportWidth + 2)
    expect(before.top, label + ' top').toBeGreaterThanOrEqual(-2)
    expect(before.bottom, label + ' bottom').toBeLessThanOrEqual(before.viewportHeight + 2)
    // Capture the actual viewport with the entire filename on-screen. Keep
    // evidence mandatory and reject any movement during the capture.
    await page.screenshot({ path: testInfo.outputPath(outputName), animations: 'disabled', timeout: 15000 })
    const after = await geometry()
    for (const key of ['left', 'top', 'right', 'bottom'] as const) {
      expect(Math.abs(after[key] - before[key]), label + ' shifted during screenshot: ' + key).toBeLessThanOrEqual(2)
    }
    await expect(locator).toHaveText(filename)
    await fitWidth(locator, label)
  }).toPass({ timeout: 45000, intervals: [250, 500, 1000] })
}

// Run these two formerly failing UI checks first on a clean disposable
// database with synthetic initial records. Do NOT count this as the full
// journey or as an actual research upload/analysis or grade calculation.
test('isolated responsive supervisor and filename preflight', async ({ browser }, testInfo) => {
  test.skip(process.env.BROWSER_JOURNEY_LOCAL !== '1', 'Requires disposable browser journey runner')
  test.setTimeout(5 * 60_000)
  const engine = process.env.BROWSER_JOURNEY_ENGINE || 'chromium'
  expect(browser.browserType().name()).toBe(engine)
  const database = new URL(requiredEnv('DATABASE_URL'))
  if (database.hostname !== '127.0.0.1' || database.pathname !== '/academy_audit_browser' ||
      process.env.DIRECT_URL !== process.env.DATABASE_URL || process.env.E2E_BASE_URL !== 'https://127.0.0.1:3443' ||
      process.env.NEXT_PUBLIC_APP_URL !== process.env.E2E_BASE_URL ||
      process.env.VERCEL_ENV || process.env.CI !== 'true') throw Error('Disposable local browser preflight only')
  const db = new PrismaClient()
  const id = 'responsive-' + crypto.randomUUID()
  const password = 'QA-Only-Password!42'
  const admin = { id: id + '-admin', name: 'Responsive QA Admin', email: id + '-admin@example.test', role: 'ADMIN' }
  const supervisor = { id: id + '-supervisor', name: 'Responsive QA Supervisor', email: id + '-supervisor@example.test', role: 'SUPERVISOR' }
  const student = { id: id + '-student', name: 'Responsive QA Student', email: id + '-student@example.test', role: 'STUDENT' }
  const userIds = [admin.id, supervisor.id, student.id]
  const filename = 'research-' + 'longfilename'.repeat(9) + '-1.pdf'
  const adminContext = await browser.newContext({ baseURL: process.env.E2E_BASE_URL, ignoreHTTPSErrors: true })
  const studentContext = await browser.newContext({ baseURL: process.env.E2E_BASE_URL, ignoreHTTPSErrors: true })
  try {
    expect(await db.user.count(), 'preflight must start on a fresh isolated database').toBe(0)
    const { hashPassword } = await import('../../src/lib/password')
    const { captureEnrollmentSnapshot, graduationResearchRequirement } = await import('../../src/lib/rules-snapshot')
    await db.user.createMany({ data: [admin, supervisor, student].map(actor => ({
      ...actor, password: hashPassword(password), status: 'ACTIVE', emailVerifiedAt: new Date(),
    })) })
    const program = await db.program.create({ data: { id, slug: id, titleAr: 'برنامج اختبار توافق الواجهة', description: 'Synthetic layout fixture only',
      category: 'MASTERS', semestersCount: 2, maxStudyDays: 180, academicApproved: true,
      academicApprovedAt: new Date(), academicApprovedById: admin.id, academicReadinessStatus: 'APPROVED', registrationStatus: 'OPEN' } })
    const admission = await db.admissionApplication.create({ data: { id, reference: id,
      fullName: student.name, email: student.email, phone: '+15550100100', country: 'test', education: 'BACHELOR',
      program: program.titleAr, programId: program.id, userId: student.id, supervisorId: supervisor.id,
      supervisionMode: 'HUMAN', supervisorAt: new Date(), status: 'THESIS', approvedAt: new Date() } })
    const enrollment = await db.enrollment.create({ data: { id, userId: student.id, programId: program.id, status: 'ACTIVE' } })
    expect(graduationResearchRequirement(await captureEnrollmentSnapshot(db, enrollment, 'ENROLLMENT'))).toBe(true)
    // Metadata fixture only: no grades, approved outcomes or fake analysis.
    await db.thesisSubmission.create({ data: { id, userId: student.id, admissionId: admission.id,
      title: 'اختبار عرض اسم الملف', abstract: 'Synthetic layout input; not an academic result.', status: 'SUBMITTED',
      fileName: filename, fileMime: 'application/pdf', fileSize: 1024, fileVersion: 1 } })
    const adminPage = await adminContext.newPage()
    const studentPage = await studentContext.newPage()
    await login(adminPage, admin.email, password)
    await login(studentPage, student.email, password)
    await adminPage.bringToFront()
    await adminPage.setViewportSize({ width: 1366, height: 900 })
    await adminPage.goto('/admin')
    await adminPage.getByRole('tab', { name: /^الالتحاق الدراسي/ }).click({ timeout: 60000 })
    await adminPage.locator('tr[id="admission-' + id + '"]').getByRole('button', { name: student.name, exact: true }).click({ timeout: 60000 })
    await expect(adminPage.getByRole('combobox', { name: 'المشرف الأكاديمي', exact: true })).toContainText(supervisor.name)
    for (const size of supervisorAuditSizes) {
      await verifySupervisorDropdown(adminPage, supervisor.name, size)
    }
    expect((await db.admissionApplication.findUniqueOrThrow({ where: { id } })).supervisorId).toBe(supervisor.id)
    console.log('BROWSER_PREFLIGHT_SUPERVISOR: real select opened and closed at all nine widths without changing the assignment')
    await studentPage.bringToFront()
    await studentPage.goto('/dashboard/program/' + encodeURIComponent(program.id))
    await studentPage.getByRole('button', { name: 'بحث التخرج والمناقشة', exact: true }).click({ timeout: 60000 })
    for (const size of filenameAuditSizes) {
      await captureResearchFilename(studentPage, filename, size, testInfo, 'audit-preflight-research-filename-' + size.width + '.png')
    }
    console.log('BROWSER_PREFLIGHT_FILENAME: complete filename visible and captured at all nine widths')
  } finally {
    await adminContext.close()
    await studentContext.close()
    // Exact fixture IDs; no deletion of another account or academic record.
    await db.thesisSubmission.deleteMany({ where: { id, userId: student.id } })
    await db.enrollmentRulesSnapshot.deleteMany({ where: { enrollmentId: id, userId: student.id } })
    await db.enrollment.deleteMany({ where: { id, userId: student.id } })
    await db.admissionApplication.deleteMany({ where: { id, userId: student.id } })
    await db.session.deleteMany({ where: { userId: { in: userIds } } })
    await db.user.deleteMany({ where: { id: { in: userIds } } })
    await db.program.deleteMany({ where: { id } })
    await db.$disconnect()
  }
})

// Run against a separate real Next.js server, fresh PostgreSQL, local file
// storage, and loopback-only SMTP/model test services. Browser sessions are
// real HTTP cookies. Never use the preview/production database here.
test('isolated continuous Chromium student journey', async ({ browser }, testInfo) => {
  test.skip(process.env.BROWSER_JOURNEY_LOCAL !== '1', 'Requires disposable browser journey runner')
  const requestedEngine = process.env.BROWSER_JOURNEY_ENGINE || 'chromium'
  // Both WebKit runs reached all academic checkpoints on 288b65ce. One
  // exceeded the 20-minute whole-test limit after its final certificate marker;
  // the other completed in 15.3 minutes. Allow bounded headroom for the slower
  // runner and cleanup, without weakening any individual action/assertion.
  test.setTimeout((requestedEngine === 'webkit' ? 30 : 12) * 60_000)
  expect(browser.browserType().name(), 'isolated journey must use the requested browser engine').toBe(requestedEngine)
  console.log('BROWSER_ENGINE_VERIFIED: ' + requestedEngine)
  const database = new URL(requiredEnv('DATABASE_URL'))
  if (database.hostname !== '127.0.0.1' || database.pathname !== '/academy_audit_browser' ||
      process.env.DIRECT_URL !== process.env.DATABASE_URL || process.env.E2E_BASE_URL !== 'https://127.0.0.1:3443' ||
      process.env.NEXT_PUBLIC_APP_URL !== process.env.E2E_BASE_URL ||
      process.env.VERCEL_ENV || process.env.CI !== 'true') throw Error('Disposable local browser journey only')
  const db = new PrismaClient()
  const prefix = 'browser-' + crypto.randomUUID()
  const { PDFDocument } = await import('pdf-lib')
  const { hashPassword } = await import('../../src/lib/password')
  const { createServer: createSmtp } = await import('node:net')
  const { createServer: createHttp } = await import('node:http')
  const { once } = await import('node:events')
  const mailTokens = new Map<string, string>()
  const acceptedMail = new Map<string, number>()
  const smtp = createSmtp(socket => {
    socket.setEncoding('utf8')
    socket.setTimeout(30000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    let pending = '', recipient = '', message = '', dataMode = false
    const reply = (line: string) => socket.write(line + '\r\n')
    reply('220 loopback.test ESMTP fixture')
    socket.on('data', chunk => {
      pending += String(chunk)
      if (pending.length + message.length > 2_000_000) { socket.destroy(); return }
      for (;;) {
        const end = pending.indexOf('\r\n')
        if (end < 0) break
        const line = pending.slice(0, end)
        pending = pending.slice(end + 2)
        if (dataMode) {
          if (line !== '.') { message += line + '\r\n'; continue }
          dataMode = false
          const decoded = message.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
          const parts = [decoded]
          for (const part of message.matchAll(/(?:^|\r?\n)([A-Za-z0-9+/=]{20,}(?:\r?\n[A-Za-z0-9+/=]{5,})*)/g)) {
            parts.push(Buffer.from(part[1].replace(/\s/g, ''), 'base64').toString('utf8'))
          }
          const token = parts.join('\n').match(/[?&]token=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/)
          if (token && recipient) mailTokens.set(recipient, token[1])
          acceptedMail.set(recipient, (acceptedMail.get(recipient) ?? 0) + 1)
          message = ''
          reply('250 2.0.0 accepted locally')
        } else if (/^(EHLO|HELO)\s/i.test(line)) reply('250-loopback.test\r\n250 AUTH PLAIN')
        else if (/^AUTH PLAIN(?:\s|$)/i.test(line)) reply('235 2.7.0 authenticated')
        else if (/^MAIL FROM:/i.test(line)) { recipient = ''; reply('250 sender OK') }
        else if (/^RCPT TO:/i.test(line)) {
          const to = (line.match(/<([^>]+)>/)?.[1] || '').toLowerCase()
          if (!to.startsWith(prefix) || !to.endsWith('@example.test')) reply('550 fixture recipient denied')
          else { recipient = to; reply('250 recipient OK') }
        } else if (line === 'DATA' && recipient) { dataMode = true; message = ''; reply('354 end with dot') }
        else if (line === 'QUIT') { socket.end('221 closing\r\n'); return }
        else if (line === 'RSET' || line === 'NOOP') { recipient = ''; reply('250 OK') }
        else reply('500 unsupported fixture command')
      }
    })
  })
  const privateMarker = 'PRIVATE_EXPECTED_DISCUSSION_' + prefix
  // Real HTTP model protocol, deterministic external response only; the
  // application's source extraction, validation, jobs and scoring still run.
  const modelResponses: { operation: 'LIST' | 'GENERATE' | 'OTHER'; status: number }[] = []
  const ai = createHttp(async (req, res) => {
    const operation = req.method === 'GET' && req.url === '/v1/models' ? 'LIST'
      : req.method === 'POST' && req.url === '/v1/responses' ? 'GENERATE' : 'OTHER'
    res.on('finish', () => modelResponses.push({ operation, status: res.statusCode }))
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'gpt-5-mini', object: 'model' }] })); return
    }
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.statusCode = 404; res.end('{}'); return }
    let raw = ''
    for await (const chunk of req) {
      raw += String(chunk)
      if (raw.length > 2_000_000) { res.statusCode = 413; res.end('{}'); return }
    }
    try {
      const data = JSON.parse(raw)
      const prompt = (data.input || []).map((x: any) => typeof x.content === 'string' ? x.content : JSON.stringify(x.content)).join('\n')
      const match = prompt.match(/# (\d+)\n([^\n]+)/)
      const evidence = match ? [{ chunkIndex: Number(match[1]), quote: match[2].trim().slice(0, 60) }] : []
      let output: string
      if (prompt.includes('SCIENTIFIC_SOURCE_GROUP')) {
        const finding = { assessment: 'ملاحظة علمية على المصدر المرفوع للاختبار.', evidence }
        output = JSON.stringify({ executiveSummary: finding, methodologySuitability: finding, literatureEvaluation: finding,
          resultsAlignment: finding, titleConsistency: finding, citationQuality: finding, strengths: [finding], weaknesses: [finding],
          readiness: { ...finding, level: 'READY_FOR_HUMAN_REVIEW' } })
      } else if (prompt.includes('PRIVATE_QUESTION_GROUP')) {
        output = JSON.stringify({ questions: evidence.length ? [{ question: 'كيف تبرر اختيار المنهجية العلمية؟', focus: 'المنهجية', expectedDiscussion: privateMarker, evidence }] : [] })
      } else if (prompt.includes('لخص مقطعاً') || prompt.includes('لخص هذا المقطع')) {
        output = 'يلخص البحث الحوكمة والمنهجية والنتائج وفق الأدلة المستخرجة من المستند.'
      } else {
        output = JSON.stringify({ problem: 'إشكالية البحث', keyFindings: ['نتيجة'], summary: 'تغذية راجعة اختبارية', strengths: [], improvements: [] })
      }
      res.end(JSON.stringify({ output_text: output, usage: { input_tokens: 10, output_tokens: 20 } }))
    } catch { res.statusCode = 400; res.end('{}') }
  })
  type Actor = { id: string; role: string; name: string }
  const admin = { id: prefix + '-admin', role: 'ADMIN', name: 'QA Admin' }
  const supervisor = { id: prefix + '-supervisor', role: 'SUPERVISOR', name: 'QA Supervisor' }
  const outsider = { id: prefix + '-outsider', role: 'SUPERVISOR', name: 'QA Outsider' }
  let actor: Actor = admin
  const pages = new Map<Actor, Page>()
  async function actorPage(who: Actor) {
    const existing = pages.get(who)
    if (existing) return existing
    const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL, ignoreHTTPSErrors: true })
    const page = await context.newPage()
    pages.set(who, page)
    return page
  }
  function waitForApi(page: Page, pathname: string, method: string) {
    return page.waitForResponse(r => new URL(r.url()).pathname === pathname && r.request().method() === method, { timeout: 90_000 })
  }
  async function check(response: { status(): number; json(): Promise<any> }, label: string, status = 200) {
    const data = await response.json().catch(() => ({}))
    expect(response.status(), label + ': ' + JSON.stringify(data).slice(0, 500)).toBe(status)
    return data
  }
  async function signIn(who: Actor, email: string, password: string) {
    const page = await actorPage(who)
    await page.goto('/login')
    await page.locator('#login-email').fill(email)
    await page.locator('#login-pass').fill(password)
    const signed = waitForApi(page, '/api/auth/login', 'POST')
    await page.getByRole('button', { name: 'دخول إلى المنصة' }).click()
    expect((await check(await signed, 'browser login')).user.id).toBe(who.id)
    // A 200 with user:null is intentionally a valid anonymous /me response.
    // Require the actual logged-in identity, in both browser and API context.
    await expect.poll(async () => page.evaluate(async () => (await (await fetch('/api/auth/me', { cache: 'no-store' })).json()).user?.id ?? null)).toBe(who.id)
    await expect.poll(async () => {
      // Retry one connection reset on this read-only loopback check, not an HTTP failure.
      const identity = await page.request.get('/api/auth/me', { maxRetries: 1 })
      if (identity.status() !== 200) return null
      return (await identity.json()).user?.id ?? null
    }).toBe(who.id)
  }
  const request = (body: object) => body
  function route(method: string, pathname: string) {
    return async (input: object | Request, context?: { params: Promise<{ id: string }> }) => {
      const page = await actorPage(actor)
      let target = pathname
      if (context) target = target.replace('[id]', encodeURIComponent((await context.params).id))
      if (input instanceof Request) {
        const parsed = new URL(input.url)
        target = parsed.pathname + parsed.search
        if (input.headers.get('content-type')?.startsWith('multipart/form-data')) {
          const multipart: Record<string, string | { name: string; mimeType: string; buffer: Buffer }> = {}
          for (const [key, value] of (await input.formData()).entries() as unknown as Iterable<[string, string | File]>) {
            multipart[key] = typeof value === 'string' ? value : { name: value.name, mimeType: value.type, buffer: Buffer.from(await value.arrayBuffer()) }
          }
          return page.request.fetch(target, { method, multipart, timeout: 90_000 })
        }
      }
      return page.request.fetch(target, { method, ...(method === 'GET' ? {} : { data: input }), timeout: 90_000 })
    }
  }
  const review = route('POST', '/api/supervisor/thesis-decision')
  const decide = route('PATCH', '/api/admin/thesis')
  const configureDefenseCommittee = route('POST', '/api/defense/sessions')
  const defenseLifecycle = route('POST', '/api/defense/lifecycle')
  const upload = route('POST', '/api/thesis/upload-chunk')
  const studentThesis = route('GET', '/api/thesis')
  const submitThesis = route('POST', '/api/thesis')
  const titleAction = route('POST', '/api/supervisor/thesis-titles')
  const proposeTitle = route('POST', '/api/thesis/topics')
  const reviewDraft = route('PATCH', '/api/thesis/drafts')
  const uploadDraftChunk = route('POST', '/api/thesis/drafts/upload-chunk')
  const questionAction = route('POST', '/api/supervisor/thesis-preparation')
  // DB is fresh before any operation. No existing users, credentials or
  // records are used. The runner discards the entire service after this job.
  expect(await db.user.count()).toBe(0)
  smtp.listen(2526, '127.0.0.1')
  await once(smtp, 'listening')
  ai.listen(4318, '127.0.0.1')
  await once(ai, 'listening')
  const id = prefix + '-continuous'
  const learner = { id: id + '-pending', role: 'STUDENT', name: 'طالب اختبار أكاديمي' }
  const email = id + '@example.test'
  const password = 'QA-Only-Password!42'
  const title = 'دراسة أثر الحوكمة على الأداء المؤسسي'
  const abstract = 'تدرس الخطة أثر الحوكمة على الأداء المؤسسي باستخدام المقابلات وتحليل البيانات وتوضح العينة والمنهج والأهداف.'
  const rationale = 'موضوع بحث مرتبط بالتخصص ويتيح دراسة تطبيقية واضحة.'
  const evaluate = route('POST', '/api/defense/evaluations')
  const graduate = route('POST', '/api/admin/graduation-requests')
  const login = route('POST', '/api/auth/login')
  const admit = route('POST', '/api/admissions')
  const admitDecision = route('PATCH', '/api/admin/admissions')
  const checkout = route('POST', '/api/payments/checkout')
  const uploadProof = route('POST', '/api/payments/proofs')
  const reviewProof = route('PATCH', '/api/admin/payments/proofs/[id]')
  const directConfirm = route('PATCH', '/api/admin/payments')
  const tuitionAppeal = route('POST', '/api/tuition-appeals')
  const tuitionDecision = route('PATCH', '/api/admin/tuition-appeals')
  const installment = route('POST', '/api/payments/installment')
  const progress = route('POST', '/api/progress')
  const unitExam = route('GET', '/api/exam/detail')
  const startUnitExam = route('POST', '/api/exam/detail')
  const readDraft = route('GET', '/api/exam-draft')
  const submitAssignment = route('POST', '/api/assignments')
  const gradeAssignment = route('PATCH', '/api/admin/assignments')
  const startProgramExam = route('POST', '/api/program-exam/start')
  const reviewExamAppeal = route('PATCH', '/api/program-exam/appeal')
  const approveGrade = route('POST', '/api/admin/grade-approvals')
  const approveSemester = route('POST', '/api/admin/semester-approvals')
  let admissionId = ''
  let enrollmentId = ''
  const scope = { enrollmentId: '', admissionId: '', userId: '', programId: id }
  const studentView = () => studentThesis(new Request('http://127.0.0.1:3000/api/thesis?admissionId=' + admissionId))
  let thesisId = ''
  try {
    // This flag is set only by the disposable workflow that waits for the fixture
    // above before starting a fresh application process.
    if (process.env.BROWSER_JOURNEY_FRESH_SERVER === '1') {
      const readinessPage = await actorPage(admin)
      await expect.poll(async () => {
        const response = await readinessPage.request.get('/api/deploy-info', { timeout: 3_000 }).catch(() => null)
        return response?.status() ?? 0
      }, { timeout: 50_000, message: 'Wait for the fresh server after the loopback model starts' }).toBe(200)
    }
    // Staff and published academic content are fixture inputs, never results.
    for (const staff of [admin, supervisor, outsider]) {
      const staffEmail = staff.id + '@example.test'
      await db.user.create({ data: { ...staff, email: staffEmail, password: hashPassword(password), status: 'ACTIVE' } })
      actor = staff
      await signIn(actor, staffEmail, password)
    }
    const program = await db.program.create({ data: { id, slug: id, titleAr: 'برنامج رحلة الطالب المتصلة', category: 'MASTERS',
      description: 'منهاج اصطناعي للاختبار فقط', semestersCount: 2, maxStudyDays: 180, price: 1200,
      admissionRules: { requiredDocuments: ['DEGREE', 'ID', 'PHOTO', 'CV'] },
      academicApproved: true, academicApprovedAt: new Date(), academicApprovedById: admin.id, academicReadinessStatus: 'APPROVED', registrationStatus: 'OPEN' } })
    const curriculum: Array<{ semester: number; unit: { id: string }; quiz: { id: string; questions: Array<{ id: string }> }; exam: { id: string; questions: Array<{ id: string }> }; assignment: { id: string } }> = []
    for (const semester of [1, 2]) {
      const unit = await db.unit.create({ data: { programId: id, semester, order: 1,
        title: 'QA وحدة الفصل ' + semester, content: JSON.stringify([{ heading: 'الحوكمة', body: 'الرقابة والمساءلة وإدارة المخاطر' }]), status: 'APPROVED' } })
      const quiz = await db.exam.create({ data: { unitId: unit.id, title: 'QA quiz ' + semester, status: 'READY', passScore: 60,
        questions: { create: { order: 1, type: 'MCQ', text: 'ما مبدأ الحوكمة؟', options: '["المساءلة","تجاهل الرقابة"]', correctAnswer: '0', points: 100 } } }, include: { questions: true } })
      const exam = await db.programExam.create({ data: { programId: id, semester, title: 'QA semester ' + semester,
        status: 'READY', totalPoints: 100, passScore: 60, questions: { create: { order: 1, type: 'MCQ', text: 'ما هدف الرقابة؟',
          options: '["تحسين الأداء","إلغاء المساءلة"]', correctAnswer: '0', points: 100, status: 'PUBLISHED' } } }, include: { questions: true } })
      const assignment = await db.programAssignment.create({ data: { programId: id, semester, title: 'واجب الحوكمة ' + semester,
        description: 'حلل أثر المساءلة على المخاطر المؤسسية', type: 'CASE_STUDY', status: 'PUBLISHED', points: 100, weight: 20 } })
      curriculum.push({ semester, unit, quiz, exam, assignment })
    }

    actor = learner
    const learnerPage = await actorPage(learner)
    const responsiveAuditSizes = auditResponsiveSizes
    // Preserve the report's exact seven dimensions in every targeted probe;
    // retain the previous extreme-width and breakpoint coverage as well.
    const auditViewports = [...responsiveAuditSizes, { width: 320, height: 844 }, { width: 1920, height: 844 }]
    const reportSizesPlus = (...widths: number[]) => [
      ...responsiveAuditSizes,
      ...widths.filter(width => !responsiveAuditSizes.some(size => size.width === width)).map(width => ({ width, height: 900 })),
    ]
    // Hydration can replace an initially visible node. Re-resolve the locator
    // on every attempt and require a successful screenshot with the same fit
    // assertions; do not skip evidence or suppress persistent layout failures.
    async function captureAudit(locator: import('@playwright/test').Locator, label: string, filename: string) {
      await expect(async () => {
        await fitWidth(locator, label)
        await locator.screenshot({ path: testInfo.outputPath(filename), animations: 'disabled', timeout: 5000 })
      }).toPass({ timeout: 30000, intervals: [250, 500, 1000] })
    }
    // Exercise the real Next.js/CSS bundle on each audited viewport, not an unstyled component harness.
    const originalViewport = learnerPage.viewportSize()
    await learnerPage.goto('/login')
    for (const { width, height } of auditViewports) {
      await learnerPage.setViewportSize({ width, height })
      const academyTitle = learnerPage.locator('h1').filter({ hasText: 'الأكاديمية الأمريكية' })
      await captureAudit(academyTitle, 'login academy title at ' + width, 'audit-login-title-' + width + '.png')
      await fitWidth(learnerPage.getByRole('button', { name: /المتابعة باستخدام Google/ }), 'Google sign-in at ' + width)
      await fitWidth(learnerPage.getByRole('tablist'), 'authentication tabs at ' + width)
      await fitWidth(learnerPage.getByRole('tab', { name: 'تسجيل الدخول', exact: true }), 'login tab at ' + width)
      await fitWidth(learnerPage.getByRole('tab', { name: 'حساب جديد', exact: true }), 'registration tab at ' + width)
      await fitWidth(learnerPage.locator('#login-email'), 'login email at ' + width)
      await fitWidth(learnerPage.getByRole('button', { name: 'دخول إلى المنصة', exact: true }), 'login submit at ' + width)
    }
    await learnerPage.goto('/apply?tab=track')
    const trackingTab = learnerPage.getByRole('tab', { name: 'تتبع طلبك', exact: true })
    await expect(trackingTab).toHaveAttribute('aria-selected', 'true')
    await learnerPage.getByRole('tab', { name: 'طلب خدمة/التحاق', exact: true }).click()
    await expect(learnerPage).toHaveURL(/\/apply$/)
    await learnerPage.goBack()
    await expect(trackingTab).toHaveAttribute('aria-selected', 'true')
    await learnerPage.reload()
    await expect(trackingTab).toHaveAttribute('aria-selected', 'true')
    if (originalViewport) await learnerPage.setViewportSize(originalViewport)
    await learnerPage.goto('/register')
    for (const { width, height } of auditViewports) {
      await learnerPage.setViewportSize({ width, height })
      await expect(learnerPage.getByRole('tab', { name: 'حساب جديد', exact: true })).toHaveAttribute('aria-selected', 'true')
      for (const id of ['reg-name', 'reg-email', 'reg-pass', 'reg-phone', 'reg-country']) {
        await fitWidth(learnerPage.locator('#' + id), 'registration ' + id + ' at ' + width)
      }
      await captureAudit(learnerPage.getByRole('button', { name: 'إنشاء الحساب والانضمام', exact: true }), 'registration submit at ' + width, 'audit-register-submit-' + width + '.png')
    }
    if (originalViewport) await learnerPage.setViewportSize(originalViewport)
    console.log('BROWSER_AUDIT_UI_PUBLIC: login title, controls and registration at all seven report sizes plus extreme widths; direct tracking/history/reload')
    await learnerPage.locator('#reg-name').fill(learner.name)
    await learnerPage.locator('#reg-email').fill(email)
    await learnerPage.locator('#reg-pass').fill(password)
    await learnerPage.locator('#reg-phone').fill('+15550100101')
    await learnerPage.locator('#reg-country').fill('كندا')
    const registrationResponse = waitForApi(learnerPage, '/api/auth/register', 'POST')
    await learnerPage.getByRole('button', { name: 'إنشاء الحساب والانضمام' }).click()
    const registered = await check(await registrationResponse, 'student registers using browser')
    learner.id = registered.user.id
    expect(registered.requiresEmailVerification).toBe(true)
    expect((await check(await login(request({ email, password })), 'unverified login refused', 403)).code).toBe('EMAIL_NOT_VERIFIED')
    await expect.poll(() => mailTokens.get(email), { timeout: 20000 }).toBeTruthy()
    await learnerPage.goto('/api/auth/verify-email?token=' + encodeURIComponent(mailTokens.get(email)!))
    await expect(learnerPage).toHaveURL(/email_verified=1/)
    expect((await db.user.findUniqueOrThrow({ where: { id: learner.id } })).emailVerifiedAt).not.toBeNull()
    await signIn(learner, email, password)
    expect(await db.session.count({ where: { userId: learner.id } })).toBe(1)
    console.log('BROWSER_PLATFORM 1/6: real registration UI, SMTP verification and cookie session')

    async function documentBytes(label: string) {
      const doc = await PDFDocument.create()
      doc.addPage().drawText('Synthetic QA only: ' + label)
      return new Uint8Array(await doc.save())
    }
    const form = new FormData()
    Object.entries({ fullName: learner.name, fullNameEn: 'Test Academic Student', email, phone: '+15550100101',
      country: 'كندا', nationalId: 'QA-123456789', birthDate: '1990-01-01', address: 'Synthetic test address',
      education: 'BACHELOR', program: program.titleAr, programId: id, acknowledged: 'true' }).forEach(([key, value]) => form.set(key, value))
    for (const type of ['DEGREE', 'ID', 'PHOTO', 'CV']) form.set('doc_' + type, new File([await documentBytes(type)], 'qa-' + type + '.pdf', { type: 'application/pdf' }))
    const admission = await check(await admit(new Request('http://127.0.0.1:3000/api/admissions', { method: 'POST', body: form })), 'student applies with four documents')
    const storedAdmission = await db.admissionApplication.findUniqueOrThrow({ where: { reference: admission.reference } })
    admissionId = storedAdmission.id
    scope.admissionId = admissionId
    scope.userId = learner.id
    expect(storedAdmission).toMatchObject({ userId: learner.id, programId: id, status: 'AWAITING_FEE' })
    expect(await db.admissionDocument.count({ where: { admissionId } })).toBe(4)
    const appFee = await db.payment.findFirstOrThrow({ where: { admissionId, purpose: 'APPLICATION_FEE' } })
    actor = admin
    await check(await admitDecision(request({ id: admissionId, status: 'AWAITING_TUITION' })), 'admission before application fee refused', 400)

    // Real manual payment path, but never real money: student chooses a
    // payment method, uploads a generated receipt, admin rejects/accepts it.
    const pay = async (payment: { id: string; invoiceNo: string; amount: number }, rejectFirst = false) => {
      actor = learner
      await check(await checkout(request({ invoiceNo: payment.invoiceNo, method: 'DIRECT_PAYMENT' })), 'select manual payment')
      const uploadReceipt = async (suffix: string) => {
        const data = new FormData()
        data.set('paymentId', payment.id)
        data.set('amount', String(payment.amount))
        data.set('file', new File([await documentBytes(payment.id + suffix)], 'qa-receipt.pdf', { type: 'application/pdf' }))
        const proof = (await check(await uploadProof(new Request('http://127.0.0.1:3000/api/payments/proofs', { method: 'POST', body: data })), 'student uploads payment proof')).proof
        expect(proof.status).toBe('PENDING')
        return proof
      }
      let proof = await uploadReceipt('-first')
      actor = admin
      await check(await directConfirm(request({ id: payment.id })), 'cannot bypass pending proof', 409)
      if (rejectFirst) {
        await check(await reviewProof(request({ action: 'REJECT', reason: 'إثبات تجريبي يحتاج نسخة أوضح' }), { params: Promise.resolve({ id: proof.id }) }), 'reject proof')
        expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('UNPAID')
        actor = learner
        proof = await uploadReceipt('-replacement')
        actor = admin
      }
      const paid = await check(await reviewProof(request({ action: 'ACCEPT', reason: 'مطابقة إيصال اصطناعي في قاعدة الاختبار' }), { params: Promise.resolve({ id: proof.id }) }), 'approve proof and settle invoice')
      expect(paid.receiptNo).toBeTruthy()
      expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('PAID')
      await check(await reviewProof(request({ action: 'ACCEPT' }), { params: Promise.resolve({ id: proof.id }) }), 'cannot settle same proof twice', 409)
      actor = learner
    }
    await pay(appFee, true)
    expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })).status).toBe('UNDER_REVIEW')
    actor = admin
    await check(await admitDecision(request({ id: admissionId, supervisorId: supervisor.id })), 'assign human supervisor')
    await check(await admitDecision(request({ id: admissionId, status: 'AWAITING_TUITION' })), 'real admission approval creates tuition invoice')
    const tuition = await db.payment.findFirstOrThrow({ where: { admissionId, purpose: 'TUITION' } })
    expect(tuition.amount).toBe(1200)
    actor = learner
    const appeal = (await check(await tuitionAppeal(request({ admissionId, requestedInitialAmount: 300,
      proposedSchedule: '300 ثم 300 ثم 600', reason: 'أطلب تقسيم الرسوم الدراسية على ثلاث دفعات.' })), 'student requests installment plan')).appeal
    expect(appeal.status).toBe('PENDING')
    await check(await installment(request({ admissionId, amount: 300 })), 'installment cannot precede approval', 400)
    actor = admin
    await check(await tuitionDecision(request({ id: appeal.id, decision: 'APPROVE', approvedInitialAmount: 300,
      firstSemesterRequiredAmount: 600, finalRequiredAmount: 1200, adminNote: 'اعتماد خطة الدفعات الاختبارية' })), 'admin approves installment plan')
    actor = learner
    const makeInstallment = async (amount: number) => (await check(await installment(request({ admissionId, amount })), 'student creates installment')).payment
    await pay(await makeInstallment(300))
    const enrollment = await db.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId: learner.id, programId: id } } })
    enrollmentId = enrollment.id
    scope.enrollmentId = enrollmentId
    expect(enrollment.status).toBe('ACTIVE')
    expect((await db.enrollmentRulesSnapshot.findUniqueOrThrow({ where: { enrollmentId } })).basis).toBe('ENROLLMENT')
    expect(await db.enrollmentSemesterState.count({ where: { enrollmentId } })).toBe(2)
    const ready = (semester: number) => progress(request({ programId: id, semester, action: 'READY_FOR_EXAM' }))
    expect((await check(await ready(1), 'first semester fee gate before half paid', 402)).code).toBe('TUITION_HALF_REQUIRED')
    await pay(await makeInstallment(300))
    expect((await db.payment.findMany({ where: { admissionId, purpose: 'TUITION_INSTALLMENT', status: 'PAID' } })).reduce((sum, p) => sum + p.amount, 0)).toBe(600)
    console.log('BROWSER_PLATFORM 2/6: documents, fee rejection/resubmission, admission, installments and tuition gate')

    const proposal = () => proposeTitle(request({ admissionId, programId: id, proposedTitle: title, rationale }))
    expect((await check(await studentView(), 'before academic eligibility')).thesisGate.open).toBe(false)
    await check(await proposal(), 'title blocked before approved semesters', 403)
    expect(await db.certificate.count({ where: { enrollmentId } })).toBe(0)
    const unitDetail = (examId: string) => unitExam(new Request('http://127.0.0.1:3000/api/exam/detail?examId=' + examId))
    const approve = async (attemptId: string, targetType: 'UNIT_EXAM' | 'PROGRAM_EXAM') => {
      actor = admin
      await check(await approveGrade(request({ targetType, attemptId, note: 'مصادقة درجة من المحاولة المسلمة' })), 'approve actual attempt grade')
      actor = learner
    }
    await check(await unitDetail(curriculum[1].quiz.id), 'second semester locked before first approved result', 403)
    for (const { semester, unit, quiz, exam, assignment } of curriculum) {
      if (semester === 2) {
        expect((await check(await ready(2), 'second semester locked by remaining tuition', 402)).code).toBe('TUITION_FULL_REQUIRED')
        await pay(await makeInstallment(600))
      }
      actor = learner
      await learnerPage.goto('/unit/' + unit.id)
      const study = waitForApi(learnerPage, '/api/progress', 'POST')
      await learnerPage.getByRole('button', { name: 'تسجيل الإكمال' }).click()
      await check(await study, 'student completes study unit using browser')
      const assignmentForm = new FormData()
      assignmentForm.set('assignmentId', assignment.id)
      assignmentForm.set('answerText', 'المساءلة والرقابة الداخلية تقللان المخاطر وترفعان جودة الأداء المؤسسي.')
      assignmentForm.set('file', new File([await documentBytes('coursework ' + semester)], 'assignment.pdf', { type: 'application/pdf' }))
      let work = (await check(await submitAssignment(new Request('http://127.0.0.1:3000/api/assignments', { method: 'POST', body: assignmentForm })), 'student submits assignment file')).submission
      actor = admin
      await check(await gradeAssignment(request({ submissionId: work.id, status: 'NEEDS_REVISION', feedback: 'يرجى إضافة مثال تطبيقي.' })), 'assignment revision requested')
      actor = learner
      work = (await check(await submitAssignment(request({ assignmentId: assignment.id, answerText: 'مثال تطبيقي: ضبط الصلاحيات ومراجعة المؤشرات ومخاطر الاحتيال.' })), 'student revises assignment')).submission
      actor = admin
      await check(await gradeAssignment(request({ submissionId: work.id, status: 'GRADED', score: 85, feedback: 'اكتملت الإجابة التطبيقية.' })), 'human grades submitted assignment')
      actor = learner
      const qid = quiz.questions[0].id
      const unitUrl = '/exam/' + quiz.id
      let loaded = waitForApi(learnerPage, '/api/exam/detail', 'GET')
      await learnerPage.goto(unitUrl)
      const preview = await check(await loaded, 'open real unit exam screen')
      expect(preview.questions).toEqual([])
      expect(preview.exam.draftScope).toBeNull()
      expect(await db.examAttempt.count({ where: { userId: learner.id, examId: quiz.id } })).toBe(0)
      expect(await db.examDraft.count({ where: { userId: learner.id, examId: quiz.id } })).toBe(0)
      await learnerPage.getByRole('button', { name: 'العودة إلى جدول الدراسة', exact: true }).click()
      expect(await db.examAttempt.count({ where: { userId: learner.id, examId: quiz.id } })).toBe(0)
      loaded = waitForApi(learnerPage, '/api/exam/detail', 'GET')
      await learnerPage.goto(unitUrl)
      const afterCancel = await check(await loaded, 'preview again after leaving without starting')
      expect(afterCancel.questions).toEqual([])
      expect(afterCancel.exam.draftScope).toBeNull()
      const started = waitForApi(learnerPage, '/api/exam/detail', 'POST')
      await learnerPage.getByRole('button', { name: 'ابدأ الامتحان', exact: true }).click()
      await check(await started, 'explicitly start real unit exam')
      const firstAttempt = await db.examAttempt.findFirstOrThrow({ where: { userId: learner.id, examId: quiz.id, status: 'STARTED' } })
      const wrong = [{ questionId: qid, selectedOption: 1 }]
      const saved = waitForApi(learnerPage, '/api/exam-draft', 'POST')
      await learnerPage.locator('#opt-' + qid + '-1').click()
      expect((await check(await saved, 'browser autosaves exam draft')).updatedAt).toBeTruthy()
      await learnerPage.evaluate(key => localStorage.removeItem(key), 'aact-exam-draft:UNIT:' + quiz.id)
      loaded = waitForApi(learnerPage, '/api/exam/detail', 'GET')
      await learnerPage.reload()
      await check(await loaded, 'reload real running exam')
      await expect(learnerPage.locator('#opt-' + qid + '-1')).toHaveAttribute('data-state', 'checked')
      expect(await db.examAttempt.count({ where: { userId: learner.id, examId: quiz.id, status: 'STARTED' } })).toBe(1)
      const resumed = await check(await readDraft(new Request('http://127.0.0.1:3000/api/exam-draft?examType=UNIT&examId=' + quiz.id)), 'read persisted exam draft')
      expect(resumed.draft.answers).toMatchObject(wrong)
      const failure = waitForApi(learnerPage, '/api/exam/submit', 'POST')
      await learnerPage.getByRole('button', { name: 'تسليم وتصحيح آلي' }).click()
      const failed = await check(await failure, 'submit failing answer through browser')
      expect(failed).toMatchObject({ attemptId: firstAttempt.id, passed: false, score: 0 })
      expect(JSON.stringify(failed.results)).not.toContain('correctAnswerText')
      const unitPercentage = learnerPage.getByText('النسبة المئوية', { exact: true }).locator('..')
      await expect(learnerPage.getByRole('heading', { name: 'لم تجتز هذه المرة — لا تستسلم', exact: true })).toBeVisible()
      await expect(unitPercentage.getByText('0%', { exact: true })).toBeVisible()
      await approve(failed.attemptId, 'UNIT_EXAM')
      loaded = waitForApi(learnerPage, '/api/exam/detail', 'GET')
      await learnerPage.goto(unitUrl)
      const retryPreview = await check(await loaded, 'preview retry failed unit through browser')
      expect(retryPreview.questions).toEqual([])
      expect(retryPreview.exam.draftScope).toBeNull()
      const retried = waitForApi(learnerPage, '/api/exam/detail', 'POST')
      await learnerPage.getByRole('button', { name: 'ابدأ الامتحان', exact: true }).click()
      await check(await retried, 'explicitly retry failed unit through browser')
      await learnerPage.locator('#opt-' + qid + '-0').click()
      const success = waitForApi(learnerPage, '/api/exam/submit', 'POST')
      await learnerPage.getByRole('button', { name: 'تسليم وتصحيح آلي' }).click()
      const passed = await check(await success, 'submit correct answer through browser')
      expect(passed).toMatchObject({ passed: true, score: 100 })
      expect(passed.attemptId).not.toBe(failed.attemptId)
      await expect(learnerPage.getByRole('heading', { name: 'مبروك! اجتزت الاختبار', exact: true })).toBeVisible()
      await expect(unitPercentage.getByText('100%', { exact: true })).toBeVisible()
      console.log('BROWSER_PLATFORM unit result semester ' + semester + ': visible 0% fail and 100% pass')
      await approve(passed.attemptId, 'UNIT_EXAM')
      await check(await unitDetail(quiz.id), 'passed exam cannot restart', 409)
      await expect.poll(() => db.examDraft.count({ where: { userId: learner.id, examId: quiz.id } })).toBe(0)
      console.log('BROWSER_PLATFORM coursework semester ' + semester + ': study, revision, fail, resume, retry and official grade approvals')

      await check(await startProgramExam(request({ examId: exam.id })), 'semester exam requires readiness', 403)
      await check(await ready(semester), 'student marks ready for semester exam')
      const examQ = exam.questions[0].id
      const takeSemester = async (choice: number) => {
        const loaded = waitForApi(learnerPage, '/api/program-exam/detail', 'GET')
        await learnerPage.goto('/exam/' + exam.id + '?kind=final')
        await check(await loaded, 'semester exam screen')
        const started = waitForApi(learnerPage, '/api/program-exam/start', 'POST')
        await learnerPage.getByRole('button', { name: /بدء الامتحان بدون مراقبة/ }).click()
        await check(await started, 'browser starts semester exam')
        await learnerPage.locator('#opt-' + examQ + '-' + choice).click()
        const submitted = waitForApi(learnerPage, '/api/program-exam/submit', 'POST')
        await learnerPage.getByRole('button', { name: 'تسليم وتصحيح آلي' }).click()
        return check(await submitted, 'browser submits semester exam')
      }
      const first = await takeSemester(1)
      expect(first.passed).toBe(false)
      await learnerPage.getByRole('button', { name: 'اعتراض على النتيجة' }).click()
      await learnerPage.getByPlaceholder(/اكتب سبب الاعتراض بالتفصيل/).fill('أطلب مراجعة تصحيح إجابتي قبل المحاولة التالية.')
      const appealResponse = waitForApi(learnerPage, '/api/program-exam/appeal', 'POST')
      await learnerPage.getByRole('button', { name: 'إرسال الاعتراض للمراجعة اليدوية' }).click()
      await check(await appealResponse, 'student submits real result appeal in browser')
      actor = outsider
      await check(await reviewExamAppeal(request({ attemptId: first.attemptId, action: 'REJECT', response: 'غير مخول' })), 'unassigned reviewer refused', 403)
      actor = admin
      await check(await approveSemester(request({ enrollmentId, semester })), 'pending appeal prevents semester closure', 409)
      actor = supervisor
      await check(await reviewExamAppeal(request({ attemptId: first.attemptId, action: 'REJECT', response: 'تمت مراجعة الإجابة وهي غير صحيحة.' })), 'assigned supervisor resolves appeal')
      expect((await db.programExamAttempt.findUniqueOrThrow({ where: { id: first.attemptId } })).appealStatus).toBe('REVIEWED')
      await approve(first.attemptId, 'PROGRAM_EXAM')
      const passedExam = await takeSemester(0)
      expect(passedExam.passed).toBe(true)
      await approve(passedExam.attemptId, 'PROGRAM_EXAM')
      actor = admin
      await check(await approveSemester(request({ enrollmentId, semester })), 'admin cannot close without student raise', 409)
      actor = learner
      const decision = await check(await progress(request({ programId: id, semester, action: 'SEMESTER_DECISION', intent: 'EARLY_FINISH', consentToZeros: true })), 'student raises semester')
      expect(decision.decision.status).toBe('RAISED')
      actor = admin
      await check(await approveSemester(request({ enrollmentId, semester, note: 'اعتماد المعدل المحتسب من درجات فعلية' })), 'admin approves computed semester result')
      const state = await db.enrollmentSemesterState.findUniqueOrThrow({ where: { enrollmentId_semester: { enrollmentId, semester } } })
      expect(state.status).toBe('CLOSED')
      expect(state.approvedScore).toBeGreaterThan(50)
      expect((await db.semesterDecision.findUniqueOrThrow({ where: { enrollmentId_semester: { enrollmentId, semester } } })).status).toBe('DECIDED')
      actor = learner
      await check(await unitDetail(quiz.id), 'closed semester cannot reopen through ordinary exam start', 403)
      if (semester === 1) console.log('BROWSER_PLATFORM 3/6: first semester coursework, failed exams, appeal, retry and formal closure')
      else console.log('BROWSER_PLATFORM 4/6: second semester opened only after first decision and full payment, then closed')
    }
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).status).toBe('ACTIVE')
    expect(await db.certificate.count({ where: { enrollmentId } })).toBe(0)
    expect((await check(await studentView(), 'eligible student')).thesisGate.open).toBe(true)
    const cronSecret = requiredEnv('CRON_SECRET')
    const cron = (name: 'thesis-eligibility' | 'thesis-processing') =>
      learnerPage.request.get('/api/cron/' + name, { headers: { authorization: 'Bearer ' + cronSecret }, timeout: 240_000 })
    await check(await cron('thesis-eligibility'), 'scheduled eligibility reconciliation')
    await check(await cron('thesis-eligibility'), 'repeat eligibility reconciliation without duplicate notices')
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'thesis-eligible:' + enrollmentId + ':' } } })).toBe(3)
    console.log('BROWSER_PLATFORM 5/6: canonical academic and research eligibility without forged grades')
    console.log('BROWSER_RESEARCH 1/8: actual academic eligibility and deduplicated notices')
    // The SAME student starts and completes a second master's registration
    // with an approved no-research formula while the first research program
    // is still active. Only curriculum is seeded. All business mutations use
    // the actual application routes and independent authenticated actors.
    const exemptProgramId = id + '-without-research'
    const exemptTitle = 'QA برنامج دون بحث'
    const { gradingFormulaSignature } = await import('../../src/lib/program-tracks')
    const exemptFormula = [
      { key: 'semester1_quizzes', label: 'اختبارات الفصل الأول', weight: 20, description: '' },
      { key: 'semester1_exam', label: 'امتحان الفصل الأول', weight: 30, description: '' },
      { key: 'semester2_quizzes', label: 'اختبارات الفصل الثاني', weight: 20, description: '' },
      { key: 'semester2_exam', label: 'امتحان الفصل الثاني', weight: 30, description: '' },
    ]
    const exemptRules = { requiredDocuments: ['DEGREE', 'ID', 'PHOTO', 'CV'], academicProfile: {
      finalEvaluationFormula: exemptFormula,
      approvedFormulaSignature: gradingFormulaSignature(exemptFormula),
      approvedFormulaAt: new Date(Date.now() - 60_000).toISOString(),
      thesisRequirement: 'لا يتطلب هذا البرنامج بحث تخرج أو مناقشة',
    } }
    await db.program.create({ data: { id: exemptProgramId, slug: exemptProgramId, titleAr: exemptTitle, category: 'MASTERS',
      description: 'منهاج اصطناعي للاختبار دون بحث', semestersCount: 2, maxStudyDays: 180, price: 1200,
      academicApproved: true, academicApprovedAt: new Date(), academicApprovedById: admin.id,
      academicReadinessStatus: 'APPROVED', registrationStatus: 'OPEN' } })
    actor = admin
    await check(await route('PUT', '/api/admin/program-rules')({ programId: exemptProgramId, rules: exemptRules }), 'save approved no-research admission rules through administration')
    const exemptCurriculum: Array<{ semester: number; unit: { id: string }; quiz: { id: string; questions: Array<{ id: string }> }; exam: { id: string; questions: Array<{ id: string }> } }> = []
    for (const semester of [1, 2]) {
      const unit = await db.unit.create({ data: { programId: exemptProgramId, semester, order: 1, title: 'QA exempt unit ' + semester,
        content: JSON.stringify([{ heading: 'الحوكمة', body: 'الرقابة والمساءلة وإدارة المخاطر' }]), status: 'APPROVED' } })
      const quiz = await db.exam.create({ data: { unitId: unit.id, title: 'QA exempt quiz ' + semester, status: 'READY', passScore: 60,
        questions: { create: { order: 1, type: 'MCQ', text: 'ما مبدأ الحوكمة؟', options: '["المساءلة","تجاهل الرقابة"]', correctAnswer: '0', points: 100 } } }, include: { questions: true } })
      const exam = await db.programExam.create({ data: { programId: exemptProgramId, semester, title: 'QA exempt exam ' + semester,
        status: 'READY', totalPoints: 100, passScore: 60, questions: { create: { order: 1, type: 'MCQ', text: 'ما هدف الرقابة؟',
          options: '["تحسين الأداء","إلغاء المساءلة"]', correctAnswer: '0', points: 100, status: 'PUBLISHED' } } }, include: { questions: true } })
      exemptCurriculum.push({ semester, unit, quiz, exam })
    }
    actor = learner
    const exemptForm = new FormData()
    Object.entries({ fullName: learner.name, fullNameEn: 'Test Academic Student', email, phone: '+15550100101',
      country: 'كندا', nationalId: 'QA-123456789', birthDate: '1990-01-01', address: 'Synthetic test address',
      education: 'BACHELOR', program: exemptTitle, programId: exemptProgramId, acknowledged: 'true' }).forEach(([key, value]) => exemptForm.set(key, value))
    for (const type of ['DEGREE', 'ID', 'PHOTO', 'CV']) exemptForm.set('doc_' + type, new File([await documentBytes(type)], 'qa-' + type + '.pdf', { type: 'application/pdf' }))
    const exemptApplied = await check(await admit(new Request('http://127.0.0.1:3000/api/admissions', { method: 'POST', body: exemptForm })), 'same student applies to the exempt program')
    const exemptAdmission = await db.admissionApplication.findUniqueOrThrow({ where: { reference: exemptApplied.reference } })
    expect(exemptAdmission.userId).toBe(learner.id)
    const exemptAdmissionId = exemptAdmission.id
    await pay(await db.payment.findFirstOrThrow({ where: { admissionId: exemptAdmissionId, purpose: 'APPLICATION_FEE' } }))
    actor = admin
    await check(await admitDecision(request({ id: exemptAdmissionId, supervisorId: supervisor.id })), 'assign second enrollment supervisor')
    await check(await admitDecision(request({ id: exemptAdmissionId, status: 'AWAITING_TUITION' })), 'approve exempt program admission')
    await pay(await db.payment.findFirstOrThrow({ where: { admissionId: exemptAdmissionId, purpose: 'TUITION' } }))
    const exemptEnrollment = await db.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId: learner.id, programId: exemptProgramId } } })
    const exemptEnrollmentId = exemptEnrollment.id
    const exemptScope = { enrollmentId: exemptEnrollmentId, admissionId: exemptAdmissionId, userId: learner.id, programId: exemptProgramId }
    expect(exemptEnrollment.status).toBe('ACTIVE')
    const exemptSnapshot = await db.enrollmentRulesSnapshot.findUniqueOrThrow({ where: { enrollmentId: exemptEnrollmentId } })
    expect(JSON.parse(exemptSnapshot.requirementsJson).requiredComponents).toEqual(['semester1_exam', 'semester2_exam'])
    const progressView = (programId: string) => route('GET', '/api/progress')(new Request('http://127.0.0.1:3000/api/progress?programId=' + programId))
    expect((await check(await progressView(exemptProgramId), 'exempt progress')).researchRequired).toBe(false)
    expect((await check(await progressView(id), 'research progress')).researchRequired).toBe(true)
    await check(await studentThesis(new Request('http://127.0.0.1:3000/api/thesis?admissionId=' + exemptAdmissionId)), 'exempt admission not in research workspace', 404)
    expect((await check(await studentView(), 'research selector excludes exempt program')).admissions.map((item: { id: string }) => item.id)).toEqual([admissionId])
    await check(await proposeTitle(request({ admissionId: exemptAdmissionId, programId: exemptProgramId, proposedTitle: title, rationale })), 'exempt student cannot start title proposal', 403)
    await check(await submitThesis(request({ admissionId: exemptAdmissionId, title, abstract, stage: 'PLAN', planVersion: 0 })), 'exempt student cannot start plan', 403)
    actor = supervisor
    await check(await titleAction(request({ action: 'SUGGEST', admissionId: exemptAdmissionId, title, rationale })), 'staff cannot invite exempt student to research', 409)
    actor = admin
    await check(await titleAction(request({ action: 'SUGGEST', admissionId: exemptAdmissionId, title, rationale })), 'admin cannot invite exempt student to research', 409)
    actor = learner
    await learnerPage.goto('/?view=dashboard')
    const exemptButton = learnerPage.getByRole('button', { name: exemptTitle, exact: true })
    await exemptButton.click()
    await expect(exemptButton).toHaveAttribute('aria-pressed', 'true')
    await expect(learnerPage.getByRole('button', { name: 'بحث التخرج والمناقشة', exact: true })).toHaveCount(0)
    await learnerPage.getByRole('button', { name: program.titleAr, exact: true }).click()
    await expect(learnerPage.getByRole('button', { name: 'بحث التخرج والمناقشة', exact: true })).toBeVisible()
    console.log('BROWSER_NO_RESEARCH 1/3: real second enrollment, isolated rules, UI and forbidden research entry')
    // Use the same authenticated browser and actual exams; no direct result writes.
    for (const { semester, unit, quiz, exam } of exemptCurriculum) {
      actor = learner
      await check(await progress(request({ programId: exemptProgramId, unitId: unit.id })), 'complete exempt study unit')
      await check(await startUnitExam(request({ examId: quiz.id })), 'start exempt quiz')
      const quizResult = await check(await route('POST', '/api/exam/submit')(request({ examId: quiz.id, answers: [{ questionId: quiz.questions[0].id, selectedOption: 0 }] })), 'submit exempt quiz')
      expect(quizResult.passed).toBe(true)
      await approve(quizResult.attemptId, 'UNIT_EXAM')
      await check(await progress(request({ programId: exemptProgramId, semester, action: 'READY_FOR_EXAM' })), 'mark exempt semester ready')
      await check(await startProgramExam(request({ examId: exam.id })), 'start exempt semester exam')
      const examResult = await check(await route('POST', '/api/program-exam/submit')(request({ examId: exam.id, answers: [{ questionId: exam.questions[0].id, selectedOption: 0 }] })), 'submit exempt semester exam')
      expect(examResult.passed).toBe(true)
      await approve(examResult.attemptId, 'PROGRAM_EXAM')
      await check(await progress(request({ programId: exemptProgramId, semester, action: 'SEMESTER_DECISION', intent: 'EARLY_FINISH', consentToZeros: true })), 'raise exempt semester')
      actor = admin
      await check(await approveSemester(request({ enrollmentId: exemptEnrollmentId, semester, note: 'اعتماد نتيجة اختبار البرنامج دون بحث' })), 'approve exempt semester')
      expect((await db.enrollmentSemesterState.findUniqueOrThrow({ where: { enrollmentId_semester: { enrollmentId: exemptEnrollmentId, semester } } })).status).toBe('CLOSED')
    }
    actor = learner
    await check(await cron('thesis-eligibility'), 'scheduler must not invite exempt registration')
    await check(await cron('thesis-eligibility'), 'repeat scheduler without research notices')
    const exemptResearchEvents = () => db.notificationOutbox.count({ where: { OR: [
      { idempotencyKey: { startsWith: 'thesis-eligible:' + exemptEnrollmentId + ':' } },
      { recipientUserId: learner.id, kind: { in: ['THESIS', 'THESIS_ELIGIBLE', 'DEFENSE'] }, body: { contains: exemptTitle } },
    ] } })
    expect(await exemptResearchEvents()).toBe(0)
    expect(await db.thesisSubmission.count({ where: { admissionId: exemptAdmissionId } })).toBe(0)
    expect(await db.thesisTopicRequest.count({ where: { admissionId: exemptAdmissionId } })).toBe(0)
    expect(await db.thesisTitleSuggestion.count({ where: { admissionId: exemptAdmissionId } })).toBe(0)
    const exemptGraduation = await db.graduationRequest.findUniqueOrThrow({ where: { enrollmentId: exemptEnrollmentId } })
    expect(exemptGraduation).toMatchObject({ ready: true, status: 'PENDING' })
    expect(exemptGraduation.score).toBeGreaterThan(50)
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).status).toBe('ACTIVE')
    expect(await db.certificate.count({ where: { enrollmentId } })).toBe(0)
    console.log('BROWSER_NO_RESEARCH 2/3: actual approved coursework, no research records or notices, independent graduation')
    actor = admin
    await check(await graduate(request({ action: 'APPROVE', requestId: exemptGraduation.id, note: 'اعتماد التخرج دون بحث وفق لقطة القواعد' })), 'approve exempt graduation')
    const exemptIssued = await check(await route('POST', '/api/admin/certificates')(request(exemptScope)), 'issue exempt certificate')
    expect(exemptIssued.certificate).toMatchObject({ userId: learner.id, admissionId: exemptAdmissionId, enrollmentId: exemptEnrollmentId })
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: exemptEnrollmentId } })).status).toBe('COMPLETED')
    expect(await exemptResearchEvents()).toBe(0)
    expect(await db.certificate.count({ where: { enrollmentId } })).toBe(0)
    const exemptVerification = await check(await route('GET', '/api/certificates/verify')(new Request('http://127.0.0.1:3000/api/certificates/verify?token=' + encodeURIComponent(exemptIssued.certificate.qrToken))), 'verify exempt certificate')
    expect(exemptVerification.valid).toBe(true)
    actor = learner
    await learnerPage.goto('/?view=verify&token=' + encodeURIComponent(exemptIssued.certificate.qrToken))
    await expect(learnerPage.getByText('الشهادة صحيحة وموثقة', { exact: true })).toBeVisible()
    expect(await db.notificationOutbox.count({ where: { idempotencyKey: { startsWith: 'thesis-eligible:' + enrollmentId + ':' } } })).toBe(3)
    console.log('BROWSER_NO_RESEARCH 3/3: certificate verified without research, other program remains active')
    // Regression coverage from the independent responsive audit. These probes
    // check actionability without clicking logout, changing payment mode or saving settings.
    const accountSizes = reportSizesPlus(1100, 1200, 1536, 1920)
    for (const [who, target] of [[learner, '/dashboard/program/' + encodeURIComponent(program.id)], [supervisor, '/supervisor'], [admin, '/?view=admin']] as const) {
      const page = await actorPage(who)
      const viewport = page.viewportSize()
      await page.goto(target)
      for (const { width, height } of accountSizes) {
        await page.setViewportSize({ width, height })
        const header = page.locator('header').first()
        if (width < 1536) {
          const menu = header.getByRole('button', { name: 'القائمة', exact: true })
          await fitWidth(menu, who.role + ' compact menu at ' + width)
          if ((await menu.getAttribute('aria-expanded')) !== 'true') await menu.click()
          const notifications = header.getByRole('button', { name: /^الإشعارات/ })
          const logout = header.getByRole('button', { name: 'تسجيل الخروج', exact: true })
          const emailSettings = header.getByRole('button', { name: 'إعدادات البريد الإلكتروني', exact: true })
          for (const control of [notifications, emailSettings, logout]) {
            await fitWidth(control, who.role + ' compact account control at ' + width)
            await control.click({ trial: true })
          }
          await menu.click()
        } else {
          for (const control of [
            header.getByRole('button', { name: 'الإشعارات', exact: true }),
            header.getByRole('button', { name: 'فتح الملف الشخصي المختصر', exact: true }),
            header.getByRole('button', { name: 'خروج', exact: true }),
          ]) {
            await fitWidth(control, who.role + ' desktop account control at ' + width)
            await control.click({ trial: true })
          }
        }
      }
      if (viewport) await page.setViewportSize(viewport)
    }
    // Check server-rendered content without hydration or a stored browser session.
    // Direct links must not include the welcome hero before the intended route loads.
    const coldContext = await browser.newContext({ baseURL: process.env.E2E_BASE_URL, ignoreHTTPSErrors: true, javaScriptEnabled: false })
    try {
      const coldPage = await coldContext.newPage()
      for (const target of ['/login', '/register', '/admin?tab=students', '/dashboard', '/supervisor', '/?view=admin&tab=certs', '/?view=auth']) {
        const response = await coldPage.goto(target, { waitUntil: 'domcontentloaded' })
        expect(response?.status(), 'server route ' + target).toBe(200)
        await expect(coldPage.locator('main').getByRole('heading', { name: /أهلاً بكم في/ })).toHaveCount(0)
        await expect(coldPage.locator('main').getByText('LOADING MODULE', { exact: true })).toBeVisible()
      }
      await coldPage.goto('/')
      await expect(coldPage.locator('main').getByRole('heading', { name: /أهلاً بكم في/ })).toHaveCount(1)
      await coldPage.goto('/verify/certificates')
      await expect(coldPage.locator('main').getByRole('heading', { name: /أهلاً بكم في/ })).toHaveCount(1)
    } finally {
      await coldContext.close()
    }
    const settingsAuditPage = await actorPage(admin)
    const settingsViewport = settingsAuditPage.viewportSize()
    // Exercise the actual administration component on the two widths reported
    // by the independent audit, including history, reload and legacy links.
    for (const width of [390, 1366]) {
      await settingsAuditPage.setViewportSize({ width, height: 844 })
      await settingsAuditPage.goto('/admin?tab=students')
      const studentsTab = settingsAuditPage.getByRole('tab', { name: /^الطلاب \(/ })
      const certificatesTab = settingsAuditPage.getByRole('tab', { name: 'الشهادات', exact: true })
      await expect(studentsTab).toHaveAttribute('aria-selected', 'true', { timeout: 30000 })
      await certificatesTab.click()
      await expect(settingsAuditPage).toHaveURL(/\/admin\?tab=certs$/)
      await expect(certificatesTab).toHaveAttribute('aria-selected', 'true')
      await settingsAuditPage.reload()
      await expect(certificatesTab).toHaveAttribute('aria-selected', 'true', { timeout: 30000 })
      await settingsAuditPage.goBack()
      await expect(studentsTab).toHaveAttribute('aria-selected', 'true')
      await settingsAuditPage.goForward()
      await expect(certificatesTab).toHaveAttribute('aria-selected', 'true')
      await settingsAuditPage.goto('/?view=admin&tab=students')
      await expect(studentsTab).toHaveAttribute('aria-selected', 'true', { timeout: 30000 })
      await certificatesTab.click()
      await expect(settingsAuditPage).toHaveURL(/\?view=admin&tab=certs$/)
      await settingsAuditPage.reload()
      await expect(certificatesTab).toHaveAttribute('aria-selected', 'true', { timeout: 30000 })
      await settingsAuditPage.goto('/admin?tab=unknown')
      await expect(settingsAuditPage.getByRole('tab', { name: /^الالتحاق الدراسي/ })).toHaveAttribute('aria-selected', 'true', { timeout: 30000 })
      await settingsAuditPage.evaluate(() => window.dispatchEvent(new CustomEvent('aact-admin-tab', { detail: { tab: 'students' } })))
      await expect(studentsTab).toHaveAttribute('aria-selected', 'true')
      await expect(settingsAuditPage).toHaveURL(/\/admin\?tab=students$/)
    }
    if (settingsViewport) await settingsAuditPage.setViewportSize(settingsViewport)
    console.log('BROWSER_AUDIT_UI_ROUTE_STATE: server HTML for direct and legacy routes; admin tab selection, reload, history and notification navigation at 390 and 1366')
    await settingsAuditPage.goto('/?view=admin')
    await settingsAuditPage.getByRole('tab', { name: 'البريد والدفع والفيديو', exact: true }).click({ timeout: 60_000 })
    await settingsAuditPage.getByRole('tab', { name: 'بوابات الدفع', exact: true }).click()
    for (const { width, height } of reportSizesPlus(320)) {
      await settingsAuditPage.setViewportSize({ width, height })
      const modeGroup = settingsAuditPage.getByRole('group', { name: 'وضع الدفع العام' })
      for (const name of ['LIVE', 'SANDBOX']) {
        const control = modeGroup.getByRole('button', { name, exact: true })
        await fitWidth(control, 'payment mode ' + name + ' at ' + width)
        await control.click({ trial: true })
      }
    }
    await settingsAuditPage.getByRole('tab', { name: 'TURN للفيديو', exact: true }).click()
    for (const { width, height } of reportSizesPlus(320)) {
      await settingsAuditPage.setViewportSize({ width, height })
      const saveTurn = settingsAuditPage.getByRole('button', { name: 'حفظ إعدادات TURN', exact: true })
      await fitWidth(saveTurn, 'TURN save at ' + width)
      await saveTurn.click({ trial: true })
    }
    await settingsAuditPage.bringToFront()
    await settingsAuditPage.setViewportSize({ width: 1366, height: 900 })
    await settingsAuditPage.getByRole('tab', { name: /^الالتحاق الدراسي/ }).click()
    const admissionRow = settingsAuditPage.locator('tr[id="admission-' + admissionId + '"]')
    await admissionRow.getByRole('button', { name: learner.name, exact: true }).click({ timeout: 60_000 })
    const supervisorControl = settingsAuditPage.getByRole('combobox', { name: 'المشرف الأكاديمي', exact: true })
    await expect(supervisorControl).toContainText(supervisor.name)
    for (const size of supervisorAuditSizes) {
      await verifySupervisorDropdown(settingsAuditPage, supervisor.name, size)
    }
    expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })).supervisorId).toBe(supervisor.id)
    if (settingsViewport) await settingsAuditPage.setViewportSize(settingsViewport)
    console.log('BROWSER_AUDIT_UI_ACCOUNT_SETTINGS: all roles account navigation; payment, TURN and admission supervisor actionability without writes')
    // Exercise the actual reset endpoint, not WebKit's intercepted PATCH transport.
    // These two extra accounts exist only in the disposable local browser DB.
    const passwordAuditFirst = { id: prefix + '-password-first', name: 'Password audit first' }
    const passwordAuditSecond = { id: prefix + '-password-second', name: 'Password audit second' }
    const { verifyPassword } = await import('../../src/lib/password')
    const firstHash = hashPassword(password)
    const secondHash = hashPassword(password)
    await db.user.createMany({ data: [
      { ...passwordAuditFirst, email: passwordAuditFirst.id + '@example.test', password: firstHash, role: 'SUPERVISOR', status: 'ACTIVE' },
      { ...passwordAuditSecond, email: passwordAuditSecond.id + '@example.test', password: secondHash, role: 'SUPERVISOR', status: 'ACTIVE' },
    ] })
    const passwordRequests: Array<{ id?: string; password?: string; action?: string }> = []
    const collectPasswordRequest = (req: import('@playwright/test').Request) => {
      if (new URL(req.url()).pathname === '/api/admin/supervisors' && req.method() === 'PATCH') passwordRequests.push(req.postDataJSON())
    }
    settingsAuditPage.on('request', collectPasswordRequest)
    try {
      await settingsAuditPage.goto('/?view=admin')
      await settingsAuditPage.getByRole('tab', { name: /إدارة المشرفين/ }).click({ timeout: 60_000 })
      const resetFor = (name: string) => settingsAuditPage.locator('div.rounded-2xl').filter({ has: settingsAuditPage.getByRole('heading', { name, exact: true }) }).filter({ has: settingsAuditPage.getByRole('button', { name: 'إعادة كلمة المرور', exact: true }) }).getByRole('button', { name: 'إعادة كلمة المرور', exact: true })
      const firstReset = resetFor(passwordAuditFirst.name)
      const secondReset = resetFor(passwordAuditSecond.name)
      await expect(firstReset).toHaveCount(1)
      await expect(secondReset).toHaveCount(1)
      await firstReset.click()
      const resetInput = settingsAuditPage.getByLabel('كلمة مرور جديدة', { exact: true })
      await resetInput.fill('Synthetic-first-only-42!')
      await secondReset.click()
      await expect(resetInput).toHaveValue('')
      await expect(settingsAuditPage.getByRole('button', { name: 'حفظ', exact: true })).toBeDisabled()
      expect(passwordRequests).toHaveLength(0)
      await resetInput.fill('Synthetic-second-only-42!')
      await settingsAuditPage.getByRole('button', { name: 'إلغاء', exact: true }).click()
      await secondReset.click()
      await expect(resetInput).toHaveValue('')
      const newPassword = 'Synthetic-second-confirmed-42!'
      await resetInput.fill(newPassword)
      await expect(resetInput).toHaveValue(newPassword)
      const resetSave = settingsAuditPage.getByRole('button', { name: 'حفظ', exact: true })
      await expect(resetSave).toHaveCount(1)
      await expect(resetSave).toBeEnabled()
      // Real click, real server result, exact selected-account payload and DB effect.
      const saved = waitForApi(settingsAuditPage, '/api/admin/supervisors', 'PATCH')
      await resetSave.click()
      expect((await check(await saved, 'actual synthetic supervisor password reset')).ok).toBe(true)
      expect(passwordRequests).toHaveLength(1)
      expect(passwordRequests[0]).toMatchObject({ action: 'reset-supervisor-password', id: passwordAuditSecond.id, password: newPassword })
      const [firstAccount, secondAccount] = await Promise.all([
        db.user.findUniqueOrThrow({ where: { id: passwordAuditFirst.id }, select: { password: true } }),
        db.user.findUniqueOrThrow({ where: { id: passwordAuditSecond.id }, select: { password: true } }),
      ])
      expect(firstAccount.password).toBe(firstHash)
      expect(secondAccount.password).not.toBe(secondHash)
      expect(verifyPassword(newPassword, secondAccount.password)).toBe(true)
      expect(verifyPassword(password, secondAccount.password)).toBe(false)
      await expect(resetInput).toHaveCount(0)
    } finally {
      settingsAuditPage.off('request', collectPasswordRequest)
      await db.user.deleteMany({ where: { id: { in: [passwordAuditFirst.id, passwordAuditSecond.id] } } })
    }
    console.log('BROWSER_AUDIT_UI_PASSWORD_RESET: account switch and cancellation discard draft; real selected synthetic account reset only')
    // Verify the assigned supervisor against the actual eligible registration.
    const supervisorPage = await actorPage(supervisor)
    const supervisorViewport = supervisorPage.viewportSize()
    await supervisorPage.setViewportSize({ width: 1366, height: 900 })
    await supervisorPage.goto('/supervisor')
    const studentSelection = supervisorPage.locator('aside button').filter({ hasText: learner.name }).filter({ hasText: program.titleAr })
    await expect(studentSelection).toHaveCount(1, { timeout: 60_000 })
    await studentSelection.click()
    await supervisorPage.getByRole('tab', { name: 'بحث ومناقشة', exact: true }).click()
    await expect(supervisorPage.getByRole('button', { name: 'إرسال المقترح الاختياري', exact: true })).toBeVisible()
    await supervisorPage.getByRole('tab', { name: 'اختبار خاص', exact: true }).click()
    for (const { width, height } of auditViewports) {
      await supervisorPage.setViewportSize({ width, height })
      for (const field of ['الفصل الدراسي', 'عدد الأسئلة', 'مدة الاختبار بالدقائق', 'درجة النجاح (%)']) {
        await fitWidth(supervisorPage.getByRole('spinbutton', { name: field, exact: true }), 'supervisor assessment ' + field + ' at ' + width)
      }
    }
    await supervisorPage.setViewportSize({ width: 390, height: 844 })
    const mobileMenu = supervisorPage.getByRole('button', { name: 'القائمة', exact: true })
    await mobileMenu.click()
    const bell = supervisorPage.getByRole('button', { name: 'الإشعارات', exact: true })
    const closeBell = supervisorPage.getByRole('button', { name: 'إغلاق الإشعارات', exact: true })
    await bell.click()
    await expect(closeBell).toBeVisible()
    await supervisorPage.keyboard.press('Escape')
    await expect(bell).toHaveAttribute('aria-expanded', 'false')
    await bell.click()
    await closeBell.click()
    await expect(bell).toHaveAttribute('aria-expanded', 'false')
    await bell.click()
    await supervisorPage.getByText('القائمة الرئيسية', { exact: true }).click()
    await expect(bell).toHaveAttribute('aria-expanded', 'false')
    await supervisorPage.getByRole('button', { name: 'إعدادات البريد الإلكتروني', exact: true }).click()
    const emailDialog = supervisorPage.getByRole('dialog', { name: 'إعدادات البريد الإلكتروني', exact: true })
    const closeEmail = emailDialog.getByRole('button', { name: 'إغلاق', exact: true })
    for (const { width, height } of auditViewports) {
      await supervisorPage.setViewportSize({ width, height })
      await fitWidth(emailDialog, 'supervisor email dialog at ' + width)
      await expect.poll(async () => {
        const box = await closeEmail.boundingBox()
        return Boolean(box && box.x >= -2 && box.x + box.width <= width + 2 && box.y >= -2 && box.y + box.height <= height + 2)
      }).toBe(true)
    }
    await supervisorPage.keyboard.press('Escape')
    await expect(emailDialog).toHaveCount(0)
    if (supervisorViewport) await supervisorPage.setViewportSize(supervisorViewport)
    console.log('BROWSER_AUDIT_UI_SUPERVISOR: eligible title, numeric labels, mobile bell dismissal and email dialog at all seven report sizes plus extreme widths')
    // Title choice and approval are real student/staff endpoint calls.
    const proposed = (await check(await proposal(), 'student title')).request
    actor = outsider
    await check(await titleAction(request({ action: 'REVIEW', requestId: proposed.id, status: 'APPROVED' })), 'foreign supervisor cannot approve', 403)
    actor = admin
    await check(await titleAction(request({ action: 'REVIEW', requestId: proposed.id, status: 'APPROVED' })), 'approve title')
    expect((await db.thesisTopicRequest.findUniqueOrThrow({ where: { id: proposed.id } })).status).toBe('APPROVED')
    actor = learner
    const plan = (planVersion: number, text: string) => submitThesis(request({ admissionId, title, abstract: text,
      stage: 'PLAN', topicRequestId: proposed.id, planVersion }))
    thesisId = (await check(await plan(0, abstract), 'submit plan')).thesis.id
    actor = admin
    await check(await decide(request({ id: thesisId, action: 'REQUEST_PLAN_REVISION', planVersion: 1, reviewNote: 'حدد معايير العينة والتحليل.' })), 'request plan revision')
    actor = learner
    await check(await plan(0, abstract), 'reject stale plan', 409)
    const revised = (await check(await plan(1, abstract + ' تشمل العينة ثلاثين مؤسسة.'), 'resubmit plan')).thesis
    actor = admin
    await check(await decide(request({ id: thesisId, action: 'APPROVE_PLAN', planVersion: revised.planVersion, reviewNote: 'اعتماد الخطة المعدلة.' })), 'approve revised plan')
    expect(await db.thesisPlanRevision.count({ where: { thesisId } })).toBe(2)
    console.log('BROWSER_RESEARCH 2/8: title and versioned plan approval')
    // A real two-page PDF is uploaded through the chunk routes; only the
    // external storage adapter and AI model responses are test doubles.
    const pdf = await PDFDocument.create()
    for (let page = 1; page <= 2; page++) {
      const p = pdf.addPage()
      for (let line = 0; line < 10; line++) {
        p.drawText('Research evidence page ' + page + ' line ' + line + ': governance, methodology and results.', { x: 40, y: 750 - line * 24, size: 10 })
      }
    }
    const bytes = await pdf.save()
    function draftUpload(complete = false) {
      const data = new FormData()
      Object.entries({ thesisId, uploadId: id + '-draft', total: '1', index: '0', planVersion: String(revised.planVersion),
        titleRevision: '0', fileName: 'draft-' + 'longfilename'.repeat(9) + '.pdf', studentNote: 'مسودة بحث أولى' }).forEach(([key, value]) => data.set(key, value))
      if (complete) data.set('complete', '1')
      else data.set('chunk', new File([new Uint8Array(bytes)], 'draft.pdf', { type: 'application/pdf' }))
      return uploadDraftChunk(new Request('http://127.0.0.1:3000/api/thesis/drafts/upload-chunk', { method: 'POST', body: data }))
    }
    actor = learner
    await check(await draftUpload(), 'upload draft chunk')
    const draft = (await check(await draftUpload(true), 'finish draft')).draft
    actor = supervisor
    await check(await reviewDraft(request({ thesisId, draftId: draft.id, version: draft.version, status: 'NEEDS_REVISION',
      note: 'يرجى توضيح تحليل النتائج قبل النسخة النهائية.' })), 'supervisor reviews draft')
    expect((await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })).fileVersion).toBe(0)
    console.log('BROWSER_RESEARCH 3/8: draft upload and supervisor feedback')
    function finalUpload(version: number, complete = false) {
      const data = new FormData()
      Object.entries({ thesisId, uploadId: id + '-file-' + version, total: '1', index: '0', fileVersion: String(version),
        fileName: 'research-' + 'longfilename'.repeat(9) + '-' + version + '.pdf', mimeType: 'application/pdf' }).forEach(([key, value]) => data.set(key, value))
      if (complete) data.set('complete', '1')
      else data.set('chunk', new File([new Uint8Array(bytes)], 'research.pdf', { type: 'application/pdf' }))
      return upload(new Request('http://127.0.0.1:3000/api/thesis/upload-chunk', { method: 'POST', body: data }))
    }
    const final = (fileVersion: number, suppliedTitle = title) => submitThesis(request({ admissionId, thesisId, title: suppliedTitle,
      abstract: revised.abstract, stage: 'FINAL', fileVersion }))
    const uploadAndProcess = async (previous: number) => {
      actor = learner
      await check(await finalUpload(previous), 'upload official chunk')
      const uploaded = (await check(await finalUpload(previous, true), 'finish official upload')).thesis
      expect(uploaded.fileVersion).toBe(previous + 1)
      await check(await final(uploaded.fileVersion, title + ' تغيير غير معتمد'), 'reject unauthorized title change', 409)
      await check(await final(uploaded.fileVersion), 'submit official file')
      let processed = await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })
      const providerWaitDeadline = Date.now() + 120_000
      for (let step = 0; step < 24 && processed.extractionStatus !== 'READY'; step++) {
        const modelCallsBefore = modelResponses.length
        let processorHttpStatus: number | undefined
        try {
          const response = await cron('thesis-processing')
          processorHttpStatus = response.status()
          await check(response, 'resume uploaded thesis using the real scheduled processor')
          processed = await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })
          if (processed.extractionStatus === 'FAILED') throw Error('Research processor reported incomplete/failed coverage')
          if (!processed.extractionLockToken && processed.extractionLockedUntil &&
              processed.extractionLockedUntil.getTime() > Date.now()) {
            const until = processed.extractionLockedUntil.getTime()
            if (until > providerWaitDeadline) throw Error('Synthetic research provider did not recover within the CI wait budget')
            await expect.poll(() => Date.now(), {
              timeout: Math.max(1, providerWaitDeadline - Date.now()),
              message: 'Wait for the real stored research retry time',
            }).toBeGreaterThanOrEqual(until)
          }
        } catch (error) {
          // Disposable fixture only. Emit checkpoint metadata, never provider payloads,
          // thesis text, identifiers, URLs, environment variables or raw server logs.
          try {
            const [checkpoint, attempts, chunks] = await Promise.all([
              db.thesisSubmission.findUnique({
                where: { id: thesisId },
                select: { extractionStatus: true, extractionPagesDone: true, extractionTotalPages: true, fileVersion: true },
              }),
              db.thesisAnalysisAttempt.findMany({
                where: { thesisId, fileVersion: uploaded.fileVersion },
                orderBy: { startedAt: 'desc' }, take: 4,
                select: { beforePhase: true, afterPhase: true, state: true, failureCode: true },
              }),
              db.thesisChunk.groupBy({
                by: ['status', 'attempts'], where: { thesisId },
                _count: { _all: true },
              }),
            ])
            // Compare finite, sanitized cooldown timings with the overall test budget.
            // This only runs behind the isolated database and loopback test checks above.
            const now = Date.now()
            const fixtureCooldowns = await db.setting.findMany({
              where: { key: { in: ['AI_COOLDOWN:OPENAI:1', 'AI_COOLDOWN:OPENAI:1:gpt-5-mini'] } },
              select: { value: true },
            }).then(rows => rows.flatMap(({ value }) => {
              try {
                const { until, status } = JSON.parse(value)
                const remainingSeconds = Math.ceil((Date.parse(until) - now) / 1000)
                return Number.isFinite(remainingSeconds) && remainingSeconds > 0
                  ? [{ remainingSeconds, status: [400, 401, 402, 403, 429, 500, 502, 503, 504].includes(status) ? status : null }]
                  : []
              } catch { return [] }
            })).catch(() => [])
            console.error('BROWSER_RESEARCH_PROCESSOR_FAILURE: ' + JSON.stringify({
              step: step + 1, processorHttpStatus, phaseBeforeCall: processed.extractionStatus,
              checkpoint, attempts, chunks, modelResponseCount: modelResponses.length - modelCallsBefore,
              modelResponses: modelResponses.slice(modelCallsBefore, modelCallsBefore + 8),
              storedRetrySeconds: processed.extractionLockedUntil ? Math.ceil((processed.extractionLockedUntil.getTime() - now) / 1000) : null,
              fixtureCooldowns,
              priorFixtureResponseFailures: modelResponses.slice(0, modelCallsBefore).filter(({ status }) => status >= 400).slice(-8),
            }))
          } catch {
            console.error('BROWSER_RESEARCH_PROCESSOR_FAILURE: checkpoint unavailable')
          }
          throw error
        }
      }
      expect(processed.extractionStatus).toBe('READY')
      expect(processed.extractionPagesDone).toBe(2)
      expect(processed.extractionTotalPages).toBe(2)
      expect(processed.digest).toMatchObject({ scientificReport: { fileVersion: previous + 1, sourceCoverage: { complete: true, total: 2, read: 2 } } })
      return processed
    }
    actor = learner
    await check(await final(0), 'final submission without file is blocked', 409)
    await uploadAndProcess(0)
    actor = supervisor
    await check(await review(request({ id: thesisId, fileVersion: 1, action: 'REQUEST_FINAL_REVISION', note: 'وسع تفسير النتائج وأعد رفع النسخة.' })), 'request final revision')
    actor = learner
    await check(await final(1), 'cannot resubmit unchanged file', 409)
    const processed = await uploadAndProcess(1)
    expect(processed.fileVersion).toBe(2)
    expect(await db.thesisFileVersion.count({ where: { thesisId, version: 1 } })).toBe(1)
    expect(processed.supervisorReadyVersion).toBeNull()
    await learnerPage.bringToFront()
    await learnerPage.setViewportSize({ width: 1366, height: 900 })
    await learnerPage.goto('/dashboard/program/' + encodeURIComponent(program.id))
    await learnerPage.getByRole('button', { name: 'بحث التخرج والمناقشة', exact: true }).click()
    const researchFilename = 'research-' + 'longfilename'.repeat(9) + '-1.pdf'
    for (const size of filenameAuditSizes) {
      await captureResearchFilename(learnerPage, researchFilename, size, testInfo, 'audit-research-filename-' + size.width + '.png')
    }
    if (originalViewport) await learnerPage.setViewportSize(originalViewport)
    console.log('BROWSER_AUDIT_UI_FILENAME: uploaded long research filename fits at all seven report sizes plus extreme widths')

    const researchAuditAdmin = await actorPage(admin)
    await researchAuditAdmin.setViewportSize({ width: 1366, height: 768 })
    await researchAuditAdmin.goto('/?view=admin')
    await researchAuditAdmin.getByRole('tab', { name: 'أبحاث التخرج والمناقشات', exact: true }).click()
    await researchAuditAdmin.getByPlaceholder('ابحث باسم الباحث أو عنوان البحث أو البرنامج أو كود الطلب...').fill(title)
    const detailToggle = researchAuditAdmin.locator('button[aria-controls="thesis-details-' + thesisId + '"]')
    await detailToggle.click({ timeout: 60000 })
    await supervisorPage.setViewportSize({ width: 1366, height: 768 })
    await supervisorPage.goto('/supervisor')
    await studentSelection.click({ timeout: 60000 })
    await supervisorPage.getByRole('tab', { name: 'بحث ومناقشة', exact: true }).click()
    // The same synthetic draft and archived version must remain readable on
    // all three actual role surfaces, not just the current student upload.
    for (const [surface, page] of [['student', learnerPage], ['supervisor', supervisorPage], ['admin', researchAuditAdmin]] as const) {
      const previousViewport = page.viewportSize()
      await page.getByRole('button', { name: 'المسودات البحثية ومراجعاتها', exact: true }).click()
      const draftLink = page.getByRole('link', { name: 'draft-' + 'longfilename'.repeat(9) + '.pdf', exact: true })
      const archiveToggle = page.locator('summary').filter({ hasText: /^النسخ السابقة/ })
      await archiveToggle.click()
      const archiveLink = page.getByRole('link').filter({ hasText: 'research-' + 'longfilename'.repeat(9) + '-0.pdf' })
      for (const size of responsiveAuditSizes) {
        await page.setViewportSize(size)
        for (const [kind, link] of [['draft', draftLink], ['archive', archiveLink]] as const) {
          await expect(link).toHaveCount(1)
          await expect(link).toHaveCSS('overflow-wrap', 'anywhere')
          await fitWidth(link, surface + ' ' + kind + ' at ' + size.width)
          if (size.width === 360) await captureAudit(link, surface + ' ' + kind, 'audit-' + surface + '-' + kind + '-360.png')
        }
      }
      if (previousViewport) await page.setViewportSize(previousViewport)
    }
    console.log('BROWSER_AUDIT_UI_DRAFT_ARCHIVE: same long draft and archived file fit all three roles at seven original report sizes')
    // The chat clear action is checked without clicking it. The assignment
    // form is inspected without saving or generating any assignment.
    await learnerPage.goto('/chat')
    const clearConversation = learnerPage.getByRole('button', { name: 'مسح المحادثة', exact: true })
    for (const size of responsiveAuditSizes) {
      await learnerPage.setViewportSize(size)
      await fitWidth(clearConversation, 'chat clear at ' + size.width)
      await clearConversation.click({ trial: true })
    }
    await researchAuditAdmin.setViewportSize({ width: 1366, height: 768 })
    await researchAuditAdmin.goto('/?view=admin')
    await researchAuditAdmin.getByRole('tab', { name: 'الكتب والاختبارات', exact: true }).click()
    const degree = researchAuditAdmin.getByRole('combobox', { name: 'نوع البرنامج / الدرجة', exact: true })
    await degree.click()
    await researchAuditAdmin.getByRole('option', { name: 'الماجستير المهني', exact: true }).click()
    await researchAuditAdmin.getByRole('combobox', { name: 'التخصص', exact: true }).click()
    // Specialty is computed by the catalog API; this fixture title has no degree prefix.
    await researchAuditAdmin.getByRole('option', { name: program.titleAr, exact: true }).click()
    await researchAuditAdmin.getByRole('tab', { name: /^الواجبات \(/ }).click()
    const assignmentUnit = researchAuditAdmin.locator('#assignment-reference-unit')
    const assignmentChoice = assignmentUnit.locator('[data-slot="select-value"]')
    await expect(assignmentChoice).toHaveText('غير مربوط بوحدة — تصحيح بشري دون مرجع وحدة')
    for (const size of responsiveAuditSizes) {
      await researchAuditAdmin.setViewportSize(size)
      await fitWidth(assignmentUnit, 'assignment reference choice at ' + size.width)
      await expect(assignmentChoice).toHaveCSS('white-space', 'normal')
      await fitWidth(assignmentChoice, 'assignment reference text at ' + size.width)
      await assignmentUnit.click({ trial: true })
    }
    if (originalViewport) await learnerPage.setViewportSize(originalViewport)
    console.log('BROWSER_AUDIT_UI_CHAT_ASSIGNMENT: chat clear and full no-unit choice fit seven report sizes without destructive actions')
    console.log('BROWSER_RESEARCH 4/8: final PDF, full analysis, revision and version isolation')
    // Private committee preparation and explicit version-bound readiness.
    actor = supervisor
    const question = await check(await questionAction(request({ thesisId, fileVersion: 2, action: 'ADD',
      focus: 'المنهجية', question: 'كيف تبرر اختيار منهج البحث؟', expectedDiscussion: privateMarker })), 'add private question')
    await check(await questionAction(request({ thesisId, fileVersion: 2, action: 'REVIEW', questionId: question.id, status: 'APPROVED' })), 'approve committee question')
    actor = learner
    expect(JSON.stringify(await check(await studentView(), 'student research view'))).not.toContain(privateMarker)
    actor = admin
    const schedule = { id: thesisId, fileVersion: 2, action: 'SCHEDULE', defenseMode: 'ZOOM',
      defenseDate: new Date(Date.now() + 5 * 60000).toISOString(), committee: JSON.stringify([supervisor.name]), defenseMeetingUrl: 'https://zoom.us/j/12345678901' }
    await check(await decide(request(schedule)), 'scheduling before readiness', 409)
    actor = outsider
    await check(await review(request({ id: thesisId, fileVersion: 2, action: 'READY' })), 'foreign readiness refused', 409)
    actor = supervisor
    await check(await review(request({ id: thesisId, fileVersion: 1, action: 'READY' })), 'stale readiness refused', 409)
    await check(await review(request({ id: thesisId, fileVersion: 2, action: 'READY' })), 'approve actual version')
    actor = admin
    // Open and close the actual scheduling form after the required readiness
    // transition. No schedule, notification or Zoom connection is made by this probe.
    await researchAuditAdmin.goto('/?view=admin')
    await researchAuditAdmin.getByRole('tab', { name: 'أبحاث التخرج والمناقشات', exact: true }).click()
    await researchAuditAdmin.getByPlaceholder('ابحث باسم الباحث أو عنوان البحث أو البرنامج أو كود الطلب...').fill(title)
    await detailToggle.click({ timeout: 60000 })
    for (const size of [...responsiveAuditSizes, { width: 844, height: 390 }]) {
      await researchAuditAdmin.setViewportSize(size)
      await researchAuditAdmin.getByRole('button', { name: 'جدولة المناقشة', exact: true }).click()
      const dialog = researchAuditAdmin.getByRole('dialog', { name: 'جدولة مناقشة بحث التخرج', exact: true })
      await dialog.locator('#defense-mode').selectOption('ZOOM')
      const close = dialog.getByRole('button', { name: 'إغلاق نافذة الجدولة', exact: true })
      await close.scrollIntoViewIfNeeded()
      // A trial click waits for a stable, unobstructed target after the dialog entrance animation.
      await close.click({ trial: true })
      await fitWidth(close, 'scheduling close at ' + size.width)
      const closeBox = await close.boundingBox()
      const titleBox = await dialog.getByRole('heading', { name: 'جدولة مناقشة بحث التخرج', exact: true }).boundingBox()
      expect(closeBox).not.toBeNull()
      expect(titleBox).not.toBeNull()
      expect(closeBox!.width).toBeGreaterThanOrEqual(44)
      expect(closeBox!.height).toBeGreaterThanOrEqual(44)
      const overlap = Math.min(closeBox!.x + closeBox!.width, titleBox!.x + titleBox!.width) - Math.max(closeBox!.x, titleBox!.x)
      expect(overlap, 'schedule close and title must not intersect').toBeLessThanOrEqual(1)
      await close.click()
      await expect(dialog).toHaveCount(0)
    }
    expect(await db.defenseSession.count({ where: { thesisId } })).toBe(0)
    console.log('BROWSER_AUDIT_UI_SCHEDULING_CLOSE: accessible non-overlapping close at seven sizes plus landscape; no schedule created')
    await check(await decide(request(schedule)), 'schedule external defense')
    const session = await db.defenseSession.findFirstOrThrow({ where: { thesisId } })
    expect(session).toMatchObject({ state: 'SCHEDULED', mode: 'ZOOM', fileVersion: 2 })
    await check(await configureDefenseCommittee(request({ sessionId: session.id, committeeRevision: 0,
      memberIds: [supervisor.id], chairUserId: supervisor.id, quorum: 1, reason: 'تعيين اللجنة البشرية الفعلية' })), 'configure committee')
    await supervisorPage.setViewportSize({ width: 1366, height: 900 })
    await supervisorPage.goto('/supervisor')
    await expect(studentSelection).toHaveCount(1, { timeout: 60_000 })
    await studentSelection.click()
    await supervisorPage.getByRole('tab', { name: 'بحث ومناقشة', exact: true }).click()
    await expect(supervisorPage.getByText('لا يمكن اقتراح عنوان أو تغييره بعد جدولة المناقشة، حفاظًا على البحث المعتمد.', { exact: true })).toBeVisible()
    await expect(supervisorPage.getByRole('button', { name: 'إرسال المقترح الاختياري', exact: true })).toHaveCount(0)
    if (supervisorViewport) await supervisorPage.setViewportSize(supervisorViewport)
    await captureAudit(supervisorPage.getByText('لا يمكن اقتراح عنوان أو تغييره بعد جدولة المناقشة، حفاظًا على البحث المعتمد.', { exact: true }), 'scheduled title restriction', 'audit-scheduled-title-restriction.png')
    console.log('BROWSER_AUDIT_UI_SCHEDULED: title restriction explained and unavailable action absent after scheduling')
    console.log('BROWSER_RESEARCH 5/8: scoped readiness, private questions and scheduled defense')
    const lifecycle = (action: string, lifecycleRevision: number, studentPresent = true) => defenseLifecycle(request({
      sessionId: session.id, action, committeeRevision: 1, lifecycleRevision, memberIds: [supervisor.id],
      studentPresent, reason: 'توثيق الحضور الفعلي', ...(action === 'END' ? { minutes: 'ناقشت اللجنة البشرية المنهج والنتائج دون مشاركة مناقش آلي.' } : {}),
    }))
    actor = learner
    await check(await lifecycle('START', 0), 'student cannot start committee session', 403)
    actor = supervisor
    await check(await lifecycle('START', 0, false), 'start without student attendance refused', 400)
    await check(await lifecycle('START', 0), 'human committee starts')
    await check(await lifecycle('END', 1), 'human committee completes')
    expect(await db.defenseAttendanceEvent.count({ where: { sessionId: session.id } })).toBe(2)
    // Exercise real HTTP transport and local private storage at the exact
    // advertised boundary; this synthetic WebM-header fixture tests bytes,
    // not video decoding, live cameras or a deployed Vercel/S3 environment.
    const { createHash } = await import('node:crypto')
    const recordingDigest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
    const recordingBytes = Buffer.alloc(20 * 1024 * 1024, 0x35)
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(recordingBytes)
    const recordingPartSize = 2 * 1024 * 1024
    const recordingRequestId = crypto.randomUUID()
    const recordingHash = recordingDigest(recordingBytes)
    const recordingScope = { sessionId: session.id, requestId: recordingRequestId, committeeRevision: '1',
      lifecycleRevision: '2', confirmed: 'true', total: '10', fileSize: String(recordingBytes.length), fileSha256: recordingHash }
    const chairPage = await actorPage(supervisor)
    const uploadRecording = (fields: Record<string, string>, data?: Buffer, page = chairPage) =>
      page.request.put('/api/defense/archive?' + new URLSearchParams({ ...recordingScope, ...fields }), {
        headers: { 'Content-Type': 'video/webm' }, ...(data ? { data } : {}), timeout: 90_000,
      })
    const sendRecordingPart = (index: number, fields: Record<string, string> = {}, page = chairPage) => {
      const data = recordingBytes.subarray(index * recordingPartSize, (index + 1) * recordingPartSize)
      return uploadRecording({ uploadAction: 'chunk', index: String(index), partSha256: recordingDigest(data), ...fields }, data, page)
    }
    await check(await sendRecordingPart(0, {}, learnerPage), 'student cannot attach committee recording', 404)
    await check(await uploadRecording({ uploadAction: 'complete', fileSize: String(recordingBytes.length + 1), total: '11' }), 'reject over-20-MiB manifest', 400)
    await check(await sendRecordingPart(0), 'first recording part')
    await check(await uploadRecording({ uploadAction: 'complete' }), 'incomplete recording is not archived', 409)
    expect((await check(await sendRecordingPart(0), 'resume already verified part')).duplicate).toBe(true)
    for (let index = 1; index < 10; index++) await check(await sendRecordingPart(index), 'recording part ' + (index + 1))
    const archivedRecording = await check(await uploadRecording({ uploadAction: 'complete' }), 'assemble exact 20 MiB recording')
    expect((await check(await uploadRecording({ uploadAction: 'complete' }), 'repeat completion')).entryId).toBe(archivedRecording.entryId)
    const archiveUrl = '/api/defense/archive?' + new URLSearchParams({ sessionId: session.id, entryId: archivedRecording.entryId })
    expect((await learnerPage.request.get(archiveUrl)).status()).toBe(404)
    const recordedDownload = await chairPage.request.get(archiveUrl, { timeout: 90_000 })
    expect(recordedDownload.status()).toBe(200)
    const receivedRecording = await recordedDownload.body()
    expect(receivedRecording.byteLength).toBe(20 * 1024 * 1024)
    expect(recordingDigest(receivedRecording)).toBe(recordingHash)
    expect(await db.defenseSessionArchive.count({ where: { sessionId: session.id, kind: 'RECORDING' } })).toBe(1)
    expect(await db.defenseRecordingUploadChunk.count({ where: { sessionId: session.id } })).toBe(0)
    // No upload retry is necessary to trigger expiration: run the authenticated
    // lifecycle scheduler against old and fresh parts in the disposable DB.
    const abandonedRequest = crypto.randomUUID(), freshRequest = crypto.randomUUID()
    await db.defenseRecordingUploadChunk.createMany({ data: [
      { sessionId: session.id, requestId: abandonedRequest, index: 0, actorId: supervisor.id,
        manifestHash: recordingHash, partSha256: recordingHash, data: Buffer.from([1]), createdAt: new Date(Date.now() - 25 * 60 * 60_000) },
      { sessionId: session.id, requestId: freshRequest, index: 0, actorId: supervisor.id,
        manifestHash: recordingHash, partSha256: recordingHash, data: Buffer.from([2]) },
    ] })
    const cleanupRoute = '/api/cron/academic-lifecycle'
    expect((await chairPage.request.get(cleanupRoute)).status()).toBe(401)
    await check(await chairPage.request.get(cleanupRoute, {
      headers: { authorization: 'Bearer ' + cronSecret }, timeout: 90_000,
    }), 'authenticated lifecycle expiry of abandoned recording chunks')
    expect(await db.defenseRecordingUploadChunk.count({ where: { sessionId: session.id, requestId: abandonedRequest } })).toBe(0)
    expect(await db.defenseRecordingUploadChunk.count({ where: { sessionId: session.id, requestId: freshRequest } })).toBe(1)
    expect(await db.defenseSessionArchive.count({ where: { sessionId: session.id, kind: 'RECORDING' } })).toBe(1)
    const retainedDownload = await chairPage.request.get(archiveUrl, { timeout: 90_000 })
    expect(retainedDownload.status()).toBe(200)
    expect(recordingDigest(await retainedDownload.body())).toBe(recordingHash)
    console.log('BROWSER_RECORDING: exact 20 MiB HTTP upload/download, duplicate suppression and authenticated expiry passed')

    const assessment = { sessionId: session.id, action: 'SUBMIT', requestId: id + '-assessment', committeeRevision: 1,
      lifecycleRevision: 2, confirmed: true, note: 'تقييم بشري مستقل', criteria: { methodology: 9.2, results: 9.2,
        contribution: 9.2, literature: 9.2, presentation: 9.2 } }
    await check(await evaluate(request(assessment)), 'submit human evaluation')
    actor = admin
    await check(await evaluate(request({ ...assessment, action: 'APPROVE', requestId: id + '-approve', expectedScore: 92 })), 'approve committee marks')
    await check(await decide(request({ id: thesisId, action: 'RESULT', fileVersion: 2, sessionId: session.id,
      passed: true, resultScore: 92, writtenScore: 74, reviewNote: 'اعتماد نتيجة اللجنة البشرية.' })), 'approve final result')
    const result = await db.thesisSubmission.findUniqueOrThrow({ where: { id: thesisId } })
    expect(result).toMatchObject({ status: 'RESULT_APPROVED', passed: true, writtenScore: 74, resultScore: 92, aiScore: null })
    expect(result.writtenScore).toBe(74)
    expect(result.resultScore).toBe(92)
    expect((await db.defenseSession.findUniqueOrThrow({ where: { id: session.id } })).state).toBe('COMPLETED')
    console.log('BROWSER_RESEARCH 6/8: human attendance, evaluation and distinct written/defense marks')
    // Real automatic graduation registration, administrative approval and
    // issuance with its independent fresh eligibility check.
    const graduation = await db.graduationRequest.findUniqueOrThrow({ where: { enrollmentId } })
    expect(graduation).toMatchObject({ ready: true, status: 'PENDING' })
    expect(graduation.score).toBeGreaterThan(50)
    expect(await db.certificate.count({ where: { enrollmentId } })).toBe(0)
    expect(graduation.status).toBe('PENDING')
    await check(await graduate(request({ action: 'APPROVE', requestId: graduation.id, note: 'اعتماد معاملة رحلة الاختبار.' })), 'administrative graduation approval')
    console.log('BROWSER_RESEARCH 7/8: actual cumulative grade and graduation approval')
    const issueCertificate = route('POST', '/api/admin/certificates')
    const issued = await check(await issueCertificate(request(scope)), 'issue real certificate through admin API')
    expect(issued.ok).toBe(true)
    expect(issued.certificate).toMatchObject({ userId: learner.id, admissionId, enrollmentId, type: 'PROGRAM_COMPLETION' })
    expect(issued.certificate.qrToken).toBeTruthy()
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).status).toBe('COMPLETED')
    expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })).status).toBe('CERTIFIED')
    expect((await db.graduationRequest.findUniqueOrThrow({ where: { enrollmentId } })).status).toBe('ISSUED')
    const repeated = await check(await issueCertificate(request(scope)), 'repeat certificate request')
    expect(repeated.certificate.id).toBe(issued.certificate.id)
    expect(await db.certificate.count({ where: { enrollmentId } })).toBe(1)
    await check(await decide(request({ id: thesisId, action: 'RESULT', fileVersion: 2, sessionId: session.id,
      passed: false, resultScore: 0, writtenScore: 0 })), 'issued result cannot be rewritten', 409)
    expect(JSON.parse(JSON.stringify(await db.certificate.findUniqueOrThrow({ where: { id: issued.certificate.id } })))).toEqual(issued.certificate)
    const verifyCertificate = route('GET', '/api/certificates/verify')
    const verification = await check(await verifyCertificate(new Request('http://127.0.0.1:3000/api/certificates/verify?token=' + encodeURIComponent(issued.certificate.qrToken))), 'public QR verification')
    expect(verification.valid).toBe(true)
    await learnerPage.goto('/?view=verify&token=' + encodeURIComponent(issued.certificate.qrToken))
    await expect(learnerPage.getByText('الشهادة صحيحة وموثقة', { exact: true })).toBeVisible()
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).certificateNo).toBe(issued.certificate.serial)
    actor = learner
    await check(await progress(request({ programId: id, unitId: curriculum[0].unit.id })), 'graduate cannot edit study progress', 403)
    actor = admin
    // Exercise the administrator's real revoke/restore controls with the
    // certificate issued by the journey above, on the disposable database.
    const certificateAdminPage = await actorPage(admin)
    await certificateAdminPage.goto('/?view=admin')
    await certificateAdminPage.getByRole('tab', { name: 'الشهادات', exact: true }).click({ timeout: 60_000 })
    await certificateAdminPage.getByRole('tab', { name: /مكتمل \/ شهادات صادرة/ }).click()
    const certSearch = certificateAdminPage.getByPlaceholder('ابحث باسم صاحب الشهادة أو البرنامج أو الرقم التسلسلي...')
    await certSearch.fill(issued.certificate.serial)
    const certCard = certificateAdminPage.locator('button[aria-expanded]').filter({ hasText: learner.name }).filter({ hasText: program.titleAr })
    await expect(certCard).toHaveCount(1)
    await certCard.click()
    const revokeButton = certificateAdminPage.getByRole('button', { name: 'إلغاء الشهادة', exact: true })
    await revokeButton.click()
    const revokeDialog = certificateAdminPage.getByRole('dialog')
    await revokeDialog.getByRole('textbox').fill('Synthetic certificate revocation')
    const revokedResponse = waitForApi(certificateAdminPage, '/api/admin/certificates', 'PATCH')
    await revokeDialog.getByRole('button', { name: 'متابعة الإلغاء', exact: true }).click()
    await check(await revokedResponse, 'admin UI revokes the issued certificate')
    const publicVerification = new Request('http://127.0.0.1:3000/api/certificates/verify?token=' + encodeURIComponent(issued.certificate.qrToken))
    expect((await check(await verifyCertificate(publicVerification), 'public verification while revoked')).valid).toBe(false)
    await expect(certCard).toContainText('ملغاة')
    const restoreButton = certificateAdminPage.getByRole('button', { name: 'إلغاء قرار الإلغاء وإعادة اعتماد الشهادة', exact: true })
    await restoreButton.click()
    const restoreDialog = certificateAdminPage.getByRole('dialog')
    await restoreDialog.getByRole('textbox').fill('Synthetic restoration after correction')
    const restoredResponse = waitForApi(certificateAdminPage, '/api/admin/certificates', 'PATCH')
    await restoreDialog.getByRole('button', { name: 'إعادة اعتماد الشهادة', exact: true }).click()
    await check(await restoredResponse, 'admin UI restores original certificate')
    expect((await check(await verifyCertificate(publicVerification), 'public verification after restoration')).valid).toBe(true)
    const restoredCertificate = await db.certificate.findUniqueOrThrow({ where: { id: issued.certificate.id } })
    expect(JSON.parse(JSON.stringify(restoredCertificate))).toEqual(issued.certificate)
    await expect(certCard).toContainText('مكتملة')
    console.log('BROWSER_CERTIFICATE_RESTORE: original program certificate revoked and restored through administration UI and QR verification')

    // Disposable input fixtures only. This step never contacts a message
    // provider; invite transport and reissue are tested with mocks separately.
    const correctionProgram = await db.program.create({ data: {
      slug: prefix + '-correction', titleAr: 'خدمة معادلة اختبارية',
      description: 'Isolated browser fixture', category: 'SERVICE',
    } })
    const correctionExam = await db.comprehensiveExam.create({ data: {
      programId: correctionProgram.id, specializationProgramId: program.id,
      level: 'MASTERS', title: 'امتحان شامل لاختبار تصحيح الموبايل', status: 'READY',
    } })
    const correctionCandidate = await db.comprehensiveExamCandidate.create({ data: {
      examId: correctionExam.id, userId: learner.id, submittedBy: 'ADMIN',
      fullName: 'مرشح اختبار تصحيح الموبايل', nationalId: 'QA123456789',
      email, phone: '+12025550100', status: 'APPROVED',
      externalCertificateFileKey: 'fixture/certificate.pdf', externalCertificateFileName: 'certificate.pdf',
      idDocumentFileKey: 'fixture/id.pdf', idDocumentFileName: 'id.pdf',
    } })
    await certificateAdminPage.getByRole('tab', { name: 'تجهيز امتحان شامل', exact: true }).click()
    const correctionExamButton = certificateAdminPage.getByRole('button', { name: /امتحان شامل لاختبار تصحيح الموبايل/ })
    await correctionExamButton.click()
    const editCandidateButton = certificateAdminPage.getByRole('button', { name: 'تعديل بيانات المرشح', exact: true })
    await editCandidateButton.click()
    const correctionPhone = certificateAdminPage.getByLabel('رقم الموبايل', { exact: true })
    await expect(correctionPhone).toHaveValue('+12025550100')
    await correctionPhone.fill('+12025550101')
    await certificateAdminPage.getByLabel(/سبب التصحيح/).fill('Synthetic contact correction')
    const correctedCandidateResponse = waitForApi(certificateAdminPage,
      '/api/admin/comprehensive-exams/' + correctionExam.id + '/candidates/' + correctionCandidate.id, 'PATCH')
    await certificateAdminPage.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click()
    await check(await correctedCandidateResponse, 'candidate phone corrected through admin UI')
    await expect(certificateAdminPage.getByText('+12025550101', { exact: true })).toBeVisible()
    await certificateAdminPage.reload()
    await certificateAdminPage.getByRole('tab', { name: 'تجهيز امتحان شامل', exact: true }).click()
    await correctionExamButton.click()
    await editCandidateButton.click()
    await expect(correctionPhone).toHaveValue('+12025550101')
    expect(await db.comprehensiveExamCandidate.findUniqueOrThrow({ where: { id: correctionCandidate.id } })).toMatchObject({
      phone: '+12025550101', userId: learner.id, submittedBy: 'ADMIN', status: 'APPROVED',
    })
    expect(await db.comprehensiveExamInvitation.count({ where: { candidateId: correctionCandidate.id } })).toBe(0)
    console.log('BROWSER_CANDIDATE_CORRECTION: corrected phone survives browser reload without automatic invitation')

    console.log('BROWSER_RESEARCH 8/8: certificate issued once, QR identity and immutable result')
    console.log('BROWSER_PLATFORM 6/6: same student completed research, defense, graduation and QR certificate')

    await verifyLectureReminderDelivery(db, certificateAdminPage.request, acceptedMail, prefix, supervisor.id, admin.id, requiredEnv('CRON_SECRET'))
    console.log('LECTURE_REMINDER_SMTP: two authenticated runs delivered one reminder to the cohort member')

  } finally {
    for (const page of pages.values()) await page.context().close().catch(() => {})
    smtp.close()
    ai.close()
    await db.$disconnect()
  }
})
