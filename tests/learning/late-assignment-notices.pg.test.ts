import { expect, test } from 'bun:test'
import { recordLateAssignmentNotices, scanLateAssignmentNotices } from '@/lib/learning-late-assignment-notices'

const now = new Date('2026-12-06T10:00:00Z')
const at = (day: number) => new Date(`2026-12-0${day}T10:00:00Z`)

const databaseUrl = process.env.FLEXIBLE_LEARNING_TEST_DB
const pgTest = databaseUrl ? test : test.skip

pgTest('late assignment notices warn only actively studying students who missed the real deadline', async () => {
  const url = new URL(databaseUrl!)
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/flexible_ci') throw Error('Dedicated local flexible_ci database required')
  const { PrismaClient } = await import('@prisma/client')
  const db = new PrismaClient({ datasources: { db: { url: url.href } } })
  const tag = 'late-assignment-' + crypto.randomUUID()
  const student = tag + '-student', testStudent = tag + '-test-student', inactive = tag + '-inactive'
  const supervisor = tag + '-supervisor'
  const ids = [student, testStudent, inactive, supervisor]
  const programId = tag + '-program', cohortId = tag + '-cohort', moved = tag + '-other-cohort'
  const enrollmentId = tag + '-enrollment', testEnrollmentId = tag + '-test-enrollment'
  const inactiveEnrollmentId = tag + '-inactive-enrollment'
  const assignmentId = tag, secondAssignmentId = tag + '-days'
  const renewalId = tag + '-renewal', submissionId = tag + '-submission'
  const outbox = { idempotencyKey: { startsWith: `learning-late-assignment:${assignmentId}:` } }
  const visible = { body: { contains: tag }, type: 'LEARNING_LATE_ASSIGNMENT' }
  const notify = (id = assignmentId, scanAt = now) => db.$transaction(tx => recordLateAssignmentNotices(tx, id, scanAt))
  const reset = async () => {
    await db.notification.deleteMany({ where: visible })
    await db.notificationOutbox.deleteMany({ where: outbox })
  }
  const recipients = async () => (await db.notification.findMany({
    where: { ...visible, userId: { in: ids } }, select: { userId: true }, orderBy: { userId: 'asc' },
  })).map(n => n.userId)

  try {
    await db.user.createMany({ data: ids.map(id => ({
      id, email: id === testStudent ? id + '@aact.test' : id + '@example.test',
      name: 'QA', role: id === student || id === testStudent || id === inactive ? 'STUDENT' : 'SUPERVISOR',
      status: id === inactive ? 'SUSPENDED' : 'ACTIVE', password: 'test-only',
    })) })
    await db.program.create({ data: {
      id: programId, slug: programId, titleAr: tag, description: 'QA late assignment alerts',
      category: 'DIPLOMA', active: true,
    } })
    await db.programLearningPlan.create({ data: {
      programId, supervisorId: supervisor, status: 'APPROVED', approvedAt: at(1), teachingMode: 'HUMAN_LED',
    } })
    await db.learningCohort.createMany({ data: [cohortId, moved].map(id => ({
      id, programId, title: id, planRevision: 1, startPolicy: 'IMMEDIATE', status: 'SCHEDULE_APPROVED',
      scheduledStartAt: at(2), activatedAt: at(2),
    })) })
    await db.enrollment.createMany({ data: [
      { id: enrollmentId, userId: student, programId, createdAt: at(1) },
      { id: testEnrollmentId, userId: testStudent, programId, createdAt: at(1) },
      { id: inactiveEnrollmentId, userId: inactive, programId, createdAt: at(1) },
    ] })
    await db.learningCohortMember.createMany({ data: [
      { cohortId, enrollmentId, createdAt: at(2) },
      { cohortId, enrollmentId: testEnrollmentId, createdAt: at(2) },
      { cohortId, enrollmentId: inactiveEnrollmentId, createdAt: at(2) },
    ] })
    await db.programAssignment.create({ data: {
      id: assignmentId, programId, title: tag + '-assignment', description: 'QA',
      semester: 1, dueAt: at(4), status: 'PUBLISHED',
    } })

    // One concurrent pair notifies the studying student exactly once;
    // the test-email student and the suspended student are never warned.
    const results = await Promise.all([notify(), notify()])
    expect(results.filter(n => n === 1)).toHaveLength(1)
    expect(results.filter(n => n === 0)).toHaveLength(1)
    expect(await recipients()).toEqual([student])
    const saved = await db.notificationOutbox.findMany({ where: outbox })
    expect(saved).toHaveLength(1)
    expect(saved[0].status).toBe('SENT')
    expect(saved[0].emailStatus).toBe('SKIPPED')
    expect(saved[0].sentAt?.getTime()).toBe(now.getTime())
    expect(saved[0].link).toBe('dashboard')
    expect(saved[0].kind).toBe('LEARNING_LATE_ASSIGNMENT')
    expect(JSON.stringify(saved)).not.toContain('CONFIDENTIAL')
    expect(await notify()).toBe(0) // Idempotent: the same deadline warns once.

    // A submission removes the lateness for this student.
    await db.assignmentSubmission.create({ data: {
      id: submissionId, assignmentId, userId: student, submittedAt: at(5), answerText: 'QA answer',
    } })
    expect(await notify()).toBe(0)
    await db.assignmentSubmission.delete({ where: { id: submissionId } })
    await reset()

    // The cohort must be activated by the deadline; launching it later
    // does not make the student late for a deadline they could not meet.
    await db.learningCohort.update({ where: { id: cohortId }, data: { activatedAt: null } })
    expect(await notify()).toBe(0)
    await db.learningCohort.update({ where: { id: cohortId }, data: { activatedAt: at(5) } })
    expect(await notify()).toBe(0)
    await db.learningCohort.update({ where: { id: cohortId }, data: { activatedAt: at(2) } })
    await reset()

    // Joining the cohort after the deadline is not a late submission.
    await db.learningCohortMember.update({
      where: { cohortId_enrollmentId: { cohortId, enrollmentId } }, data: { createdAt: at(5) },
    })
    expect(await notify()).toBe(0)
    await db.learningCohortMember.update({
      where: { cohortId_enrollmentId: { cohortId, enrollmentId } }, data: { createdAt: at(2) },
    })
    await reset()

    // Two simultaneous memberships cannot be attributed to one cohort.
    await db.learningCohortMember.create({ data: { cohortId: moved, enrollmentId, createdAt: at(2) } })
    expect(await notify()).toBe(0)
    await db.learningCohortMember.delete({ where: { cohortId_enrollmentId: { cohortId: moved, enrollmentId } } })
    await reset()

    // A live renewal extends the deadline; an expired one does not.
    await db.programExtensionRequest.create({ data: {
      id: renewalId, enrollmentId, userId: student, programId, semester: null,
      validUntil: at(8), requestedDays: 2, reason: 'QA renewal', status: 'APPROVED',
    } })
    expect(await notify()).toBe(0)
    await db.programExtensionRequest.update({ where: { id: renewalId }, data: { validUntil: at(5) } })
    expect(await notify()).toBe(1)
    expect(await recipients()).toEqual([student])
    await db.programExtensionRequest.delete({ where: { id: renewalId } })
    await reset()

    // A draft assignment and a future deadline never warn.
    await db.programAssignment.update({ where: { id: assignmentId }, data: { status: 'DRAFT' } })
    expect(await notify()).toBe(0)
    await db.programAssignment.update({ where: { id: assignmentId }, data: { status: 'PUBLISHED', dueAt: at(8) } })
    expect(await notify()).toBe(0)
    await db.programAssignment.update({ where: { id: assignmentId }, data: { dueAt: at(4) } })
    await reset()

    // A due-days deadline anchors to enrollment, not to the fixed date.
    await db.programAssignment.create({ data: {
      id: secondAssignmentId, programId, title: tag + '-days-assignment', description: 'QA',
      semester: 1, dueDays: 2, status: 'PUBLISHED',
    } })
    expect(await notify(secondAssignmentId)).toBe(1)
    expect(await recipients()).toEqual([student])
    await db.programAssignment.delete({ where: { id: secondAssignmentId } })
    await reset()

    // The cursor scan finds the overdue assignment and warns the student.
    // Start from a clean scan cursor so a previous sweep cannot hide it.
    await db.setting.deleteMany({ where: { key: 'CRON_SCAN:learning-late-assignment' } })
    const scanned = await scanLateAssignmentNotices(db, now, { budgetMs: 5_000 })
    expect(scanned.notified).toBeGreaterThanOrEqual(1)
    expect(await recipients()).toEqual([student])
    expect(await scanLateAssignmentNotices(db, now, { budgetMs: 5_000 }).then(r => r.notified)).toBe(0)
  } finally {
    await db.notification.deleteMany({ where: visible })
    await db.notificationOutbox.deleteMany({ where: outbox })
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: `learning-late-assignment:${secondAssignmentId}:` } } })
    await db.assignmentSubmission.deleteMany({ where: { id: submissionId } })
    await db.programExtensionRequest.deleteMany({ where: { id: renewalId } })
    await db.programAssignment.deleteMany({ where: { id: { in: [assignmentId, secondAssignmentId] } } })
    await db.learningCohortMember.deleteMany({ where: { enrollmentId: { in: [enrollmentId, testEnrollmentId, inactiveEnrollmentId] } } })
    await db.learningCohort.deleteMany({ where: { id: { in: [cohortId, moved] } } })
    await db.enrollment.deleteMany({ where: { id: { in: [enrollmentId, testEnrollmentId, inactiveEnrollmentId] } } })
    await db.programLearningPlan.deleteMany({ where: { programId } })
    await db.program.deleteMany({ where: { id: programId } })
    await db.user.deleteMany({ where: { id: { in: ids } } })
    await db.setting.deleteMany({ where: { key: 'CRON_SCAN:learning-late-assignment' } })
    await db.$disconnect()
  }
})
