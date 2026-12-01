/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const calls: string[] = []
let appealUpdateCount = 1
let storedReadResult: { buffer: Buffer; mimeType: string } | null = null
let certificate: any
let thesisRows: any[] = []
let singleAdmission = false
let gateOpen = true
let completedEnrollment = false
let currentUser: any

function matchWhere(row: any, where: any) {
  if (!where) return true
  for (const [key, value] of Object.entries(where)) {
    if (value && typeof value === 'object' && 'not' in value) {
      if (row[key] === (value as any).not) return false
    } else if (row[key] !== value) return false
  }
  return true
}

const db: any = {
  $transaction: async (fn: any) => fn(db),
  $queryRaw: async () => [{ id: 'locked-admission' }],
  programExamAttempt: {
    findUnique: async () => ({
      id: 'attempt-1',
      userId: 'student-1',
      score: 62,
      finalScore: null,
      appealStatus: 'PENDING',
      exam: { title: 'الاختبار النهائي', passScore: 70, programId: 'program-1' },
    }),
    updateMany: async ({ where, data }: any) => {
      calls.push(`appeal.updateMany:${where.appealStatus}:${data.finalScore}:${data.passed}`)
      return { count: appealUpdateCount }
    },
  },
  thesisSubmission: {
    findUnique: async ({ where }: any) => {
      calls.push(`thesis.findUnique:${where.id}`)
      return thesisRows.find((row) => row.id === where.id) || null
    },
    findFirst: async ({ where }: any) => {
      calls.push(`thesis.findFirst:${where?.admissionId || 'none'}`)
      return thesisRows.find((row) => matchWhere(row, where)) || null
    },
    updateMany: async ({ where, data }: any) => {
      calls.push(`thesis.updateMany:${where.id}:${where.admissionId}:${data.status}`)
      const row = thesisRows.find((item) => matchWhere(item, where))
      if (!row) return { count: 0 }
      Object.assign(row, data)
      return { count: 1 }
    },
    create: async ({ data }: any) => {
      const row = { id: `thesis-${thesisRows.length + 1}`, ...data }
      thesisRows.push(row)
      return row
    },
  },
  admissionApplication: {
    // نطاق المشرف (supervisor-scope): في عالم هذا الاختبار الطالب student-1
    // معيّن على supervisor-1 — اختبار التسجيل يختبر مسار التخزين الخارجي
    // لمشرف مخوّل، وحالة «مشرف غير معيّن» يغطيها اختبار الأمن المخصص.
    findFirst: async ({ where }: any) => {
      if (where?.userId === 'student-1' && where?.supervisorId === 'supervisor-1' && (!where.id || where.id === 'adm-new')) return { id: 'adm-new' }
      return null
    },
    findMany: async () => ([
      { id: 'adm-new', userId: 'student-1', email: 'student@example.test', status: 'THESIS', programId: 'program-new', program: 'برنامج جديد', reference: 'NEW', approvedAt: new Date(), thesisDeadline: null, createdAt: new Date('2026-02-01'), programRef: { id: 'program-new', slug: 'new', category: 'DIPLOMA' } },
      { id: 'adm-old', userId: 'student-1', email: 'student@example.test', status: 'THESIS', programId: 'program-old', program: 'برنامج قديم', reference: 'OLD', approvedAt: new Date(), thesisDeadline: null, createdAt: new Date('2026-01-01'), programRef: { id: 'program-old', slug: 'old', category: 'DIPLOMA' } },
    ]).slice(0, singleAdmission ? 1 : 2),
    findUnique: async ({ where }: any) => (await db.admissionApplication.findMany()).find((a: any) => a.id === where.id) || null,
    update: async ({ where, data }: any) => { calls.push(`admission.update:${where.id}:${data.status}`); return { id: where.id, ...data } },
  },
  enrollment: {
    findUnique: async ({ where }: any) => ({ id: `enroll-${where.userId_programId.programId}`, status: completedEnrollment ? 'COMPLETED' : 'ACTIVE' }),
  },
  program: {
    // بوابة الرسالة (خطة دورة التخرج، المرحلة 5) تقرأ البرنامج لفحص بوابته؛
    // عالم هذا الاختبار برامجه دبلومات كما في تجهيزات القبول أعلاه
    // (programRef.category = 'DIPLOMA')، وبلا بصمة دورة حياة تبقى البوابة مفتوحة.
    findUnique: async ({ where }: any) => ({ id: where.id, category: 'DIPLOMA', semestersCount: 2 }),
  },
  programStudyGuide: { findFirst: async () => null },
  certificate: {
    findUnique: async ({ where }: any) => certificate && certificate.id === where.id ? certificate : null,
    update: async ({ where, data }: any) => {
      calls.push(`certificate.update:${where.id}:${data.valid}:${data.revokedReason}`)
      certificate = { ...certificate, ...data }
      return certificate
    },
    findFirst: async ({ where }: any) => {
      if (!certificate) return null
      if (where?.serial && certificate.serial !== where.serial) return null
      if (where?.qrToken && certificate.qrToken !== where.qrToken) return null
      return certificate
    },
  },
}

mock.module('@/lib/db', () => ({ db }))

const realAuth = await import('../../src/lib/auth')
mock.module('@/lib/auth', () => ({
  ...realAuth,
  requireAdmin: async () => ({ id: 'admin-1', name: 'مدير', role: 'ADMIN' }),
  getCurrentUser: async () => currentUser,
}))

const realEnrollmentCompletion = await import('../../src/lib/enrollment-completion')
mock.module('@/lib/enrollment-completion', () => ({
  ...realEnrollmentCompletion,
  completeEnrollmentIfEligible: async (input: any) => { calls.push(`complete:${input.userId}:${input.programId}`); return { ok: true, completed: true, certificateIssued: true } },
  registerGraduationRequest: async (input: any) => { calls.push(`register:${input.userId}:${input.programId}`); return { registered: true, certificateNo: null } },
}))

const realNotify = await import('../../src/lib/notify')
mock.module('@/lib/notify', () => ({
  ...realNotify,
  notify: async (...args: any[]) => { calls.push(`notify:${args[0]}:${args[2]}`) },
  audit: async (...args: any[]) => { calls.push(`audit:${args[1]}:${args[3]}`) },
}))

const realStorage = await import('../../src/lib/storage')
mock.module('@/lib/storage', () => ({
  ...realStorage,
  getStorageDownloadPathForKey: (key: string) => `/api/files/${key}`,
  readStoredFile: async (input: any) => { calls.push(`readStoredFile:${input.provider}:${input.key || input.url}`); return storedReadResult },
}))

const realProgression = await import('../../src/lib/progression')
mock.module('@/lib/progression', () => ({ ...realProgression, thesisGate: async () => ({
  required: false, open: gateOpen, reasons: gateOpen ? [] : ['الفصل غير معتمد'], cumulative: 40,
}) }))
const realExamGate = await import('../../src/lib/exam-gate')
mock.module('@/lib/exam-gate', () => ({ ...realExamGate, getExamsGate: async () => ({ hasAnyExam: false, complete: true, missing: [] }) }))

const realServiceFlows = await import('../../src/lib/service-flows')
mock.module('@/lib/service-flows', () => ({ ...realServiceFlows, getServiceFlow: () => ({ isStudyProgram: true }) }))

const realRateLimit = await import('../../src/lib/rate-limit')
mock.module('@/lib/rate-limit', () => ({ ...realRateLimit, enforceApiRateLimit: () => null, enforceDatabaseApiRateLimit: async () => null, checkDatabaseRateLimit: async () => ({ ok: true, remaining: 99, resetAt: Date.now() + 60000, retryAfterSec: 0 }) }))

const realCertificateCredential = await import('../../src/lib/w3c/certificate-credential')
mock.module('@/lib/w3c/certificate-credential', () => ({ ...realCertificateCredential, certificateCredentialUrl: () => 'https://credential.test', certificateVerificationUrl: () => 'https://verify.test' }))

const realCertificateEligibility = await import('../../src/lib/certificate-eligibility')
mock.module('@/lib/certificate-eligibility', () => ({ ...realCertificateEligibility, evaluateCertificateRecordEligibility: async () => ({ ok: true, gradeLabel: 'امتياز' }) }))

const appealsRoute = await import('../../src/app/api/admin/appeals/route')
const defenseRecordingRoute = await import('../../src/app/api/admin/defense-recording/route')
const adminCertificatesRoute = await import('../../src/app/api/admin/certificates/route')
const verifyCertificateRoute = await import('../../src/app/api/certificates/verify/route')
const thesisRoute = await import('../../src/app/api/thesis/route')

async function json(res: Response) {
  return res.json() as Promise<any>
}

beforeEach(() => {
  calls.splice(0, calls.length)
  appealUpdateCount = 1
  singleAdmission = false
  gateOpen = true
  completedEnrollment = false
  storedReadResult = { buffer: Buffer.from('webm-data'), mimeType: 'video/webm' }
  currentUser = { id: 'student-1', name: 'طالب', email: 'student@example.test', role: 'STUDENT' }
  certificate = { id: 'cert-1', serial: 'AACT-C-2026-00001', qrToken: 'qr-1', type: 'PROGRAM_COMPLETION', holderName: 'طالب', program: 'برنامج جديد', grade: 'امتياز', country: 'فلسطين', issuedAt: new Date('2026-01-10'), valid: true, userId: 'student-1', admissionId: 'adm-new', enrollmentId: 'enroll-program-new', revokedAt: null, revokedReason: null }
  thesisRows = [
    { id: 'thesis-old', userId: 'student-1', admissionId: 'adm-old', title: 'رسالة قديمة', abstract: 'ملخص قديم طويل جداً للاختبار', status: 'PLAN_NEEDS_REVISION' },
    { id: 'thesis-new', userId: 'student-1', admissionId: 'adm-new', title: 'رسالة جديدة', abstract: 'ملخص جديد طويل جداً للاختبار', status: 'PLAN_NEEDS_REVISION' },
    { id: 'thesis-rec', userId: 'student-1', admissionId: 'adm-new', title: 'تسجيل', status: 'RESULT_APPROVED', recordingStorageProvider: 's3', recordingStorageKey: 'defense/rec.webm', recordingUrl: null, recordingMime: 'video/webm' },
  ]
})

describe('academic B2 safety', () => {
  test('admin appeal decision atomically writes finalScore and registers the graduation transaction', async () => {
    const res = await appealsRoute.PATCH(new NextRequest('https://academy.test/api/admin/appeals', { method: 'PATCH', body: JSON.stringify({ attemptId: 'attempt-1', finalScore: 88, response: 'مراجعة مقبولة' }) }))
    expect(res.status).toBe(200)
    expect(calls).toContain('appeal.updateMany:PENDING:88:true')
    expect(calls).toContain('register:student-1:program-1')

    appealUpdateCount = 0
    const conflict = await appealsRoute.PATCH(new NextRequest('https://academy.test/api/admin/appeals', { method: 'PATCH', body: JSON.stringify({ attemptId: 'attempt-1', finalScore: 90, response: 'قرار ثان' }) }))
    const payload = await json(conflict as any)
    expect(conflict.status).toBe(409)
    expect(payload.error).toContain('حُسم')
  })

  test('supervisor defense recording route reads external stored file through readStoredFile', async () => {
    currentUser = { id: 'supervisor-1', name: 'مشرف', email: 'supervisor@example.test', role: 'SUPERVISOR' }
    const res = await defenseRecordingRoute.GET(new NextRequest('https://academy.test/api/admin/defense-recording?thesisId=thesis-rec'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('video/webm')
    expect(calls).toContain('readStoredFile:s3:defense/rec.webm')
  })

  test('admin revokes certificate with mandatory reason and verification shows revoked date', async () => {
    const missingReason = await adminCertificatesRoute.PATCH(new NextRequest('https://academy.test/api/admin/certificates', { method: 'PATCH', body: JSON.stringify({ id: 'cert-1', reason: '' }) }))
    expect(missingReason.status).toBe(400)

    const revoked = await adminCertificatesRoute.PATCH(new NextRequest('https://academy.test/api/admin/certificates', { method: 'PATCH', body: JSON.stringify({ id: 'cert-1', reason: 'صدرت بناءً على بيانات غير مكتملة' }) }))
    expect(revoked.status).toBe(200)
    expect(certificate.valid).toBe(false)
    expect(certificate.revokedAt).toBeInstanceOf(Date)
    expect(calls.some((call) => call.startsWith('audit:REVOKE_CERTIFICATE:cert-1'))).toBe(true)

    const verified = await verifyCertificateRoute.GET(new NextRequest('https://academy.test/api/certificates/verify?serial=AACT-C-2026-00001'))
    const payload = await json(verified as any)
    expect(payload.valid).toBe(false)
    expect(payload.message).toContain('ملغاة')
    expect(payload.certificate.statusLabel).toContain('ملغاة')
    expect(payload.certificate.revokedAt).toBeTruthy()
  })

  const plan = { stage: 'PLAN', title: 'عنوان محدث للبحث', abstract: 'هذا ملخص طويل بما يكفي لاجتياز شرط الخمسين حرفاً ويخص التسجيل المحدد فقط.' }
  const post = (values: Record<string, unknown> = {}) => thesisRoute.POST(new NextRequest('https://academy.test/api/thesis', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...plan, ...values }),
  }))
  const get = (id?: string) => thesisRoute.GET(new NextRequest('https://academy.test/api/thesis' + (id ? '?admissionId=' + id : '')))

  test('unlinked legacy thesis is readable without mutation and adopted only for an unambiguous admission on submission', async () => {
    singleAdmission = true
    thesisRows = [{ id: 'thesis-legacy', userId: 'student-1', admissionId: null, title: 'رسالة قديمة', abstract: plan.abstract, status: 'PLAN_NEEDS_REVISION' }]
    const loaded = await get()
    expect(loaded.status).toBe(200)
    expect((await json(loaded)).thesis.id).toBe('thesis-legacy')
    expect(thesisRows[0].admissionId).toBeNull()
    const submitted = await post({ admissionId: 'adm-new' })
    expect(submitted.status).toBe(200)
    expect((await json(submitted)).thesis.id).toBe('thesis-legacy')
    expect(thesisRows).toHaveLength(1)
    expect(thesisRows[0].admissionId).toBe('adm-new')
  })

  test('an unlinked legacy thesis with two programs is never silently attached or duplicated', async () => {
    thesisRows = [{ id: 'thesis-legacy', userId: 'student-1', admissionId: null, title: 'رسالة قديمة', abstract: plan.abstract, status: 'PLAN_NEEDS_REVISION' }]
    const loaded = await get('adm-new')
    const payload = await json(loaded)
    expect(payload.thesis).toBeNull()
    expect(payload.thesisGate.open).toBe(false)
    expect((await post({ admissionId: 'adm-new' })).status).toBe(409)
    expect(thesisRows).toHaveLength(1)
    expect(thesisRows[0].admissionId).toBeNull()
  })

  test('explicit admission selection isolates both reads and writes; foreign admission is rejected', async () => {
    expect((await post()).status).toBe(409)
    expect((await get('foreign-admission')).status).toBe(404)
    expect((await post({ admissionId: 'foreign-admission' })).status).toBe(403)
    const loaded = await get('adm-old')
    expect((await json(loaded)).thesis.id).toBe('thesis-old')
    const res = await post({ admissionId: 'adm-old' })
    expect(res.status).toBe(200)
    expect((await json(res)).thesis.id).toBe('thesis-old')
    expect(thesisRows.find(row => row.id === 'thesis-new')?.title).toBe('رسالة جديدة')
  })

  test('GET and POST agree on a closed academic gate and completed enrollments remain read-only', async () => {
    gateOpen = false
    expect((await json(await get('adm-new'))).thesisGate.open).toBe(false)
    expect((await post({ admissionId: 'adm-new' })).status).toBe(403)
    gateOpen = true
    completedEnrollment = true
    expect((await json(await get('adm-new'))).thesisGate.open).toBe(false)
    expect((await post({ admissionId: 'adm-new' })).status).toBe(403)
  })

  test('final submission requires a stored file and the approved title', async () => {
    const target = thesisRows.find(row => row.id === 'thesis-new')!
    target.status = 'PLAN_APPROVED'
    expect((await post({ admissionId: 'adm-new', stage: 'FINAL', title: target.title })).status).toBe(409)
    target.fileStorageKey = 'thesis/final.pdf'
    expect((await post({ admissionId: 'adm-new', stage: 'FINAL', title: 'عنوان غير معتمد' })).status).toBe(409)
    expect(target.status).toBe('PLAN_APPROVED')
    expect((await post({ admissionId: 'adm-new', stage: 'FINAL', title: target.title })).status).toBe(200)
    expect(target.status).toBe('SUBMITTED')
    expect((await post({ admissionId: 'adm-new', stage: 'FINAL', title: target.title })).status).toBe(403)
  })
})
