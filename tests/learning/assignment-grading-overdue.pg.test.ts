import { expect, test } from 'bun:test'
import { assignmentGradingCutoff, isAssignmentGradingOverdue, recordAssignmentGradingNotice } from '@/lib/learning-assignment-grading-notices'

const now = new Date('2026-12-06T10:00:00Z')
const at = (day: number) => new Date(`2026-12-0${day}T10:00:00Z`)

test('assignment grading alerts have no default and require a positive whole-day duration', () => {
  for (const value of [undefined, '', '  ', '0', '-1', 'false', '2.5', '1e1', '9999999999999999']) {
    expect(assignmentGradingCutoff(value, now)).toBeNull()
  }
  expect(assignmentGradingCutoff('2', now)).toEqual(at(4))
  const sevenDayCutoff = assignmentGradingCutoff('7', now)!
  expect(sevenDayCutoff).toEqual(new Date('2026-11-29T10:00:00Z'))
  // Strictly more than the configured duration: before and exact boundary do not fire; 1ms past fires.
  expect(isAssignmentGradingOverdue(new Date(sevenDayCutoff.getTime() + 1), sevenDayCutoff)).toBe(false)
  expect(isAssignmentGradingOverdue(sevenDayCutoff, sevenDayCutoff)).toBe(false)
  expect(isAssignmentGradingOverdue(new Date(sevenDayCutoff.getTime() - 1), sevenDayCutoff)).toBe(true)
})

const databaseUrl = process.env.FLEXIBLE_LEARNING_TEST_DB
const pgTest = databaseUrl ? test : test.skip

pgTest('assignment grading notices respect activation and current scope; concurrent workers and resubmissions are distinct', async () => {
  const url = new URL(databaseUrl!)
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/flexible_ci') throw Error('Dedicated local flexible_ci database required')
  const { PrismaClient } = await import('@prisma/client')
  const db = new PrismaClient({ datasources: { db: { url: url.href } } })
  const tag = 'grading-notice-' + crypto.randomUUID()
  const student = tag + '-student', admin = tag + '-admin', inactive = tag + '-inactive'
  const supervisor = tag + '-grader', old = tag + '-old-supervisor', lecturer = tag + '-lecturer'
  const cross = tag + '-other-program', planSupervisor = tag + '-plan-supervisor', testAdmin = tag + '-blackhole'
  const ids = [student, admin, inactive, supervisor, old, lecturer, cross, planSupervisor, testAdmin]
  const programId = tag + '-program', otherProgramId = tag + '-second-program'
  const cohortId = tag + '-cohort', moved = tag + '-different-cohort'
  const enrollmentId = tag + '-enrollment', submissionId = tag + '-submission'
  const olderAdmission = tag + '-older', currentAdmission = tag + '-current'
  const outbox = { idempotencyKey: { startsWith: `learning-assignment-grading:${submissionId}:` } }
  const visible = { body: { contains: tag }, type: 'LEARNING_ASSIGNMENT_GRADING_OVERDUE' }
  const notify = (scanAt = now, cutoff = at(4)) => db.$transaction(tx => recordAssignmentGradingNotice(tx, submissionId, scanAt, cutoff))
  const recipients = async () => (await db.notification.findMany({
    where: { ...visible, userId: { in: ids } }, select: { userId: true }, orderBy: { userId: 'asc' },
  })).map(n => n.userId)
  const app = {
    userId: student, fullName: 'CONFIDENTIAL FIXTURE STUDENT', email: student + '@example.test',
    phone: 'synthetic', country: 'fixture', education: 'HIGH_SCHOOL', program: tag,
    status: 'SUPERVISOR_ASSIGNED',
  }

  try {
    await db.user.createMany({ data: ids.map(id => ({
      id, email: id === testAdmin ? id + '@aact.test' : id + '@example.test',
      name: id === student ? app.fullName : 'QA',
      role: id === student ? 'STUDENT' : [admin, inactive, testAdmin].includes(id) ? 'ADMIN' : 'SUPERVISOR',
      status: id === inactive ? 'SUSPENDED' : 'ACTIVE', password: 'test-only',
    })) })
    await db.program.createMany({ data: [programId, otherProgramId].map(id => ({
      id, slug: id, titleAr: id, description: 'QA assignment alerts', category: 'DIPLOMA', active: true,
    })) })
    await db.programLearningPlan.create({ data: {
      programId, supervisorId: planSupervisor, status: 'APPROVED', approvedAt: at(1), teachingMode: 'HUMAN_LED',
    } })
    await db.learningCohort.createMany({ data: [cohortId, moved].map(id => ({
      id, programId, title: id, planRevision: 1, startPolicy: 'IMMEDIATE', status: 'SCHEDULE_APPROVED',
      scheduledStartAt: at(2), activatedAt: at(2),
    })) })
    await db.learningCohortLecturerAssignment.create({ data: { cohortId, lecturerId: lecturer, active: true } })
    await db.learningCohortSupervision.create({ data: { cohortId, supervisorId: old } })
    await db.enrollment.create({ data: { id: enrollmentId, userId: student, programId } })
    await db.programAssignment.create({ data: { id: tag, programId, title: 'Internal QA assignment', description: 'QA' } })
    const pastCutoff = new Date(at(4).getTime() - 1)
    const beforeCutoff = new Date(at(4).getTime() + 1)
    await db.assignmentSubmission.create({ data: {
      id: submissionId, assignmentId: tag, userId: student, submittedAt: pastCutoff, answerText: 'CONFIDENTIAL FIXTURE ANSWER',
    } })
    await db.admissionApplication.createMany({ data: [
      { ...app, id: olderAdmission, reference: olderAdmission, programId, createdAt: at(1), supervisorId: old },
      { ...app, id: currentAdmission, reference: currentAdmission, programId, createdAt: at(2), supervisorId: supervisor },
      { ...app, id: cross, reference: cross, programId: otherProgramId, createdAt: at(3), supervisorId: cross },
    ] })
    expect(await notify()).toBe(0) // Active enrollment alone is not an activated cohort.
    // Explicit AI self-study is an activated path in this approved program,
    // even though it never creates a cohort membership.
    await expect(db.$transaction(async tx => {
      await tx.enrollment.update({
        where: { id: enrollmentId }, data: { studyMode: 'AI_SELF_STUDY', createdAt: at(5) },
      })
      expect(await recordAssignmentGradingNotice(tx, submissionId, now, at(4))).toBe(0)
      await tx.enrollment.update({ where: { id: enrollmentId }, data: { createdAt: at(2) } })
      await tx.learningWaitingRegistration.create({
        data: { admissionId: currentAdmission, programId, userId: student, reservedAt: at(2) },
      })
      expect(await recordAssignmentGradingNotice(tx, submissionId, now, at(4))).toBe(0)
      await tx.learningWaitingRegistration.update({
        where: { admissionId: currentAdmission }, data: { releasedAt: at(3) },
      })
      expect(await recordAssignmentGradingNotice(tx, submissionId, now, at(4))).toBe(2)
      expect(await recordAssignmentGradingNotice(tx, submissionId, now, at(4))).toBe(0)
      const delivered = await tx.notification.findMany({
        where: { ...visible, userId: { in: ids } }, select: { userId: true },
      })
      expect(delivered.map(n => n.userId).sort()).toEqual([admin, supervisor].sort())
      throw Error('replay direct assignment fixture')
    })).rejects.toThrow('replay direct assignment fixture')
    await db.learningCohortMember.create({ data: { cohortId, enrollmentId, createdAt: at(5) } })
    expect(await notify()).toBe(0) // Cannot attribute a submission to a cohort joined later.
    await db.learningCohortMember.update({
      where: { cohortId_enrollmentId: { cohortId, enrollmentId } }, data: { createdAt: at(2) },
    })
    await db.learningCohort.update({ where: { id: cohortId }, data: { activatedAt: at(5) } })
    expect(await notify()).toBe(0) // Not launched by time of submission.
    await db.learningCohort.update({ where: { id: cohortId }, data: { activatedAt: at(2) } })
    const membershipKey = { cohortId_enrollmentId: { cohortId, enrollmentId } }
    await db.learningCohortMember.update({ where: membershipKey, data: { releasedAt: at(5) } })
    await db.learningCohortMember.create({ data: { cohortId: moved, enrollmentId, createdAt: at(5) } })
    // A legitimate same-program move preserves the outstanding work for the
    // administration and individually assigned current grader, not the old cohort's staff.
    // Roll back just this delivery so the independent concurrency case starts clean.
    await expect(db.$transaction(async tx => {
      await recordAssignmentGradingNotice(tx, submissionId, now, at(4))
      const delivered = await tx.notification.findMany({
        where: { ...visible, userId: { in: ids } }, select: { userId: true }, orderBy: { userId: 'asc' },
      })
      expect(delivered.map(row => row.userId)).toEqual([admin, supervisor].sort())
      throw Error('replay move fixture')
    })).rejects.toThrow('replay move fixture')
    // Do not infer that work predating every eligible membership belonged here.
    await db.learningCohortMember.update({ where: membershipKey, data: { releasedAt: pastCutoff } })
    expect(await notify()).toBe(0)
    await db.learningCohortMember.delete({ where: { cohortId_enrollmentId: { cohortId: moved, enrollmentId } } })
    await db.learningCohortMember.update({ where: membershipKey, data: { releasedAt: null } })
    await db.assignmentSubmission.update({ where: { id: submissionId }, data: { status: 'NEEDS_REVISION' } })
    expect(await notify()).toBe(0)
    await db.assignmentSubmission.update({ where: { id: submissionId }, data: { status: 'SUBMITTED', score: 0 } })
    expect(await notify()).toBe(0)
    await db.assignmentSubmission.update({ where: { id: submissionId }, data: { score: null, gradedAt: at(3) } })
    expect(await notify()).toBe(0)
    await db.assignmentSubmission.update({ where: { id: submissionId }, data: { gradedAt: null, submittedAt: beforeCutoff } })
    expect(await notify()).toBe(0) // Before threshold: must not notify.
    await db.assignmentSubmission.update({ where: { id: submissionId }, data: { submittedAt: at(4) } })
    expect(await notify()).toBe(0) // Exact threshold boundary: must require strictly more than configured days.
    await db.assignmentSubmission.update({ where: { id: submissionId }, data: { submittedAt: pastCutoff } })
    await expect(db.$transaction(async tx => {
      await recordAssignmentGradingNotice(tx, submissionId, now, at(4))
      throw Error('synthetic rollback')
    })).rejects.toThrow('synthetic rollback')
    expect(await db.notificationOutbox.count({ where: outbox })).toBe(0)
    expect(await recipients()).toEqual([])

    const results = await Promise.all([notify(), notify()])
    expect(results.filter(n => n === 0)).toHaveLength(1)
    expect(await recipients()).toEqual([admin, supervisor].sort())
    const saved = await db.notificationOutbox.findMany({ where: outbox })
    expect(saved.every(row => row.status === 'SENT' && row.emailStatus === 'SKIPPED' && row.sentAt?.getTime() === now.getTime())).toBe(true)
    expect(JSON.stringify(saved)).not.toContain('CONFIDENTIAL FIXTURE')
    expect(await notify()).toBe(0)

    // Submission upsert reuses its id; the new submission time starts another
    // episode. Explicitly removing the grader must not notify the older one.
    await db.assignmentSubmission.update({ where: { id: submissionId }, data: { submittedAt: at(5) } })
    await db.admissionApplication.update({ where: { id: currentAdmission }, data: { supervisorId: null } })
    expect(await notify(at(8), at(6))).toBeGreaterThanOrEqual(1)
    expect(await recipients()).toEqual([admin, admin, supervisor].sort())
    expect(await notify(at(8), at(6))).toBe(0)

    await db.assignmentSubmission.update({ where: { id: submissionId }, data: { submittedAt: new Date(at(6).getTime() - 1) } })
    await db.learningCohortMember.update({
      where: { cohortId_enrollmentId: { cohortId, enrollmentId } }, data: { releasedAt: at(7) },
    })
    expect(await notify(at(8), at(6))).toBe(0)
    await db.enrollment.update({
      where: { id: enrollmentId }, data: { studyMode: 'AI_SELF_STUDY', createdAt: at(2) },
    })
    expect(await notify(at(8), at(6))).toBe(0) // A released cohort does not become direct study.
  } finally {
    await db.notification.deleteMany({ where: visible })
    await db.notificationOutbox.deleteMany({ where: outbox })
    await db.assignmentSubmission.deleteMany({ where: { id: submissionId } })
    await db.programAssignment.deleteMany({ where: { id: tag } })
    await db.admissionApplication.deleteMany({ where: { id: { in: [olderAdmission, currentAdmission, cross] } } })
    await db.learningCohortSupervision.deleteMany({ where: { cohortId } })
    await db.learningCohortLecturerAssignment.deleteMany({ where: { cohortId } })
    await db.learningCohortMember.deleteMany({ where: { enrollmentId } })
    await db.learningCohort.deleteMany({ where: { id: { in: [cohortId, moved] } } })
    await db.enrollment.deleteMany({ where: { id: enrollmentId } })
    await db.program.deleteMany({ where: { id: { in: [programId, otherProgramId] } } })
    await db.user.deleteMany({ where: { id: { in: ids } } })
    await db.$disconnect()
  }
})
