import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) {
  throw Error('Dedicated local flexible_ci database required')
}
const pgTest = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const tag = 'waiting-intake-' + crypto.randomUUID()
const student = { id: tag + '-student', role: 'STUDENT', name: 'QA Student', email: tag + '-student@example.test' }
const other = { id: tag + '-other', role: 'STUDENT', name: 'QA Peer', email: tag + '-other@example.test' }
const admin = { id: tag + '-admin', role: 'ADMIN', name: 'QA Admin', email: tag + '-admin@example.test' }
const supervisor = { id: tag + '-supervisor', role: 'SUPERVISOR', name: 'QA Supervisor', email: tag + '-supervisor@example.test' }
let actor: typeof student | null = student
const admissionId = tag + '-admission'
const programId = tag + '-program'
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({
  requireUser: async () => { if (!actor) throw Error('UNAUTHORIZED'); return actor },
  requireAdmin: async () => { if (actor?.role !== 'ADMIN') throw Error('UNAUTHORIZED'); return actor },
}))
const intake = await import('../../src/app/api/my/learning-waiting-requests/route')
const inbox = await import('../../src/app/api/admin/contact/route')
const ownCohorts = await import('../../src/app/api/my/learning-cohorts/route')
const { hasRecentHumanHandoffRequest } = await import('../../src/lib/human-handoff')
const list = () => intake.GET(new NextRequest('http://localhost/api/my/learning-waiting-requests?admissionId=' + admissionId))
const post = (body: unknown) => intake.POST(new NextRequest('http://localhost/api/my/learning-waiting-requests', { method: 'POST', body: JSON.stringify(body) }))

afterAll(async () => {
  if (url) {
    await db.auditLog.deleteMany({ where: { actorId: { in: [student.id, admin.id] } } })
    await db.humanHandoffRequest.deleteMany({ where: { requesterId: student.id } })
    await db.contactMessage.deleteMany({ where: { email: student.email } })
    await db.learningWaitingRegistration.deleteMany({ where: { admissionId } })
    await db.payment.deleteMany({ where: { admissionId } })
    await db.enrollment.deleteMany({ where: { programId } })
    await db.admissionApplication.deleteMany({ where: { id: admissionId } })
    await db.learningCohort.deleteMany({ where: { programId } })
    await db.programLearningPlan.deleteMany({ where: { programId } })
    await db.program.deleteMany({ where: { id: programId } })
    await db.user.deleteMany({ where: { id: { in: [student.id, other.id, admin.id, supervisor.id] } } })
  }
  await db.$disconnect()
})

pgTest('waiting request is owner-only, idempotent across admin triage, and does not change registration or money', async () => {
  await db.user.createMany({ data: [student, other, admin, supervisor].map(user => ({ ...user, password: 'unusable-qa-password' })) })
  await db.program.create({ data: { id: programId, slug: programId, titleAr: 'QA program', description: 'Fixture', category: 'DIPLOMA', price: 350, semestersCount: 1 } })
  await db.programLearningPlan.create({ data: { programId, supervisorId: supervisor.id, deferredEnrollmentEnabled: true } })
  const admission = await db.admissionApplication.create({ data: {
    id: admissionId, reference: admissionId, fullName: student.name, email: student.email, phone: '000',
    country: 'TEST', education: 'HIGH_SCHOOL', program: programId, programId, userId: student.id, status: 'AWAITING_TUITION',
  } })
  const payment = await db.payment.create({ data: {
    admissionId, userId: student.id, purpose: 'TUITION', amount: 350, status: 'PAID', description: 'QA tuition', invoiceNo: tag,
  } })
  const reservation = await db.learningWaitingRegistration.create({ data: { admissionId, userId: student.id, programId } })
  const payload = { admissionId, kind: 'TRANSFER', reason: 'تغيّر موعد عملي والتعارض مستمر', requestKey: crypto.randomUUID() }

  actor = null
  expect((await list()).status).toBe(401)
  actor = other
  expect((await list()).status).toBe(404)
  expect((await post(payload)).status).toBe(404)
  actor = supervisor
  expect((await list()).status).toBe(403)
  expect((await post(payload)).status).toBe(403)
  expect((await inbox.GET(new NextRequest('http://localhost/api/admin/contact'))).status).toBe(403)

  actor = student
  expect((await post({ ...payload, reason: '     ' })).status).toBe(400)
  expect((await post({ ...payload, refund: true })).status).toBe(400)
  const concurrent = await Promise.all([post(payload), post(payload)])
  expect(concurrent.map(r => r.status).sort()).toEqual([200, 201])
  const [{ request }, duplicate] = await Promise.all(concurrent.map(r => r.json()))
  expect(duplicate.request.id).toBe(request.id)
  expect((await post({ ...payload, kind: 'CANCEL', requestKey: crypto.randomUUID() })).status).toBe(409)
  const response = await list()
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.json()).toEqual({ requests: [{ id: request.id, kind: 'TRANSFER', status: 'SUBMITTED', createdAt: request.createdAt }] })

  // A waiting ticket alone must not appear as an earlier request to contact staff.
  expect(await hasRecentHumanHandoffRequest(student.id)).toBe(false)
  for (const source of ['CHAT', 'WHATSAPP']) {
    const support = await db.humanHandoffRequest.create({ data: {
      requesterId: student.id, source, name: student.name, email: student.email,
      subject: 'طلب تواصل بشري من الوكيل الذكي', message: 'QA support only',
    } })
    expect(await hasRecentHumanHandoffRequest(student.id)).toBe(true)
    await db.humanHandoffRequest.delete({ where: { id: support.id } })
  }
  const legacy = await db.contactMessage.create({ data: {
    name: student.name, email: student.email, subject: 'طلب تواصل بشري من الوكيل الذكي', message: 'QA legacy fallback',
  } })
  expect(await hasRecentHumanHandoffRequest(student.id)).toBe(true)
  await db.contactMessage.delete({ where: { id: legacy.id } })
  expect(await hasRecentHumanHandoffRequest(student.id)).toBe(false)

  actor = admin
  const queue = await (await inbox.GET(new NextRequest('http://localhost/api/admin/contact?status=OPEN&search=' + admissionId))).json()
  expect(queue.messages).toHaveLength(1)
  expect(queue.messages[0].subject).toContain('انتقال')
  expect(queue.messages[0].message).toContain(payload.reason)
  const triage = await inbox.PATCH(new NextRequest('http://localhost/api/admin/contact', {
    method: 'PATCH', body: JSON.stringify({ id: queue.messages[0].id, handled: true }),
  }))
  expect(triage.status).toBe(200)
  expect(await db.humanHandoffRequest.findUnique({ where: { id: request.id }, select: { status: true, contactedAt: true } })).toEqual({ status: 'CLOSED', contactedAt: null })
  expect((await inbox.PATCH(new NextRequest('http://localhost/api/admin/contact', {
    method: 'PATCH', body: JSON.stringify({ id: queue.messages[0].id, handled: true }),
  }))).status).toBe(200)
  expect(await db.auditLog.count({ where: { action: 'LEARNING_WAITING_REQUEST_TRIAGED', entityId: admissionId } })).toBe(1)

  actor = student
  expect((await (await post(payload)).json()).request).toEqual({ ...request, status: 'HANDLED' })
  expect((await post({ ...payload, kind: 'DEFER' })).status).toBe(409)
  expect(await db.humanHandoffRequest.count({ where: { requesterId: student.id } })).toBe(1)
  expect(await db.auditLog.count({ where: { action: 'LEARNING_WAITING_REQUEST_SUBMITTED', entityId: admissionId } })).toBe(1)
  expect(await db.payment.findUnique({ where: { id: payment.id } })).toEqual(payment)
  expect(await db.admissionApplication.findUnique({ where: { id: admissionId } })).toEqual(admission)
  expect(await db.learningWaitingRegistration.findUnique({ where: { admissionId } })).toEqual(reservation)
  expect(await db.enrollment.count({ where: { userId: student.id } })).toBe(0)

  // A reopened ticket is still active, even behind the newest 30 historical receipts.
  const firstMessage = queue.messages[0]
  const later = Array.from({ length: 31 }, (_, i) => ({
    id: tag + '-later-' + i, createdAt: new Date(new Date(request.createdAt).getTime() + (i + 1) * 1000),
  }))
  await db.contactMessage.createMany({ data: later.map(row => ({
    id: row.id, name: student.name, email: student.email, subject: firstMessage.subject,
    message: 'معاملة اختبار قديمة أغلقت', handled: true, createdAt: row.createdAt,
  })) })
  await db.humanHandoffRequest.createMany({ data: later.map(row => ({
    id: row.id, name: student.name, requesterId: student.id, source: 'LEARNING_WAITING_REQUEST', sourceRef: admissionId,
    subject: firstMessage.subject, message: 'معاملة اختبار قديمة أغلقت', contactMessageId: row.id, createdAt: row.createdAt,
  })) })
  actor = admin
  expect((await inbox.PATCH(new NextRequest('http://localhost/api/admin/contact', {
    method: 'PATCH', body: JSON.stringify({ id: firstMessage.id, handled: false }),
  }))).status).toBe(200)
  expect((await inbox.PATCH(new NextRequest('http://localhost/api/admin/contact', {
    method: 'PATCH', body: JSON.stringify({ id: later[0].id, handled: false }),
  }))).status).toBe(409)
  expect(await db.contactMessage.findUnique({ where: { id: later[0].id }, select: { handled: true } })).toEqual({ handled: true })
  expect(await db.auditLog.count({ where: { action: 'LEARNING_WAITING_REQUEST_TRIAGED', entityId: admissionId } })).toBe(2)
  actor = student
  const inboxAfterReopen = await (await list()).json()
  expect(inboxAfterReopen.requests).toHaveLength(30)
  expect(inboxAfterReopen.requests[0]).toEqual({ id: request.id, kind: 'TRANSFER', status: 'SUBMITTED', createdAt: request.createdAt })
  expect((await post({ ...payload, kind: 'CANCEL', requestKey: crypto.randomUUID() })).status).toBe(409)
  expect(await db.humanHandoffRequest.count({ where: { requesterId: student.id } })).toBe(32)
  expect(await db.payment.findUnique({ where: { id: payment.id } })).toEqual(payment)

  const reviewBody = { id: firstMessage.id, review: { outcome: 'RETURNED', reason: 'يرجى تحديد وقت مناسب للدراسة' } }
  const decide = (body: unknown = reviewBody) => inbox.PATCH(new NextRequest('http://localhost/api/admin/contact', {
    method: 'PATCH', body: JSON.stringify(body),
  }))
  expect((await decide()).status).toBe(403)
  actor = admin
  expect((await decide({ ...reviewBody, review: { ...reviewBody.review, reason: '   ' } })).status).toBe(400)
  const review = await decide()
  expect(review.status).toBe(200)
  expect(await review.json()).toEqual({ ok: true, review: reviewBody.review })
  expect((await decide()).status).toBe(200)
  expect((await decide({ ...reviewBody, review: { ...reviewBody.review, outcome: 'REJECTED' } })).status).toBe(409)
  expect((await decide({ id: firstMessage.id, handled: false })).status).toBe(409)
  expect(await db.auditLog.count({ where: { action: 'LEARNING_WAITING_REQUEST_REVIEWED', entityId: request.id } })).toBe(1)
  expect(await db.payment.findUnique({ where: { id: payment.id } })).toEqual(payment)
  expect(await db.admissionApplication.findUnique({ where: { id: admissionId } })).toEqual(admission)
  expect(await db.learningWaitingRegistration.findUnique({ where: { admissionId } })).toEqual(reservation)
  actor = other
  expect((await list()).status).toBe(404)
  actor = student
  expect((await (await post(payload)).json()).request).toMatchObject({ id: request.id, status: 'HANDLED', review: reviewBody.review })
  // The older pagination test used future fixture times; restore real chronological order before checking review recency.
  await db.humanHandoffRequest.updateMany({ where: { id: { in: later.map(row => row.id) } }, data: { createdAt: new Date(Date.now() - 1000) } })
  expect((await (await list()).json()).requests[0]).toMatchObject({ id: request.id, status: 'HANDLED', review: reviewBody.review })

  // First exercise the source-of-truth distinction: actionable review of a
  // deferral is not a finance request, regardless of its human-readable text.
  const deferResponse = await post({ ...payload, kind: 'DEFER', reason: 'أستفسر عن الإلغاء أو الاسترداد', requestKey: crypto.randomUUID() })
  expect(deferResponse.status).toBe(201)
  const deferTicket = await db.humanHandoffRequest.findUniqueOrThrow({ where: { id: (await deferResponse.json()).request.id } })
  const deferredContact = deferTicket.contactMessageId!
  const acceptedReview = { outcome: 'ACCEPT_FOR_PROCESSING', reason: 'مراجعة إدارية تمهيدية فقط' }
  const requestInInbox = async (id: string) => {
    const listing = await inbox.GET(new NextRequest('http://localhost/api/admin/contact?search=' + admissionId))
    expect(listing.status).toBe(200)
    expect(listing.headers.get('cache-control')).toBe('private, no-store')
    const { messages } = await listing.json()
    return messages.find((row: { id: string }) => row.id === id)
  }
  actor = admin
  expect((await decide({ id: deferredContact, review: acceptedReview })).status).toBe(200)
  expect((await requestInInbox(deferredContact)).waitingRequest).toEqual({ review: acceptedReview })
  expect((await requestInInbox(firstMessage.id)).waitingRequest).toEqual({ review: reviewBody.review })

  const ordinary = await db.contactMessage.create({ data: {
    email: student.email, name: student.name, subject: 'طلب بشأن انتظار الدفعة: إلغاء',
    message: admissionId + ' طلب وارد لا يرتبط بسجل طلب انتظار',
  } })
  expect(await requestInInbox(ordinary.id)).not.toHaveProperty('waitingRequest')

  actor = student
  const cancelResponse = await post({ ...payload, kind: 'CANCEL', requestKey: crypto.randomUUID() })
  expect(cancelResponse.status).toBe(201)
  const cancelTicket = await db.humanHandoffRequest.findUniqueOrThrow({ where: { id: (await cancelResponse.json()).request.id } })
  const cancelContact = cancelTicket.contactMessageId!
  actor = admin
  expect((await requestInInbox(cancelContact)).waitingRequest).toEqual({ review: null })
  expect((await decide({ id: cancelContact, review: acceptedReview })).status).toBe(200)

  const proofTime = new Date()
  await db.payment.createMany({ data: [
    { admissionId, userId: student.id, purpose: 'APPLICATION_FEE', description: 'Application fee is not tuition', status: 'PAID',
      amount: 30, method: 'BANK_TRANSFER', invoiceNo: tag + '-fee', receiptNo: tag + '-fee', paidAt: proofTime },
    { admissionId, userId: student.id, purpose: 'TUITION', description: 'Waiver is not cash', status: 'WAIVED',
      amount: 0, waivedAmount: 350, method: 'WAIVER', invoiceNo: tag + '-waived', receiptNo: tag + '-waived', paidAt: proofTime },
    { admissionId, userId: student.id, purpose: 'TUITION_INSTALLMENT', description: 'Sandbox is not cash', status: 'PAID',
      amount: 50, method: 'STRIPE', provider: 'SANDBOX', invoiceNo: tag + '-sandbox', receiptNo: tag + '-sandbox', paidAt: proofTime },
  ] })
  expect((await requestInInbox(cancelContact)).waitingRequest).toEqual({
    review: acceptedReview, settlement: 'NO_PAID_RECORD_OBSERVED',
  })
  await db.payment.update({ where: { id: payment.id }, data: { method: 'BANK_TRANSFER', paidAt: proofTime, receiptNo: tag + '-receipt' } })
  const beforeProjection = await db.payment.findMany({ where: { admissionId }, orderBy: { id: 'asc' } })
  expect((await requestInInbox(cancelContact)).waitingRequest).toEqual({
    review: acceptedReview, settlement: 'PAID_RECORD_PRESENT',
  })
  expect(await db.payment.findMany({ where: { admissionId }, orderBy: { id: 'asc' } })).toEqual(beforeProjection)
  expect(await db.learningWaitingRegistration.findUnique({ where: { admissionId } })).toEqual(reservation)
  expect(await db.admissionApplication.findUnique({ where: { id: admissionId } })).toEqual(admission)
  expect(await db.enrollment.count({ where: { userId: student.id } })).toBe(0)

  // Exact accepted transfer uses the same projection without creating a destination.
  actor = student
  const transferResponse = await post({ ...payload, requestKey: crypto.randomUUID() })
  expect(transferResponse.status).toBe(201)
  const transferTicket = await db.humanHandoffRequest.findUniqueOrThrow({ where: { id: (await transferResponse.json()).request.id } })
  const transferContact = transferTicket.contactMessageId!
  actor = admin
  expect((await decide({ id: transferContact, review: acceptedReview })).status).toBe(200)
  expect((await requestInInbox(transferContact)).waitingRequest.settlement).toBe('PAID_RECORD_PRESENT')
  await db.humanHandoffRequest.update({ where: { id: transferTicket.id }, data: { requesterId: other.id } })
  expect((await requestInInbox(transferContact)).waitingRequest).toEqual({ review: acceptedReview })
  await db.humanHandoffRequest.update({ where: { id: transferTicket.id }, data: { requesterId: student.id } })
  await db.admissionApplication.update({ where: { id: admissionId }, data: { status: 'THESIS' } })
  expect((await requestInInbox(transferContact)).waitingRequest).toEqual({ review: acceptedReview })
  await db.admissionApplication.update({ where: { id: admissionId }, data: { status: 'AWAITING_TUITION' } })
  const enrollment = await db.enrollment.create({ data: { userId: student.id, programId, status: 'ACTIVE' } })
  expect((await requestInInbox(transferContact)).waitingRequest).toEqual({ review: acceptedReview })
  await db.enrollment.delete({ where: { id: enrollment.id } })
  expect((await requestInInbox(transferContact)).waitingRequest.settlement).toBe('PAID_RECORD_PRESENT')

  // An inter-program intent is distinct from moving between cohorts. An
  // accepted review can neither observe money on its behalf nor execute it.
  const programTransfer = { ...payload, kind: 'TRANSFER_PROGRAM', requestKey: crypto.randomUUID() }
  const destinationProgramName = 'برنامج الإدارة — دفعة الاختبار'
  actor = student
  expect((await post(programTransfer)).status).toBe(400)
  expect((await post({ ...programTransfer, destinationProgramName: '    ' })).status).toBe(400)
  expect((await post({ ...programTransfer, destinationProgramName: 'برنامج\nآخر' })).status).toBe(400)
  expect((await post({ ...programTransfer, destinationProgramName: 'برنامج\0آخر' })).status).toBe(400)
  expect((await post({ ...payload, destinationProgramName })).status).toBe(400)
  const verifiedPayload = { ...programTransfer, destinationProgramName }
  actor = other
  expect((await post(verifiedPayload)).status).toBe(404)
  actor = student
  const freeBefore = await db.learningIndividualChangeUsage.findMany({ where: { userId: student.id } })
  const [newProgram, retryProgram] = await Promise.all([
    post(verifiedPayload), post({ ...programTransfer, destinationProgramName: '  ' + destinationProgramName + '  ' }),
  ])
  expect([newProgram.status, retryProgram.status].sort()).toEqual([200, 201])
  const { request: programRequest } = await newProgram.json()
  expect((await retryProgram.json()).request).toEqual(programRequest)
  expect(programRequest).toMatchObject({ kind: 'TRANSFER_PROGRAM', destinationProgramName, status: 'SUBMITTED' })
  expect((await post({ ...programTransfer, destinationProgramName: 'برنامج آخر' })).status).toBe(409)
  expect((await post({ ...payload, requestKey: programTransfer.requestKey })).status).toBe(409)
  expect((await post({ ...payload, requestKey: crypto.randomUUID() })).status).toBe(409)
  expect((await (await list()).json()).requests[0]).toEqual(programRequest)
  const programTicket = await db.humanHandoffRequest.findUniqueOrThrow({ where: { id: programRequest.id } })
  expect(programTicket.message).toBe(payload.reason)
  const programContact = programTicket.contactMessageId!
  actor = admin
  const pendingProgram = await requestInInbox(programContact)
  expect(pendingProgram.subject).toContain('انتقال إلى برنامج آخر')
  expect(pendingProgram.message).toContain(destinationProgramName)
  expect((await decide({ id: programContact, review: acceptedReview })).status).toBe(200)
  expect((await requestInInbox(programContact)).waitingRequest).toEqual({ review: acceptedReview })
  expect((await requestInInbox(transferContact)).waitingRequest.settlement).toBe('PAID_RECORD_PRESENT')
  actor = student
  const reviewedProgram = { ...programRequest, status: 'HANDLED', review: acceptedReview }
  expect((await (await list()).json()).requests).toContainEqual(reviewedProgram)
  expect((await (await post(verifiedPayload)).json()).request).toEqual(reviewedProgram)
  expect(await db.learningIndividualChangeUsage.findMany({ where: { userId: student.id } })).toEqual(freeBefore)
  expect(await db.payment.findMany({ where: { admissionId }, orderBy: { id: 'asc' } })).toEqual(beforeProjection)
  expect(await db.learningWaitingRegistration.findUnique({ where: { admissionId } })).toEqual(reservation)
  expect(await db.admissionApplication.findUnique({ where: { id: admissionId } })).toEqual(admission)
  expect(await db.enrollment.count({ where: { userId: student.id } })).toBe(0)

  expect((await (await ownCohorts.GET()).json()).waitingRequestHistory).toEqual([])

  // A mode switch can release the wait reservation before self-study
  // activation completes. The admission still shows AWAITING_TUITION.
  const releasedAt = new Date()
  await db.$transaction([
    db.admissionApplication.update({ where: { id: admissionId }, data: { studyModeChoice: 'AI_SELF_STUDY' } }),
    db.learningWaitingRegistration.update({ where: { admissionId }, data: { releasedAt } }),
  ])
  expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })).status).toBe('AWAITING_TUITION')
  const beforeReleaseCheck = await db.humanHandoffRequest.count({ where: { requesterId: student.id } })
  actor = admin
  const pastReview = (await requestInInbox(transferContact)).waitingRequest
  actor = student
  const attempted = await post({ ...payload, requestKey: crypto.randomUUID() })
  expect({ submitted: attempted.status, settlement: pastReview.settlement }).toEqual({ submitted: 409, settlement: undefined })
  expect(pastReview.review).toEqual(acceptedReview)
  expect((await (await post(verifiedPayload)).json()).request).toEqual(reviewedProgram)
  expect((await (await list()).json()).requests).toContainEqual(reviewedProgram)
  expect(await db.humanHandoffRequest.count({ where: { requesterId: student.id } })).toBe(beforeReleaseCheck)
  expect(await db.payment.findMany({ where: { admissionId }, orderBy: { id: 'asc' } })).toEqual(beforeProjection)
  expect(await db.learningIndividualChangeUsage.findMany({ where: { userId: student.id } })).toEqual(freeBefore)
  expect(await db.enrollment.count({ where: { userId: student.id } })).toBe(0)
  const expectedHistory = [{ admissionId, reference: admission.reference, programTitle: 'QA program' }]
  expect((await (await ownCohorts.GET()).json()).waitingRequestHistory).toEqual(expectedHistory)
  actor = other
  expect((await (await ownCohorts.GET()).json()).waitingRequestHistory).toEqual([])
  actor = student
  // Restore this synthetic row for the separately covered activation case.
  await db.$transaction([
    db.admissionApplication.update({ where: { id: admissionId }, data: { studyModeChoice: admission.studyModeChoice } }),
    db.learningWaitingRegistration.update({ where: { admissionId }, data: { releasedAt: null } }),
  ])

  // Replacement of the wait reservation and submission may race. The
  // request must recheck the release predicate after the row lock is granted.
  const switchReady = Promise.withResolvers<void>()
  const switchCommit = Promise.withResolvers<void>()
  const switching = db.$transaction(async tx => {
    await tx.admissionApplication.update({ where: { id: admissionId }, data: { studyModeChoice: 'AI_SELF_STUDY' } })
    await tx.learningWaitingRegistration.update({ where: { admissionId }, data: { releasedAt } })
    switchReady.resolve()
    await switchCommit.promise
  }, { timeout: 10_000 })
  await Promise.race([switchReady.promise, switching])
  const submit = post({ ...payload, requestKey: crypto.randomUUID() })
  const observed = submit.then(response => ({ response }), error => ({ error }))
  try {
    const deadline = Date.now() + 2500
    let blocked = false
    while (!blocked && Date.now() < deadline) {
      const [probe] = await db.$queryRaw<Array<{ blocked: boolean }>>`
        SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
          AND wait_event_type = 'Lock' AND query LIKE '%FROM "LearningWaitingRegistration"%FOR UPDATE%') AS blocked
      `
      blocked = Boolean(probe?.blocked)
      if (!blocked) await delay(15)
    }
    expect(blocked).toBe(true)
  } finally {
    switchCommit.resolve()
    await switching
    await observed
  }
  const afterSwitch = await observed
  if ('error' in afterSwitch) throw afterSwitch.error
  expect(afterSwitch.response.status).toBe(409)
  expect(await db.humanHandoffRequest.count({ where: { requesterId: student.id } })).toBe(beforeReleaseCheck)
  await db.$transaction([
    db.admissionApplication.update({ where: { id: admissionId }, data: { studyModeChoice: admission.studyModeChoice } }),
    db.learningWaitingRegistration.update({ where: { admissionId }, data: { releasedAt: null } }),
  ])

  actor = admin
  const activatedAt = new Date()
  const cohort = await db.learningCohort.create({ data: {
    programId, title: 'QA cohort', planRevision: 1, startPolicy: 'MINIMUM', minimumStudents: 1, status: 'SCHEDULE_APPROVED',
    scheduledStartAt: activatedAt, activatedAt,
  } })
  await db.learningWaitingRegistration.update({ where: { admissionId }, data: { cohortId: cohort.id, activatedAt } })
  expect((await requestInInbox(transferContact)).waitingRequest).toEqual({ review: acceptedReview })
  expect(await db.payment.findMany({ where: { admissionId }, orderBy: { id: 'asc' } })).toEqual(beforeProjection)
  actor = student
  expect((await post({ ...payload, requestKey: crypto.randomUUID() })).status).toBe(409)
  expect((await list()).status).toBe(200)
  expect((await (await ownCohorts.GET()).json()).waitingRequestHistory).toEqual(expectedHistory)
})
