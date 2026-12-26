/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const calls: string[] = []
let appealUpdateCount = 1
let storedReadResult: { buffer: Buffer; mimeType: string } | null = null
let certificate: any
let thesisRows: any[] = []
let titleRequests: any[] = []
let thesisNotes: any[] = []
const outboxRows: any[] = []
const bankTopics = [{ id: 'topic-new', programId: 'program-new', title: 'عنوان معتمد من البنك', status: 'APPROVED', source: 'ADMIN' }, { id: 'topic-old', programId: 'program-old', title: 'عنوان لبرنامج آخر', status: 'APPROVED', source: 'ADMIN' }]
let singleAdmission = false
let sameProgramAdmissions = false
let gateOpen = true
let frozenResearch: boolean | null = true
let completedEnrollment = false
let enrollmentCertificateNo: string | null = null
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
  auditLog: { create: async ({ data }: any) => { calls.push('scope-audit:' + data.entityId); return data } },
  examAttempt: { findUnique: async () => null },
  programExamAttempt: {
    findUnique: async () => ({
      id: 'attempt-1',
      userId: 'student-1',
      status: 'GRADED',
      score: 62,
      finalScore: null,
      appealStatus: 'PENDING',
      exam: { title: 'الاختبار النهائي', passScore: 70, programId: 'program-1' },
    }),
    updateMany: async ({ where, data }: any) => {
      expect(where.status).toBe('GRADED')
      expect(data.reviewedById).toBeTruthy()
      expect(data.reviewedAt).toBeInstanceOf(Date)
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
    findMany: async ({ where, take }: any) => thesisRows.filter(row => matchWhere(row, where)).slice(0, take),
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
  notificationOutbox: {
    createMany: async ({data}:any) => {
      for(const row of data) if(!outboxRows.some(x=>x.idempotencyKey===row.idempotencyKey)) outboxRows.push({...row,id:'outbox-'+outboxRows.length})
      return {count:data.length}
    },
    create: async ({data}:any) => { outboxRows.push(data); return data },
    findUnique: async ({where}:any) => outboxRows.find(row=>row.idempotencyKey===where.idempotencyKey)||null,
  },
  thesisPlanRevision: { upsert: async () => ({}), create: async ({ data }: any) => data },
  thesisReviewNote: { create: async ({ data }: any) => { thesisNotes.push(data); return data } },
  thesisTopic: {
    findMany: async ({ where }: any) => bankTopics.filter(row => matchWhere(row, where)),
    findFirst: async ({ where }: any) => bankTopics.find(row => matchWhere(row, where)) || null,
  },
  thesisTitleSuggestion: { findMany: async () => [] },
  thesisTopicRequest: {
    findMany: async ({ where }: any) => [...titleRequests].reverse().filter(row => matchWhere(row, where)),
    findFirst: async ({ where }: any) => [...titleRequests].reverse().find(row => matchWhere(row, where)) || null,
    findUnique: async ({ where }: any) => titleRequests.find(row => matchWhere(row, where)) || null,
    findUniqueOrThrow: async ({ where }: any) => {
      const row = titleRequests.find(r => matchWhere(r, where))
      if (!row) throw new Error('Missing title request')
      return row
    },
    create: async ({ data }: any) => {
      const row = { id: 'request-' + (titleRequests.length + 1), ...data, createdAt: new Date(), user: { name: 'طالب', email: 'student@example.test' } }
      titleRequests.push(row)
      return row
    },
    updateMany: async ({ where, data }: any) => {
      const row = titleRequests.find(r => matchWhere(r, where))
      if (!row) return { count: 0 }
      Object.assign(row, data)
      return { count: 1 }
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
    findMany: async (args: any = {}) => ([
      { id: 'adm-new', userId: 'student-1', email: 'student@example.test', status: 'THESIS', programId: 'program-new', program: 'برنامج جديد', reference: 'NEW', approvedAt: new Date(), thesisDeadline: null, createdAt: new Date('2026-02-01'), programRef: { id: 'program-new', slug: 'new', category: 'DIPLOMA' } },
      { id: 'adm-old', userId: 'student-1', email: 'student@example.test', status: 'THESIS', programId: 'program-old', program: 'برنامج قديم', reference: 'OLD', approvedAt: new Date(), thesisDeadline: null, createdAt: new Date('2026-01-01'), programRef: { id: 'program-old', slug: 'old', category: 'DIPLOMA' } },
    ]).slice(0, singleAdmission ? 1 : 2).map(row => sameProgramAdmissions && row.id === 'adm-old' ? { ...row, programId: 'program-new', programRef: { id: 'program-new', slug: 'new', category: 'DIPLOMA' } } : row).filter(row => matchWhere(row, args.where)),
    count: async (args: any = {}) => (await db.admissionApplication.findMany(args)).length,
    findUnique: async ({ where }: any) => (await db.admissionApplication.findMany()).find((a: any) => a.id === where.id) || null,
    update: async ({ where, data }: any) => { calls.push(`admission.update:${where.id}:${data.status}`); return { id: where.id, ...data } },
  },
  enrollment: {
    findUnique: async ({ where }: any) => {
      if(where.userId_programId)return {id:`enroll-${where.userId_programId.programId}`,status:completedEnrollment?'COMPLETED':'ACTIVE',certificateNo:enrollmentCertificateNo}
      const programId=where.id==='enroll-program-new'?'program-new':where.id==='enroll-program-old'?'program-old':null
      if(!programId)return null
      return {id:`enroll-${programId}`,userId:'student-1',programId,admissionId:programId==='program-new'?'adm-new':'adm-old',status:completedEnrollment?'COMPLETED':'ACTIVE',certificateNo:enrollmentCertificateNo}
    },
  },
  enrollmentRulesSnapshot: {
    findUnique: async ({ where }: any) => frozenResearch === null ? null : ({
      id: 'snapshot-' + where.enrollmentId, enrollmentId: where.enrollmentId,
      weightsJson: JSON.stringify(frozenResearch ? { quizzes: 20, assignments: 20, final_exam: 40, thesis: 20 } : { quizzes: 20, assignments: 20, final_exam: 60 }),
      requirementsJson: JSON.stringify({ semestersCount: 2, requiredComponents: frozenResearch ? ['final_exam', 'thesis'] : ['final_exam'] }),
      weightSource: 'academic_profile', capturedAt: new Date('2026-01-01'), basis: 'ENROLLMENT',
    }),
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
  requireUser: async () => currentUser,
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
  notifyAdmins: async () => {},
  notify: async (...args: any[]) => { calls.push(`notify:${args[0]}:${args[2]}`); return true },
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
  required: frozenResearch !== false, open: gateOpen && frozenResearch === true, reasons: gateOpen && frozenResearch === true ? [] : ['تعذر التحقق من أهلية البحث'], cumulative: 40,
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

const realMailer = await import('../../src/lib/mailer')
mock.module('@/lib/mailer', () => ({ ...realMailer, emailThesisTopicDecision: async () => {} }))
const topicRoute = await import('../../src/app/api/thesis/topics/route')
const topicAdminRoute = await import('../../src/app/api/admin/thesis-topics/route')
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
  outboxRows.length = 0
  appealUpdateCount = 1
  singleAdmission = false
  sameProgramAdmissions = false
  titleRequests = []
  thesisNotes = []
  gateOpen = true
  frozenResearch = true
  completedEnrollment = false
  enrollmentCertificateNo = null
  storedReadResult = { buffer: Buffer.from('webm-data'), mimeType: 'video/webm' }
  currentUser = { id: 'student-1', name: 'طالب', email: 'student@example.test', role: 'STUDENT' }
  certificate = { id: 'cert-1', serial: 'AACT-C-2026-00001', qrToken: 'qr-1', type: 'PROGRAM_COMPLETION', holderName: 'طالب', program: 'برنامج جديد', grade: 'امتياز', country: 'فلسطين', issuedAt: new Date('2026-01-10'), valid: true, userId: 'student-1', admissionId: 'adm-new', enrollmentId: 'enroll-program-new', revokedAt: null, revokedReason: null }
  thesisRows = [
    { id: 'thesis-old', userId: 'student-1', admissionId: 'adm-old', title: 'رسالة قديمة', abstract: 'ملخص قديم طويل جداً للاختبار', status: 'PLAN_NEEDS_REVISION' },
    { id: 'thesis-new', userId: 'student-1', admissionId: 'adm-new', title: 'رسالة جديدة', abstract: 'ملخص جديد طويل جداً للاختبار', status: 'PLAN_NEEDS_REVISION' },
    { id: 'thesis-rec', userId: 'student-1', admissionId: 'adm-new', title: 'تسجيل', status: 'RESULT_APPROVED', recordingStorageProvider: 's3', recordingStorageKey: 'defense/rec.webm', recordingUrl: null, recordingMime: 'video/webm', defenseSessions: [] },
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
    const row = thesisRows.find(item => item.id === 'thesis-rec')!
    row.defenseSessions = [{ id: 'managed-attempt' }]
    const before = calls.filter(call => call.startsWith('readStoredFile:')).length
    expect((await defenseRecordingRoute.GET(new NextRequest('https://academy.test/api/admin/defense-recording?thesisId=thesis-rec'))).status).toBe(403)
    expect(calls.filter(call => call.startsWith('readStoredFile:'))).toHaveLength(before)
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

  test('restoration refuses missing original admission, incomplete revocation and administrative cascade', async () => {
    Object.assign(certificate, { valid: false, revokedAt: new Date(), revokedById: 'admin-1', revokedReason: 'إلغاء بالخطأ', admissionId: null })
    const restore = () => adminCertificatesRoute.PATCH(new NextRequest('https://academy.test/api/admin/certificates', {
      method: 'PATCH', body: JSON.stringify({ id: certificate.id, action: 'restore', reason: 'تصحيح قرار إداري' }),
    }))
    const absent = await restore()
    expect(absent.status).toBe(409)
    expect((await json(absent)).error).toContain('طلب الالتحاق الأصلي')
    expect(certificate.valid).toBe(false)
    certificate.admissionId = 'adm-new'
    certificate.revokedById = null
    expect((await restore()).status).toBe(409)
    certificate.revokedById = 'admin-1'
    certificate.agentId = 'revoked-agency'
    expect((await restore()).status).toBe(409)
    expect(certificate.valid).toBe(false)
  })

  test('historical comprehensive restoration requires original issuance evidence', async () => {
    Object.assign(certificate, {
      type: 'COMPREHENSIVE_EXAM', comprehensiveExamId: 'exam-fixture',
      certificateScope: 'specialization-fixture', grade: '85%', valid: false,
      revokedAt: new Date('2026-02-01'), revokedById: 'admin-1', revokedReason: 'Synthetic revocation',
    })
    const before = { ...certificate }
    const restored: any[] = []
    const evidence = { details: `${certificate.serial} — ${certificate.holderName} — student@example.test — امتحان شامل 85% — التخصص: ${certificate.program}` }
    let issuance: any[] = []
    const originalAttempt = { id: 'attempt-fixture', score: 85, candidate: { id: 'candidate-fixture', email: 'student@example.test' } }
    let matching = [originalAttempt]
    const oldTransaction = db.$transaction
    db.$transaction = async (fn: any) => fn({
      comprehensiveExam: { findUnique: async () => ({ specializationProgramId: 'specialization-fixture', programId: 'equivalency-fixture' }) },
      user: { findUnique: async () => ({ id: 'student-1', email: 'student@example.test', role: 'STUDENT' }) },
      enrollment: { findUnique: async () => ({ userId: 'student-1', programId: 'equivalency-fixture', status: 'COMPLETED' }) },
      comprehensiveExamAttempt: {
        findFirst: async () => null,
        findMany: async ({ where }: any) => {
          expect(where).toMatchObject({ examId: 'exam-fixture', status: 'GRADED', passed: true,
            submittedAt: { lte: before.issuedAt },
            candidate: { examId: 'exam-fixture', userId: null, status: 'APPROVED', fullName: before.holderName, createdAt: { lte: before.issuedAt } } })
          return matching
        },
      },
      certificate: {
        updateMany: async ({ where, data }: any) => {
          if (!matchWhere(certificate, where)) return { count: 0 }
          certificate = { ...certificate, ...data }
          return { count: 1 }
        },
        findUniqueOrThrow: async () => ({ ...certificate }),
      },
      auditLog: {
        findMany: async ({ where }: any) => {
          expect(where).toEqual({ action: 'QUALIFY_COMPREHENSIVE_EXAM', entity: 'Certificate', entityId: before.id })
          return issuance
        },
        create: async ({ data }: any) => { restored.push(data); return data },
      },
    })
    const restore = () => adminCertificatesRoute.PATCH(new NextRequest('https://academy.test/api/admin/certificates', {
      method: 'PATCH', body: JSON.stringify({ id: before.id, action: 'restore', reason: 'Synthetic correction' }),
    }))
    try {
      expect((await restore()).status).toBe(409)
      issuance = [{ details: 'Unrelated issuance' }]
      expect((await restore()).status).toBe(409)
      issuance = [evidence]
      matching = [originalAttempt, { ...originalAttempt, id: 'second-attempt' }]
      expect((await restore()).status).toBe(409)
      matching = [{ ...originalAttempt, score: 90 }]
      expect((await restore()).status).toBe(409)
      expect(certificate).toEqual(before)
      expect(restored).toHaveLength(0)
      matching = [originalAttempt]
      expect((await restore()).status).toBe(200)
      expect(certificate).toEqual({ ...before, valid: true, revokedAt: null, revokedReason: null, revokedById: null })
      expect(restored).toHaveLength(1)
      expect(restored[0].action).toBe('RESTORE_CERTIFICATE')
      expect((await restore()).status).toBe(409)
    } finally {
      db.$transaction = oldTransaction
    }
  })

  test('legacy restoration preserves original certificate and records prior revocation, with no repeat', async () => {
    const before = { serial: certificate.serial, qrToken: certificate.qrToken, issuedAt: certificate.issuedAt, grade: certificate.grade, stampedFileKey: 'legacy/file.pdf' }
    Object.assign(certificate, before, { legacy: true, valid: false, revokedAt: new Date(), revokedById: 'admin-1', revokedReason: 'إلغاء بالخطأ' })
    const original = { ...certificate }
    const auditRows: any[] = []
    const oldTransaction = db.$transaction
    db.$transaction = async (fn: any) => fn({
      certificate: {
        updateMany: async ({ where, data }: any) => {
          if (!matchWhere(certificate, where)) return { count: 0 }
          certificate = { ...certificate, ...data }
          return { count: 1 }
        },
        findUniqueOrThrow: async () => ({ ...certificate }),
      },
      auditLog: { create: async ({ data }: any) => { auditRows.push(data); return data } },
    })
    try {
      const restore = (reason: string) => adminCertificatesRoute.PATCH(new NextRequest('https://academy.test/api/admin/certificates', {
        method: 'PATCH', body: JSON.stringify({ id: certificate.id, action: 'restore', reason }),
      }))
      expect((await restore('')).status).toBe(400)
      expect((await restore('تصحيح قرار إداري')).status).toBe(200)
      expect(certificate.valid).toBe(true)
      expect(certificate.revokedAt).toBeNull()
      expect(certificate.revokedById).toBeNull()
      expect(certificate.revokedReason).toBeNull()
      for (const [key, value] of Object.entries(before)) expect(certificate[key]).toEqual(value)
      expect(auditRows).toHaveLength(1)
      expect(auditRows[0].action).toBe('RESTORE_CERTIFICATE')
      expect(JSON.parse(auditRows[0].details).previousRevocation.reason).toBe(original.revokedReason)
      const verified = await json(await verifyCertificateRoute.GET(new NextRequest('https://academy.test/api/certificates/verify?serial=AACT-C-2026-00001')))
      expect(verified.valid).toBe(true)
      expect(verified.certificate.revokedAt).toBeNull()
      expect(verified.certificate.statusLabel).toBe('سارية')
      expect((await restore('تصحيح قرار إداري')).status).toBe(409)
      expect(auditRows).toHaveLength(1)
    } finally {
      db.$transaction = oldTransaction
    }
  })

  const plan = { stage: 'PLAN', title: 'عنوان محدث للبحث', abstract: 'هذا ملخص طويل بما يكفي لاجتياز شرط الخمسين حرفاً ويخص التسجيل المحدد فقط.' }
  const post = (values: Record<string, unknown> = {}) => thesisRoute.POST(new NextRequest('https://academy.test/api/thesis', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...plan, ...values }),
  }))
  const get = (id?: string) => thesisRoute.GET(new NextRequest('https://academy.test/api/thesis' + (id ? '?admissionId=' + id : '')))

  test('unlinked legacy thesis is readable without mutation and adopted only for an unambiguous admission on submission', async () => {
    singleAdmission = true
    thesisRows = [{ id: 'thesis-legacy', userId: 'student-1', admissionId: null, title: 'رسالة قديمة', abstract: plan.abstract, createdAt: new Date('2026-03-01'), status: 'PLAN_NEEDS_REVISION' }]
    const loaded = await get()
    expect(loaded.status).toBe(200)
    expect((await json(loaded)).thesis.id).toBe('thesis-legacy')
    expect(thesisRows[0].admissionId).toBeNull()
    const submitted = await post({ admissionId: 'adm-new', title: 'رسالة قديمة' })
    expect(submitted.status).toBe(200)
    expect((await json(submitted)).thesis.id).toBe('thesis-legacy')
    expect(thesisRows).toHaveLength(1)
    expect(thesisRows[0].admissionId).toBe('adm-new')
  })

  test('an unlinked legacy thesis with two programs is never silently attached or duplicated', async () => {
    thesisRows = [{ id: 'thesis-legacy', userId: 'student-1', admissionId: null, title: 'رسالة قديمة', abstract: plan.abstract, createdAt: new Date('2026-03-01'), status: 'PLAN_NEEDS_REVISION' }]
    const loaded = await get('adm-new')
    const payload = await json(loaded)
    expect(payload.thesis).toBeNull()
    expect(payload.thesisGate.open).toBe(false)
    expect((await post({ admissionId: 'adm-new' })).status).toBe(409)
    expect(thesisRows).toHaveLength(1)
    expect(thesisRows[0].admissionId).toBeNull()
  })

  test('later admission or multiple old theses require administrative reconciliation', async () => {
    singleAdmission = true
    const legacy = { id: 'thesis-old-unlinked', userId: 'student-1', admissionId: null, title: 'رسالة قديمة',
      abstract: plan.abstract, status: 'PLAN_NEEDS_REVISION', createdAt: new Date('2025-12-01') }
    thesisRows = [legacy]
    expect((await json(await get())).thesis).toBeNull()
    expect((await post({ admissionId: 'adm-new' })).status).toBe(409)
    thesisRows = [{ ...legacy, createdAt: new Date('2026-03-01') }, { ...legacy, id: 'thesis-other', createdAt: new Date('2026-04-01') }]
    expect((await json(await get())).thesis).toBeNull()
    expect((await post({ admissionId: 'adm-new' })).status).toBe(409)
    expect(thesisRows.every(row => row.admissionId === null)).toBe(true)
  })
  test('explicit admission selection isolates both reads and writes; foreign admission is rejected', async () => {
    expect((await post()).status).toBe(409)
    expect((await get('foreign-admission')).status).toBe(404)
    expect((await post({ admissionId: 'foreign-admission' })).status).toBe(403)
    const loaded = await get('adm-old')
    expect((await json(loaded)).thesis.id).toBe('thesis-old')
    const res = await post({ admissionId: 'adm-old', title: 'رسالة قديمة' })
    expect(res.status).toBe(200)
    expect((await json(res)).thesis.id).toBe('thesis-old')
    expect(thesisRows.find(row => row.id === 'thesis-new')?.title).toBe('رسالة جديدة')
  })

  test('two admissions sharing one program stay individually readable but cannot submit either existing plan or final file', async () => {
    sameProgramAdmissions = true
    const target = thesisRows.find(row => row.id === 'thesis-new')!
    const original = JSON.stringify(thesisRows)
    for (const id of ['adm-new', 'adm-old']) {
      const response = await get(id)
      expect(response.status).toBe(200)
      const body = await json(response)
      expect(body.thesis.admissionId).toBe(id)
      expect(body.thesisGate.open).toBe(false)
      expect(body.titleScopeClear).toBe(false)
      expect((await post({ admissionId: id, title: body.thesis.title })).status).toBe(403)
    }
    expect(JSON.stringify(thesisRows)).toBe(original)
    target.status = 'PLAN_APPROVED'
    target.fileVersion = 2
    target.fileStorageKey = 'thesis/final.pdf'
    expect((await post({ admissionId: 'adm-new', stage: 'FINAL', title: target.title, thesisId: target.id, fileVersion: 2 })).status).toBe(403)
    expect(target.status).toBe('PLAN_APPROVED')
    expect(outboxRows).toHaveLength(0)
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

  test('a recorded certificate blocks research changes even with an inconsistent ACTIVE enrollment status', async () => {
    gateOpen = true
    enrollmentCertificateNo = 'SYNTHETIC-AWARD'
    const before = JSON.stringify(thesisRows)
    expect((await json(await get('adm-new'))).thesisGate.open).toBe(false)
    expect((await post({ admissionId: 'adm-new' })).status).toBe(403)
    expect(JSON.stringify(thesisRows)).toBe(before)
    expect(outboxRows).toHaveLength(0)
  })

  test('final submission requires a stored file and the approved title', async () => {
    const target = thesisRows.find(row => row.id === 'thesis-new')!
    target.status = 'PLAN_APPROVED'
    target.fileVersion = 2
    const viewed = { thesisId: target.id, fileVersion: 2 }
    expect((await post({ admissionId: 'adm-new', ...viewed, stage: 'FINAL', title: target.title })).status).toBe(409)
    target.fileStorageKey = 'thesis/final.pdf'
    expect((await post({ admissionId: 'adm-new', ...viewed, stage: 'FINAL', title: 'عنوان غير معتمد' })).status).toBe(409)
    expect(target.status).toBe('PLAN_APPROVED')
    for (const stale of [{ fileVersion: 1 }, { fileVersion: undefined }, { thesisId: 'other-thesis' }]) {
      expect((await post({ admissionId: 'adm-new', ...viewed, ...stale, stage: 'FINAL', title: target.title })).status).toBe(409)
    }
    expect((await post({ admissionId: 'adm-new', ...viewed, stage: 'FINAL', title: target.title })).status).toBe(200)
    expect(target.status).toBe('SUBMITTED')
    expect((await post({ admissionId: 'adm-new', ...viewed, stage: 'FINAL', title: target.title })).status).toBe(403)
  })

  const propose = (values: Record<string, unknown> = {}) => topicRoute.POST(new NextRequest('https://academy.test/api/thesis/topics', {
    method: 'POST', body: JSON.stringify({ admissionId: 'adm-new', programId: 'program-new', rationale: 'موضوع مناسب للتخصص', ...values }),
  }))
  const decide = (requestId: string, status: string, values: Record<string, unknown> = {}) => topicAdminRoute.PATCH(new NextRequest('https://academy.test/api/admin/thesis-topics', {
    method: 'PATCH', body: JSON.stringify({ requestId, status, ...values }),
  }))

  test('new title request must be approved before creating a plan; selected bank title is authoritative', async () => {
    thesisRows = []
    expect((await post({ admissionId: 'adm-new' })).status).toBe(409)
    gateOpen = false
    expect((await propose({ proposedTitle: 'عنوان خاص' })).status).toBe(403)
    gateOpen = true
    expect((await propose({ topicId: 'topic-old' })).status).toBe(409)
    const requested = await propose({ topicId: 'topic-new', proposedTitle: 'عنوان مختلف' })
    expect(requested.status).toBe(200)
    const request = (await json(requested)).request
    expect(request.proposedTitle).toBe(bankTopics[0].title)
    expect(request.admissionId).toBe('adm-new')
    expect((await propose({ proposedTitle: 'طلب مكرر' })).status).toBe(409)
    expect((await post({ admissionId: 'adm-new', title: request.proposedTitle, topicRequestId: request.id })).status).toBe(409)
    expect((await decide(request.id, 'APPROVED')).status).toBe(200)
    expect((await post({ admissionId: 'adm-new', title: 'عنوان غير معتمد', topicRequestId: request.id })).status).toBe(409)
    expect((await post({ admissionId: 'adm-old', title: request.proposedTitle, topicRequestId: request.id })).status).toBe(409)
    const submitted = await post({ admissionId: 'adm-new', title: request.proposedTitle, topicRequestId: request.id })
    expect(submitted.status).toBe(200)
    expect(thesisRows[0].title).toBe(request.proposedTitle)
    expect((await decide(request.id, 'NEEDS_REVISION', { adminNote: 'سبب' })).status).toBe(409)
  })

  test('unlinked historical title is not adopted without explicit audited administrative binding', async () => {
    thesisRows = []
    titleRequests = [{ id: 'old-unlinked', userId: 'student-1', programId: 'program-new', admissionId: null,
      status: 'APPROVED', proposedTitle: 'عنوان تاريخي', user: { name: 'طالب' } }]
    const data = await json(await get('adm-new'))
    expect(data.titleRequests).toEqual([])
    expect(data.titleScopeClear).toBe(false)
    expect((await post({ admissionId: 'adm-new', title: 'عنوان تاريخي', topicRequestId: 'old-unlinked' })).status).toBe(409)
    expect((await propose({ proposedTitle: 'عنوان جديد' })).status).toBe(409)
    const link = (admissionId: string, reason = 'بعد مراجعة السجل الأكاديمي') => topicAdminRoute.PATCH(new NextRequest('https://academy.test/api/admin/thesis-topics', {
      method: 'PATCH', body: JSON.stringify({ action: 'LINK_ADMISSION', requestId: 'old-unlinked', admissionId, reason }),
    }))
    expect((await link('adm-old')).status).toBe(409)
    expect((await link('adm-new', 'قصير')).status).toBe(400)
    expect((await link('adm-new')).status).toBe(200)
    expect(titleRequests[0]).toMatchObject({ admissionId: 'adm-new', status: 'APPROVED', proposedTitle: 'عنوان تاريخي' })
    expect(calls).toContain('scope-audit:old-unlinked')
    expect((await link('adm-new')).status).toBe(409)
    expect((await json(await get('adm-old'))).titleRequests).toEqual([])
    expect((await json(await get('adm-new'))).titleRequests[0].id).toBe('old-unlinked')
    expect((await post({ admissionId: 'adm-new', title: 'عنوان تاريخي', topicRequestId: 'old-unlinked' })).status).toBe(200)
  })

  test('title review cannot write a decision or research notice for an unverified or exempt registration', async () => {
    thesisRows = []
    const proposed = await propose({ proposedTitle: 'عنوان اختبار الصلاحية' })
    expect(proposed.status).toBe(200)
    const request = (await json(proposed)).request
    const eventCount = outboxRows.length
    for (const requirement of [null, false]) {
      frozenResearch = requirement
      expect((await decide(request.id, 'APPROVED')).status).toBe(409)
      expect((await decide(request.id, 'NEEDS_REVISION', { adminNote: 'مراجعة' })).status).toBe(409)
      expect(titleRequests[0].status).toBe('PENDING')
      expect(outboxRows).toHaveLength(eventCount)
      expect(thesisRows).toHaveLength(0)
    }
    frozenResearch = true
    expect((await decide(request.id, 'APPROVED')).status).toBe(200)
  })

  test('administrative corrected title preserves original proposal and permits only the new approved title', async () => {
    thesisRows = []
    const original = await propose({ proposedTitle: 'مقترح الطالب' })
    expect(original.status).toBe(200)
    const request = (await json(original)).request
    expect((await decide(request.id, 'APPROVED', { approvedTitle: 'عنوان معدل' })).status).toBe(400)
    const corrected = await decide(request.id, 'APPROVED', { approvedTitle: 'عنوان معدل', adminNote: 'تحديد نطاق البحث' })
    expect(corrected.status).toBe(200)
    const approved = (await json(corrected)).request
    expect(titleRequests).toHaveLength(2)
    expect(titleRequests[0].proposedTitle).toBe('مقترح الطالب')
    expect(titleRequests[0].status).toBe('NEEDS_REVISION')
    expect(approved.proposedTitle).toBe('عنوان معدل')
    expect(approved.admissionId).toBe('adm-new')
    expect((await decide(request.id, 'APPROVED')).status).toBe(409)
    expect((await post({ admissionId: 'adm-new', title: 'مقترح الطالب', topicRequestId: request.id })).status).toBe(409)
    expect((await post({ admissionId: 'adm-new', title: approved.proposedTitle, topicRequestId: approved.id })).status).toBe(200)
  })

  test('a formal title change on an approved plan requires admin approval and reopens the plan without changing its file', async () => {
    const thesis = thesisRows.find(t => t.id === 'thesis-new')!
    thesis.status = 'PLAN_APPROVED'
    thesis.fileStorageKey = null
    const originalTitle = thesis.title
    const proposed = await propose({ proposedTitle: 'عنوان بديل للبحث' })
    expect(proposed.status).toBe(200)
    const request = (await json(proposed)).request
    expect(thesis.title).toBe(originalTitle)
    expect(thesis.status).toBe('PLAN_APPROVED')
    const approved = await decide(request.id, 'APPROVED')
    expect(approved.status).toBe(200)
    expect(thesis.title).toBe('عنوان بديل للبحث')
    expect(thesis.status).toBe('PLAN_NEEDS_REVISION')
    expect(thesisNotes[0].action).toBe('APPROVE_TITLE_CHANGE')
    expect(thesisNotes[0].note).toContain(originalTitle)
    expect((await post({ admissionId: 'adm-new', title: originalTitle })).status).toBe(409)
    expect((await post({ admissionId: 'adm-new', title: thesis.title, topicRequestId: request.id })).status).toBe(200)
  })

  test('a file uploaded before title approval prevents mixing an old document and a new title', async () => {
    const thesis = thesisRows.find(t => t.id === 'thesis-new')!
    thesis.status = 'PLAN_APPROVED'
    thesis.fileStorageKey = null
    const originalTitle = thesis.title
    const requested = await propose({ proposedTitle: 'عنوان بديل قبل الرفع' })
    expect(requested.status).toBe(200)
    const request = (await json(requested)).request
    thesis.fileStorageKey = 'thesis/original.pdf'
    expect((await decide(request.id, 'APPROVED')).status).toBe(409)
    expect(thesis.title).toBe(originalTitle)
    expect(thesis.fileStorageKey).toBe('thesis/original.pdf')
    expect(titleRequests[0].status).toBe('PENDING')
    expect((await decide(request.id, 'REJECTED', { adminNote: 'احتفظ بالنسخة الأصلية' })).status).toBe(200)
    expect((await propose({ proposedTitle: 'عنوان جديد بعد الرفع' })).status).toBe(409)
  })
})
