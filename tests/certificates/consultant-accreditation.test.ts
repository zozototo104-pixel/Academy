// Consultant-accreditation fix batch (2026-12-08): holder name by
// category, WAIVED fee display, Arabic name edit + audit, manual
// accreditation issue guards, upload gate for ACCREDITATION, and the
// consultant ID-card upload. Real routes; DB/auth/storage faked.
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'

type AnyRecord = Record<string, any>

const certificates = new Map<string, AnyRecord>()
const agents = new Map<string, AnyRecord>()
const payments: AnyRecord[] = []
const audits: AnyRecord[] = []
const storedFiles = new Map<string, { buffer: Buffer; mimeType: string }>()
let storageSeq = 0
let failManualIssueAudit = false
let failCardAudit = false
let beforeCertificateUpdate: ((row: AnyRecord) => void) | undefined
let currentAdmin: AnyRecord | null = { id: 'admin-1', name: 'Admin', role: 'ADMIN' }

const fakeDb: any = {
  async $transaction(run: (tx: any) => Promise<any>) {
    const createdCertificates = new Map<string, AnyRecord>()
    const createdAudits: AnyRecord[] = []
    const tx = {
      ...fakeDb,
      certificate: {
        ...fakeDb.certificate,
        updateMany: async ({ where, data }: AnyRecord) => {
          const row = certificates.get(where.id)
          if (!row) return { count: 0 }
          beforeCertificateUpdate?.(row)
          if (Object.entries(where).some(([field, value]) => row[field] !== value)) return { count: 0 }
          createdCertificates.set(row.id, { ...row, ...data })
          return { count: 1 }
        },
        findUniqueOrThrow: async ({ where }: AnyRecord) => {
          const row = createdCertificates.get(where.id) ?? certificates.get(where.id)
          if (!row) throw new Error('NOT_FOUND')
          return { ...row }
        },
        create: async ({ data }: AnyRecord) => {
          const row = { id: `cert-${certificates.size + createdCertificates.size + 1}`, valid: true, revokedAt: null, ...data }
          createdCertificates.set(row.id, row)
          return { ...row }
        },
      },
      auditLog: {
        create: async ({ data }: AnyRecord) => {
          if (failCardAudit && data.action === 'UPLOAD_CONSULTANT_CARD') {
            throw new Error('synthetic consultant-card audit write failure')
          }
          if (failManualIssueAudit && data.action === 'ISSUE_ACCREDITATION_CERTIFICATE_MANUAL') {
            throw new Error('synthetic issuance audit write failure')
          }
          const row = { id: `audit-${audits.length + createdAudits.length + 1}`, ...data }
          createdAudits.push(row)
          return row
        },
      },
    }
    const result = await run(tx)
    for (const [id, row] of createdCertificates) certificates.set(id, row)
    audits.push(...createdAudits)
    return result
  },
  $queryRaw: async () => [],
  certificate: {
    findFirst: async ({ where }: AnyRecord) => {
      const row = certificates.get(where?.id)
      return row && row.agentId === where?.agentId ? { ...row } : null
    },
    findUnique: async ({ where }: AnyRecord) => {
      const row = certificates.get(where?.id)
      return row ? { ...row } : null
    },
    create: async ({ data }: AnyRecord) => {
      const row = { id: `cert-${certificates.size + 1}`, valid: true, revokedAt: null, legacy: false, comprehensiveExamId: null, ...data }
      certificates.set(row.id, row)
      return { ...row }
    },
    update: async ({ where, data }: AnyRecord) => {
      const row = certificates.get(where?.id)
      if (!row) throw new Error('NOT_FOUND')
      beforeCertificateUpdate?.(row)
      if (Object.entries(where).some(([key, value]) => row[key] !== value)) {
        throw Object.assign(new Error('Record changed'), { code: 'P2025' })
      }
      Object.assign(row, data)
      return { ...row }
    },
  },
  agentApplication: {
    findFirst: async ({ where }: AnyRecord) =>
      [...agents.values()].find(row => row.email === where.email && row.status === where.status) ?? null,
    findUnique: async ({ where }: AnyRecord) => {
      const row = agents.get(where?.id)
      if (!row) return null
      return { ...row, certificates: [...certificates.values()].filter((c) => c.agentId === row.id) }
    },
  },
  payment: {
    findMany: async ({ where }: AnyRecord) =>
      payments.filter((p) => p.agentId === where.agentId && p.purpose === where.purpose),
  },
  auditLog: {
    create: async ({ data }: AnyRecord) => {
      const row = { id: `audit-${audits.length + 1}`, ...data }
      audits.push(row)
      return row
    },
  },
}

mock.module('@/lib/db', () => ({ db: fakeDb }))
mock.module('@/lib/auth', () => ({
  requireAdmin: async () => {
    if (!currentAdmin) throw new Error('UNAUTHORIZED')
    return currentAdmin
  },
  getCurrentUser: async () => currentAdmin,
}))
mock.module('@/lib/notify', () => ({
  notify: async () => ({}),
  audit: async (actor: any, action: string, entity: string, entityId: string, details?: string) => {
    audits.push({ actorId: actor?.id, action, entity, entityId, details })
    return {}
  },
}))
mock.module('@/lib/mailer', () => ({ emailCertificateIssued: async () => true }))
mock.module('@/lib/settings', () => ({ nextCertSerial: async () => 'AACT-C-2026-00999' }))
mock.module('@/lib/enrollment-completion', () => ({ completeEnrollmentIfEligible: async () => ({ ok: false }) }))
mock.module('@/lib/admin-query', () => ({
  adminPaginationMeta: () => ({}),
  cleanAdminQuery: (v: any) => String(v || '').trim(),
  parseAdminPagination: () => ({ page: 1, pageSize: 25, skip: 0, take: 25 }),
}))
mock.module('@/lib/certificate-identity', () => ({
  certificateNoticeCallback: () => '',
  certificateNoticeKey: () => '',
  certificateNoticeReceiptKey: () => '',
  createCertificateNoticeLedger: () => ({}),
  dispatchCertificateNotice: async () => ({}),
  isDefinitiveWhatsAppRejection: () => false,
  noticeCanSend: () => false,
  noticeView: () => ({}),
  reconcileCertificateNoticeReceipt: async () => null,
  certificateRestorationBlockReason: () => null,
}))
mock.module('@/lib/w3c/certificate-credential', () => ({
  certificateVerificationUrl: (input: any) => `https://verify.test/${input?.qrToken || 'x'}`,
}))
mock.module('@/lib/storage', () => ({
  createSignedStorageUrlForKey: (key: string) => `https://storage.example.test/${key}?signed=1`,
  deleteStoredFile: async (key: string) => storedFiles.delete(String(key)),
  readStoredFile: async (input: { key?: string | null; mimeType?: string | null }) => {
    const stored = input.key ? storedFiles.get(input.key) : null
    return stored ? { buffer: stored.buffer, mimeType: stored.mimeType } : null
  },
  storeFileBuffer: async (input: { buffer: Buffer; fileName: string; mimeType?: string | null; namespace: string }) => {
    const key = `${input.namespace}/file-${++storageSeq}-${input.fileName}`
    storedFiles.set(key, { buffer: input.buffer, mimeType: input.mimeType || 'application/octet-stream' })
    return { provider: 'local', key, url: `/uploads/${key}`, size: input.buffer.byteLength, mimeType: input.mimeType }
  },
  storeFileBufferAtKey: async (input: { buffer: Buffer; key: string; mimeType?: string | null }) => {
    storedFiles.set(input.key, { buffer: input.buffer, mimeType: input.mimeType || 'application/octet-stream' })
    return { provider: 's3', key: input.key, url: '', size: input.buffer.byteLength, mimeType: input.mimeType }
  },
  getFileStreamFromStorageOrBase64: async (input: { key?: string | null }) => {
    const found = input.key ? storedFiles.get(input.key) : null
    if (!found) return null
    return {
      size: found.buffer.length, mimeType: found.mimeType,
      stream: new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array(found.buffer)); controller.close() },
      }),
    }
  },
}))

const { accreditationHolderName, applicationFeeState, applicationFeeSettled, canUploadCertificateFile, shouldFallbackToMultipartUpload } =
  await import('@/lib/accreditation-certificate')
const certsRoute = await import('../../src/app/api/admin/certificates/route')
const cardRoute = await import('../../src/app/api/admin/certificates/[certificateId]/consultant-card/route')
const ownerCardRoute = await import('../../src/app/api/agent-portal/consultant-card/route')
const uploadRoute = await import('../../src/app/api/admin/certificates/[certificateId]/upload/route')

function reset() {
  certificates.clear()
  agents.clear()
  payments.splice(0)
  audits.splice(0)
  storedFiles.clear()
  storageSeq = 0
  failManualIssueAudit = false
  failCardAudit = false
  beforeCertificateUpdate = undefined
  currentAdmin = { id: 'admin-1', name: 'Admin', role: 'ADMIN' }
}
beforeEach(reset)

function seedCert(over: AnyRecord = {}) {
  const cert: AnyRecord = {
    id: 'cert-1', serial: 'AACT-C-2026-00062', qrToken: 'qr-1', type: 'ACCREDITATION',
    holderName: 'الكتاب والحكمة لدراسة العلوم الشرعية والقانونية', holderNameEn: null,
    program: 'اعتماد مستشار دولي', programEn: null, grade: null, gradeEn: null,
    country: 'فلسطين', valid: true, revokedAt: null, legacy: false,
    comprehensiveExamId: null, agentId: 'agent-1', uploadedFileKey: null,
    stampedFileKey: null, consultantCardFileKey: null, consultantCardFileName: null,
    consultantCardMime: null, consultantCardUploadedAt: null,
    issuedAt: new Date('2026-12-07T00:00:00Z'),
    ...over,
  }
  certificates.set(cert.id, cert)
  return cert
}

function seedAgent(over: AnyRecord = {}) {
  const agent: AnyRecord = {
    id: 'agent-1', kind: 'ACCREDITATION', accreditationType: 'CONSULTANT',
    orgName: 'الكتاب والحكمة لدراسة العلوم الشرعية والقانونية',
    repName: 'محمود جمعة الكردي', email: 'rep@test.com', country: 'فلسطين',
    status: 'APPROVED', ...over,
  }
  agents.set(agent.id, agent)
  return agent
}

function jsonReq(body: AnyRecord, url = 'https://aactacademy.test/api/admin/certificates') {
  return {
    headers: new Headers({ 'Content-Type': 'application/json' }),
    json: async () => body,
    nextUrl: new URL(url),
    url,
  } as any
}

describe('accreditation holder name by category', () => {
  test('consultant and trainer are people; company and quality are institutions', () => {
    const base = { orgName: 'مؤسسة الاختبار', repName: 'شخص الاختبار' }
    expect(accreditationHolderName({ ...base, accreditationType: 'CONSULTANT' })).toBe('شخص الاختبار')
    expect(accreditationHolderName({ ...base, accreditationType: 'TRAINER' })).toBe('شخص الاختبار')
    expect(accreditationHolderName({ ...base, accreditationType: 'COMPANY' })).toBe('مؤسسة الاختبار')
    expect(accreditationHolderName({ ...base, accreditationType: 'QUALITY' })).toBe('مؤسسة الاختبار')
  })

  test('both issuance sites use the category rule', () => {
    const settle = readFileSync('src/lib/settle-payment.ts', 'utf8')
    const applications = readFileSync('src/app/api/admin/applications/route.ts', 'utf8')
    expect(settle).toContain('holderName: accreditationHolderName(agent)')
    expect(applications).toContain('holderName: accreditationHolderName(fresh)')
    expect(settle).not.toContain('holderName: agent.orgName')
    expect(applications).not.toContain('holderName: fresh.orgName')
  })
})

describe('application fee display state', () => {
  test('waived and zero are settled as معفاة, never unpaid', () => {
    expect(applicationFeeState({ status: 'WAIVED', amount: 0 })).toBe('WAIVED')
    expect(applicationFeeState({ status: 'UNPAID', amount: 0 })).toBe('WAIVED')
    expect(applicationFeeState({ status: 'PAID', amount: 100 })).toBe('PAID')
    expect(applicationFeeState({ status: 'UNPAID', amount: 100 })).toBe('UNPAID')
    expect(applicationFeeSettled({ status: 'WAIVED', amount: 0 })).toBe(true)
    expect(applicationFeeSettled({ status: 'UNPAID', amount: 100 })).toBe(false)
    const adminView = readFileSync('src/components/aact/AdminView.tsx', 'utf8')
    expect(adminView).toContain("'معفاة'")
    expect(adminView).not.toContain("applicationFee.status !== 'PAID'")
  })
})

describe('PATCH certificate holder name', () => {
  test('direct edits do not change the name used to verify a historical exam certificate', async () => {
    seedCert({ type: 'COMPREHENSIVE_EXAM', comprehensiveExamId: 'fixture-exam' })
    const original = { ...certificates.get('cert-1') }
    const response = await certsRoute.PATCH(jsonReq({ action: 'update', id: 'cert-1', holderName: 'Corrected Holder', expectedHolderName: original.holderName }))
    expect(response.status).toBe(409)
    expect((await response.json()).code).toBe('CERTIFICATE_NAME_HISTORICAL_RECORD')
    expect(certificates.get('cert-1')).toEqual(original)
    expect(audits.find((entry) => entry.action === 'UPDATE_CERTIFICATE_HOLDER_NAME')).toBeUndefined()
  })

  test('a fixed PDF cannot silently keep the old printed name after a direct name edit', async () => {
    seedCert({ stampedFileKey: 'certificates/regular-stamped/original.pdf' })
    const original = { ...certificates.get('cert-1') }
    const response = await certsRoute.PATCH(jsonReq({ action: 'update', id: 'cert-1', holderName: 'Corrected Holder', expectedHolderName: original.holderName }))
    expect(response.status).toBe(409)
    expect((await response.json()).code).toBe('CERTIFICATE_NAME_REPLACEMENT_REQUIRED')
    expect(certificates.get('cert-1')).toEqual(original)
    expect(audits.find((entry) => entry.action === 'UPDATE_CERTIFICATE_HOLDER_NAME')).toBeUndefined()
  })

  test('corrects the Arabic name in place and audits old to new', async () => {
    const cert = seedCert()
    const res = await certsRoute.PATCH(jsonReq({ action: 'update', id: 'cert-1', holderName: 'محمود جمعة الكردي', expectedHolderName: cert.holderName }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.certificate.holderName).toBe('محمود جمعة الكردي')
    expect(body.certificate.serial).toBe('AACT-C-2026-00062')
    const auditRow = audits.find((a) => a.action === 'UPDATE_CERTIFICATE_HOLDER_NAME')
    expect(auditRow).toBeTruthy()
    expect(JSON.parse(auditRow!.details)).toEqual({
      serial: 'AACT-C-2026-00062',
      from: 'الكتاب والحكمة لدراسة العلوم الشرعية والقانونية',
      to: 'محمود جمعة الكردي',
    })
  })

  test('name edit does not wipe English fields, and empty name is refused', async () => {
    const cert = seedCert({ holderNameEn: 'Mahmoud Al-Kurdi', programEn: 'Consultant' })
    const res = await certsRoute.PATCH(jsonReq({ action: 'update', id: 'cert-1', holderName: 'محمود الكردي', expectedHolderName: cert.holderName }))
    const body = await res.json()
    expect(body.certificate.holderNameEn).toBe('Mahmoud Al-Kurdi')
    expect(body.certificate.programEn).toBe('Consultant')

    const empty = await certsRoute.PATCH(jsonReq({ action: 'update', id: 'cert-1', holderName: '   ' }))
    expect(empty.status).toBe(400)
    expect(certificates.get('cert-1')!.holderName).toBe('محمود الكردي')
  })
})

describe('certificate edit snapshots', () => {
  test('the dialog displays and submits the same original Arabic name', () => {
    const ui = readFileSync('src/components/aact/AdminExtras.tsx', 'utf8')
    const dialog = ui.slice(ui.indexOf('const editCertificateHolderName'), ui.indexOf('const uploadConsultantCard'))
    expect(dialog).toContain("const expectedHolderName = certificate.holderName || ''")
    expect(dialog).toContain('defaultValue: expectedHolderName')
    expect(dialog).toContain('holderName: holderName.trim(), expectedHolderName')
  })

  test('a second open dialog cannot undo a corrected certificate name', async () => {
    const cert = seedCert({ holderName: 'Original holder' })
    const expectedHolderName = cert.holderName
    const correct = await certsRoute.PATCH(jsonReq({
      action: 'update', id: cert.id, holderName: 'Corrected holder', expectedHolderName,
    }))
    expect(correct.status).toBe(200)

    const stale = await certsRoute.PATCH(jsonReq({
      action: 'update', id: cert.id, holderName: expectedHolderName, expectedHolderName,
    }))
    expect(stale.status).toBe(409)
    expect((await stale.json()).code).toBe('CERTIFICATE_NAME_STALE')
    expect(cert.holderName).toBe('Corrected holder')
    expect(cert.serial).toBe('AACT-C-2026-00062')
    expect(cert.qrToken).toBe('qr-1')
    expect(audits.map((entry) => entry.action)).toEqual(['UPDATE_CERTIFICATE_HOLDER_NAME'])
  })

  test('a missing snapshot is rejected and a current no-op does not write or audit', async () => {
    const cert = seedCert({ holderName: 'Current holder' })
    const missing = await certsRoute.PATCH(jsonReq({
      action: 'update', id: cert.id, holderName: 'Another holder',
    }))
    expect(missing.status).toBe(409)
    expect((await missing.json()).code).toBe('CERTIFICATE_NAME_STALE')
    beforeCertificateUpdate = () => { throw new Error('Unexpected write for an unchanged name') }
    const unchanged = await certsRoute.PATCH(jsonReq({
      action: 'update', id: cert.id, holderName: cert.holderName, expectedHolderName: cert.holderName,
    }))
    expect(unchanged.status).toBe(200)
    expect(cert.holderName).toBe('Current holder')
    expect(audits).toHaveLength(0)
  })

  test('refresh-required conflict also covers a name changed after the server read', async () => {
    const cert = seedCert({ holderName: 'Original holder' })
    const expectedHolderName = cert.holderName
    beforeCertificateUpdate = (row) => { row.holderName = 'Other saved holder' }
    const stale = await certsRoute.PATCH(jsonReq({
      action: 'update', id: cert.id, holderName: 'My correction', expectedHolderName,
    }))
    expect(stale.status).toBe(409)
    expect((await stale.json()).code).toBe('CERTIFICATE_NAME_STALE')
    expect(cert.holderName).toBe('Other saved holder')
    expect(audits).toHaveLength(0)
  })

  test('keeping the old Arabic value while editing English does not overwrite a corrected name and PDF', async () => {
    const cert = seedCert({ holderName: 'Original holder', stampedFileKey: 'certificates/original.pdf' })
    const expectedHolderName = cert.holderName
    beforeCertificateUpdate = (row) => {
      row.holderName = 'Corrected holder'
      row.stampedFileKey = 'certificates/corrected.pdf'
    }
    const edit = await certsRoute.PATCH(jsonReq({
      action: 'update', id: cert.id, holderName: expectedHolderName, expectedHolderName, programEn: 'New English label',
    }))
    expect(edit.status).toBe(200)
    expect(cert.holderName).toBe('Corrected holder')
    expect(cert.stampedFileKey).toBe('certificates/corrected.pdf')
    expect(cert.programEn).toBe('New English label')
    expect(audits.map((entry) => entry.action)).toEqual(['UPDATE_CERTIFICATE_ENGLISH_FIELDS'])

    beforeCertificateUpdate = undefined
    const englishOnly = await certsRoute.PATCH(jsonReq({ action: 'update', id: cert.id, gradeEn: 'Excellent' }))
    expect(englishOnly.status).toBe(200)
    expect(cert.holderName).toBe('Corrected holder')
    expect(cert.gradeEn).toBe('Excellent')
  })
})

describe('manual accreditation issue', () => {
  test('issues with the person name when the category fee is waived-settled', async () => {
    seedAgent()
    payments.push({ agentId: 'agent-1', purpose: 'ACCREDITATION', status: 'WAIVED', amount: 0, amountCents: 0 })
    const res = await certsRoute.POST(jsonReq({ action: 'issue-accreditation', agentId: 'agent-1' }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.certificate.holderName).toBe('محمود جمعة الكردي')
    expect(body.certificate.type).toBe('ACCREDITATION')
    expect(audits.some((a) => a.action === 'ISSUE_ACCREDITATION_CERTIFICATE_MANUAL')).toBe(true)
  })

  test('rolls back manual issuance on failed audit and records exactly one authenticated issuer on retry', async () => {
    seedAgent()
    const settled = { agentId: 'agent-1', purpose: 'ACCREDITATION', status: 'PAID', amount: 350, amountCents: 35000 }
    payments.push({ ...settled })
    const issue = () => certsRoute.POST(jsonReq({
      action: 'issue-accreditation', agentId: 'agent-1',
      actorId: 'not-the-authenticated-admin',
    }))

    failManualIssueAudit = true
    expect((await issue()).status).toBe(500)
    expect(certificates.size).toBe(0)
    expect(audits).toHaveLength(0)
    expect(payments).toEqual([settled])

    failManualIssueAudit = false
    const retry = await issue()
    expect(retry.status).toBe(200)
    const { certificate } = await retry.json()
    expect(certificates.size).toBe(1)
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      action: 'ISSUE_ACCREDITATION_CERTIFICATE_MANUAL', entity: 'Certificate', entityId: certificate.id,
      actorId: 'admin-1', actorName: 'Admin',
    })
    expect((await issue()).status).toBe(409)
    expect(certificates.size).toBe(1)
    expect(audits).toHaveLength(1)
    expect(payments).toEqual([settled])
  })

  test('refuses duplicate active certificate and unsettled category fee', async () => {
    seedAgent()
    seedCert()
    payments.push({ agentId: 'agent-1', purpose: 'ACCREDITATION', status: 'PAID', amount: 350, amountCents: 35000 })
    const dup = await certsRoute.POST(jsonReq({ action: 'issue-accreditation', agentId: 'agent-1' }))
    expect(dup.status).toBe(409)

    reset()
    seedAgent()
    payments.push({ agentId: 'agent-1', purpose: 'ACCREDITATION', status: 'UNPAID', amount: 350, amountCents: 35000 })
    const unpaid = await certsRoute.POST(jsonReq({ action: 'issue-accreditation', agentId: 'agent-1' }))
    expect(unpaid.status).toBe(409)
    expect(certificates.size).toBe(0)
  })

  test('refuses approved agent with no category invoice at all (zero is manual pricing, not free)', async () => {
    seedAgent()
    const res = await certsRoute.POST(jsonReq({ action: 'issue-accreditation', agentId: 'agent-1' }))
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toContain('بلا فاتورة رسوم فئة مسوّاة')
    expect(certificates.size).toBe(0)
  })

  test('refuses non-approved and non-accreditation agents', async () => {
    seedAgent({ status: 'PENDING' })
    const pending = await certsRoute.POST(jsonReq({ action: 'issue-accreditation', agentId: 'agent-1' }))
    expect(pending.status).toBe(409)
    reset()
    seedAgent({ kind: 'AGENCY', accreditationType: null })
    const agency = await certsRoute.POST(jsonReq({ action: 'issue-accreditation', agentId: 'agent-1' }))
    expect(agency.status).toBe(409)
  })
})

describe('certificate file upload gate', () => {
  test('accreditation accepted; legacy and comprehensive still refused', async () => {
    expect(canUploadCertificateFile({ type: 'ACCREDITATION', legacy: false, comprehensiveExamId: null })).toBe(true)
    expect(canUploadCertificateFile({ type: 'PROGRAM_COMPLETION', legacy: false, comprehensiveExamId: null })).toBe(true)
    expect(canUploadCertificateFile({ type: 'PROGRAM_COMPLETION', legacy: true, comprehensiveExamId: null })).toBe(false)
    expect(canUploadCertificateFile({ type: 'COMPREHENSIVE_EXAM', legacy: false, comprehensiveExamId: 'exam-1' })).toBe(false)

    seedCert()
    const presign = await uploadRoute.POST(
      jsonReq({ action: 'PRESIGN', size: 100, mimeType: 'application/pdf' }, 'https://aactacademy.test/api/admin/certificates/cert-1/upload'),
      { params: Promise.resolve({ certificateId: 'cert-1' }) } as any,
    )
    // 422 = direct upload not configured in test env; either way the
    // accreditation certificate passed the type gate (not 404).
    expect([200, 422]).toContain(presign.status)

    reset()
    seedCert({ type: 'COMPREHENSIVE_EXAM', comprehensiveExamId: 'exam-1' })
    const refused = await uploadRoute.POST(
      jsonReq({ action: 'PRESIGN', size: 100, mimeType: 'application/pdf' }, 'https://aactacademy.test/api/admin/certificates/cert-1/upload'),
      { params: Promise.resolve({ certificateId: 'cert-1' }) } as any,
    )
    expect(refused.status).toBe(404)
  })
})

describe('consultant ID card upload', () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 1),
  ])

  function makeUpload(
    transport: 'multipart' | 'signed storage', bytes: Buffer, name: string, snapshot?: string | null,
  ) {
    const url = 'https://aactacademy.test/api/admin/certificates/cert-1/consultant-card'
    if (transport === 'signed storage') {
      const key = 'certificates/regular-pending/cert-1/00000000-0000-4000-8000-000000000001.png'
      storedFiles.set(key, { buffer: bytes, mimeType: 'image/png' })
      return jsonReq({ action: 'SAVE', key, size: bytes.length, fileName: name, ...(snapshot === undefined ? {} : { expectedCardFileKey: snapshot }) }, url)
    }
    const form = new FormData()
    form.append('file', new File([new Uint8Array(bytes)], name, { type: 'image/png' }))
    if (snapshot !== undefined) form.append('expectedCardFileKey', snapshot ?? '')
    return { headers: new Headers(), formData: async () => form, url } as any
  }

  const context = { params: Promise.resolve({ certificateId: 'cert-1' }) }
  const oldCardKey = 'certificates/consultant-cards/old.png'
  const replacement = Buffer.concat([png, Buffer.from('new card')])

  for (const transport of ['multipart', 'signed storage'] as const) {
    test(`${transport}: stale selection is refused and the owner keeps the newer bytes`, async () => {
      const newerKey = 'certificates/consultant-cards/newer.png'
      const current = seedCert({
        consultantCardFileKey: newerKey, consultantCardFileName: 'newer.png', consultantCardMime: 'image/png',
      })
      const agency = seedAgent()
      storedFiles.set(newerKey, { buffer: replacement, mimeType: 'image/png' })
      const request = makeUpload(transport, png, 'old-selection.png', oldCardKey)
      const res = await cardRoute.POST(request, context)
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ code: 'CONSULTANT_CARD_CHANGED' })
      expect(certificates.get(current.id)).toEqual(current)
      expect(audits).toHaveLength(0)
      expect(storageSeq).toBe(0)
      const ownerReq = { nextUrl: new URL('https://qa.example.test/api/agent-portal/consultant-card?certificateId=cert-1&download=1') } as any
      currentAdmin = { id: 'owner-1', email: agency.email, role: 'STUDENT' }
      const owner = await ownerCardRoute.GET(ownerReq)
      expect(owner.status).toBe(200)
      expect(owner.headers.get('Content-Disposition')).toContain(current.serial)
      expect(Buffer.from(await owner.arrayBuffer())).toEqual(replacement)
    })

    test(`${transport}: absent snapshot cannot start a first upload; explicit no-card can`, async () => {
      seedCert()
      expect((await cardRoute.POST(makeUpload(transport, png, 'missing.png'), context)).status).toBe(409)
      expect(certificates.get('cert-1')!.consultantCardFileKey).toBeNull()
      expect(audits).toHaveLength(0)
      expect(storageSeq).toBe(0)
      expect((await cardRoute.POST(makeUpload(transport, png, 'new.png', null), context)).status).toBe(200)
      expect((await cardRoute.POST(makeUpload(transport, replacement, 'second.png', null), context)).status).toBe(409)
      expect(audits).toHaveLength(1)
    })

    test(`${transport}: failed audit keeps the old card, retry commits one audited replacement`, async () => {
      const initial = seedCert({
        consultantCardFileKey: oldCardKey, consultantCardFileName: 'old.png',
        consultantCardMime: 'image/png', consultantCardUploadedAt: new Date('2026-12-08T08:00:00Z'),
      })
      const snapshot = { ...initial }
      storedFiles.set(oldCardKey, { buffer: png, mimeType: 'image/png' })
      const request = makeUpload(transport, replacement, 'fresh.png', oldCardKey)
      const initialKeys = [...storedFiles.keys()]

      failCardAudit = true
      expect((await cardRoute.POST(request, context)).status).toBe(500)
      expect(certificates.get('cert-1')).toEqual(snapshot)
      expect(audits).toHaveLength(0)
      expect([...storedFiles.keys()]).toEqual(initialKeys)
      expect(Buffer.from(await (await cardRoute.GET(request, context)).arrayBuffer())).toEqual(png)

      failCardAudit = false
      expect((await cardRoute.POST(request, context)).status).toBe(200)
      const saved = certificates.get('cert-1')!
      expect(saved.consultantCardFileKey).not.toBe(oldCardKey)
      expect(saved.consultantCardFileName).toBe('fresh.png')
      expect([saved.serial, saved.qrToken]).toEqual([snapshot.serial, snapshot.qrToken])
      expect(audits).toHaveLength(1)
      expect(audits[0]).toMatchObject({ actorId: 'admin-1', action: 'UPLOAD_CONSULTANT_CARD', entityId: 'cert-1' })
      expect([...storedFiles.keys()]).toEqual([saved.consultantCardFileKey])
      expect(Buffer.from(await (await cardRoute.GET(request, context)).arrayBuffer())).toEqual(replacement)
    })
  }

  test('presign checks the selected revision before preparing signed storage', async () => {
    seedCert({ consultantCardFileKey: oldCardKey })
    const request = (expectedCardFileKey: string | null) => jsonReq({
      action: 'PRESIGN', size: png.length, mimeType: 'image/png', expectedCardFileKey,
    })
    const config = {
      AACT_S3_ENDPOINT: 'https://storage.example.test', AACT_S3_BUCKET: 'synthetic',
      AACT_S3_ACCESS_KEY_ID: 'synthetic-key', AACT_S3_SECRET_ACCESS_KEY: 'synthetic-secret',
    }
    const previous = Object.entries(config).map(([name, value]) => {
      const original = process.env[name]
      process.env[name] = value
      return [name, original] as const
    })
    try {
      expect((await cardRoute.POST(request(null), context)).status).toBe(409)
      const fresh = await cardRoute.POST(request(oldCardKey), context)
      expect(fresh.status).toBe(200)
      expect((await fresh.json()).uploadUrl).toStartWith('https://storage.example.test/')
      expect(audits).toHaveLength(0)
      expect(storedFiles.size).toBe(0)
    } finally {
      for (const [name, original] of previous) {
        if (original === undefined) delete process.env[name]
        else process.env[name] = original
      }
    }
  })

  test('an accredited owner downloads the exact fresh card above 6 MiB', async () => {
    const current = seedCert()
    const agency = seedAgent()
    const largePng = Buffer.concat([png, Buffer.alloc(6 * 1024 * 1024 + 7, 21)])
    expect((await cardRoute.POST(makeUpload('signed storage', largePng, 'large.png', null), context)).status).toBe(200)
    currentAdmin = { id: 'owner-1', email: agency.email, role: 'STUDENT' }
    const owner = await ownerCardRoute.GET({
      nextUrl: new URL('https://qa.example.test/api/agent-portal/consultant-card?certificateId=cert-1&download=1'),
    } as any)
    expect(owner.status).toBe(200)
    expect(owner.headers.get('Content-Disposition')).toContain(current.serial)
    expect(Buffer.from(await owner.arrayBuffer())).toEqual(largePng)
  })

  test('a concurrent update wins without being overwritten or losing its stored bytes', async () => {
    seedCert({ consultantCardFileKey: oldCardKey, consultantCardFileName: 'old.png', consultantCardMime: 'image/png' })
    storedFiles.set(oldCardKey, { buffer: png, mimeType: 'image/png' })
    const winningKey = 'certificates/consultant-cards/winner.png'
    beforeCertificateUpdate = (row) => {
      storedFiles.set(winningKey, { buffer: png, mimeType: 'image/png' })
      row.consultantCardFileKey = winningKey
      row.consultantCardFileName = 'winner.png'
    }

    const request = makeUpload('multipart', replacement, 'stale.png', oldCardKey)
    expect((await cardRoute.POST(request, context)).status).toBe(409)
    expect(certificates.get('cert-1')!.consultantCardFileKey).toBe(winningKey)
    expect(audits).toHaveLength(0)
    expect([...storedFiles.keys()]).toEqual([oldCardKey, winningKey])
  })

  test('multipart upload stores the card, audits, and preview serves it', async () => {
    seedCert()
    const form = new FormData()
    form.append('file', new File([new Uint8Array(png)], 'card.png', { type: 'image/png' }))
    form.append('expectedCardFileKey', '')
    const req = {
      headers: new Headers(),
      formData: async () => form,
      json: async () => ({}),
      nextUrl: new URL('https://aactacademy.test/api/admin/certificates/cert-1/consultant-card'),
    } as any
    const res = await cardRoute.POST(req, { params: Promise.resolve({ certificateId: 'cert-1' }) } as any)
    expect(res.status).toBe(200)
    const saved = certificates.get('cert-1')!
    expect(saved.consultantCardFileKey).toContain('certificates/consultant-cards/')
    expect(saved.consultantCardMime).toBe('image/png')
    expect(audits.some((a) => a.action === 'UPLOAD_CONSULTANT_CARD')).toBe(true)

    const preview = await cardRoute.GET(req, { params: Promise.resolve({ certificateId: 'cert-1' }) } as any)
    expect(preview.status).toBe(200)
    expect(preview.headers.get('Content-Type')).toBe('image/png')
  })

  test('refuses non-accreditation certificates and bad file types', async () => {
    seedCert({ type: 'PROGRAM_COMPLETION' })
    const form = new FormData()
    form.append('file', new File([new Uint8Array(png)], 'card.png', { type: 'image/png' }))
    const req = {
      headers: new Headers(),
      formData: async () => form,
      json: async () => ({}),
      nextUrl: new URL('https://aactacademy.test/api/admin/certificates/cert-1/consultant-card'),
    } as any
    const refused = await cardRoute.POST(req, { params: Promise.resolve({ certificateId: 'cert-1' }) } as any)
    expect(refused.status).toBe(404)

    reset()
    seedCert()
    const badForm = new FormData()
    badForm.append('file', new File(['not an image'], 'card.txt', { type: 'text/plain' }))
    badForm.append('expectedCardFileKey', '')
    const badReq = { ...req, formData: async () => badForm }
    const bad = await cardRoute.POST(badReq, { params: Promise.resolve({ certificateId: 'cert-1' }) } as any)
    expect(bad.status).toBe(400)
    expect(certificates.get('cert-1')!.consultantCardFileKey).toBeNull()
  })
})

describe('stamp upload multipart fallback (live QA 2026-12-08)', () => {
  test('small files fall back when direct PUT is blocked; large do not', () => {
    expect(shouldFallbackToMultipartUpload(1024)).toBe(true)
    expect(shouldFallbackToMultipartUpload(4 * 1024 * 1024)).toBe(true)
    expect(shouldFallbackToMultipartUpload(4 * 1024 * 1024 + 1)).toBe(false)
    expect(shouldFallbackToMultipartUpload(10 * 1024 * 1024)).toBe(false)
    expect(shouldFallbackToMultipartUpload(0)).toBe(false)
  })

  test('client catches blocked PUT and falls back instead of Failed to fetch', () => {
    const extras = readFileSync('src/components/aact/AdminExtras.tsx', 'utf8')
    expect(extras).toContain('shouldFallbackToMultipartUpload(file.size)) return null')
    expect(extras).toContain('أكبر من 4MB')
  })

  test('consultant card upload does not swallow the clear large-file error', () => {
    const extras = readFileSync('src/components/aact/AdminExtras.tsx', 'utf8')
    expect(extras).not.toContain('directRegularCertFile(certificate, file).catch(() => null)')
    const cardUpload = extras.slice(extras.indexOf('const uploadConsultantCard'), extras.indexOf('const changeCertificateValidity'))
    expect(cardUpload).toContain('const key = await directRegularCertFile(certificate, file, { url, expectedCardFileKey })')
    expect(cardUpload).toContain('const { file, expectedCardFileKey } = draft')
    expect(cardUpload).toContain("fd.append('expectedCardFileKey', expectedCardFileKey ?? '')")
    expect(cardUpload).toContain('fileName: file.name, expectedCardFileKey')
    expect(extras).toContain('[c.serial]: { file, expectedCardFileKey: c.consultantCardFileKey ?? null }')
    expect(extras).toContain("e.currentTarget.value = ''")
  })

  test('agents list row badges waived fees as معفاة, unpaid stays رسوم غير مسددة', () => {
    const adminView = readFileSync('src/components/aact/AdminView.tsx', 'utf8')
    expect(adminView).toContain("feeState === 'WAIVED'")
    expect(adminView).toContain("feeState === 'UNPAID'")
    expect(adminView).toContain('>معفاة</Badge>')
    expect(adminView).toContain('>رسوم غير مسددة</Badge>')
  })
})
