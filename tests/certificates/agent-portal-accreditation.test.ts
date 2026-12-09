// بوابة «بوابتي» بعد فصل العرض (2026-12-08): الممثل يرى العقد
// والعمولات، والمعتمد يرى اعتماده وشهاداته وكارنيهه فقط. مسار
// الكارنيه للمالك وحده، وبيانات الشهادات بلا مفاتيح تخزين أبداً.
// Real routes; DB/auth/storage faked.
import { beforeEach, describe, expect, mock, test } from 'bun:test'

type AnyRecord = Record<string, any>

const apps = new Map<string, AnyRecord>()
const certificates = new Map<string, AnyRecord>()
const storedFiles = new Map<string, { buffer: Buffer; mimeType: string }>()
let currentUser: AnyRecord | null = null

const fakeDb: any = {
  agentApplication: {
    findFirst: async ({ where }: AnyRecord) => {
      const row = [...apps.values()].find(
        (a) => a.email === where.email && a.status === where.status,
      )
      if (!row) return null
      return {
        ...row,
        revenueShares: row.revenueShares || [],
        certificates: [...certificates.values()].filter((c) => c.agentId === row.id),
      }
    },
  },
  certificate: {
    findFirst: async ({ where }: AnyRecord) => {
      const row = certificates.get(where?.id)
      if (!row || row.agentId !== where?.agentId) return null
      return { ...row }
    },
  },
}

mock.module('@/lib/db', () => ({ db: fakeDb }))
mock.module('@/lib/auth', () => ({
  getCurrentUser: async () => currentUser,
  requireAdmin: async () => {
    if (!currentUser || currentUser.role !== 'ADMIN') throw new Error('UNAUTHORIZED')
    return currentUser
  },
}))
mock.module('@/lib/legacy-certificate-files', () => ({
  readLegacyCertificateStoredFile: async (key: string) => {
    const stored = storedFiles.get(key)
    return stored ? { buffer: stored.buffer, mimeType: stored.mimeType } : null
  },
  sniffLegacyCertificateMime: (buffer: Buffer) =>
    buffer.subarray(0, 4).toString() === '%PDF' ? 'application/pdf' : null,
}))

const lib = await import('@/lib/accreditation-certificate')
const portalRoute = await import('../../src/app/api/agent-portal/route')
const cardRoute = await import('../../src/app/api/agent-portal/consultant-card/route')

const CARD_KEY = 'certificates/consultant-cards/secret-key-1.pdf'

function seed() {
  apps.clear()
  certificates.clear()
  storedFiles.clear()
  apps.set('agent-1', {
    id: 'agent-1', email: 'consultant@example.test', status: 'APPROVED',
    kind: 'ACCREDITATION', accreditationType: 'CONSULTANT',
    orgName: 'مؤسسة الكتاب والحكمة', repName: 'محمود جمعة الكردي',
    country: 'فلسطين', territory: null, exclusive: false,
    commissionRate: null, committeeFee: null,
    contractNo: null, startDate: null, endDate: null,
    revenueShares: [],
  })
  apps.set('agent-2', {
    id: 'agent-2', email: 'other@example.test', status: 'APPROVED',
    kind: 'ACCREDITATION', accreditationType: 'TRAINER',
    orgName: 'مركز آخر', repName: 'شخص آخر', country: 'الأردن',
    revenueShares: [],
  })
  certificates.set('cert-1', {
    id: 'cert-1', agentId: 'agent-1', serial: 'AACT-C-2026-00062',
    qrToken: 'qr-1', type: 'ACCREDITATION', legacy: false,
    comprehensiveExamId: null, holderName: 'محمود جمعة الكردي',
    program: 'اعتماد مستشار دولي', country: 'فلسطين',
    issuedAt: new Date('2026-12-07T00:00:00Z'), valid: true, revokedAt: null,
    uploadedFileKey: 'certificates/regular-originals/secret-a.pdf',
    stampedFileKey: 'certificates/regular-stamped/secret-b.pdf',
    consultantCardFileKey: CARD_KEY,
    consultantCardFileName: 'كارنيه.pdf',
    consultantCardMime: 'application/pdf',
    consultantCardUploadedAt: new Date('2026-12-08T00:00:00Z'),
  })
  certificates.set('cert-2', {
    id: 'cert-2', agentId: 'agent-1', serial: 'AACT-C-2026-00063',
    qrToken: 'qr-2', type: 'ACCREDITATION', legacy: false,
    comprehensiveExamId: null, holderName: 'محمود جمعة الكردي',
    program: 'اعتماد مستشار دولي', country: 'فلسطين',
    issuedAt: new Date('2026-12-07T00:00:00Z'), valid: true, revokedAt: null,
    consultantCardFileKey: null,
  })
  storedFiles.set(CARD_KEY, {
    buffer: Buffer.from('%PDF-1.4 consultant card'),
    mimeType: 'application/pdf',
  })
  currentUser = { id: 'u-1', email: 'consultant@example.test', role: 'STUDENT' }
}
beforeEach(seed)

function cardRequest(query: string) {
  return { nextUrl: new URL(`https://academy.test/api/agent-portal/consultant-card${query}`) } as any
}

describe('portal view branching', () => {
  test('agency keeps representative view, accreditation gets its own', () => {
    expect(lib.portalViewKind('AGENCY')).toBe('AGENCY')
    expect(lib.portalViewKind('ACCREDITATION')).toBe('ACCREDITATION')
    expect(lib.portalViewKind(null)).toBe('AGENCY')
    expect(lib.portalViewKind(undefined)).toBe('AGENCY')
  })

  test('accreditation labels match certificate labels', () => {
    expect(lib.accreditationTypeLabel('CONSULTANT')).toBe('اعتماد مستشار دولي')
    expect(lib.accreditationTypeLabel('TRAINER')).toBe('اعتماد مدرب دولي معتمد')
    expect(lib.accreditationTypeLabel('COMPANY')).toBe('اعتماد هيئة تدريبية (شركة/مؤسسة/مركز)')
    expect(lib.accreditationTypeLabel('QUALITY')).toBe('اعتماد الجودة')
  })

  test('holder display name: person categories repName, institutions orgName', () => {
    const base = { orgName: 'مؤسسة الكتاب والحكمة', repName: 'محمود جمعة الكردي' }
    expect(lib.accreditationHolderName({ ...base, accreditationType: 'CONSULTANT' })).toBe('محمود جمعة الكردي')
    expect(lib.accreditationHolderName({ ...base, accreditationType: 'TRAINER' })).toBe('محمود جمعة الكردي')
    expect(lib.accreditationHolderName({ ...base, accreditationType: 'COMPANY' })).toBe('مؤسسة الكتاب والحكمة')
    expect(lib.accreditationHolderName({ ...base, accreditationType: 'QUALITY' })).toBe('مؤسسة الكتاب والحكمة')
  })
})

describe('portal certificate mapping', () => {
  test('never leaks storage keys, exposes card presence only', () => {
    const mapped = lib.mapPortalCertificate(certificates.get('cert-1')!)
    const json = JSON.stringify(mapped)
    expect(json).not.toContain('uploadedFileKey')
    expect(json).not.toContain('stampedFileKey')
    expect(json).not.toContain('consultantCardFileKey')
    expect(json).not.toContain('secret-a')
    expect(json).not.toContain('secret-b')
    expect(json).not.toContain('secret-key-1')
    expect(mapped.hasConsultantCard).toBe(true)
    expect(mapped.consultantCardFileName).toBe('كارنيه.pdf')
    expect(mapped.serial).toBe('AACT-C-2026-00062')
    expect(mapped.holderName).toBe('محمود جمعة الكردي')
  })

  test('no card uploaded means no card metadata', () => {
    const mapped = lib.mapPortalCertificate(certificates.get('cert-2')!)
    expect(mapped.hasConsultantCard).toBe(false)
    expect(mapped.consultantCardFileName).toBeNull()
    expect(mapped.consultantCardMime).toBeNull()
    expect(mapped.consultantCardUploadedAt).toBeNull()
  })

  test('revoked certificate advertises no card and no card metadata', () => {
    const cert = certificates.get('cert-1')!
    cert.valid = false
    cert.revokedAt = new Date('2026-12-08T12:00:00Z')
    const mapped = lib.mapPortalCertificate(cert)
    expect(mapped.hasConsultantCard).toBe(false)
    expect(mapped.consultantCardFileName).toBeNull()
    expect(mapped.consultantCardMime).toBeNull()
    expect(mapped.consultantCardUploadedAt).toBeNull()
    // Either revocation marker alone closes the card.
    cert.valid = true
    expect(lib.mapPortalCertificate(cert).hasConsultantCard).toBe(false)
    cert.revokedAt = null
    cert.valid = false
    expect(lib.mapPortalCertificate(cert).hasConsultantCard).toBe(false)
  })

  test('GET /api/agent-portal sends mapped certificates, shares/totals intact', async () => {
    const res = await portalRoute.GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    const json = JSON.stringify(body)
    expect(json).not.toContain('secret-key-1')
    expect(json).not.toContain('consultantCardFileKey')
    expect(body.portal.contract.kind).toBe('ACCREDITATION')
    expect(body.portal.certificates).toHaveLength(2)
    expect(body.portal.certificates[0].hasConsultantCard).toBe(true)
    expect(body.portal.shares).toEqual([])
    expect(body.portal.totals).toEqual({ due: 0, paid: 0, dueCount: 0 })
  })
})

describe('owner consultant-card route authorization', () => {
  test('owner previews own card inline, key never in headers', async () => {
    const res = await cardRoute.GET(cardRequest('?certificateId=cert-1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toContain('inline')
    expect(res.headers.get('content-disposition')).toContain('AACT-C-2026-00062')
    expect(res.headers.get('content-disposition')).not.toContain('secret-key-1')
    expect(await res.text()).toContain('%PDF-1.4')
  })

  test('owner streams a card larger than the buffered response limit without changing its bytes', async () => {
    const buffer = Buffer.alloc(6 * 1024 * 1024, 0x61)
    buffer.write('%PDF-1.4')
    storedFiles.set(CARD_KEY, { buffer, mimeType: 'application/pdf' })
    const res = await cardRoute.GET(cardRequest('?certificateId=cert-1&download=1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toContain('attachment')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const reader = res.body!.getReader()
    const chunks: Uint8Array[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
    }
    expect(chunks.length).toBeGreaterThan(1)
    expect(Buffer.concat(chunks).equals(buffer)).toBe(true)
  })

  test('owner downloads own card as attachment', async () => {
    const res = await cardRoute.GET(cardRequest('?certificateId=cert-1&download=1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('attachment')
  })

  test('revoked certificate closes the card to its owner', async () => {
    const cert = certificates.get('cert-1')!
    cert.valid = false
    cert.revokedAt = new Date('2026-12-08T12:00:00Z')
    expect((await cardRoute.GET(cardRequest('?certificateId=cert-1'))).status).toBe(404)
    expect((await cardRoute.GET(cardRequest('?certificateId=cert-1&download=1'))).status).toBe(404)
    // Either revocation marker alone closes it.
    cert.valid = true
    expect((await cardRoute.GET(cardRequest('?certificateId=cert-1'))).status).toBe(404)
    cert.revokedAt = null
    cert.valid = false
    expect((await cardRoute.GET(cardRequest('?certificateId=cert-1'))).status).toBe(404)
    // Restoring validity reopens the owner's own card.
    cert.valid = true
    expect((await cardRoute.GET(cardRequest('?certificateId=cert-1'))).status).toBe(200)
  })

  test("another agent's certificate is 404", async () => {
    currentUser = { id: 'u-2', email: 'other@example.test', role: 'STUDENT' }
    const res = await cardRoute.GET(cardRequest('?certificateId=cert-1'))
    expect(res.status).toBe(404)
  })

  test('admin and supervisor are refused like the portal', async () => {
    currentUser = { id: 'a-1', email: 'admin@example.test', role: 'ADMIN' }
    expect((await cardRoute.GET(cardRequest('?certificateId=cert-1'))).status).toBe(403)
    currentUser = { id: 's-1', email: 'sup@example.test', role: 'SUPERVISOR' }
    expect((await cardRoute.GET(cardRequest('?certificateId=cert-1'))).status).toBe(403)
  })

  test('signed-out is 401, missing id / no card / no application are 404', async () => {
    currentUser = null
    expect((await cardRoute.GET(cardRequest('?certificateId=cert-1'))).status).toBe(401)
    currentUser = { id: 'u-1', email: 'consultant@example.test', role: 'STUDENT' }
    expect((await cardRoute.GET(cardRequest(''))).status).toBe(404)
    expect((await cardRoute.GET(cardRequest('?certificateId=cert-2'))).status).toBe(404)
    expect((await cardRoute.GET(cardRequest('?certificateId=nope'))).status).toBe(404)
    currentUser = { id: 'u-3', email: 'nobody@example.test', role: 'STUDENT' }
    expect((await cardRoute.GET(cardRequest('?certificateId=cert-1'))).status).toBe(404)
  })
})

describe('portal card name and revocation state (live QA 2026-12-08)', () => {
  const contract = { accreditationType: 'CONSULTANT', orgName: 'مؤسسة اختبار', repName: 'مستشار اختبار' }

  test('card name follows edited certificate holderName, else category rule', () => {
    expect(lib.portalCardHolderName(contract, [
      { type: 'ACCREDITATION', holderName: 'مستشار اختبار المعدل' },
    ])).toBe('مستشار اختبار المعدل')
    expect(lib.portalCardHolderName(contract, [])).toBe('مستشار اختبار')
    expect(lib.portalCardHolderName(contract, [
      { type: 'PROGRAM_COMPLETION', holderName: 'اسم آخر' },
    ])).toBe('مستشار اختبار')
  })

  test('card name prefers a valid certificate over a newer revoked one', () => {
    expect(lib.portalCardHolderName(contract, [
      { type: 'ACCREDITATION', holderName: 'اسم ملغي أحدث', valid: false, revokedAt: '2026-12-08' },
      { type: 'ACCREDITATION', holderName: 'اسم سارٍ أقدم', valid: true, revokedAt: null },
    ])).toBe('اسم سارٍ أقدم')
    expect(lib.portalCardHolderName(contract, [
      { type: 'ACCREDITATION', holderName: 'اسم ملغي وحيد', valid: false, revokedAt: '2026-12-08' },
    ])).toBe('اسم ملغي وحيد')
  })

  test('the revocation predicate is true only for revoked issued accreditations', () => {
    expect(lib.portalAccreditationRevoked([
      { type: 'ACCREDITATION', valid: false, revokedAt: '2026-12-08' },
    ])).toBe(true)
    expect(lib.portalAccreditationRevoked([
      { type: 'ACCREDITATION', valid: true, revokedAt: null },
    ])).toBe(false)
    expect(lib.portalAccreditationRevoked([
      { type: 'ACCREDITATION', valid: false, revokedAt: '2026-12-08' },
      { type: 'ACCREDITATION', valid: true, revokedAt: null },
    ])).toBe(false)
    expect(lib.portalAccreditationRevoked([])).toBe(false)
    expect(lib.portalCertificateRevoked({ valid: false })).toBe(true)
    expect(lib.portalCertificateRevoked({ valid: true, revokedAt: '2026-12-08' })).toBe(true)
    expect(lib.portalCertificateRevoked({ valid: true, revokedAt: null })).toBe(false)
  })

  test('an approved request without an issued accreditation is not shown as active', () => {
    const valid = { type: 'ACCREDITATION', valid: true }
    const revoked = { type: 'ACCREDITATION', valid: false }
    expect(lib.portalAccreditationStatus([])).toBe('PENDING_ISSUE')
    expect(lib.portalAccreditationStatus([{ type: 'PROGRAM_COMPLETION', valid: true }])).toBe('PENDING_ISSUE')
    expect(lib.portalAccreditationStatus([revoked])).toBe('REVOKED')
    expect(lib.portalAccreditationStatus([revoked, valid])).toBe('ACTIVE')
  })

  test('portal component renders revoked state, no print for revoked cert', async () => {
    const { readFileSync } = await import('node:fs')
    const tab = readFileSync('src/components/aact/AgentPortalTab.tsx', 'utf8')
    expect(tab).toContain('portalCardHolderName(contract, certificates)')
    expect(tab).toContain('اعتماد ملغي')
    expect(tab).toContain('طلب مقبول، بانتظار إصدار الشهادة')
    expect(tab).toContain('شهادة ملغاة')
    expect(tab).toContain('portalCertificateRevoked(c) ?')
  })
})
