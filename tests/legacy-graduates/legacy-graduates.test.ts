/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'

process.env.NEXT_PUBLIC_APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://aactacademy.test'

type AnyRecord = Record<string, any>

const users = new Map<string, AnyRecord>()
const programs = new Map<string, AnyRecord>()
const enrollments = new Map<string, AnyRecord>()
const certificates = new Map<string, AnyRecord>()
const zipImports = new Map<string, AnyRecord>()
const audits: AnyRecord[] = []
const storedFiles = new Map<string, { buffer: Buffer; mimeType: string }>()
let userSeq = 0
let enrollmentSeq = 0
let certificateSeq = 0
let zipImportSeq = 0
let serialSeq = 0
let storageSeq = 0
let currentAdmin: AnyRecord | null = { id: 'admin-1', name: 'Admin', role: 'ADMIN' }
let currentUser: AnyRecord | null = { id: 'admin-1', name: 'Admin', role: 'ADMIN', email: 'admin@example.com' }
let emailStatus: 'SENT' | 'SKIPPED' | 'FAILED' = 'SENT'
let legacyWelcomeCalls = 0

function clone<T extends AnyRecord>(item: T | null | undefined): T | null {
  return item ? ({ ...item } as T) : null
}

function enrollmentKey(userId: string, programId: string) {
  return `${userId}:${programId}`
}

function includesInsensitive(value: unknown, search: string) {
  return String(value || '').toLowerCase().includes(search.toLowerCase())
}

function certificateMatches(cert: AnyRecord, where: AnyRecord = {}): boolean {
  if (where.OR) return where.OR.some((clause: AnyRecord) => certificateMatches(cert, clause))
  if (where.id && cert.id !== where.id) return false
  if (where.serial && cert.serial !== where.serial) return false
  if (where.qrToken && cert.qrToken !== where.qrToken) return false
  if (where.legacySerial && typeof where.legacySerial === 'string' && cert.legacySerial !== where.legacySerial) return false
  if (where.legacySerial?.in && !where.legacySerial.in.includes(cert.legacySerial)) return false
  if (where.enrollmentId && cert.enrollmentId !== where.enrollmentId) return false
  if (where.type && cert.type !== where.type) return false
  if (typeof where.legacy === 'boolean' && cert.legacy !== where.legacy) return false
  if (where.userId && typeof where.userId === 'string' && cert.userId !== where.userId) return false
  if (where.userId?.in && !where.userId.in.includes(cert.userId)) return false
  for (const field of ['holderName', 'program', 'grade', 'country', 'serial', 'legacySerial']) {
    if (where[field]?.contains && !includesInsensitive(cert[field], where[field].contains)) return false
  }
  return true
}

const db: any = {
  $queryRaw: async () => [{ value: BigInt(++serialSeq) }],
  $transaction: async (work: (tx: any) => Promise<any>) => work(db),
  program: {
    findUnique: async ({ where }: { where: AnyRecord }) => clone(programs.get(where.id)),
    findMany: async () => [...programs.values()].map((program) => clone(program)),
  },
  user: {
    findUnique: async ({ where }: { where: AnyRecord }) => {
      if (where.id) return clone(users.get(where.id))
      return clone([...users.values()].find((user) => user.email === where.email))
    },
    findMany: async ({ where }: { where: AnyRecord }) => [...users.values()].filter((user) => {
      const search = where?.OR?.[0]?.email?.contains || where?.OR?.[1]?.name?.contains || where?.OR?.[2]?.phone?.contains || ''
      return !search || includesInsensitive(user.email, search) || includesInsensitive(user.name, search) || includesInsensitive(user.phone, search)
    }).map((user) => ({ id: user.id })),
    create: async ({ data }: { data: AnyRecord }) => {
      const user = { id: `user-${++userSeq}`, status: 'ACTIVE', ...data }
      users.set(user.id, user)
      return clone(user)
    },
    update: async ({ where, data }: { where: AnyRecord; data: AnyRecord }) => {
      const user = users.get(where.id)
      if (!user) throw new Error('USER_NOT_FOUND')
      Object.assign(user, data)
      return clone(user)
    },
  },
  enrollment: {
    upsert: async ({ where, create, update }: { where: AnyRecord; create: AnyRecord; update: AnyRecord }) => {
      const key = enrollmentKey(where.userId_programId.userId, where.userId_programId.programId)
      const existing = enrollments.get(key)
      if (existing) {
        Object.assign(existing, update)
        return clone(existing)
      }
      const enrollment = { id: `enrollment-${++enrollmentSeq}`, ...create }
      enrollments.set(key, enrollment)
      return clone(enrollment)
    },
    update: async ({ where, data }: { where: AnyRecord; data: AnyRecord }) => {
      const entry = [...enrollments.values()].find((item) => item.id === where.id)
      if (!entry) throw new Error('ENROLLMENT_NOT_FOUND')
      Object.assign(entry, data)
      return clone(entry)
    },
    findUnique: async ({ where }: { where: AnyRecord }) => {
      if (where.id) return clone([...enrollments.values()].find((item) => item.id === where.id))
      if (where.userId_programId) return clone(enrollments.get(enrollmentKey(where.userId_programId.userId, where.userId_programId.programId)))
      return null
    },
    findFirst: async ({ where }: { where: AnyRecord }) => clone([...enrollments.values()].find((item) => item.certificateNo === where.certificateNo && (!where.userId || item.userId === where.userId))),
  },
  certificate: {
    findFirst: async ({ where }: { where: AnyRecord }) => clone([...certificates.values()].find((cert) => certificateMatches(cert, where))),
    findUnique: async ({ where }: { where: AnyRecord }) => {
      if (where.id) return clone(certificates.get(where.id))
      if (where.legacySerial) return clone([...certificates.values()].find((cert) => cert.legacySerial === where.legacySerial))
      return null
    },
    findMany: async ({ where }: { where: AnyRecord }) => [...certificates.values()].filter((cert) => certificateMatches(cert, where)).map((cert) => clone(cert)),
    count: async ({ where }: { where: AnyRecord }) => [...certificates.values()].filter((cert) => certificateMatches(cert, where)).length,
    create: async ({ data }: { data: AnyRecord }) => {
      const cert = { id: `cert-${++certificateSeq}`, valid: true, issuedAt: new Date(), ...data }
      certificates.set(cert.id, cert)
      return clone(cert)
    },
    update: async ({ where, data }: { where: AnyRecord; data: AnyRecord }) => {
      const cert = certificates.get(where.id)
      if (!cert) throw new Error('CERT_NOT_FOUND')
      Object.assign(cert, data)
      return clone(cert)
    },
  },
  legacyCertificateZipImport: {
    create: async ({ data }: { data: AnyRecord }) => {
      const row = { id: `zip-import-${++zipImportSeq}`, totalFiles: null, successful: null, notFound: null, rejected: null, failed: null, results: null, createdAt: new Date(), updatedAt: new Date(), ...data }
      zipImports.set(row.id, row)
      return clone(row)
    },
    findUnique: async ({ where }: { where: AnyRecord }) => {
      const row = zipImports.get(where.id)
      return row ? clone(row) : null
    },
    findMany: async ({ take }: { take?: number } = {}) => [...zipImports.values()].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt)).slice(0, take ?? 20).map((row) => clone(row)),
    update: async ({ where, data }: { where: AnyRecord; data: AnyRecord }) => {
      const row = zipImports.get(where.id)
      if (!row) throw new Error('ZIP_IMPORT_NOT_FOUND')
      Object.assign(row, data, { updatedAt: new Date() })
      return clone(row)
    },
    delete: async ({ where }: { where: AnyRecord }) => {
      const row = zipImports.get(where.id)
      if (!row) throw new Error('ZIP_IMPORT_NOT_FOUND')
      zipImports.delete(where.id)
      return clone(row)
    },
  },
  admissionApplication: { findMany: async () => [], findUnique: async () => null },
  payment: { findMany: async () => [] },
  thesisSubmission: { findFirst: async () => null, findMany: async () => [] },
  examAttempt: { findMany: async () => [] },
  programExamAttempt: { findMany: async () => [] },
  assignmentSubmission: { findMany: async () => [] },
  agentApplication: { findUnique: async () => null },
  auditLog: {
    create: async ({ data }: { data: AnyRecord }) => { const audit = { id: `audit-${audits.length + 1}`, ...data }; audits.push(audit); return audit },
    findFirst: async ({ where }: { where: AnyRecord }) => clone(audits.find((audit) => (!where.action || audit.action === where.action || where.action?.in?.includes(audit.action)) && (!where.entity || audit.entity === where.entity) && (!where.entityId || audit.entityId === where.entityId))),
  },
}

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({
  requireAdmin: async () => {
    if (!currentAdmin) throw new Error('UNAUTHORIZED')
    return currentAdmin
  },
  getCurrentUser: async () => currentUser,
}))
mock.module('@/lib/mailer', () => ({
  emailPasswordResetDetailed: async () => emailStatus,
  emailLegacyGraduateWelcome: async () => { legacyWelcomeCalls += 1; return emailStatus },
}))
mock.module('@/lib/notify', () => ({
  notify: async () => null,
  audit: async () => null,
}))
mock.module('@/lib/storage', () => ({
  storeFileBuffer: async (input: { buffer: Buffer; fileName: string; mimeType?: string | null; namespace: string }) => {
    const key = `${input.namespace}/file-${++storageSeq}-${input.fileName}`
    storedFiles.set(key, { buffer: input.buffer, mimeType: input.mimeType || 'application/octet-stream' })
    return { provider: 'local', key, url: `/uploads/${key}`, size: input.buffer.byteLength, mimeType: input.mimeType || 'application/octet-stream' }
  },
  readStoredFile: async (input: { key?: string | null; mimeType?: string | null }) => {
    const stored = input.key ? storedFiles.get(input.key) : null
    return stored ? { buffer: stored.buffer, mimeType: stored.mimeType || input.mimeType || 'application/octet-stream' } : null
  },
  deleteStoredFile: async (key: string) => storedFiles.delete(String(key)),
}))
mock.module('@/lib/rate-limit', () => ({
  enforceDatabaseApiRateLimit: async () => null,
  enforceApiRateLimit: () => null,
}))
mock.module('@/lib/pdf/official', () => ({
  pdfDate: (value: Date | string | null | undefined) => value ? new Date(value).toISOString().slice(0, 10) : '—',
  pdfSafeText: (value: unknown, fallback = '—') => String(value ?? '').trim() || fallback,
  renderOfficialPdf: async () => new Uint8Array(Buffer.from('%PDF-generated-template')),
  pdfResponse: (pdf: Uint8Array, filename: string) => {
    const body = pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${filename}"` } })
  },
}))

const { createLegacyGraduate } = await import('../../src/lib/legacy-graduates')
const { parseLegacyGraduateWorkbook, validateLegacyGraduateImportRows } = await import('../../src/lib/legacy-graduates-import')
const { normalizeStampLayout, renderCertificateStampTextOverlayPng, sniffLegacyCertificateMime } = await import('../../src/lib/legacy-certificate-files')
const adminLegacyRoute = await import('../../src/app/api/admin/legacy-graduates/route')
const importRoute = await import('../../src/app/api/admin/legacy-graduates/import/route')
const uploadRoute = await import('../../src/app/api/admin/legacy-graduates/[certificateId]/upload/route')
const importFilesRoute = await import('../../src/app/api/admin/legacy-graduates/import-files/route')
const importFilesPresignRoute = await import('../../src/app/api/admin/legacy-graduates/import-files/presign/route')
const importFilesSessionsRoute = await import('../../src/app/api/admin/legacy-graduates/import-files/sessions/route')
const originalRoute = await import('../../src/app/api/admin/legacy-graduates/[certificateId]/original/route')
const resendRoute = await import('../../src/app/api/admin/legacy-graduates/[certificateId]/resend-invite/route')
const verifyRoute = await import('../../src/app/api/certificates/verify/route')
const pdfRoute = await import('../../src/app/api/pdf/certificates/[id]/route')

function resetState() {
  users.clear(); programs.clear(); enrollments.clear(); certificates.clear(); zipImports.clear(); audits.splice(0); storedFiles.clear()
  userSeq = 0; enrollmentSeq = 0; certificateSeq = 0; zipImportSeq = 0; serialSeq = 0; storageSeq = 0
  currentAdmin = { id: 'admin-1', name: 'Admin', role: 'ADMIN' }
  currentUser = { id: 'admin-1', name: 'Admin', role: 'ADMIN', email: 'admin@example.com' }
  delete db.certificateTemplate
  emailStatus = 'SENT'
  legacyWelcomeCalls = 0
  programs.set('program-1', { id: 'program-1', slug: 'leadership', titleAr: 'دبلوم القيادة', titleEn: 'Leadership Diploma', active: false })
}

function jsonReq(body: AnyRecord = {}, url = 'https://aactacademy.test/api/admin/legacy-graduates') {
  return { json: async () => body, formData: async () => new FormData(), nextUrl: new URL(url) } as any
}

function formReq(form: FormData, url: string) {
  return { formData: async () => form, json: async () => ({}), nextUrl: new URL(url) } as any
}

async function responseJson(res: Response) {
  return await res.json() as AnyRecord
}

async function minimalPdf() {
  const { PDFDocument } = await import('pdf-lib')
  const pdf = await PDFDocument.create()
  pdf.addPage([240, 160])
  return Buffer.from(await pdf.save())
}

function makeStoredZipEntries(files: Array<{ fileName: string; data: Buffer }>) {
  let offset = 0
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  for (const file of files) {
    const name = Buffer.from(file.fileName)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(file.data.length, 18)
    local.writeUInt32LE(file.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    const localRecord = Buffer.concat([local, name, file.data])
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(file.data.length, 20)
    central.writeUInt32LE(file.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt32LE(offset, 42)
    const centralRecord = Buffer.concat([central, name])
    locals.push(localRecord)
    centrals.push(centralRecord)
    offset += localRecord.length
  }
  const localBytes = Buffer.concat(locals)
  const centralBytes = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralBytes.length, 12)
  eocd.writeUInt32LE(localBytes.length, 16)
  return Buffer.concat([localBytes, centralBytes, eocd])
}

function makeStoredZip(fileName: string, data: Buffer) {
  return makeStoredZipEntries([{ fileName, data }])
}

beforeEach(resetState)

describe('legacy graduates admin authorization', () => {
  test('non-admin receives 403 on legacy graduate admin routes', async () => {
    currentAdmin = null
    expect((await adminLegacyRoute.GET(jsonReq())).status).toBe(403)
    expect((await adminLegacyRoute.POST(jsonReq({}))).status).toBe(403)
    expect((await adminLegacyRoute.PATCH(jsonReq({ id: 'cert-1' }))).status).toBe(403)
    expect((await importRoute.POST(jsonReq())).status).toBe(403)
    expect((await uploadRoute.POST(jsonReq(), { params: { certificateId: 'cert-1' } } as any)).status).toBe(403)
    expect((await importFilesRoute.POST(jsonReq())).status).toBe(403)
    expect((await resendRoute.POST(jsonReq(), { params: { certificateId: 'cert-1' } } as any)).status).toBe(403)
  })
})

describe('legacy graduate creation', () => {
  test('new graduate creates user enrollment and linked certificate', async () => {
    const issuanceYearBefore = new Date().getFullYear()
    const result = await createLegacyGraduate({ name: 'ليلى أحمد', email: ' LEILA@EXAMPLE.COM ', programId: 'program-1', grade: 'امتياز', finalScore: 96, issuedAt: new Date('2024-06-30T00:00:00Z'), legacySerial: 'OLD-1' }, currentAdmin as any)
    expect(result.user.email).toBe('leila@example.com')
    expect(result.enrollment.status).toBe('COMPLETED')
    expect(result.enrollment.finalScore).toBe(96)
    expect(result.certificate.userId).toBe(result.user.id)
    expect(result.certificate.enrollmentId).toBe(result.enrollment.id)
    expect(result.certificate.legacy).toBe(true)
    expect([issuanceYearBefore, new Date().getFullYear()].map(year => `AACT-C-${year}-00001`)).toContain(result.certificate.serial)
    expect(enrollments.get(enrollmentKey(result.user.id, 'program-1'))?.certificateNo).toBe(result.certificate.serial)
  })

  test('existing email reuses the same user and does not create a duplicate account', async () => {
    users.set('user-existing', { id: 'user-existing', email: 'student@example.com', name: 'Student', role: 'STUDENT', status: 'ACTIVE' })
    const result = await createLegacyGraduate({ name: 'Student', email: 'student@example.com', programId: 'program-1', issuedAt: new Date('2024-01-01T00:00:00Z') }, currentAdmin as any)
    expect(result.user.id).toBe('user-existing')
    expect(result.userCreated).toBe(false)
    expect(users.size).toBe(1)
  })

  test('import fills missing existing phone but never overwrites verified contact details', async () => {
    users.set('user-existing', {
      id: 'user-existing', email: 'student@example.com', name: 'Student',
      phone: null, country: null, role: 'STUDENT', status: 'ACTIVE',
    })
    await createLegacyGraduate({
      email: 'student@example.com', name: 'Student',
      phone: '+970599000111', country: 'فلسطين',
      programId: 'program-1', issuedAt: new Date('2024-06-30T00:00:00Z'),
    }, currentAdmin as any, { source: 'IMPORT' })
    expect(users.get('user-existing')?.phone).toBe('+970599000111')
    expect(users.get('user-existing')?.country).toBe('فلسطين')
    // Later imports must not replace already saved personal contact details.
    await createLegacyGraduate({
      email: 'student@example.com', name: 'Student',
      phone: '+999000000', country: 'دولة أخرى',
      programId: 'program-1', issuedAt: new Date('2024-06-30T00:00:00Z'),
    }, currentAdmin as any, { source: 'IMPORT' })
    expect(users.get('user-existing')?.phone).toBe('+970599000111')
    expect(users.get('user-existing')?.country).toBe('فلسطين')
  })

  test('manual legacy graduate with unused password setup can resend invite', async () => {
    const created = await adminLegacyRoute.POST(jsonReq({ name: 'Manual Graduate', email: 'manual@example.com', programId: 'program-1', issuedAt: '2024-06-30' }))
    const createdData = await responseJson(created)
    expect(created.status).toBe(201)
    expect(legacyWelcomeCalls).toBe(1)

    const resent = await resendRoute.POST(jsonReq({}, `https://aactacademy.test/api/admin/legacy-graduates/${createdData.certificate.id}/resend-invite`), { params: { certificateId: createdData.certificate.id } } as any)
    const resentData = await responseJson(resent)
    expect(resent.status).toBe(200)
    expect(resentData.emailStatus).toBe('SENT')
    expect(legacyWelcomeCalls).toBe(2)
  })

  test('admin email is rejected without enrollment or certificate', async () => {
    users.set('admin-existing', { id: 'admin-existing', email: 'admin-user@example.com', name: 'Admin User', role: 'ADMIN', status: 'ACTIVE' })
    const res = await adminLegacyRoute.POST(jsonReq({ name: 'Admin User', email: 'admin-user@example.com', programId: 'program-1', issuedAt: '2024-06-30' }))
    const data = await responseJson(res)
    expect(res.status).toBe(409)
    expect(data.error).toBe('هذا البريد مرتبط بحساب إداري ولا يمكن تسجيله كخريج')
    expect(enrollments.size).toBe(0)
    expect(certificates.size).toBe(0)
  })

  test('existing student links certificate and skips password setup email', async () => {
    users.set('user-existing', { id: 'user-existing', email: 'student@example.com', name: 'Student', role: 'STUDENT', status: 'ACTIVE' })
    const res = await adminLegacyRoute.POST(jsonReq({ name: 'Student', email: 'student@example.com', programId: 'program-1', issuedAt: '2024-06-30' }))
    const data = await responseJson(res)
    expect(res.status).toBe(200)
    expect(data.emailStatus).toBe('SKIPPED_EXISTING_USER')
    expect(legacyWelcomeCalls).toBe(0)
    expect(certificates.size).toBe(1)
    expect([...certificates.values()][0].userId).toBe('user-existing')
  })

  test('email failure does not roll back the created graduate operation', async () => {
    emailStatus = 'FAILED'
    const res = await adminLegacyRoute.POST(jsonReq({ name: 'مها', email: 'maha@example.com', programId: 'program-1', issuedAt: '2024-06-30' }))
    const data = await responseJson(res)
    expect(res.status).toBe(201)
    expect(data.emailStatus).toBe('FAILED')
    expect(users.size).toBe(1)
    expect(certificates.size).toBe(1)
  })

  test('duplicate legacySerial is rejected', async () => {
    certificates.set('cert-existing', { id: 'cert-existing', legacy: true, legacySerial: 'DUP-1', serial: 'AACT-C-2026-99999', qrToken: 'token-old', type: 'PROGRAM_COMPLETION', holderName: 'Old', program: 'دبلوم القيادة', valid: true })
    await expect(createLegacyGraduate({ name: 'سامر', email: 'samer@example.com', programId: 'program-1', issuedAt: new Date(), legacySerial: 'DUP-1' }, currentAdmin as any)).rejects.toThrow('رقم الشهادة القديم مستخدم مسبقاً')
  })
})

describe('legacy graduate spreadsheet import helpers', () => {
  test('visually equivalent Arabic program titles and phone number headers are imported correctly', async () => {
    const XLSX = await import('xlsx')
    const sheet = XLSX.utils.aoa_to_sheet([
      ['اسم الطالب', 'الإيميل', 'رقم الهاتف', 'الدولة', 'اسم البرنامج', 'تاريخ التخرج', 'المعدل'],
      ['ليلى أحمد', 'leila@example.com', 599000000, 'فلسطين', 'دبلوم القِيادَة', '2024-06-30', 91],
    ])
    sheet['C2'].z = '0000000000'
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, sheet, 'Sheet1')
    const buffer = Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer)
    const parsed = parseLegacyGraduateWorkbook(buffer, 'graduates.xlsx')
    const rows = await validateLegacyGraduateImportRows(parsed)
    expect(rows[0].name).toBe('ليلى أحمد')
    expect(rows[0].phone).toBe('0599000000')
    expect(rows[0].programId).toBe('program-1')
    expect(rows[0].errors).toEqual([])

    const file = new File([buffer], 'graduates.xlsx')
    const fd = new FormData()
    fd.append('file', file)
    const importResult = await importRoute.POST(formReq(fd, 'https://aactacademy.test/api/admin/legacy-graduates/import'))
    expect(importResult.status).toBe(200)
    expect((await responseJson(importResult)).successful).toBe(1)
    expect([...users.values()][0].phone).toBe('0599000000')
    expect([...users.values()][0].country).toBe('فلسطين')
  })

  test('ambiguous or differently named programs need explicit verified selection instead of a dead-end suggestion', async () => {
    const XLSX = await import('xlsx')
    const sheet = XLSX.utils.aoa_to_sheet([
      ['الاسم', 'الإيميل', 'رقم الهاتف', 'البرنامج', 'تاريخ التخرج'],
      ['أحمد', 'ahmad@example.com', '+970599123456', 'دبلوم القياده المتقدم', '2024-06-30'],
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, sheet, 'Sheet1')
    const file = new File([Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer)], 'graduates.xlsx')
    const preview = new FormData()
    preview.append('file', file)
    preview.append('dryRun', 'true')
    const first = await responseJson(await importRoute.POST(formReq(preview, 'https://aactacademy.test/api/admin/legacy-graduates/import?dryRun=true')))
    expect(first.invalidRows).toBe(1)
    expect(first.rows[0].programSuggestion).toContain('دبلوم القيادة')
    expect(first.rows[0].errors).toContain('برنامج مش موجود')

    const chosen = new FormData()
    chosen.append('file', file)
    chosen.append('dryRun', 'true')
    chosen.append('programOverrides', JSON.stringify({ '2': 'program-1' }))
    const resolved = await responseJson(await importRoute.POST(formReq(chosen, 'https://aactacademy.test/api/admin/legacy-graduates/import?dryRun=true')))
    expect(resolved.invalidRows).toBe(0)
    expect(resolved.rows[0].programId).toBe('program-1')

    const submitted = new FormData()
    submitted.append('file', file)
    submitted.append('programOverrides', JSON.stringify({ '2': 'program-1' }))
    const saved = await responseJson(await importRoute.POST(formReq(submitted, 'https://aactacademy.test/api/admin/legacy-graduates/import')))
    expect(saved.successful).toBe(1)
    expect([...users.values()][0].phone).toBe('+970599123456')
    expect([...enrollments.values()][0].programId).toBe('program-1')
  })

  test('unrecognized program ID is rejected by the server rather than linked', async () => {
    const XLSX = await import('xlsx')
    const sheet = XLSX.utils.aoa_to_sheet([
      ['name', 'email', 'program', 'issuedAt'],
      ['Test', 'test@example.com', 'unknown', '2024-06-30'],
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, sheet, 'Sheet1')
    const fd = new FormData()
    fd.append('file', new File([Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer)], 'test.xlsx'))
    fd.append('programOverrides', JSON.stringify({ '2': 'not-real-program' }))
    const res = await importRoute.POST(formReq(fd, 'https://aactacademy.test/api/admin/legacy-graduates/import'))
    expect((await responseJson(res)).failed).toBe(1)
    expect(users.size).toBe(0)
  })

  test('all imported fields including phone and program selection are visible in admin preview and sent to server', () => {
    const source = readFileSync('src/components/aact/AdminLegacyGraduatesTab.tsx', 'utf8')
    for (const field of ['row.phone', 'row.country', 'row.finalScore', 'row.issuedAt', 'row.gradeEn', 'row.nameEn', 'row.programEn']) {
      expect(source).toContain(field)
    }
    expect(source).toContain("fd.append('programOverrides', JSON.stringify(overrides))")
    expect(source).toContain('onChange={(event) => {')
  })

  test('import preview list flows at full height on small screens instead of a fixed-height box', () => {
    const source = readFileSync('src/components/aact/AdminLegacyGraduatesTab.tsx', 'utf8')
    // The whole parsed file must stay reachable: every preview row renders,
    // and the wrapper must not cap the height on small screens (the desktop
    // boxed scroll above md is intentional and stays).
    expect(source).toContain('importRows.map((row)')
    expect(source).not.toContain('importRows.slice')
    expect(source).toContain('max-h-none overflow-x-auto')
    expect(source).toContain('md:max-h-96 md:overflow-auto')
    expect(source).not.toContain('className="max-h-96 overflow-auto')
  })

  test('graduates list loads every page instead of only the first 25 rows', () => {
    const source = readFileSync('src/components/aact/AdminLegacyGraduatesTab.tsx', 'utf8')
    // The API paginates at 25 by default; the tab must request pages of 100
    // and keep going until the reported total is collected, for both the
    // plain list and search results (same load path).
    expect(source).toContain("params.set('page', String(page))")
    expect(source).toContain("params.set('pageSize', String(pageSize))")
    expect(source).toContain('while (collected.length < total')
    expect(source).toContain('total = Number(data.total ?? collected.length)')
    expect(source).toContain('setItems(collected)')
    expect(source).not.toContain('setItems(data.certificates || [])')
  })

  test('ZIP certificate import route keeps the raised 800s execution window', () => {
    const source = readFileSync('src/app/api/admin/legacy-graduates/import-files/route.ts', 'utf8')
    // One request stamps and stores every file in the ZIP; the old 60s cap
    // killed large imports mid-way. The paid Vercel plan ceiling is 800s.
    expect(source).toContain('export const maxDuration = 800')
    expect(source).not.toContain('export const maxDuration = 60')
  })

  test('Arabic xlsx headers parse correctly and Excel numeric dates convert correctly without saving', async () => {
    const XLSX = await import('xlsx')
    const excelSerial = Math.floor(Date.UTC(2024, 5, 30) / 86400000) + 25569
    const sheet = XLSX.utils.aoa_to_sheet([
      ['الاسم', 'الإيميل', 'الجوال', 'الدولة', 'البرنامج', 'التقدير', 'المعدل', 'تاريخ التخرج', 'رقم الشهادة القديم'],
      ['أحمد', 'ahmad@example.com', '0599000000', 'فلسطين', 'leadership', 'امتياز', 95, excelSerial, 'OLD-XLSX-1'],
      ['خطأ', 'bad-email', '', '', 'leadership typo', '', '', '31/13/2024', 'OLD-XLSX-2'],
    ])
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1')
    const beforeUsers = users.size
    const parsed = parseLegacyGraduateWorkbook(Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer), 'legacy.xlsx')
    const rows = await validateLegacyGraduateImportRows(parsed)
    expect(rows[0].email).toBe('ahmad@example.com')
    expect(rows[0].issuedAt?.toISOString().slice(0, 10)).toBe('2024-06-30')
    expect(rows[0].errors).toHaveLength(0)
    expect(rows[1].errors).toContain('إيميل غلط')
    expect(rows[1].errors).toContain('برنامج مش موجود')
    expect(rows[1].programSuggestion).toContain('leadership')
    expect(users.size).toBe(beforeUsers)
  })

  test('dry run rejects duplicate old certificate number clearly', async () => {
    certificates.set('cert-existing', { id: 'cert-existing', legacy: true, legacySerial: 'OLD-DUP-1', serial: 'AACT-C-2026-99999', qrToken: 'token-old', type: 'PROGRAM_COMPLETION', holderName: 'Old', program: 'دبلوم القيادة', valid: true })
    const XLSX = await import('xlsx')
    const sheet = XLSX.utils.aoa_to_sheet([
      ['الاسم', 'الإيميل', 'البرنامج', 'تاريخ التخرج', 'رقم الشهادة القديم'],
      ['أحمد', 'ahmad@example.com', 'leadership', '2024-06-30', 'OLD-DUP-1'],
    ])
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1')
    const parsed = parseLegacyGraduateWorkbook(Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer), 'legacy.xlsx')
    const rows = await validateLegacyGraduateImportRows(parsed)
    expect(rows[0].legacySerial).toBe('OLD-DUP-1')
    expect(rows[0].errors).toContain('رقم الشهادة القديم مستخدم مسبقاً')
  })

  test('import offset and limit process only the requested slice and return nextOffset', async () => {
    const XLSX = await import('xlsx')
    const sheet = XLSX.utils.aoa_to_sheet([
      ['name', 'email', 'program', 'issuedAt'],
      ['One', 'one@example.com', 'leadership', '2024-06-01'],
      ['Two', 'two@example.com', 'leadership', '2024-06-02'],
      ['Three', 'three@example.com', 'leadership', '2024-06-03'],
    ])
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1')
    const fd = new FormData()
    fd.append('file', new File([Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer)], 'legacy.xlsx'))
    const res = await importRoute.POST(formReq(fd, 'https://aactacademy.test/api/admin/legacy-graduates/import?offset=1&limit=1'))
    const data = await responseJson(res)
    expect(res.status).toBe(200)
    expect(data.totalRows).toBe(3)
    expect(data.processed).toBe(1)
    expect(data.nextOffset).toBe(2)
    expect(data.results[0].rowNumber).toBe(3)
    expect(users.size).toBe(1)
    expect([...users.values()][0].email).toBe('two@example.com')
  })
})

describe('legacy certificate file upload stamping and download', () => {
  test('PDF upload stores original and stamped files and certificate download returns stamped PDF', async () => {
    const user = { id: 'user-1', email: 'grad@example.com', name: 'Grad', role: 'STUDENT', status: 'ACTIVE' }
    users.set(user.id, user)
    certificates.set('cert-1', { id: 'cert-1', legacy: true, serial: 'AACT-C-2026-00001', qrToken: 'qr-1', type: 'PROGRAM_COMPLETION', holderName: 'Grad', program: 'دبلوم القيادة', valid: true, userId: user.id, issuedAt: new Date('2024-06-30T00:00:00Z') })
    const fd = new FormData()
    fd.append('file', new File([await minimalPdf()], 'grad.pdf', { type: 'application/pdf' }))
    fd.append('qrPosition', 'BOTTOM_LEFT')
    fd.append('qrSize', 'M')
    const uploadRes = await uploadRoute.POST(formReq(fd, 'https://aactacademy.test/api/admin/legacy-graduates/cert-1/upload'), { params: { certificateId: 'cert-1' } } as any)
    expect(uploadRes.status).toBe(200)
    const cert = certificates.get('cert-1')!
    expect(cert.uploadedFileKey).toBeTruthy()
    expect(cert.stampedFileKey).toBeTruthy()
    const downloadRes = await pdfRoute.GET(jsonReq({}, 'https://aactacademy.test/api/pdf/certificates/AACT-C-2026-00001'), { params: { id: 'AACT-C-2026-00001' } } as any)
    expect(downloadRes.status).toBe(200)
    expect(downloadRes.headers.get('Content-Type')).toBe('application/pdf')
  })

  test('non-PDF and non-image uploads are rejected', async () => {
    certificates.set('cert-1', { id: 'cert-1', legacy: true, serial: 'AACT-C-2026-00001', qrToken: 'qr-1', type: 'PROGRAM_COMPLETION', holderName: 'Grad', program: 'دبلوم القيادة', valid: true, issuedAt: new Date() })
    const fd = new FormData()
    fd.append('file', new File([Buffer.from('not a certificate')], 'bad.txt', { type: 'text/plain' }))
    const res = await uploadRoute.POST(formReq(fd, 'https://aactacademy.test/api/admin/legacy-graduates/cert-1/upload'), { params: { certificateId: 'cert-1' } } as any)
    expect(res.status).toBe(400)
    expect(sniffLegacyCertificateMime(Buffer.from('not a certificate'))).toBeNull()
  })

  test('stamp preview GET stamps the stored original at a real URL and the layout changes the output', async () => {
    certificates.set('cert-prev', { id: 'cert-prev', legacy: true, serial: 'AACT-C-2026-00700', qrToken: 'qr-prev', type: 'PROGRAM_COMPLETION', holderName: 'Prev', program: 'دبلوم القيادة', grade: 'امتياز', valid: true, issuedAt: new Date(), uploadedFileKey: 'certificates/legacy-originals/prev.pdf', uploadedMime: 'application/pdf', qrPosition: 'BOTTOM_LEFT', qrSize: 'M' })
    storedFiles.set('certificates/legacy-originals/prev.pdf', { buffer: await minimalPdf(), mimeType: 'application/pdf' })
    const urlFor = (x: number) => `https://aactacademy.test/api/admin/legacy-graduates/cert-prev/upload?layout=${encodeURIComponent(JSON.stringify({ qr: { x, y: 90, size: 12, visible: true } }))}`
    const resA = await uploadRoute.GET(jsonReq({}, urlFor(10)), { params: { certificateId: 'cert-prev' } } as any)
    expect(resA.status).toBe(200)
    expect(resA.headers.get('Content-Type')).toBe('application/pdf')
    const bufA = Buffer.from(await resA.arrayBuffer())
    expect(bufA.subarray(0, 5).toString()).toBe('%PDF-')
    const resB = await uploadRoute.GET(jsonReq({}, urlFor(85)), { params: { certificateId: 'cert-prev' } } as any)
    expect(resB.status).toBe(200)
    const bufB = Buffer.from(await resB.arrayBuffer())
    expect(bufB.equals(bufA)).toBe(false)

    certificates.set('cert-nofile', { id: 'cert-nofile', legacy: true, serial: 'AACT-C-2026-00701', qrToken: 'qr-nf', type: 'PROGRAM_COMPLETION', holderName: 'NF', program: 'دبلوم القيادة', valid: true, issuedAt: new Date() })
    expect((await uploadRoute.GET(jsonReq({}, 'https://aactacademy.test/api/admin/legacy-graduates/cert-nofile/upload'), { params: { certificateId: 'cert-nofile' } } as any)).status).toBe(404)
    currentAdmin = null
    expect((await uploadRoute.GET(jsonReq({}, urlFor(10)), { params: { certificateId: 'cert-prev' } } as any)).status).toBe(403)
    currentAdmin = { id: 'admin-1', name: 'Admin', role: 'ADMIN' }
  })

  test('original file route serves the stored original to admins only', async () => {
    certificates.set('cert-orig', { id: 'cert-orig', legacy: true, serial: 'AACT-C-2026-00702', qrToken: 'qr-orig', type: 'PROGRAM_COMPLETION', holderName: 'Orig', program: 'دبلوم القيادة', valid: true, issuedAt: new Date(), uploadedFileKey: 'certificates/legacy-originals/orig.jpg', uploadedMime: 'image/jpeg' })
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
    storedFiles.set('certificates/legacy-originals/orig.jpg', { buffer: jpeg, mimeType: 'image/jpeg' })
    const res = await originalRoute.GET(jsonReq({}, 'https://aactacademy.test/api/admin/legacy-graduates/cert-orig/original'), { params: { certificateId: 'cert-orig' } } as any)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/jpeg')
    expect(Buffer.from(await res.arrayBuffer()).equals(jpeg)).toBe(true)
    currentAdmin = null
    expect((await originalRoute.GET(jsonReq({}, 'https://aactacademy.test/api/admin/legacy-graduates/cert-orig/original'), { params: { certificateId: 'cert-orig' } } as any)).status).toBe(403)
    currentAdmin = { id: 'admin-1', name: 'Admin', role: 'ADMIN' }
    expect((await originalRoute.GET(jsonReq({}, 'https://aactacademy.test/api/admin/legacy-graduates/cert-missing/original'), { params: { certificateId: 'cert-missing' } } as any)).status).toBe(404)
  })

  test('certificate without uploaded file downloads generated template PDF fallback', async () => {
    certificates.set('cert-1', { id: 'cert-1', legacy: true, serial: 'AACT-C-2026-00001', qrToken: 'qr-1', type: 'PROGRAM_COMPLETION', holderName: 'Grad', program: 'دبلوم القيادة', valid: true, issuedAt: new Date() })
    const res = await pdfRoute.GET(jsonReq({}, 'https://aactacademy.test/api/pdf/certificates/AACT-C-2026-00001'), { params: { id: 'AACT-C-2026-00001' } } as any)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
  })

  test('platform certificate PDF falls back to renderOfficialPdf when template stamping throws', async () => {
    certificates.set('cert-1', { id: 'cert-1', legacy: false, serial: 'AACT-C-2026-00001', qrToken: 'qr-1', type: 'PROGRAM_COMPLETION', holderName: 'Grad', program: 'دبلوم القيادة', valid: true, issuedAt: new Date() })
    storedFiles.set('templates/bad.pdf', { buffer: Buffer.from('%PDF-bad-template'), mimeType: 'application/pdf' })
    db.certificateTemplate = {
      findFirst: async () => ({ id: 'tpl-1', certificateType: 'PROGRAM_COMPLETION', active: true, storageProvider: 'local', storageKey: 'templates/bad.pdf', fileUrl: null, mimeType: 'application/pdf', layoutJson: {} }),
    }
    const res = await pdfRoute.GET(jsonReq({}, 'https://aactacademy.test/api/pdf/certificates/AACT-C-2026-00001'), { params: { id: 'AACT-C-2026-00001' } } as any)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(Buffer.from(await res.arrayBuffer()).toString()).toContain('%PDF-generated-template')
  })

  test('partial legacy stamp layout keeps default hidden text fields hidden', () => {
    const layout = normalizeStampLayout(JSON.stringify({
      qr: { x: 50, y: 80, size: 12 },
      serial: { x: 50, y: 92, width: 30, fontSize: 1.2 },
    }))
    expect(layout.holderName.visible).toBe(false)
    expect(layout.program.visible).toBe(false)
    expect(layout.grade.visible).toBe(false)
    expect(layout.issuedAt.visible).toBe(false)
    expect(layout.serial.visible).toBe(true)
    expect(layout.qr.visible).toBe(true)
  })

  test('text overlay rasterizes at 4x width for small certificate pages', async () => {
    const sharp = (await import('sharp')).default
    const layout = normalizeStampLayout(JSON.stringify({
      qr: { x: 10, y: 10, size: 5, visible: false },
      serial: { x: 50, y: 50, width: 40, fontSize: 2, visible: true },
    }))
    const overlay = await renderCertificateStampTextOverlayPng({ width: 842, height: 595, layout, values: { serial: 'AACT-C-2026-00001' } })
    const metadata = await sharp(overlay!).metadata()
    expect(metadata.width).toBe(3368)
  })

  test('ZIP import reports missing owner without stopping other files', async () => {
    const zip = makeStoredZip('missing@example.com.pdf', await minimalPdf())
    const fd = new FormData()
    fd.append('file', new File([zip], 'legacy.zip', { type: 'application/zip' }))
    const res = await importFilesRoute.POST(formReq(fd, 'https://aactacademy.test/api/admin/legacy-graduates/import-files'))
    const data = await responseJson(res)
    expect(res.status).toBe(200)
    expect(data.notFound).toBe(1)
    expect(data.results[0].status).toBe('NOT_FOUND')
  })

  test('ZIP import rejects files larger than 10MB after extraction without stopping the rest', async () => {
    const zip = makeStoredZipEntries([
      { fileName: 'huge@example.com.pdf', data: Buffer.alloc(10 * 1024 * 1024 + 1, 0x41) },
      { fileName: 'missing@example.com.pdf', data: await minimalPdf() },
    ])
    const fd = new FormData()
    fd.append('file', new File([zip], 'legacy.zip', { type: 'application/zip' }))
    const res = await importFilesRoute.POST(formReq(fd, 'https://aactacademy.test/api/admin/legacy-graduates/import-files'))
    const data = await responseJson(res)
    expect(res.status).toBe(200)
    expect(data.rejected).toBe(1)
    expect(data.notFound).toBe(1)
    expect(data.results[0].status).toBe('REJECTED_FORMAT')
    expect(data.results[0].error).toContain('10MB')
    expect(data.results[1].status).toBe('NOT_FOUND')
  })
})

describe('legacy ZIP direct-to-storage upload', () => {
  const presignUrl = 'https://aactacademy.test/api/admin/legacy-graduates/import-files/presign'
  const importUrl = 'https://aactacademy.test/api/admin/legacy-graduates/import-files'
  const s3EnvKeys = ['AACT_S3_ENDPOINT', 'AACT_S3_BUCKET', 'AACT_S3_ACCESS_KEY_ID', 'AACT_S3_SECRET_ACCESS_KEY', 'AACT_S3_REGION'] as const

  // The shared jsonReq double carries no headers; the import route branches
  // on content-type, so these calls use a header-carrying double that
  // matches what the browser actually sends.
  function jsonUploadReq(body: AnyRecord, url: string) {
    const req = jsonReq(body, url) as any
    req.headers = new Headers({ 'content-type': 'application/json' })
    return req
  }
  function clearS3Env() {
    for (const k of s3EnvKeys) delete process.env[k]
  }
  function setS3Env() {
    process.env.AACT_S3_ENDPOINT = 'https://storage.example.com'
    process.env.AACT_S3_BUCKET = 'aact-test-bucket'
    process.env.AACT_S3_ACCESS_KEY_ID = 'test-access-key'
    process.env.AACT_S3_SECRET_ACCESS_KEY = 'test-secret-key'
    process.env.AACT_S3_REGION = 'auto'
  }

  test('presign rejects non-admin, invalid size, and oversize archives', async () => {
    currentAdmin = null
    expect((await importFilesPresignRoute.POST(jsonReq({ size: 1024 }, presignUrl))).status).toBe(403)
    currentAdmin = { id: 'admin-1', name: 'Admin', role: 'ADMIN' }
    expect((await importFilesPresignRoute.POST(jsonReq({}, presignUrl))).status).toBe(400)
    expect((await importFilesPresignRoute.POST(jsonReq({ size: 0 }, presignUrl))).status).toBe(400)
    expect((await importFilesPresignRoute.POST(jsonReq({ size: 201 * 1024 * 1024 }, presignUrl))).status).toBe(413)
  })

  test('presign answers 422 when storage is not configured', async () => {
    clearS3Env()
    const res = await importFilesPresignRoute.POST(jsonReq({ size: 1024 }, presignUrl))
    expect(res.status).toBe(422)
  })

  test('presign returns a signed PUT URL and a zip-import key when storage is configured', async () => {
    setS3Env()
    try {
      const res = await importFilesPresignRoute.POST(jsonReq({ size: 150 * 1024 * 1024 }, presignUrl))
      const data = await responseJson(res)
      expect(res.status).toBe(200)
      expect(String(data.key).startsWith('certificates/legacy-zip-imports/')).toBe(true)
      expect(String(data.key).endsWith('.zip')).toBe(true)
      expect(String(data.uploadUrl)).toContain('X-Amz-Signature=')
      expect(String(data.uploadUrl)).toContain(String(data.key))
      expect(data.maxBytes).toBe(200 * 1024 * 1024)
    } finally {
      clearS3Env()
    }
  })

  test('stored-key import processes the archive exactly like multipart and cleans up', async () => {
    const zip = makeStoredZip('missing@example.com.pdf', await minimalPdf())
    const key = 'certificates/legacy-zip-imports/test-archive.zip'
    storedFiles.set(key, { buffer: zip, mimeType: 'application/zip' })
    const res = await importFilesRoute.POST(jsonUploadReq({ key, size: zip.length }, importUrl))
    const data = await responseJson(res)
    expect(res.status).toBe(200)
    expect(data.notFound).toBe(1)
    expect(data.results[0].status).toBe('NOT_FOUND')
    expect(storedFiles.has(key)).toBe(false)
  })

  test('stored-key import rejects foreign keys, missing objects, and size mismatches', async () => {
    const foreign = await importFilesRoute.POST(jsonUploadReq({ key: 'certificates/legacy-originals/x.zip', size: 10 }, importUrl))
    expect(foreign.status).toBe(400)

    const missing = await importFilesRoute.POST(jsonUploadReq({ key: 'certificates/legacy-zip-imports/nope.zip', size: 10 }, importUrl))
    expect(missing.status).toBe(404)

    const zip = makeStoredZip('missing@example.com.pdf', await minimalPdf())
    const key = 'certificates/legacy-zip-imports/mismatch.zip'
    storedFiles.set(key, { buffer: zip, mimeType: 'application/zip' })
    const mismatch = await importFilesRoute.POST(jsonUploadReq({ key, size: zip.length + 1 }, importUrl))
    expect(mismatch.status).toBe(400)
    expect(storedFiles.has(key)).toBe(false)
  })

  test('tab and route are wired for the presigned direct upload', () => {
    const tab = readFileSync('src/components/aact/AdminLegacyGraduatesTab.tsx', 'utf8')
    expect(tab).toContain('/api/admin/legacy-graduates/import-files/presign')
    expect(tab).toContain("xhr.open('PUT', uploadUrl)")
    const route = readFileSync('src/app/api/admin/legacy-graduates/import-files/route.ts', 'utf8')
    expect(route).toContain('isLegacyCertificateZipImportKey(key)')
    expect(route).toContain('readLegacyCertificateZipImport(key)')
  })
  test('import session survives: presign records it, processing updates it, the archive stays for resume', async () => {
    setS3Env()
    try {
      const presignRes = await importFilesPresignRoute.POST(jsonReq({ size: 2048, fileName: 'bulk-session.zip' }, presignUrl))
      const presign = await responseJson(presignRes)
      expect(presignRes.status).toBe(200)
      expect(presign.importId).toBeTruthy()
      const recorded = zipImports.get(presign.importId)
      expect(recorded?.storageKey).toBe(presign.key)
      expect(recorded?.fileName).toBe('bulk-session.zip')
      expect(recorded?.adminId).toBe('admin-1')
      expect(recorded?.totalFiles).toBeNull()

      // Simulate the browser's direct PUT landing in storage.
      const zip = makeStoredZip('missing@example.com.pdf', await minimalPdf())
      storedFiles.set(presign.key, { buffer: zip, mimeType: 'application/zip' })

      const processRes = await importFilesRoute.POST(jsonUploadReq({ key: presign.key, size: zip.length, importId: presign.importId }, importUrl))
      const payload = await responseJson(processRes)
      expect(processRes.status).toBe(200)
      expect(payload.notFound).toBe(1)
      const updated = zipImports.get(presign.importId)
      expect(updated?.totalFiles).toBe(1)
      expect(updated?.notFound).toBe(1)
      expect(Array.isArray(updated?.results)).toBe(true)
      // The archive is NOT deleted: the session can be resumed later.
      expect(storedFiles.has(presign.key)).toBe(true)

      // Resume re-processes the stored archive and refreshes the session row.
      const resumeRes = await importFilesRoute.POST(jsonUploadReq({ key: presign.key, size: zip.length, importId: presign.importId }, importUrl))
      expect(resumeRes.status).toBe(200)
      expect(zipImports.get(presign.importId)?.notFound).toBe(1)

      // A session id that does not own the key is refused before any work.
      const mismatch = await importFilesRoute.POST(jsonUploadReq({ key: presign.key, size: zip.length, importId: 'zip-import-999' }, importUrl))
      expect(mismatch.status).toBe(400)
      expect(storedFiles.has(presign.key)).toBe(true)
    } finally {
      clearS3Env()
    }
  })

  test('sessions list shows recorded sessions and delete removes the row and its archive', async () => {
    const key = 'certificates/legacy-zip-imports/session-list.zip'
    zipImports.set('zip-import-manual', { id: 'zip-import-manual', adminId: 'admin-1', fileName: 'old.zip', sizeBytes: 10, storageKey: key, totalFiles: 3, successful: 1, notFound: 2, rejected: 0, failed: 0, results: [], createdAt: new Date(), updatedAt: new Date() })
    storedFiles.set(key, { buffer: Buffer.from('zip'), mimeType: 'application/zip' })

    const sessionsUrl = 'https://aactacademy.test/api/admin/legacy-graduates/import-files/sessions'
    const listRes = await importFilesSessionsRoute.GET()
    const list = await responseJson(listRes)
    expect(listRes.status).toBe(200)
    expect(list.sessions).toHaveLength(1)
    expect(list.sessions[0].id).toBe('zip-import-manual')
    expect(list.sessions[0].notFound).toBe(2)

    const deleteRes = await importFilesSessionsRoute.DELETE(jsonReq({}, `${sessionsUrl}?id=zip-import-manual`))
    expect(deleteRes.status).toBe(200)
    expect(zipImports.size).toBe(0)
    expect(storedFiles.has(key)).toBe(false)

    currentAdmin = null
    expect((await importFilesSessionsRoute.GET()).status).toBe(403)
    currentAdmin = { id: 'admin-1', name: 'Admin', role: 'ADMIN' }
  })

  test('tab is wired for server-side import sessions', () => {
    const tab = readFileSync('src/components/aact/AdminLegacyGraduatesTab.tsx', 'utf8')
    expect(tab).toContain('/api/admin/legacy-graduates/import-files/sessions')
    expect(tab).toContain('استكمال الربط')
    expect(tab).toContain('جلسات استيراد ZIP الأخيرة')
  })

})

describe('legacy ZIP email matching', () => {
  test('a file named with a .com-less email still matches its owner', async () => {
    const created = await createLegacyGraduate(
      { name: 'سارة خليل', email: 'sara@gmail.com', programId: 'program-1', grade: 'امتياز', finalScore: 95, issuedAt: new Date('2024-06-30T00:00:00Z'), legacySerial: 'OLD-SARA-1' },
      currentAdmin as any,
    )
    const zip = makeStoredZip('sara@gmail.pdf', await minimalPdf())
    const fd = new FormData()
    fd.append('file', new File([zip], 'legacy.zip', { type: 'application/zip' }))
    const res = await importFilesRoute.POST(formReq(fd, 'https://aactacademy.test/api/admin/legacy-graduates/import-files'))
    const data = await responseJson(res)
    expect(res.status).toBe(200)
    expect(data.successful).toBe(1)
    expect(data.results[0].status).toBe('SUCCESS')
    expect(data.results[0].serial).toBe(created.certificate.serial)
    expect(certificates.get(created.certificate.id)?.stampedFileKey).toBeTruthy()
  })

  test('a .com-less email with no owner stays NOT_FOUND, and so do plain names', async () => {
    const zip = makeStoredZipEntries([
      { fileName: 'ghost@gmail.pdf', data: await minimalPdf() },
      { fileName: 'طالب مجهول.pdf', data: await minimalPdf() },
    ])
    const fd = new FormData()
    fd.append('file', new File([zip], 'legacy.zip', { type: 'application/zip' }))
    const res = await importFilesRoute.POST(formReq(fd, 'https://aactacademy.test/api/admin/legacy-graduates/import-files'))
    const data = await responseJson(res)
    expect(res.status).toBe(200)
    expect(data.successful).toBe(0)
    expect(data.notFound).toBe(2)
    expect(data.results[0].status).toBe('NOT_FOUND')
    expect(data.results[1].status).toBe('NOT_FOUND')
  })

  test('tab renders the per-file ZIP results list, a resume button, and the stamped-file viewer', () => {
    const tab = readFileSync('src/components/aact/AdminLegacyGraduatesTab.tsx', 'utf8')
    expect(tab).toContain('zipReport.results.map')
    expect(tab).toContain('استكمال الربط')
    expect(tab).toContain('الملف المختوم الحالي')
    expect(tab).toContain('/api/pdf/certificates/')
  })

  test('stamp preview renders inside the dialog instead of a popup window', () => {
    const tab = readFileSync('src/components/aact/AdminLegacyGraduatesTab.tsx', 'utf8')
    // The preview blob is fed into the dialog's own iframe state...
    expect(tab).toContain('setStampPreviewUrl(URL.createObjectURL(blob))')
    expect(tab).toContain("stampPreviewUrl || `/api/pdf/certificates/")
    expect(tab).toContain('معاينة بالمواضع الحالية — لم تُحفظ بعد')
    // ...and no longer opened as a popup (unreliable on phones).
    expect(tab).not.toContain("window.open(URL.createObjectURL(blob), '_blank')")
    // The preview state is reset when the dialog opens and closes.
    expect(tab).toContain('clearStampPreview()')
  })

  test('tab shows the stored original as the stamp-canvas backdrop and previews stored files via a real URL', () => {
    const tab = readFileSync('src/components/aact/AdminLegacyGraduatesTab.tsx', 'utf8')
    expect(tab).toContain('/original`')
    expect(tab).toContain('storedBackdropUrl')
    expect(tab).toContain('upload?layout=${encodeURIComponent(JSON.stringify(stampLayout))}')
    expect(tab).toContain('stampViewerRef')
    const uploadRouteSrc = readFileSync('src/app/api/admin/legacy-graduates/[certificateId]/upload/route.ts', 'utf8')
    expect(uploadRouteSrc).toContain('export async function GET')
  })

})

describe('legacy certificate verification', () => {
  test('QR verification returns certificate and revoked legacy certificate is invalid', async () => {
    certificates.set('cert-1', { id: 'cert-1', legacy: true, serial: 'AACT-C-2026-00001', legacySerial: 'OLD-VERIFY-1', qrToken: 'verify-token', type: 'PROGRAM_COMPLETION', holderName: 'Grad', program: 'دبلوم القيادة', grade: 'امتياز', valid: true, issuedAt: new Date() })
    const okRes = await verifyRoute.GET(jsonReq({}, 'https://aactacademy.test/api/certificates/verify?token=verify-token'))
    const ok = await responseJson(okRes)
    expect(ok.valid).toBe(true)
    expect(ok.certificate.serial).toBe('AACT-C-2026-00001')
    expect(ok.certificate.legacySerial).toBe('OLD-VERIFY-1')
    const oldSerialRes = await verifyRoute.GET(jsonReq({}, 'https://aactacademy.test/api/certificates/verify?serial=OLD-VERIFY-1'))
    const oldSerial = await responseJson(oldSerialRes)
    expect(oldSerial.valid).toBe(true)
    expect(oldSerial.certificate.serial).toBe('AACT-C-2026-00001')
    expect(oldSerial.certificate.legacySerial).toBe('OLD-VERIFY-1')
    const cert = certificates.get('cert-1')!
    cert.valid = false
    cert.revokedAt = new Date('2026-01-01T00:00:00Z')
    const revokedRes = await verifyRoute.GET(jsonReq({}, 'https://aactacademy.test/api/certificates/verify?serial=OLD-VERIFY-1'))
    const revoked = await responseJson(revokedRes)
    expect(revoked.valid).toBe(false)
    expect(revoked.message).toContain('ملغاة')
  })
})
