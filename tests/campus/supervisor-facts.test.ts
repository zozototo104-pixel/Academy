import { expect, test } from 'bun:test'

test('campus supervisor facts scope strictly to assigned students, block unauthorized roles, and never return zeros on DB failure', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'

    let actor: any = { id: 'sup-1', status: 'ACTIVE', role: 'SUPERVISOR' }
    let pairs: { userId: string; programId: string }[] = [{ userId: 'stu-1', programId: 'prog-1' }]
    let failDb = false
    let dbCalls = 0

    mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor }))
    mock.module('@/lib/supervisor-appeal-scope', () => ({
      supervisorAppealScope: async () => (pairs.length ? { OR: pairs } : null),
    }))
    mock.module('@/lib/lectures/config', () => ({
      isLecturesEnabledForProgram: (pid: string) => pid === 'prog-1',
    }))
    mock.module('@/lib/db', () => ({
      db: {
        lectureSession: {
          findMany: async () => {
            dbCalls++
            if (failDb) throw new Error('private db failure')
            return [
              {
                title: 'محاضرة مباشرة 1',
                startsAt: new Date('2026-12-22T10:00:00Z'),
                endsAt: new Date('2026-12-22T11:00:00Z'),
                status: 'SCHEDULED',
                series: { programId: 'prog-1' },
              },
              {
                title: 'محاضرة لبرنامج معطّل',
                startsAt: new Date('2026-12-22T12:00:00Z'),
                endsAt: new Date('2026-12-22T13:00:00Z'),
                status: 'SCHEDULED',
                series: { programId: 'prog-disabled' },
              },
            ]
          },
        },
        campusOfficeLine: { count: async () => { dbCalls++; return 2 } },
        enrollment: {
          findMany: async (args: any) => {
            dbCalls++
            assert.deepEqual(args.where.OR, pairs)
            if (failDb) throw new Error('private db failure')
            return [
              {
                userId: 'stu-1',
                programId: 'prog-1',
                status: 'ACTIVE',
                createdAt: new Date('2026-09-01T00:00:00Z'),
                renewedUntil: null,
                extensionDays: 0,
                certificateNo: null,
                completedUnits: JSON.stringify(['u1', 'u2']),
                durationMonths: null,
                user: { name: 'طالب معيّن' },
                program: { titleAr: 'برنامج الإدارة', durationDays: null, durationMonths: 12, semesterCount: 2, studyPeriodDays: null, semesterDurationDays: null },
              },
            ]
          },
        },
        assignmentSubmission: { count: async () => { dbCalls++; return 3 } },
        examAttempt: { count: async () => { dbCalls++; return 1 } },
        programExamAttempt: { count: async () => { dbCalls++; return 4 } },
        reopenAppeal: { count: async () => { dbCalls++; return 2 } },
        thesisSubmission: {
          findMany: async () => {
            dbCalls++
            return [
              {
                title: 'أطروحة تجريبية',
                status: 'SUBMITTED',
                defenseDate: null,
                user: { name: 'طالب معيّن' },
                admission: { program: 'برنامج الإدارة' },
              },
            ]
          },
          count: async () => { dbCalls++; return 1 },
        },
      },
    }))

    const { readCampusSupervisorFacts } = await import('./src/lib/campus-supervisor-facts.ts')

    // Assigned supervisor sees scoped facts without PII/IDs.
    const ok = await readCampusSupervisorFacts()
    assert.equal(ok.status, 'ok')
    assert.equal(ok.scope, 'account')
    assert.deepEqual(ok.summary, {
      currentStudents: 1,
      currentEnrollments: 1,
      graduatedEnrollments: 0,
      expiredEnrollments: 0,
      pendingAssignments: 3,
      pendingUnitGradeReviews: 1,
      pendingFinalGradeReviews: 4,
      pendingReopenAppeals: 2,
      pendingOfficeRequests: 2,
      assignedTheses: 1,
      upcomingLectures: 1,
    })
    assert.equal(ok.students.length, 1)
    assert.equal(ok.students[0].studentName, 'طالب معيّن')
    assert.equal(ok.students[0].completedUnitsCount, 2)
    assert.equal(ok.lectures.length, 1)
    const serialized = JSON.stringify(ok)
    for (const forbidden of ['stu-1', 'sup-1', 'email', 'phone', 'abstract', 'reviewNote', 'feedback']) {
      assert.ok(!serialized.includes(forbidden), 'leaked: ' + forbidden)
    }

    // Unassigned program or invalid programId fails closed.
    assert.deepEqual(await readCampusSupervisorFacts('prog-other'), { status: 'not_accessible' })
    assert.deepEqual(await readCampusSupervisorFacts('../bad'), { status: 'not_accessible' })

    // Supervisor with zero assigned students still sees own lectures & office requests.
    pairs = []
    const noPairs = await readCampusSupervisorFacts()
    assert.equal(noPairs.status, 'ok')
    assert.equal(noPairs.summary.currentStudents, 0)
    assert.equal(noPairs.summary.upcomingLectures, 1)
    assert.equal(noPairs.summary.pendingOfficeRequests, 2)

    // Non-supervisor roles get not_accessible with 0 DB queries.
    const callsBefore = dbCalls
    for (const denied of [
      null,
      { id: 'u1', status: 'ACTIVE', role: 'STUDENT' },
      { id: 'u2', status: 'ACTIVE', role: 'ADMIN' },
      { id: 'u3', status: 'ACTIVE', role: 'VISITOR' },
      { id: 'u4', status: 'DISABLED', role: 'SUPERVISOR' },
    ]) {
      actor = denied
      assert.deepEqual(await readCampusSupervisorFacts(), { status: 'not_accessible' })
    }
    assert.equal(dbCalls, callsBefore)

    // DB failure returns unavailable (never zeros).
    actor = { id: 'sup-1', status: 'ACTIVE', role: 'SUPERVISOR' }
    pairs = [{ userId: 'stu-1', programId: 'prog-1' }]
    failDb = true
    assert.deepEqual(await readCampusSupervisorFacts(), { status: 'unavailable' })
  `], { cwd: process.cwd(), stderr: 'pipe' })
  expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: '' })
})
