import { describe, expect, test, mock } from 'bun:test'
import { NextRequest } from 'next/server'
import { readFileSync } from 'node:fs'

process.env.AACT_UPLOAD_TOKEN_SECRET = 'agent-reorg-test-secret'

const { createAgentUploadToken } = await import('@/lib/agent-upload-token')

// Guard for the 2026-10-26 application-submission reorganization:
// (1) agency pays like accreditation — application fee from settings,
//     approval blocked until PAID; (2) accreditation certificate issues
//     ONLY after the category fee is paid (auto-issue in settle-payment),
//     never at approval; (3) attachments come from admission rules, never
//     hardcoded — a custom doc enabled in rules is mandatory at submit;
// (4) login is required at submit for all four types (program, agency,
//     accreditation, service) — guests get 401 LOGIN_REQUIRED.

const pendingUploads = new Set<string>()
let currentUser: any = null
let agentApp: any = null
let paidPurposes: string[] = []
let createdPayments: any[] = []
let createdCertificates: any[] = []
let issuerAudits: any[] = []
let emailInvoices: any[] = []
let notifies: any[] = []
let storedKeys: string[] = []
let deletedKeys: string[] = []
let failCreate = false
let failPayment = false
let failCertDisable = false
let failAppUpdate = false

const AGENT_RULES = {
  requiredDocuments: ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3'],
  customDocuments: [{ type: 'CUSTOM_A1B2C3', label: 'رخصة مزاولة المهنة' }],
}

mock.module('@/lib/auth', () => ({
  getCurrentUser: async () => currentUser,
  requireAdmin: async () => ({ id: 'admin1', role: 'ADMIN', name: 'Admin', email: 'admin@aact.academy' }),
}))

mock.module('@/lib/settings', () => ({
  getSetting: async (key: string) => ({ FEE_AGENCY_APPLICATION: '100', FEE_ACC_APPLICATION: '100', FEE_ACC_QUALITY: '0', FEE_ACC_COMPANY: '1000', FEE_ACC_CONSULTANT: '350', FEE_ACC_TRAINER: '200' }[key] || ''),
  getSettingNum: async (key: string) => ({ FEE_AGENCY_APPLICATION: 100, FEE_ACC_APPLICATION: 100, FEE_ACC_QUALITY: 0, FEE_ACC_COMPANY: 1000, FEE_ACC_CONSULTANT: 350, FEE_ACC_TRAINER: 200 }[key] || 0),
  getSettingJson: async () => AGENT_RULES,
  getSettings: async () => ({ AGENT_COMMISSION_RATE: '25', COMMITTEE_MEMBER_FEE: '100', FEE_ACC_COMPANY: '1000', FEE_ACC_CONSULTANT: '350', FEE_ACC_TRAINER: '200', FEE_ACC_QUALITY: '0' }),
  nextInvoiceNo: async () => 'INV-1001',
  nextCertSerial: async () => 'CERT-1001',
  nextContractNo: async () => 'AACT-AG-2026-01',
  nextReceiptNo: async () => 'RC-1',
}))

let txQueue: Promise<any> = Promise.resolve()
mock.module('@/lib/db', () => {
  const db: any = {
    // Serialize transactions in the fake to model the row lock the
    // approval path takes with SELECT ... FOR UPDATE.
    async $transaction(run: (tx: any) => Promise<any>) {
      // Snapshot/restore models rollback: a throw inside the
      // transaction undoes every write it made.
      const attempt = async () => {
        const snapshot = {
          agentApp: agentApp ? structuredClone(agentApp) : agentApp,
          payments: structuredClone(createdPayments),
          certificates: structuredClone(createdCertificates),
          issuerAudits: structuredClone(issuerAudits),
        }
        try {
          return await run(db)
        } catch (error) {
          agentApp = snapshot.agentApp
          createdPayments = snapshot.payments
          createdCertificates = snapshot.certificates
          issuerAudits = snapshot.issuerAudits
          throw error
        }
      }
      const result = txQueue.then(attempt)
      txQueue = result.catch(() => {})
      return result
    },
    $queryRaw: async () => [],
    agentPendingUpload: {
      deleteMany: async ({ where }: any) => ({
        count: where.storageKey.in.filter((key: string) => pendingUploads.delete(key)).length,
      }),
    },
    agentApplication: {
      create: async (args: any) => {
        if (failCreate) throw new Error('DB down')
        const docs = Array.isArray(args.data?.documents?.create) ? args.data.documents.create.map((d: any, i: number) => ({ id: `doc-${i}`, ...d })) : []
        agentApp = { id: 'app1', ...args.data, documents: docs, certificates: [] }
        return agentApp
      },
      findUnique: async () => agentApp,
      update: async (args: any) => { if (failAppUpdate) throw new Error('application update DB down'); agentApp = { ...agentApp, ...args.data }; return agentApp },
    },
    payment: {
      create: async (args: any) => { if (failPayment) throw new Error('payment DB down'); const p = { id: `pay-${createdPayments.length}`, ...args.data }; createdPayments.push(p); return p },
      findFirst: async (args: any) => {
        if (args.where.purpose === 'ACCREDITATION') {
          return createdPayments.find((p) => p.purpose === 'ACCREDITATION' && p.agentId === args.where.agentId &&
            !(args.where.status?.notIn || []).includes(p.status)) || null
        }
        return paidPurposes.includes(args.where.purpose) ? { id: 'pay-paid', status: 'PAID', purpose: args.where.purpose } : null
      },
      findMany: async (args: any) => createdPayments
        .filter((p) => p.purpose === args.where.purpose && p.agentId === args.where.agentId &&
          !(args.where.status?.notIn || []).includes(p.status))
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
          String(a.id).localeCompare(String(b.id))),
    },
    certificate: {
      create: async (args: any) => { const c = { id: `cert-${createdCertificates.length}`, ...args.data }; createdCertificates.push(c); return c },
      updateMany: async (args: any) => {
        if (failCertDisable) throw new Error('certificate update DB down')
        let count = 0
        for (const c of agentApp?.certificates || []) {
          if (args.where.agentId === agentApp.id && c.valid === args.where.valid) { Object.assign(c, args.data); count += 1 }
        }
        return { count }
      },
    },
    user: {
      findUnique: async () => (currentUser ? { id: currentUser.id } : null),
      findMany: async () => [],
    },
    auditLog: {
      create: async ({ data }: any) => { const row = { id: 'audit-' + issuerAudits.length, ...data }; issuerAudits.push(row); return row },
    },
    academyRepresentative: { create: async (args: any) => ({ id: 'rep1', ...args.data }) },
    setting: { upsert: async () => ({}), findUnique: async () => null },
  }
  return { db }
})

mock.module('@/lib/notify', () => ({
  notify: async (...args: any[]) => { notifies.push(args); return {} },
  audit: async () => ({}),
}))

mock.module('@/lib/mailer', () => ({
  emailAgentInvoice: async (to: string, input: any) => { emailInvoices.push({ to, ...input }); return true },
  emailCertificateIssued: async () => true,
  emailPaymentReceipt: async () => true,
  emailFinalRegistration: async () => true,
  emailRepresentativeOnboardingInvitation: async () => true,
}))

mock.module('@/lib/storage', () => ({
  storageErrorMessage: () => 'storage error',
  storeFileBuffer: async () => { const key = `k${storedKeys.length + 1}`; storedKeys.push(key); return { provider: 'LOCAL', key, url: '/f1', mimeType: 'image/png', size: 100 } },
  deleteStoredFile: async (key: string) => { deletedKeys.push(key); return true },
  getStorageDownloadPathForKey: (key: string) => `/api/files/${key}`,
}))

mock.module('@/lib/academy-representatives', () => ({
  createRepresentativeQrToken: () => 'qr1',
  hashRepresentativeVerifier: () => 'hash1',
  normalizeRepresentativeSlug: (s: string) => s,
}))

mock.module('@/lib/tuition-installments', () => ({
  TUITION_PAYMENT_SELECT: { id: true },
  getAdmissionTuitionPlan: async () => null,
  tuitionPaidTotal: () => { throw new Error('UNEXPECTED_STUDY_TUITION_IN_AGENCY_TEST') },
  inferTotalTuition: () => { throw new Error('UNEXPECTED_STUDY_TUITION_IN_AGENCY_TEST') },
}))
mock.module('@/lib/live-usage-guard', () => ({ grantGeminiLiveCredit: async () => ({}) }))
mock.module('@/lib/money', () => ({ paymentAmountDollars: (p: any) => Number(p?.amount || 0) }))

function stagedDoc(userId: string, docType: string) {
  const storageKey = `agent-documents/${docType.toLowerCase()}/2026-11-18/uuid-${docType.toLowerCase()}-${docType}.png`
  pendingUploads.add(storageKey)
  return {
    docType,
    storageKey,
    uploadToken: createAgentUploadToken({ userId, docType, storageKey, storageProvider: 's3', fileName: `${docType}.png`, mimeType: 'image/png', size: 100 }),
    fileUrl: `/api/files?key=${encodeURIComponent(storageKey)}`,
    fileName: `${docType}.png`,
    mimeType: 'image/png',
    size: 100,
  }
}

function agentJson(kind: string, stagedDocs: any[], extra: Record<string, string> = {}) {
  const body: Record<string, unknown> = {
    kind,
    orgName: 'Test Org',
    repName: 'Test Rep',
    email: 'rep@test.com',
    phone: '+201234567890',
    country: 'مصر',
    stagedDocs,
    ...extra,
  }
  if (kind === 'AGENCY') body.territory = 'مصر'
  else body.accreditationType = extra.accreditationType || 'TRAINER'
  return new NextRequest('http://localhost/api/agent-apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

function agentForm(kind: string, docs: string[], extra: Record<string, string> = {}) {
  const fd = new FormData()
  fd.append('kind', kind)
  fd.append('orgName', 'Test Org')
  fd.append('repName', 'Test Rep')
  fd.append('email', 'rep@test.com')
  fd.append('phone', '+201234567890')
  fd.append('country', 'مصر')
  if (kind === 'AGENCY') fd.append('territory', 'مصر')
  else fd.append('accreditationType', extra.accreditationType || 'TRAINER')
  for (const d of docs) fd.append(`doc_${d}`, new File(['x'], `${d}.png`, { type: 'image/png' }))
  return new NextRequest('http://localhost/api/agent-apply', { method: 'POST', body: fd })
}

describe('application-submission reorganization', () => {
  test('a cancelled staged upload cannot be attached to a new application', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    const docs = AGENT_RULES.requiredDocuments.map(type => stagedDoc('u1', type))
    pendingUploads.delete(docs[0].storageKey)
    agentApp = null
    const { POST } = await import('@/app/api/agent-apply/route')
    const result = await POST(agentJson('AGENCY', docs))
    expect(result.status).toBe(409)
    expect(agentApp).toBeNull()
  })

  test('settings carry the agency fee (100) and the quality fee (0)', () => {
    const settings = readFileSync('src/lib/settings.ts', 'utf8')
    expect(settings).toContain("FEE_AGENCY_APPLICATION', value: '100'")
    expect(settings).toContain("FEE_ACC_QUALITY', value: '0'")
  })

  test('agent-apply rejects guests with 401 LOGIN_REQUIRED', async () => {
    currentUser = null
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentForm('AGENCY', ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3']))
    const body = await res.json()
    expect(res.status).toBe(401)
    expect(body.code).toBe('LOGIN_REQUIRED')
  })

  test('agent-apply never stores files for guests (auth before storage)', async () => {
    currentUser = null
    storedKeys = []
    deletedKeys = []
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentForm('AGENCY', ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3']))
    expect(res.status).toBe(401)
    expect(storedKeys).toEqual([])
    expect(deletedKeys).toEqual([])
  })

  test('agent-apply deletes this attempt files when validation fails after upload', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    storedKeys = []
    deletedKeys = []
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentForm('AGENCY', ['LICENSE', 'ID', 'PHOTO', 'CV']))
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.error).toContain('رخصة مزاولة المهنة')
    expect(storedKeys.length).toBe(4)
    expect(deletedKeys.slice().sort()).toEqual(storedKeys.slice().sort())
  })

  test('agent-apply deletes this attempt files when saving the application fails', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    storedKeys = []
    deletedKeys = []
    failCreate = true
    const { POST } = await import('@/app/api/agent-apply/route')
    let res
    try {
      res = await POST(agentForm('AGENCY', ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3']))
    } finally {
      failCreate = false
    }
    expect(res.status).toBe(500)
    expect(storedKeys.length).toBe(5)
    expect(deletedKeys.slice().sort()).toEqual(storedKeys.slice().sort())
  })

  test('agent-apply keeps stored files when invoice creation fails after the application is saved', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    storedKeys = []
    deletedKeys = []
    failPayment = true
    const { POST } = await import('@/app/api/agent-apply/route')
    let res
    try {
      res = await POST(agentForm('AGENCY', ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3']))
    } finally {
      failPayment = false
    }
    const body = await res.json()
    expect(res.status).toBe(500)
    expect(body.applicationId).toBe('app1')
    expect(storedKeys.length).toBe(5)
    expect(deletedKeys).toEqual([])
  })

  test('agent-apply keeps stored files on success (no cleanup of a live application)', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    storedKeys = []
    deletedKeys = []
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentForm('AGENCY', ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3']))
    expect(res.status).toBe(200)
    expect(storedKeys.length).toBe(5)
    expect(deletedKeys).toEqual([])
  })

  test('agent-apply accepts staged docs JSON and creates documents from their keys', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    storedKeys = []
    deletedKeys = []
    const docs = ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3'].map((t) => stagedDoc('u1', t))
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentJson('AGENCY', docs))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.id).toBe('app1')
    expect(storedKeys).toEqual([])
    expect(deletedKeys).toEqual([])
    expect(agentApp.documents.map((d: any) => d.storageKey).sort()).toEqual(docs.map((d) => d.storageKey).sort())
    expect(agentApp.documents.every((d: any) => d.storageProvider === 's3')).toBe(true)
    expect(agentApp.documents.every((d: any) => d.fileUrl.startsWith('/api/files/'))).toBe(true)
  })

  test('agent-apply ignores forged client metadata and uses signed upload metadata', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    const docs = ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3'].map((t) => stagedDoc('u1', t))
    docs[0].fileUrl = 'https://evil.example/identity.png'
    docs[0].mimeType = 'text/html'
    docs[0].size = 1
    ;(docs[0] as any).storageProvider = 'external-url'
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentJson('AGENCY', docs))
    expect(res.status).toBe(200)
    expect(agentApp.documents[0]).toMatchObject({
      mimeType: 'image/png', size: 100, storageProvider: 's3',
      fileUrl: `/api/files/${docs[0].storageKey}`,
    })
  })

  test('agent-apply rejects staged docs whose token belongs to another user', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    const docs = ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3'].map((t) => stagedDoc('u9', t))
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentJson('AGENCY', docs))
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.error).toContain('مرفق مرحّل')
  })

  test('agent-apply rejects staged keys outside the agent-documents prefix', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    const doc = stagedDoc('u1', 'LICENSE')
    doc.storageKey = 'admissions/x/license.png'
    doc.uploadToken = createAgentUploadToken({ userId: 'u1', docType: 'LICENSE', storageKey: doc.storageKey, storageProvider: 's3', fileName: 'LICENSE.png', mimeType: 'image/png', size: 100 })
    const docs = ['ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3'].map((t) => stagedDoc('u1', t))
    docs.unshift(doc)
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentJson('AGENCY', docs))
    expect(res.status).toBe(400)
  })

  test('agent-apply staged submit with a missing doc is rejected with its label', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    const docs = ['LICENSE', 'ID', 'PHOTO', 'CV'].map((t) => stagedDoc('u1', t))
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentJson('AGENCY', docs))
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.error).toContain('رخصة مزاولة المهنة')
  })

  test('agency submit creates an AGENCY_FEE invoice from settings and emails it', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    createdPayments = []
    emailInvoices = []
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentForm('AGENCY', ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3']))
    const body = await res.json()
    expect(res.status).toBe(200)
    const fee = createdPayments.find((p) => p.purpose === 'AGENCY_FEE')
    expect(fee).toBeTruthy()
    expect(fee.amount).toBe(100)
    expect(body.invoice.invoiceNo).toBe('INV-1001')
    expect(emailInvoices[0].to).toBe('rep@test.com')
    expect(emailInvoices[0].invoiceNo).toBe('INV-1001')
  })

  test('agency submit missing a rules-enabled custom doc is rejected with its label', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentForm('AGENCY', ['LICENSE', 'ID', 'PHOTO', 'CV']))
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.error).toContain('رخصة مزاولة المهنة')
  })

  test('training-body accreditation creates the configured application fee', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    createdPayments = []
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentForm('ACCREDITATION', ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3'], { accreditationType: 'COMPANY' }))
    expect(res.status).toBe(200)
    expect(agentApp.kind).toBe('ACCREDITATION')
    expect(agentApp.accreditationType).toBe('COMPANY')
    expect(createdPayments.filter(p => p.purpose === 'ACCREDITATION_FEE')).toHaveLength(1)
    expect(createdPayments.find(p => p.purpose === 'ACCREDITATION_FEE').amount).toBe(100)
    expect((await res.json()).invoice.invoiceNo).toBe('INV-1001')
  })

  test('unrecognized accreditation type remains rejected without a fee', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    createdPayments = []
    const { POST } = await import('@/app/api/agent-apply/route')
    const res = await POST(agentForm('ACCREDITATION', ['LICENSE', 'ID', 'PHOTO', 'CV', 'CUSTOM_A1B2C3'], { accreditationType: 'UNKNOWN' }))
    expect(res.status).toBe(400)
    expect(createdPayments).toHaveLength(0)
  })

  test('approved training body is invoiced the configured category fee before certification', async () => {
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = []
    createdCertificates = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'COMPANY', orgName: 'Training Center', repName: 'Representative', email: 'rep@test.com', country: 'مصر', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    expect(res.status).toBe(200)
    expect((await res.json()).categoryInvoice.amount).toBe(1000)
    expect(createdCertificates).toHaveLength(0)
  })

  test('agency approval blocked until the agency fee is PAID', async () => {
    paidPurposes = []
    agentApp = { id: 'app1', kind: 'AGENCY', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', territory: 'مصر', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.error).toContain('100$')
  })

  test('accreditation approval creates a category invoice and NO certificate until payment', async () => {
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = []
    createdCertificates = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'TRAINER', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.categoryInvoice.amount).toBe(200)
    expect(body.certSerial).toBeNull()
    expect(createdCertificates.length).toBe(0)
    expect(createdPayments.find((p) => p.purpose === 'ACCREDITATION')).toBeTruthy()
  })

  test('re-approving an accreditation before settlement creates no second invoice or email', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = []
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'PENDING', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const approve = () => PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    expect((await approve()).status).toBe(200)
    expect(agentApp.status).toBe('APPROVED')
    const again = await approve()
    expect(again.status).toBe(409)
    expect(createdPayments.filter((p) => p.purpose === 'ACCREDITATION')).toHaveLength(1)
    expect(emailInvoices).toHaveLength(1)
  })

  test('two concurrent accreditation approvals create exactly one category invoice', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = []
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'PENDING', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const approve = () => PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    const [a, b] = await Promise.all([approve(), approve()])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(createdPayments.filter((p) => p.purpose === 'ACCREDITATION')).toHaveLength(1)
    expect(emailInvoices).toHaveLength(1)
  })

  test('an already-approved accreditation is refused even with no live invoice or valid certificate', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = []
    createdCertificates = []
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'QUALITY', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'APPROVED', contractNo: null, certificates: [{ id: 'c1', type: 'ACCREDITATION', valid: false, revokedAt: new Date() }] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    expect(res.status).toBe(409)
    expect(createdCertificates).toHaveLength(0)
    expect(createdPayments).toHaveLength(0)
  })

  test('pending application with a live unpaid invoice resumes on the same invoice, no second invoice', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = [{ id: 'pay-old', agentId: 'app1', purpose: 'ACCREDITATION', status: 'UNPAID', invoiceNo: 'INV-OLD', amount: 350, description: 'رسوم اعتماد مستشار دولي — Test Org' }]
    createdCertificates = []
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'PENDING', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(agentApp.status).toBe('APPROVED')
    expect(body.categoryInvoice).toEqual({ invoiceNo: 'INV-OLD', amount: 350 })
    expect(body.certSerial).toBeNull()
    expect(createdPayments).toHaveLength(1)
    expect(createdCertificates).toHaveLength(0)
    expect(emailInvoices).toHaveLength(1)
    expect(emailInvoices[0].invoiceNo).toBe('INV-OLD')
    const route = readFileSync('src/app/api/admin/applications/route.ts', 'utf8')
    expect(route).toContain('FOR UPDATE')
  })

  test('rejected application with a paid live invoice resumes and issues the certificate once', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = [{ id: 'pay-old', agentId: 'app1', purpose: 'ACCREDITATION', status: 'PAID', invoiceNo: 'INV-OLD', amount: 350, description: 'رسوم اعتماد مستشار دولي — Test Org' }]
    createdCertificates = []
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'REJECTED', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const approve = () => PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    const res = await approve()
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.certSerial).toBe('CERT-1001')
    expect(createdCertificates).toHaveLength(1)
    expect(createdPayments).toHaveLength(1)
    expect(emailInvoices).toHaveLength(0)
    expect((await approve()).status).toBe(409)
    expect(createdCertificates).toHaveLength(1)
  })

  test('revoked accreditation with a paid live invoice is refused — no resurrection certificate', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = [{ id: 'pay-old', agentId: 'app1', purpose: 'ACCREDITATION', status: 'PAID', invoiceNo: 'INV-OLD', amount: 350, description: 'رسوم اعتماد مستشار دولي — Test Org' }]
    createdCertificates = []
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'REVOKED', revokedAt: new Date(), contractNo: null, certificates: [{ id: 'c1', type: 'ACCREDITATION', valid: false, revokedAt: new Date() }] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body.error).toContain('اعتماد مسحوب')
    expect(agentApp.status).toBe('REVOKED')
    expect(createdCertificates).toHaveLength(0)
    expect(createdPayments).toHaveLength(1)
    expect(emailInvoices).toHaveLength(0)
  })

  test('revoked accreditation with an unpaid live invoice is refused — no invoice, no email', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = [{ id: 'pay-old', agentId: 'app1', purpose: 'ACCREDITATION', status: 'UNPAID', invoiceNo: 'INV-OLD', amount: 350, description: 'رسوم اعتماد مستشار دولي — Test Org' }]
    createdCertificates = []
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'REVOKED', revokedAt: new Date(), contractNo: null, certificates: [{ id: 'c1', type: 'ACCREDITATION', valid: false, revokedAt: new Date() }] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    expect(res.status).toBe(409)
    expect(agentApp.status).toBe('REVOKED')
    expect(createdCertificates).toHaveLength(0)
    expect(createdPayments).toHaveLength(1)
    expect(emailInvoices).toHaveLength(0)
  })

  test('two concurrent resume approvals yield one result and one invoice email', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = [{ id: 'pay-old', agentId: 'app1', purpose: 'ACCREDITATION', status: 'UNPAID', invoiceNo: 'INV-OLD', amount: 350, description: 'رسوم اعتماد مستشار دولي — Test Org' }]
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'PENDING', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const approve = () => PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    const [a, b] = await Promise.all([approve(), approve()])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(createdPayments).toHaveLength(1)
    expect(emailInvoices).toHaveLength(1)
  })

  test('zero-configured category without a manual amount refuses and issues nothing', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = []
    createdCertificates = []
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'QUALITY', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'PENDING', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(body.code).toBe('MANUAL_AMOUNT_REQUIRED')
    expect(body.error).toContain('تُحدد يدوياً')
    expect(agentApp.status).toBe('PENDING')
    expect(createdPayments).toHaveLength(0)
    expect(createdCertificates).toHaveLength(0)
    expect(emailInvoices).toHaveLength(0)
  })

  test('zero-configured category with a manual amount invoices that amount, certificate only after settlement', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = []
    createdCertificates = []
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'QUALITY', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'PENDING', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED', manualAmount: 500 }) }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.categoryInvoice.amount).toBe(500)
    expect(body.certSerial).toBeNull()
    expect(createdCertificates).toHaveLength(0)
    const invoice = createdPayments.find((p) => p.purpose === 'ACCREDITATION')
    expect(invoice.amount).toBe(500)
    expect(emailInvoices).toHaveLength(1)
    // بعد السداد تصدر الشهادة عبر تسوية الدفع — نفس حارس الإصدار.
    const { accreditationCertificateDue } = await import('@/lib/settle-payment')
    expect(accreditationCertificateDue(
      { purpose: 'ACCREDITATION', agentId: 'app1', status: 'PAID', amount: 500, amountCents: 50000 },
      { status: 'APPROVED', kind: 'ACCREDITATION', certificates: [] },
    )).toBe(true)
  })

  test('tiny manual amount that rounds to zero refuses; one cent invoices 0.01 with no certificate', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    createdPayments = []
    createdCertificates = []
    emailInvoices = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'QUALITY', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'PENDING', contractNo: null, certificates: [] }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const tiny = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED', manualAmount: 0.001 }) }))
    expect(tiny.status).toBe(400)
    expect((await tiny.json()).code).toBe('MANUAL_AMOUNT_REQUIRED')
    expect(agentApp.status).toBe('PENDING')
    expect(createdPayments).toHaveLength(0)
    expect(createdCertificates).toHaveLength(0)
    expect(emailInvoices).toHaveLength(0)

    const cent = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED', manualAmount: 0.01 }) }))
    expect(cent.status).toBe(200)
    expect((await cent.json()).categoryInvoice.amount).toBe(0.01)
    expect(createdPayments.find((p) => p.purpose === 'ACCREDITATION').amount).toBe(0.01)
    expect(createdCertificates).toHaveLength(0)
  })

  test('contradictory waiver settles nowhere: manual issue, resume, and settlement agree', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    const { accreditationCategoryInvoiceSettled } = await import('@/lib/accreditation-certificate')
    const { accreditationCertificateDue } = await import('@/lib/settle-payment')
    const { issueAccreditationCertificateManually } = await import('@/lib/accreditation-issue')
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const agent = { status: 'APPROVED', kind: 'ACCREDITATION', certificates: [] }
    const issuer = { id: 'admin1', name: 'Admin' }
    issuerAudits = []
    const contradictory = [
      { status: 'WAIVED', amount: 350, amountCents: 0 },
      { status: 'WAIVED', amount: 0, amountCents: 35000 },
    ]
    for (const bad of contradictory) {
      expect(accreditationCategoryInvoiceSettled(bad)).toBe(false)
      expect(accreditationCertificateDue({ purpose: 'ACCREDITATION', agentId: 'app1', ...bad }, agent)).toBe(false)
      // الإصدار اليدوي يرفض نفس الفاتورة
      createdPayments = [{ id: 'pay-bad', agentId: 'app1', purpose: 'ACCREDITATION', invoiceNo: 'INV-BAD', ...bad }]
      createdCertificates = []
      agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'APPROVED', contractNo: null, certificates: [] }
      const manual = await issueAccreditationCertificateManually('app1', issuer)
      expect(manual.ok).toBe(false)
      expect(createdCertificates).toHaveLength(0)
      expect(issuerAudits).toHaveLength(0)
      // حالة إعفاء متناقضة تُحال للمراجعة، ولا تتحول إلى مطالبة دفع.
      emailInvoices = []
      agentApp = { ...agentApp, status: 'PENDING' }
      const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
      expect(res.status).toBe(409)
      expect((await res.json()).code).toBe('ACCREDITATION_WAIVER_INCONSISTENT')
      expect(agentApp.status).toBe('PENDING')
      expect(emailInvoices).toHaveLength(0)
      expect(createdCertificates).toHaveLength(0)
      expect(createdPayments).toHaveLength(1)
      expect(createdPayments[0]).toMatchObject({ invoiceNo: 'INV-BAD', ...bad })
    }
    // إعفاء صفر حقيقي ومدفوع: تسوية في كل المسارات
    expect(accreditationCategoryInvoiceSettled({ status: 'WAIVED', amount: 0, amountCents: 0 })).toBe(true)
    expect(accreditationCategoryInvoiceSettled({ status: 'PAID', amount: 350, amountCents: 35000 })).toBe(true)
    createdPayments = [{ id: 'pay-waived', agentId: 'app1', purpose: 'ACCREDITATION', invoiceNo: 'INV-W', status: 'WAIVED', amount: 0, amountCents: 0 }]
    createdCertificates = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'APPROVED', contractNo: null, certificates: [] }
    expect((await issueAccreditationCertificateManually('app1', issuer)).ok).toBe(true)
    expect(createdCertificates).toHaveLength(1)
    expect(issuerAudits).toHaveLength(1)
    expect(issuerAudits[0]).toMatchObject({
      entityId: createdCertificates[0].id, action: 'ISSUE_ACCREDITATION_CERTIFICATE_MANUAL', actorId: issuer.id,
    })
  })

  test('revocation is atomic: decision and certificate disabling succeed or roll back together', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const revoke = () => PATCH(new NextRequest('http://localhost/api/admin/applications', {
      method: 'PATCH',
      body: JSON.stringify({
        id: 'app1', status: 'REVOKED',
        revokedReason: 'مخالفة مهنية موثقة بتقرير رقابي مفصل ومحضر اجتماع',
        revocationAcknowledged: true,
      }),
    }))
    const approvedApp = () => ({
      id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org',
      repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'APPROVED',
      contractNo: null, certificates: [{ id: 'c1', type: 'ACCREDITATION', valid: true, revokedAt: null }],
    })
    // فشل تعطيل الشهادة بعد حفظ القرار: يتراجع القرار كله
    agentApp = approvedApp()
    failCertDisable = true
    let res
    try { res = await revoke() } finally { failCertDisable = false }
    expect(res.status).toBe(500)
    expect(agentApp.status).toBe('APPROVED')
    expect(agentApp.revokedAt).toBeUndefined()
    expect(agentApp.certificates[0].valid).toBe(true)
    // فشل حفظ القرار نفسه: الشهادة تبقى سارية
    agentApp = approvedApp()
    failAppUpdate = true
    try { res = await revoke() } finally { failAppUpdate = false }
    expect(res.status).toBe(500)
    expect(agentApp.status).toBe('APPROVED')
    expect(agentApp.certificates[0].valid).toBe(true)
    // نجاح: القرار والتعطيل معاً
    agentApp = approvedApp()
    res = await revoke()
    expect(res.status).toBe(200)
    expect((await res.json()).revokedCertificates).toBe(1)
    expect(agentApp.status).toBe('REVOKED')
    expect(agentApp.revokedAt).toBeTruthy()
    expect(agentApp.revokedReason).toContain('مخالفة مهنية')
    expect(agentApp.revokedById).toBe('admin1')
    expect(agentApp.certificates[0].valid).toBe(false)
    expect(agentApp.certificates[0].revokedAt).toBeTruthy()
    expect(agentApp.certificates[0].revokedReason).toContain('مخالفة مهنية')
    expect(agentApp.certificates[0].revokedById).toBe('admin1')
  })

  test('individually revoked certificate does not resurrect via manual issue or approve-resume', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    const { issueAccreditationCertificateManually } = await import('@/lib/accreditation-issue')
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const issuer = { id: 'admin1', name: 'Admin' }
    const revokedCert = { id: 'c1', type: 'ACCREDITATION', valid: false, revokedAt: new Date(), revokedReason: 'مخالفة', revokedById: 'admin1' }
    // طلب معتمد، شهادته أُلغيت فردياً، فاتورته مسوّاة: الإصدار اليدوي يرفض
    createdPayments = [{ id: 'pay-old', agentId: 'app1', purpose: 'ACCREDITATION', status: 'PAID', invoiceNo: 'INV-OLD', amount: 350, amountCents: 35000, createdAt: '2026-12-01' }]
    createdCertificates = []
    issuerAudits = []
    agentApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'APPROVED', contractNo: null, certificates: [revokedCert] }
    const manual = await issueAccreditationCertificateManually('app1', issuer)
    expect(manual.ok).toBe(false)
    if (!manual.ok) expect(manual.error).toContain('ملغاة')
    expect(createdCertificates).toHaveLength(0)
    expect(issuerAudits).toHaveLength(0)
    // نفس الشكل عبر استئناف القبول (طلب غير معتمد + فاتورة مسوّاة)
    emailInvoices = []
    agentApp = { ...agentApp, status: 'PENDING' }
    const res = await PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('ملغاة')
    expect(agentApp.status).toBe('PENDING')
    expect(createdCertificates).toHaveLength(0)
    expect(emailInvoices).toHaveLength(0)
    // شهادة معطّلة بلا ختم (سحب قديم) تُعامل ملغاة أيضاً
    agentApp = { ...agentApp, status: 'APPROVED', certificates: [{ id: 'c1', type: 'ACCREDITATION', valid: false, revokedAt: null }] }
    expect((await issueAccreditationCertificateManually('app1', issuer)).ok).toBe(false)
    expect(createdCertificates).toHaveLength(0)
    // إصدار أول بلا أي شهادة يبقى يعمل
    agentApp = { ...agentApp, certificates: [] }
    expect((await issueAccreditationCertificateManually('app1', issuer)).ok).toBe(true)
    expect(createdCertificates).toHaveLength(1)
  })

  test('resume invoice selection is deterministic with legacy duplicate live invoices', async () => {
    currentUser = { id: 'u1', role: 'STUDENT' }
    paidPurposes = ['ACCREDITATION_FEE']
    const { PATCH } = await import('@/app/api/admin/applications/route')
    const approve = () => PATCH(new NextRequest('http://localhost/api/admin/applications', { method: 'PATCH', body: JSON.stringify({ id: 'app1', status: 'APPROVED' }) }))
    const baseApp = { id: 'app1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT', orgName: 'Test Org', repName: 'Test Rep', email: 'rep@test.com', country: 'مصر', status: 'PENDING', contractNo: null, certificates: [] }
    // غير مدفوعة أقدم + مدفوعة: المسوّاة تفوز، شهادة مرة واحدة بلا إعادة إيميل
    createdPayments = [
      { id: 'pay-unpaid', agentId: 'app1', purpose: 'ACCREDITATION', status: 'UNPAID', invoiceNo: 'INV-UNPAID', amount: 350, amountCents: 35000, createdAt: '2026-12-01', description: 'رسوم' },
      { id: 'pay-paid', agentId: 'app1', purpose: 'ACCREDITATION', status: 'PAID', invoiceNo: 'INV-PAID', amount: 350, amountCents: 35000, createdAt: '2026-12-02', description: 'رسوم' },
    ]
    createdCertificates = []
    emailInvoices = []
    agentApp = { ...baseApp }
    let res = await approve()
    expect(res.status).toBe(200)
    expect((await res.json()).certSerial).toBe('CERT-1001')
    expect(createdCertificates).toHaveLength(1)
    expect(emailInvoices).toHaveLength(0)
    expect(createdPayments).toHaveLength(2)
    expect(createdCertificates[0].holderName).toBe('Test Rep')
    expect(notifies.at(-1)?.[3]).toContain(`باسم ${createdCertificates[0].holderName}.`)
    // إعفاء متناقض أقدم + مسوّاة: المسوّاة تفوز ولا يُحال للمراجعة
    createdPayments = [
      { id: 'pay-bad', agentId: 'app1', purpose: 'ACCREDITATION', status: 'WAIVED', invoiceNo: 'INV-BAD', amount: 350, amountCents: 0, createdAt: '2026-12-01', description: 'رسوم' },
      { id: 'pay-waived', agentId: 'app1', purpose: 'ACCREDITATION', status: 'WAIVED', invoiceNo: 'INV-W', amount: 0, amountCents: 0, createdAt: '2026-12-02', description: 'رسوم' },
    ]
    createdCertificates = []
    emailInvoices = []
    agentApp = { ...baseApp }
    res = await approve()
    expect(res.status).toBe(200)
    expect(createdCertificates).toHaveLength(1)
    expect(emailInvoices).toHaveLength(0)
    // غير مدفوعتين: الأقدم تُعاد إرسالها برقمها
    createdPayments = [
      { id: 'pay-new', agentId: 'app1', purpose: 'ACCREDITATION', status: 'UNPAID', invoiceNo: 'INV-NEW', amount: 350, amountCents: 35000, createdAt: '2026-12-02', description: 'رسوم' },
      { id: 'pay-old', agentId: 'app1', purpose: 'ACCREDITATION', status: 'UNPAID', invoiceNo: 'INV-OLD', amount: 350, amountCents: 35000, createdAt: '2026-12-01', description: 'رسوم' },
    ]
    createdCertificates = []
    emailInvoices = []
    agentApp = { ...baseApp }
    res = await approve()
    expect(res.status).toBe(200)
    expect((await res.json()).categoryInvoice.invoiceNo).toBe('INV-OLD')
    expect(emailInvoices).toHaveLength(1)
    expect(emailInvoices[0].invoiceNo).toBe('INV-OLD')
    expect(createdCertificates).toHaveLength(0)
    expect(createdPayments).toHaveLength(2)
  })

  test('settle-payment certificate guard: only category-fee payment on an approved accreditation with no certificate', async () => {
    const { accreditationCertificateDue } = await import('@/lib/settle-payment')
    const agent = { status: 'APPROVED', kind: 'ACCREDITATION', certificates: [] }
    const paid = { purpose: 'ACCREDITATION', agentId: 'app1', status: 'PAID', amount: 200, amountCents: 20000 }
    expect(accreditationCertificateDue(paid, agent)).toBe(true)
    expect(accreditationCertificateDue({ ...paid, status: 'UNPAID', amount: 150, amountCents: 15000 }, agent)).toBe(false)
    expect(accreditationCertificateDue({ ...paid, status: 'WAIVED', amount: 0, amountCents: 0 }, agent)).toBe(true)
    expect(accreditationCertificateDue({ ...paid, status: 'WAIVED', amount: 150, amountCents: 15000 }, agent)).toBe(false)
    expect(accreditationCertificateDue({ ...paid, purpose: 'ACCREDITATION_FEE' }, agent)).toBe(false)
    expect(accreditationCertificateDue({ ...paid, purpose: 'APPLICATION_FEE' }, agent)).toBe(false)
    expect(accreditationCertificateDue(paid, { ...agent, status: 'PENDING' })).toBe(false)
    expect(accreditationCertificateDue(paid, { ...agent, status: 'REVOKED' })).toBe(false)
    expect(accreditationCertificateDue(paid, { ...agent, revokedAt: new Date() })).toBe(false)
    expect(accreditationCertificateDue(paid, { ...agent, kind: 'AGENCY' })).toBe(false)
    expect(accreditationCertificateDue(paid, { ...agent, certificates: [{ id: 'c1' }] })).toBe(false)
    expect(accreditationCertificateDue({ ...paid, agentId: null }, agent)).toBe(false)
  })

  test('custom docs from program rules surface with their labels in the resolver', async () => {
    const { resolveAdmissionRequiredDocuments } = await import('@/lib/admission-required-documents')
    const resolved = resolveAdmissionRequiredDocuments({
      category: 'DIPLOMA',
      admissionRules: {
        requiredDocuments: ['DEGREE', 'CUSTOM_X1Y2Z3'],
        customDocuments: [{ type: 'CUSTOM_X1Y2Z3', label: 'شهادة خبرة معتمدة' }],
      },
    })
    expect(resolved.requiredDocs.map((d: any) => d.label)).toContain('شهادة خبرة معتمدة')
  })

  test('client wiring: login prompt, agency rules scope, email confirmation', () => {
    const agentView = readFileSync('src/components/aact/AgentView.tsx', 'utf8')
    expect(agentView).toContain('نرجو تسجيل الدخول لاستكمال الطلب')
    expect(agentView).toContain("navigate('auth')")
    expect(agentView).toContain('تم إرسال رسالة إلى بريدك')
    const applyView = readFileSync('src/components/aact/ApplyView.tsx', 'utf8')
    expect(applyView).toContain('نرجو تسجيل الدخول لاستكمال الطلب')
    expect(applyView).toContain('تم إرسال رسالة إلى بريدك')
    // مسودة التقديم تُمسح بعد نجاح الطلب من مساري النجاح معاً (فحص 2026-11-18)
    expect(applyView).toContain('localStorage.removeItem(APPLY_DRAFT_KEY)')
    expect(applyView).toContain("clearApplyDraft()\n        setDone({ reference: staged.reference")
    expect(applyView).toContain("setDone({ reference: d.reference, invoice: d.invoice || null })\n      clearApplyDraft()")
    const rulesTab = readFileSync('src/components/aact/AdminRulesTab.tsx', 'utf8')
    expect(rulesTab).toContain('إضافة مرفق')
    expect(rulesTab).toContain('/api/admin/agent-rules')
    expect(rulesTab).toContain('قواعد الوكالة والاعتماد')
    const adminView = readFileSync('src/components/aact/AdminView.tsx', 'utf8')
    expect(adminView).toContain('فاتورة رسوم الفئة')
  })
})
