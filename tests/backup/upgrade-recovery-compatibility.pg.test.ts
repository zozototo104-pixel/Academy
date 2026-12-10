import { afterAll, expect, mock, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { PDFDocument, StandardFonts } from 'pdf-lib'

const raw = process.env.FLEXIBLE_LEARNING_TEST_DB
const fileRoot = process.env.ACADEMY_UPGRADE_PROOF_FILES

if (!fileRoot) {
  test.skip('upgrade card compatibility needs the dedicated rehearsal file directory', () => {})
} else {
  const dbUrl = new URL(raw ?? '')
  if (dbUrl.hostname !== '127.0.0.1' || dbUrl.pathname !== '/flexible_ci' ||
      process.env.DATABASE_URL !== raw || process.env.DIRECT_URL !== raw) {
    throw new Error('The upgrade rehearsal requires its dedicated local database')
  }
  for (const key of ['AACT_S3_ENDPOINT', 'AACT_S3_BUCKET', 'AACT_S3_ACCESS_KEY_ID', 'AACT_S3_SECRET_ACCESS_KEY']) {
    if (process.env[key]) throw new Error('The upgrade rehearsal uses local files only')
  }
  const storage = await realpath(fileRoot)
  if (!basename(storage).startsWith('academy-proof-files-')) throw new Error('Unexpected rehearsal directory')
  const expectedFile = join(storage, 'expected-card.sha256')
  const seed = process.env.ACADEMY_UPGRADE_SEED_CARD === 'true'
  const db = new PrismaClient({ datasourceUrl: dbUrl.toString() })
  const admin = { id: 'upgrade-synthetic-card-admin', name: 'Test administrator', email: 'upgrade-card-admin@example.test', role: 'ADMIN' }
  const owner = { id: 'upgrade-synthetic-card-owner', name: 'Test certificate owner', email: 'upgrade-card-owner@example.test', role: 'STUDENT' }
  const certificateId = 'upgrade-synthetic-consultant-card'
  const applicationId = 'upgrade-synthetic-consultant-application'
  const serial = 'UPGRADE-SYNTHETIC-SERIAL'
  const qrToken = 'upgrade-synthetic-qr'
  const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

  let viewerId = owner.id
  mock.module('@/lib/db', () => ({ db }))
  mock.module('@/lib/auth', () => ({
    requireAdmin: async () => admin, getCurrentUser: async () => owner,
    requireUser: async () => ({ id: viewerId }),
  }))
  const { POST: upload } = await import('../../src/app/api/admin/certificates/[certificateId]/consultant-card/route')
  const { GET: download } = await import('../../src/app/api/agent-portal/consultant-card/route')

  afterAll(async () => { await db.$disconnect() })

  test('the consultant card keeps its existing serial and file bytes across application references', async () => {
    const cwd = process.cwd()
    const previousLocalUploadSetting = process.env.AACT_ALLOW_LOCAL_UPLOADS
    try {
      process.chdir(storage)
      // Rehearse the file on the isolated fixture filesystem, not object storage.
      process.env.AACT_ALLOW_LOCAL_UPLOADS = 'true'
      if (seed) {
        expect(await db.certificate.count({ where: { id: certificateId } })).toBe(0)
        await db.user.createMany({ data: [admin, owner].map(actor => ({ ...actor, password: 'synthetic-fixture-only' })) })
        await db.agentApplication.create({ data: { id: applicationId, userId: owner.id, kind: 'ACCREDITATION',
          accreditationType: 'CONSULTANT', status: 'APPROVED', orgName: 'Test application',
          repName: owner.name, email: owner.email, phone: '0000', country: 'QA' } })
        await db.certificate.create({ data: { id: certificateId, agentId: applicationId, userId: owner.id,
          type: 'ACCREDITATION', holderName: owner.name, serial, qrToken, program: 'Test program' } })
        const pdf = await PDFDocument.create()
        pdf.addPage().drawText('Disposable upgrade rehearsal consultant card', {
          x: 50, y: 80, size: 14, font: await pdf.embedFont(StandardFonts.Helvetica),
        })
        const bytes = await pdf.save()
        const form = new FormData()
        form.set('expectedCardFileKey', '')
        form.set('file', new File([new Uint8Array(bytes)], 'upgrade-synthetic-card.pdf', { type: 'application/pdf' }))
        const response = await upload(new NextRequest('http://localhost/api/admin/certificates/consultant-card', {
          method: 'POST', body: form,
        }), { params: Promise.resolve({ certificateId }) })
        expect(response.status).toBe(200)
        await writeFile(expectedFile, hash(bytes), { flag: 'wx' })
      }
      const certificate = await db.certificate.findUniqueOrThrow({ where: { id: certificateId } })
      expect(certificate).toMatchObject({ serial, qrToken, userId: owner.id, valid: true, consultantCardMime: 'application/pdf' })
      expect(certificate.consultantCardFileKey).toBeTruthy()
      const response = await download(new NextRequest(
        'http://localhost/api/agent-portal/consultant-card?certificateId=' + certificateId + '&download=1',
      ))
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/pdf')
      const expected = await readFile(expectedFile, 'utf8')
      expect(expected).toMatch(/^[a-f\d]{64}$/)
      expect(hash(new Uint8Array(await response.arrayBuffer()))).toBe(expected)
    } finally {
      if (previousLocalUploadSetting === undefined) delete process.env.AACT_ALLOW_LOCAL_UPLOADS
      else process.env.AACT_ALLOW_LOCAL_UPLOADS = previousLocalUploadSetting
      process.chdir(cwd)
    }
  })

  const cohortMode = process.env.ACADEMY_UPGRADE_COHORT_PROOF
  if (cohortMode && cohortMode !== 'seed' && cohortMode !== 'verify') throw new Error('Unknown cohort rehearsal stage')
  if (cohortMode) {
    const { GET: schedule } = await import('../../src/app/api/study-schedule/route')
    const programId = 'upgrade-synthetic-cohort-program'
    const payerId = 'upgrade-synthetic-cohort-payer'
    const paymentId = 'upgrade-synthetic-cohort-receipt'
    const payoutReference = 'upgrade-synthetic-payout'
    const cohortKeys = ['alpha', 'beta'] as const
    const studentId = (key: typeof cohortKeys[number]) => programId + '-' + key
    const scheduleId = (key: typeof cohortKeys[number]) => programId + '-schedule-' + key
    const activatedAt = new Date(Date.now() - 3 * 86400000)
    const money = { userId: payerId, programId, dueCents: 4000, currency: 'USD', status: 'PAID',
      reason: 'Disposable fixture only', requestedById: admin.id, payoutReference }

    test('the prior application preserves the exact cohort schedules and finance rows on the upgraded database', async () => {
      if (cohortMode === 'seed') {
        expect(await db.program.count({ where: { id: programId } })).toBe(0)
        await db.user.createMany({ data: [payerId, ...cohortKeys.map(studentId)].map(id => ({
          id, name: 'Test student', email: id + '@example.test', password: 'synthetic-fixture-only',
        })) })
        await db.program.create({ data: { id: programId, slug: programId, titleAr: 'برنامج اختبار', description: 'Test', category: 'DIPLOMA', semestersCount: 1 } })
        await db.programLearningPlan.create({ data: { programId, supervisorId: admin.id, teachingMode: 'HUMAN_LED',
          progressiveMaterialsEnabled: true, contentPolicy: 'PROGRESSIVE', status: 'APPROVED', approvedAt: activatedAt } })
        const bookId = programId + '-book'
        await db.book.create({ data: { id: bookId, programId, title: 'Synthetic shared book' } })
        await db.learningMaterialMilestone.create({ data: { programId, bookId, title: 'Synthetic shared book', semester: 1,
          dueAt: activatedAt, releasedAt: activatedAt, status: 'CONFIRMED' } })
        for (const key of cohortKeys) {
          const learner = studentId(key)
          const cohortId = learner + '-cohort'
          const versionId = learner + '-version'
          const unitId = learner + '-unit'
          await db.learningCohort.create({ data: { id: cohortId, programId, title: 'Cohort ' + key,
            planRevision: 1, startPolicy: 'MANUAL', status: 'SCHEDULE_APPROVED', scheduledStartAt: activatedAt, activatedAt } })
          await db.cohortCurriculumVersion.create({ data: { id: versionId, cohortId, planRevision: 1,
            revision: 1, createdById: admin.id, manifest: [], activatedAt } })
          const enrollment = await db.enrollment.create({ data: { userId: learner, programId, status: 'ACTIVE',
            studyMode: 'HUMAN_LECTURER', createdAt: activatedAt, cohortCurriculumVersionId: versionId } })
          await db.learningCohortMember.create({ data: { cohortId, enrollmentId: enrollment.id } })
          await db.unit.create({ data: { id: unitId, programId, sourceBookId: bookId, title: 'Unit ' + key, content: '[]',
            semester: 1, order: 1, status: 'APPROVED', cohortCurriculumVersionId: versionId } })
          await db.studyScheduleItem.create({ data: { id: scheduleId(key), programId, title: 'Schedule ' + key,
            semester: 1, week: 1, type: 'UNIT', unitId, status: 'PUBLISHED' } })
        }
        await db.learningIndividualChangeUsage.create({ data: { userId: payerId, basis: 'FIRST_INDIVIDUAL_DEFERRAL' } })
        await db.payment.create({ data: { id: paymentId, userId: payerId, purpose: 'TUITION', description: 'Test tuition',
          amount: 40, amountCents: 4000, status: 'PAID', invoiceNo: paymentId + '-invoice', receiptNo: paymentId + '-number', paidAt: activatedAt } })
        const refund = await db.learningCohortRefundRequest.create({ data: money })
        await db.learningCohortRefundPaymentClaim.create({ data: { refundRequestId: refund.id, paymentId, amountCents: 4000 } })
      }
      for (const key of cohortKeys) {
        viewerId = studentId(key)
        const reply = await schedule(new NextRequest('http://localhost/api/study-schedule?programId=' + programId))
        expect(reply.status).toBe(200)
        const payload = await reply.json() as { items: Array<{ id: string }> }
        expect(payload.items.map(item => item.id)).toEqual([scheduleId(key)])
      }
      expect(await db.learningIndividualChangeUsage.findUnique({ where: { userId: payerId } }))
        .toMatchObject({ basis: 'FIRST_INDIVIDUAL_DEFERRAL' })
      expect(await db.payment.findUnique({ where: { id: paymentId } }))
        .toMatchObject({ status: 'PAID', amountCents: 4000, receiptNo: paymentId + '-number' })
      expect(await db.learningCohortRefundRequest.findUnique({ where: { payoutReference }, include: { claims: true } }))
        .toMatchObject({ status: 'PAID', dueCents: 4000, claims: [{ paymentId, amountCents: 4000 }] })
      await expect((async () => db.learningCohortRefundRequest.create({ data: money }))()).rejects.toHaveProperty('code', 'P2002')
      await expect((async () => db.learningIndividualChangeUsage.create({ data: { userId: payerId, basis: 'FIRST_INDIVIDUAL_DEFERRAL' } }))())
        .rejects.toHaveProperty('code', 'P2002')
    })

    // This checks the persisted records across the code swap, not the separate
    // semester readiness gate or authorization to publish a curriculum.
    test('candidate and recovery preserve official grades and semester readiness from persisted cohort scopes', async () => {
      const { calculateFinalGrade } = await import('../../src/lib/final-grade')
      const { calculateSemesterAverages } = await import('../../src/lib/semester-grade')
      const { calculateSemesterReadiness } = await import('../../src/lib/semester-readiness')
      const { ensureEnrollmentSnapshot } = await import('../../src/lib/rules-snapshot')
      const academicKeys = [...cohortKeys, 'shared'] as const
      const legacy = programId + '-legacy'
      const learnerFor = (k: typeof academicKeys[number]) => k === 'shared' ? legacy : studentId(k)
      const quizFor = (k: string) => programId + '-quiz-' + k
      const assignmentFor = (k: string) => programId + '-assignment-' + k
      const final = programId + '-final'
      const scopeItems = (k: typeof academicKeys[number]) => k === 'shared' ? ['shared'] : ['shared', k]
      const quizScore = (k: string) => k === 'alpha' ? 60 : k === 'beta' ? 100 : 80
      const assignmentScore = (k: string) => k === 'alpha' ? 60 : k === 'beta' ? 80 : 100

      if (cohortMode === 'seed') {
        await db.user.create({ data: { id: legacy, name: 'Traditional test student', email: legacy + '@example.test', password: 'synthetic-fixture-only' } })
        await db.enrollment.create({ data: { userId: legacy, programId, createdAt: activatedAt } })
        const sharedUnit = programId + '-shared-unit'
        await db.unit.create({ data: { id: sharedUnit, programId, title: 'Common work', content: '[]', semester: 1, order: 0, status: 'APPROVED' } })
        for (const key of academicKeys) {
          const unitId = key === 'shared' ? sharedUnit : studentId(key) + '-unit'
          const versionId = key === 'shared' ? null : studentId(key) + '-version'
          await db.exam.create({ data: { id: quizFor(key), unitId, title: key, status: 'READY',
            questions: { create: { order: 1, type: 'ESSAY', text: 'Synthetic quiz ' + key } } } })
          await db.programAssignment.create({ data: { id: assignmentFor(key), programId, unitId, cohortCurriculumVersionId: versionId,
            title: key, description: 'Synthetic assignment', points: 100, weight: 0, semester: 1, status: 'PUBLISHED' } })
        }
        await db.programExam.create({ data: { id: final, programId, title: 'Common final', status: 'READY', semester: 1 } })
        for (const key of academicKeys) {
          const userId = learnerFor(key)
          const enrollment = await db.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId, programId } } })
          expect(await ensureEnrollmentSnapshot(db, enrollment)).toBeTruthy()
          for (const item of scopeItems(key)) {
            await db.examAttempt.create({ data: { examId: quizFor(item), userId, status: 'GRADED', passed: true, score: quizScore(item) } })
            await db.assignmentSubmission.create({ data: { assignmentId: assignmentFor(item), userId, status: 'GRADED', score: assignmentScore(item) } })
          }
          await db.programExamAttempt.create({ data: { examId: final, userId, status: 'GRADED', passed: true, score: 90 } })
        }
      }

      for (const key of academicKeys) {
        const userId = learnerFor(key)
        const enrollment = await db.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId, programId } } })
        expect(enrollment.cohortCurriculumVersionId).toBe(key === 'shared' ? null : studentId(key) + '-version')
        const frozen = await db.enrollmentRulesSnapshot.findUniqueOrThrow({ where: { enrollmentId: enrollment.id } })
        const [quiz, assignment] = key === 'alpha' ? [70, 80] : key === 'beta' ? [90, 90] : [80, 100]
        const expected = 0.2 * quiz + 0.2 * assignment + 0.6 * 90
        const result = await calculateFinalGrade({ client: db, userId, programId })
        expect(result.components.map(component => [component.key, component.weight, component.score]))
          .toEqual([['quizzes', 20, quiz], ['assignments', 20, assignment], ['final_exam', 60, 90]])
        expect(result.missing).toEqual([])
        expect(result.score).toBeCloseTo(expected)
        const semester = (await calculateSemesterAverages({ client: db, userId, programId })).semesters[0]
        expect(semester.gradesComplete).toBe(true)
        expect(semester.average).toBeCloseTo(expected)
        const readiness = await calculateSemesterReadiness(userId, programId, 1)
        expect(readiness).toMatchObject({ complete: true, unitsCount: scopeItems(key).length,
          passedUnitExamsCount: scopeItems(key).length, passedAssignmentsCount: scopeItems(key).length,
          missingAssignments: [], missingUnitExams: [] })
        expect(await db.enrollmentRulesSnapshot.findUniqueOrThrow({ where: { enrollmentId: enrollment.id } })).toEqual(frozen)
        const attempts = await db.examAttempt.findMany({ where: { userId }, select: { examId: true, status: true, score: true }, orderBy: { examId: 'asc' } })
        expect(attempts).toEqual(scopeItems(key).sort().map(item => ({ examId: quizFor(item), status: 'GRADED', score: quizScore(item) })))
        const submissions = await db.assignmentSubmission.findMany({ where: { userId }, select: { assignmentId: true, status: true, score: true }, orderBy: { assignmentId: 'asc' } })
        expect(submissions).toEqual(scopeItems(key).sort().map(item => ({ assignmentId: assignmentFor(item), status: 'GRADED', score: assignmentScore(item) })))
      }
    })
  }
}
