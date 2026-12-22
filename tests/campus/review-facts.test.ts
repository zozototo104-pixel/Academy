import { expect, test } from 'bun:test'

test('campus review facts scope strictly by role, strip private rationale text, and distinguish errors from empty records', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'

    let actor: any = { id: 'stu-1', email: 'stu@example.test', status: 'ACTIVE', role: 'STUDENT', emailVerifiedAt: new Date() }
    let failDb = false
    let dbCalls = 0

    mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor }))
    mock.module('@/lib/supervisor-appeal-scope', () => ({
      supervisorAppealScope: async () => ({ OR: [{ userId: 'stu-1', programId: 'prog-1' }] }),
    }))
    mock.module('@/lib/db', () => ({
      db: {
        reopenAppeal: {
          findMany: async () => {
            dbCalls++
            if (failDb) throw new Error('private db failure')
            return [{ semester: 1, status: 'PENDING', decisionDeadline: new Date('2026-12-30T00:00:00Z') }]
          },
          count: async () => { dbCalls++; return 3 },
        },
        examAttempt: {
          count: async (args: any) => { dbCalls++; return args.where.appealStatus === 'PENDING' ? 2 : 1 },
        },
        programExamAttempt: {
          count: async (args: any) => { dbCalls++; return args.where.appealStatus === 'PENDING' ? 1 : 2 },
        },
        programExtensionRequest: {
          findMany: async () => {
            dbCalls++
            return [{ semester: 1, status: 'APPROVED', requestedDays: 30, grantedDays: 15, validUntil: new Date('2027-01-15T00:00:00Z') }]
          },
          count: async () => { dbCalls++; return 4 },
        },
        paymentProof: {
          count: async (args: any) => { dbCalls++; return args.where.status === 'PENDING' ? 1 : 0 },
        },
        learningCohortRefundRequest: { count: async () => { dbCalls++; return 2 } },
        tuitionInstallmentAppeal: { count: async () => { dbCalls++; return 5 } },
        humanHandoffRequest: { count: async () => { dbCalls++; return 6 } },
        thesisSubmission: { count: async () => { dbCalls++; return 2 } },
        campusDirectorBooking: { count: async () => { dbCalls++; return 1 } },
        campusDirectorRecommendation: {
          count: async (args: any) => {
            dbCalls++
            const filter=args.where.status
            return filter === 'PENDING' ? 1 :
              ['APPROVED_NOT_EXECUTED','EXECUTED','REJECTED'].filter(status=>filter.in?.includes(status)).length
          },
        },
      },
    }))

    const { readCampusReviewFacts } = await import('./src/lib/campus-review-facts.ts')

    // Student sees only own review statuses with zero rationale/reason text.
    const stu = await readCampusReviewFacts('prog-1')
    assert.equal(stu.status, 'ok')
    assert.equal(stu.role, 'STUDENT')
    assert.equal(stu.scope, 'program')
    assert.equal(stu.reviews.reopenAppeals.length, 1)
    assert.equal(stu.reviews.unitGradeReviewsPending, 2)
    assert.equal(stu.reviews.finalGradeReviewsReviewed, 2)
    assert.equal(stu.reviews.extensionRequests[0].grantedDays, 15)
    assert.equal(stu.reviews.paymentProofsPending, 1)
    assert.equal(stu.reviews.directorBookingsActive, 1)
    assert.equal(stu.reviews.directorRecommendationsPending, 1)
    assert.equal(stu.reviews.directorRecommendationsDecided, 3)
    for (const forbidden of ['reason', 'decisionNote', 'adminNote', 'rationale', 'stu@example.test']) {
      assert.ok(!JSON.stringify(stu).includes(forbidden), 'leaked: ' + forbidden)
    }

    // Supervisor sees assigned counts + own director bookings.
    actor = { id: 'sup-1', email: 'sup@example.test', status: 'ACTIVE', role: 'SUPERVISOR', emailVerifiedAt: new Date() }
    const sup = await readCampusReviewFacts('prog-1')
    assert.equal(sup.status, 'ok')
    assert.equal(sup.role, 'SUPERVISOR')
    assert.deepEqual(sup.counts, {
      pendingReopenAppeals: 3,
      pendingUnitGradeReviews: 2,
      pendingFinalGradeReviews: 1,
      submittedTheses: 2,
      directorBookingsActive: 1,
    })
    assert.deepEqual(await readCampusReviewFacts('prog-unassigned'), { status: 'not_accessible' })

    // Admin sees aggregate platform queue counts.
    actor = { id: 'adm-1', email: 'adm@example.test', status: 'ACTIVE', role: 'ADMIN', emailVerifiedAt: new Date() }
    const adm = await readCampusReviewFacts()
    assert.equal(adm.status, 'ok')
    assert.equal(adm.role, 'ADMIN')
    assert.equal(adm.scope, 'platform')
    assert.deepEqual(adm.counts, {
      reopenAppeals: 3,
      unitGradeReviews: 2,
      finalGradeReviews: 1,
      extensionRequests: 4,
      paymentProofs: 1,
      refundRequests: 2,
      installmentAppeals: 5,
      campusTickets: 6,
      directorRecommendations: 1,
    })

    // Denied roles perform zero DB queries.
    const callsBefore = dbCalls
    for (const denied of [
      null,
      { id: 'v1', email: 'v@example.test', status: 'ACTIVE', role: 'VISITOR', emailVerifiedAt: new Date() },
      { id: 's2', email: 's2@example.test', status: 'ACTIVE', role: 'STUDENT', emailVerifiedAt: null },
      { id: 's3', email: 's3@example.test', status: 'DISABLED', role: 'STUDENT', emailVerifiedAt: new Date() },
    ]) {
      actor = denied
      assert.deepEqual(await readCampusReviewFacts(), { status: 'not_accessible' })
    }
    assert.equal(dbCalls, callsBefore)

    // Invalid programId fails closed.
    actor = { id: 'stu-1', email: 'stu@example.test', status: 'ACTIVE', role: 'STUDENT', emailVerifiedAt: new Date() }
    assert.deepEqual(await readCampusReviewFacts('bad/id'), { status: 'not_accessible' })

    // DB failure returns unavailable.
    failDb = true
    assert.deepEqual(await readCampusReviewFacts(), { status: 'unavailable' })
  `], { cwd: process.cwd(), stderr: 'pipe' })
  expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: '' })
})
