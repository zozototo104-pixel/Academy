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
}))

const {
  ACADEMIC_RESEARCHER_SLUG,
  ensureAcademicResearcherProgram,
  getAcademicResearchRules,
  validateAcademicResearchFile,
} = await import('../../src/lib/academic-research')
const { markInvoicePaid } = await import('../../src/lib/settle-payment')
const { createPaymentWaiverCode, verifyPaymentWaiverCode, approvePaymentWaiver } = await import('../../src/lib/payment-waivers')
const adminResearchRoute = await import('../../src/app/api/admin/academic-research/route')
const myResearchRoute = await import('../../src/app/api/my/academic-research/route')
const reviewRoute = await import('../../src/app/api/research-review/[token]/route')
const publicResearchRoute = await import('../../src/app/api/public/academic-research/route')
const waiversRoute = await import('../../src/app/api/admin/payments/waivers/route')
const programRulesRoute = await import('../../src/app/api/admin/program-rules/route')
const verifyCertRoute = await import('../../src/app/api/certificates/verify/route')

function jsonReq(path: string, method = 'GET', body?: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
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
  const userIds = [adminUser.id, researcherA.id, researcherB.id]
  await raw.academicResearchReviewAssignment.deleteMany({ where: { submission: { userId: { in: userIds } } } }).catch(() => {})
  await raw.academicResearchSubmission.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await raw.academicResearcherProfile.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  if (createdReviewerIds.length) {
    await raw.academicResearchReviewer.deleteMany({ where: { id: { in: createdReviewerIds } } }).catch(() => {})
  }
  await raw.scholarshipGrantLink.deleteMany({ where: { definitionId: { in: createdPolicyIds } } }).catch(() => {})
  await raw.scholarshipGrantOperation.deleteMany({ where: { definitionId: { in: createdPolicyIds } } }).catch(() => {})
  await raw.scholarshipDefinition.deleteMany({ where: { id: { in: createdPolicyIds } } }).catch(() => {})
  await raw.paymentWaiverCode.deleteMany({ where: { payment: { userId: { in: userIds } } } }).catch(() => {})
  await raw.payment.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await raw.certificate.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await raw.admissionApplication.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await raw.notification.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await raw.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {})
  await raw.$disconnect()
})

describe('Academic Research & Peer Review — File Validation', () => {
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
})

describe('Academic Research & Peer Review — Full PostgreSQL Integration', () => {
  pgTest('end-to-end flow: admission rules fee, researcher scholarships/waivers, annual activation, publication, peer review, reviewer link, revoke & delete with reason', async () => {
    // 1. Configure Peer Review Fee in Admission Rules (125$)
    actor = adminUser
    const rulesRes = await programRulesRoute.PUT(jsonReq('/api/admin/program-rules', 'PUT', {
      programId,
      rules: { peerReviewFeeUsd: 125, annualValidityMonths: 12, requiredDocuments: ['FLOW_DOC_1', 'FLOW_DOC_2'] },
    }))
    expect(rulesRes.status).toBe(200)
    const rules = await getAcademicResearchRules(raw)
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
    expect(profileB!.certificate?.type).toBe('ACADEMIC_RESEARCHER')
    expect(profileB!.certificate?.valid).toBe(true)

    // 5. Researcher A settles accreditation invoice via normal payment (`markInvoicePaid`)
    const paidA = await markInvoicePaid(approveAData.invoice.invoiceNo, 'STRIPE', { actor: adminUser })
    expect(paidA.ok).toBe(true)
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
      rules: { peerReviewFeeUsd: 200, annualValidityMonths: 12 },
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

    // Assign reviewer -> sends email & returns tokenized review link
    const assignRes = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'ASSIGN_REVIEWERS',
      submissionId: peerJson.submission.id,
      reviewerIds: [reviewer.id],
    }))
    expect(assignRes.status).toBe(201)
    const assignJson = await assignRes.json()
    const reviewPath: string = assignJson.assignments[0].reviewPath
    const rawToken = reviewPath.split('/').pop()!
    expect(sentEmails.some((e) => e.to === reviewer.email && e.event === 'RESEARCH_REVIEWER_INVITED')).toBe(true)

    // External reviewer reads paper, downloads manuscript, and submits verdict WITHOUT login
    const revGet = await reviewRoute.GET(jsonReq(`/api/research-review/${rawToken}`), { params: Promise.resolve({ token: rawToken }) })
    expect(revGet.status).toBe(200)
    const revDl = await reviewRoute.GET(jsonReq(`/api/research-review/${rawToken}?download=1`), { params: Promise.resolve({ token: rawToken }) })
    expect(revDl.status).toBe(200)

    const revPost = await reviewRoute.POST(
      jsonReq(`/api/research-review/${rawToken}`, 'POST', {
        verdict: 'REVISIONS_REQUIRED',
        notes: 'البحث ممتاز علمياً لكن يرجى إضافة مقارنة مرجعية في الفصل الثالث.',
      }),
      { params: Promise.resolve({ token: rawToken }) },
    )
    expect(revPost.status).toBe(200)

    // Re-submitting same token is blocked (409)
    const revPostDup = await reviewRoute.POST(
      jsonReq(`/api/research-review/${rawToken}`, 'POST', { verdict: 'APPROVED', notes: 'محاولة تكرار غير مسموحة' }),
      { params: Promise.resolve({ token: rawToken }) },
    )
    expect(revPostDup.status).toBe(409)

    // Admin requests revisions -> Researcher uploads revised version without paying again -> Admin publishes
    const reqRev = await adminResearchRoute.POST(jsonReq('/api/admin/academic-research', 'POST', {
      action: 'REQUEST_REVISIONS_SUBMISSION',
      submissionId: peerJson.submission.id,
      reason: 'يرجى تطبيق ملاحظات المحكّم وإعادة الرفع',
    }))
    expect(reqRev.status).toBe(200)

    actor = researcherA
    const fdRevise = new FormData()
    fdRevise.append('action', 'REVISE_SUBMISSION')
    fdRevise.append('submissionId', peerJson.submission.id)
    fdRevise.append('file', new File([makeFakePdf('Revised v2')], 'ai-gov-v2.pdf', { type: 'application/pdf' }))
    const reviseRes = await myResearchRoute.POST(new NextRequest('http://localhost/api/my/academic-research', { method: 'POST', body: fdRevise }))
    expect(reviseRes.status).toBe(200)
    const revisedJson = await reviseRes.json()
    expect(revisedJson.submission.revisionNumber).toBe(2)
    expect(revisedJson.submission.status).toBe('IN_REVIEW')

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
  })
})
