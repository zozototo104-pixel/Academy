// Comprehensive exam phase 2 — admin routes (candidates + invitations).
// Real route code; only the DB/auth/audit/mail/WhatsApp/storage are faked.
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

let exams: any[] = []
let candidates: any[] = []
let invitations: any[] = []
let attempts: any[] = []
let certificates: any[] = []
let users: any[] = []
let enrollments: any[] = []
let payments: any[] = []
let auditRows: any[] = []
let archivedWhatsApps: any[] = []
let sentInviteRecipients: string[] = []
let sentInviteCallbacks: string[] = []
let beforeInviteEmail: (() => Promise<void>) | null = null
let inviteEmailCalls = 0
let beforeInviteWhatsApp: (() => Promise<void>) | null = null
let inviteLockError: unknown = null
let failInviteEmailCheckpoint = false
let failInviteWhatsAppClaim = false
let failInviteFinalWrite = false
let settings: Record<string, string> = {}
let serialSeq = 41
let seq = 0

const programs = [
  { id: 'prog-1', titleAr: 'برنامج المعادلة', titleEn: 'Equivalency Program', slug: 'training-certificates-equivalency', category: 'SERVICE' },
  { id: 'spec-1', titleAr: 'دكتوراه في إدارة الأعمال', titleEn: 'PhD in Business Administration', category: 'DOCTORATE' },
]

const fakeDb: any = {
  $transaction: async (work: (tx: any) => Promise<any>) => work(fakeDb),
  $queryRaw: async () => {
    if (inviteLockError) throw inviteLockError
    return [{ value: ++serialSeq }]
  },
  setting: {
    findUnique: async ({ where }: any) => (settings[where?.key] ? { key: where.key, value: settings[where.key] } : null),
    createMany: async ({ data }: any) => {
      let count = 0
      for (const row of data) { if (settings[row.key] === undefined) { settings[row.key] = row.value; count++ } }
      return { count }
    },
    update: async ({ where, data }: any) => { if (settings[where.key] === undefined) throw new Error('NOT_FOUND'); settings[where.key] = data.value; return { key: where.key, value: data.value } },
    updateMany: async ({ where, data }: any) => {
      if (settings[where.key] === undefined || (where.value !== undefined && settings[where.key] !== where.value)) return { count: 0 }
      settings[where.key] = data.value
      return { count: 1 }
    },
  },
  program: {
    findUnique: async ({ where }: any) => {
      const p = programs.find((x) => x.id === where?.id)
      return p ? { ...p } : null
    },
  },
  comprehensiveExam: {
    findUnique: async ({ where }: any) => {
      const row = exams.find((e) => e.id === where?.id) || null
      if (!row) return null
      const spec = row.specializationProgramId ? programs.find((p) => p.id === row.specializationProgramId) : null
      return { ...row, specializationProgram: spec ? { id: spec.id, titleAr: spec.titleAr, titleEn: spec.titleEn, category: spec.category } : null }
    },
    findFirst: async ({ where }: any = {}) =>
      exams.find((e) => (!where?.programId || e.programId === where.programId) && (!where?.status || e.status === where.status) && (!where?.specializationProgramId || e.specializationProgramId === where.specializationProgramId)) || null,
  },
  comprehensiveExamCandidate: {
    findFirst: async ({ where, include }: any = {}) => {
      const row =
        candidates.find(
          (c) =>
            (!where?.id || (typeof where.id === 'object' ? c.id !== where.id.not : c.id === where.id)) &&
            (!where?.examId || c.examId === where.examId) &&
            (!where?.nationalId || c.nationalId === where.nationalId) &&
            (!where?.status?.not || c.status !== where.status.not) &&
            (!where?.id?.not || c.id !== where.id.not) &&
            (!where?.OR || where.OR.some((cond: any) =>
              (cond.nationalId !== undefined && c.nationalId === cond.nationalId) ||
              (cond.email?.equals !== undefined && c.email.toLowerCase() === cond.email.equals.toLowerCase()))),
        ) || null
      if (!row) return null
      if (include?.exam) {
        const exam = exams.find((e) => e.id === row.examId)
        return { ...row, exam: exam ? { id: exam.id, programId: exam.programId, specializationProgramId: exam.specializationProgramId, title: exam.title, status: exam.status } : null }
      }
      return { ...row }
    },
    findMany: async ({ where }: any = {}) => {
      const rows = candidates.filter((c) => !where?.examId || c.examId === where.examId)
      return rows.map((c) => ({
        ...c,
        manualPayment: payments.find((p) => p.comprehensiveExamCandidateId === c.id) || null,
        invitations: invitations.filter((i) => i.candidateId === c.id).sort((a, b) => b.createdAt - a.createdAt).slice(0, 1),
        _count: { invitations: invitations.filter(i => i.candidateId === c.id && (['NOT_ATTEMPTED', 'SENDING', 'UNKNOWN'].includes(i.emailStatus) || ['NOT_ATTEMPTED', 'SENDING', 'UNKNOWN'].includes(i.whatsappStatus))).length },
        attempts: attempts.filter((a) => a.candidateId === c.id).sort((a, b) => b.createdAt - a.createdAt).slice(0, 1),
      }))
    },
    create: async ({ data }: any) => {
      const row = { id: `cand-${++seq}`, status: 'PENDING_REVIEW', reviewedById: null, reviewedAt: null, rejectedReason: null, createdAt: new Date(), updatedAt: new Date(), ...data }
      candidates.push(row)
      return row
    },
    update: async ({ where, data }: any) => {
      const row = candidates.find((c) => c.id === where?.id && (!where.status || c.status === where.status))
      if (!row) throw Object.assign(new Error('NOT_FOUND'), { code: 'P2025' })
      Object.assign(row, data, { updatedAt: new Date() })
      return row
    },
  },
  whatsAppConversationMessage: {
    updateMany: async ({ where, data }: any) => {
      const rows = archivedWhatsApps.filter(row => row.whatsappMessageId === where.whatsappMessageId && where.status.in.includes(row.status))
      for (const row of rows) Object.assign(row, data)
      return { count: rows.length }
    },
  },
  comprehensiveExamInvitation: {
    findMany: async ({ where }: any = {}) => invitations.filter((i) => !where?.candidateId || i.candidateId === where.candidateId).sort((a, b) => b.createdAt - a.createdAt),
    findFirst: async ({ where, include }: any = {}) => {
      const row =
        invitations.find(
          (i) =>
            (!where?.id || (typeof where.id === 'object' ? i.id !== where.id.not : i.id === where.id)) &&
            (!where?.candidateId || i.candidateId === where.candidateId) &&
            (!where?.status || i.status === where.status) &&
            (!where?.OR || where.OR.some((condition: Record<string, unknown>) => Object.entries(condition).every(([key, value]) => i[key] === value))),
        ) || null
      if (!row) return null
      if (include?.candidate) {
        const cand = candidates.find((c) => c.id === row.candidateId)
        return { ...row, candidate: cand ? { id: cand.id, fullName: cand.fullName, email: cand.email, phone: cand.phone, examId: cand.examId, admissionApplicationId: cand.admissionApplicationId ?? null, userId: cand.userId ?? null } : null }
      }
      return row
    },
    create: async ({ data }: any) => {
      const row = { id: `inv-${++seq}`, emailStatus: null, emailError: null, whatsappStatus: null, whatsappError: null, lastSentAt: null, createdAt: new Date(), updatedAt: new Date(), ...data }
      invitations.push(row)
      return row
    },
    update: async ({ where, data }: any) => {
      if (failInviteFinalWrite && data.whatsappStatus !== undefined) throw new Error('synthetic final write interruption')
      const row = invitations.find((i) => Object.entries(where || {}).every(([key, value]) => i[key] === value))
      if (!row) throw Object.assign(new Error('NOT_FOUND'), { code: 'P2025' })
      Object.assign(row, data, { updatedAt: new Date() })
      return row
    },
    updateMany: async ({ where, data }: any) => {
      if (failInviteEmailCheckpoint && where?.emailStatus === 'SENDING' && where?.whatsappStatus === 'NOT_ATTEMPTED') throw new Error('synthetic checkpoint interruption')
      if (failInviteWhatsAppClaim && where?.whatsappStatus === 'NOT_ATTEMPTED' && data.whatsappStatus === 'SENDING') throw new Error('synthetic WhatsApp reservation interruption')
      const rows = invitations.filter((i) => (!where?.id || i.id === where.id) && (!where?.candidateId || i.candidateId === where.candidateId) && (!where?.status || i.status === where.status) && (where?.emailStatus === undefined || i.emailStatus === where.emailStatus) && (where?.emailError === undefined || i.emailError === where.emailError) && (where?.whatsappStatus === undefined || i.whatsappStatus === where.whatsappStatus) && (where?.whatsappError === undefined || i.whatsappError === where.whatsappError))
      for (const row of rows) Object.assign(row, data, { updatedAt: new Date() })
      return { count: rows.length }
    },
  },
  comprehensiveExamAttempt: {
    count: async ({ where }: any) => attempts.filter(a => a.candidateId === where.candidateId).length,
    findFirst: async ({ where }: any = {}) =>
      attempts.find(
        (a) =>
          (!where?.candidateId || a.candidateId === where.candidateId) &&
          (!where?.status || a.status === where.status) &&
          (where?.passed === undefined || a.passed === where.passed),
      ) || null,
  },
  certificate: {
    findFirst: async ({ where }: any = {}) => {
      const rows = certificates.filter((c) => {
        if (where?.enrollment?.programId && c.programId !== where.enrollment.programId) return false
        if (where?.user?.email && c.userEmail !== where.user.email) return false
        if (where?.type && c.type !== where.type) return false
        if (where?.enrollmentId && c.enrollmentId !== where.enrollmentId) return false
        if (Array.isArray(where?.OR)) {
          const ok = where.OR.some((cond: any) => (cond.legacy === true && c.legacy === true) || (cond.type && c.type === cond.type))
          if (!ok) return false
        }
        if (where?.comprehensiveExam) {
          const ce = where.comprehensiveExam
          if (ce.specializationProgramId !== undefined && c.specializationProgramId !== ce.specializationProgramId) return false
          if (ce.programId !== undefined && c.examProgramId !== ce.programId) return false
        }
        return true
      })
      return rows[0] || null
    },
    findMany: async ({ where }: any = {}) => {
      const rows = certificates.filter((c) => {
        if (where?.type && c.type !== where.type) return false
        if (where?.comprehensiveExamId && c.comprehensiveExamId !== where.comprehensiveExamId) return false
        if (where?.user?.email?.in && !where.user.email.in.includes(c.userEmail)) return false
        return true
      })
      return rows.map((c) => ({ ...c, user: { email: c.userEmail } }))
    },
    create: async ({ data }: any) => {
      const row = { id: `cert-${++seq}`, ...data }
      certificates.push(row)
      return row
    },
  },
  user: {
    findUnique: async ({ where }: any = {}) => users.find((u) => (where?.id ? u.id === where.id : u.email === where?.email)) || null,
    create: async ({ data }: any) => {
      const row = { id: `created-user-${++seq}`, country: null, ...data }
      users.push(row)
      return row
    },
    update: async ({ where, data }: any) => {
      const row = users.find((u) => u.id === where?.id)
      Object.assign(row, data)
      return row
    },
  },
  enrollment: {
    upsert: async ({ create, update }: any) => {
      const row = { id: `enr-${++seq}`, ...create, ...update }
      enrollments.push(row)
      return row
    },
    update: async ({ where, data }: any) => {
      const row = enrollments.find((e) => e.id === where?.id)
      Object.assign(row, data)
      return row
    },
  },
  payment: {
    findFirst: async ({ where }: any = {}) =>
      payments.find(
        (p) =>
          (!where?.admissionId || p.admissionId === where.admissionId) &&
          (!where?.comprehensiveExamCandidateId || p.comprehensiveExamCandidateId === where.comprehensiveExamCandidateId) &&
          (!where?.purpose || p.purpose === where.purpose) &&
          (!where?.status || (typeof where.status === 'string' ? p.status === where.status : (!where.status.in || where.status.in.includes(p.status)))),
      ) || null,
    findUnique: async ({ where }: any = {}) =>
      payments.find((p) => (where.id ? p.id === where.id : p.invoiceNo === where.invoiceNo)) || null,
    create: async ({ data }: any) => {
      const row = { id: `pay-${++seq}`, receiptNo: null, ...data }
      payments.push(row)
      return row
    },
    updateMany: async ({ where, data }: any) => {
      const row = payments.find((p) => p.id === where.id && (!where.status || p.status === where.status))
      if (!row) return { count: 0 }
      Object.assign(row, data)
      return { count: 1 }
    },
    findMany: async ({ where }: any = {}) =>
      payments.filter(
        (p) =>
          (!where?.admissionId?.in || where.admissionId.in.includes(p.admissionId)) &&
          (!where?.admissionId || where.admissionId.in || p.admissionId === where.admissionId) &&
          (!where?.purpose || p.purpose === where.purpose) &&
          (!where?.status?.in || where.status.in.includes(p.status)),
      ),
  },
  auditLog: {
    create: async ({ data }: any) => {
      const row = { id: `audit-${++seq}`, ...data }
      auditRows.push(row)
      return row
    },
  },
}

mock.module('@/lib/db', () => ({ db: fakeDb }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => ({ id: 'admin-1', name: 'مدير الاختبار', role: 'ADMIN' }) }))
mock.module('@/lib/notify', () => ({ audit: async () => null, notify: async () => null }))
mock.module('@/lib/mailer', () => ({
  emailTemplate: (t: string, b: string) => `<h1>${t}</h1>${b}`,
  sendEmailDetailed: async (input: { event?: string }) => {
    if (input.event === 'COMPREHENSIVE_EXAM_INVITE') {
      inviteEmailCalls++
      if (beforeInviteEmail) await beforeInviteEmail()
    }
    return 'SENT'
  },
  emailPaymentReceipt: async () => true,
}))
mock.module('@/lib/settings', () => ({
  nextInvoiceNo: async () => `AACT-INV-2026-${String(payments.length + 1).padStart(4, '0')}`,
}))
mock.module('@/lib/settle-payment', () => ({
  markInvoicePaid: async (invoiceNo: string, method: string) => {
    const payment = payments.find((p) => p.invoiceNo === invoiceNo)
    if (!payment) return { ok: false, error: 'INVOICE_NOT_FOUND' }
    if (payment.status === 'UNPAID') {
      payment.status = 'PAID'
      payment.method = method
      payment.receiptNo = `AACT-REC-2026-${String(payments.length).padStart(4, '0')}`
    }
    return { ok: true, payment, receiptNo: payment.receiptNo }
  },
}))
mock.module('@/lib/whatsapp-cloud', () => ({
  sendOfficialWhatsAppTemplate: async (to: string, _template: string, _params: string[], options?: { callbackData?: string; beforeRequest?: (senderPhoneNumberId: string) => void | Promise<void> }) => {
    await options?.beforeRequest?.('synthetic-meta-sender')
    sentInviteRecipients.push(to)
    sentInviteCallbacks.push(options?.callbackData || '')
    await beforeInviteWhatsApp?.()
    return { messages: [{ id: 'mock-invite-' + sentInviteRecipients.length }] }
  },
}))
mock.module('@/lib/whatsapp-conversations', () => ({
  recordWhatsAppOutboundMessage: async (args: any) => {
    archivedWhatsApps.push({ ...args, status: args.status || 'SENT' })
    return { id: 'conversation-for-exam-invite' }
  },
}))
mock.module('@/lib/storage', () => ({
  storeFileBuffer: async (input: any) => ({ key: `comprehensive-exam-candidates/test-${input.fileName}`, mimeType: input.mimeType, size: input.buffer.length }),
  getStorageDownloadPathForKey: (key: string) => `/api/files/${key}`,
}))

const candidatesRoute = await import('../../src/app/api/admin/comprehensive-exams/[id]/candidates/route')
const candidateRoute = await import('../../src/app/api/admin/comprehensive-exams/[id]/candidates/[candidateId]/route')
const invitationsRoute = await import('../../src/app/api/admin/comprehensive-exams/[id]/candidates/[candidateId]/invitations/route')
const invitationRoute = await import('../../src/app/api/admin/comprehensive-exams/[id]/candidates/[candidateId]/invitations/[invitationId]/route')

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

function reset() {
  // Password setup must build a real absolute URL; CI intentionally has no public origin.
  process.env.NEXT_PUBLIC_APP_URL = 'https://academy.example.test'
  exams = [{ id: 'exam-1', programId: 'prog-1', specializationProgramId: 'spec-1', title: 'الامتحان الشامل — إدارة الأعمال', status: 'READY', durationMin: 120, passScore: 60 }]
  candidates = []
  invitations = []
  attempts = []
  certificates = []
  users = [
    { id: 'user-1', email: 'a@b.com', role: 'STUDENT' },
    { id: 'user-2', email: 'other@b.com', role: 'STUDENT' },
    { id: 'user-3', email: 'admin@b.com', role: 'ADMIN' },
  ]
  enrollments = []
  payments = []
  auditRows = []
  archivedWhatsApps = []
  sentInviteRecipients = []
  sentInviteCallbacks = []
  inviteEmailCalls = 0
  beforeInviteEmail = null
  beforeInviteWhatsApp = null
  inviteLockError = null
  failInviteEmailCheckpoint = false
  failInviteWhatsAppClaim = false
  failInviteFinalWrite = false
  settings = { COMPREHENSIVE_EXAM_WHATSAPP_TEMPLATE: 'comprehensive_exam_invite_ar' }
  serialSeq = 41
  seq = 0
}

function candidateForm(over: Record<string, string> = {}) {
  const form = new FormData()
  form.append('fullName', over.fullName || 'أحمد محمد')
  form.append('nationalId', over.nationalId || '123456789')
  form.append('email', over.email || 'a@b.com')
  form.append('phone', over.phone || '0599123456')
  form.append('certificateFile', new File([png], 'cert.png', { type: 'image/png' }))
  form.append('idDocumentFile', new File([png], 'id.png', { type: 'image/png' }))
  return form
}

function ctx(examId = 'exam-1', candidateId = ''): { params: Promise<{ id: string; candidateId: string }> } {
  return { params: Promise.resolve({ id: examId, candidateId }) }
}

function seedApprovedCandidate(over: any = {}) {
  const c = {
    id: `cand-${++seq}`,
    examId: 'exam-1',
    fullName: 'أحمد محمد',
    nationalId: '123456789',
    email: 'a@b.com',
    phone: '+12025550100',
    externalCertificateFileKey: 'k1',
    externalCertificateFileName: 'cert.png',
    idDocumentFileKey: 'k2',
    idDocumentFileName: 'id.png',
    status: 'APPROVED',
    rejectedReason: null,
    submittedBy: 'CANDIDATE',
    reviewedById: 'admin-1',
    reviewedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  }
  candidates.push(c)
  return c
}

beforeEach(reset)

describe('admin candidates — create (admin entry)', () => {
  test('creates a candidate as ADMIN with stored files', async () => {
    const req = new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/candidates', { method: 'POST', body: candidateForm() })
    const res = await candidatesRoute.POST(req, ctx())
    expect(res.status).toBe(201)
    const data = await res.json()
    expect(data.candidate.submittedBy).toBe('ADMIN')
    expect(data.candidate.status).toBe('PENDING_REVIEW')
    expect(data.candidate.externalCertificateFileKey).toContain('comprehensive-exam-candidates/')
    expect(candidates.length).toBe(1)
  })
  test('duplicate national id on the same exam is 409', async () => {
    seedApprovedCandidate()
    const req = new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/candidates', {
      method: 'POST',
      body: candidateForm({ email: 'other@b.com' }),
    })
    const res = await candidatesRoute.POST(req, ctx())
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('NATIONAL_ID_DUPLICATE')
  })
  test('duplicate graduate email is 409', async () => {
    certificates.push({ type: 'PROGRAM_COMPLETION', legacy: true, userEmail: 'a@b.com', enrollmentId: 'e1', programId: 'spec-1' })
    const req = new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/candidates', {
      method: 'POST',
      body: candidateForm({ nationalId: '987654321' }),
    })
    const res = await candidatesRoute.POST(req, ctx())
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('EMAIL_ALREADY_GRADUATE')
  })
  test('non-READY exam refuses new candidates', async () => {
    exams[0].status = 'DRAFT'
    const req = new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/candidates', { method: 'POST', body: candidateForm() })
    const res = await candidatesRoute.POST(req, ctx())
    expect(res.status).toBe(409)
  })
  test('existing student account is linked without creating a duplicate', async () => {
    const req = new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/candidates', { method: 'POST', body: candidateForm() })
    const res = await candidatesRoute.POST(req, ctx())
    expect(res.status).toBe(201)
    const data = await res.json()
    expect(data.candidate.userId).toBe('user-1')
    expect(data.userCreated).toBe(false)
    expect(data.emailStatus).toBe('SKIPPED_EXISTING_USER')
    expect(users.length).toBe(3)
  })
  test('unknown email creates a student account and sends secure login setup instructions', async () => {
    const req = new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/candidates', {
      method: 'POST',
      body: candidateForm({ email: 'ghost@b.com' }),
    })
    const res = await candidatesRoute.POST(req, ctx())
    expect(res.status).toBe(201)
    const data = await res.json()
    expect(data.userCreated).toBe(true)
    expect(data.emailStatus).toBe('SENT')
    const student = users.find((u) => u.email === 'ghost@b.com')
    expect(student.role).toBe('STUDENT')
    expect(student.status).toBe('ACTIVE')
    expect(student.password).not.toBe('123456')
    expect(student.passwordResetTokenHash).toBeTruthy()
    expect(student.passwordResetExpiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000)
    expect(data.candidate.userId).toBe(student.id)
    expect(users).toHaveLength(4)
  })
  test('non-student account is 409 NON_STUDENT_ACCOUNT', async () => {
    const req = new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/candidates', {
      method: 'POST',
      body: candidateForm({ email: 'admin@b.com' }),
    })
    const res = await candidatesRoute.POST(req, ctx())
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('NON_STUDENT_ACCOUNT')
  })
})

describe('admin candidates — list shows the invite gate', () => {
  test('unpaid application and admin-entered candidates both require payment before an invite', async () => {
    seedApprovedCandidate({ admissionApplicationId: 'adm-1' })
    seedApprovedCandidate({ id: 'cand-manual', nationalId: '987654321', email: 'other@b.com', submittedBy: 'ADMIN', admissionApplicationId: null })
    const req = new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/candidates')
    const res = await candidatesRoute.GET(req, { params: Promise.resolve({ id: 'exam-1' }) })
    expect(res.status).toBe(200)
    const data = await res.json()
    const fromApplication = data.candidates.find((c: any) => c.admissionApplicationId === 'adm-1')
    const manual = data.candidates.find((c: any) => c.id === 'cand-manual')
    expect(fromApplication.serviceFeePaid).toBe(false)
    expect(fromApplication.inviteBlockedReason).toBe('PAYMENT_REQUIRED')
    expect(manual.serviceFeePaid).toBe(false)
    expect(manual.inviteBlockedReason).toBe('PAYMENT_REQUIRED')
    payments.push({ id: 'pay-direct', comprehensiveExamCandidateId: manual.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 88, invoiceNo: 'AACT-INV-2026-0065', receiptNo: 'AACT-REC-2026-0065' })
    const afterPaid = await (await candidatesRoute.GET(req, { params: Promise.resolve({ id: 'exam-1' }) })).json()
    const paidCandidate = afterPaid.candidates.find((c: any) => c.id === manual.id)
    expect(paidCandidate.serviceFeePaid).toBe(true)
    expect(paidCandidate.inviteBlockedReason).toBe(null)
    expect(paidCandidate.manualPayment.receiptNo).toBe('AACT-REC-2026-0065')
  })
  test('a PAID fee clears the gate; a DRAFT exam blocks everyone with EXAM_NOT_READY', async () => {
    payments.push({ id: 'pay-1', admissionId: 'adm-1', purpose: 'SERVICE_FEE', status: 'PAID' })
    seedApprovedCandidate({ admissionApplicationId: 'adm-1' })
    const req = new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/candidates')
    const paid = await (await candidatesRoute.GET(req, { params: Promise.resolve({ id: 'exam-1' }) })).json()
    expect(paid.candidates[0].serviceFeePaid).toBe(true)
    expect(paid.candidates[0].inviteBlockedReason).toBe(null)
    exams[0].status = 'DRAFT'
    const draft = await (await candidatesRoute.GET(req, { params: Promise.resolve({ id: 'exam-1' }) })).json()
    expect(draft.candidates[0].inviteBlockedReason).toBe('EXAM_NOT_READY')
  })
  test('the candidates list returns the saved stamp layout for a passed candidate', async () => {
    const c = seedApprovedCandidate()
    attempts.push({ id: 'att-1', candidateId: c.id, status: 'GRADED', passed: true, score: 80, startedAt: new Date(), submittedAt: new Date(), createdAt: new Date() })
    const dragged = JSON.stringify({ qr: { x: 72, y: 30, size: 22, visible: true }, serial: { x: 72, y: 44, width: 34, fontSize: 1.6, visible: true } })
    certificates.push({ id: 'cert-1', type: 'COMPREHENSIVE_EXAM', comprehensiveExamId: 'exam-1', userEmail: 'a@b.com', serial: 'AACT-C-2026-00042', uploadedFileKey: 'k', stampedFileKey: 's', qrPosition: dragged, qrSize: 'CUSTOM' })
    const req = new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/candidates')
    const res = await candidatesRoute.GET(req, { params: Promise.resolve({ id: 'exam-1' }) })
    expect(res.status).toBe(200)
    const data = await res.json()
    const row = data.candidates.find((x: any) => x.id === c.id)
    expect(row.attempt.certificateSerial).toBe('AACT-C-2026-00042')
    expect(row.attempt.certificateQrPosition).toBe(dragged)
    expect(row.attempt.certificateQrSize).toBe('CUSTOM')
  })
})

describe('admin candidates — review', () => {
  test('approve moves PENDING_REVIEW to APPROVED', async () => {
    const c = seedApprovedCandidate({ status: 'PENDING_REVIEW', reviewedById: null, reviewedAt: null })
    const req = new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ action: 'approve' }) })
    const res = await candidateRoute.PATCH(req, ctx('exam-1', c.id))
    expect(res.status).toBe(200)
    expect(candidates[0].status).toBe('APPROVED')
  })
  test('reject without a reason is 400; with a reason it is REJECTED', async () => {
    const c = seedApprovedCandidate({ status: 'PENDING_REVIEW', reviewedById: null, reviewedAt: null })
    const bad = new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ action: 'reject' }) })
    expect((await candidateRoute.PATCH(bad, ctx('exam-1', c.id))).status).toBe(400)
    const ok = new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ action: 'reject', rejectedReason: 'الشهادة غير واضحة' }) })
    const res = await candidateRoute.PATCH(ok, ctx('exam-1', c.id))
    expect(res.status).toBe(200)
    expect(candidates[0].status).toBe('REJECTED')
    expect(candidates[0].rejectedReason).toBe('الشهادة غير واضحة')
  })
  test('simultaneous approve/reject clicks cannot both change a candidate', async () => {
    const c = seedApprovedCandidate({ status: 'PENDING_REVIEW', reviewedById: null, reviewedAt: null })
    const responses = await Promise.all([
      candidateRoute.PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ action: 'approve' }) }), ctx('exam-1', c.id)),
      candidateRoute.PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ action: 'reject', rejectedReason: 'ملف مرفوض' }) }), ctx('exam-1', c.id)),
    ])
    expect(responses.map((res) => res.status).sort()).toEqual([200, 409])
    expect(['APPROVED', 'REJECTED']).toContain(candidates[0].status)
  })
  test('a second review of the same candidate is 409', async () => {
    const c = seedApprovedCandidate({ status: 'APPROVED' })
    const req = new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ action: 'approve' }) })
    expect((await candidateRoute.PATCH(req, ctx('exam-1', c.id))).status).toBe(409)
  })
})

describe('admin candidate correction', () => {
  test('corrects a synthetic phone and keeps the approved candidate, receipt and result', async () => {
    const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100', updatedAt: new Date('2026-01-01') })
    users[0].phone = c.phone
    payments.push({ id: 'receipt-fixture', comprehensiveExamCandidateId: c.id, status: 'PAID', amount: 50 })
    attempts.push({ id: 'result-fixture', candidateId: c.id, status: 'GRADED', passed: true, score: 85, createdAt: new Date() })
    const protectedRecords = JSON.stringify({ payments, attempts, certificates })
    const revision = c.updatedAt.toISOString()
    const req = new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({
      action: 'edit', expectedUpdatedAt: revision, phone: '+12025550101', reason: 'Synthetic phone correction',
    }) })
    const res = await candidateRoute.PATCH(req, ctx('exam-1', c.id))
    expect(res.status).toBe(200)
    expect(c.phone).toBe('+12025550101')
    expect(users[0].phone).toBe(c.phone)
    expect(c.status).toBe('APPROVED')
    expect(JSON.stringify({ payments, attempts, certificates })).toBe(protectedRecords)
    expect(auditRows).toHaveLength(1)
    const list = await candidatesRoute.GET(new NextRequest('http://localhost/x'), ctx())
    expect(list.status).toBe(200)
    expect((await list.json()).candidates[0].phone).toBe(c.phone)
  })
})

describe('candidate correction safety', () => {
  const edit = (c: any, changes: Record<string, unknown> = {}) =>
    candidateRoute.PATCH(new NextRequest('http://localhost/x', {
      method: 'PATCH', body: JSON.stringify({ action: 'edit', expectedUpdatedAt: c.updatedAt.toISOString(),
        reason: 'Synthetic correction', phone: '+12025550101', ...changes }),
    }), ctx('exam-1', c.id))

  test('revokes unused invitations and preserves used invitations and an established profile phone', async () => {
    const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100', updatedAt: new Date('2026-01-01') })
    users[0].phone = '+12025550109'
    const stale = c.updatedAt.toISOString()
    invitations.push(
      { id: 'unused-1', candidateId: c.id, status: 'PENDING', createdAt: new Date() },
      { id: 'unused-2', candidateId: c.id, status: 'PENDING', createdAt: new Date() },
      { id: 'used-1', candidateId: c.id, status: 'USED', createdAt: new Date() },
    )
    const result = await edit(c)
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({ revokedInvitations: 2, accountPhoneUpdated: false })
    expect(invitations.map(i => i.status)).toEqual(['REVOKED', 'REVOKED', 'USED'])
    expect(users[0].phone).toBe('+12025550109')
    expect((await edit(c, { expectedUpdatedAt: stale })).status).toBe(409)
    expect(auditRows).toHaveLength(1)
    expect(JSON.parse(auditRows[0].details)).toMatchObject({ before: { phone: '+12025550100' }, after: { phone: '+12025550101' } })
  })

  test('rejects invalid correction, missing reason, self-application and linked admission', async () => {
    const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1' })
    const original = JSON.stringify(c)
    expect((await edit(c, { phone: '123' })).status).toBe(400)
    expect((await edit(c, { reason: '' })).status).toBe(400)
    expect(JSON.stringify(c)).toBe(original)
    const self = seedApprovedCandidate({ submittedBy: 'CANDIDATE', userId: 'user-2' })
    expect((await edit(self)).status).toBe(409)
    const linked = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-2', admissionApplicationId: 'synthetic-admission' })
    expect((await edit(linked)).status).toBe(409)
    expect(auditRows).toHaveLength(0)
  })
})

test('corrected candidate contact persists on reload and the next invitation uses exactly that recipient', async () => {
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100', updatedAt: new Date('2026-01-01') })
  users[0].phone = c.phone
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  const issue = () => invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
  expect((await issue()).status).toBe(201)
  const oldInvite = invitations[0]
  expect(sentInviteRecipients).toEqual(['12025550100'])
  const edit = await candidateRoute.PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({
    action: 'edit', expectedUpdatedAt: c.updatedAt.toISOString(), phone: '+12025550101', reason: 'Synthetic contact correction',
  }) }), ctx('exam-1', c.id))
  expect(edit.status).toBe(200)
  expect(oldInvite.status).toBe('REVOKED')
  expect(sentInviteRecipients).toHaveLength(1)
  expect(archivedWhatsApps).toHaveLength(1)
  const list = await candidatesRoute.GET(new NextRequest('http://localhost/x'), ctx())
  expect(list.status).toBe(200)
  const reloaded = (await list.json()).candidates.find((row: any) => row.id === c.id)
  expect(reloaded.phone).toBe('+12025550101')
  expect(reloaded.invitation.status).toBe('REVOKED')
  const fresh = await issue()
  expect(fresh.status).toBe(201)
  expect((await fresh.json()).delivery).toMatchObject({ email: { status: 'SENT' }, whatsapp: { status: 'SENT' } })
  expect(sentInviteRecipients).toEqual(['12025550100', '12025550101'])
  expect(archivedWhatsApps.map(row => row.waId)).toEqual(sentInviteRecipients)
  expect(invitations.filter(row => row.status === 'PENDING')).toHaveLength(1)
})

test('issue and renewal reserve dispatch before external sending; correction and another issue cannot overtake it', async () => {
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100', updatedAt: new Date('2026-01-01') })
  users[0].phone = c.phone
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  const issue = () => invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
  const edit = () => candidateRoute.PATCH(new NextRequest('http://localhost/x', { method: 'PATCH',
    body: JSON.stringify({ action: 'edit', expectedUpdatedAt: c.updatedAt.toISOString(), phone: '+12025550101', reason: 'Synthetic correction' }),
  }), ctx('exam-1', c.id))
  let checked = 0
  beforeInviteEmail = async () => {
    const inFlight = invitations.find(row => row.emailStatus === 'SENDING')
    expect(inFlight?.whatsappStatus).toBe('NOT_ATTEMPTED')
    const blocked = await edit()
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).code).toBe('INVITATION_SENDING')
    const duplicate = await issue()
    expect(duplicate.status).toBe(409)
    expect((await duplicate.json()).code).toBe('INVITATION_SENDING')
    expect(c.phone).toBe('+12025550100')
    expect(users[0].phone).toBe(c.phone)
    checked++
  }
  expect((await issue()).status).toBe(201)
  const first = invitations[0]
  const renew = await invitationRoute.POST(new NextRequest('http://localhost/x', { method: 'POST',
    body: JSON.stringify({ action: 'renew' }),
  }), { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: first.id }) })
  expect(renew.status).toBe(201)
  expect(checked).toBe(2)
  expect(sentInviteRecipients).toEqual(['12025550100', '12025550100'])
  beforeInviteEmail = null
  expect((await edit()).status).toBe(200)
  expect(c.phone).toBe('+12025550101')
  expect(invitations.every(row => row.status === 'REVOKED')).toBe(true)
  expect((await issue()).status).toBe(201)
  expect(sentInviteRecipients).toEqual(['12025550100', '12025550100', '12025550101'])
})

test('a failed email checkpoint stops WhatsApp; the reservation is not retried automatically', async () => {
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1' })
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  const issue = () => invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
  failInviteEmailCheckpoint = true
  expect((await issue()).status).toBe(500)
  expect(invitations).toHaveLength(1)
  expect(invitations[0]).toMatchObject({ emailStatus: 'SENDING', whatsappStatus: 'NOT_ATTEMPTED' })
  expect(sentInviteRecipients).toHaveLength(0)
  failInviteEmailCheckpoint = false
  const retry = await issue()
  expect(retry.status).toBe(409)
  expect((await retry.json()).code).toBe('INVITATION_SENDING')
  expect(sentInviteRecipients).toHaveLength(0)
})

test('recover a durable returned email checkpoint after revocation without any second transport', async () => {
  const { comprehensiveInviteEmailKey } = await import('../../src/lib/comprehensive-exam-phase2')
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1' })
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  failInviteEmailCheckpoint = true
  expect((await invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))).status).toBe(500)
  const row = invitations[0]
  const journalKey = comprehensiveInviteEmailKey(row.id)
  const journal = settings[journalKey]
  expect(JSON.parse(journal)).toMatchObject({ candidateId: c.id, state: 'RETURNED', outcome: { status: 'SENT' } })
  const act = (body: object) => invitationRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: row.id }) })
  const restore = () => act({ action: 'restore-email-checkpoint', expectedUpdatedAt: row.updatedAt.toISOString() })
  expect((await restore()).status).toBe(409)
  expect((await act({ action: 'revoke' })).status).toBe(200)
  settings[journalKey] = JSON.stringify({ ...JSON.parse(journal), state: 'CLAIMED', outcome: undefined })
  const unresolved = await restore()
  expect(unresolved.status).toBe(409)
  expect((await unresolved.json()).code).toBe('DISPATCH_COMPLETION_UNVERIFIED')
  settings[journalKey] = JSON.stringify({ ...JSON.parse(journal), candidateId: 'unrelated' })
  expect((await restore()).status).toBe(409)
  settings[journalKey] = journal
  expect((await act({ action: 'restore-email-checkpoint', expectedUpdatedAt: '2000-01-01T00:00:00.000Z' })).status).toBe(409)
  expect((await restore()).status).toBe(200)
  expect(row).toMatchObject({ status: 'REVOKED', emailStatus: 'SENT', whatsappStatus: 'NOT_ATTEMPTED', lastSentAt: null })
  expect((await restore()).status).toBe(409)
  expect((await act({ action: 'close-unattempted', expectedUpdatedAt: row.updatedAt.toISOString() })).status).toBe(200)
  expect(row).toMatchObject({ status: 'REVOKED', emailStatus: 'SENT', whatsappStatus: 'SKIPPED', lastSentAt: null })
  expect(auditRows.filter(a => a.action === 'RESTORE_COMPREHENSIVE_EXAM_EMAIL_CHECKPOINT')).toHaveLength(1)
  expect(inviteEmailCalls).toBe(1)
  expect(sentInviteRecipients).toHaveLength(0)
})

test('only recognized database serialization conflicts return 409 without sending or changing the invitation', async () => {
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1' })
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  const row = { id: 'serialization-fixture', candidateId: c.id, status: 'REVOKED',
    emailStatus: 'SENDING', whatsappStatus: 'NOT_ATTEMPTED', emailError: null, whatsappError: null,
    updatedAt: new Date(), createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000), lastSentAt: null }
  invitations.push(row)
  const before = JSON.stringify(row)
  const restore = () => invitationRoute.POST(new NextRequest('http://localhost/x', { method: 'POST',
    body: JSON.stringify({ action: 'restore-email-checkpoint', expectedUpdatedAt: row.updatedAt.toISOString() }) }),
    { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: row.id }) })
  for (const [error, expected] of [
    [{ code: 'P2034' }, 409],
    [{ code: 'P2010', meta: { code: '40001', message: 'synthetic serialization conflict' } }, 409],
    [{ code: 'P2010', meta: { code: '42P01' } }, 500],
    [{ code: 'P2010' }, 500],
  ] as const) {
    inviteLockError = Object.assign(new Error('synthetic database failure'), error)
    const response = await restore()
    expect(response.status).toBe(expected)
    if (expected === 409) expect((await response.json()).code).toBe('INVITATION_CHANGED')
    expect(JSON.stringify(row)).toBe(before)
    expect(auditRows).toHaveLength(0)
    expect(inviteEmailCalls).toBe(0)
    expect(sentInviteRecipients).toHaveLength(0)
  }
})

test('email outcome survives interrupted final persistence during invitation renewal', async () => {
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1' })
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  const issue = () => invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
  expect((await issue()).status).toBe(201)
  const first = invitations[0]
  const snapshots: { emailStatus: string; whatsappStatus: string }[] = []
  beforeInviteWhatsApp = async () => {
    const current = invitations.find(row => row.status === 'PENDING')
    snapshots.push({ emailStatus: current?.emailStatus, whatsappStatus: current?.whatsappStatus })
  }
  failInviteFinalWrite = true
  const renewed = await invitationRoute.POST(new NextRequest('http://localhost/x', { method: 'POST',
    body: JSON.stringify({ action: 'renew' }),
  }), { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: first.id }) })
  expect(renewed.status).toBe(500)
  expect(snapshots).toEqual([{ emailStatus: 'SENT', whatsappStatus: 'SENDING' }])
  expect(invitations.find(row => row.status === 'PENDING')).toMatchObject({ emailStatus: 'SENT', whatsappStatus: 'SENDING' })
  expect(sentInviteRecipients).toEqual(['12025550100', '12025550100'])
  failInviteFinalWrite = false
  const retry = await issue()
  expect(retry.status).toBe(409)
  expect((await retry.json()).code).toBe('INVITATION_SENDING')
  expect(sentInviteRecipients).toHaveLength(2)
})

for (const action of ['issue', 'renew'] as const) {
  test(`a delayed ${action} cannot overwrite a changed delivery checkpoint`, async () => {
    const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100' })
    payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
    const issue = () => invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
    let oldId = ''
    if (action === 'renew') {
      expect((await issue()).status).toBe(201)
      oldId = invitations[0].id
    }
    // Simulate a conflicting write after the durable email checkpoint, not a
    // real administrative unlock or a second provider submission.
    beforeInviteWhatsApp = async () => {
      const current = invitations.find(row => row.status === 'PENDING')
      expect(current).toMatchObject({ emailStatus: 'SENT', whatsappStatus: 'SENDING' })
      current.emailError = 'synthetic reconciliation evidence'
    }
    const result = action === 'issue' ? await issue() : await invitationRoute.POST(
      new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'renew' }) }),
      { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: oldId }) },
    )
    expect(result.status).toBe(409)
    expect((await result.json()).code).toBe('INVITATION_CHANGED')
    expect(invitations.find(row => row.status === 'PENDING')).toMatchObject({
      emailStatus: 'SENT', emailError: 'synthetic reconciliation evidence', whatsappStatus: 'SENDING',
    })
    const sent = sentInviteRecipients.length
    beforeInviteWhatsApp = null
    const retry = await issue()
    expect(retry.status).toBe(409)
    expect((await retry.json()).code).toBe('INVITATION_SENDING')
    expect(sentInviteRecipients).toHaveLength(sent)
  })
}

test('signed receipt correlation survives early arrival, replays, mismatches and final HTTP persistence', async () => {
  const { applyComprehensiveInviteWhatsAppReceipt } = await import('../../src/lib/comprehensive-exam-phase2')
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100' })
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  const issue = () => invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
  beforeInviteWhatsApp = async () => {
    const row = invitations[0]
    const receipt = { callbackData: sentInviteCallbacks[0], id: 'mock-invite-1', phoneNumberId: 'synthetic-meta-sender', recipientId: '12025550100', status: 'delivered' }
    expect(row).toMatchObject({ emailStatus: 'SENT', whatsappStatus: 'SENDING', lastSentAt: null })
    expect(receipt.callbackData).toMatch(/^aact-exam-invite-v1:inv-[0-9]+:[a-f0-9]{32}$/)
    expect(receipt.callbackData).not.toContain(row.token)
    expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, phoneNumberId: 'wrong-sender' })).toBe(false)
    expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, recipientId: '12025550101' })).toBe(false)
    expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, callbackData: receipt.callbackData.replace(row.id, 'wrong-invitation') })).toBe(false)
    expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, callbackData: receipt.callbackData.slice(0, -32) + '0'.repeat(32) })).toBe(false)
    expect(row.whatsappStatus).toBe('SENDING')
    expect(await applyComprehensiveInviteWhatsAppReceipt(receipt)).toBe(true)
    expect(await applyComprehensiveInviteWhatsAppReceipt(receipt)).toBe(true)
    expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, status: 'sent' })).toBe(true)
    expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, status: 'failed' })).toBe(true)
    expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, id: 'other-provider-id', status: 'read' })).toBe(false)
    expect(row).toMatchObject({ emailStatus: 'SENT', whatsappStatus: 'DELIVERED', lastSentAt: null })
    const revoked = await invitationRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'revoke' }) }),
      { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: row.id }) })
    expect(revoked.status).toBe(200)
    expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, status: 'read' })).toBe(true)
    expect(row).toMatchObject({ status: 'REVOKED', emailStatus: 'SENT', whatsappStatus: 'READ', lastSentAt: null })
  }
  const response = await issue()
  expect(response.status).toBe(201)
  expect((await response.json()).delivery.whatsapp.status).toBe('READ')
  expect(invitations[0]).toMatchObject({ status: 'REVOKED', emailStatus: 'SENT', whatsappStatus: 'READ' })
  expect(invitations[0].lastSentAt).toBeInstanceOf(Date)
  expect(archivedWhatsApps[0]?.status).toBe('READ')
  expect(sentInviteRecipients).toHaveLength(1)
})

test('a receipt settles an interrupted final write without an archive or a second submission', async () => {
  const { applyComprehensiveInviteWhatsAppReceipt } = await import('../../src/lib/comprehensive-exam-phase2')
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100' })
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  const issue = () => invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
  beforeInviteWhatsApp = async () => { throw new Error('synthetic connection loss after submission') }
  failInviteFinalWrite = true
  expect((await issue()).status).toBe(500)
  expect(invitations[0]).toMatchObject({ emailStatus: 'SENT', whatsappStatus: 'SENDING', lastSentAt: null })
  expect(archivedWhatsApps).toHaveLength(0)
  failInviteFinalWrite = false
  const receipt = { callbackData: sentInviteCallbacks[0], id: 'mock-invite-1', phoneNumberId: 'synthetic-meta-sender', recipientId: '12025550100', status: 'failed' }
  expect(await applyComprehensiveInviteWhatsAppReceipt(receipt)).toBe(true)
  expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, status: 'sent' })).toBe(true)
  expect(invitations[0]).toMatchObject({ emailStatus: 'SENT', whatsappStatus: 'DELIVERY_FAILED', lastSentAt: null })
  expect(sentInviteRecipients).toHaveLength(1)
  const repeated = await issue()
  expect(repeated.status).toBe(409)
  expect((await repeated.json()).code).toBe('LIVE_INVITATION_EXISTS')
  expect(sentInviteRecipients).toHaveLength(1)
})

test('ambiguous WhatsApp response persists unresolved reservation and prevents another invitation', async () => {
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100' })
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  beforeInviteWhatsApp = async () => { throw new Error('synthetic network interruption after submission') }
  const issue = () => invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
  const first = await issue()
  expect(first.status).toBe(201)
  expect((await first.json()).delivery).toMatchObject({ email: { status: 'SENT' }, whatsapp: { status: 'UNKNOWN' } })
  expect(invitations).toHaveLength(1)
  expect(invitations[0]).toMatchObject({ emailStatus: 'SENT', whatsappStatus: 'UNKNOWN' })
  expect(archivedWhatsApps).toHaveLength(0)
  beforeInviteWhatsApp = null
  const retry = await issue()
  expect(retry.status).toBe(409)
  expect((await retry.json()).code).toBe('INVITATION_SENDING')
  expect(sentInviteRecipients).toEqual(['12025550100'])
  expect(invitations).toHaveLength(1)
})

for (const outcome of ['ACCEPTED', 'REJECTED'] as const) {
  test(`reconcile a completed ambiguous dispatch as ${outcome} without resending or rewriting the other channel`, async () => {
    const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100' })
    payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
    beforeInviteWhatsApp = async () => { throw new Error('synthetic unknown provider outcome') }
    const issue = () => invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
    expect((await issue()).status).toBe(201)
    const row = invitations[0]
    expect(row).toMatchObject({ emailStatus: 'SENT', whatsappStatus: 'UNKNOWN' })
    expect(row.lastSentAt).toBeInstanceOf(Date)
    const act = (body: object) => invitationRoute.POST(
      new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }),
      { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: row.id }) },
    )
    const reconcile = (extra = {}) => act({ action: 'reconcile-delivery', channel: 'whatsapp', provider: 'META',
      outcome, evidenceRef: 'synthetic-meta-record-001', evidenceVerified: true, expectedUpdatedAt: row.updatedAt.toISOString(), ...extra })
    expect((await reconcile()).status).toBe(409)
    expect((await act({ action: 'revoke' })).status).toBe(200)
    expect((await reconcile({ evidenceVerified: false })).status).toBe(400)
    expect((await reconcile({ provider: 'SMTP' })).status).toBe(400)
    expect((await reconcile({ expectedUpdatedAt: '2000-01-01T00:00:00.000Z' })).status).toBe(409)
    const savedAt = row.lastSentAt
    row.lastSentAt = null
    row.whatsappStatus = 'SENDING'
    const unfinished = await reconcile()
    expect(unfinished.status).toBe(409)
    expect((await unfinished.json()).code).toBe('DISPATCH_COMPLETION_UNVERIFIED')
    row.lastSentAt = savedAt
    row.whatsappStatus = 'UNKNOWN'
    expect(auditRows.filter(a => a.action === 'RECONCILE_COMPREHENSIVE_EXAM_DELIVERY')).toHaveLength(0)
    expect((await reconcile()).status).toBe(200)
    expect(row).toMatchObject({ status: 'REVOKED', emailStatus: 'SENT', whatsappStatus: outcome === 'ACCEPTED' ? 'SENT' : 'FAILED', lastSentAt: savedAt })
    const audits = auditRows.filter(a => a.action === 'RECONCILE_COMPREHENSIVE_EXAM_DELIVERY')
    expect(audits).toHaveLength(1)
    expect(JSON.parse(audits[0].details)).toMatchObject({ channel: 'whatsapp', provider: 'META', outcome, evidenceRef: 'synthetic-meta-record-001', previousStatus: 'UNKNOWN' })
    expect((await reconcile()).status).toBe(409)
    expect(invitations).toHaveLength(1)
    expect(sentInviteRecipients).toEqual(['12025550100'])
    expect(archivedWhatsApps).toHaveLength(0)
    // Only a separate, deliberate issuance may now send again.
    beforeInviteWhatsApp = null
    expect((await issue()).status).toBe(201)
    expect(invitations).toHaveLength(2)
  })
}

test('settle a returned ambiguous email without final timestamp and close only untouched WhatsApp after revocation', async () => {
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100' })
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  beforeInviteEmail = async () => { throw new Error('synthetic ambiguous email response') }
  failInviteWhatsAppClaim = true
  const issue = () => invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
  expect((await issue()).status).toBe(500)
  const row = invitations[0]
  expect(row).toMatchObject({ emailStatus: 'UNKNOWN', whatsappStatus: 'NOT_ATTEMPTED', lastSentAt: null })
  const act = (body: object) => invitationRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: row.id }) })
  const close = () => act({ action: 'close-unattempted', expectedUpdatedAt: row.updatedAt.toISOString() })
  expect((await close()).status).toBe(409)
  expect((await act({ action: 'revoke' })).status).toBe(200)
  const evidence = { action: 'reconcile-delivery', channel: 'email', provider: 'RESEND', outcome: 'ACCEPTED',
    evidenceRef: 'synthetic-email-provider-proof', evidenceVerified: true, expectedUpdatedAt: row.updatedAt.toISOString() }
  expect((await act({ ...evidence, evidenceVerified: false })).status).toBe(400)
  expect((await act(evidence)).status).toBe(200)
  expect(row).toMatchObject({ status: 'REVOKED', emailStatus: 'SENT', whatsappStatus: 'NOT_ATTEMPTED', lastSentAt: null })
  const blocked = await issue()
  expect(blocked.status).toBe(409)
  expect((await blocked.json()).code).toBe('INVITATION_SENDING')
  expect((await close()).status).toBe(200)
  expect(row).toMatchObject({ status: 'REVOKED', emailStatus: 'SENT', whatsappStatus: 'SKIPPED', lastSentAt: null })
  expect((await close()).status).toBe(409)
  expect(auditRows.filter(a => a.action === 'CLOSE_UNATTEMPTED_COMPREHENSIVE_EXAM_DELIVERY')).toHaveLength(1)
  expect(sentInviteRecipients).toHaveLength(0)
  expect(invitations).toHaveLength(1)
})

test('cannot close untouched channels while a previous provider claim is still in flight', async () => {
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1' })
  const row = { id: 'interrupted-before-checkpoint', candidateId: c.id, status: 'REVOKED', emailStatus: 'SENDING',
    whatsappStatus: 'NOT_ATTEMPTED', emailError: null, whatsappError: null, updatedAt: new Date(), lastSentAt: null }
  invitations.push(row)
  const response = await invitationRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'close-unattempted', expectedUpdatedAt: row.updatedAt.toISOString() }) }),
    { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: row.id }) })
  expect(response.status).toBe(409)
  expect((await response.json()).code).toBe('DISPATCH_COMPLETION_UNVERIFIED')
  expect(row.whatsappStatus).toBe('NOT_ATTEMPTED')
  expect(sentInviteRecipients).toHaveLength(0)
})

test('an unresolved dispatch still blocks correction after link revocation and is never automatically repeated', async () => {
  const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '+12025550100', updatedAt: new Date('2026-01-01') })
  payments.push({ id: 'paid-fixture', comprehensiveExamCandidateId: c.id, purpose: 'SERVICE_FEE', status: 'PAID', amount: 50 })
  invitations.push(
    { id: 'unknown-delivery', candidateId: c.id, status: 'REVOKED', emailStatus: 'SENDING', whatsappStatus: 'SENDING', createdAt: new Date('2026-01-01') },
    { id: 'latest-finished', candidateId: c.id, status: 'REVOKED', emailStatus: 'SENT', whatsappStatus: 'FAILED', createdAt: new Date('2026-01-02') },
  )
  const unrelated = seedApprovedCandidate({ id: 'unrelated-dispatch-candidate', nationalId: '987654321', email: 'other-fixture@example.test' })
  const list = await candidatesRoute.GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id: 'exam-1' }) })
  expect(list.status).toBe(200)
  const listed = (await list.json()).candidates
  expect(listed.find((row: any) => row.id === c.id)).toMatchObject({ invitation: { id: 'latest-finished' }, invitationDispatchPending: true })
  expect(listed.find((row: any) => row.id === unrelated.id).invitationDispatchPending).toBe(false)
  const result = await candidateRoute.PATCH(new NextRequest('http://localhost/x', { method: 'PATCH',
    body: JSON.stringify({ action: 'edit', expectedUpdatedAt: c.updatedAt.toISOString(), phone: '+12025550101', reason: 'Synthetic correction' }),
  }), ctx('exam-1', c.id))
  expect(result.status).toBe(409)
  expect((await result.json()).code).toBe('INVITATION_SENDING')
  const issue = await invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
  expect(issue.status).toBe(409)
  expect((await issue.json()).code).toBe('INVITATION_SENDING')
  expect(sentInviteRecipients).toHaveLength(0)
  expect(c.phone).toBe('+12025550100')
})

describe('admin direct payment — official invoice and receipt', () => {
  test('records the actual amount once, issues a receipt and unblocks the exam invitation', async () => {
    const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1' })
    const blocked = await invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).code).toBe('PAYMENT_REQUIRED')

    const payload = { action: 'record_paid', amount: '88.50', note: 'استلمت الإدارة المبلغ نقداً' }
    const first = await candidateRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(payload) }), ctx('exam-1', c.id))
    expect(first.status).toBe(200)
    const result = await first.json()
    expect(result.created).toBe(true)
    expect(result.payment.amount).toBe(88.5)
    expect(result.payment.status).toBe('PAID')
    expect(result.payment.invoiceNo).toMatch(/^AACT-INV-/)
    expect(result.payment.receiptNo).toMatch(/^AACT-REC-/)
    expect(payments).toHaveLength(1)
    expect(payments[0].purpose).toBe('SERVICE_FEE')
    expect(payments[0].userId).toBe('user-1')
    expect(payments[0].comprehensiveExamCandidateId).toBe(c.id)
    expect(payments[0].amountCents).toBe(8850)

    const duplicate = await candidateRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(payload) }), ctx('exam-1', c.id))
    expect(duplicate.status).toBe(200)
    expect((await duplicate.json()).created).toBe(false)
    expect(payments).toHaveLength(1)

    const differentAmount = await candidateRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ ...payload, amount: '90' }) }), ctx('exam-1', c.id))
    expect(differentAmount.status).toBe(409)
    expect((await differentAmount.json()).code).toBe('PAYMENT_ALREADY_RECORDED')

    const allowed = await invitationsRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }), ctx('exam-1', c.id))
    expect(allowed.status).toBe(201)
  })

  test('does not accept invalid money or a pending-review candidate', async () => {
    const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1' })
    const invalid = await candidateRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'record_paid', amount: '88.999', note: 'استلام نقدي' }) }), ctx('exam-1', c.id))
    expect(invalid.status).toBe(400)
    const zero = await candidateRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'record_paid', amount: '0', note: 'استلام نقدي' }) }), ctx('exam-1', c.id))
    expect(zero.status).toBe(400)
    c.status = 'PENDING_REVIEW'
    const pending = await candidateRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'record_paid', amount: '88', note: 'استلام نقدي' }) }), ctx('exam-1', c.id))
    expect(pending.status).toBe(409)
    expect(payments).toHaveLength(0)
  })

  test('admin can resend the one-time login setup link', async () => {
    const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1' })
    const res = await candidateRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'resend_account_setup' }) }), ctx('exam-1', c.id))
    expect(res.status).toBe(200)
    expect((await res.json()).emailStatus).toBe('SENT')
    expect(users[0].passwordResetTokenHash).toBeTruthy()
  })
})

describe('admin candidates — qualify retry', () => {
  test('retries qualification for a passed attempt without a certificate', async () => {
    const c = seedApprovedCandidate()
    attempts.push({ id: 'att-1', invitationId: 'inv-0', candidateId: c.id, examId: 'exam-1', status: 'GRADED', score: 80, passed: true, startedAt: new Date(), submittedAt: new Date(), createdAt: new Date() })
    const req = new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'qualify' }) })
    const res = await candidateRoute.POST(req, ctx('exam-1', c.id))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.certificate.serial).toMatch(/^AACT-C-/)
    expect(certificates[0].type).toBe('COMPREHENSIVE_EXAM')
    expect(certificates[0].program).toBe('دكتوراه في إدارة الأعمال')
    expect(enrollments[0].programId).toBe('prog-1')
  })
  test('no passed attempt is 409', async () => {
    const c = seedApprovedCandidate()
    const req = new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'qualify' }) })
    expect((await candidateRoute.POST(req, ctx('exam-1', c.id))).status).toBe(409)
  })
})

describe('admin invitations — issue', () => {
  test('issues an invitation and records both channels SENT', async () => {
    const c = seedApprovedCandidate()
    const req = new NextRequest('http://localhost/x', { method: 'POST' })
    const res = await invitationsRoute.POST(req, ctx('exam-1', c.id))
    expect(res.status).toBe(201)
    const data = await res.json()
    expect(data.invitation.status).toBe('PENDING')
    expect(data.delivery.email.status).toBe('SENT')
    expect(data.delivery.whatsapp.status).toBe('SENT')
    expect(data.invitation.inviteUrl).toContain('/comprehensive-exam/')
    expect(invitations[0].emailStatus).toBe('SENT')
    expect(invitations[0].whatsappStatus).toBe('SENT')
  })
  test('archives the invite under the international waId for the country on file', async () => {
    users[0].country = 'فلسطين'
    const c = seedApprovedCandidate({ submittedBy: 'ADMIN', userId: 'user-1', phone: '0599123456' })
    const payload = { action: 'record_paid', amount: '88.50', note: 'استلمت الإدارة المبلغ نقداً' }
    const first = await candidateRoute.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(payload) }), ctx('exam-1', c.id))
    expect(first.status).toBe(200)
    const req = new NextRequest('http://localhost/x', { method: 'POST' })
    const res = await invitationsRoute.POST(req, ctx('exam-1', c.id))
    expect(res.status).toBe(201)
    expect(archivedWhatsApps).toHaveLength(1)
    expect(sentInviteRecipients).toEqual(['972599123456'])
    expect(archivedWhatsApps[0].waId).toBe(sentInviteRecipients[0])
  })
  test('a second live invitation is 409', async () => {
    const c = seedApprovedCandidate()
    const req = new NextRequest('http://localhost/x', { method: 'POST' })
    await invitationsRoute.POST(req, ctx('exam-1', c.id))
    const req2 = new NextRequest('http://localhost/x', { method: 'POST' })
    const res = await invitationsRoute.POST(req2, ctx('exam-1', c.id))
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('LIVE_INVITATION_EXISTS')
  })
  test('unapproved candidate cannot be invited', async () => {
    const c = seedApprovedCandidate({ status: 'PENDING_REVIEW' })
    const req = new NextRequest('http://localhost/x', { method: 'POST' })
    expect((await invitationsRoute.POST(req, ctx('exam-1', c.id))).status).toBe(409)
  })
  test('a passed candidate cannot be invited again', async () => {
    const c = seedApprovedCandidate()
    attempts.push({ id: 'att-1', invitationId: 'inv-0', candidateId: c.id, examId: 'exam-1', status: 'GRADED', score: 80, passed: true, startedAt: new Date(), submittedAt: new Date(), createdAt: new Date() })
    const req = new NextRequest('http://localhost/x', { method: 'POST' })
    expect((await invitationsRoute.POST(req, ctx('exam-1', c.id))).status).toBe(409)
  })
  test('application candidate without a paid fee is 409 PAYMENT_REQUIRED', async () => {
    const c = seedApprovedCandidate({ admissionApplicationId: 'adm-1' })
    const req = new NextRequest('http://localhost/x', { method: 'POST' })
    const res = await invitationsRoute.POST(req, ctx('exam-1', c.id))
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('PAYMENT_REQUIRED')
    expect(invitations.length).toBe(0)
  })
  test('a PENDING fee does not pass the gate; PAID and WAIVED do', async () => {
    const c = seedApprovedCandidate({ admissionApplicationId: 'adm-1' })
    payments.push({ id: 'pay-1', admissionId: 'adm-1', purpose: 'SERVICE_FEE', status: 'PENDING' })
    const pendingReq = new NextRequest('http://localhost/x', { method: 'POST' })
    expect((await invitationsRoute.POST(pendingReq, ctx('exam-1', c.id))).status).toBe(409)
    payments[0].status = 'PAID'
    const paidReq = new NextRequest('http://localhost/x', { method: 'POST' })
    expect((await invitationsRoute.POST(paidReq, ctx('exam-1', c.id))).status).toBe(201)
    const c2 = seedApprovedCandidate({ id: 'cand-waived', nationalId: '222222222', email: 'other@b.com', admissionApplicationId: 'adm-2' })
    payments.push({ id: 'pay-2', admissionId: 'adm-2', purpose: 'SERVICE_FEE', status: 'WAIVED' })
    const waivedReq = new NextRequest('http://localhost/x', { method: 'POST' })
    expect((await invitationsRoute.POST(waivedReq, ctx('exam-1', c2.id))).status).toBe(201)
  })
  test('a DRAFT exam blocks the invitation with EXAM_NOT_READY', async () => {
    exams[0].status = 'DRAFT'
    const c = seedApprovedCandidate()
    const req = new NextRequest('http://localhost/x', { method: 'POST' })
    const res = await invitationsRoute.POST(req, ctx('exam-1', c.id))
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('EXAM_NOT_READY')
  })
})

describe('admin invitations — renew and revoke', () => {
  test('renewal kills the old token and issues a fresh 7-day one', async () => {
    const c = seedApprovedCandidate()
    const issueReq = new NextRequest('http://localhost/x', { method: 'POST' })
    const issued = await (await invitationsRoute.POST(issueReq, ctx('exam-1', c.id))).json()
    const oldId = issued.invitation.id
    const oldToken = invitations[0].token
    const renewReq = new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'renew' }) })
    const res = await invitationRoute.POST(renewReq, { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: oldId }) })
    expect(res.status).toBe(201)
    const data = await res.json()
    expect(data.invitation.id).not.toBe(oldId)
    expect(invitations.find((i) => i.id === oldId)?.status).toBe('REVOKED')
    expect(invitations.find((i) => i.id === data.invitation.id)?.token).not.toBe(oldToken)
    expect(new Date(data.invitation.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000)
    expect(data.delivery.email.status).toBe('SENT')
  })
  test('revoke turns PENDING into REVOKED; a second revoke is 409', async () => {
    const c = seedApprovedCandidate()
    const issueReq = new NextRequest('http://localhost/x', { method: 'POST' })
    const issued = await (await invitationsRoute.POST(issueReq, ctx('exam-1', c.id))).json()
    const invId = issued.invitation.id
    const revokeReq = new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'revoke' }) })
    const res = await invitationRoute.POST(revokeReq, { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: invId }) })
    expect(res.status).toBe(200)
    expect(invitations[0].status).toBe('REVOKED')
    const again = new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'revoke' }) })
    expect((await invitationRoute.POST(again, { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: invId }) })).status).toBe(409)
  })
  test('renewing a REVOKED invitation is 409', async () => {
    const c = seedApprovedCandidate()
    const issueReq = new NextRequest('http://localhost/x', { method: 'POST' })
    const issued = await (await invitationsRoute.POST(issueReq, ctx('exam-1', c.id))).json()
    const invId = issued.invitation.id
    invitations[0].status = 'REVOKED'
    const renewReq = new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'renew' }) })
    expect((await invitationRoute.POST(renewReq, { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: invId }) })).status).toBe(409)
  })
  test('renewal for an unpaid application candidate is 409 PAYMENT_REQUIRED', async () => {
    const c = seedApprovedCandidate({ admissionApplicationId: 'adm-1' })
    invitations.push({ id: 'inv-1', candidateId: c.id, token: 'tok-1', status: 'PENDING', expiresAt: new Date(Date.now() + 1000), createdAt: new Date(), updatedAt: new Date() })
    const renewReq = new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'renew' }) })
    const res = await invitationRoute.POST(renewReq, { params: Promise.resolve({ id: 'exam-1', candidateId: c.id, invitationId: 'inv-1' }) })
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('PAYMENT_REQUIRED')
    expect(invitations[0].status).toBe('PENDING')
  })
})
