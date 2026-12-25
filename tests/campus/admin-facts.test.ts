import { expect, test } from 'bun:test'

test('campus admin facts return official operational counts for active ADMIN only and fail closed otherwise', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    import assert from 'node:assert/strict'

    let actor: any = { id: 'adm-1', status: 'ACTIVE', role: 'ADMIN' }
    let failDb = false
    let dbCalls = 0

    mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor }))
    // The real pending set: DOCUMENTS_NEED_REPLACEMENT is not in it, so
    // the reader must request it explicitly or count zero forever.
    mock.module('@/lib/admission-stats', () => ({
      pendingAdmissionStatuses: ['PENDING', 'AWAITING_FEE', 'UNDER_REVIEW'],
      isStudyAdmission: (row: any) => row.programRef?.category !== 'SERVICE',
    }))
    mock.module('@/lib/db', () => ({
      db: {
        user: {
          count: async (args: any) => {
            dbCalls++
            if (failDb) throw new Error('private db error')
            return args.where.role === 'STUDENT' ? 42 : 7
          },
        },
        enrollment: { count: async () => { dbCalls++; return 15 } },
        program: { count: async () => { dbCalls++; return 6 } },
        admissionApplication: {
          findMany: async (args: any) => {
            dbCalls++
            const rows = [
              { status: 'UNDER_REVIEW', programRef: { slug: 'p1', category: 'DIPLOMA' } },
              { status: 'DOCUMENTS_NEED_REPLACEMENT', programRef: { slug: 'p2', category: 'MASTER' } },
              { status: 'UNDER_REVIEW', programRef: { slug: 'svc', category: 'SERVICE' } },
            ]
            return rows.filter(row => args.where.status.in.includes(row.status))
          },
          count: async () => { dbCalls++; return 3 },
        },
        payment: {
          count: async (args: any) => {
            dbCalls++
            return args.where.waiverStatus === 'VERIFIED' ? 2 : 11
          },
        },
        paymentProof: { count: async () => { dbCalls++; return 4 } },
        learningCohortRefundRequest: { count: async () => { dbCalls++; return 1 } },
        tuitionInstallmentAppeal: { count: async () => { dbCalls++; return 5 } },
        programExtensionRequest: { count: async () => { dbCalls++; return 3 } },
        reopenAppeal: { count: async () => { dbCalls++; return 8 } },
        examAttempt: { count: async () => { dbCalls++; return 2 } },
        programExamAttempt: { count: async () => { dbCalls++; return 1 } },
        programLearningPlan: { count: async () => { dbCalls++; return 2 } },
        learningCohort: { count: async () => { dbCalls++; return 3 } },
        thesisSubmission: { count: async () => { dbCalls++; return 9 } },
        academicResearchSubmission: { count: async () => { dbCalls++; return 4 } },
        humanHandoffRequest: { count: async () => { dbCalls++; return 6 } },
        campusPresence: { count: async () => { dbCalls++; return 12 } },
        campusDirectorBooking: { count: async () => { dbCalls++; return 2 } },
        campusDirectorRecommendation: { count: async () => { dbCalls++; return 1 } },
      },
    }))

    const { readCampusAdminFacts } = await import('./src/lib/campus-admin-facts.ts')

    const ok = await readCampusAdminFacts()
    assert.equal(ok.status, 'ok')
    assert.deepEqual(ok.counts, {
      activeStudents: 42,
      activeSupervisors: 7,
      graduatedEnrollments: 15,
      openPrograms: 6,
      pendingAdmissions: 1,
      documentsNeedReplacement: 1,
      unassignedHumanAdmissions: 3,
      unpaidInvoices: 11,
      pendingPaymentProofs: 4,
      verifiedWaiversPendingApproval: 2,
      pendingRefundRequests: 1,
      pendingInstallmentAppeals: 5,
      pendingExtensionRequests: 3,
      pendingReopenAppeals: 8,
      pendingUnitGradeReviews: 2,
      pendingFinalGradeReviews: 1,
      submittedLearningPlans: 2,
      collectingCohorts: 3,
      activeThesisSubmissions: 9,
      pendingResearchSubmissions: 4,
      openCampusTickets: 6,
      activeCampusVisitors: 12,
      activeDirectorBookings: 2,
      pendingDirectorRecommendations: 1,
    })

    // Non-admin roles get not_accessible with zero DB queries.
    const callsBefore = dbCalls
    for (const denied of [
      null,
      { id: 'u1', status: 'ACTIVE', role: 'STUDENT' },
      { id: 'u2', status: 'ACTIVE', role: 'SUPERVISOR' },
      { id: 'u3', status: 'ACTIVE', role: 'VISITOR' },
      { id: 'u4', status: 'DISABLED', role: 'ADMIN' },
    ]) {
      actor = denied
      assert.deepEqual(await readCampusAdminFacts(), { status: 'not_accessible' })
    }
    assert.equal(dbCalls, callsBefore)

    // DB failure returns unavailable (never zeros).
    actor = { id: 'adm-1', status: 'ACTIVE', role: 'ADMIN' }
    failDb = true
    assert.deepEqual(await readCampusAdminFacts(), { status: 'unavailable' })
  `], { cwd: process.cwd(), stderr: 'pipe' })
  expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: '' })
})
