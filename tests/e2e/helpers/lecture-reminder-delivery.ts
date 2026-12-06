import { expect, type APIRequestContext } from '@playwright/test'
import type { PrismaClient } from '@prisma/client'

export async function verifyLectureReminderDelivery(
  db: PrismaClient, request: APIRequestContext, mailbox: ReadonlyMap<string, number>,
  prefix: string, supervisorId: string, adminId: string, cronSecret: string,
) {
  const programId = 'loopback-lecture-reminders'
  const member = prefix + '-lecture-member'
  const other = prefix + '-lecture-other'
  const waiting = prefix + '-lecture-waiting'
  const email = (id: string) => id + '@example.test'
  const destination = email(member + '-notices')
  await db.program.create({ data: { id: programId, slug: programId, titleAr: 'تذكير الدفعة', description: 'SMTP fixture', category: 'DIPLOMA' } })
  await db.programLearningPlan.create({ data: {
    programId, supervisorId, teachingMode: 'HUMAN_LED', startPolicy: 'MANUAL', status: 'APPROVED',
    deferredEnrollmentEnabled: true, approvedAt: new Date(),
  } })
  const now = Date.now()
  const cohort = await db.learningCohort.create({ data: {
    programId, title: 'Reminder audience', planRevision: 1, startPolicy: 'MANUAL', status: 'SCHEDULE_APPROVED',
    scheduledStartAt: new Date(now), activatedAt: new Date(now),
  } })
  await db.user.createMany({ data: [member, other, waiting].map(id => ({
    id, name: id, email: email(id), password: 'unused-fixture', notificationEmail: id === member ? destination : null,
  })) })
  const enrolled = await db.enrollment.create({ data: { programId, userId: member } })
  await db.learningCohortMember.create({ data: { cohortId: cohort.id, enrollmentId: enrolled.id } })
  await db.enrollment.create({ data: { programId, userId: other } })
  const admission = await db.admissionApplication.create({ data: {
    programId, program: programId, userId: waiting, reference: waiting, fullName: 'Waiting learner',
    phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', email: email(waiting),
  } })
  await db.learningWaitingRegistration.create({ data: { admissionId: admission.id, programId, userId: waiting } })
  const series = await db.lectureSeries.create({ data: {
    programId, cohortId: cohort.id, supervisorId, createdById: adminId, title: 'Reminders', durationMin: 60,
  } })
  const session = await db.lectureSession.create({ data: {
    seriesId: series.id, title: 'SMTP reminder', startsAt: new Date(now + 600_000), endsAt: new Date(now + 4_200_000),
  } })

  const path = '/api/cron/lecture-reminders'
  expect((await request.get(path)).status()).toBe(401)
  for (const expectedCount of [1, 0]) {
    const run = await request.get(path, { headers: { authorization: 'Bearer ' + cronSecret } })
    expect(run.status()).toBe(200)
    expect(await run.json()).toMatchObject({ ok: true, sent15m: expectedCount, sent24h: 0 })
    expect(mailbox.get(destination)).toBe(1)
    for (const address of [email(member), email(other), email(waiting)]) expect(mailbox.has(address)).toBe(false)
    const notices = await db.notification.findMany({
      where: { type: 'LECTURE_REMINDER_15M', userId: { in: [member, other, waiting] } }, select: { userId: true },
    })
    expect(notices).toEqual([{ userId: member }])
  }
  const event = await db.notificationOutbox.findUniqueOrThrow({
    where: { idempotencyKey: 'lecture-reminder:' + session.id + ':BEFORE_15M:' + member }, include: { recipients: true },
  })
  expect(event).toMatchObject({
    status: 'SENT', emailStatus: 'SENT', recipients: [{ recipientUserId: member, email: destination, status: 'SENT', attempts: 1 }],
  })
  expect((await db.lectureSession.findUniqueOrThrow({ where: { id: session.id } })).reminder15mSentAt).toBeTruthy()
}
