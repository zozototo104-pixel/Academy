import { expect, test } from 'bun:test'
import { assignmentGradingCutoff } from '@/lib/learning-assignment-grading-notices'
import {
  isExamGradingOverdue,
  recordProgramExamGradingNotice,
  recordUnitExamGradingNotice,
} from '@/lib/learning-exam-grading-notices'

const now = new Date('2026-12-10T10:00:00Z')
const at = (day: number) => new Date(`2026-12-${String(day).padStart(2, '0')}T10:00:00Z`)

test('exam grading overdue check requires strictly more than 7 days from submittedAt', () => {
  const cutoff = assignmentGradingCutoff('7', now)!
  expect(cutoff).toEqual(new Date('2026-12-03T10:00:00Z'))
  expect(isExamGradingOverdue(null, cutoff)).toBe(false)
  expect(isExamGradingOverdue(undefined, cutoff)).toBe(false)
  expect(isExamGradingOverdue(new Date(cutoff.getTime() + 1), cutoff)).toBe(false)
  expect(isExamGradingOverdue(cutoff, cutoff)).toBe(false)
  expect(isExamGradingOverdue(new Date(cutoff.getTime() - 1), cutoff)).toBe(true)
})

const databaseUrl = process.env.FLEXIBLE_LEARNING_TEST_DB
const pgTest = databaseUrl ? test : test.skip

pgTest('unit and program exam grading follow-up notices enforce >7d submittedAt, scope, graded exclusion, and idempotency', async () => {
  const url = new URL(databaseUrl!)
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/flexible_ci') throw Error('Dedicated local flexible_ci database required')
  const { PrismaClient } = await import('@prisma/client')
  const db = new PrismaClient({ datasources: { db: { url: url.href } } })
  const tag = 'exam-grading-' + crypto.randomUUID().slice(0, 12)
  const student = tag + '-student', testStudent = tag + '-test-student'
  const admin = tag + '-admin', inactiveAdmin = tag + '-inactive-admin', testAdmin = tag + '-test-admin'
  const supervisor = tag + '-sup', oldSupervisor = tag + '-old-sup'
  const lecturer = tag + '-lec', planSupervisor = tag + '-plan-sup', otherSup = tag + '-other-sup'
  const ids = [student, testStudent, admin, inactiveAdmin, testAdmin, supervisor, oldSupervisor, lecturer, planSupervisor, otherSup]
  const programId = tag + '-prog', otherProgramId = tag + '-other-prog'
  const cohortId = tag + '-coh', movedCohortId = tag + '-coh-moved'
  const enrollmentId = tag + '-enr', testEnrollmentId = tag + '-test-enr'
  const unitId = tag + '-unit', unitExamId = tag + '-uexam', programExamId = tag + '-pexam'
  const unitAttemptId = tag + '-uatt', programAttemptId = tag + '-patt'
  const testUnitAttemptId = tag + '-test-uatt'
  const olderAdmission = tag + '-adm-old', currentAdmission = tag + '-adm-cur', otherAdmission = tag + '-adm-other'
  const cutoff = assignmentGradingCutoff('7', now)! // 2026-12-03T10:00:00Z
  const pastCutoff = new Date(cutoff.getTime() - 1)
  const beforeCutoff = new Date(cutoff.getTime() + 1)

  const outboxWhere = {
    OR: [
      { idempotencyKey: { startsWith: `learning-exam-grading:unit:${unitAttemptId}:` } },
      { idempotencyKey: { startsWith: `learning-exam-grading:program:${programAttemptId}:` } },
      { idempotencyKey: { startsWith: `learning-exam-grading:unit:${testUnitAttemptId}:` } },
    ],
  }
  const visible = { body: { contains: tag }, type: 'LEARNING_EXAM_GRADING_OVERDUE' }
  const notifyUnit = (scanAt = now, c = cutoff) => db.$transaction(tx => recordUnitExamGradingNotice(tx, unitAttemptId, scanAt, c))
  const notifyProgram = (scanAt = now, c = cutoff) => db.$transaction(tx => recordProgramExamGradingNotice(tx, programAttemptId, scanAt, c))
  const recipients = async () => (await db.notification.findMany({
    where: { ...visible, userId: { in: ids } }, select: { userId: true }, orderBy: { userId: 'asc' },
  })).map(n => n.userId)
  const appBase = {
    userId: student, fullName: 'CONFIDENTIAL EXAM FIXTURE', email: student + '@example.test',
    phone: 'synthetic', country: 'fixture', education: 'HIGH_SCHOOL', program: tag,
    status: 'SUPERVISOR_ASSIGNED',
  }

  try {
    await db.user.createMany({ data: ids.map(id => ({
      id,
      email: (id === testAdmin || id === testStudent) ? id + '@aact.test' : id + '@example.test',
      name: id === student ? appBase.fullName : 'QA',
      role: (id === student || id === testStudent) ? 'STUDENT' : [admin, inactiveAdmin, testAdmin].includes(id) ? 'ADMIN' : 'SUPERVISOR',
      status: id === inactiveAdmin ? 'SUSPENDED' : 'ACTIVE',
      password: 'test-only',
    })) })
    await db.program.createMany({ data: [programId, otherProgramId].map(id => ({
      id, slug: id, titleAr: id, description: 'QA exam grading alerts', category: 'DIPLOMA', active: true,
    })) })
    await db.programLearningPlan.create({ data: {
      programId, supervisorId: planSupervisor, status: 'APPROVED', approvedAt: at(1), teachingMode: 'HUMAN_LED',
    } })
    await db.learningCohort.createMany({ data: [cohortId, movedCohortId].map(id => ({
      id, programId, title: id, planRevision: 1, startPolicy: 'IMMEDIATE', status: 'SCHEDULE_APPROVED',
      scheduledStartAt: at(1), activatedAt: at(1),
    })) })
    await db.learningCohortLecturerAssignment.create({ data: { cohortId, lecturerId: lecturer, active: true } })
    await db.learningCohortSupervision.create({ data: { cohortId, supervisorId: oldSupervisor } })
    await db.enrollment.createMany({ data: [
      { id: enrollmentId, userId: student, programId },
      { id: testEnrollmentId, userId: testStudent, programId },
    ] })
    await db.learningCohortMember.create({ data: { cohortId, enrollmentId: testEnrollmentId, createdAt: at(1) } })
    await db.admissionApplication.createMany({ data: [
      { ...appBase, id: olderAdmission, reference: olderAdmission, programId, createdAt: at(1), supervisorId: oldSupervisor },
      { ...appBase, id: currentAdmission, reference: currentAdmission, programId, createdAt: at(2), supervisorId: supervisor },
      { ...appBase, id: otherAdmission, reference: otherAdmission, programId: otherProgramId, createdAt: at(3), supervisorId: otherSup },
    ] })
    await db.unit.create({ data: {
      id: unitId, programId, order: 1, title: 'QA Unit 1', content: '[]', status: 'APPROVED',
    } })
    await db.exam.create({ data: { id: unitExamId, unitId, title: 'QA Unit Exam', status: 'READY' } })
    await db.programExam.create({ data: { id: programExamId, programId, title: 'QA Program Exam', status: 'READY' } })
    await db.examAttempt.createMany({ data: [
      { id: unitAttemptId, userId: student, examId: unitExamId, status: 'NEEDS_REVIEW', submittedAt: pastCutoff },
      { id: testUnitAttemptId, userId: testStudent, examId: unitExamId, status: 'NEEDS_REVIEW', submittedAt: pastCutoff },
    ] })
    await db.programExamAttempt.create({ data: {
      id: programAttemptId, userId: student, examId: programExamId, status: 'NEEDS_REVIEW',
      createdAt: at(1), submittedAt: null,
    } })

    // No cohort membership yet -> neither unit nor program attempt notifies.
    expect(await notifyUnit()).toBe(0)
    await db.programExamAttempt.update({ where: { id: programAttemptId }, data: { submittedAt: pastCutoff } })
    expect(await notifyProgram()).toBe(0)

    await expect(db.$transaction(async tx => {
      await tx.enrollment.update({
        where: { id: enrollmentId }, data: { studyMode: 'AI_SELF_STUDY', createdAt: at(1) },
      })
      expect(await recordUnitExamGradingNotice(tx, unitAttemptId, now, cutoff)).toBe(2)
      expect(await recordProgramExamGradingNotice(tx, programAttemptId, now, cutoff)).toBe(2)
      expect(await recordUnitExamGradingNotice(tx, unitAttemptId, now, cutoff)).toBe(0)
      expect(await recordProgramExamGradingNotice(tx, programAttemptId, now, cutoff)).toBe(0)
      const delivered = await tx.notification.findMany({
        where: { ...visible, userId: { in: ids } }, select: { userId: true },
      })
      expect(delivered.map(n => n.userId).sort()).toEqual([admin, admin, supervisor, supervisor].sort())
      throw Error('replay direct exam fixture')
    })).rejects.toThrow('replay direct exam fixture')

    // Add cohort membership valid at submission time.
    await db.learningCohortMember.create({ data: { cohortId, enrollmentId, createdAt: at(1) } })

    // @aact.test student is always skipped.
    expect(await db.$transaction(tx => recordUnitExamGradingNotice(tx, testUnitAttemptId, now, cutoff))).toBe(0)

    // Program attempt with null submittedAt must NOT fall back to createdAt.
    await db.programExamAttempt.update({ where: { id: programAttemptId }, data: { submittedAt: null } })
    expect(await notifyProgram()).toBe(0)

    // Strict > 7 days boundary on submittedAt for both unit and program attempts.
    await db.examAttempt.update({ where: { id: unitAttemptId }, data: { submittedAt: beforeCutoff } })
    await db.programExamAttempt.update({ where: { id: programAttemptId }, data: { submittedAt: beforeCutoff } })
    expect(await notifyUnit()).toBe(0)
    expect(await notifyProgram()).toBe(0)

    await db.examAttempt.update({ where: { id: unitAttemptId }, data: { submittedAt: cutoff } })
    await db.programExamAttempt.update({ where: { id: programAttemptId }, data: { submittedAt: cutoff } })
    expect(await notifyUnit()).toBe(0)
    expect(await notifyProgram()).toBe(0)

    // Already graded or reviewed attempts are excluded.
    await db.examAttempt.update({ where: { id: unitAttemptId }, data: { submittedAt: pastCutoff, status: 'GRADED' } })
    expect(await notifyUnit()).toBe(0)
    await db.examAttempt.update({ where: { id: unitAttemptId }, data: { status: 'NEEDS_REVIEW', score: 85 } })
    expect(await notifyUnit()).toBe(0)
    await db.examAttempt.update({ where: { id: unitAttemptId }, data: { score: null, reviewedAt: at(4) } })
    expect(await notifyUnit()).toBe(0)
    await db.examAttempt.update({ where: { id: unitAttemptId }, data: { reviewedAt: null } })

    await db.programExamAttempt.update({ where: { id: programAttemptId }, data: { submittedAt: pastCutoff, status: 'GRADED' } })
    expect(await notifyProgram()).toBe(0)
    await db.programExamAttempt.update({ where: { id: programAttemptId }, data: { status: 'NEEDS_REVIEW', finalScore: 75 } })
    expect(await notifyProgram()).toBe(0)
    await db.programExamAttempt.update({ where: { id: programAttemptId }, data: { finalScore: null, reviewedAt: at(4) } })
    expect(await notifyProgram()).toBe(0)
    await db.programExamAttempt.update({ where: { id: programAttemptId }, data: { reviewedAt: null } })

    // Changing exam status away from READY after submission does not hide overdue ungraded attempts.
    await db.exam.update({ where: { id: unitExamId }, data: { status: 'DRAFT' } })
    await db.programExam.update({ where: { id: programExamId }, data: { status: 'REVIEW' } })

    // Concurrent calls for unit exam attempt deliver once to active admin + current supervisor only.
    const unitResults = await Promise.all([notifyUnit(), notifyUnit()])
    expect(unitResults.filter(n => n === 0)).toHaveLength(1)
    expect(await recipients()).toEqual([admin, supervisor].sort())
    // Re-running unit exam scan is strictly idempotent.
    expect(await notifyUnit()).toBe(0)

    // Program exam attempt delivers independently to active admin + current supervisor only.
    const programResults = await Promise.all([notifyProgram(), notifyProgram()])
    expect(programResults.filter(n => n === 0)).toHaveLength(1)
    expect(await recipients()).toEqual([admin, admin, supervisor, supervisor].sort())
    // Re-running program exam scan is strictly idempotent.
    expect(await notifyProgram()).toBe(0)

    const savedOutbox = await db.notificationOutbox.findMany({ where: outboxWhere })
    expect(savedOutbox.length).toBeGreaterThanOrEqual(4)
    expect(savedOutbox.every(row =>
      row.status === 'SENT'
      && row.emailStatus === 'SKIPPED'
      && row.sentAt?.getTime() === now.getTime(),
    )).toBe(true)
    expect(JSON.stringify(savedOutbox)).not.toContain('CONFIDENTIAL EXAM FIXTURE')
    expect(savedOutbox.some(row => row.recipientUserId === testAdmin)).toBe(false)
    expect(savedOutbox.some(row => row.recipientUserId === oldSupervisor)).toBe(false)
    expect(savedOutbox.some(row => row.recipientUserId === lecturer)).toBe(false)
    expect(savedOutbox.some(row => row.recipientUserId === planSupervisor)).toBe(false)
    expect(savedOutbox.some(row => row.recipientUserId === otherSup)).toBe(false)

    // Removing the current supervisor on the latest admission must NOT notify the older supervisor.
    await db.admissionApplication.update({ where: { id: currentAdmission }, data: { supervisorId: null } })
    const laterNow = at(15)
    const laterCutoff = assignmentGradingCutoff('7', laterNow)! // 2026-12-08
    await db.examAttempt.update({ where: { id: unitAttemptId }, data: { submittedAt: new Date(laterCutoff.getTime() - 1) } })
    expect(await notifyUnit(laterNow, laterCutoff)).toBeGreaterThanOrEqual(1)
    expect(await recipients()).toEqual([admin, admin, admin, supervisor, supervisor].sort())
    expect(await notifyUnit(laterNow, laterCutoff)).toBe(0)
  } finally {
    await db.notification.deleteMany({ where: visible })
    await db.notificationOutbox.deleteMany({ where: outboxWhere })
    await db.examAttempt.deleteMany({ where: { id: { in: [unitAttemptId, testUnitAttemptId] } } })
    await db.programExamAttempt.deleteMany({ where: { id: programAttemptId } })
    await db.exam.deleteMany({ where: { id: unitExamId } })
    await db.unit.deleteMany({ where: { id: unitId } })
    await db.programExam.deleteMany({ where: { id: programExamId } })
    await db.admissionApplication.deleteMany({ where: { id: { in: [olderAdmission, currentAdmission, otherAdmission] } } })
    await db.learningCohortSupervision.deleteMany({ where: { cohortId } })
    await db.learningCohortLecturerAssignment.deleteMany({ where: { cohortId } })
    await db.learningCohortMember.deleteMany({ where: { enrollmentId: { in: [enrollmentId, testEnrollmentId] } } })
    await db.learningCohort.deleteMany({ where: { id: { in: [cohortId, movedCohortId] } } })
    await db.enrollment.deleteMany({ where: { id: { in: [enrollmentId, testEnrollmentId] } } })
    await db.program.deleteMany({ where: { id: { in: [programId, otherProgramId] } } })
    await db.user.deleteMany({ where: { id: { in: ids } } })
    await db.$disconnect()
  }
})
