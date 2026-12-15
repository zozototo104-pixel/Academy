import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.RESEARCH_TEST_DB || process.env.DATABASE_URL
const isLocalResearchDb = Boolean(url && new URL(url).hostname === '127.0.0.1' && new URL(url).pathname === '/research_ci')
const pgTest = isLocalResearchDb ? test : test.skip

const raw = new PrismaClient({
  datasources: { db: { url: url || 'postgresql://postgres:postgres@127.0.0.1:5432/research_ci?schema=public' } },
})

const tag = 'res-' + crypto.randomUUID().slice(0, 8)
const adminUser = { id: `${tag}-admin`, name: 'Admin QA', email: `${tag}-admin@example.test`, role: 'ADMIN', emailVerifiedAt: new Date() }
const researcherA = { id: `${tag}-res-a`, name: 'د. سارة الباحثة', email: `${tag}-res-a@example.test`, role: 'STUDENT', emailVerifiedAt: new Date() }
const researcherB = { id: `${tag}-res-b`, name: 'د. خالد الباحث', email: `${tag}-res-b@example.test`, role: 'STUDENT', emailVerifiedAt: new Date() }

let actor: typeof adminUser = adminUser
const sentEmails: Array<{ to: string; event: string; subject: string }> = []

mock.module('@/lib/db', () => ({ db: raw }))
mock.module('@/lib/auth', () => ({
  getCurrentUser: async () => actor,
  requireUser: async () => actor,
  requireAdmin: async () => {
    if (actor.role !== 'ADMIN') throw new Error('UNAUTHORIZED')
    return actor
  },
}))
const actualMailer = await import('../../src/lib/mailer')
mock.module('@/lib/mailer', () => ({
  ...actualMailer,
  isEmailDeliveryConfigured: async () => false,
  emailPaymentWaiverCode: async () => false,
  emailPaymentReceipt: async () => false,
  emailFinalRegistration: async () => false,
  emailCertificateIssued: async () => false,
  emailResearcherApplicationReceived: async (to: string, _n: string, _r: string, subject: string) => {
    sentEmails.push({ to, event: 'RESEARCHER_APPLICATION_RECEIVED', subject })
    return true
  },
  emailResearcherApplicationApproved: async (to: string, _n: string, _r: string, invoiceNo: string) => {
    sentEmails.push({ to, event: 'RESEARCHER_APPLICATION_APPROVED', subject: invoiceNo })
    return true
  },
  emailResearcherAccreditationActivated: async (to: string, _n: string) => {
    sentEmails.push({ to, event: 'RESEARCHER_ACCREDITATION_ACTIVATED', subject: 'activated' })
    return true
  },
  emailResearchReviewerInvited: async (input: { to: string; paperTitle: string }) => {
    sentEmails.push({ to: input.to, event: 'RESEARCH_REVIEWER_INVITED', subject: input.paperTitle })
    return true
  },
  emailResearchSubmissionUpdate: async (input: { to: string; statusLabel: string }) => {
    sentEmails.push({ to: input.to, event: 'RESEARCH_SUBMISSION_UPDATE', subject: input.statusLabel })
    return true
  },
  emailResearcherRenewalReminder: async (to: string, _n: string, _exp: Date, daysLeft: number) => {
    sentEmails.push({ to, event: 'RESEARCHER_RENEWAL_REMINDER', subject: String(daysLeft) })
    return true
  },
  emailResearcherRenewed: async (to: string) => {
    sentEmails.push({ to, event: 'RESEARCHER_RENEWED', subject: 'renewed' })
    return true
  },
  emailResearchReviewerReminder: async (input: { to: string; paperTitle: string }) => {
    if (reviewerReminderFailureMode === 'RETRYABLE') return 'RETRYABLE' as const
    sentEmails.push({ to: input.to, event: 'RESEARCH_REVIEWER_REMINDER', subject: input.paperTitle })
    return 'SENT' as const
  },
  emailReviewerAppreciationUploaded: async (input: { to: string; paperTitle: string }) => {
    sentEmails.push({ to: input.to, event: 'REVIEWER_APPRECIATION_UPLOADED', subject: input.paperTitle })
    return true
  },
}))

let reviewerReminderFailureMode: 'OK' | 'RETRYABLE' = 'OK'

const {
  addMonthsSafe,
  ACADEMIC_RESEARCHER_SLUG,
  ensureAcademicResearcherProgram,
  evaluatePeerReviewReadiness,
  getAcademicResearchRules,
  isAiPreScreenForCurrentVersion,
  verdictThresholdError,
  renewAcademicResearcherAfterPayment,
  validateAcademicResearchFile,
} = await import('../../src/lib/academic-research')
const { markInvoicePaid } = await import('../../src/lib/settle-payment')
const { createPaymentWaiverCode, verifyPaymentWaiverCode, approvePaymentWaiver } = await import('../../src/lib/payment-waivers')
const adminResearchRoute = await import('../../src/app/api/admin/academic-research/route')
const adminResearchFilesRoute = await import('../../src/app/api/admin/academic-research/files/route')
const myResearchRoute = await import('../../src/app/api/my/academic-research/route')
const reviewRoute = await import('../../src/app/api/research-review/[token]/route')
const publicResearchRoute = await import('../../src/app/api/public/academic-research/route')
const waiversRoute = await import('../../src/app/api/admin/payments/waivers/route')
const programRulesRoute = await import('../../src/app/api/admin/program-rules/route')
const verifyCertRoute = await import('../../src/app/api/certificates/verify/route')
const remindersCronRoute = await import('../../src/app/api/cron/academic-research-reminders/route')
const w3cCertRoute = await import('../../src/app/api/verify/certificates/[token]/route')
const admissionsRoute = await import('../../src/app/api/admissions/route')

function jsonReq(path: string, method = 'GET', body?: unknown, extraHeaders?: Record<string, string>) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(extraHeaders || {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

function makeFakePdf(text = 'Academic Research PDF Content') {
  return Buffer.from(`%PDF-1.4\n1 0 obj <<>> endobj\n% ${text}\n%%EOF`, 'utf8')
}

function makeFakeDocx() {
  // PK\x03\x04 ZIP header used by DOCX
  return Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('fake-docx-academic-content')])
}

const createdPolicyIds: string[] = []
const createdReviewerIds: string[] = []
const createdIssueIds: string[] = []
const extraUserIds: string[] = []
let programId = ''

beforeAll(async () => {
  if (!isLocalResearchDb) return
  process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
  await raw.user.createMany({
    data: [adminUser, researcherA, researcherB].map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      password: 'test-password-hash',
      role: u.role,
      emailVerifiedAt: u.emailVerifiedAt,
    })),
    skipDuplicates: true,
  })
  const prog = await ensureAcademicResearcherProgram(raw)
  programId = prog.id
})

afterAll(async () => {
  if (!isLocalResearchDb) return
  const userIds = [adminUser.id, researcherA.id, researcherB.id, ...extraUserIds]
  await raw.academicResearchReviewAssignment.deleteMany({ where: { submission: { userId: { in: userIds } } } }).catch(() => {})
  await raw.academicResearchSubmission.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await raw.academicResearcherProfile.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  if (createdIssueIds.length) {
    await raw.academicJournalIssue.deleteMany({ where: { id: { in: createdIssueIds } } }).catch(() => {})
  }
  if (createdReviewerIds.length) {
    await raw.academicResearchReviewer.deleteMany({ where: { id: { in: createdReviewerIds } } }).catch(() => {})
  }
  await raw.scholarshipGrantLink.deleteMany({ where: { definitionId: { in: createdPolicyIds } } }).catch(() => {})
  await raw.scholarshipGrantOperation.deleteMany({ where: { definitionId: { in: createdPolicyIds } } }).catch(() => {})
  await raw.scholarshipDefinition.deleteMany({ where: { id: { in: createdPolicyIds } } }).catch(() => {})
  await raw.paymentWaiverCode.deleteMany({ where: { payment: { userId: { in: userIds } } } }).catch(() => {})
  const userPayments = await raw.payment.findMany({ where: { userId: { in: userIds } }, select: { id: true } }).catch(() => [])
  if (userPayments.length) {
    await raw.setting.deleteMany({ where: { key: { in: userPayments.map((p) => `RESEARCHER_RENEWAL_CONSUMED:${p.id}`) } } }).catch(() => {})
  }
  await raw.payment.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await raw.certificate.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await raw.admissionApplication.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await raw.notification.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await raw.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {})
  await raw.$disconnect()
})

describe('Academic Research & Peer Review — File Validation', () => {
  test('clamps calendar renewals and keeps academic research file keys private', async () => {
    expect(addMonthsSafe(new Date('2027-01-31T13:00:00Z'), 1).toISOString()).toBe('2027-02-28T13:00:00.000Z')
    expect(addMonthsSafe(new Date('2024-02-29T08:00:00Z'), 12).toISOString()).toBe('2025-02-28T08:00:00.000Z')
    const { isPrivateStorageKey } = await import('../../src/lib/prod-safety')
    for (const folder of ['id-cards', 'pub-certs', 'reviewer-certs', 'submissions', 'review-reports', 'committee-proofs']) {
      expect(isPrivateStorageKey(`private/academic-research/${folder}/sample.pdf`)).toBe(true)
    }
  })

  test('allows safe multi-format academic files (PDF, DOCX, RTF, TXT) and blocks dangerous files', () => {
    expect(validateAcademicResearchFile('paper.pdf', 'application/pdf', makeFakePdf()).ok).toBe(true)
    expect(validateAcademicResearchFile('paper.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', makeFakeDocx()).ok).toBe(true)
    expect(validateAcademicResearchFile('notes.rtf', 'application/rtf', Buffer.from('{\\rtf1\\ansi Hello}')).ok).toBe(true)
    expect(validateAcademicResearchFile('appendix.txt', 'text/plain', Buffer.from('Research appendix text')).ok).toBe(true)

    expect(validateAcademicResearchFile('malware.exe', 'application/octet-stream', Buffer.from('MZ\x90\x00')).ok).toBe(false)
    expect(validateAcademicResearchFile('xss.html', 'text/html', Buffer.from('<html><script>alert(1)</script></html>')).ok).toBe(false)
    expect(validateAcademicResearchFile('vector.svg', 'image/svg+xml', Buffer.from('<svg onload=alert(1)>')).ok).toBe(false)
    expect(validateAcademicResearchFile('spoofed.pdf', 'application/pdf', Buffer.from('<html>not a pdf</html>')).ok).toBe(false)
  })

  test('one distinct reviewer never counts twice and verdicts must match the admin threshold', () => {
    const submission = {
      track: 'PEER_REVIEW', status: 'IN_REVIEW', revisionNumber: 2, fileKey: 'k2',
      reviewFeeCents: 10000, reviewPayment: { status: 'PAID' },
    }
    const approval = (reviewerId: string, rubricTotal: number) => ({
      status: 'SUBMITTED', verdict: 'APPROVED', reviewerId, rubricTotal,
      submissionRevision: 2, reviewedFileKey: 'k2',
    })
    // With no admin override, one distinct approval on the current version suffices.
    expect(evaluatePeerReviewReadiness(submission, []).canPublish).toBe(false)
    expect(evaluatePeerReviewReadiness(submission, [approval('r1', 44)]).canPublish).toBe(true)
    // The same person approved twice on this version: still one of two.
    const doubled = evaluatePeerReviewReadiness(submission, [approval('r1', 44), approval('r1', 44)], 2, 30)
    expect(doubled.canPublish).toBe(false)
    expect(doubled.code).toBe('INSUFFICIENT_APPROVED_REVIEWERS')
    expect(doubled.currentApprovedCount).toBe(1)
    // Two distinct reviewers at the threshold publish; one below it does not.
    expect(evaluatePeerReviewReadiness(submission, [approval('r1', 44), approval('r2', 30)], 2, 30).canPublish).toBe(true)
    expect(evaluatePeerReviewReadiness(submission, [approval('r1', 44), approval('r2', 29)], 2, 30).canPublish).toBe(false)
    // A legacy verdict with no rubric total never counts as an approval.
    expect(evaluatePeerReviewReadiness(submission, [
      approval('r1', 44),
      { status: 'SUBMITTED', verdict: 'APPROVED', reviewerId: 'r2', rubricTotal: null, submissionRevision: 2, reviewedFileKey: 'k2' },
    ], 2, 30).canPublish).toBe(false)
    // The admin threshold is the one that binds, not a constant.
    expect(evaluatePeerReviewReadiness(submission, [approval('r1', 44), approval('r2', 35)], 2, 40).canPublish).toBe(false)

    expect(verdictThresholdError('APPROVED', 5, 30)).not.toBeNull()
    expect(verdictThresholdError('APPROVED', 30, 30)).toBeNull()
    expect(verdictThresholdError('REJECTED', 50, 30)).not.toBeNull()
    expect(verdictThresholdError('REJECTED', 29, 30)).toBeNull()
    expect(verdictThresholdError('REVISIONS_REQUIRED', 50, 30)).toBeNull()
    expect(verdictThresholdError('REVISIONS_REQUIRED', 5, 30)).toBeNull()
  })

  test('an AI report only speaks for the exact version it read', () => {
    const submission = { revisionNumber: 2, fileKey: 'new-key' }
    expect(isAiPreScreenForCurrentVersion(submission, { submissionRevision: 2, reviewedFileKey: 'new-key' })).toBe(true)
    expect(isAiPreScreenForCurrentVersion(submission, { submissionRevision: 1, reviewedFileKey: 'old-key' })).toBe(false)
    expect(isAiPreScreenForCurrentVersion(submission, { submissionRevision: 2, reviewedFileKey: 'old-key' })).toBe(false)
    expect(isAiPreScreenForCurrentVersion(submission, {})).toBe(false)
    expect(isAiPreScreenForCurrentVersion(submission, null)).toBe(false)
  })
})

describe('Academic Research & Peer Review — Full PostgreSQL Integration', () => {
  pgTest('end-to-end flow: admission rules fee, researcher scholarships/waivers, annual activation, publication, peer review, reviewer link, revoke & delete with reason', async () => {
    // A catalog row left open by an old seed still needs an explicit approval.
    const initial = await getAcademicResearchRules(raw)
    expect(initial.minReviewersForPublish).toBe(1)
    expect(initial.intakeOpen).toBe(false)
    expect(initial.program.registrationStatus).toBe('CLOSED')
    await raw.program.update({ where: { id: programId }, data: { registrationStatus: 'OPEN' } })
    actor = researcherA
    const portal = await myResearchRoute.GET()
    expect((await portal.json()).program.intakeOpen).toBe(false)
    const form = new FormData()
    const fields = { fullName: 'سارة أحمد الباحثة', email: researcherA.email, phone: '+970599111222', country: 'فلسطين', program: initial.program.titleAr, programId, education: 'PHD', acknowledged: 'true' }
    for (const [key, value] of Object.entries(fields)) form.append(key, value)
    const denied = await admissionsRoute.POST(new NextRequest('http://localhost/api/admissions', { method: 'POST', body: form }))
    expect(denied.status).toBe(403)
    expect((await denied.json()).code).toBe('RESEARCH_INTAKE_CLOSED')
    expect(await raw.admissionApplication.count({ where: { programId, email: researcherA.email } })).toBe(0)
    expect(await raw.payment.count({ where: { userId: researcherA.id } })).toBe(0)

    // Deliberately approve intake and configure two reviewers to exercise the stricter override below.
    actor = adminUser
    const rulesRes = await programRulesRoute.PUT(jsonReq('/api/admin/program-rules', 'PUT', {
      programId,
      rules: { researchIntakeApproved: true, minReviewersForPublish: 2, peerReviewFeeUsd: 125, annualValidityMonths: 12, requiredDocuments: ['FLOW_DOC_1', 'FLOW_DOC_2'] },
    }))
    expect(rulesRes.status).toBe(200)
    const rules = await getAcademicResearchRules(raw)
    expect(rules.intakeOpen).toBe(true)
    expect(rules.peerReviewFeeUsd).toBe(125)
    expect(rules.program.slug).toBe(ACADEMIC_RESEARCHER_SLUG)

    // 2. Create two researcher admission applications
    const appA = await raw.admissionApplication.create({
      data: {
        reference: `${tag}-REF-A`,
        fullName: researcherA.name,
        fullNameEn: 'Dr. Sara Researcher',
        email: researcherA.email,
        phone: '+970599111222',
        country: 'فلسطين',
        education: 'PHD',
        program: rules.program.titleAr,
        programId,
        documents: '[]',
        acknowledged: true,
        userId: researcherA.id,
        status: 'UNDER_REVIEW',
      },
    })
    const appB = await raw.admissionApplication.create({
      data: {
        reference: `${tag}-REF-B`,
        fullName: researcherB.name,
        fullNameEn: 'Dr. Khaled Researcher',
        email: researcherB.email,
        phone: '+970599333444',
        country: 'الأردن',
        education: 'MASTER',
        program: rules.program.titleAr,
        programId,
        documents: '[]',
        acknowledged: true,
        userId: researcherB.id,
        status: 'UNDER_REVIEW',
      },
    })

    // 3. Admin approves both applications → SERVICE_FEE invoices issued + approval emails sent
    const approveA = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_APPLICATION',
      admissionId: appA.id,
    }))
    expect(approveA.status).toBe(200)
    const approveAData = await approveA.json()
    expect(approveAData.invoice.purpose).toBe('SERVICE_FEE')
    expect(sentEmails.some((e) => e.to === researcherA.email && e.event === 'RESEARCHER_APPLICATION_APPROVED')).toBe(true)

    const approveB = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_APPLICATION',
      admissionId: appB.id,
    }))
    expect(approveB.status).toBe(200)
    const approveBData = await approveB.json()

    // 4. Create Organized Researcher Scholarships via the EXACT existing scholarship endpoint
    // 4a. Peer-review-only 50% scholarship
    const createPeerOnly = await waiversRoute.POST(jsonReq('/api/admin/payments/waivers', 'POST', {
      action: 'CREATE_POLICY',
      title: `منحة تحكيم جزئية ${tag}`,
      scope: 'GENERAL',
      coverage: 'PEER_REVIEW',
      valueMode: 'PERCENT',
      value: 50,
      accreditationTypes: ['ACADEMIC_RESEARCHER'],
      reason: 'دعم الباحثين في التحكيم العلمي 50%',
    }))
    expect(createPeerOnly.status).toBe(201)
    const peerOnlyPolicy = (await createPeerOnly.json()).policy
    createdPolicyIds.push(peerOnlyPolicy.id)
    await waiversRoute.PATCH(jsonReq('/api/admin/payments/waivers', 'PATCH', {
      action: 'TOGGLE_POLICY',
      policyId: peerOnlyPolicy.id,
      active: true,
      expectedUpdatedAt: peerOnlyPolicy.updatedAt,
    }))

    // 4b. RESEARCH_BOTH 100% full scholarship (covers BOTH accreditation & peer review!)
    const createBothFull = await waiversRoute.POST(jsonReq('/api/admin/payments/waivers', 'POST', {
      action: 'CREATE_POLICY',
      title: `منحة الباحث والتحكيم الشاملة ${tag}`,
      scope: 'GENERAL',
      coverage: 'RESEARCH_BOTH',
      valueMode: 'FULL',
      value: 0,
      accreditationTypes: ['ACADEMIC_RESEARCHER'],
      reason: 'منحة كاملة لرسوم اعتماد الباحث والتحكيم العلمي',
    }))
    expect(createBothFull.status).toBe(201)
    const bothFullPolicy = (await createBothFull.json()).policy
    createdPolicyIds.push(bothFullPolicy.id)
    await waiversRoute.PATCH(jsonReq('/api/admin/payments/waivers', 'PATCH', {
      action: 'TOGGLE_POLICY',
      policyId: bothFullPolicy.id,
      active: true,
      expectedUpdatedAt: bothFullPolicy.updatedAt,
    }))

    // Verify PEER_REVIEW-only policy is REJECTED on accreditation SERVICE_FEE invoice!
    const wrongQuote = await waiversRoute.GET(jsonReq(`/api/admin/payments/waivers?mode=quote&policyId=${peerOnlyPolicy.id}&paymentId=${approveBData.invoice.id}`))
    expect(wrongQuote.status).toBe(409)

    // Verify RESEARCH_BOTH policy QUOTES and ISSUES cleanly on Researcher B's accreditation SERVICE_FEE invoice!
    const validAccQuote = await waiversRoute.GET(jsonReq(`/api/admin/payments/waivers?mode=quote&policyId=${bothFullPolicy.id}&paymentId=${approveBData.invoice.id}`))
    expect(validAccQuote.status).toBe(200)
    const accQuoteJson = await validAccQuote.json()
    const issuedAcc = await waiversRoute.POST(jsonReq('/api/admin/payments/waivers', 'POST', {
      action: 'ISSUE_POLICY',
      policyId: bothFullPolicy.id,
      paymentId: approveBData.invoice.id,
      signature: accQuoteJson.quote.signature,
    }))
    expect(issuedAcc.status).toBe(200)
    const issuedAccJson = await issuedAcc.json()
    await verifyPaymentWaiverCode({ paymentId: approveBData.invoice.id, code: issuedAccJson.code, user: researcherB })
    await approvePaymentWaiver({ waiverId: issuedAccJson.waiver.id, actor: adminUser })

    // Verify Researcher B is now automatically ACTIVE with annual accreditation & Certificate!
    const profileB = await raw.academicResearcherProfile.findUnique({ where: { userId: researcherB.id }, include: { certificate: true } })
    expect(profileB).not.toBeNull()
    expect(profileB!.status).toBe('ACTIVE')
    expect(await raw.enrollment.count({ where: { userId: researcherB.id, programId } })).toBe(0)
    expect(profileB!.certificate?.type).toBe('ACADEMIC_RESEARCHER')
    expect(profileB!.certificate?.valid).toBe(true)

    // 5. Researcher A settles accreditation invoice via normal payment (`markInvoicePaid`)
    const paidA = await markInvoicePaid(approveAData.invoice.invoiceNo, 'STRIPE', { actor: adminUser })
    expect(paidA.ok).toBe(true)
    expect(await raw.enrollment.count({ where: { userId: researcherA.id, programId } })).toBe(0)
    const profileA = await raw.academicResearcherProfile.findUnique({ where: { userId: researcherA.id }, include: { certificate: true } })
    expect(profileA).not.toBeNull()
    expect(profileA!.status).toBe('ACTIVE')
    expect(profileA!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 300 * 24 * 3600 * 1000)

    // Certificate verification succeeds publicly for active researcher
    const verifyRes1 = await verifyCertRoute.GET(jsonReq(`/api/certificates/verify?serial=${encodeURIComponent(profileA!.certificate!.serial)}`))
    const verifyJson1 = await verifyRes1.json()
    expect(verifyJson1.valid).toBe(true)
    expect(verifyJson1.certificate.researcherSlug).toBe(profileA!.slug)

    // 6. Researcher A submits a PUBLICATION request (DOCX format!)
    actor = researcherA
    // 6a. Reject without peer-review declaration
    const fdNoDecl = new FormData()
    fdNoDecl.append('action', 'SUBMIT_RESEARCH')
    fdNoDecl.append('track', 'PUBLICATION')
    fdNoDecl.append('title', 'دراسة تطبيقية في التحول الرقمي المؤسسي')
    fdNoDecl.append('abstract', 'هذا ملخص علمي مفصل يتجاوز عشرين حرفاً لبحث تطبيقي محكم.')
    fdNoDecl.append('file', new File([makeFakeDocx()], 'digital-transform.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }))
    const badPub = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: fdNoDecl }))
    expect(badPub.status).toBe(400)

    // 6b. Accept with declaration + committee names + committee proof PDF
    const fdPub = new FormData()
    fdPub.append('action', 'SUBMIT_RESEARCH')
    fdPub.append('track', 'PUBLICATION')
    fdPub.append('title', 'دراسة تطبيقية في التحول الرقمي المؤسسي')
    fdPub.append('abstract', 'هذا ملخص علمي مفصل يتجاوز عشرين حرفاً لبحث تطبيقي محكم.')
    fdPub.append('declaredPeerReviewed', 'true')
    fdPub.append('committeeNames', 'أ.د. محمود حسن، د. ليلى علي')
    fdPub.append('file', new File([makeFakeDocx()], 'digital-transform.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }))
    fdPub.append('committeeProof', new File([makeFakePdf('Committee Letter')], 'committee.pdf', { type: 'application/pdf' }))
    const goodPub = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: fdPub }))
    expect(goodPub.status).toBe(201)
    const pubSub = (await goodPub.json()).submission

    // Admin approves & publishes the publication request
    actor = adminUser
    await raw.academicResearchSubmission.update({ where: { id: pubSub.id }, data: { status: 'REVISIONS_REQUIRED' } })
    const premature = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION', submissionId: pubSub.id,
    }))
    expect(premature.status).toBe(409)
    await raw.academicResearchSubmission.update({ where: { id: pubSub.id }, data: { status: 'SUBMITTED' } })
    const publishRes = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION',
      submissionId: pubSub.id,
    }))
    expect(publishRes.status).toBe(200)

    // Public corner shows published research & serves download cleanly
    const cornerRes = await publicResearchRoute.GET(jsonReq(`/api/public/academic-research?slug=${encodeURIComponent(profileA!.slug)}`))
    expect(cornerRes.status).toBe(200)
    const cornerJson = await cornerRes.json()
    expect(cornerJson.submissions.some((s: any) => s.id === pubSub.id)).toBe(true)

    const dlPub = await publicResearchRoute.GET(jsonReq(`/api/public/academic-research?downloadSubmissionId=${encodeURIComponent(pubSub.id)}`))
    expect(dlPub.status).toBe(200)

    // 7. Researcher A submits a PEER_REVIEW request → snaps 125$ fee from Admission Rules
    actor = researcherA
    const fdPeer = new FormData()
    fdPeer.append('action', 'SUBMIT_RESEARCH')
    fdPeer.append('track', 'PEER_REVIEW')
    fdPeer.append('title', 'بحث محكم جديد في حوكمة الذكاء الاصطناعي')
    fdPeer.append('abstract', 'ملخص علمي متكامل لدراسة محكمة حول حوكمة الذكاء الاصطناعي في التعليم العالي.')
    fdPeer.append('file', new File([makeFakePdf('AI Governance Paper')], 'ai-gov.pdf', { type: 'application/pdf' }))
    const peerRes = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: fdPeer }))
    expect(peerRes.status).toBe(201)
    const peerJson = await peerRes.json()
    expect(peerJson.submission.status).toBe('AWAITING_REVIEW_FEE')
    expect(peerJson.submission.reviewFeeCents).toBe(12500)
    expect(peerJson.invoice.purpose).toBe('RESEARCH_PEER_REVIEW')
    expect(peerJson.invoice.amount).toBe(125)

    // Changing Admission Rules fee to 200$ does NOT alter already-issued 125$ invoice!
    actor = adminUser
    await programRulesRoute.PUT(jsonReq('/api/admin/program-rules', 'PUT', {
      programId,
      rules: { peerReviewFeeUsd: 200, annualValidityMonths: 12, minReviewersForPublish: 2 },
    }))
    const unchangedInv = await raw.payment.findUnique({ where: { id: peerJson.invoice.id } })
    expect(unchangedInv!.amount).toBe(125)

    // Add reviewer to directory
    const revCreate = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'CREATE_REVIEWER',
      name: 'أ.د. عبد الله المحكم',
      email: `${tag}-reviewer@example.test`,
      specialty: 'الذكاء الاصطناعي',
    }))
    expect(revCreate.status).toBe(201)
    const reviewer = (await revCreate.json()).reviewer
    createdReviewerIds.push(reviewer.id)

    // Assigning reviewer BEFORE settling review fee MUST fail (409)
    const assignBeforePay = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'ASSIGN_REVIEWERS',
      submissionId: peerJson.submission.id,
      reviewerIds: [reviewer.id],
    }))
    expect(assignBeforePay.status).toBe(409)

    // Apply 50% partial peer-review scholarship via organized policy (125$ -> 62.50$ remaining) then pay remaining!
    const peerQuoteRes = await waiversRoute.GET(jsonReq(`/api/admin/payments/waivers?mode=quote&policyId=${peerOnlyPolicy.id}&paymentId=${peerJson.invoice.id}`))
    expect(peerQuoteRes.status).toBe(200)
    const peerQuoteJson = await peerQuoteRes.json()
    expect(peerQuoteJson.quote.grantCents).toBe(6250)

    const peerWaiverIssued = await waiversRoute.POST(jsonReq('/api/admin/payments/waivers', 'POST', {
      action: 'ISSUE_POLICY',
      policyId: peerOnlyPolicy.id,
      paymentId: peerJson.invoice.id,
      signature: peerQuoteJson.quote.signature,
    }))
    expect(peerWaiverIssued.status).toBe(200)
    const peerWaiverJson = await peerWaiverIssued.json()
    await verifyPaymentWaiverCode({ paymentId: peerJson.invoice.id, code: peerWaiverJson.code, user: researcherA })
    await approvePaymentWaiver({ waiverId: peerWaiverJson.waiver.id, actor: adminUser })

    const partialInv = await raw.payment.findUnique({ where: { id: peerJson.invoice.id } })
    expect(partialInv!.status).toBe('UNPAID')
    expect(partialInv!.amount).toBe(62.5)
    expect(partialInv!.waivedAmount).toBe(62.5)

    // Pay the remaining 62.50$ -> submission moves automatically to IN_REVIEW!
    const settledPeer = await markInvoicePaid(partialInv!.invoiceNo, 'PAYPAL', { actor: adminUser })
    expect(settledPeer.ok).toBe(true)
    const movedSub = await raw.academicResearchSubmission.findUnique({ where: { id: peerJson.submission.id } })
    expect(movedSub!.status).toBe('IN_REVIEW')

    // Publishing right after fee settlement with NO reviewers assigned MUST fail (409)
    actor = adminUser
    const pubBeforeAssign = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION',
      submissionId: peerJson.submission.id,
    }))
    expect(pubBeforeAssign.status).toBe(409)
    expect((await pubBeforeAssign.json()).code).toBe('NO_CURRENT_VERSION_REVIEWERS')

    // Add a second reviewer to test multi-reviewer completion and superseding on new file version
    const rev2Create = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'CREATE_REVIEWER',
      name: 'د. سارة المحكمة',
      email: `${tag}-reviewer2@example.test`,
      specialty: 'الأخلاقيات والذكاء الاصطناعي',
    }))
    expect(rev2Create.status).toBe(201)
    const reviewer2 = (await rev2Create.json()).reviewer
    createdReviewerIds.push(reviewer2.id)

    // Assign both reviewers to v1 -> sends email & binds assignments to revision #1 + exact fileKey
    const assignRes = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'ASSIGN_REVIEWERS',
      submissionId: peerJson.submission.id,
      reviewerIds: [reviewer.id, reviewer2.id],
    }))
    expect(assignRes.status).toBe(201)
    const assignJson = await assignRes.json()
    const assign1 = assignJson.assignments.find((a: any) => a.reviewerId === reviewer.id)
    const assign2 = assignJson.assignments.find((a: any) => a.reviewerId === reviewer2.id)
    expect(assign1.submissionRevision).toBe(1)
    expect(assign2.submissionRevision).toBe(1)
    const rawToken = assign1.reviewPath.split('/').pop()!
    const rawToken2V1 = assign2.reviewPath.split('/').pop()!
    expect(sentEmails.some((e) => e.to === reviewer.email && e.event === 'RESEARCH_REVIEWER_INVITED')).toBe(true)

    // Publishing while reviewers have NOT yet reviewed v1 MUST fail (409)
    const pubWhilePending = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION',
      submissionId: peerJson.submission.id,
    }))
    expect(pubWhilePending.status).toBe(409)
    expect((await pubWhilePending.json()).code).toBe('CURRENT_VERSION_REVIEW_INCOMPLETE')

    // External reviewer 1 reads paper, downloads manuscript, and submits REVISIONS_REQUIRED WITHOUT login
    const revGet = await reviewRoute.GET(jsonReq(`/api/research-review/${rawToken}`), { params: Promise.resolve({ token: rawToken }) })
    expect(revGet.status).toBe(200)
    const revGetJson = await revGet.json()
    expect(revGetJson.assignment.submissionRevision).toBe(1)
    const revDl = await reviewRoute.GET(jsonReq(`/api/research-review/${rawToken}?download=1`), { params: Promise.resolve({ token: rawToken }) })
    expect(revDl.status).toBe(200)

    // Missing rubricScores MUST be rejected (400) so reviewer cannot submit without explicit 5-criteria scores
    const revPostNoRubric = await reviewRoute.POST(
      jsonReq(`/api/research-review/${rawToken}`, 'POST', {
        verdict: 'REVISIONS_REQUIRED',
        notes: 'البحث ممتاز علمياً لكن يرجى إضافة مقارنة مرجعية في الفصل الثالث.',
      }),
      { params: Promise.resolve({ token: rawToken }) },
    )
    expect(revPostNoRubric.status).toBe(400)

    const validRubric = { originality: 8, methodology: 7, references: 7, resultsClarity: 8, language: 9 }
    const revPost = await reviewRoute.POST(
      jsonReq(`/api/research-review/${rawToken}`, 'POST', {
        verdict: 'REVISIONS_REQUIRED',
        notes: 'البحث ممتاز علمياً لكن يرجى إضافة مقارنة مرجعية في الفصل الثالث.',
        rubricScores: validRubric,
      }),
      { params: Promise.resolve({ token: rawToken }) },
    )
    expect(revPost.status).toBe(200)

    // Re-submitting same token is blocked (409)
    const revPostDup = await reviewRoute.POST(
      jsonReq(`/api/research-review/${rawToken}`, 'POST', { verdict: 'APPROVED', notes: 'محاولة تكرار غير مسموحة', rubricScores: validRubric }),
      { params: Promise.resolve({ token: rawToken }) },
    )
    expect(revPostDup.status).toBe(409)

    // Publishing while reviewer 2 is still PENDING MUST still fail (409)
    const pubPartialReview = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION',
      submissionId: peerJson.submission.id,
    }))
    expect(pubPartialReview.status).toBe(409)
    expect((await pubPartialReview.json()).code).toBe('CURRENT_VERSION_REVIEW_INCOMPLETE')

    // Admin requests revisions -> Researcher uploads revised v2 (with updated metadata) without paying again
    const reqRev = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'REQUEST_REVISIONS_SUBMISSION',
      submissionId: peerJson.submission.id,
      reason: 'يرجى تطبيق ملاحظات المحكّم وإعادة الرفع',
    }))
    expect(reqRev.status).toBe(200)

    // Cannot publish while awaiting revision from researcher
    const pubAwaitingRev = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION',
      submissionId: peerJson.submission.id,
    }))
    expect(pubAwaitingRev.status).toBe(409)
    expect((await pubAwaitingRev.json()).code).toBe('AWAITING_REVISION')

    actor = researcherA
    // The identical current manuscript is not a revision, even renamed:
    // refused by SHA-256 on the server and the paper stays awaiting revision.
    const fdSameRevise = new FormData()
    fdSameRevise.append('action', 'REVISE_SUBMISSION')
    fdSameRevise.append('submissionId', peerJson.submission.id)
    fdSameRevise.append('file', new File([makeFakePdf('AI Governance Paper')], 'renamed-same.pdf', { type: 'application/pdf' }))
    const sameReviseRes = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: fdSameRevise }))
    expect(sameReviseRes.status).toBe(400)
    expect((await sameReviseRes.json()).code).toBe('RESEARCH_REVISION_SAME_FILE')
    const stillAwaiting = await raw.academicResearchSubmission.findUnique({ where: { id: peerJson.submission.id } })
    expect(stillAwaiting!.status).toBe('REVISIONS_REQUIRED')
    expect(stillAwaiting!.revisionNumber).toBe(1)

    const fdRevise = new FormData()
    fdRevise.append('action', 'REVISE_SUBMISSION')
    fdRevise.append('submissionId', peerJson.submission.id)
    fdRevise.append('title', `${peerJson.submission.title} — نسخة محدثة`)
    fdRevise.append('file', new File([makeFakePdf('Revised v2')], 'ai-gov-v2.pdf', { type: 'application/pdf' }))
    const reviseRes = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: fdRevise }))
    expect(reviseRes.status).toBe(200)
    const revisedJson = await reviseRes.json()
    expect(revisedJson.submission.revisionNumber).toBe(2)
    expect(revisedJson.submission.status).toBe('IN_REVIEW')
    expect(revisedJson.submission.title).toContain('نسخة محدثة')

    // Reviewer 2's old PENDING v1 token MUST be automatically SUPERSEDED (410) and unusable!
    const staleGet = await reviewRoute.GET(jsonReq(`/api/research-review/${rawToken2V1}`), { params: Promise.resolve({ token: rawToken2V1 }) })
    expect(staleGet.status).toBe(410)
    const stalePost = await reviewRoute.POST(
      jsonReq(`/api/research-review/${rawToken2V1}`, 'POST', { verdict: 'APPROVED', notes: 'محاولة اعتماد نسخة قديمة بعد رفع نسخة جديدة', rubricScores: validRubric }),
      { params: Promise.resolve({ token: rawToken2V1 }) },
    )
    expect(stalePost.status).toBe(410)

    // Reviewer 1 COMPLETED v1: after v2 exists their link must not serve the
    // old manuscript under the new version's name/type (the assignment keeps
    // no old file metadata), while their appreciation certificate stays.
    const completedOldDl = await reviewRoute.GET(jsonReq(`/api/research-review/${rawToken}?download=1`), { params: Promise.resolve({ token: rawToken }) })
    expect(completedOldDl.status).toBe(410)
    actor = adminUser
    const fdOldCert = new FormData()
    fdOldCert.append('kind', 'REVIEWER_CERT')
    fdOldCert.append('id', assign1.id)
    fdOldCert.append('file', new File([makeFakePdf('AACT Reviewer Appreciation v1')], 'appreciation-v1.pdf', { type: 'application/pdf' }))
    const uploadOldCert = await adminResearchFilesRoute.POST(
      new NextRequest('http://localhost/api/admin/academic-research/files', { method: 'POST', body: fdOldCert }),
    )
    expect(uploadOldCert.status).toBe(200)
    const completedCertDl = await reviewRoute.GET(jsonReq(`/api/research-review/${rawToken}?download=appreciation`), { params: Promise.resolve({ token: rawToken }) })
    expect(completedCertDl.status).toBe(200)
    expect(completedCertDl.headers.get('content-type')).toBe('application/pdf')

    // Publishing v2 before assigning & completing review for v2 MUST fail (409)
    actor = adminUser
    const pubV2Unreviewed = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION',
      submissionId: peerJson.submission.id,
    }))
    expect(pubV2Unreviewed.status).toBe(409)
    expect((await pubV2Unreviewed.json()).code).toBe('NO_CURRENT_VERSION_REVIEWERS')

    // Assign 1 reviewer to v2 -> 1 approval alone MUST fail with INSUFFICIENT_APPROVED_REVIEWERS (configured minReviewersForPublish=2)
    const assignV2Res = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'ASSIGN_REVIEWERS',
      submissionId: peerJson.submission.id,
      reviewerIds: [reviewer.id],
    }))
    expect(assignV2Res.status).toBe(201)
    const assignV2Json = await assignV2Res.json()
    expect(assignV2Json.assignments[0].submissionRevision).toBe(2)
    const v2Token = assignV2Json.assignments[0].reviewPath.split('/').pop()!

    // A PENDING assignment for the current version still downloads it, with
    // that same version's own name and type.
    const v2PendingDl = await reviewRoute.GET(jsonReq(`/api/research-review/${v2Token}?download=1`), { params: Promise.resolve({ token: v2Token }) })
    expect(v2PendingDl.status).toBe(200)
    expect(v2PendingDl.headers.get('content-type')).toBe('application/pdf')
    expect(v2PendingDl.headers.get('content-disposition')).toContain('ai-gov-v2.pdf')

    const revV2Post = await reviewRoute.POST(
      jsonReq(`/api/research-review/${v2Token}`, 'POST', {
        verdict: 'APPROVED',
        notes: 'تم استيفاء جميع الملاحظات العلمية في النسخة الثانية والبحث صالح للنشر.',
        rubricScores: { originality: 9, methodology: 9, references: 8, resultsClarity: 9, language: 9 },
      }),
      { params: Promise.resolve({ token: v2Token }) },
    )
    expect(revV2Post.status).toBe(200)
    expect((await revV2Post.json()).submissionRevision).toBe(2)

    const pubV2OnlyOne = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION',
      submissionId: peerJson.submission.id,
    }))
    expect(pubV2OnlyOne.status).toBe(409)
    expect((await pubV2OnlyOne.json()).code).toBe('INSUFFICIENT_APPROVED_REVIEWERS')

    // Assign 2nd reviewer to v2 -> submits APPROVED -> now readiness & publish SUCCEED!
    const assignV2Second = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'ASSIGN_REVIEWERS',
      submissionId: peerJson.submission.id,
      reviewerIds: [reviewer2.id],
    }))
    expect(assignV2Second.status).toBe(201)
    const v2Token2 = (await assignV2Second.json()).assignments[0].reviewPath.split('/').pop()!
    const revV2Post2 = await reviewRoute.POST(
      jsonReq(`/api/research-review/${v2Token2}`, 'POST', {
        verdict: 'APPROVED',
        notes: 'توصية ثانية مؤكدة بصلاحية البحث للنشر العلمي المحكّم.',
        rubricScores: { originality: 9, methodology: 8, references: 9, resultsClarity: 9, language: 9 },
      }),
      { params: Promise.resolve({ token: v2Token2 }) },
    )
    expect(revV2Post2.status).toBe(200)

    // Admin GET reports peerReviewReadiness.canPublish === true for v2
    const adminListAfterV2 = await adminResearchRoute.GET(jsonReq('/api/admin/academic-research'))
    expect(adminListAfterV2.status).toBe(200)
    const adminListJson = await adminListAfterV2.json()
    const peerCard = adminListJson.submissions.find((s: any) => s.id === peerJson.submission.id)
    expect(peerCard.peerReviewReadiness.canPublish).toBe(true)
    expect(peerCard.peerReviewReadiness.currentRevision).toBe(2)

    // Now publishing v2 SUCCEEDS (200)
    const pubV2Ok = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION',
      submissionId: peerJson.submission.id,
    }))
    expect(pubV2Ok.status).toBe(200)
    expect((await pubV2Ok.json()).submission.status).toBe('PUBLISHED')

    // 8. Mandatory-Reason Revocation & Deletion
    actor = adminUser
    const revokeNoReason = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'REVOKE_RESEARCHER',
      researcherId: profileA!.id,
      reason: 'قصير',
    }))
    expect(revokeNoReason.status).toBe(400)

    const revokeOk = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'REVOKE_RESEARCHER',
      researcherId: profileA!.id,
      reason: 'مخالفة أخلاقيات النشر العلمي بناءً على قرار اللجنة',
    }))
    expect(revokeOk.status).toBe(200)

    // Public corner & verification immediately reflect revocation!
    const cornerRevoked = await publicResearchRoute.GET(jsonReq(`/api/public/academic-research?slug=${encodeURIComponent(profileA!.slug)}`))
    expect(cornerRevoked.status).toBe(404)
    const verifyRevoked = await verifyCertRoute.GET(jsonReq(`/api/certificates/verify?serial=${encodeURIComponent(profileA!.certificate!.serial)}`))
    const verifyRevokedJson = await verifyRevoked.json()
    expect(verifyRevokedJson.valid).toBe(false)
    expect(verifyRevokedJson.message).toContain('مخالفة أخلاقيات النشر')

    // Revoked researcher CANNOT submit new papers
    actor = researcherA
    const fdBlocked = new FormData()
    fdBlocked.append('action', 'SUBMIT_RESEARCH')
    fdBlocked.append('track', 'PUBLICATION')
    fdBlocked.append('title', 'محاولة رفع بعد الإلغاء')
    fdBlocked.append('abstract', 'ملخص تجريبي لا يجب أن يُقبل بعد إلغاء اعتماد الباحث.')
    fdBlocked.append('declaredPeerReviewed', 'true')
    fdBlocked.append('committeeNames', 'د. أحمد')
    fdBlocked.append('file', new File([makeFakePdf()], 'blocked.pdf', { type: 'application/pdf' }))
    const blockedSub = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: fdBlocked }))
    expect(blockedSub.status).toBe(403)

    // Delete with mandatory reason preserves payments & audit logs while hiding researcher
    actor = adminUser
    const delNoReason = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'DELETE_RESEARCHER',
      researcherId: profileA!.id,
      reason: '',
    }))
    expect(delNoReason.status).toBe(400)

    const delOk = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'DELETE_RESEARCHER',
      researcherId: profileA!.id,
      reason: 'حذف إداري موثق بناءً على طلب إلغاء العضوية نهائياً',
    }))
    expect(delOk.status).toBe(200)

    const deletedProfile = await raw.academicResearcherProfile.findUnique({ where: { id: profileA!.id } })
    expect(deletedProfile!.status).toBe('DELETED')
    expect(deletedProfile!.deletedReason).toContain('حذف إداري موثق')
    // Financial payment records remain intact!
    const preservedPayment = await raw.payment.findUnique({ where: { id: peerJson.invoice.id } })
    expect(preservedPayment).not.toBeNull()
    expect((await markInvoicePaid(approveAData.invoice.invoiceNo, 'STRIPE', { actor: adminUser })).ok).toBe(true)
    const replayed = await raw.academicResearcherProfile.findUniqueOrThrow({ where: { id: profileA!.id } })
    expect(replayed.status).toBe('DELETED')
    expect(replayed.deletedAt).toEqual(deletedProfile!.deletedAt)
    expect(replayed.expiresAt).toEqual(deletedProfile!.expiresAt)
  })

  pgTest('enhancements wave: Fast-Track, 5-criteria rubric, Admin-uploaded reviewer appreciation cert, paperSerial, journal issues, citations, views/downloads, ORCID/Scholar, AI pre-screen, self-service renewal & reminders cron', async () => {
    // 1. Configure Fast-Track fee & review days in Admission Rules
    actor = adminUser
    const rulesPut = await programRulesRoute.PUT(jsonReq('/api/admin/program-rules', 'PUT', {
      programId,
      rules: {
        peerReviewFeeUsd: 110,
        fastTrackReviewFeeUsd: 195,
        standardReviewDays: 21,
        fastTrackReviewDays: 5,
        annualValidityMonths: 12,
      },
    }))
    expect(rulesPut.status).toBe(200)
    const rules = await getAcademicResearchRules(raw)
    expect(rules.fastTrackReviewFeeUsd).toBe(195)
    expect(rules.fastTrackReviewDays).toBe(5)

    // 2. Researcher B updates ORCID & Google Scholar (validates invalid formats first)
    actor = researcherB
    const badOrcid = await myResearchRoute.POST(jsonReq('/api/my/academic-research', 'POST', {
      action: 'UPDATE_PROFILE',
      orcidId: 'not-an-orcid',
    }))
    expect(badOrcid.status).toBe(400)

    const badScholar = await myResearchRoute.POST(jsonReq('/api/my/academic-research', 'POST', {
      action: 'UPDATE_PROFILE',
      googleScholarUrl: 'https://evil.example.com/profile',
    }))
    expect(badScholar.status).toBe(400)

    const okProfile = await myResearchRoute.POST(jsonReq('/api/my/academic-research', 'POST', {
      action: 'UPDATE_PROFILE',
      titleAr: 'أ.د.',
      specialization: 'القيادة التربوية',
      institution: 'الجامعة الأكاديمية',
      orcidId: 'https://orcid.org/0000-0002-1825-0097',
      googleScholarUrl: 'https://scholar.google.com/citations?user=AACT1234',
    }))
    expect(okProfile.status).toBe(200)
    const updatedProfileB = (await okProfile.json()).profile
    expect(updatedProfileB.orcidId).toBe('0000-0002-1825-0097')
    expect(updatedProfileB.googleScholarUrl).toBe('https://scholar.google.com/citations?user=AACT1234')

    // 3. Researcher B submits a FAST_TRACK peer-review paper -> snaps 195$ fee
    const fdFast = new FormData()
    fdFast.append('action', 'SUBMIT_RESEARCH')
    fdFast.append('track', 'PEER_REVIEW')
    fdFast.append('reviewSpeed', 'FAST_TRACK')
    fdFast.append('title', 'أثر القيادة الرقمية في جودة التعليم العالي')
    fdFast.append('titleEn', 'Impact of Digital Leadership on Higher Education Quality')
    fdFast.append('specialization', 'القيادة التربوية')
    fdFast.append('keywords', 'القيادة الرقمية، التعليم العالي، الجودة')
    fdFast.append('abstract', 'تهدف هذه الدراسة الميدانية إلى تحليل أثر القيادة الرقمية باستخدام منهجية وصفية تحليلية وعينة من 120 قائداً أكاديمياً مع عرض النتائج والتوصيات.')
    fdFast.append('file', new File([makeFakePdf('Fast-Track Leadership Paper')], 'fast-leadership.pdf', { type: 'application/pdf' }))
    const fastRes = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: fdFast }))
    expect(fastRes.status).toBe(201)
    const fastJson = await fastRes.json()
    expect(fastJson.submission.reviewSpeed).toBe('FAST_TRACK')
    expect(fastJson.submission.reviewFeeCents).toBe(19500)
    expect(fastJson.invoice.amount).toBe(195)

    // Settle Fast-Track invoice
    const paidFast = await markInvoicePaid(fastJson.invoice.invoiceNo, 'STRIPE', { actor: adminUser })
    expect(paidFast.ok).toBe(true)

    // 4. Add two matching-specialty reviewers & verify honest AI pre-screening (refuses unreadable fake PDF without saving fake result)
    actor = adminUser
    const revLeadRes = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'CREATE_REVIEWER',
      name: 'أ.د. طارق التربوي',
      email: `${tag}-lead-reviewer@example.test`,
      specialty: 'القيادة التربوية',
    }))
    expect(revLeadRes.status).toBe(201)
    const leadReviewer = (await revLeadRes.json()).reviewer
    createdReviewerIds.push(leadReviewer.id)

    const revLead2Res = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'CREATE_REVIEWER',
      name: 'أ.د. نورة التربوية',
      email: `${tag}-lead-reviewer-2@example.test`,
      specialty: 'القيادة التربوية',
    }))
    expect(revLead2Res.status).toBe(201)
    const leadReviewer2 = (await revLead2Res.json()).reviewer
    createdReviewerIds.push(leadReviewer2.id)

    const preScreenRes = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'AI_PRESCREEN_SUBMISSION',
      submissionId: fastJson.submission.id,
    }))
    expect(preScreenRes.status).toBe(422)
    const preScreenErr = await preScreenRes.json()
    expect(preScreenErr.code).toBe('MANUSCRIPT_UNREADABLE')
    const afterFailedPreScreen = await raw.academicResearchSubmission.findUnique({ where: { id: fastJson.submission.id } })
    expect(afterFailedPreScreen!.aiPreScreenJson).toBeNull()

    // 5. Assign 2 reviewers to Fast-Track paper -> verify deadline ~5 days (not 21 days!)
    const assignFast = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'ASSIGN_REVIEWERS',
      submissionId: fastJson.submission.id,
      reviewerIds: [leadReviewer.id, leadReviewer2.id],
    }))
    expect(assignFast.status).toBe(201)
    const assignFastJson = await assignFast.json()
    const fastExpiresMs = new Date(assignFastJson.expiresAt).getTime() - Date.now()
    expect(fastExpiresMs).toBeGreaterThan(3 * 24 * 3600 * 1000)
    expect(fastExpiresMs).toBeLessThan(7 * 24 * 3600 * 1000)
    const fastAssign1 = assignFastJson.assignments.find((a: any) => a.reviewerId === leadReviewer.id)
    const fastAssign2 = assignFastJson.assignments.find((a: any) => a.reviewerId === leadReviewer2.id)
    const fastToken = fastAssign1.reviewPath.split('/').pop()!
    const fastToken2 = fastAssign2.reviewPath.split('/').pop()!
    const fastAssignmentId = fastAssign1.id

    // 6. Reviewer submits invalid rubric (400), then valid 5-criteria rubric (46/50)
    const badRubricRes = await reviewRoute.POST(
      jsonReq(`/api/research-review/${fastToken}`, 'POST', {
        verdict: 'APPROVED',
        notes: 'تقييم علمي كامل لكن بدرجات خارج النطاق المسموح.',
        rubricScores: { originality: 15, methodology: 9, references: 9, resultsClarity: 9, language: 9 },
      }),
      { params: Promise.resolve({ token: fastToken }) },
    )
    expect(badRubricRes.status).toBe(400)

    // Appreciation cert MUST return 404 before Admin uploads the Academy's external design (never auto-generated!)
    const noAppreciationYet = await reviewRoute.GET(
      jsonReq(`/api/research-review/${fastToken}?download=appreciation`),
      { params: Promise.resolve({ token: fastToken }) },
    )
    expect(noAppreciationYet.status).toBe(404)

    const goodRubricRes = await reviewRoute.POST(
      jsonReq(`/api/research-review/${fastToken}`, 'POST', {
        verdict: 'APPROVED',
        notes: 'بحث أصيل ومنهجي ومستوفٍ لكافة معايير النشر الأكاديمي.',
        rubricScores: { originality: 9, methodology: 9, references: 9, resultsClarity: 10, language: 9 },
      }),
      { params: Promise.resolve({ token: fastToken }) },
    )
    expect(goodRubricRes.status).toBe(200)
    const goodRubricJson = await goodRubricRes.json()
    expect(goodRubricJson.rubricTotal).toBe(46)

    const goodRubricRes2 = await reviewRoute.POST(
      jsonReq(`/api/research-review/${fastToken2}`, 'POST', {
        verdict: 'APPROVED',
        notes: 'توصية ثانية مؤكدة بالقبول والنشر للبحث في المسار السريع.',
        rubricScores: { originality: 9, methodology: 9, references: 8, resultsClarity: 9, language: 9 },
      }),
      { params: Promise.resolve({ token: fastToken2 }) },
    )
    expect(goodRubricRes2.status).toBe(200)

    // Admin uploads externally designed Reviewer Appreciation Certificate (REVIEWER_CERT)
    const fdAppreciation = new FormData()
    fdAppreciation.append('kind', 'REVIEWER_CERT')
    fdAppreciation.append('id', fastAssignmentId)
    fdAppreciation.append('file', new File([makeFakePdf('AACT Official Reviewer Appreciation Design')], 'appreciation.pdf', { type: 'application/pdf' }))
    const uploadAppreciationRes = await adminResearchFilesRoute.POST(
      new NextRequest('http://localhost/api/admin/academic-research/files', { method: 'POST', body: fdAppreciation }),
    )
    expect(uploadAppreciationRes.status).toBe(200)
    expect(sentEmails.some((e) => e.to === leadReviewer.email && e.event === 'REVIEWER_APPRECIATION_UPLOADED')).toBe(true)

    // Now reviewer can download the Admin-uploaded appreciation certificate via their token link!
    const dlAppreciation = await reviewRoute.GET(
      jsonReq(`/api/research-review/${fastToken}?download=appreciation`),
      { params: Promise.resolve({ token: fastToken }) },
    )
    expect(dlAppreciation.status).toBe(200)
    expect(dlAppreciation.headers.get('content-type')).toBe('application/pdf')

    // 7. Create a Journal Issue, publish the Fast-Track paper (generates paperSerial), assign to Issue
    const volNum = Math.floor(Math.random() * 500) + 100
    const issueRes = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'CREATE_JOURNAL_ISSUE',
      volumeNumber: volNum,
      issueNumber: 1,
      year: 2026,
      titleAr: `العدد الخاص للقيادة الرقمية ${tag}`,
      titleEn: 'Special Issue on Digital Leadership',
      publishNow: true,
    }))
    expect(issueRes.status).toBe(201)
    const journalIssue = (await issueRes.json()).issue
    createdIssueIds.push(journalIssue.id)

    await raw.academicResearchSubmission.update({ where: { id: fastJson.submission.id }, data: { status: 'REJECTED' } })
    const rejected = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION', submissionId: fastJson.submission.id,
    }))
    expect(rejected.status).toBe(409)
    await raw.academicResearchSubmission.update({ where: { id: fastJson.submission.id }, data: { status: 'IN_REVIEW' } })
    const pubFast = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION',
      submissionId: fastJson.submission.id,
    }))
    expect(pubFast.status).toBe(200)
    const pubFastSub = (await pubFast.json()).submission
    expect(pubFastSub.paperSerial).toMatch(/^AACT-RES-\d{4}-\d{4}$/)

    const assignIssueRes = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'ASSIGN_SUBMISSION_ISSUE',
      submissionId: fastJson.submission.id,
      journalIssueId: journalIssue.id,
    }))
    expect(assignIssueRes.status).toBe(200)

    // Public paper lookup by paperSerial increments viewsCount & returns APA/MLA/Chicago citations + ORCID + Issue
    const paperViewRes = await publicResearchRoute.GET(jsonReq(`/api/public/academic-research?paperId=${encodeURIComponent(pubFastSub.paperSerial)}`))
    expect(paperViewRes.status).toBe(200)
    const paperViewJson = await paperViewRes.json()
    expect(paperViewJson.paper.paperSerial).toBe(pubFastSub.paperSerial)
    expect(paperViewJson.paper.viewsCount).toBe(1)
    expect(paperViewJson.paper.journalIssue.id).toBe(journalIssue.id)
    expect(paperViewJson.paper.researcher.orcidId).toBe('0000-0002-1825-0097')
    expect(paperViewJson.paper.citations.apa).toContain(pubFastSub.paperSerial)
    expect(paperViewJson.paper.citations.mla).toContain(pubFastSub.paperSerial)
    expect(paperViewJson.paper.citations.chicago).toContain(pubFastSub.paperSerial)

    // Public download increments downloadsCount atomically
    const paperDlRes = await publicResearchRoute.GET(jsonReq(`/api/public/academic-research?downloadSubmissionId=${encodeURIComponent(fastJson.submission.id)}`))
    expect(paperDlRes.status).toBe(200)
    const afterDl = await raw.academicResearchSubmission.findUnique({ where: { id: fastJson.submission.id } })
    expect(afterDl!.downloadsCount).toBe(1)

    await raw.academicJournalIssue.update({ where: { id: journalIssue.id }, data: { status: 'DRAFT' } })
    const draftPaper = await publicResearchRoute.GET(jsonReq(`/api/public/academic-research?paperId=${encodeURIComponent(pubFastSub.paperSerial)}`))
    expect((await draftPaper.json()).paper.journalIssue).toBeNull()
    await raw.academicJournalIssue.update({ where: { id: journalIssue.id }, data: { status: 'PUBLISHED' } })

    // Public list filters by journalIssueId
    const byIssueRes = await publicResearchRoute.GET(jsonReq(`/api/public/academic-research?journalIssueId=${encodeURIComponent(journalIssue.id)}`))
    expect(byIssueRes.status).toBe(200)
    const byIssueJson = await byIssueRes.json()
    expect(byIssueJson.submissions.some((s: any) => s.id === fastJson.submission.id)).toBe(true)

    // 8. Automated Reminders Cron + Self-Service Renewal
    // Set Researcher B's expiresAt to +20 days (triggers 30d reminder & allows self-service renewal within 60d window)
    const oldCronSecret = process.env.CRON_SECRET
    process.env.CRON_SECRET = 'test-research-cron-secret'
    try {
      // 401 without CRON_SECRET
      const unauthCron = await remindersCronRoute.GET(jsonReq('/api/cron/academic-research-reminders'))
      expect(unauthCron.status).toBe(401)

      const soonExpiry = new Date(Date.now() + 20 * 24 * 3600 * 1000)
      await raw.academicResearcherProfile.update({
        where: { userId: researcherB.id },
        data: { expiresAt: soonExpiry, renewalReminder30dSentAt: null, renewalReminder7dSentAt: null },
      })

      // Also create a pending assignment expiring in 3 days to verify 5-day reviewer reminder
      const reminderSub = await raw.academicResearchSubmission.create({
        data: {
          researcherId: updatedProfileB.id,
          userId: researcherB.id,
          track: 'PEER_REVIEW',
          title: 'بحث اختبار تذكيرات التحكيم الآلية',
          abstract: 'ملخص تجريبي لاختبار إرسال تذكير المحكّم قبل 5 أيام.',
          fileKey: 'private/academic-research/submissions/cron-test.pdf',
          fileName: 'cron-test.pdf',
          mimeType: 'application/pdf',
          size: 100,
          status: 'IN_REVIEW',
        },
      })
      const reminderAssign = await raw.academicResearchReviewAssignment.create({
        data: {
          submissionId: reminderSub.id,
          reviewerId: leadReviewer.id,
          tokenHash: `cron-hash-${tag}`,
          status: 'PENDING',
          expiresAt: new Date(Date.now() + 3 * 24 * 3600 * 1000),
          submissionRevision: 1,
        },
      })

      // A concurrent worker must not mark any reminder. A crashed worker's lease expires.
      const lease = 'ACADEMIC_RESEARCH_REMINDERS_LEASE'
      await raw.setting.create({ data: { key: lease, value: 'other-run' } })
      const busy = await remindersCronRoute.GET(
        jsonReq('/api/cron/academic-research-reminders', 'GET', undefined, { authorization: 'Bearer test-research-cron-secret' }),
      )
      expect((await busy.json()).skipped).toBe('BUSY')
      await raw.setting.update({ where: { key: lease }, data: { updatedAt: new Date(Date.now() - 180_000) } })

      // No acceptance: confirmed rejection leaves the reminder retryable.
      reviewerReminderFailureMode = 'RETRYABLE'
      const cronFailFalse = await remindersCronRoute.GET(
        jsonReq('/api/cron/academic-research-reminders', 'GET', undefined, { authorization: 'Bearer test-research-cron-secret' }),
      )
      expect(cronFailFalse.status).toBe(200)
      const cronFailFalseJson = await cronFailFalse.json()
      expect(cronFailFalseJson.sentRenewal30d).toBeGreaterThanOrEqual(1)
      expect(cronFailFalseJson.sentReviewerReminders).toBe(0)
      expect(cronFailFalseJson.failedReviewerReminders).toBeGreaterThanOrEqual(1)
      const afterFalseAssign = await raw.academicResearchReviewAssignment.findUnique({ where: { id: reminderAssign.id } })
      expect(afterFalseAssign!.reminderSentAt).toBeNull()

      // Once mail delivery recovers, the next cron run can send and persist reminderSentAt.
      reviewerReminderFailureMode = 'OK'
      const cronRun1 = await remindersCronRoute.GET(
        jsonReq('/api/cron/academic-research-reminders', 'GET', undefined, { authorization: 'Bearer test-research-cron-secret' }),
      )
      expect(cronRun1.status).toBe(200)
      const cronJson1 = await cronRun1.json()
      expect(cronJson1.sentReviewerReminders).toBeGreaterThanOrEqual(1)
      expect(cronJson1.failedReviewerReminders).toBe(0)
      const afterOkAssign = await raw.academicResearchReviewAssignment.findUnique({ where: { id: reminderAssign.id } })
      expect(afterOkAssign!.reminderSentAt).not.toBeNull()

      // Simulate a lost convenience timestamp after the durable acceptance.
      // The next run restores it without invoking the transport a second time.
      const reviewerMailCount = sentEmails.filter(e => e.event === 'RESEARCH_REVIEWER_REMINDER').length
      await raw.academicResearchReviewAssignment.update({ where: { id: reminderAssign.id }, data: { reminderSentAt: null } })
      const cronRun2 = await remindersCronRoute.GET(
        jsonReq('/api/cron/academic-research-reminders', 'GET', undefined, { authorization: 'Bearer test-research-cron-secret' }),
      )
      expect(cronRun2.status).toBe(200)
      const cronJson2 = await cronRun2.json()
      expect(cronJson2.sentRenewal30d).toBe(0)
      expect(cronJson2.sentReviewerReminders).toBe(0)
      expect(cronJson2.reconciledReviewerReminders).toBeGreaterThanOrEqual(1)
      expect(sentEmails.filter(e => e.event === 'RESEARCH_REVIEWER_REMINDER')).toHaveLength(reviewerMailCount)
      const recovered = await raw.academicResearchReviewAssignment.findUnique({ where: { id: reminderAssign.id } })
      expect(recovered!.reminderSentAt).toEqual(afterOkAssign!.reminderSentAt)
      await raw.setting.deleteMany({ where: { key: { startsWith: 'RESEARCH_REVIEWER_REMINDER_V1:' + reminderAssign.id + ':' } } })
    } finally {
      reviewerReminderFailureMode = 'OK'
      if (oldCronSecret === undefined) delete process.env.CRON_SECRET
      else process.env.CRON_SECRET = oldCronSecret
    }

    // 9. Self-service annual renewal (REQUEST_RENEWAL) + idempotent reuse + atomic single-use concurrency guard
    actor = researcherB
    const renewReq1 = await myResearchRoute.POST(jsonReq('/api/my/academic-research', 'POST', { action: 'REQUEST_RENEWAL' }))
    expect(renewReq1.status).toBe(201)
    const renewJson1 = await renewReq1.json()
    expect(renewJson1.invoice.purpose).toBe('RESEARCHER_RENEWAL')

    // Calling REQUEST_RENEWAL again reuses the exact same UNPAID invoice (no duplicate!)
    const renewReq2 = await myResearchRoute.POST(jsonReq('/api/my/academic-research', 'POST', { action: 'REQUEST_RENEWAL' }))
    expect(renewReq2.status).toBe(200)
    const renewJson2 = await renewReq2.json()
    expect(renewJson2.reused).toBe(true)
    expect(renewJson2.invoice.id).toBe(renewJson1.invoice.id)

    // Pre-mark PAID and fire TWO concurrent renewAcademicResearcherAfterPayment calls on the exact same invoice!
    // Atomic DB claim inside tx MUST guarantee +12 months ONCE (never +24 months!).
    const expiryBeforeRenewal = (await raw.academicResearcherProfile.findUnique({ where: { userId: researcherB.id } }))!.expiresAt
    await raw.payment.update({
      where: { id: renewJson1.invoice.id },
      data: { status: 'PAID', paidAt: new Date(), method: 'STRIPE' },
    })
    await Promise.all([
      renewAcademicResearcherAfterPayment(raw, renewJson1.invoice.id, adminUser),
      renewAcademicResearcherAfterPayment(raw, renewJson1.invoice.id, adminUser),
    ])

    const renewedProfileB = await raw.academicResearcherProfile.findUnique({ where: { userId: researcherB.id } })
    const extendedDays = (renewedProfileB!.expiresAt.getTime() - expiryBeforeRenewal.getTime()) / (24 * 3600 * 1000)
    expect(extendedDays).toBeGreaterThanOrEqual(360)
    expect(extendedDays).toBeLessThanOrEqual(370) // Strictly 1 year (+12 months), NEVER 2 years!
    expect(renewedProfileB!.renewalReminder30dSentAt).toBeNull()
    expect(sentEmails.some((e) => e.to === researcherB.email && e.event === 'RESEARCHER_RENEWED')).toBe(true)

    // Even if audit logs were absent and markInvoicePaid / renewal is invoked again, Setting PK blocks a second extension!
    const claimRow = await raw.setting.findUnique({ where: { key: `RESEARCHER_RENEWAL_CONSUMED:${renewJson1.invoice.id}` } })
    expect(claimRow).not.toBeNull()
    await renewAcademicResearcherAfterPayment(raw, renewJson1.invoice.id, adminUser)
    const afterThirdCall = await raw.academicResearcherProfile.findUnique({ where: { userId: researcherB.id } })
    expect(afterThirdCall!.expiresAt.getTime()).toBe(renewedProfileB!.expiresAt.getTime())

    const paidRenewal = await markInvoicePaid(renewJson1.invoice.invoiceNo, 'STRIPE', { actor: adminUser })
    expect(paidRenewal.ok).toBe(true)
    const afterMarkPaid = await raw.academicResearcherProfile.findUnique({ where: { userId: researcherB.id } })
    expect(afterMarkPaid!.expiresAt.getTime()).toBe(renewedProfileB!.expiresAt.getTime())

    const before = new Date(Date.now() + 10 * 86_400_000)
    await raw.academicResearcherProfile.update({ where: { userId: researcherB.id }, data: { expiresAt: before } })
    const program = await raw.program.update({ where: { id: programId }, data: { price: 0 } })
    expect(Number(program.price)).toBe(0)
    try {
      const renewFree = () => myResearchRoute.POST(jsonReq('/api/my/academic-research', 'POST', { action: 'REQUEST_RENEWAL' }))
      const responses = await Promise.all([renewFree(), renewFree()])
      expect(responses.map(r => r.status).sort()).toEqual([201, 409])
      const waived = await raw.payment.findMany({ where: { userId: researcherB.id, purpose: 'RESEARCHER_RENEWAL', status: 'WAIVED' } })
      expect(waived.length).toBe(1)
      await renewAcademicResearcherAfterPayment(raw, waived[0].id, adminUser)
      const result = await raw.academicResearcherProfile.findUniqueOrThrow({ where: { userId: researcherB.id } })
      expect(result.expiresAt).toEqual(addMonthsSafe(before, 12))
    } finally {
      await raw.program.update({ where: { id: programId }, data: { price: rules.program.price } })
    }
  })

  pgTest('hardening: blind-review DTO isolation, conflict-of-interest, real manuscript AI pre-screen, scholarship isolation/anti-stacking, unpublish, guarded renew, retry activation, and submission dedupe', async () => {
    const { activateAcademicResearcherFromAdmission, runResearchAiPreScreen } = await import('../../src/lib/academic-research')
    const { userHoldsScholarship } = await import('../../src/lib/scholarship-waitlist')
    const { createPaymentWaiverCode, verifyPaymentWaiverCode, approvePaymentWaiver } = await import('../../src/lib/payment-waivers')

    const researcherC = await raw.user.create({
      data: { email: `${tag}-researcher-c@example.test`, name: 'د. هالة الباحثة', password: 'x', role: 'STUDENT', emailVerifiedAt: new Date() },
    })
    extraUserIds.push(researcherC.id)
    const researcherCActor = {
      id: researcherC.id,
      name: researcherC.name,
      email: researcherC.email,
      role: researcherC.role,
      emailVerifiedAt: researcherC.emailVerifiedAt || new Date(),
    }

    const rules = await ensureAcademicResearcherProgram(raw)
    const appC = await raw.admissionApplication.create({
      data: {
        reference: `AACT-RES-C-${tag.slice(-6)}`,
        userId: researcherC.id,
        programId: rules.id,
        program: rules.titleAr,
        fullName: researcherC.name,
        email: researcherC.email,
        phone: '+970599111222',
        country: 'فلسطين',
        education: 'PHD',
        status: 'APPROVED',
      },
    })

    const profC = await activateAcademicResearcherFromAdmission(raw, appC.id, adminUser)
    expect(profC).not.toBeNull()

    // 1. Submit a peer-review paper + verify duplicate-submission dedupe within 90s creates NO 2nd paper or invoice
    actor = researcherCActor
    const paperContent = 'مقدمة البحث العلمي: تهدف هذه الدراسة إلى تحليل أثر التحول الرقمي والحوكمة التعليمية على جودة البحث العلمي في الجامعات العربية. المنهجية: اعتمد الباحث المنهج الوصفي التحليلي على عينة من 120 أستاذاً جامعياً واستبانة محكّمة. النتائج: أظهرت النتائج وجود أثر إيجابي دال إحصائياً عند مستوى 0.01. المراجع: الأحمد (2024)، الصالح (2025).'
    const makePeerFd = (content = paperContent, title = `دراسة التحول الرقمي والحوكمة الجامعية ${tag}`) => {
      const fd = new FormData()
      fd.append('action', 'SUBMIT_RESEARCH')
      fd.append('track', 'PEER_REVIEW')
      fd.append('title', title)
      fd.append('abstract', 'تتناول هذه الدراسة أثر التحول الرقمي والحوكمة الأكاديمية على جودة الأبحاث العلمية في الجامعات.')
      fd.append('specialization', 'التحول الرقمي')
      fd.append('file', new File([Buffer.from(content, 'utf8')], 'digital-gov.txt', { type: 'text/plain' }))
      return fd
    }
    const sub1Res = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: makePeerFd() }))
    expect(sub1Res.status).toBe(201)
    const sub1Json = await sub1Res.json()
    expect(sub1Json.submission.fileKey).toBeUndefined()
    expect(sub1Json.submission.storageProvider).toBeUndefined()

    const subDupRes = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: makePeerFd() }))
    expect(subDupRes.status).toBe(200)
    const subDupJson = await subDupRes.json()
    expect(subDupJson.duplicate).toBe(true)
    expect(subDupJson.submission.id).toBe(sub1Json.submission.id)
    expect(subDupJson.invoice.id).toBe(sub1Json.invoice.id)

    // Same title, same file name, same byte size, different bytes: a new
    // submission, never swallowed as the old one.
    const differentContent = paperContent.replace('120', '121')
    expect(Buffer.from(differentContent, 'utf8').byteLength).toBe(Buffer.from(paperContent, 'utf8').byteLength)
    const subDifferentRes = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: makePeerFd(differentContent) }))
    expect(subDifferentRes.status).toBe(201)
    expect((await subDifferentRes.json()).submission.id).not.toBe(sub1Json.submission.id)

    // Two identical requests at once: one submission, one invoice.
    const concurrentTitle = `بحث متزامن بتبويبين ${tag}`
    const concurrent = await Promise.all([
      myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: makePeerFd(paperContent, concurrentTitle) })),
      myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: makePeerFd(paperContent, concurrentTitle) })),
    ])
    expect(concurrent.map((r) => r.status).sort()).toEqual([200, 201])
    const concurrentJson = await Promise.all(concurrent.map((r) => r.json()))
    expect(concurrentJson[0].submission.id).toBe(concurrentJson[1].submission.id)
    expect(concurrentJson[0].invoice.id).toBe(concurrentJson[1].invoice.id)

    // 2. Scholarship domain isolation + anti-stacking + SERVICE_FEE non-researcher rejection
    // Apply a partial waiver ($30) on researcherC's peer-review invoice
    const partialRes = await createPaymentWaiverCode({
      paymentId: sub1Json.invoice.id,
      waiverType: 'PARTIAL_TUITION',
      requestedAmount: 30,
      reason: 'منحة جزئية للتحكيم العلمي',
      actor: adminUser,
    })
    await verifyPaymentWaiverCode({
      paymentId: sub1Json.invoice.id,
      code: partialRes.code,
      user: { id: researcherC.id, email: researcherC.email, name: researcherC.name, emailVerifiedAt: researcherCActor.emailVerifiedAt },
    })
    await approvePaymentWaiver({ waiverId: partialRes.waiver.id, actor: adminUser })

    // Domain isolation: researcher grant MUST NOT make userHoldsScholarship(raw, researcherC.id) return true!
    expect(await userHoldsScholarship(raw, researcherC.id)).toBe(false)

    // Anti-stacking: trying to issue a SECOND waiver on the same already-waived researcher invoice MUST fail!
    await expect(
      createPaymentWaiverCode({
        paymentId: sub1Json.invoice.id,
        waiverType: 'PARTIAL_TUITION',
        requestedAmount: 20,
        reason: 'محاولة تكرار منحة فوق منحة جزئية',
        actor: adminUser,
      }),
    ).rejects.toThrow(/لا يُسمح بتكرار منحة/)

    // Non-researcher SERVICE_FEE waiver MUST be rejected!
    const otherSvcProgram = await raw.program.create({
      data: { slug: `svc-other-${tag}`, category: 'SERVICE', titleAr: 'خدمة استشارية أخرى', description: 'استشارة عامة' },
    })
    const otherSvcApp = await raw.admissionApplication.create({
      data: {
        reference: `AACT-SVC-${tag.slice(-6)}`,
        userId: researcherC.id,
        programId: otherSvcProgram.id,
        program: otherSvcProgram.titleAr,
        fullName: researcherC.name,
        email: researcherC.email,
        phone: '+970599111222',
        country: 'فلسطين',
        education: 'PHD',
        status: 'AWAITING_TUITION',
      },
    })
    const otherSvcPay = await raw.payment.create({
      data: {
        invoiceNo: `INV-OTH-${tag.slice(-6)}`,
        userId: researcherC.id,
        admissionId: otherSvcApp.id,
        purpose: 'SERVICE_FEE',
        description: 'رسوم خدمة غير بحثية',
        amount: 90,
        amountCents: 9000,
        originalAmount: 90,
        originalAmountCents: 9000,
        status: 'UNPAID',
      },
    })
    try {
      await expect(
        createPaymentWaiverCode({
          paymentId: otherSvcPay.id,
          waiverType: 'FULL_SCHOLARSHIP',
          reason: 'محاولة إعفاء خدمة غير بحثية',
          actor: adminUser,
        }),
      ).rejects.toThrow(/لبرنامج اعتماد الباحث الأكاديمي فقط/)
    } finally {
      await raw.payment.delete({ where: { id: otherSvcPay.id } })
      await raw.admissionApplication.delete({ where: { id: otherSvcApp.id } })
      await raw.program.delete({ where: { id: otherSvcProgram.id } })
    }

    // 3. Recovery action (RETRY_SETTLEMENT_ACTIVATION): simulate invoice marked PAID while submission stuck in AWAITING_REVIEW_FEE
    await raw.payment.update({ where: { id: sub1Json.invoice.id }, data: { status: 'PAID', paidAt: new Date(), method: 'STRIPE' } })
    expect((await raw.academicResearchSubmission.findUnique({ where: { id: sub1Json.submission.id } }))!.status).toBe('AWAITING_REVIEW_FEE')
    actor = adminUser
    const retryRes = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'RETRY_SETTLEMENT_ACTIVATION',
      paymentId: sub1Json.invoice.id,
    }))
    expect(retryRes.status).toBe(200)
    expect((await raw.academicResearchSubmission.findUnique({ where: { id: sub1Json.submission.id } }))!.status).toBe('IN_REVIEW')

    // 4. Conflict-of-interest: author registered in reviewers directory MUST be blocked (409 CONFLICT_OF_INTEREST)
    const selfRevRes = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'CREATE_REVIEWER',
      name: researcherC.name,
      email: researcherC.email,
      specialty: 'التحول الرقمي',
    }))
    expect(selfRevRes.status).toBe(201)
    const selfReviewer = (await selfRevRes.json()).reviewer
    createdReviewerIds.push(selfReviewer.id)

    const conflictAssign = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'ASSIGN_REVIEWERS',
      submissionId: sub1Json.submission.id,
      reviewerIds: [selfReviewer.id],
    }))
    expect(conflictAssign.status).toBe(409)
    expect((await conflictAssign.json()).code).toBe('CONFLICT_OF_INTEREST')

    // 5. Real manuscript AI pre-screen: reads real text, excludes selfReviewer, rejects incomplete "{}" JSON without fake pass
    const storedSubC = await raw.academicResearchSubmission.findUniqueOrThrow({ where: { id: sub1Json.submission.id } })
    const cleanRevRes = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'CREATE_REVIEWER',
      name: 'أ.د. خالد الرقمي',
      email: `${tag}-clean-rev@example.test`,
      specialty: 'التحول الرقمي',
    }))
    const cleanReviewer = (await cleanRevRes.json()).reviewer
    createdReviewerIds.push(cleanReviewer.id)

    const incompleteAi = await runResearchAiPreScreen(
      storedSubC,
      [selfReviewer, cleanReviewer],
      { authorUserId: researcherC.id, authorEmails: [researcherC.email], aiCompleteJson: async () => '{}' },
    )
    expect(incompleteAi.ok).toBe(false)
    if (!incompleteAi.ok) expect(incompleteAi.code).toBe('AI_SCREEN_INCOMPLETE')

    let seenPrompt = ''
    const realAi = await runResearchAiPreScreen(
      storedSubC,
      [selfReviewer, cleanReviewer],
      {
        authorUserId: researcherC.id,
        authorEmails: [researcherC.email],
        aiCompleteJson: async ({ history }) => {
          seenPrompt = history[0]?.text || ''
          return JSON.stringify({
            summary: 'متن البحث مكتمل ويحتوي على منهجية واضحة وعينة من 120 أستاذاً ونتائج ومراجع حديثة.',
            criteria: [
              { key: 'originality', score: 9, justification: 'يربط التحول الرقمي بالحوكمة التعليمية في سياق الجامعات العربية ربطاً محدداً', evidence: 'تهدف هذه الدراسة إلى تحليل أثر التحول الرقمي والحوكمة التعليمية' },
              { key: 'methodology', score: 9, justification: 'منهج وصفي تحليلي معلن وعينة محددة العدد واستبانة محكّمة', evidence: 'اعتمد الباحث المنهج الوصفي التحليلي على عينة من 120 أستاذاً جامعياً' },
              { key: 'references', score: 8, justification: 'المراجع المذكورة حديثة وإن كانت قائمة المراجع في المتن قصيرة', evidence: 'المراجع: الأحمد (2024)، الصالح (2025)' },
              { key: 'resultsClarity', score: 9, justification: 'النتيجة معلنة باتجاهها ومستوى دلالتها الإحصائية بوضوح', evidence: 'وجود أثر إيجابي دال إحصائياً عند مستوى 0.01' },
              { key: 'language', score: 9, justification: 'تنظيم واضح من المقدمة إلى المنهجية والنتائج والمراجع بلغة سليمة', evidence: 'مقدمة البحث العلمي: تهدف هذه الدراسة' },
            ],
            strengths: ['عينة محددة واستبانة محكّمة', 'نتيجة دالة إحصائياً معلنة'],
            weaknesses: ['قائمة المراجع قصيرة في المتن المرسل'],
            requiredRevisions: ['توسيع قائمة المراجع الحديثة وربطها بالمناقشة'],
            recommendation: 'MINOR_REVISIONS',
            recommendedReviewerIds: [selfReviewer.id, cleanReviewer.id],
          })
        },
      },
    )
    expect(realAi.ok).toBe(true)
    expect(seenPrompt).toContain('120 أستاذاً جامعياً')
    expect(seenPrompt).not.toContain(selfReviewer.id)
    // Reviewer names never leave the platform: ids and specialties only.
    expect(seenPrompt).not.toContain(cleanReviewer.name)
    expect(seenPrompt).toContain(cleanReviewer.id)
    if (realAi.ok) {
      expect(realAi.result.manuscriptReader).toBe('TEXT')
      expect(realAi.result.manuscriptWordCount).toBeGreaterThan(25)
      expect(realAi.result.recommendedReviewerIds).toEqual([cleanReviewer.id])
      expect(realAi.result.criteria).toHaveLength(5)
      expect(realAi.result.rubricTotal).toBe(44)
      expect(realAi.result.recommendation).toBe('MINOR_REVISIONS')
      expect(realAi.result.submissionRevision).toBe(storedSubC.revisionNumber)
      expect(realAi.result.reviewedFileKey).toBe(storedSubC.fileKey)
      expect(realAi.result.manuscriptTruncated).toBe(false)

      // Evidence that is not in the manuscript, and a verdict against the
      // admin threshold, are both refused without a saved report.
      const inventedEvidence = await runResearchAiPreScreen(
        storedSubC, [cleanReviewer],
        {
          authorUserId: researcherC.id,
          aiCompleteJson: async () => JSON.stringify({
            summary: 'ملخص طويل بما يكفي لكن أدلته مخترعة من خارج متن البحث المرسل تماماً.',
            criteria: realAi.result.criteria.map((c) => ({ ...c, evidence: 'اقتباس مخترع لا يوجد في متن هذا البحث أبداً' })),
            strengths: ['قوة معلنة'], weaknesses: ['ضعف معلن'],
            requiredRevisions: ['تعديل مطلوب محدد'], recommendation: 'MINOR_REVISIONS',
            recommendedReviewerIds: [],
          }),
        },
      )
      expect(inventedEvidence.ok).toBe(false)
      const againstThreshold = await runResearchAiPreScreen(
        storedSubC, [cleanReviewer],
        {
          authorUserId: researcherC.id,
          acceptanceThreshold: 30,
          aiCompleteJson: async () => JSON.stringify({
            summary: 'ملخص طويل بما يكفي لكن توصيته قبول بدرجات متدنية تحت عتبة الإدارة.',
            criteria: realAi.result.criteria.map((c) => ({ ...c, score: 2 })),
            strengths: ['قوة معلنة'], weaknesses: ['ضعف معلن'],
            requiredRevisions: [], recommendation: 'ACCEPT', recommendedReviewerIds: [],
          }),
        },
      )
      expect(againstThreshold.ok).toBe(false)
      await raw.academicResearchSubmission.update({
        where: { id: storedSubC.id },
        data: { aiPreScreenJson: JSON.stringify(realAi.result), aiPreScreenedAt: new Date(), adminNote: 'ملاحظة داخلية سرية للإدارة فقط', viewsCount: 17, downloadsCount: 4 },
      })
    }

    // 6. Blind peer-review leak check: researcher GET MUST NEVER return assignments, aiPreScreenJson, fileKey, idCardFileKey, or adminNote!
    actor = researcherCActor
    const myResC = await myResearchRoute.GET()
    expect(myResC.status).toBe(200)
    const myJsonC = await myResC.json()
    expect(myJsonC.profile.idCardFileKey).toBeUndefined()
    const subDto = myJsonC.profile.submissions.find((s: any) => s.id === storedSubC.id)
    expect(subDto).toBeDefined()
    expect(subDto.assignments).toBeUndefined()
    expect(subDto.aiPreScreenJson).toBeUndefined()
    expect(subDto.aiPreScreenedAt).toBeUndefined()
    expect(subDto.fileKey).toBeUndefined()
    expect(subDto.storageProvider).toBeUndefined()
    expect(subDto.adminNote).toBeUndefined()
    expect(subDto.decisionReason).toBeNull()
    expect(subDto.viewsCount).toBe(17)
    expect(subDto.downloadsCount).toBe(4)

    // UPDATE_PROFILE answers with a whitelist, never the whole row.
    const profileUpdateC = await myResearchRoute.POST(jsonReq('/api/my/academic-research', 'POST', {
      action: 'UPDATE_PROFILE', titleAr: 'د.', specialization: 'التحول الرقمي',
    }))
    expect(profileUpdateC.status).toBe(200)
    const profileDtoC = (await profileUpdateC.json()).profile
    expect(profileDtoC.idCardFileKey).toBeUndefined()
    expect(profileDtoC.idCardProvider).toBeUndefined()
    expect(profileDtoC.revokedById).toBeUndefined()
    expect(profileDtoC.renewalPaymentId).toBeUndefined()
    expect(profileDtoC.admissionId).toBeUndefined()

    // A revised version invalidates the AI report that read the old file.
    actor = adminUser
    const askRevisionsC = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'REQUEST_REVISIONS_SUBMISSION',
      submissionId: storedSubC.id,
      reason: 'وسّع قائمة المراجع الحديثة واربطها بمناقشة النتائج',
    }))
    expect(askRevisionsC.status).toBe(200)
    actor = researcherCActor
    const revisionFd = new FormData()
    revisionFd.append('action', 'REVISE_SUBMISSION')
    revisionFd.append('submissionId', storedSubC.id)
    revisionFd.append('file', new File([Buffer.from(`${paperContent} مراجع موسعة: الحداد (2026).`, 'utf8')], 'digital-gov-v2.txt', { type: 'text/plain' }))
    const revisedC = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: revisionFd }))
    expect(revisedC.status).toBe(200)
    const afterRevisionC = await raw.academicResearchSubmission.findUniqueOrThrow({ where: { id: storedSubC.id } })
    expect(afterRevisionC.revisionNumber).toBe(storedSubC.revisionNumber + 1)
    expect(afterRevisionC.aiPreScreenJson).toBeNull()
    expect(afterRevisionC.aiPreScreenedAt).toBeNull()

    // Verdict/score matching, and the same reviewer never counts twice.
    actor = adminUser
    const assignCleanC = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'ASSIGN_REVIEWERS', submissionId: storedSubC.id, reviewerIds: [cleanReviewer.id],
    }))
    expect(assignCleanC.status).toBe(201)
    const cleanTokenC = (await assignCleanC.json()).assignments[0].reviewPath.split('/').pop()!
    const mismatchC = await reviewRoute.POST(
      jsonReq(`/api/research-review/${cleanTokenC}`, 'POST', {
        verdict: 'APPROVED',
        notes: 'قبول بدرجات متدنية جداً يجب أن يرفضه الخادم.',
        rubricScores: { originality: 1, methodology: 1, references: 1, resultsClarity: 1, language: 1 },
      }),
      { params: Promise.resolve({ token: cleanTokenC }) },
    )
    expect(mismatchC.status).toBe(400)
    expect((await mismatchC.json()).code).toBe('VERDICT_SCORE_MISMATCH')
    const approveCleanC = await reviewRoute.POST(
      jsonReq(`/api/research-review/${cleanTokenC}`, 'POST', {
        verdict: 'APPROVED',
        notes: 'بحث متماسك المنهجية والنتائج ويستحق النشر بعد التعديل.',
        rubricScores: { originality: 9, methodology: 9, references: 8, resultsClarity: 9, language: 9 },
      }),
      { params: Promise.resolve({ token: cleanTokenC }) },
    )
    expect(approveCleanC.status).toBe(200)
    const reassignSameC = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'ASSIGN_REVIEWERS', submissionId: storedSubC.id, reviewerIds: [cleanReviewer.id],
    }))
    expect(reassignSameC.status).toBe(409)
    expect((await reassignSameC.json()).code).toBe('ALREADY_REVIEWED_CURRENT_VERSION')
    const publishOneVoiceC = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'APPROVE_PUBLISH_SUBMISSION', submissionId: storedSubC.id,
    }))
    expect(publishOneVoiceC.status).toBe(409)
    expect((await publishOneVoiceC.json()).code).toBe('INSUFFICIENT_APPROVED_REVIEWERS')

    // 7. Clean UNPUBLISH_SUBMISSION hides published paper from public API without deleting it
    await raw.academicResearchSubmission.update({
      where: { id: storedSubC.id },
      data: { status: 'PUBLISHED', publishedAt: new Date(), paperSerial: `AACT-RES-2026-9${tag.slice(-3)}` },
    })
    actor = adminUser
    const unpubNoReason = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'UNPUBLISH_SUBMISSION',
      submissionId: storedSubC.id,
      reason: 'قصير',
    }))
    expect(unpubNoReason.status).toBe(400)

    const unpubOk = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'UNPUBLISH_SUBMISSION',
      submissionId: storedSubC.id,
      reason: 'سحب مؤقت لمراجعة ملاحظة تحريرية قبل إعادة النشر',
    }))
    expect(unpubOk.status).toBe(200)
    expect((await unpubOk.json()).submission.status).toBe('IN_REVIEW')
    const publicHidden = await publicResearchRoute.GET(jsonReq(`/api/public/academic-research?paperId=${encodeURIComponent(storedSubC.id)}`))
    expect(publicHidden.status).toBe(404)

    // 7b. Renewal has its own admin amount; the invoice answer is a whitelist.
    const renewalRulesPut = await programRulesRoute.PUT(jsonReq('/api/admin/program-rules', 'PUT', {
      programId,
      rules: {
        peerReviewFeeUsd: 110, fastTrackReviewFeeUsd: 195, standardReviewDays: 21,
        fastTrackReviewDays: 5, annualValidityMonths: 12, minReviewersForPublish: 2,
        renewalFeeUsd: 77, reviewAcceptanceThreshold: 30,
      },
    }))
    expect(renewalRulesPut.status).toBe(200)
    const renewalRules = await getAcademicResearchRules(raw)
    expect(renewalRules.renewalFeeUsd).toBe(77)
    expect(renewalRules.reviewAcceptanceThreshold).toBe(30)
    expect(renewalRules.renewalFeeUsd).not.toBe(renewalRules.accreditationFeeUsd)
    await raw.academicResearcherProfile.update({
      where: { id: profC!.id },
      data: { expiresAt: new Date(Date.now() + 10 * 86_400_000) },
    })
    actor = researcherCActor
    const renewalC = await myResearchRoute.POST(jsonReq('/api/my/academic-research', 'POST', { action: 'REQUEST_RENEWAL' }))
    expect(renewalC.status).toBe(201)
    const renewalInvoiceC = (await renewalC.json()).invoice
    expect(renewalInvoiceC.amount).toBe(77)
    expect(renewalInvoiceC.providerRef).toBeUndefined()
    expect(renewalInvoiceC.checkoutUrl).toBeUndefined()
    expect(renewalInvoiceC.manualApprovalNote).toBeUndefined()
    actor = adminUser

    // 8. Guarded manual RENEW_RESEARCHER: requires reason + blocks REVOKED unless allowReactivateRevoked === true
    const renewNoReason = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'RENEW_RESEARCHER',
      researcherId: profC!.id,
    }))
    expect(renewNoReason.status).toBe(400)

    await raw.academicResearcherProfile.update({
      where: { id: profC!.id },
      data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'إلغاء تجريبي لاختبار الحماية' },
    })
    const renewRevokedBlocked = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'RENEW_RESEARCHER',
      researcherId: profC!.id,
      reason: 'محاولة تجديد بدون تأكيد الاستعادة',
    }))
    expect(renewRevokedBlocked.status).toBe(409)
    expect((await renewRevokedBlocked.json()).code).toBe('REVOKED_REQUIRES_EXPLICIT_REINSTATE')

    const renewRevokedExplicit = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'RENEW_RESEARCHER',
      researcherId: profC!.id,
      reason: 'قرار إداري موثّق باستعادة الاعتماد بعد استيفاء المتطلبات',
      allowReactivateRevoked: true,
    }))
    expect(renewRevokedExplicit.status).toBe(200)
    expect((await renewRevokedExplicit.json()).researcher.status).toBe('ACTIVE')
  })

  pgTest('bot notes: expired researcher certificate on every verify surface, cron mirror, renewal, rejection reason, and resubmission conditions', async () => {
    const { activateAcademicResearcherFromAdmission } = await import('../../src/lib/academic-research')
    const mkUser = async (suffix: string, name: string) => {
      const u = await raw.user.create({ data: { email: `${tag}-${suffix}@example.test`, name, password: 'x', role: 'STUDENT', emailVerifiedAt: new Date() } })
      extraUserIds.push(u.id)
      return { id: u.id, name: u.name, email: u.email, role: u.role, emailVerifiedAt: u.emailVerifiedAt || new Date() }
    }
    const program = await ensureAcademicResearcherProgram(raw)
    const researcherD = await mkUser('researcher-d', 'د. ليلى الباحثة')
    const appD = await raw.admissionApplication.create({
      data: { reference: `AACT-RES-D-${tag.slice(-6)}`, userId: researcherD.id, programId: program.id, program: program.titleAr,
        fullName: researcherD.name, email: researcherD.email, phone: '+970599111222', country: 'فلسطين', education: 'PHD', status: 'APPROVED' },
    })
    const profD = await activateAcademicResearcherFromAdmission(raw, appD.id, adminUser)
    expect(profD).not.toBeNull()
    const certD = (await raw.academicResearcherProfile.findUnique({ where: { id: profD!.id }, include: { certificate: true } }))!.certificate!
    const w3c = async () => {
      const res = await w3cCertRoute.GET(jsonReq(`/api/verify/certificates/${certD.qrToken}`), { params: Promise.resolve({ token: certD.qrToken }) })
      expect(res.status).toBe(200)
      return res.json()
    }
    const verifySerial = async () => (await verifyCertRoute.GET(jsonReq(`/api/certificates/verify?serial=${encodeURIComponent(certD.serial)}`))).json()

    // Valid, then expired by the clock alone (status still ACTIVE, flag still true).
    expect((await w3c()).valid).toBe(true)
    await raw.academicResearcherProfile.update({ where: { id: profD!.id }, data: { expiresAt: new Date(Date.now() - 86_400_000) } })
    const expiredW3c = await w3c()
    expect(expiredW3c.valid).toBe(false)
    expect(expiredW3c.statusLabel).toContain('منتهية الصلاحية')
    expect(expiredW3c.credential.credentialStatus.status).toBe('revoked')
    expect((await verifySerial()).certificate.statusLabel).toContain('منتهية الصلاحية')

    // Cron mirrors expiry into the stored rows, writing no revocation.
    const oldSecret = process.env.CRON_SECRET
    process.env.CRON_SECRET = 'qa-245e-dummy'
    try {
      const cron = await remindersCronRoute.GET(jsonReq('/api/cron/academic-research-reminders', 'GET', undefined, { authorization: 'Bearer qa-245e-dummy' }))
      expect(cron.status).toBe(200)
      expect((await cron.json()).expiredResearchers).toBeGreaterThanOrEqual(1)
    } finally {
      if (oldSecret === undefined) delete process.env.CRON_SECRET
      else process.env.CRON_SECRET = oldSecret
    }
    expect((await raw.academicResearcherProfile.findUnique({ where: { id: profD!.id } }))!.status).toBe('EXPIRED')
    const sweptCert = await raw.certificate.findUnique({ where: { id: certD.id } })
    expect(sweptCert!.valid).toBe(false)
    expect(sweptCert!.revokedAt).toBeNull()
    // After the sweep it still reads expired, never revoked, on both routes.
    expect((await w3c()).statusLabel).toContain('منتهية الصلاحية')
    expect((await verifySerial()).certificate.statusLabel).toContain('منتهية الصلاحية')

    // A paid renewal after expiry restores the flag and every surface.
    actor = researcherD
    const renewReq = await myResearchRoute.POST(jsonReq('/api/my/academic-research', 'POST', { action: 'REQUEST_RENEWAL' }))
    expect([200, 201]).toContain(renewReq.status)
    const renewInvoice = (await renewReq.json()).invoice
    await raw.payment.update({ where: { id: renewInvoice.id }, data: { status: 'PAID', paidAt: new Date(), method: 'STRIPE' } })
    await renewAcademicResearcherAfterPayment(raw, renewInvoice.id, adminUser)
    expect((await raw.certificate.findUnique({ where: { id: certD.id } }))!.valid).toBe(true)
    expect((await w3c()).valid).toBe(true)
    expect((await verifySerial()).valid).toBe(true)

    // Revoked is revoked, not expired.
    actor = adminUser
    const revoke = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'REVOKE_RESEARCHER', researcherId: profD!.id, reason: 'إلغاء موثّق لاختبار مسارات التحقق',
    }))
    expect(revoke.status).toBe(200)
    const revokedW3c = await w3c()
    expect(revokedW3c.valid).toBe(false)
    expect(revokedW3c.statusLabel).toContain('ملغاة')
    expect((await verifySerial()).certificate.statusLabel).toContain('ملغاة')
    // Restore for the submission checks below.
    const reinstate = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'RENEW_RESEARCHER', researcherId: profD!.id, allowReactivateRevoked: true,
      reason: 'استعادة موثّقة بعد اختبار مسارات التحقق',
    }))
    expect(reinstate.status).toBe(200)
    expect((await w3c()).valid).toBe(true)

    // Rejected paper: same bytes refused linked and unlinked, no statement
    // refused, changed bytes with a statement accepted and linked.
    actor = researcherD
    const paperFd = (content: string, extra: Record<string, string> = {}) => {
      const fd = new FormData()
      fd.append('action', 'SUBMIT_RESEARCH')
      fd.append('track', 'PUBLICATION')
      fd.append('title', `بحث شروط إعادة التقديم ${tag}`)
      fd.append('abstract', 'ملخص علمي مفصل يتجاوز عشرين حرفاً لاختبار شروط إعادة التقديم.')
      fd.append('declaredPeerReviewed', 'true')
      fd.append('committeeNames', 'أ.د. محكّم أول، د. محكّمة ثانية')
      fd.append('file', new File([Buffer.from(content, 'utf8')], 'resubmission.txt', { type: 'text/plain' }))
      for (const [k, v] of Object.entries(extra)) fd.append(k, v)
      return fd
    }
    const submitPaper = (fd: FormData) => myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: fd }))
    const original = 'نص البحث الأصلي قبل الرفض مع منهجية ناقصة ومراجع قديمة.'
    const first = await submitPaper(paperFd(original))
    expect(first.status).toBe(201)
    const rejectedId = (await first.json()).submission.id
    await raw.academicResearchSubmission.update({ where: { id: rejectedId }, data: { status: 'REJECTED', decisionReason: 'المنهجية ناقصة والمراجع قديمة' } })
    const statement = 'أعدت كتابة المنهجية كاملة وأضفت مراجع حديثة وصححت جداول النتائج.'
    const sameLinked = await submitPaper(paperFd(original, { resubmissionOfId: rejectedId, changeStatement: statement }))
    expect(sameLinked.status).toBe(400)
    expect((await sameLinked.json()).code).toBe('RESEARCH_RESUBMISSION_SAME_FILE')
    const sameUnlinked = await submitPaper(paperFd(original))
    expect(sameUnlinked.status).toBe(400)
    expect((await sameUnlinked.json()).code).toBe('RESEARCH_RESUBMISSION_SAME_FILE')
    const changed = 'نص البحث المعدّل بعد الرفض: منهجية كاملة ومراجع 2024 و2025 وجداول مصححة.'
    const noStatement = await submitPaper(paperFd(changed, { resubmissionOfId: rejectedId }))
    expect(noStatement.status).toBe(400)
    expect((await noStatement.json()).code).toBe('RESEARCH_RESUBMISSION_STATEMENT_REQUIRED')
    const accepted = await submitPaper(paperFd(changed, { resubmissionOfId: rejectedId, changeStatement: statement }))
    expect(accepted.status).toBe(201)
    const acceptedId = (await accepted.json()).submission.id
    const claim = await raw.setting.findUnique({ where: { key: `RESEARCH_RESUBMISSION:${acceptedId}` } })
    expect(JSON.parse(claim!.value).resubmissionOfId).toBe(rejectedId)
    expect(JSON.parse(claim!.value).changeStatement).toBe(statement)
    expect(JSON.parse(claim!.value).fileSha256).not.toBe(JSON.parse(claim!.value).rejectedFileSha256)
    await raw.setting.deleteMany({ where: { key: `RESEARCH_RESUBMISSION:${acceptedId}` } })

    // Rejected researcher application: notification opens the researcher tab,
    // the verified admissions payload carries the reason (public does not),
    // and a new application needs a completion statement linked by the server.
    const applicantE = await mkUser('applicant-e', 'سامر المتقدم الجديد')
    const appE = await raw.admissionApplication.create({
      data: { reference: `AACT-RES-E-${tag.slice(-6)}`, userId: applicantE.id, programId: program.id, program: program.titleAr,
        fullName: applicantE.name, email: applicantE.email, phone: '+970599111333', country: 'فلسطين', education: 'MASTER', status: 'UNDER_REVIEW' },
    })
    actor = adminUser
    const rejectE = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'REJECT_APPLICATION', admissionId: appE.id, reason: 'الشهادة المصدّقة مفقودة من المرفقات',
    }))
    expect(rejectE.status).toBe(200)
    const notice = await raw.notification.findFirst({ where: { userId: applicantE.id, type: 'ACADEMIC_RESEARCH' }, orderBy: { createdAt: 'desc' } })
    expect(notice!.link).toBe('/?view=dashboard&tab=researcher')
    actor = researcherD
    const publicTrack = await (await admissionsRoute.GET(jsonReq(`/api/admissions?ref=${encodeURIComponent(appE.reference)}`))).json()
    expect(publicTrack.application.publicTracking).toBe(true)
    expect(publicTrack.application.rejectionReason).toBeUndefined()
    actor = applicantE
    const mine = await (await admissionsRoute.GET(jsonReq('/api/admissions?mine=1'))).json()
    expect(mine.applications.find((a: any) => a.id === appE.id).rejectionReason).toContain('الشهادة المصدّقة مفقودة')
    const applyFd = (extra: Record<string, string> = {}) => {
      const fd = new FormData()
      const fields: Record<string, string> = {
        fullName: applicantE.name, email: applicantE.email, phone: '+970599111333', country: 'فلسطين',
        education: 'MASTER', program: program.titleAr, programId: program.id,
        acknowledged: 'true', stagedUpload: 'true', ...extra,
      }
      for (const [k, v] of Object.entries(fields)) fd.append(k, v)
      return fd
    }
    const blankAgain = await admissionsRoute.POST(new NextRequest('http://localhost/api/admissions', { method: 'POST', body: applyFd() }))
    expect(blankAgain.status).toBe(400)
    expect((await blankAgain.json()).code).toBe('RESEARCHER_RESUBMISSION_STATEMENT_REQUIRED')
    const completed = await admissionsRoute.POST(new NextRequest('http://localhost/api/admissions', {
      method: 'POST', body: applyFd({ completionStatement: 'أرفقت الشهادة المصدّقة المفقودة وحدّثت السيرة الذاتية بالبحوث.' }),
    }))
    expect(completed.status).toBe(200)
    const newApp = await raw.admissionApplication.findUnique({ where: { reference: (await completed.json()).reference } })
    expect(newApp!.notes).toContain(appE.reference)
    expect(newApp!.notes).toContain('بيان الاستكمال')
    expect(newApp!.notes).toContain('الشهادة المصدّقة المفقودة')
  })
})
