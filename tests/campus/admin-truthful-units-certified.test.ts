import { expect, test } from 'bun:test'
import { adminCountLabels } from '@/lib/campus-admin-fields'

test('admin counter labels name the record actually counted', () => {
  // Applications, not individual documents; invoices, not waivers;
  // submissions and appeals, not researches or reviews; visit-room
  // presence, not the whole campus; graduated enrollment classification,
  // not distinct people.
  expect(adminCountLabels.documentsNeedReplacement).toContain('طلب التحاق')
  expect(adminCountLabels.documentsNeedReplacement).not.toContain('وثيقة تحتاج')
  expect(adminCountLabels.verifiedWaiversPendingApproval).toContain('فاتورة بإعفاء')
  expect(adminCountLabels.activeThesisSubmissions).toContain('تسليم بحث تخرج')
  expect(adminCountLabels.pendingResearchSubmissions).toContain('تسليم بحث علمي')
  expect(adminCountLabels.pendingUnitGradeReviews).toContain('اعتراض درجة وحدة')
  expect(adminCountLabels.pendingFinalGradeReviews).toContain('اعتراض نتيجة فصل')
  expect(adminCountLabels.activeCampusVisitors).toContain('غرفة الزيارة')
  expect(adminCountLabels.graduatedEnrollments).toContain('مصنّف خريجًا')
  expect(adminCountLabels.unassignedHumanAdmissions).toContain('بإشراف بشري أو مختلط')
  expect(adminCountLabels.openCampusTickets).toContain('غير مغلقة')
})

test('replacement applications are counted from their official status and historical CERTIFIED research reads from the record', () => {
  const child = Bun.spawnSync([process.execPath, '-e', String.raw`
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'

    let actor = { id: 'student-a', role: 'STUDENT', status: 'ACTIVE',
      email: 'A@EXAMPLE.TEST', emailVerifiedAt: new Date() }
    let admin = false
    let enrollments = [], candidates = [], admissionFirst = null
    let submissions = [], certifiedApps = [], rules = true
    const programme = { titleAr: 'Official programme', category: 'DIPLOMA', slug: 'test' }
    const enrollment = status => ({ id: 'enr-1', programId: 'p1', status, program: programme })

    mock.module('@/lib/auth', () => ({ getCurrentUser: async () =>
      admin ? { id: 'adm-1', role: 'ADMIN', status: 'ACTIVE' } : actor }))
    mock.module('@/lib/admission-stats', () => ({
      pendingAdmissionStatuses: ['PENDING', 'AWAITING_FEE', 'UNDER_REVIEW'],
      isStudyAdmission: row => row.programRef?.category !== 'SERVICE',
    }))
    mock.module('@/lib/rules-snapshot', () => ({
      readEnrollmentSnapshot: async () => rules,
      graduationResearchRequirement: value => value,
    }))
    mock.module('@/lib/db', () => ({ db: {
      enrollment: { count: async ({where}) => {
        assert.deepEqual(where,{OR:[{status:'CERTIFIED'},{status:'COMPLETED',certificateNo:{not:null},NOT:{certificateNo:''}}]})
        return 2
      }, findMany: async ({ where }) => enrollments.filter(row =>
        where.status.in.includes(row.status) &&
        (!where.programId || where.programId === row.programId) &&
        (!where.id || where.id.in.includes(row.id))) },
      admissionApplication: {
        findMany: async ({ where }) => {
          if (where.status === 'CERTIFIED')
            return certifiedApps.filter(app =>
              (!where.programId || where.programId === app.programId) &&
              (!where.id || where.id.in.includes(app.id)))
          if (where.status && Array.isArray(where.status.in)) {
            const rows = [
              { status: 'UNDER_REVIEW', programRef: programme },
              { status: 'AWAITING_FEE', programRef: programme },
              { status: 'DOCUMENTS_NEED_REPLACEMENT', programRef: programme },
              { status: 'DOCUMENTS_NEED_REPLACEMENT', programRef: { slug: 'svc', category: 'SERVICE' } },
            ]
            return rows.filter(row => where.status.in.includes(row.status))
          }
          return candidates
        },
        findFirst: async () => admissionFirst,
      },
      thesisSubmission: { findMany: async () => submissions },
    } }))

    const { readCampusAdminFields } = await import('./src/lib/campus-admin-facts.ts')
    admin = true
    const counts = await readCampusAdminFields(['pendingAdmissions', 'documentsNeedReplacement'])
    // Two pending study applications; the replacement application is a
    // separate unit and is not folded into pending, nor counted as zero
    // just because its status is outside the pending set.
    assert.deepEqual(counts, { status: 'ok',
      counts: { pendingAdmissions: 2, documentsNeedReplacement: 1 } })
    assert.deepEqual(await readCampusAdminFields(['graduatedEnrollments']),{status:'ok',counts:{graduatedEnrollments:2}})
    assert.deepEqual(await readCampusAdminFields(['documentsNeedReplacement']),{status:'ok',counts:{documentsNeedReplacement:1}})
    admin = false

    const { readCampusThesisFacts } = await import('./src/lib/campus-thesis-facts.ts')
    const reset = () => { enrollments = []; candidates = []; admissionFirst = null
      submissions = []; certifiedApps = []; rules = true }

    // Both records CERTIFIED, bound submission approved: official state
    // with its source and stage, not an inference from the stage alone.
    reset(); enrollments = [enrollment('CERTIFIED')]
    candidates = [{ id: 'adm-app-1' }]
    admissionFirst = { id: 'adm-app-1', status: 'CERTIFIED' }
    submissions = [{ status: 'RESULT_APPROVED' }]
    let read = await readCampusThesisFacts('p1')
    assert.deepEqual(read.research, [{ programTitle: 'Official programme',
      state: 'CERTIFIED', certifiedSource: 'both', stage: 'RESULT_APPROVED' }])

    // Admission CERTIFIED with no bound submission and unverified rules:
    // the issued-certificate record stands, never NO_BOUND/UNVERIFIED.
    reset(); enrollments = [enrollment('COMPLETED')]; rules = null
    candidates = [{ id: 'adm-app-1' }]
    admissionFirst = { id: 'adm-app-1', status: 'CERTIFIED' }
    read = await readCampusThesisFacts('p1')
    assert.deepEqual(read.research, [{ programTitle: 'Official programme',
      state: 'CERTIFIED', certifiedSource: 'admission' }])

    // Historical CERTIFIED admission with no linked enrollment surfaces
    // as an admission record, in programme and account scope alike.
    reset()
    certifiedApps = [{ id: 'adm-app-9', programId: 'p1', program: 'Official programme',
      programRef: programme }]
    read = await readCampusThesisFacts('p1')
    assert.deepEqual(read.research, [{ programTitle: 'Official programme',
      state: 'CERTIFIED', certifiedSource: 'admission' }])
    read = await readCampusThesisFacts()
    assert.equal(read.research[0].state, 'CERTIFIED')
    // A bound account scope that does not contain the admission hides it.
    const bound = { actorId: 'student-a', role: 'STUDENT', kind: 'account',
      admissionIds: ['other'], enrollmentIds: [] }
    read = await readCampusThesisFacts(undefined, bound)
    assert.deepEqual(read.research, [])

    // CERTIFIED enrollment with no admission candidate is still the
    // student's graduated record.
    reset(); enrollments = [enrollment('CERTIFIED')]
    read = await readCampusThesisFacts('p1')
    assert.deepEqual(read.research, [{ programTitle: 'Official programme',
      state: 'CERTIFIED', certifiedSource: 'enrollment' }])

    // Ambiguous admissions are never resolved by picking the certified
    // one, and the represented programme is not repeated as historical.
    reset(); enrollments = [enrollment('ACTIVE')]
    candidates = [{ id: 'adm-app-1' }, { id: 'adm-app-2' }]
    certifiedApps = [{ id: 'adm-app-2', programId: 'p1', program: 'Official programme',
      programRef: programme }]
    read = await readCampusThesisFacts('p1')
    assert.deepEqual(read.research, [{ programTitle: 'Official programme',
      state: 'AMBIGUOUS_REGISTRATION' }])

    // Non-certified behaviour is unchanged.
    reset(); enrollments = [enrollment('ACTIVE')]
    candidates = [{ id: 'adm-app-1' }]
    admissionFirst = { id: 'adm-app-1', status: 'UNDER_REVIEW' }
    read = await readCampusThesisFacts('p1')
    assert.deepEqual(read.research, [{ programTitle: 'Official programme',
      state: 'NO_BOUND_SUBMISSION' }])

    const { thesisFactsToTypedFacts, adminTransactionsToTypedFacts } =
      await import('./src/lib/campus-agent.ts')
    const thesisPlan = { excluded: [], tools: [{ name: 'thesis.status' }] }
    const certifiedFact = thesisFactsToTypedFacts({ status: 'ok', scope: 'program',
      truncated: false, research: [{ programTitle: 'Official programme',
        state: 'CERTIFIED', certifiedSource: 'both', stage: 'RESULT_APPROVED' }] },
      thesisPlan)[0].value
    assert.match(certifiedFact, /مُصدَّق \(CERTIFIED\)/)
    assert.match(certifiedFact, /نتيجة بحث التخرج معتمدة/)
    const admissionFact = thesisFactsToTypedFacts({ status: 'ok', scope: 'program',
      truncated: false, research: [{ programTitle: 'Official programme',
        state: 'CERTIFIED', certifiedSource: 'admission' }] }, thesisPlan)[0].value
    assert.match(admissionFact, /حالة الطلب لا تسجيل دراسي/)

    const adminPlan = { excluded: [], tools: [{ name: 'admin.transactions' }] }
    const values = adminTransactionsToTypedFacts({ status: 'ok', counts: {
      activeCampusVisitors: 1, activeStudents: 2, activeSupervisors: 3,
      openPrograms: 4, graduatedEnrollments: 5, pendingAdmissions: 6,
      documentsNeedReplacement: 7, unassignedHumanAdmissions: 8,
      collectingCohorts: 9, submittedLearningPlans: 10, unpaidInvoices: 11,
      pendingPaymentProofs: 12, verifiedWaiversPendingApproval: 13,
      pendingRefundRequests: 14, pendingInstallmentAppeals: 15,
      pendingExtensionRequests: 16, pendingReopenAppeals: 17,
      pendingUnitGradeReviews: 18, pendingFinalGradeReviews: 19,
      activeThesisSubmissions: 20, pendingResearchSubmissions: 21,
      openCampusTickets: 22, activeDirectorBookings: 23,
      pendingDirectorRecommendations: 24 } }, adminPlan).map(fact => fact.value).join(' ')
    assert.match(values, /7 طلب التحاق مطلوب استبدال مستنداته/)
    assert.match(values, /5 تسجيل مصنّف خريجًا/)
    assert.match(values, /1 حاضر في غرفة الزيارة بالمقر/)
    assert.match(values, /20 تسليم بحث تخرج/)
    assert.doesNotMatch(values, /وثيقة تحتاج|بحث تخرج نشط|طلب بشري|حاضر في المقر،/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  expect({ exit: child.exitCode, error: child.stderr.toString() })
    .toEqual({ exit: 0, error: '' })
})
